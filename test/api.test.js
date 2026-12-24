import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../server/config.js';
import { startWorld } from './helpers.js';

let world;
beforeAll(async () => { world = await startWorld(); });
afterAll(async () => { await world?.stop(); });

const signedIn = async (name) => {
  const p = world.person();
  await p.login(name);
  return p;
};

describe('sign-in', () => {
  it('completes the OIDC code flow and sets hardened cookies', async () => {
    const p = await signedIn('abeba');
    expect((await p.call('GET', '/me')).body).toMatchObject({ name: 'abeba', role: 'user', teamId: null });
    for (const name of ['streakling_access', 'streakling_refresh']) {
      expect(p.jar.get(name).attrs).toMatch(/HttpOnly/i);
      expect(p.jar.get(name).attrs).toMatch(/SameSite=Strict/i);
    }
  });

  it('refuses a callback whose state was not issued to this browser', async () => {
    const p = world.person();
    await p.raw('/api/auth/login');
    const res = await p.raw('/api/auth/callback?code=stolen&state=wrong');
    expect(res.headers.get('location')).toBe('/?login=failed');
    expect(p.jar.has('streakling_access')).toBe(false);
  });

  it('rotates the refresh token, and kills the session when an old one is replayed', async () => {
    const p = await signedIn('rotate');
    const old = p.jar.get('streakling_refresh');
    expect((await p.call('POST', '/auth/refresh')).status).toBe(200);
    expect(p.jar.get('streakling_refresh').value).not.toBe(old.value);
    expect((await p.call('GET', '/me')).status).toBe(200);

    const thief = world.person();
    thief.jar = new Map(p.jar).set('streakling_refresh', old);
    const replay = await thief.call('POST', '/auth/refresh');
    expect(replay).toMatchObject({ status: 401, body: { error: 'refresh-reused' } });
    // The genuine holder is signed out too, access token included.
    expect((await p.call('GET', '/me')).status).toBe(401);
    expect((await p.call('POST', '/auth/refresh')).status).toBe(401);
  });

  it('lets only one of two simultaneous refreshes with the same token succeed', async () => {
    const p = await signedIn('race');
    const twin = world.person();
    twin.jar = new Map(p.jar);
    const statuses = (await Promise.all([p, twin].map((x) => x.call('POST', '/auth/refresh')))).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 401]);
  });

  it('ends the session on the server at sign-out', async () => {
    const p = await signedIn('leaver');
    const copy = world.person();
    copy.jar = new Map(p.jar);
    expect((await p.call('POST', '/auth/logout')).status).toBe(200);
    expect((await copy.call('GET', '/me')).status).toBe(401);
  });

  it('checks passwords and keeps usernames unique', async () => {
    await signedIn('keeper');
    await expect(world.person().login('keeper', { password: 'wrong-password', action: 'signin' })).rejects.toThrow(/401/);
    await expect(world.person().login('keeper')).rejects.toThrow(/409/);
    await world.person().login('keeper', { action: 'signin' });
    // Knowing the admin's username is not enough, and it can't be registered again.
    await expect(world.person().login('warden', { password: 'guess-guess', action: 'create' })).rejects.toThrow(/409/);
  });

  it('will not start in production without secrets', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/ACCESS_SECRET/);
  });
});

describe('roles', () => {
  it('protects admin routes by role, and applies a role change at once', async () => {
    const nobody = world.person();
    const user = await signedIn('plain');
    const admin = await signedIn('warden');
    expect((await nobody.call('GET', '/admin/overview')).status).toBe(401);
    expect((await user.call('GET', '/admin/overview')).status).toBe(403);
    const overview = await admin.call('GET', '/admin/overview');
    expect(overview.status).toBe(200);

    const { id } = overview.body.users.find((u) => u.name === 'plain');
    expect((await user.call('PATCH', `/admin/users/${id}`, { role: 'admin' })).status).toBe(403);
    expect((await admin.call('PATCH', `/admin/users/${id}`, { role: 'admin' })).status).toBe(200);
    expect((await user.call('GET', '/admin/overview')).status).toBe(200);
  });
});

describe('browser defences', () => {
  it('blocks changes without the CSRF token, or with another session’s token', async () => {
    const p = await signedIn('csrf');
    const other = await signedIn('other');
    const bad = await p.call('POST', '/team', { name: 'Nope' }, { 'x-csrf-token': '' });
    expect(bad).toMatchObject({ status: 403, body: { error: 'csrf' } });
    const swapped = await p.call('POST', '/team', { name: 'Nope' }, { 'x-csrf-token': other.jar.get('streakling_csrf').value });
    expect(swapped.status).toBe(403);
    expect((await p.call('POST', '/auth/refresh', undefined, { 'x-csrf-token': '' })).status).toBe(403);
  });

  it('refuses unknown origins and never uses a wildcard', async () => {
    const p = await signedIn('cors');
    const evil = await p.call('GET', '/me', undefined, { origin: 'https://evil.example' });
    expect(evil.status).toBe(403);
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
    const ours = await p.call('GET', '/me');
    expect(ours.headers.get('access-control-allow-origin')).toBe(world.config.origin);
  });

  it('sends a strict CSP and rejects markup in names', async () => {
    const p = await signedIn('xss');
    const res = await p.call('POST', '/team', { name: '<img src=x onerror=alert(1)>' });
    expect(res).toMatchObject({ status: 400, body: { error: 'invalid', field: 'name' } });
    const csp = res.headers.get('content-security-policy');
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain('unsafe');
  });
});

