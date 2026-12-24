import { createHash, randomBytes, randomInt } from 'node:crypto';
import { Redis } from 'ioredis';

export const id = (bytes = 9) => randomBytes(bytes).toString('base64url');
export const sha256 = (s) => createHash('sha256').update(s).digest('base64url');

const CAS = `if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('SET', KEYS[1], ARGV[2]) return 1 end return 0`;

// Swap the refresh token only if the presented one is current. A session that sees an old
// token has been copied by someone, so it is destroyed for everyone holding it.
const ROTATE = `
local cur = redis.call('HGET', KEYS[1], 'token')
if not cur then return 'none' end
if cur ~= ARGV[1] then redis.call('DEL', KEYS[1]) return 'reuse' end
redis.call('HSET', KEYS[1], 'token', ARGV[2])
redis.call('EXPIRE', KEYS[1], ARGV[3])
return 'ok'`;

const HIT_LIMIT = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return n`;

const INVITE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';

export function createStore(url) {
  const redis = new Redis(url);
  const sub = new Redis(url);
  const listeners = new Map();
  const quiet = (e) => console.error('redis:', e.message);
  redis.on('error', quiet);
  sub.on('error', quiet);
  sub.psubscribe('team:*');
  sub.on('pmessage', (_p, channel, message) => {
    for (const fn of listeners.get(channel.slice(5)) ?? []) fn(message);
  });

  const json = async (key) => {
    const raw = await redis.get(key);
    return raw && JSON.parse(raw);
  };

  return {
    redis,
    // users
    getUser: (uid) => json(`user:${uid}`),
    async saveUser(user) {
      await redis.multi().set(`user:${user.id}`, JSON.stringify(user)).sadd('users', user.id).exec();
      return user;
    },
    async allUsers() {
      const ids = await redis.smembers('users');
      return ids.length ? (await redis.mget(ids.map((i) => `user:${i}`))).filter(Boolean).map((r) => JSON.parse(r)) : [];
    },
    // Change one user without losing a concurrent change.
    updateUser: (uid, fn) => update(`user:${uid}`, fn),

    async claimGithub(login, uid) {
      await redis.set(`github:${login}`, uid, 'NX');
      return redis.get(`github:${login}`);
    },
    async linkGithub(uid, login, verified) {
      let old;
      await this.updateUser(uid, (u) => {
        old = u.github;
        u.github = login;
        if (verified) u.verified = login;
      });
      if (old && old !== login) await redis.del(`github:${old}`);
    },
    /** Hand an account to whoever proved it is theirs. Returns the player who had linked it before, if any. */
    async proveGithub(uid, login) {
      const before = await redis.set(`github:${login}`, uid, 'GET');
      let other = null;
      if (before && before !== uid) {
        other = await this.updateUser(before, (u) => { if (u.github === login) u.github = u.verified = null; });
      }
      await this.linkGithub(uid, login, true);
      return other;
    },

    // teams
    getTeam: (tid) => json(`team:${tid}`),
    async createTeam(team) {
      for (;;) {
        const invite = Array.from({ length: 8 }, () => INVITE_ALPHABET[randomInt(INVITE_ALPHABET.length)]).join('');
        if (await redis.set(`invite:${invite}`, team.id, 'NX')) {
          team.invite = invite;
          await redis.multi().set(`team:${team.id}`, JSON.stringify(team)).sadd('teams', team.id).exec();
          return team;
        }
      }
    },
    teamByInvite: (code) => redis.get(`invite:${code}`),
    async dropTeam(team) {
      await redis.multi().del(`team:${team.id}`, `invite:${team.invite}`, `online:${team.id}`).srem('teams', team.id).exec();
    },
    async allTeams() {
      const ids = await redis.smembers('teams');
      return ids.length ? (await redis.mget(ids.map((i) => `team:${i}`))).filter(Boolean).map((r) => JSON.parse(r)) : [];
    },
    async updateTeam(tid, fn) {
      const team = await update(`team:${tid}`, fn);
      if (team) await redis.publish(`team:${tid}`, JSON.stringify(team));
      return team;
    },
    onTeam(tid, fn) {
      if (!listeners.has(tid)) listeners.set(tid, new Set());
      listeners.get(tid).add(fn);
      return () => {
        listeners.get(tid)?.delete(fn);
        if (!listeners.get(tid)?.size) listeners.delete(tid);
      };
    },

    // sessions
    async createSession(uid, ttl) {
      const sid = id(18);
      const secret = id(32);
      await redis.multi().hset(`session:${sid}`, { uid, token: sha256(secret) }).expire(`session:${sid}`, ttl).exec();
      return { sid, refresh: `${sid}.${secret}` };
    },
    sessionUser: (sid) => redis.hget(`session:${sid}`, 'uid'),
    async rotateSession(refresh, ttl) {
      const [sid, secret = ''] = refresh.split('.');
      const uid = await redis.hget(`session:${sid}`, 'uid');
      const next = id(32);
      const status = await redis.eval(ROTATE, 1, `session:${sid}`, sha256(secret), sha256(next), ttl);
      return { status, sid, uid, refresh: `${sid}.${next}` };
    },
    endSession: (sid) => redis.del(`session:${sid}`),

    hit: (key, windowSeconds) => redis.eval(HIT_LIMIT, 1, `limit:${key}`, windowSeconds),

    async touchOnline(tid, uid, now) {
      await redis.zadd(`online:${tid}`, now, uid);
      await redis.zremrangebyscore(`online:${tid}`, 0, now - 40_000);
      return redis.zrange(`online:${tid}`, 0, -1);
    },

    async close() {
      await Promise.all([redis.quit(), sub.quit()]);
    },
  };

  async function update(key, fn) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const raw = await redis.get(key);
      if (!raw) return null;
      const doc = JSON.parse(raw);
      await fn(doc); // may throw to abandon the change
      if (await redis.eval(CAS, 1, key, raw, JSON.stringify(doc))) return doc;
    }
    throw new Error(`Too much contention on ${key}`);
  }
}
