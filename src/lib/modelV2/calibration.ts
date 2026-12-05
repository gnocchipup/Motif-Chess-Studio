/**
 * Win%-loss calibration: the one definition of "how much did this move cost", shared by the gate, the
 * builder's report and the tests.
 *
 * Unit: `loss` is in win% points (0..100). Every loss here is computed from **mover-POV** centipawns, so
 * `lossOf(best, cand)` is positive for a worse move and the numbers line up with the app's existing Lichess
 * thresholds (`classifyWinDrop`: 5 / 10 / 15 win%).
 */
import { whiteWinPercent } from '../winPercent';
import { heroCand, type V2Analyzed, type V2Calibration, type V2Cand } from './types';

/** A win% difference in [-1, 1] multiplied by this is a difference in win% points. */
export const WINPTS = 50;

export const THRESHOLDS = [5, 10, 20, 40] as const;
export const HIST_BUCKETS: [number, number, string][] = [
  [0, 5, '0–5'],
  [5, 10, '5–10'],
  [10, 20, '10–20'],
  [20, 40, '20–40'],
  [40, Infinity, '40+'],
];

/**
 * What a freshly trained model starts with. The builder replaces these by a measured sweep over the held-out
 * games (`tuneGateOnHoldout`), so these values only matter if that sweep is skipped.
 */
export const DEFAULT_V2_CALIBRATION: V2Calibration = {
  floor: 20,
  leak: 0.5,
  typicalLoss: 2.3,
  blunderLevel: 0,
  missMode: 'max',
  useMotifMiss: true,
  missCalibrated: false,
};

/** Win% (0..100) for the side the centipawns belong to. */
export function winPercentOf(cp: number): number {
  return whiteWinPercent(cp);
}

export function lossOf(bestCp: number, cp: number): number {
  return Math.max(0, winPercentOf(bestCp) - winPercentOf(cp));
}

/** Loss of every candidate relative to the best (rank-1) candidate. */
export function lossesFor(cands: V2Cand[]): number[] {
  const best = cands.length ? cands[0].cp : 0;
  return cands.map((cand) => lossOf(best, cand.cp));
}

export function heroLoss(sample: V2Analyzed): number {
  const hero = heroCand(sample);
  if (!hero) return NaN;
  return lossOf(sample.cands.length ? sample.cands[0].cp : 0, hero.cp);
}

export function meanHeroLoss(samples: V2Analyzed[]): number {
  const losses = samples.map(heroLoss).filter((value) => Number.isFinite(value));
  return losses.length ? losses.reduce((sum, value) => sum + value, 0) / losses.length : 0;
}

export type SeverityStats = {
  n: number;
  /** Share of moves above each threshold (5 / 10 / 20 / 40 win%). */
  over: Record<number, number>;
  mean: number;
  median: number;
  p95: number;
  hist: Record<string, number>;
};

export function severity(losses: number[]): SeverityStats {
  const n = losses.length;
  const sorted = [...losses].sort((a, b) => a - b);
  const quantile = (p: number) => (n ? sorted[Math.min(n - 1, Math.floor(p * n))] : 0);
  return {
    n,
    over: Object.fromEntries(THRESHOLDS.map((threshold) => [threshold, n ? losses.filter((loss) => loss > threshold).length / n : 0])),
    mean: n ? losses.reduce((sum, value) => sum + value, 0) / n : 0,
    median: n ? quantile(0.5) : 0,
    p95: n ? quantile(0.95) : 0,
    hist: Object.fromEntries(HIST_BUCKETS.map(([low, high, label]) => [
      label, n ? losses.filter((loss) => loss >= low && loss < high).length / n : 0,
    ])),
  };
}

/**
 * Distance between two severity tables (lower = closer): 1 pp of disagreement on each >5/>10/>20/>40 share
 * costs 1 point, 1 win% of mean costs 0.5, 1 win% of p95 costs 0.2. This is what the gate sweep minimises.
 */
export function histDistance(a: SeverityStats, b: SeverityStats): number {
  let distance = 0;
  for (const threshold of THRESHOLDS) distance += Math.abs(a.over[threshold] - b.over[threshold]) * 100;
  distance += 0.5 * Math.abs(a.mean - b.mean);
  distance += 0.2 * Math.abs(a.p95 - b.p95);
  return distance;
}

export function severityRow(label: string, stats: SeverityStats): string {
  return label.padEnd(28)
    + THRESHOLDS.map((threshold) => `${(stats.over[threshold] * 100).toFixed(1)}%`.padStart(9)).join('')
    + stats.mean.toFixed(2).padStart(9)
    + stats.median.toFixed(2).padStart(9)
    + stats.p95.toFixed(2).padStart(9);
}

export const SEVERITY_HEADER = ''.padEnd(28)
  + THRESHOLDS.map((threshold) => `>${threshold}`.padStart(9)).join('')
  + 'mean'.padStart(9) + 'median'.padStart(9) + 'p95'.padStart(9);
