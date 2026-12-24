import { createServer as createHttp } from 'node:http';
import { createServer } from 'node:net';
import { Redis } from 'ioredis';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';

const freePort = () => new Promise((resolve) => {
  const s = createServer().listen(0, () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

export async function startWorld() {
  const port = await freePort();
  // Stands in for github.com: streaks maps a login to its days in a row, ending today.
  const streaks = new Map();
  const bios = new Map();
  const accounts = new Map(); // code or token -> who is signing in
  const github = createHttp(async (req, res) => {
    if (req.url === '/login/oauth/access_token') {
      const form = new URLSearchParams(Buffer.concat(await req.toArray()).toString());
      const ok = accounts.has(form.get('code')) && form.get('client_secret') === 'gh-secret' && form.get('code_verifier');
      return res.end(JSON.stringify(ok ? { access_token: form.get('code') } : { error: 'bad_verification_code' }));
    }
    if (req.url === '/user') return res.end(JSON.stringify(accounts.get(req.headers.authorization?.slice(7)) ?? {}));
    const [, , login, page] = req.url.split('/');
    if (!streaks.has(login)) return res.writeHead(404).end();
    if (!page) return res.end(JSON.stringify({ login, bio: bios.get(login) ?? null }));
    res.end(Array.from({ length: 30 }, (_, ago) => {
      const date = new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
      return `<td tabindex="0" data-date="${date}" id="d-${ago}" data-level="${ago < streaks.get(login) ? 2 : 0}" class="ContributionCalendar-day"></td>
        <tool-tip for="d-${ago}" class="sr-only">${ago < streaks.get(login) ? '1,204 contributions' : 'No contributions'} on that day.</tool-tip>`;
    }).join(''));
  });
  await new Promise((resolve) => { github.listen(0, resolve); });
  const config = loadConfig({
    NODE_ENV: 'test', PORT: String(port), APP_ORIGIN: `http://localhost:${port}`, ADMIN_PASSWORD: 'warden-password',
    GITHUB_URL: `http://localhost:${github.address().port}`, GITHUB_CLIENT_ID: 'gh-id', GITHUB_CLIENT_SECRET: 'gh-secret', GITHUB_API_URL: `http://localhost:${github.address().port}`,
    REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379/9', LEADERBOARD_TTL: '2',
  });
  const redis = new Redis(config.redisUrl);
  await redis.flushdb();
  await redis.quit();
  const { app, store } = await createApp(config);
  const server = await new Promise((resolve) => { const s = app.listen(port, () => resolve(s)); });
  return {
    config, store, streaks, bios, accounts,
    person: () => new Person(config.origin),
    async stop() {
      server.closeAllConnections();
      await Promise.all([server, github].map((s) => new Promise((r) => { s.close(r); })));
      await store.close();
    },
  };
}

/** A browser stand-in: a cookie jar that follows redirects by hand. */
export class Person {
  constructor(origin) {
    this.origin = origin;
    this.jar = new Map();
  }

  async raw(url, init = {}) {
    const target = new URL(url, this.origin);
    const cookie = [...this.jar.values()].filter((c) => target.pathname.startsWith(c.path)).map((c) => `${c.name}=${c.value}`).join('; ');
    const res = await fetch(target, { redirect: 'manual', ...init, headers: { cookie, ...init.headers } });
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(';').map((s) => s.trim());
      const at = pair.indexOf('=');
      const name = pair.slice(0, at);
      const value = pair.slice(at + 1);
      const path = attrs.find((a) => /^path=/i.test(a))?.slice(5) ?? '/';
      const gone = !value || attrs.some((a) => /^expires=thu, 01 jan 1970/i.test(a));
      if (gone) this.jar.delete(name);
      else this.jar.set(name, { name, value, path, attrs: attrs.join('; ') });
    }
    return res;
  }

  async login(name, { password = `${name}-password`, action = name === 'warden' ? 'signin' : 'create' } = {}) {
    let res = await this.raw('/api/auth/login');
    for (let i = 0; i < 8 && res.status >= 300 && res.status < 400; i++) {
      const next = new URL(res.headers.get('location'), res.url);
      if (next.origin === this.origin && next.pathname === '/') return next;
      res = await this.raw(next);
      if (res.status === 200 && next.pathname.startsWith('/oidc/interaction/')) {
        res = await this.raw(next, { method: 'POST', body: new URLSearchParams({ username: name, password, action }) });
      }
    }
    throw new Error(`login ended at ${res.status} ${res.url}`);
  }

  async call(method, path, data, headers = {}) {
    const res = await this.raw(`/api${path}`, {
      method,
      headers: {
        origin: this.origin, 'x-csrf-token': this.jar.get('streakling_csrf')?.value ?? '',
        ...(data && { 'content-type': 'application/json' }), ...headers,
      },
      body: data && JSON.stringify(data),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text && JSON.parse(text) };
  }
}
