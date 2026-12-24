import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import express from 'express';
import { createAuth } from './auth.js';
import { createCache } from './cache.js';
import { startIdp } from './idp.js';
import { HttpError, cors, gatewayOnly, headers } from './security.js';
import { createStore } from './store.js';
import { createTeams } from './teams.js';

export async function createApp(config) {
  const store = createStore(config.redisUrl);
  const auth = createAuth(config, store);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(headers(config));
  app.use(gatewayOnly(config));
  if (config.rev) app.use((_req, res, next) => { res.set('X-Streakling', config.rev); next(); });

  app.get('/healthz', async (_req, res) => {
    await store.redis.ping();
    res.json({ ok: true });
  });

  const api = express.Router();
  api.use(cors(config));
  api.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  api.use(cookieParser());
  api.use(express.json({ limit: '8kb' }));
  api.use('/auth', auth.router);
  api.use(auth.requireUser, createTeams(config, store, createCache(store.redis), auth));
  api.use(() => { throw new HttpError(404, 'not-found'); });
  app.use('/api', api);

  if (config.ownIdp) app.use('/oidc', await startIdp(config, store));

  const dist = fileURLToPath(new URL('../dist', import.meta.url));
  app.use('/assets', express.static(`${dist}/assets`, { immutable: true, maxAge: '1y' }));
  app.use(express.static(dist));

  app.use((err, _req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.code, ...err.extra });
    if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: 'bad-request' });
    console.error(err);
    res.status(500).json({ error: 'server' });
  });
  return { app, store };
}
