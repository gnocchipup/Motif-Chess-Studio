import type { Result } from './lichessStats';

export const ranges = ['1M', '3M', '6M', 'YTD', '1Y', 'ALL'] as const;
export const intervals = ['Auto', 'Daily', 'Weekly', 'Monthly', 'Quarterly', 'Yearly'] as const;
export type Period = typeof intervals[number];
export type DateRange = typeof ranges[number];

export function rangeStart(range: DateRange, now = new Date()) {
  if (range === 'ALL') return -Infinity;
  const year = now.getFullYear();
  if (range === 'YTD') return new Date(year, 0, 1).getTime();
  const month = now.getMonth() - (range === '1Y' ? 12 : parseInt(range, 10));
  // Clamp to the last day of the target month, including leap years.
  const last = new Date(year, month + 1, 0).getDate();
  return new Date(year, month, Math.min(now.getDate(), last)).getTime();
}

const dayLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const monthLabel = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' });

function periodStart(timestamp: number, interval: string) {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  if (interval === 'Weekly') date.setDate(date.getDate() - (date.getDay() + 6) % 7);
  if (interval === 'Monthly') date.setDate(1);
  if (interval === 'Quarterly') date.setMonth(Math.floor(date.getMonth() / 3) * 3, 1);
  if (interval === 'Yearly') date.setMonth(0, 1);
  return date.getTime();
}

export function trends(games: Result[], width: number, period: Period = 'Auto') {
  const capacity = period === 'Auto' ? Math.max(1, Math.floor(width / 110)) : Infinity;
  for (const interval of period === 'Auto' ? [...intervals.slice(1), 'All time'] : [period]) {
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
        : interval === 'Quarterly' ? 'Q' + (1 + new Date(start).getMonth() / 3) + ' ' + new Date(start).getFullYear()
        : interval === 'Monthly' ? monthLabel.format(start) : dayLabel.format(start);
      return { start, label, count: group.count, M: group.M / group.count, L: group.L / group.count };
    });
    return { interval, points };
  }
  throw new Error('No chart interval available');
}
