import { expect, it } from 'vitest';
import { questsFor } from '../client/src/quests.js';

const DAY = 86_400_000;
const now = 20_000 * DAY + 5_000_000;
const me = { id: 'u1', name: 'maya' };
const care = (score, at = now) => ({ kind: 'care', who: 'maya', score, at });
const team = (log, today = false) => ({ pet: { id: 'p1', name: 'Miso' }, members: [{ id: 'u1', name: 'maya', github: 'maya', today }], log });
const memory = () => {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) };
};
const have = ({ quests }) => quests.map((q) => q.have);

it('counts only my care from today', () => {
  const log = [care(0.5), { ...care(1), who: 'sam' }, care(1, now - DAY)];
  expect(have(questsFor(team(log), me, now, memory()))).toEqual([0, 1, 0]);
});

it('keeps progress after the log rolls over, and starts again the next day', () => {
  const store = memory();
  questsFor(team([care(0.95), care(0.4)]), me, now, store);
  expect(have(questsFor(team([]), me, now, store))).toEqual([0, 2, 1]);
  expect(have(questsFor(team([]), me, now + DAY, store))).toEqual([0, 0, 0]);
});

it('announces finishing every quest once', () => {
  const store = memory();
  const all = team([care(0.95), care(0.4), care(0.4)], true);
  expect(questsFor(all, me, now, store).justFinished).toBe(true);
  expect(questsFor(all, me, now, store).justFinished).toBe(false);
});
