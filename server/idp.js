// The app's own OpenID Connect provider. The rest of the app is an ordinary OIDC client of
// it, so OIDC_ISSUER can point at Google or any other provider instead without code changes.
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import express from 'express';
import { exportJWK, generateKeyPair } from 'jose';
import Provider from 'oidc-provider';
import { clientIp } from './security.js';

const derive = promisify(scrypt);
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
async function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString('base64')}.${(await derive(password, salt, 32, COST)).toString('base64')}`;
}
async function checkPassword(password, stored) {
  const [salt, hash] = stored.split('.').map((s) => Buffer.from(s, 'base64'));
  return timingSafeEqual(await derive(password, salt, 32, COST), hash);
}

const adapterFor = (redis) => class RedisAdapter {
  constructor(name) { this.name = name; }
  key(id) { return `oidc:${this.name}:${id}`; }
  async upsert(id, payload, expiresIn) {
    const tx = redis.multi().set(this.key(id), JSON.stringify(payload), 'EX', expiresIn);
    if (payload.uid) tx.set(`oidc:uid:${payload.uid}`, id, 'EX', expiresIn);
    if (payload.grantId) tx.sadd(`oidc:grant:${payload.grantId}`, this.key(id)).expire(`oidc:grant:${payload.grantId}`, 86_400);
    await tx.exec();
  }
  async find(id) {
    const raw = await redis.get(this.key(id));
    return raw ? JSON.parse(raw) : undefined;
  }
  async findByUid(uid) {
    const id = await redis.get(`oidc:uid:${uid}`);
    return id ? this.find(id) : undefined;
  }
  async findByUserCode() { return undefined; }
  async consume(id) {
    const payload = await this.find(id);
    if (payload) await redis.set(this.key(id), JSON.stringify({ ...payload, consumed: Math.floor(Date.now() / 1000) }), 'KEEPTTL');
  }
  async destroy(id) { await redis.del(this.key(id)); }
  async revokeByGrantId(grantId) {
    const keys = await redis.smembers(`oidc:grant:${grantId}`);
    await redis.del(`oidc:grant:${grantId}`, ...keys);
  }
};

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (uid, { error = '', username = '' } = {}) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in to Streakling</title>
<link rel="icon" href="/icon.svg"><link rel="stylesheet" href="/oidc/style.css?v=2"></head><body>
<form method="post" action="/oidc/interaction/${escape(uid)}">
<img src="/icon.svg" alt="" width="84" height="84"><h1>Welcome to Streakling</h1>
<p>Sign in, or pick a username and password to create an account.</p>
${error && `<p class="error" role="alert">${escape(error)}</p>`}
<label>Username<input name="username" value="${escape(username)}" minlength="3" maxlength="24" required autocomplete="username" autocapitalize="none" spellcheck="false"></label>
<label>Password<input name="password" type="password" minlength="8" maxlength="128" required autocomplete="current-password"></label>
<button name="action" value="signin">Sign in</button><button name="action" value="create" class="second">Create account</button>
</form></body></html>`;
const style = `*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:1rem;
background:linear-gradient(#cdbcf6,#f3e9fb);color:#3b2a6b;font:17px/1.5 ui-rounded,'Nunito',system-ui,sans-serif}
form{width:min(24rem,100%);background:#fff;padding:2rem 1.7rem 2.200rem;border-radius:28px;border:2px solid #ddd0f7;box-shadow:0 6px 0 #ddd0f7;text-align:center}
img{animation:hop 2.400s ease-in-out infinite}h1{font-size:1.7rem;margin:.6rem 0 .3rem;line-height:1.15}p{margin:0 0 1.2rem;color:#66578f}.error{color:#a8174a;font-weight:700}
label{display:block;text-align:left;font-weight:700;margin-bottom:.9rem}input,button{width:100%;font:inherit;border-radius:16px;padding:.8rem 1.1rem}
input{margin-top:.3rem;border:2px solid #ddd0f7;background:#faf7ff;color:inherit}input:focus{border-color:#7f5bd0}
button{border:0;margin-top:.3rem;background:#3f9700;color:#fff;font-weight:800;font-size:1.17rem;cursor:pointer;box-shadow:0 5px 0 #2c6b00}
button:hover{background:#459f05}button:active{transform:translateY(5px);box-shadow:none}
.second{margin-top:1.05rem;background:#fff;color:#6843bb;border:2px solid #ddd0f7;box-shadow:0 4px 0 #ddd0f7}.second:hover{background:#f7f2ff}
:focus-visible{outline:3px solid #3b2a6b;outline-offset:2px}
@keyframes hop{0%,60%,100%{transform:none}70%{transform:translateY(-12px) rotate(-5deg)}80%{transform:none}88%{transform:translateY(-5px) rotate(4deg)}}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}`;

