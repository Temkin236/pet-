// The whole game lives here as pure functions. The server is the authority; the
// client imports the same code to animate meters between server updates.

export const NEEDS = ['fullness', 'clean', 'joy', 'energy'];
export const SPECIES = ['fox', 'panda', 'bunny'];
export const MAX_MEMBERS = 6;

export const TURN_MS = 45_000; // the caretaker's exclusive window
export const COVER_MS = 120_000; // after this, even the last caretaker may act
export const SOLO_REST_MS = 30_000; // a one-person team has to pause between turns
export const DOZE_AFTER_MS = 180_000; // nobody watching: the pet dozes
export const DOZE_FACTOR = 1 / 40;

// Points lost per minute while someone is watching.
export const DECAY = { fullness: 7, clean: 5, joy: 6, energy: 4.5 };
const CRITICAL = 15;

export const CARE = {
  feed: { need: 'fullness', gain: 30, game: 'catch', side: { clean: -5, energy: 3 } },
  wash: { need: 'clean', gain: 36, game: 'scrub', side: { joy: -4 } },
  play: { need: 'joy', gain: 32, game: 'memory', side: { energy: -10, fullness: -6, clean: -5 } },
  rest: { need: 'energy', gain: 36, game: 'rhythm', side: { fullness: -5 } },
  heal: { need: 'health', gain: 32, game: 'rhythm', side: { joy: -6 } },
};

export const EVENTS = {
  storm: { need: 'joy', factor: 3 },
  mudrain: { need: 'clean', factor: 3 },
  heatwave: { need: 'energy', factor: 3 },
  craving: { need: 'fullness', factor: 2.5 },
};
const EVENT_WINDOW = 240_000;
const EVENT_LENGTH = 100_000;

export const clamp = (v, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, v));

export function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return (h ^ (h >>> 13)) >>> 0;
}

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const xpForLevel = (level) => Math.round(45 * (level - 1) ** 1.5);
export function levelOf(xp) {
  let level = 1;
  while (xp >= xpForLevel(level + 1)) level++;
  return level;
}
// Care earns levels, but only GitHub streaks make the pet grow. The team's streak is its
// shortest one: everyone has to keep theirs going, and a broken streak shrinks the pet.
export const GROWTH = [['baby', 0], ['young', 3], ['grown', 7]];
export const stageOf = (teamStreak) => GROWTH.findLast(([, days]) => teamStreak >= days)[0];
export const nextGrowth = (teamStreak) => GROWTH.find(([, days]) => teamStreak < days) ?? null;

/** The first time each day a teammate's GitHub shows a contribution, the pet gets a treat. */
export const TREAT = { need: 8, xp: 15 };
export function giveTreat(pet) {
  for (const need of Object.keys(pet.needs)) pet.needs[need] = Math.min(100, pet.needs[need] + TREAT.need);
  pet.xp += TREAT.xp;
}
export const teamStreakOf = (members) => Math.min(...members.map((m) => m.streak ?? 0));

export function newPet({ id, name, species, now }) {
  return {
    id, name, species,
    bornAt: now, at: now, lastWatched: now,
    needs: { fullness: 70, clean: 76, joy: 68, energy: 82 },
    health: 100, sick: false, xp: 0, streak: 0, bestStreak: 0,
    lastCare: null, forced: null, teamStreak: 0, lapsed: 0, diedAt: null, cause: null,
  };
}

/** The event in force at time t, or null. Deterministic, so everyone sees the same weather. */
export function eventAt(pet, t) {
  if (pet.forced && t >= pet.forced.from && t < pet.forced.until) {
    return { type: pet.forced.type, until: pet.forced.until };
  }
  const index = Math.floor((t - pet.bornAt) / EVENT_WINDOW);
  const start = pet.bornAt + index * EVENT_WINDOW;
  if (index < 1 || t >= start + EVENT_LENGTH) return null;
  const h = hash(`${pet.id}:${index}`);
  if (h % 100 < 30) return null;
  const types = Object.keys(EVENTS);
  return { type: types[(h >>> 8) % types.length], until: start + EVENT_LENGTH };
}

