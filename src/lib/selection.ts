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
  /**
   * Pawns of material the tactical search *proved* this move gives up (a reply it searched wins the
   * piece). 0 when the search found nothing forced, not a claim that the move is safe.
   */
  materialLoss?: number;
  /**
   * Win% this move gives up according to the engine's own MultiPV scores, measured against the same
   * Lichess curve the profile was built with. Undefined when no engine pass ran.
   */
  sfLoss?: number;
  /** Option B: the engine's first choice, exempt from the gate and from the material tier. */
  exempt?: boolean;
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
 * Estimate the win% cost of a candidate. Three sources, in order of trust:
 *
 * 1. `sfLoss` — the engine's own cp values, measured with the same Lichess curve the profile was built
 *    with. It replaces the rank→loss curve, which is only an average: it reads "third best ≈ 3 win%"
 *    even in a position where the third best move loses a rook.
 * 2. The profile's measured rank → loss curve, blended with our own search score.
 * 3. Our own search score alone (no profile, or a move outside the engine's list).
 *
 * Our own search is the noisier estimator, so it may raise an estimate but never lower a measured one.
 */
export function candidateLoss(
  candidate: BandCandidate, bestScore: number, profile: QualityProfile | undefined,
  sfShare: number, phase: Phase,
): number {
  const ownLoss = searchWinLoss(bestScore, candidate.score);
  const weight = clamp(sfShare, 0, 1);
  if (candidate.sfLoss !== undefined) {
    const measured = Math.max(0, candidate.sfLoss);
    return Math.max(0, Math.max(measured, weight * measured + (1 - weight) * ownLoss));
  }
  if (!profile || candidate.rank === undefined) return ownLoss;
  const rankLoss = rankLossOf(profile, candidate.rank);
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

/**
 * How far into the estimated loss the bot may reach, in win%.
 *
 * `blunderGuard` was only used as a *weight* on the blunder band, so it decided how *often* a bad
 * move appeared, never how bad that move could be — a bot with a 5% blunder share still had a 5%
 * chance of throwing a whole piece. The guard now also bounds the severity: 0 reaches deep into the
 * band, 100 stops at the blunder line itself.
 */
export function blunderReach(guardPercent: number | undefined): number {
  const guard = clamp(guardPercent ?? DEFAULT_TUNING.blunderGuard, 0, 100) / 100;
  return 15 + (1 - guard) * 30;
}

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
  const noMate = withoutMate.length ? withoutMate : pool;
  const bestScore = Math.max(...noMate.map(({ candidate }) => candidate.score));
  const scored = noMate.map((entry) => ({
    ...entry,
    loss: candidateLoss(entry.candidate, bestScore, options.profile, sfShare, phase),
  }));
  // The guard's reach is a hard ceiling: while any candidate is inside it, a move past it is never
  // played. This is measured on the estimated loss, so it holds for measured and unmeasured bots.
  const reach = blunderReach(tuning.blunderGuard);
  const insideReach = scored.filter((entry) => entry.loss <= reach);
  const reachable = insideReach.length ? insideReach : scored;
  // A move the search itself refuted by winning material is treated like a move that allows mate: it
  // is not played while something materially safe is available. The measured mixture may still choose
  // a loose move — that is the personality — but "hangs a piece" is not a style choice, and the band
  // weights alone were never enough to stop it (a fat blunder share reproduced exactly that).
  const materialSafe = reachable.filter(({ candidate }) => candidate.exempt || (candidate.materialLoss ?? 0) < 2);
  const finalists = materialSafe.length ? materialSafe : reachable;

  const losses = finalists.map((entry) => entry.loss);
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
