import { createHmac, timingSafeEqual } from 'node:crypto';
import helmet from 'helmet';

export class HttpError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    Object.assign(this, { status, code, extra });
  }
}

/** Content Security Policy: only our own scripts run, so injected markup cannot. */
export const headers = (config) =>
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https://github.com', 'https://avatars.githubusercontent.com'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        upgradeInsecureRequests: config.production ? [] : null,
      },
    },
    strictTransportSecurity: config.production,
  });

/** Only listed origins may call the API from a browser. Everyone else is refused, not just unreadable. */
export const cors = (config) => (req, res, next) => {
  res.vary('Origin');
  const origin = req.get('origin');
  if (!origin) return next();
  if (!config.corsOrigins.has(origin)) throw new HttpError(403, 'origin-not-allowed');
  res.set({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true' });
  if (req.method !== 'OPTIONS') return next();
  res.set({
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE',
    'Access-Control-Allow-Headers': 'content-type,x-csrf-token',
    'Access-Control-Max-Age': '600',
  });
  res.status(204).end();
};

export const csrfToken = (config, sid) => createHmac('sha256', config.csrfSecret).update(sid).digest('base64url');

/** The token is bound to the session, so a cookie planted by another site is not enough. */
export function assertCsrf(config, req, sid) {
  const sent = Buffer.from(req.get('x-csrf-token') ?? '');
  const expected = Buffer.from(csrfToken(config, sid));
  if (sent.length !== expected.length || !timingSafeEqual(sent, expected)) throw new HttpError(403, 'csrf');
}

// Behind our gateway (PROXY_KEY set) the gateway names the client. Nobody else can reach the app then.
export const clientIp = (req) => (req.fromGateway && req.get('x-client-ip')) || req.ip;
export const gatewayOnly = (config) => (req, _res, next) => {
  if (config.proxyKey) {
    const sent = Buffer.from(req.get('x-proxy-key') ?? '');
    const key = Buffer.from(config.proxyKey);
    if (sent.length !== key.length || !timingSafeEqual(sent, key)) throw new HttpError(403, 'use-the-front-door');
    req.fromGateway = true;
  }
  next();
};

export const rateLimit = (store, name, max, seconds) => async (req, _res, next) => {
  const count = await store.hit(`${name}:${req.user?.id ?? clientIp(req)}`, seconds);
  if (count > max) throw new HttpError(429, 'slow-down');
  next();
};