/** Advance the pet from pet.at to now. Mutates and returns it. */
export function simulate(pet, now) {
  const level = levelOf(pet.xp);
  while (pet.at < now && !pet.diedAt) {
    const dozing = pet.at >= pet.lastWatched + DOZE_AFTER_MS;
    const step = Math.min(dozing ? 60_000 : 5_000, now - pet.at);
    const minutes = (step / 60_000) * (dozing ? DOZE_FACTOR : 1);
    const event = dozing ? null : eventAt(pet, pet.at);

    for (const need of NEEDS) {
      const surge = event && EVENTS[event.type].need === need ? EVENTS[event.type].factor : 1;
      const lonely = need === 'joy' ? 1 + 0.5 * pet.lapsed : 1; // it misses whoever stopped committing
      const rate = DECAY[need] * surge * lonely * (1 + 0.05 * (level - 1));
      pet.needs[need] = clamp(pet.needs[need] - rate * minutes);
    }

    const critical = NEEDS.filter((n) => pet.needs[n] < CRITICAL);
    let drift = -5 * critical.length - (pet.sick ? 3 : 0);
    if (!drift && NEEDS.every((n) => pet.needs[n] > 35)) drift = 2;
    pet.health = clamp(pet.health + drift * minutes);
    if (pet.health < 45) pet.sick = true;

    pet.at += step;
    if (pet.health <= 0) {
      pet.diedAt = pet.at;
      pet.cause = NEEDS.reduce((a, b) => (pet.needs[a] <= pet.needs[b] ? a : b));
    }
  }
  if (pet.at < now) pet.at = now;
  return pet;
}

export function moodOf(pet) {
  if (pet.diedAt) return 'gone';
  if (pet.sick) return 'sick';
  const worst = NEEDS.reduce((a, b) => (pet.needs[a] <= pet.needs[b] ? a : b));
  if (pet.needs[worst] < 30) return { fullness: 'hungry', clean: 'dirty', joy: 'sad', energy: 'sleepy' }[worst];
  return NEEDS.every((n) => pet.needs[n] > 60) ? 'happy' : 'calm';
}

// ---- turns -----------------------------------------------------------------

export function newTurn(memberIds, now) {
  return { current: memberIds[0], last: null, startedAt: now };
}

/** Can uid act right now, and if not, when? */
export function turnFor(team, uid, now) {
  const { turn, members, challenge } = team;
  if (!members.some((m) => m.id === uid)) return { can: false, why: 'not-member' };
  if (challenge && challenge.expiresAt > now) return { can: false, why: 'busy', by: challenge.uid };
  const waited = now - turn.startedAt;
  if (members.length === 1) {
    if (!turn.last || waited >= SOLO_REST_MS) return { can: true, mode: turn.last ? 'solo' : 'turn' };
    return { can: false, why: 'resting', at: turn.startedAt + SOLO_REST_MS };
  }
  if (turn.current === uid) return { can: true, mode: 'turn' };
  if (turn.last === uid) {
    if (waited >= COVER_MS) return { can: true, mode: 'cover' };
    return { can: false, why: 'just-went', at: turn.startedAt + COVER_MS };
  }
  if (waited >= TURN_MS) return { can: true, mode: 'stepin' };
  return { can: false, why: 'waiting', at: turn.startedAt + TURN_MS };
}

export function passTurn(team, uid, now) {
  const i = team.members.findIndex((m) => m.id === uid);
  const next = team.members[(i + 1) % team.members.length];
  team.turn = { current: next.id, last: uid, startedAt: now };
}

/** A pet can say no. Returns the reason, or null. */
export function refusal(pet, action) {
  const { needs } = pet;
  if (pet.diedAt) return 'gone';
  if (action === 'feed' && needs.fullness > 90) return 'too-full';
  if (action === 'rest' && needs.energy > 90) return 'wide-awake';
  if (action === 'wash' && needs.clean > 92) return 'already-clean';
  if (action === 'play' && needs.energy < 12) return 'too-tired';
  if (action === 'play' && pet.sick) return 'too-sick';
  if (action === 'heal' && !pet.sick && pet.health > 80) return 'not-sick';
  return null;
}

// ---- care challenges ---------------------------------------------------------

