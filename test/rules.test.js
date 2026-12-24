import { describe, expect, it } from 'vitest';
import { parseCalendar, streakFrom } from '../server/github.js';
import * as R from '../shared/rules.js';

const T0 = 1_700_000_000_000;
const pet = (over = {}) => ({ ...R.newPet({ id: 'p1', name: 'Bo', species: 'fox', now: T0 }), ...over });
const team = (ids, over = {}) => ({
  members: ids.map((id) => ({ id, name: id })), challenge: null, turn: R.newTurn(ids, T0), ...over,
});

describe('neglect', () => {
  it('kills a watched pet that nobody cares for, within half an hour', () => {
    const p = pet({ lastWatched: T0 + 3_600_000 });
    R.simulate(p, T0 + 5 * 60_000);
    expect(p.diedAt).toBeNull();
    R.simulate(p, T0 + 30 * 60_000);
    expect(p.diedAt).toBeGreaterThan(T0);
    expect(p.cause).toBeTruthy();
  });

  it('lets an unwatched pet doze through a night', () => {
    const p = R.simulate(pet(), T0 + 8 * 3_600_000);
    expect(p.diedAt).toBeNull();
    expect(p.needs.fullness).toBeLessThan(50);
  });

  it('gives the same result in one jump or many small ones', () => {
    const once = R.simulate(pet({ lastWatched: T0 + 1e9 }), T0 + 600_000);
    const often = pet({ lastWatched: T0 + 1e9 });
    for (let t = T0; t <= T0 + 600_000; t += 5_000) R.simulate(often, t);
    expect(often.health).toBeCloseTo(once.health, 5);
    expect(often.needs.joy).toBeCloseTo(once.needs.joy, 5);
  });

  it('makes a forced event bite harder than calm weather', () => {
    const calm = R.simulate(pet(), T0 + 60_000);
    const storm = R.simulate(pet({ forced: { type: 'storm', from: T0, until: T0 + 60_000 } }), T0 + 60_000);
    expect(storm.needs.joy).toBeLessThan(calm.needs.joy - 5);
  });
});

describe('turns', () => {
  it('gives the current caretaker an exclusive window, then opens it to others', () => {
    const t = team(['a', 'b', 'c']);
    expect(R.turnFor(t, 'a', T0).can).toBe(true);
    expect(R.turnFor(t, 'b', T0)).toMatchObject({ can: false, why: 'waiting' });
    expect(R.turnFor(t, 'b', T0 + R.TURN_MS)).toMatchObject({ can: true, mode: 'stepin' });
  });

  it('never lets one person go twice in a row until a long wait', () => {
    const t = team(['a', 'b']);
    R.passTurn(t, 'a', T0);
    expect(t.turn.current).toBe('b');
    expect(R.turnFor(t, 'a', T0 + R.TURN_MS)).toMatchObject({ can: false, why: 'just-went' });
    expect(R.turnFor(t, 'a', T0 + R.COVER_MS)).toMatchObject({ can: true, mode: 'cover' });
  });

  it('makes a solo team rest, and blocks everyone during a challenge', () => {
    const solo = team(['a']);
    R.passTurn(solo, 'a', T0);
    expect(R.turnFor(solo, 'a', T0 + 1000).can).toBe(false);
    expect(R.turnFor(solo, 'a', T0 + R.SOLO_REST_MS).can).toBe(true);
    const busy = team(['a', 'b'], { challenge: { uid: 'a', expiresAt: T0 + 9000 } });
    expect(R.turnFor(busy, 'a', T0).why).toBe('busy');
    expect(R.turnFor(busy, 'x', T0).why).toBe('not-member');
  });
});