describe('a shared pet', () => {
  it('passes the turn between teammates and scores care on the server', async () => {
    const [a, b, c] = await Promise.all(['hana', 'biruk', 'chaltu'].map(signedIn));
    const made = await a.call('POST', '/team', { name: 'Night Shift' });
    expect(made.status).toBe(201);
    const { invite } = made.body.team;
    expect((await a.call('POST', '/care/start', { action: 'feed' })).body.error).toBe('no-pet');
    expect((await b.call('POST', '/team/join', { invite })).body.team.members).toHaveLength(2);
    expect((await a.call('POST', '/pet', { name: 'Miso', species: 'panda' })).status).toBe(201);
    expect((await b.call('POST', '/pet', { name: 'Two', species: 'fox' })).body.error).toBe('pet-already-claimed');

    expect((await b.call('POST', '/care/start', { action: 'feed' })).body.error).toBe('waiting');
    const start = await a.call('POST', '/care/start', { action: 'play' });
    expect(start.body.challenge.sequence.length).toBeGreaterThan(3);
    // The seed would let a client predict nothing useful, but it stays private all the same.
    expect(start.body.team.challenge).not.toHaveProperty('seed');
    expect((await b.call('POST', '/care/start', { action: 'feed' })).body.error).toBe('busy');

    const { id, sequence } = start.body.challenge;
    expect((await b.call('POST', '/care/finish', { id, taps: sequence })).body.error).toBe('challenge-over');
    // Claiming a win instantly is worth nothing.
    const done = await a.call('POST', '/care/finish', { id, taps: sequence });
    expect(done.body.result).toMatchObject({ action: 'play', score: 0, botched: true });
    expect((await a.call('POST', '/care/finish', { id, taps: sequence })).body.error).toBe('challenge-over');

    expect((await a.call('POST', '/care/start', { action: 'feed' })).body.error).toBe('just-went');
    expect((await b.call('POST', '/care/start', { action: 'feed' })).status).toBe(200);

    // Outsiders have no team, so no pet to touch.
    expect((await c.call('POST', '/care/start', { action: 'feed' })).body.error).toBe('no-team');
  });

  it('lets only one of two simultaneous starts through', async () => {
    const a = await signedIn('solo');
    await a.call('POST', '/team', { name: 'One' });
    await a.call('POST', '/pet', { name: 'Pip', species: 'bunny' });
    const both = await Promise.all([1, 2].map(() => a.call('POST', '/care/start', { action: 'play' })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('streams a teammate’s changes live', async () => {
    const [a, b] = await Promise.all(['live1', 'live2'].map(signedIn));
    const { invite } = (await a.call('POST', '/team', { name: 'Streamers' })).body.team;
    const stop = new AbortController();
    const res = await a.raw('/api/team/live', { signal: stop.signal });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let seen = '';
    const joined = (async () => { while (!seen.includes('"live2"')) seen += (await reader.read()).value; })();
    await b.call('POST', '/team/join', { invite });
    await joined;
    stop.abort();
    expect(seen).toContain('event: online');
  });
});

describe('GitHub sign-in', () => {
  const via = async (p, start, code, account, state) => {
    if (account) world.accounts.set(code, account);
    const out = new URL((await p.raw(`/api/auth/${start}`)).headers.get('location'));
    expect(out.pathname).toBe('/login/oauth/authorize');
    return p.raw(`/api/auth/github/callback?code=${code}&state=${state ?? out.searchParams.get('state')}`);
  };

  it('signs in with a verified account, and takes it back from whoever linked it', async () => {
    world.streaks.set('octo-gh', 8);
    const squatter = await signedIn('gh-squat');
    await squatter.call('POST', '/github', { login: 'octo-gh' });
    const p = world.person();
    expect((await via(p, 'github', 'c1', { id: 77, login: 'Octo-GH' })).headers.get('location')).toBe('/');
    const me = (await p.call('GET', '/me')).body;
    expect(me).toMatchObject({ name: 'Octo-GH', role: 'user', github: 'octo-gh' });
    await p.call('POST', '/team', { name: 'Hub' });
    const { team } = (await p.call('POST', '/pet', { name: 'Kit', species: 'fox' })).body;
    expect(team.members[0]).toMatchObject({ verified: true, streak: 8 });
    expect((await squatter.call('GET', '/me')).body.github).toBe(null);
    // Renamed on GitHub: still the same player.
    world.streaks.set('octo-new', 8);
    const later = world.person();
    await via(later, 'github', 'c2', { id: 77, login: 'octo-new' });
    expect((await later.call('GET', '/me')).body).toMatchObject({ id: me.id, github: 'octo-new' });
  });

  it('connects GitHub to a player who signed in another way', async () => {
    const p = await signedIn('gh-connect');
    const { id } = (await p.call('GET', '/me')).body;
    await via(p, 'github/connect', 'c3', { id: 78, login: 'octo-link' });
    expect((await p.call('GET', '/me')).body).toMatchObject({ id, name: 'gh-connect', github: 'octo-link' });
    expect((await world.person().raw('/api/auth/github/connect')).status).toBe(401);
  });

  it('refuses a wrong state and a code GitHub does not know', async () => {
    for (const [code, account, state] of [['c4', { id: 79, login: 'x' }, 'wrong'], ['unknown']]) {
      const p = world.person();
      expect((await via(p, 'github', code, account, state)).headers.get('location')).toBe('/?login=failed');
      expect(p.jar.has('streakling_access')).toBe(false);
    }
  });
});

describe('GitHub streaks', () => {
  it('grows the pet from the shortest streak on the team', async () => {
    world.streaks.set('octo-a', 9).set('octo-b', 4);
    const [a, b] = await Promise.all(['streak-a', 'streak-b'].map(signedIn));
    const { invite } = (await a.call('POST', '/team', { name: 'Streaks' })).body.team;
    await a.call('POST', '/pet', { name: 'Kit', species: 'fox' });
    const solo = await a.call('POST', '/github', { login: 'Octo-A' });
    expect(solo.body.team.pet.teamStreak).toBe(9);
    expect(solo.body.team.members[0]).toMatchObject({ github: 'octo-a', streak: 9, today: true });

    // A teammate with no streak holds everyone back until they link theirs.
    expect((await b.call('POST', '/team/join', { invite })).body.team.pet.teamStreak).toBe(0);
    expect((await b.call('POST', '/github', { login: 'octo-a' })).body.error).toBe('github-taken');
    expect((await b.call('POST', '/github', { login: 'nobody-here' })).body.error).toBe('no-github-user');
    expect((await b.call('POST', '/github', { login: '../evil' })).body.error).toBe('invalid');
    expect((await b.call('POST', '/github', { login: 'octo-b' })).body.team.pet.teamStreak).toBe(4);
  });

  it('shares each teammate’s calendar and treats the pet once a day for a commit', async () => {
    world.streaks.set('octo-c', 5);
    const p = await signedIn('treat-c');
    await p.call('POST', '/team', { name: 'Treats' });
    await p.call('POST', '/pet', { name: 'Kit', species: 'fox' });
    const { team } = (await p.call('POST', '/github', { login: 'octo-c' })).body;
    expect(team.members[0]).toMatchObject({ best: 5, total: 5 * 1204, verified: false });
    expect(team.members[0].levels).toHaveLength(112);
    expect(team.members[0].levels.endsWith('022222')).toBe(true);
    expect(team.members[0].counts.at(-1)).toBe(1204);
    expect(team.pet.xp).toBe(15);
    expect(team.log[0].kind === 'commit' || team.log[1].kind === 'commit').toBe(true);

    world.streaks.set('octo-c2', 5);
    const again = (await p.call('POST', '/github', { login: 'octo-c2' })).body.team;
    expect(again.pet.xp).toBe(15);
  });

  it('gives an account to whoever proves it is theirs', async () => {
    world.streaks.set('octo-d', 6);
    const [squatter, owner] = await Promise.all(['proof-s', 'proof-o'].map(signedIn));
    await squatter.call('POST', '/team', { name: 'Squat' });
    await squatter.call('POST', '/github', { login: 'octo-d' });
    const { code } = (await owner.call('GET', '/github/proof')).body;
    expect((await owner.call('POST', '/github/verify', { login: 'octo-d' })).body.error).toBe('no-proof');
    world.bios.set('octo-d', `hello ${code}`);
    expect((await squatter.call('POST', '/github/verify', { login: 'octo-d' })).body.error).toBe('no-proof');
    await owner.call('POST', '/team', { name: 'Owner' });
    const won = await owner.call('POST', '/github/verify', { login: 'octo-d' });
    expect(won.body.team.members[0]).toMatchObject({ github: 'octo-d', verified: true, streak: 6 });
    expect((await squatter.call('GET', '/me')).body.github).toBe(null);
    expect((await squatter.call('POST', '/github', { login: 'octo-d' })).body.error).toBe('github-taken');
  });
});

describe('leaderboard cache', () => {
  it('misses, then hits, then misses again after the TTL', async () => {
    const admin = await signedIn('warden');
    await admin.call('DELETE', '/admin/cache');
    const first = await admin.call('GET', '/leaderboard');
    expect(first.headers.get('x-cache')).toBe('MISS');
    const second = await admin.call('GET', '/leaderboard');
    expect(second.headers.get('x-cache')).toBe('HIT');
    expect(second.body.rows).toEqual(first.body.rows);
    expect(second.body.cache.hits).toBeGreaterThan(0);
    expect(await world.store.redis.ttl('cache:leaderboard')).toBeGreaterThan(0);
    await new Promise((r) => { setTimeout(r, 2200); });
    expect((await admin.call('GET', '/leaderboard')).headers.get('x-cache')).toBe('MISS');
  });
});
