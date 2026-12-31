// Three small goals a day, read from what the server already recorded. The day turns over
// with GitHub's (UTC), like the streaks.
const DAY = 86_400_000;

/** Pure part: progress visible in the team's log right now. */
export function readQuests(team, me, now) {
  const today = Math.floor(now / DAY);
  const mine = team.log.filter((e) => e.kind === 'care' && e.who === me.name && Math.floor(e.at / DAY) === today);
  const member = team.members.find((m) => m.id === me.id);
  return [
    { id: 'commit', icon: 'code', text: member?.github ? 'Commit on GitHub' : 'Link GitHub and commit', have: member?.today ? 1 : 0, goal: 1 },
    { id: 'care', icon: 'heal', text: `Look after ${team.pet.name} 3 times`, have: Math.min(3, mine.length), goal: 3 },
    { id: 'score', icon: 'target', text: 'Score 90% in one turn', have: mine.some((e) => e.score >= 0.9) ? 1 : 0, goal: 1 },
  ];
}

/** The log only holds the last 30 entries, so the best progress seen today is kept in this browser. */
export function questsFor(team, me, now, store = localStorage) {
  const day = Math.floor(now / DAY);
  const key = `quests:${me.id}`;
  let saved = {};
  try {
    saved = JSON.parse(store.getItem(key)) ?? {};
  } catch { /* start afresh */ }
  if (saved.day !== day || saved.pet !== team.pet.id) saved = { day, pet: team.pet.id, best: {}, done: false };
  const quests = readQuests(team, me, now).map((q) => ({ ...q, have: Math.max(q.have, saved.best[q.id] ?? 0) }));
  const done = quests.every((q) => q.have >= q.goal);
  const justFinished = done && !saved.done;
  const next = JSON.stringify({ ...saved, best: Object.fromEntries(quests.map((q) => [q.id, q.have])), done });
  if (next !== store.getItem(key)) store.setItem(key, next);
  return { quests, justFinished };
}
