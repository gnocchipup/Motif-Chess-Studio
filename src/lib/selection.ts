import { moverWinPercent } from './winPercent';
import { DEFAULT_TUNING, type BotTuning, type QualityBand, type QualityProfile } from './types';
import {
  bandForLoss, mixBandWeights, pickWeighted, rankLossOf, timePressureOf, weightForLoss, type Phase,
} from './playerQuality';

/**
 * The bot's final choice among search-verified candidates.
 *
 * Two things decide a move: the *band* it belongs to (how much win% it gives up, measured against
 * Stockfish during profiling) and the bot's *style* within that band (learned motifs, salience,
 * attack ideas). The band mixture comes from the target player's own games, so a bot reproduces their
 * mix of good, loose and bad moves without converging on Stockfish's first choice.
 */

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export type BandCandidate = {
  uci: string;
  /** Searched score in pawns; only meaningful when the root was actually searched. */
  score: number;
  /** Motif + salience + attack blend, in the units the legacy selector used. */
  style: number;
  /** Stockfish MultiPV rank, when a ranking pass ran. */
  rank?: number;
  allowsMate: boolean;
  examined: boolean;
};

export type BandOptions = {
  profile?: QualityProfile;
  tuning: BotTuning;
  phase: Phase;
  /** 0..1 clock pressure, see `timePressureOf`. */
  timePressure?: number;
  /** 0..1 count of forcing moves in the position, used to shape blunders. */
  complexity?: number;
  randomness?: number;
  deterministic?: boolean;
  rng?: () => number;
};

export type BandChoice = {
  /** Index into the array passed in by the caller. */
  index: number;
  band: QualityBand;
  /** Estimated win% given up by the chosen move. */
  loss: number;
  weights: Record<QualityBand, number>;
  losses: number[];
};

/** Win% given up by playing `score` instead of `best`, using the same Lichess curve as the analysis. */
export function searchWinLoss(best: number, score: number): number {
  if (!Number.isFinite(best) || !Number.isFinite(score)) return 0;
  return Math.max(0, moverWinPercent('w', best * 100) - moverWinPercent('w', score * 100));
}

/**
 * Estimate the win% cost of a candidate. Our own search supplies the score; the measured rank curve
 * supplies Stockfish's view without reading a single engine score at play time.
 */
export function candidateLoss(
  candidate: BandCandidate, bestScore: number, profile: QualityProfile | undefined,
  sfShare: number, phase: Phase,
): number {
  const ownLoss = searchWinLoss(bestScore, candidate.score);
  if (!profile || candidate.rank === undefined) return ownLoss;
  const rankLoss = rankLossOf(profile, candidate.rank);
  const weight = clamp(sfShare, 0, 1);
  // A rank→loss curve is a global average, so it compresses the huge swings of an endgame (a win and
  // a draw are often just rank #1 vs #2). Averaging it with our own search used to dilute a confident
  // result — a win we saw clearly could be re-graded as a small loss by a compressed rank curve. In an
  // endgame take the more pessimistic of the two: our own score is never talked down, and the engine's
  // rank order is trusted at full `sfPreference` strength instead of the old 0.45 factor. (A true
  // win-vs-draw gap at adjacent ranks still needs the cp score or a tablebase; rank order can only
  // order, not measure, it.)
  if (phase === 'endgame') return Math.max(0, Math.max(ownLoss, weight * rankLoss));
  return Math.max(0, weight * rankLoss + (1 - weight) * ownLoss);
}

/** Band width in pawns used for the quality term inside a band (a band spans up to ~2.5 pawns). */
const BAND_TEMPERATURE = 0.35;

export function chooseBandCandidate(candidates: BandCandidate[], options: BandOptions): BandChoice {
  const rng = options.rng ?? Math.random;
  const tuning = options.tuning ?? DEFAULT_TUNING;
  const phase = options.phase ?? 'middlegame';
  const randomness = clamp(options.randomness ?? 0.38, 0, 1);
  const pressure = clamp(options.timePressure ?? timePressureOf(undefined, tuning), 0, 1);
  const complexity = clamp(options.complexity ?? 0.3, 0, 1);
  const sfShare = clamp(tuning.sfPreference ?? 50, 0, 100) / 100;

  // Root moves the search never reached carry no score, so they can never be banded or chosen.
  const usable = candidates.map((candidate, index) => ({ candidate, index })).filter(({ candidate }) => candidate.examined);
  const pool = usable.length ? usable : candidates.map((candidate, index) => ({ candidate, index }));
  // A move that gets mated must never be picked while any alternative exists, whatever the mixture says.
  const withoutMate = pool.filter(({ candidate }) => !candidate.allowsMate);
  const finalists = withoutMate.length ? withoutMate : pool;

  const bestScore = Math.max(...finalists.map(({ candidate }) => candidate.score));
  const losses = finalists.map(({ candidate }) => candidateLoss(candidate, bestScore, options.profile, sfShare, phase));
  // The band of the least-bad move defines "top" even when our own estimate is not exactly zero.
  const floor = Math.min(...losses);
  const bands = losses.map((loss) => bandForLoss(Math.max(0, loss - floor)));
  const bandBest = new Map<QualityBand, number>();
  finalists.forEach(({ candidate }, position) => {
    const current = bandBest.get(bands[position]);
    if (current === undefined || candidate.score > current) bandBest.set(bands[position], candidate.score);
  });

  const weights = mixBandWeights(options.profile, {
    fidelity: tuning.qualityFidelity,
    qualityShift: tuning.qualityShift,
    blunderFidelity: tuning.blunderFidelity,
    guard: tuning.blunderGuard,
    phase,
    timePressure: pressure,
  });
  const styleTemperature = 0.08 + randomness * 2.15;

  const scores = finalists.map(({ candidate }, position) => {
    const band = bands[position];
    const bandCeiling = bandBest.get(band) ?? candidate.score;
    const quality = Math.exp(-Math.max(0, bandCeiling - candidate.score) / BAND_TEMPERATURE);
    const style = Math.exp(candidate.style / styleTemperature);
    // Human blunders cluster just past the threshold, not at the bottom of the band, and get likelier
    // on a short clock or in a sharp position.
    const shaping = band === 'blunder'
      ? Math.exp(-Math.max(0, losses[position] - 15) / 8) * (0.7 + 0.6 * complexity) * (0.55 + 0.9 * pressure)
      : 1;
    return Math.max(0, weightForLoss(losses[position] - floor, weights) * quality * style * shaping) + 1e-9;
  });

  let pick = losses.indexOf(Math.min(...losses));
  const totalWeight = scores.reduce((sum, score) => sum + score, 0);
  if (totalWeight > 1e-6) {
    pick = scores.indexOf(Math.max(...scores));
    if (!options.deterministic && finalists.length > 1) {
      // Draw by index, never by weight value: equal weights must stay distinct candidates.
      pick = pickWeighted(scores.map((_, index) => index), scores, rng);
    }
  }
  return {
    index: finalists[pick].index,
    band: bands[pick],
    loss: Number(losses[pick].toFixed(2)),
    weights,
    losses,
  };
}

/** Share of the position that is forcing, used to make blunders more likely in sharp play. */
export function forcingComplexity(forcing: number, legal: number): number {
  if (legal <= 0) return 0;
  return clamp(Math.max(forcing / 6, legal >= 34 ? 0.35 : 0), 0, 1);
}
