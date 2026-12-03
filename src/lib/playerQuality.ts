import type { Color } from 'chess.js';
import { classifyWinDrop, moverWinPercent } from './winPercent';
import { DEFAULT_TUNING, type BotTuning, type QualityBand, type QualityProfile } from './types';

/**
 * Move-quality binning and the BinProp-style mixture built from it.
 *
 * The bands are the Lichess win%-drop thresholds (see `classifyWinDrop`), with the sub-1% cluster
 * promoted to its own `top` band because that is where style — not strength — should decide a move.
 * Everything here is pure: the assessment pass feeds it `QualitySample`s, and live selection asks it
 * what mixture of bands to reproduce.
 */

export const QUALITY_BANDS: QualityBand[] = ['top', 'within5', 'within10', 'within15', 'blunder'];

export const QUALITY_BAND_LABEL: Record<QualityBand, string> = {
  top: 'Top Stockfish', within5: 'Within -5% win', within10: 'Within -10% win',
  within15: 'Within -15% win', blunder: 'Worse than -15% win',
};

/** A band's position on the quality axis, used to tilt the mixture toward better moves. */
const BAND_SCORE: Record<QualityBand, number> = { top: 4, within5: 3, within10: 2, within15: 1, blunder: 0 };
/** Dirichlet prior (~9 pseudo-moves) so a small sample cannot claim 0% or 40% blunders. */
const BAND_ALPHA: Record<QualityBand, number> = { top: 2, within5: 3, within10: 2, within15: 1, blunder: 1 };
const FALLBACK_RANK_LOSS = [0, 1.5, 3.2, 5.0, 7.0, 9.2, 11.5, 14, 17, 21, 26, 31];

export type Phase = 'opening' | 'middlegame' | 'endgame';

/** One Stockfish line: `whiteCp`/`whiteMate` are already White-POV, and list order is the rank. */
export type ScoredLine = { uci: string; whiteCp: number; whiteMate: number | null };

/** One assessed position: where the player stood, what they played, and Stockfish's ranked replies. */
export type QualitySample = { fen: string; turn: Color; played: string; lines: ScoredLine[]; phase: Phase };

