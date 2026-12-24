import { createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod';

const list = z.string().default('').transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3000),
  APP_ORIGIN: z.url().default('http://localhost:3000'),
  CORS_ORIGINS: list,
  REDIS_URL: z.string().default('redis://127.0.0.1:6379'),
  ACCESS_SECRET: z.string().min(32).optional(),
  CSRF_SECRET: z.string().min(32).optional(),
  OIDC_ISSUER: z.url().optional(),
  OIDC_CLIENT_ID: z.string().optional(),
  OIDC_CLIENT_SECRET: z.string().optional(),
  ADMIN_EMAILS: list,
  ACCESS_TTL: z.coerce.number().default(600),
  REFRESH_TTL: z.coerce.number().default(7 * 24 * 3600),
  LEADERBOARD_TTL: z.coerce.number().default(20),
  ADMIN_USER: z.string().regex(/^[a-z0-9-]{3,24}$/).default('warden'),
  ADMIN_PASSWORD: z.string().min(12).optional(),
  GITHUB_URL: z.url().default('https://github.com'),
  GITHUB_API_URL: z.url().default('https://api.github.com'),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  PROXY_KEY: z.string().min(32).optional(),
  REV: z.string().optional(),
  TRUST_PROXY: z.coerce.number().default(0),
});

export function loadConfig(env = process.env) {
  // An empty value in .env means "not set".
  const e = schema.parse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== '')));
  const production = e.NODE_ENV === 'production';
  if (production) {
    const missing = ['ACCESS_SECRET', 'CSRF_SECRET', ...(e.OIDC_ISSUER ? ['OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET'] : ['ADMIN_PASSWORD'])].filter((k) => !e[k]);
    if (missing.length) throw new Error(`Missing required settings: ${missing.join(', ')}`);
    if (!e.APP_ORIGIN.startsWith('https://')) throw new Error('APP_ORIGIN must be https in production');
  }
  const origin = new URL(e.APP_ORIGIN).origin;
  // With no external provider configured, the app runs its own OpenID Connect provider at /oidc.
  const ownIdp = !e.OIDC_ISSUER;
  const throwaway = () => randomBytes(32).toString('hex');
  const accessSecret = e.ACCESS_SECRET ?? throwaway();
  const derive = (label) => createHmac('sha256', accessSecret).update(label).digest('hex');
  return {
    production,
    port: e.PORT,
    origin,
    corsOrigins: new Set([origin, ...e.CORS_ORIGINS]),
    redisUrl: e.REDIS_URL,
    accessSecret: new TextEncoder().encode(accessSecret),
    csrfSecret: e.CSRF_SECRET ?? throwaway(),
    accessTtl: e.ACCESS_TTL,
    refreshTtl: e.REFRESH_TTL,
    leaderboardTtl: e.LEADERBOARD_TTL,
    adminEmails: new Set(e.ADMIN_EMAILS.map((x) => x.toLowerCase())),
    trustProxy: e.TRUST_PROXY,
    githubUrl: e.GITHUB_URL,
    githubApiUrl: e.GITHUB_API_URL,
    // "Sign in with GitHub" appears once both are set.
    githubLogin: e.GITHUB_CLIENT_ID && e.GITHUB_CLIENT_SECRET ? { id: e.GITHUB_CLIENT_ID, secret: e.GITHUB_CLIENT_SECRET } : null,
    proofKey: derive('github-proof'),
    proxyKey: e.PROXY_KEY,
    rev: e.REV,
    ownIdp,
    adminUser: e.ADMIN_USER,
    adminPassword: e.ADMIN_PASSWORD ?? throwaway().slice(0, 16),
    cookieKey: derive('oidc-cookies'),
    oidc: ownIdp
      ? { issuer: `${origin}/oidc`, clientId: 'streakling', clientSecret: derive('oidc-client'), prompt: 'login' }
      : { issuer: e.OIDC_ISSUER, clientId: e.OIDC_CLIENT_ID, clientSecret: e.OIDC_CLIENT_SECRET, prompt: 'select_account' },
  };
}