export function makeChallenge(action, level, seed) {
  const rand = rng(seed);
  const kind = CARE[action].game;
  const hard = Math.min(level - 1, 8);
  if (kind === 'catch') {
    const count = 10 + hard;
    const gap = 820 - hard * 35;
    const items = Array.from({ length: count }, (_, id) => ({
      id, t: 1800 + id * gap, x: Math.round((rand() * 2 - 1) * 100) / 100, bad: rand() < 0.22 + hard * 0.015,
    }));
    if (items.every((i) => i.bad)) items[0].bad = false;
    return { kind, items, fall: 1500 - hard * 60, duration: 1800 + count * gap + 1500 };
  }
  if (kind === 'scrub') {
    const count = 6 + Math.ceil(hard / 2);
    return {
      kind, duration: 13_000 - hard * 400,
      spots: Array.from({ length: count }, (_, id) => ({ id, a: (id + rand() * 0.6) / count, h: rand() })),
    };
  }
  if (kind === 'memory') {
    const sequence = [];
    while (sequence.length < 4 + Math.ceil(hard / 2)) {
      const pad = Math.floor(rand() * 5);
      if (pad !== sequence.at(-1)) sequence.push(pad);
    }
    return { kind, sequence, step: 620 - hard * 30, duration: 22_000 };
  }
  const beats = [];
  let t = 2400;
  const base = (action === 'heal' ? 760 : 1050) - hard * 35;
  for (let i = 0; i < 8 + Math.floor(hard / 2); i++) {
    beats.push(Math.round(t));
    t += base * (rand() < 0.3 ? 0.62 : 1);
  }
  return { kind, beats, duration: beats.at(-1) + 900 };
}

/** Score raw player input from 0 to 1. The client never sends a score. */
export function scoreChallenge(ch, input, elapsed) {
  if (ch.kind === 'catch') {
    if (elapsed < ch.items.at(-1).t) return 0;
    const caught = new Set(input.caught ?? []);
    const good = ch.items.filter((i) => !i.bad);
    const hits = good.filter((i) => caught.has(i.id)).length;
    const bad = ch.items.filter((i) => i.bad && caught.has(i.id)).length;
    return clamp((hits - bad * 1.5) / good.length, 0, 1);
  }
  if (ch.kind === 'scrub') {
    const cleaned = new Set((input.cleaned ?? []).filter((id) => ch.spots.some((s) => s.id === id)));
    if (elapsed < cleaned.size * 200) return 0;
    const share = cleaned.size / ch.spots.length;
    const spare = clamp(1 - elapsed / (ch.duration + 1000), 0, 1);
    return clamp(share * (0.85 + spare * 0.6), 0, 1);
  }
  if (ch.kind === 'memory') {
    const taps = input.taps ?? [];
    if (elapsed < ch.sequence.length * ch.step) return 0;
    let right = 0;
    while (right < ch.sequence.length && taps[right] === ch.sequence[right]) right++;
    return right / ch.sequence.length;
  }
  if (elapsed < ch.beats.at(-1) - 300) return 0;
  const taps = [...(input.taps ?? [])].sort((a, b) => a - b);
  let total = 0;
  for (const beat of ch.beats) {
    let best = -1;
    taps.forEach((tap, i) => {
      if (Math.abs(tap - beat) <= 280 && (best < 0 || Math.abs(tap - beat) < Math.abs(taps[best] - beat))) best = i;
    });
    if (best < 0) continue;
    const off = Math.abs(taps.splice(best, 1)[0] - beat);
    total += off <= 100 ? 1 : off <= 180 ? 0.65 : 0.3;
  }
  return clamp((total - taps.length * 0.25) / ch.beats.length, 0, 1);
}

/** Apply a finished care action. Returns what changed, for the log and the UI. */
export function applyCare(pet, action, score, mode) {
  const care = CARE[action];
  const repeated = pet.lastCare === action;
  const effort = { turn: 1, stepin: 1, solo: 0.8, cover: 0.6 }[mode] ?? 1;
  const botched = score < 0.25;
  const gain = botched ? 4 : care.gain * (0.35 + 0.65 * score) * effort * (repeated ? 0.5 : 1);
  const before = levelOf(pet.xp);

  if (care.need === 'health') {
    pet.health = clamp(pet.health + gain);
    if (score >= 0.5) {
      pet.sick = false;
      pet.health = Math.max(pet.health, 50);
    }
  } else {
    pet.needs[care.need] = clamp(pet.needs[care.need] + gain);
  }
  for (const [need, delta] of Object.entries(care.side)) pet.needs[need] = clamp(pet.needs[need] + delta);
  if (botched) pet.needs.joy = clamp(pet.needs.joy - 8);

  pet.streak = score >= 0.7 ? pet.streak + 1 : 0;
  pet.bestStreak = Math.max(pet.bestStreak, pet.streak);
  const xp = Math.round((6 + 22 * score) * (1 + (Math.min(pet.streak, 10) + Math.min(pet.teamStreak, 10)) * 0.1));
  pet.xp += xp;
  pet.lastCare = action;
  const level = levelOf(pet.xp);
  return { action, score, gain: Math.round(gain), xp, repeated, botched, level, leveled: level > before, streak: pet.streak };
}