export type MixOptions = {
  /** 0 = ignore the measurement (best band only), 100 = follow it exactly. */
  fidelity?: number;
  /** 50 leaves the measured mix alone, 100 shifts everything to the best moves. */
  qualityShift?: number;
  /** 0 never realises the measured blunder band, 100 reproduces it in full. */
  blunderFidelity?: number;
  /** Blunder guard: how far into the blunder band the bot may reach. */
  guard?: number;
  phase?: Phase;
  /** 0..1, from the remaining clock against `troubleSeconds`. */
  timePressure?: number;
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const unit = (value: number | undefined, fallback: number) =>
  clamp(Number.isFinite(value as number) ? value as number : fallback, 0, 100) / 100;

function zeroBands(): Record<QualityBand, number> {
  return { top: 0, within5: 0, within10: 0, within15: 0, blunder: 0 };
}

function normalizeBands(counts: Record<QualityBand, number>): Record<QualityBand, number> {
  const total = QUALITY_BANDS.reduce((sum, band) => sum + Math.max(0, counts[band] || 0), 0);
  const out = zeroBands();
  if (total <= 0) { out.top = 1; return out; }
  for (const band of QUALITY_BANDS) out[band] = Math.max(0, counts[band] || 0) / total;
  return out;
}

function smoothBands(counts: Record<QualityBand, number>): Record<QualityBand, number> {
  const smooth = zeroBands();
  let total = 0;
  for (const band of QUALITY_BANDS) { smooth[band] = Math.max(0, counts[band] || 0) + BAND_ALPHA[band]; total += smooth[band]; }
  for (const band of QUALITY_BANDS) smooth[band] /= total;
  return smooth;
}

/**
 * Band of a move that gave up `loss` win%. Thresholds come from `classifyWinDrop`, so assessment,
 * post-game annotations and bot play can never drift apart.
 */
export function bandForLoss(loss: number, isEngineBest = false): QualityBand {
  switch (classifyWinDrop(loss, isEngineBest)) {
    case 'best': return 'top';
    case 'good': return 'within5';
    case 'inaccuracy': return 'within10';
    case 'mistake': return 'within15';
    default: return 'blunder';
  }
}

/** Chess phase from non-pawn material (same thresholds the motif profiler uses) and the move number. */
export function phaseOf(nonPawnMaterial: number, moveNumber: number): Phase {
  if (nonPawnMaterial > 45 && moveNumber < 9) return 'opening';
  if (nonPawnMaterial < 18) return 'endgame';
  return 'middlegame';
}


type Counters = {
  counts: Record<QualityBand, number>;
  byPhase: Record<Phase, Record<QualityBand, number>>;
  rankSum: number[];
  rankCount: number[];
  lossSum: number;
  lossCount: number;
  exactTop: number;
  outside: number;
};

function emptyCounters(): Counters {
  return {
    counts: zeroBands(),
    byPhase: { opening: zeroBands(), middlegame: zeroBands(), endgame: zeroBands() },
    rankSum: [], rankCount: [], lossSum: 0, lossCount: 0, exactTop: 0, outside: 0,
  };
}

function accumulate(counters: Counters, samples: QualitySample[]) {
  for (const sample of samples) {
    if (!sample.lines.length) continue;
    const wins = sample.lines.map((line) => moverWinPercent(sample.turn, line.whiteCp, line.whiteMate));
    const best = Math.max(...wins);
    const index = sample.lines.findIndex((line) => line.uci === sample.played);
    const isEngineBest = sample.lines[0]?.uci === sample.played;
    wins.forEach((win, rank) => {
      counters.rankSum[rank] = (counters.rankSum[rank] ?? 0) + Math.max(0, best - win);
      counters.rankCount[rank] = (counters.rankCount[rank] ?? 0) + 1;
    });
    if (isEngineBest) counters.exactTop += 1;
    if (index < 0) {
      // The player's move was outside Stockfish's list, so it is worse than the last line by construction.
      counters.outside += 1;
      counters.counts.blunder += 1;
      counters.byPhase[sample.phase].blunder += 1;
      continue;
    }
    const loss = Math.max(0, best - wins[index]);
    const band = bandForLoss(loss, isEngineBest);
    counters.counts[band] += 1;
    counters.byPhase[sample.phase][band] += 1;
    counters.lossSum += loss;
    counters.lossCount += 1;
  }
}

function rankCurve(counters: Counters): number[] {
  const means = counters.rankSum.map((sum, rank) => {
    const count = counters.rankCount[rank] ?? 0;
    return count > 0 ? sum / count : Number.NaN;
  }).filter((value) => Number.isFinite(value));
  if (means.length < 2) return [...FALLBACK_RANK_LOSS];
  // Deeper ranks cannot be better on average; a running max keeps the curve monotone.
  let running = 0;
  const monotone = means.map((value) => { running = Math.max(running, value); return Number(running.toFixed(2)); });
  // Pad so a rank lookup against a short sample never runs off the end of the curve.
  while (monotone.length < 8) monotone.push(Number((monotone[monotone.length - 1] + 4).toFixed(2)));
  return monotone;
}

/**
 * Turns assessed positions into the persisted `QualityProfile`: band shares, mean loss, the measured
 * rank -> win%-loss curve, and the same breakdown per game phase.
 */
export function summarizeQuality(
  samples: QualitySample[], meta: { depth?: number; lines?: number; ranAt?: string } = {},
): QualityProfile {
  const counters = emptyCounters();
  accumulate(counters, samples);
  const rankLoss = rankCurve(counters);
  const outsideLoss = clamp(rankLoss[rankLoss.length - 1] * 1.8, 20, 45);
  const total = counters.lossCount + counters.outside;
  const meanLoss = total > 0 ? (counters.lossSum + counters.outside * outsideLoss) / total : 0;
  const positions = QUALITY_BANDS.reduce((sum, band) => sum + counters.counts[band], 0);
  return {
    ranAt: meta.ranAt ?? new Date().toISOString(),
    depth: Math.round(meta.depth ?? 0),
    lines: Math.round(meta.lines ?? 0),
    positions,
    counts: { ...counters.counts },
    shares: smoothBands(counters.counts),
    meanLoss: Number(meanLoss.toFixed(2)),
    exactTop: positions > 0 ? counters.exactTop / positions : 0,
    outsideLines: positions > 0 ? counters.outside / positions : 0,
    rankLoss,
    outsideLoss: Number(outsideLoss.toFixed(2)),
    byPhase: {
      opening: smoothBands(counters.byPhase.opening),
      middlegame: smoothBands(counters.byPhase.middlegame),
      endgame: smoothBands(counters.byPhase.endgame),
    },
  };
}

/** Win% loss a Stockfish rank is expected to cost this player, from the measured curve. */
export function rankLossOf(profile: QualityProfile, rank: number | undefined): number {
  if (rank === undefined || !Number.isFinite(rank) || rank < 0) return profile.outsideLoss;
  const curve = profile.rankLoss?.length ? profile.rankLoss : FALLBACK_RANK_LOSS;
  return curve[Math.min(curve.length - 1, Math.round(rank))];
}

/**
 * The band mixture the bot should reproduce for this move.
 *
 * `fidelity` scales the whole measured mixture (0 collapses it onto the best band, which is how a bot
 * without a measurement behaves), `qualityShift` tilts it toward better bands, and the blunder band is
 * additionally gated by `blunderFidelity`, the blunder guard and the clock.
 */
export function mixBandWeights(profile: QualityProfile | undefined, options: MixOptions = {}): Record<QualityBand, number> {
  if (!profile) { const top = zeroBands(); top.top = 1; return top; }
  const fidelity = unit(options.fidelity, DEFAULT_TUNING.qualityFidelity);
  const beta = ((clamp(options.qualityShift ?? DEFAULT_TUNING.qualityShift, 0, 100) - 50) / 50) * 0.9;
  const phase = options.phase && profile.byPhase?.[options.phase] ? profile.byPhase[options.phase] : profile.shares;
  const tilted = zeroBands();
  for (const band of QUALITY_BANDS) {
    tilted[band] = Math.max(0, phase[band] ?? 0) * Math.exp(beta * BAND_SCORE[band]);
  }
  const blunderFidelity = unit(options.blunderFidelity, DEFAULT_TUNING.blunderFidelity);
  const guard = unit(options.guard, DEFAULT_TUNING.blunderGuard);
  const pressure = clamp(options.timePressure ?? 0, 0, 1);
  tilted.blunder *= blunderFidelity * (1 - guard * 0.75) * (0.6 + 0.8 * pressure);
  const measured = normalizeBands(tilted);
  const mixed = zeroBands();
  for (const band of QUALITY_BANDS) mixed[band] = measured[band] * fidelity;
  mixed.top += 1 - fidelity;
  return normalizeBands(mixed);
}

/** Probability the mixture assigns to a move that gave up `loss` win%. */
export function weightForLoss(
  loss: number, weights: Record<QualityBand, number>, isEngineBest = false,
): number {
  return Math.max(0, weights[bandForLoss(loss, isEngineBest)] ?? 0);
}

/** Total-variation distance between two band distributions (0 identical, 1 disjoint). */
export function bandDistance(a: Record<QualityBand, number>, b: Record<QualityBand, number>): number {
  return QUALITY_BANDS.reduce((sum, band) => sum + Math.abs((a[band] ?? 0) - (b[band] ?? 0)), 0) / 2;
}

/** Weighted draw; `rng` is injectable so a distribution can be tested with a fixed seed. */
export function pickWeighted<T>(items: T[], weights: number[], rng: () => number = Math.random): T {
  let total = 0;
  for (const weight of weights) total += Math.max(0, weight);
  if (!(total > 0)) return items[0];
  let draw = rng() * total;
  for (let index = 0; index < items.length; index++) {
    draw -= Math.max(0, weights[index]);
    if (draw < 0) return items[index];
  }
  return items[items.length - 1];
}

/** Clock pressure in 0..1, shared by the mixture and the blunder shaping. */
export function timePressureOf(remainingClockMs: number | undefined, tuning: BotTuning): number {
  const remaining = Number.isFinite(remainingClockMs as number) ? remainingClockMs as number : Infinity;
  const trouble = Math.max(5, tuning.troubleSeconds || DEFAULT_TUNING.troubleSeconds) * 1000;
  if (!Number.isFinite(remaining) || remaining >= trouble) return 0;
  return clamp(1 - remaining / trouble, 0, 1);
}

