const DAY = 86_400_000;

/** Pull [date, level, count] out of GitHub's public contribution calendar. The count sits in a separate tooltip. */
export function parseCalendar(html) {
  const counts = new Map();
  for (const [, cell, text] of html.matchAll(/<tool-tip\b[^>]*\bfor="([^"]+)"[^>]*>\s*([\d,]+) contribution/g)) {
    counts.set(cell, Number(text.replaceAll(',', '')));
  }
  const days = [];
  for (const [cell] of html.matchAll(/<td\b[^>]*\bContributionCalendar-day\b[^>]*>/g)) {
    const date = cell.match(/data-date="(\d{4}-\d\d-\d\d)"/)?.[1];
    const level = cell.match(/data-level="(\d)"/)?.[1];
    if (date && level) days.push([date, Number(level), counts.get(cell.match(/\bid="([^"]+)"/)?.[1]) ?? Number(level)]);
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

export const GRAPH_DAYS = 112;

/** What the garden and the GitHub panel show: the last 16 weeks, the best run and the year's total. */
export function historyFrom(days, now) {
  const byDate = new Map(days.map(([date, level, count]) => [date, [level, count]]));
  const recent = Array.from({ length: GRAPH_DAYS }, (_, i) => byDate.get(new Date(now - (GRAPH_DAYS - 1 - i) * DAY).toISOString().slice(0, 10)) ?? [0, 0]);
  let best = 0;
  let run = 0;
  for (const [, level] of days) {
    run = level > 0 ? run + 1 : 0;
    best = Math.max(best, run);
  }
  return {
    levels: recent.map(([level]) => level).join(''),
    counts: recent.map(([, count]) => count),
    best,
    total: days.reduce((sum, [, , count]) => sum + count, 0),
  };
}

export function createGithub(config, cache) {
  return {
    /** Null when there is no such user. Cached in Redis, so GitHub is asked at most every ten minutes. */
    async streak(login) {
      const { value } = await cache.read(`calendar:${login}`, 600, async () => {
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
      const now = Date.now();
      return value && { ...streakFrom(value, now), ...historyFrom(value, now) };
    },

    /** The public bio, read fresh: it is where a player proves an account is theirs. */
    async bio(login) {
      const res = await fetch(`${config.githubApiUrl}/users/${encodeURIComponent(login)}`, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'streakling' }, signal: AbortSignal.timeout(8000),
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
      return (await res.json()).bio ?? '';
    },
  };
}
