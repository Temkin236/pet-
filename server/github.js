const DAY = 86_400_000;

/** Pull [date, level] pairs out of GitHub's public contribution calendar. */
export function parseCalendar(html) {
  const days = [];
  for (const [cell] of html.matchAll(/<td\b[^>]*\bContributionCalendar-day\b[^>]*>/g)) {
    const date = cell.match(/data-date="(\d{4}-\d\d-\d\d)"/)?.[1];
    const level = cell.match(/data-level="(\d)"/)?.[1];
    if (date && level) days.push([date, Number(level)]);
  }
  return days.sort(([a], [b]) => (a < b ? -1 : 1));
}

/** Days in a row with a contribution. Today still counts as open until it ends. */
export function streakFrom(days, now) {
  const active = new Set(days.filter(([, level]) => level > 0).map(([date]) => date));
  const key = (t) => new Date(t).toISOString().slice(0, 10);
  const today = active.has(key(now));
  let streak = 0;
  for (let t = today ? now : now - DAY; active.has(key(t)); t -= DAY) streak++;
  const week = Array.from({ length: 7 }, (_, i) => active.has(key(now - (6 - i) * DAY)));
  return { streak, today, week };
}

export function createGithub(config, cache) {
  return {
    /** Null when there is no such user. Cached in Redis, so GitHub is asked at most every ten minutes. */
    async streak(login) {
      const { value } = await cache.read(`streak:${login}`, 600, async () => {
        const res = await fetch(`${config.githubUrl}/users/${encodeURIComponent(login)}/contributions`, {
          headers: { accept: 'text/html', 'x-requested-with': 'XMLHttpRequest' }, signal: AbortSignal.timeout(8000),
        });
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
        const days = parseCalendar(await res.text());
        if (!days.length) throw new Error('GitHub sent no calendar');
        return days;
      }, 'streak');
      // The calendar is what's cached; the streak is worked out fresh, so midnight counts.
      return value && streakFrom(value, Date.now());
    },
  };
}
