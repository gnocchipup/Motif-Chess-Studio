import type { Result } from './lichessStats';

const dayLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const monthLabel = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' });

function periodStart(timestamp: number, interval: string) {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  if (interval === 'Weekly') date.setDate(date.getDate() - (date.getDay() + 6) % 7);
  if (interval === 'Monthly') date.setDate(1);
  if (interval === 'Yearly') date.setMonth(0, 1);
  return date.getTime();
}

export function trends(games: Result[], width: number) {
  const capacity = Math.max(1, Math.floor(width / 110));
  for (const interval of ['Daily', 'Weekly', 'Monthly', 'Yearly', 'All time']) {
    const groups = new Map<number, { M: number; L: number; count: number }>();
    for (const game of games) {
      const start = interval === 'All time' ? 0 : periodStart(game.date, interval);
      const group = groups.get(start) ?? { M: 0, L: 0, count: 0 };
      group.M += game.M;
      group.L += game.L;
      group.count++;
      groups.set(start, group);
      if (groups.size > capacity) break;
    }
    if (groups.size > capacity) continue;
    const points = [...groups].sort(([a], [b]) => a - b).map(([start, group]) => {
      const label = interval === 'All time' ? 'All time'
        : interval === 'Yearly' ? String(new Date(start).getFullYear())
        : interval === 'Monthly' ? monthLabel.format(start) : dayLabel.format(start);
      return { start, label, count: group.count, M: group.M / group.count, L: group.L / group.count };
    });
    return { interval, points };
  }
  throw new Error('No chart interval available');
}
