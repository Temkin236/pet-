import { Router } from 'express';
import { SignJWT, jwtVerify } from 'jose';
import * as oidc from 'openid-client';
import { HttpError, assertCsrf, csrfToken, rateLimit } from './security.js';
import { sha256 } from './store.js';

export function createAuth(config, store) {
  const secure = config.production;
  const names = {
    access: secure ? '__Host-access' : 'streakling_access',
    refresh: secure ? '__Secure-refresh' : 'streakling_refresh',
    login: secure ? '__Secure-login' : 'streakling_login',
    csrf: secure ? '__Host-csrf' : 'streakling_csrf',
  };
  const authPath = '/api/auth';
  const redirectUri = `${config.origin}${authPath}/callback`;

  const sign = (claims, audience, seconds) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuer(config.origin).setAudience(audience)
      .setIssuedAt().setExpirationTime(`${seconds}s`).sign(config.accessSecret);
  const verify = async (token, audience) =>
    (await jwtVerify(token, config.accessSecret, { algorithms: ['HS256'], issuer: config.origin, audience })).payload;

  let discovered;
  const provider = () => {
    discovered ??= oidc
      .discovery(new URL(config.oidc.issuer), config.oidc.clientId, config.oidc.clientSecret, undefined,
        config.ownIdp
          // Our own provider is in this process, so talk to it directly instead of out through the internet.
          ? {
            execute: config.origin.startsWith('http:') ? [oidc.allowInsecureRequests] : [],
            [oidc.customFetch]: (url, init) => fetch(url.replace(config.origin, `http://127.0.0.1:${config.port}`), {
              ...init, headers: { ...init.headers, ...(config.proxyKey && { 'x-proxy-key': config.proxyKey }) },
            }),
          }
          : undefined)
      .catch((e) => {
        discovered = undefined; // try again on the next login
        throw e;
      });
    return discovered;
  };

  async function setSession(res, { sid, uid, refresh }) {
    const access = await sign({ sub: uid, sid }, 'access', config.accessTtl);
    const base = { httpOnly: true, secure, sameSite: 'strict' };
    res.cookie(names.access, access, { ...base, path: '/', maxAge: config.accessTtl * 1000 });
    res.cookie(names.refresh, refresh, { ...base, path: authPath, maxAge: config.refreshTtl * 1000 });
    // Readable by our own script, which echoes it in a header.
    res.cookie(names.csrf, csrfToken(config, sid), { ...base, httpOnly: false, path: '/', maxAge: config.refreshTtl * 1000 });
  }
  function clearSession(res) {
    res.clearCookie(names.access, { path: '/', secure });
    res.clearCookie(names.refresh, { path: authPath, secure });
    res.clearCookie(names.csrf, { path: '/', secure });
  }

  /** Requires a live session. Changing requests must also carry the CSRF token. */
  async function requireUser(req, _res, next) {
    let claims;
    try {
      claims = await verify(req.cookies[names.access] ?? '', 'access');
    } catch {
      throw new HttpError(401, 'not-signed-in');
    }
    // Checked on every request, so signing out or a revoked session takes effect at once.
    if ((await store.sessionUser(claims.sid)) !== claims.sub) throw new HttpError(401, 'not-signed-in');
    req.user = await store.getUser(claims.sub);
    if (!req.user) throw new HttpError(401, 'not-signed-in');
    if (!['GET', 'HEAD'].includes(req.method)) assertCsrf(config, req, claims.sid);
    req.sid = claims.sid;
    next();
  }
  const requireRole = (role) => (req, _res, next) => {
    if (req.user.role !== role) throw new HttpError(403, 'forbidden');
    next();
  };

  const router = Router();
  router.use(rateLimit(store, 'auth', 120, 60));

  router.get('/login', async (_req, res) => {
    const client = await provider();
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const url = oidc.buildAuthorizationUrl(client, {
      redirect_uri: redirectUri,
      scope: 'openid email profile',
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      prompt: config.oidc.prompt,
      state,
      nonce,
    });
    // Lax, because the provider sends the browser back here from another site.
    res.cookie(names.login, await sign({ verifier, state, nonce }, 'login', 600), {
      httpOnly: true, secure, sameSite: 'lax', path: authPath, maxAge: 600_000,
    });
    res.redirect(url.href);
  });

  router.get('/callback', async (req, res) => {
    let claims;
    try {
      const saved = await verify(req.cookies[names.login] ?? '', 'login');
      const tokens = await oidc.authorizationCodeGrant(await provider(), new URL(req.originalUrl, config.origin), {
        pkceCodeVerifier: saved.verifier,
        expectedState: saved.state,
        expectedNonce: saved.nonce,
        idTokenExpected: true,
      });
      claims = tokens.claims();
    } catch (e) {
      console.warn('login failed:', e.code ?? e.message);
      res.clearCookie(names.login, { path: authPath, secure });
      return res.redirect('/?login=failed');
    }
    res.clearCookie(names.login, { path: authPath, secure });

    const uid = sha256(`${claims.iss}|${claims.sub}`).slice(0, 22);
    const listed = config.ownIdp
      ? claims.sub === config.adminUser
      : claims.email_verified === true && config.adminEmails.has(String(claims.email).toLowerCase());
    const profile = { name: String(claims.name ?? claims.email ?? 'Caretaker').slice(0, 40), email: claims.email ?? null };
    const known = await store.updateUser(uid, (u) => {
      Object.assign(u, profile);
      if (listed) u.role = 'admin';
    });
    if (!known) await store.saveUser({ id: uid, ...profile, role: listed ? 'admin' : 'user', teamId: null });

    await setSession(res, { uid, ...(await store.createSession(uid, config.refreshTtl)) });
    res.redirect('/');
  });

  router.post('/refresh', async (req, res) => {
    const presented = req.cookies[names.refresh];
    if (!presented) throw new HttpError(401, 'not-signed-in');
    assertCsrf(config, req, presented.split('.')[0]);
    const next = await store.rotateSession(presented, config.refreshTtl);
    if (next.status !== 'ok') {
      clearSession(res);
      throw new HttpError(401, next.status === 'reuse' ? 'refresh-reused' : 'not-signed-in');
    }
    await setSession(res, next);
    res.json({ ok: true });
  });

  router.post('/logout', async (req, res) => {
    const sid = req.cookies[names.refresh]?.split('.')[0];
    if (sid) {
      assertCsrf(config, req, sid);
      await store.endSession(sid);
    }
    clearSession(res);
    res.json({ ok: true });
  });

  return { router, requireUser, requireRole };
}
