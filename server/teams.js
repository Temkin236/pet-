import { createHmac, randomInt } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  CARE, EVENTS, MAX_MEMBERS, SPECIES, applyCare, giveTreat, levelOf, makeChallenge, moodOf, newPet, newTurn, passTurn,
  refusal, scoreChallenge, simulate, stageOf, teamStreakOf, turnFor,
} from '../shared/rules.js';
import { HttpError, rateLimit } from './security.js';
import { createGithub } from './github.js';
import { id } from './store.js';

// Letters, digits and light punctuation only. The client also never renders names as HTML.
const label = (max) => z.string().trim().min(1).max(max).regex(/^[\p{L}\p{M}\p{N} '’.\-]+$/u);
const body = {
  team: z.strictObject({ name: label(28) }),
  join: z.strictObject({ invite: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{8}$/) }),
  pet: z.strictObject({ name: label(18), species: z.enum(SPECIES) }),
  start: z.strictObject({ action: z.enum(Object.keys(CARE)) }),
  finish: z.strictObject({
    id: z.string().max(40),
    caught: z.array(z.number().int()).max(40).optional(),
    cleaned: z.array(z.number().int()).max(40).optional(),
    taps: z.array(z.number()).max(80).optional(),
  }),
  github: z.strictObject({ login: z.string().trim().regex(/^[a-z\d](?:-?[a-z\d]){0,38}$/i) }),
  role: z.strictObject({ role: z.enum(['user', 'admin']) }),
  event: z.strictObject({ type: z.enum(Object.keys(EVENTS)) }),
};
const parse = (schema, value) => {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError(400, 'invalid', { field: result.error.issues[0].path.join('.') });
  return result.data;
};

function log(team, entry) {
  team.log.unshift({ id: id(6), ...entry });
  team.log.length = Math.min(team.log.length, 30);
}

/** Bring a stored team up to date: hunger, abandoned challenges, death. */
export function settle(team, now) {
  if (team.challenge && team.challenge.expiresAt <= now) {
    const who = team.members.find((m) => m.id === team.challenge.uid);
    if (who) {
      log(team, { kind: 'abandoned', who: who.name, action: team.challenge.action, at: now });
      passTurn(team, who.id, now);
    }
    if (team.pet) team.pet.streak = 0;
    team.challenge = null;
  }
  if (team.pet && !team.pet.diedAt) {
    simulate(team.pet, now);
    if (team.pet.diedAt) {
      const { name, species, xp, bornAt, diedAt, cause } = team.pet;
      team.memorial.unshift({ name, species, level: levelOf(xp), bornAt, diedAt, cause });
      team.memorial.length = Math.min(team.memorial.length, 12);
      team.challenge = null;
      log(team, { kind: 'died', pet: name, cause, at: diedAt });
    }
  }
  return team;
}

const publicTeam = ({ challenge, ...team }) => ({
  ...team,
  challenge: challenge && { uid: challenge.uid, action: challenge.action, expiresAt: challenge.expiresAt },
});

export function createTeams(config, store, cache, auth) {
  const github = createGithub(config, cache);
  const router = Router();
  const act = rateLimit(store, 'act', 60, 60);
  const send = (res, team, extra = {}) => res.json({ now: Date.now(), team: team && publicTeam(team), ...extra });

  const myTeam = (req) => {
    if (!req.user.teamId) throw new HttpError(409, 'no-team');
    return req.user.teamId;
  };
  const change = async (tid, fn) => {
    const team = await store.updateTeam(tid, (t) => {
      const now = Date.now();
      settle(t, now);
      return fn(t, now);
    });
    if (!team) throw new HttpError(404, 'no-team');
    return team;
  };

  /** Read every teammate's GitHub streak and let the pet grow or shrink to match. */
  async function syncStreaks(tid, force = false) {
    const fresh = await store.redis.set(`sync:${tid}`, 1, 'EX', 120, 'NX');
    if (!fresh && !force) return null;
    const team = await store.getTeam(tid);
    if (!team) return null;
    const found = new Map(await Promise.all(team.members.map(async (m) => {
      const user = await store.getUser(m.id);
      const login = user?.github;
      return [m.id, login ? { github: login, verified: user.verified === login, ...(await github.streak(login)) } : null];
    })));
    return change(tid, (t, now) => {
      t.members = t.members.map((m) => (found.has(m.id) ? { id: m.id, name: m.name, ...found.get(m.id) } : m));
      if (!t.pet || t.pet.diedAt) return;
      const before = stageOf(t.pet.teamStreak);
      t.pet.teamStreak = teamStreakOf(t.members);
      t.pet.lapsed = t.members.filter((m) => m.github && !m.streak).length;
      const date = new Date(now).toISOString().slice(0, 10);
      if (t.treats?.date !== date) t.treats = { date, given: [] };
      for (const m of t.members) {
        // By player and by account, so neither switching accounts nor sharing one earns a second treat.
        if (!m.today || t.treats.given.includes(m.id) || t.treats.given.includes(m.github)) continue;
        t.treats.given.push(m.id, m.github);
        giveTreat(t.pet);
        log(t, { kind: 'commit', who: m.name, count: m.counts.at(-1), pet: t.pet.name, at: now });
      }
      const after = stageOf(t.pet.teamStreak);
      if (before !== after) log(t, { kind: 'grew', pet: t.pet.name, stage: after, days: t.pet.teamStreak, at: now });
    });
  }
  const quiet = (e) => console.warn('streaks:', e.message);

  async function link(uid, login, verified) {
    let old;
    await store.updateUser(uid, (u) => {
      old = u.github;
      u.github = login;
      if (verified) u.verified = login;
    });
    if (old && old !== login) await store.redis.del(`github:${old}`);
  }
  /** Something only this player can know to write, so no one can prove an account with someone else's code. */
  const proofCode = (uid) => `streakling-${createHmac('sha256', config.proofKey).update(uid).digest('hex').slice(0, 10)}`;

  router.get('/github/proof', (req, res) => res.json({ code: proofCode(req.user.id) }));

  router.post('/github/verify', rateLimit(store, 'verify', 6, 60), async (req, res) => {
    const login = parse(body.github, req.body).login.toLowerCase();
    const bio = await github.bio(login).catch(() => { throw new HttpError(502, 'github-down'); });
    if (bio === null) throw new HttpError(404, 'no-github-user');
    if (!bio.includes(proofCode(req.user.id))) throw new HttpError(409, 'no-proof');
    const before = await store.seizeGithub(login, req.user.id);
    if (before && before !== req.user.id) {
      const other = await store.updateUser(before, (u) => { if (u.github === login) u.github = u.verified = null; });
      if (other?.teamId) syncStreaks(other.teamId, true).catch(quiet);
    }
    await link(req.user.id, login, true);
    send(res, req.user.teamId ? await syncStreaks(req.user.teamId, true) : null, { github: login });
  });

  router.post('/github', rateLimit(store, 'github', 10, 60), async (req, res) => {
    const login = parse(body.github, req.body).login.toLowerCase();
    if (!(await github.streak(login).catch(() => { throw new HttpError(502, 'github-down'); }))) throw new HttpError(404, 'no-github-user');
    // One GitHub account can feed only one player's pet.
    const owner = await store.claimGithub(login, req.user.id);
    if (owner !== req.user.id) throw new HttpError(409, 'github-taken');
    await link(req.user.id, login, false);
    send(res, req.user.teamId ? await syncStreaks(req.user.teamId, true) : null, { github: login });
  });

  router.get('/me', (req, res) => {
    const { id: uid, name, role, teamId, github: login } = req.user;
    res.json({ id: uid, name, role, teamId, github: login ?? null });
  });

  router.get('/team', async (req, res) => {
    const team = req.user.teamId && (await store.getTeam(req.user.teamId));
    send(res, team ? settle(team, Date.now()) : null);
    if (team) syncStreaks(team.id).catch(quiet);
  });

  router.post('/team', act, async (req, res) => {
    const { name } = parse(body.team, req.body);
    const now = Date.now();
    const team = {
      id: id(), name, members: [{ id: req.user.id, name: req.user.name }], pet: null,
      turn: newTurn([req.user.id], now), challenge: null, memorial: [], log: [],
    };
    // Reserve the user first, so two quick requests cannot leave them in two teams.
    await store.updateUser(req.user.id, (u) => {
      if (u.teamId) throw new HttpError(409, 'already-in-team');
      u.teamId = team.id;
    });
    await store.createTeam(team);
    send(res.status(201), team);
  });

  router.post('/team/join', rateLimit(store, 'join', 10, 60), async (req, res) => {
    const { invite } = parse(body.join, req.body);
    const tid = await store.teamByInvite(invite);
    if (!tid) throw new HttpError(404, 'bad-invite');
    await store.updateUser(req.user.id, (u) => {
      if (u.teamId) throw new HttpError(409, 'already-in-team');
      u.teamId = tid;
    });
    try {
      const team = await change(tid, (t, now) => {
        if (t.members.length >= MAX_MEMBERS) throw new HttpError(409, 'team-full');
        t.members.push({ id: req.user.id, name: req.user.name });
        // If the only member just went, the newcomer is next.
        if (t.turn.last === t.turn.current) t.turn.current = req.user.id;
        log(t, { kind: 'joined', who: req.user.name, at: now });
      });
      send(res, (await syncStreaks(tid, true).catch(quiet)) ?? team);
    } catch (e) {
      await store.updateUser(req.user.id, (u) => { u.teamId = null; });
      throw e;
    }
  });

  router.post('/team/leave', act, async (req, res) => {
    const tid = myTeam(req);
    const team = await change(tid, (t, now) => {
      if (t.challenge?.uid === req.user.id) t.challenge = null;
      if (t.turn.current === req.user.id) {
        const { last } = t.turn;
        passTurn(t, req.user.id, now);
        t.turn.last = last;
      }
      t.members = t.members.filter((m) => m.id !== req.user.id);
      log(t, { kind: 'left', who: req.user.name, at: now });
    });
    if (!team.members.length) await store.dropTeam(team);
    else syncStreaks(tid, true).catch(quiet);
    await store.updateUser(req.user.id, (u) => { u.teamId = null; });
    send(res, null);
  });

  router.post('/pet', act, async (req, res) => {
    const wanted = parse(body.pet, req.body);
    const team = await change(myTeam(req), (t, now) => {
      if (t.pet && !t.pet.diedAt) throw new HttpError(409, 'pet-already-claimed');
      t.pet = newPet({ id: id(), ...wanted, now });
      t.challenge = null;
      t.turn = newTurn([req.user.id], now);
      log(t, { kind: 'claimed', who: req.user.name, pet: wanted.name, at: now });
    });
    send(res.status(201), (await syncStreaks(team.id, true).catch(quiet)) ?? team);
  });

  router.post('/care/start', act, async (req, res) => {
    const { action } = parse(body.start, req.body);
    let full;
    const team = await change(myTeam(req), (t, now) => {
      if (!t.pet) throw new HttpError(409, 'no-pet');
      const turn = turnFor(t, req.user.id, now);
      if (!turn.can) throw new HttpError(409, turn.why, { at: turn.at });
      const no = refusal(t.pet, action);
      if (no) throw new HttpError(409, no);
      const seed = randomInt(2 ** 32);
      full = makeChallenge(action, levelOf(t.pet.xp), seed);
      t.challenge = {
        id: id(), uid: req.user.id, action, seed, level: levelOf(t.pet.xp), mode: turn.mode,
        startedAt: now, expiresAt: now + full.duration + 8000,
      };
    });
    send(res, team, { challenge: { id: team.challenge.id, action, ...full } });
  });

  router.post('/care/finish', act, async (req, res) => {
    const input = parse(body.finish, req.body);
    let result;
    const team = await change(myTeam(req), (t, now) => {
      const ch = t.challenge;
      if (!ch || ch.id !== input.id || ch.uid !== req.user.id) throw new HttpError(409, 'challenge-over');
      const score = scoreChallenge(makeChallenge(ch.action, ch.level, ch.seed), input, now - ch.startedAt);
      result = applyCare(t.pet, ch.action, score, ch.mode);
      t.challenge = null;
      const date = new Date(now).toISOString().slice(0, 10);
      t.today = { date, turns: (t.today?.date === date ? t.today.turns : 0) + 1 };
      passTurn(t, req.user.id, now);
      log(t, { kind: 'care', who: req.user.name, at: now, ...result });
    });
    send(res, team, { result });
  });

  // Live updates. Redis pub/sub carries them, so this works across several server processes.
  router.get('/team/live', async (req, res) => {
    const tid = myTeam(req);
    const uid = req.user.id;
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const emit = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const forward = (team) => {
      if (!team.members.some((m) => m.id === uid)) return res.end();
      emit('team', { now: Date.now(), team: publicTeam(team) });
    };
    const off = store.onTeam(tid, (message) => forward(JSON.parse(message)));
    const beat = async () => {
      try {
        // A session ended elsewhere must stop receiving.
        if ((await store.sessionUser(req.sid)) !== uid) return res.end();
        const now = Date.now();
        emit('online', await store.touchOnline(tid, uid, now));
        await change(tid, (t) => { if (t.pet && !t.pet.diedAt) t.pet.lastWatched = now; });
        syncStreaks(tid).catch(quiet);
      } catch (e) {
        if (!(e instanceof HttpError)) console.error('live:', e.message);
        res.end();
      }
    };
    const timer = setInterval(beat, 15_000);
    res.on('close', () => {
      clearInterval(timer);
      off();
    });
    await beat();
  });

  router.get('/leaderboard', async (_req, res) => {
    const { value, cache: info } = await cache.through(res, 'leaderboard', config.leaderboardTtl, async () => {
      const now = Date.now();
      const rows = (await store.allTeams()).map((t) => settle(t, now)).filter((t) => t.pet).map((t) => ({
        id: t.id, team: t.name, pet: t.pet.name, species: t.pet.species, level: levelOf(t.pet.xp), xp: t.pet.xp,
        teamStreak: t.pet.teamStreak, stage: stageOf(t.pet.teamStreak), mood: moodOf(t.pet), members: t.members.length,
        age: (t.pet.diedAt ?? now) - t.pet.bornAt,
      }));
      return rows.sort((a, b) => (a.mood === 'gone') - (b.mood === 'gone') || b.teamStreak - a.teamStreak || b.xp - a.xp).slice(0, 20);
    });
    res.json({ rows: value, cache: info });
  });

  // ---- admin only ----
  const admin = Router();
  admin.use(auth.requireRole('admin'));
  admin.get('/overview', async (_req, res) => {
    const now = Date.now();
    const [users, teams] = await Promise.all([store.allUsers(), store.allTeams()]);
    res.json({
      users: users.map(({ id: uid, name, github: login, role }) => ({ id: uid, name, github: login ?? null, role })),
      teams: teams.map((t) => settle(t, now)).map((t) => ({
        id: t.id, name: t.name, members: t.members.length, pet: t.pet?.name ?? null, mood: t.pet && moodOf(t.pet),
        health: t.pet && Math.round(t.pet.health),
      })),
      cache: await cache.stats('leaderboard'),
      streaks: await cache.stats('streak'),
    });
  });
  admin.patch('/users/:id', async (req, res) => {
    const { role } = parse(body.role, req.body);
    if (req.params.id === req.user.id) throw new HttpError(409, 'not-yourself');
    if (!(await store.updateUser(req.params.id, (u) => { u.role = role; }))) throw new HttpError(404, 'no-user');
    res.json({ ok: true });
  });
  admin.post('/teams/:id/event', async (req, res) => {
    const { type } = parse(body.event, req.body);
    await change(req.params.id, (t, now) => {
      if (!t.pet || t.pet.diedAt) throw new HttpError(409, 'no-pet');
      t.pet.forced = { type, from: now, until: now + 60_000 };
      log(t, { kind: 'event', type, at: now });
    });
    res.json({ ok: true });
  });
  admin.post('/teams/:id/revive', async (req, res) => {
    await change(req.params.id, (t, now) => {
      if (!t.pet?.diedAt) throw new HttpError(409, 'not-gone');
      Object.assign(t.pet, {
        diedAt: null, cause: null, sick: false, health: 60, at: now, lastWatched: now,
        needs: { fullness: 50, clean: 50, joy: 50, energy: 50 },
      });
      t.memorial.shift();
      t.turn.startedAt = now;
      log(t, { kind: 'revived', pet: t.pet.name, at: now });
    });
    res.json({ ok: true });
  });
  admin.delete('/cache', async (_req, res) => {
    await cache.purge('leaderboard');
    res.json({ ok: true });
  });
  router.use('/admin', admin);

  return router;
}