export async function startIdp(config, store) {
  const { redis } = store;

  // The signing key is made once and kept in Redis, so restarts don't break logins.
  if (!(await redis.exists('oidc:key'))) {
    const { privateKey } = await generateKeyPair('RS256', { extractable: true });
    const jwk = { ...(await exportJWK(privateKey)), alg: 'RS256', use: 'sig', kid: randomBytes(6).toString('hex') };
    await redis.set('oidc:key', JSON.stringify(jwk), 'NX');
  }
  const saveAccount = (username, name, hash) => redis.set(`account:${username}`, JSON.stringify({ name, hash }), 'NX');
  await redis.set(`account:${config.adminUser}`, JSON.stringify({ name: 'Warden', hash: await hashPassword(config.adminPassword) }));
  const account = async (username) => JSON.parse((await redis.get(`account:${username}`)) ?? 'null');

  const provider = new Provider(config.oidc.issuer, {
    adapter: adapterFor(redis),
    clients: [{
      client_id: config.oidc.clientId,
      client_secret: config.oidc.clientSecret,
      redirect_uris: [`${config.origin}/api/auth/callback`],
    }],
    jwks: { keys: [JSON.parse(await redis.get('oidc:key'))] },
    cookies: { keys: [config.cookieKey] },
    claims: { openid: ['sub'], profile: ['name'], email: ['email'] },
    conformIdTokenClaims: false,
    pkce: { required: () => true },
    features: { devInteractions: { enabled: false } },
    interactions: { url: (_ctx, interaction) => `/oidc/interaction/${interaction.uid}` },
    ttl: { Session: 3600, Interaction: 600, Grant: 3600, IdToken: 600, AccessToken: 600, AuthorizationCode: 60 },
    async findAccount(_ctx, sub) {
      const found = await account(sub);
      return found && { accountId: sub, claims: () => ({ sub, name: found.name }) };
    },
    // Our own app, so there is nothing to consent to.
    async loadExistingGrant(ctx) {
      const grant = new ctx.oidc.provider.Grant({ clientId: ctx.oidc.client.clientId, accountId: ctx.oidc.session.accountId });
      grant.addOIDCScope('openid email profile');
      await grant.save();
      return grant;
    },
  });
  provider.proxy = true;

  const app = express.Router();
  const { protocol, host } = new URL(config.origin);
  app.use((req, _res, next) => {
    // Links must carry the public address whatever stands in front of this process.
    req.headers['x-forwarded-proto'] = protocol.slice(0, -1);
    req.headers['x-forwarded-host'] = host;
    next();
  });
  app.get('/style.css', (_req, res) => res.type('css').set('Cache-Control', 'public, max-age=3600').send(style));
  app.get('/interaction/:uid', (req, res) => res.type('html').set('Cache-Control', 'no-store').send(page(req.params.uid)));
  app.post('/interaction/:uid', express.urlencoded({ extended: false, limit: '4kb' }), async (req, res) => {
    const username = String(req.body.username ?? '').trim().toLowerCase();
    const password = String(req.body.password ?? '');
    const again = (error, status = 400) => res.status(status).type('html').send(page(req.params.uid, { error, username }));
    const tries = await Promise.all([store.hit(`signin:${clientIp(req)}`, 60), store.hit(`signin-as:${username.slice(0, 24)}`, 60)]);
    if (tries[0] > 30 || tries[1] > 8) return again('Too many tries. Wait a minute and try again.', 429);
    if (!/^[a-z0-9](?:-?[a-z0-9]){2,23}$/.test(username)) return again('Usernames are 3 to 24 letters, numbers or single hyphens.');
    if (password.length < 8 || password.length > 128) return again('Passwords need at least 8 characters.');
    if (req.body.action === 'create') {
      if (!(await saveAccount(username, username, await hashPassword(password)))) return again('That username is taken. Try another one.', 409);
    } else {
      const found = await account(username);
      if (!found || !(await checkPassword(password, found.hash))) return again('That username and password don’t match.', 401);
    }
    await provider.interactionFinished(req, res, { login: { accountId: username } }, { mergeWithLastSubmission: false });
  });
  app.use(provider.callback());
  return app;
}