describe('challenges', () => {
  const perfect = {
    catch: (c) => ({ caught: c.items.filter((i) => !i.bad).map((i) => i.id) }),
    scrub: (c) => ({ cleaned: c.spots.map((s) => s.id) }),
    memory: (c) => ({ taps: c.sequence }),
    rhythm: (c) => ({ taps: c.beats }),
  };
  it.each(Object.keys(R.CARE))('%s: perfect play wins, doing nothing scores zero', (action) => {
    for (const level of [1, 5, 20]) {
      const c = R.makeChallenge(action, level, 42);
      expect(R.makeChallenge(action, level, 42)).toEqual(c);
      expect(R.scoreChallenge(c, perfect[c.kind](c), c.kind === 'scrub' ? c.duration / 2 : c.duration)).toBeGreaterThan(0.85);
      expect(R.scoreChallenge(c, {}, c.duration)).toBe(0);
    }
  });

  it('rejects an answer that arrives faster than a person could play', () => {
    for (const action of Object.keys(R.CARE)) {
      const c = R.makeChallenge(action, 3, 7);
      expect(R.scoreChallenge(c, perfect[c.kind](c), 50)).toBe(0);
    }
  });

  it('punishes catching everything and mashing the beat', () => {
    const c = R.makeChallenge('feed', 6, 3);
    const all = R.scoreChallenge(c, { caught: c.items.map((i) => i.id) }, c.duration);
    expect(all).toBeLessThan(1);
    const r = R.makeChallenge('rest', 1, 3);
    const mash = Array.from({ length: 80 }, (_, i) => i * (r.duration / 80));
    expect(R.scoreChallenge(r, { taps: mash }, r.duration)).toBeLessThan(0.2);
  });
});

describe('streaks', () => {
  const now = Date.parse('2026-12-24T10:00:00Z');
  it('counts days in a row, and keeps yesterday’s streak open until today ends', () => {
    expect(streakFrom([['2026-12-22', 1], ['2026-12-23', 3]], now)).toMatchObject({ streak: 2, today: false });
    expect(streakFrom([['2026-12-22', 1], ['2026-12-23', 3], ['2026-12-24', 1]], now)).toMatchObject({ streak: 3, today: true });
    expect(streakFrom([['2026-12-22', 1], ['2026-12-23', 0]], now).streak).toBe(0);
  });
  it('reads GitHub’s calendar markup whatever order the attributes come in', () => {
    const html = '<td data-level="0" class="ContributionCalendar-day" data-date="2026-12-24"></td><td data-date="2026-12-23" data-level="4" class="ContributionCalendar-day x">';
    expect(parseCalendar(html)).toEqual([['2026-12-23', 4, 4], ['2026-12-24', 0, 0]]);
  });
  it('grows with the team streak and shrinks when it breaks', () => {
    expect([0, 3, 7, 40].map(R.stageOf)).toEqual(['baby', 'young', 'grown', 'grown']);
    expect(R.teamStreakOf([{ streak: 12 }, { streak: 2 }])).toBe(2);
    expect(R.teamStreakOf([{ streak: 12 }, {}])).toBe(0);
  });
});

describe('care', () => {
  it('halves the effect of repeating the same care', () => {
    const p = pet({ needs: { fullness: 10, clean: 80, joy: 80, energy: 80 } });
    expect(R.applyCare(p, 'feed', 1, 'turn').gain).toBe(30);
    expect(R.applyCare(p, 'feed', 1, 'turn').gain).toBe(15);
  });

  it('cures sickness only when the medicine goes down well', () => {
    const p = pet({ sick: true, health: 20 });
    R.applyCare(p, 'heal', 0.3, 'turn');
    expect(p.sick).toBe(true);
    R.applyCare(p, 'heal', 0.9, 'turn');
    expect(p.sick).toBe(false);
    expect(p.health).toBeGreaterThanOrEqual(50);
  });

  it('lets the pet refuse', () => {
    const p = pet({ needs: { fullness: 95, clean: 50, joy: 50, energy: 5 } });
    expect(R.refusal(p, 'feed')).toBe('too-full');
    expect(R.refusal(p, 'play')).toBe('too-tired');
    expect(R.refusal(p, 'wash')).toBeNull();
  });
});
