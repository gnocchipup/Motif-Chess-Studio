/**
 * "Did the model put the player's move in its shortlist?" — the one place the builder's agreement numbers
 * are computed.
 *
 * `top1` is the strict question: the model's highest-weight move *is* the move the player played. That is the
 * number the report has always shown, and it is a harsh test — in a position with six near-equal moves the
 * argmax is close to a coin flip, so a model can describe a player's distribution correctly and still
 * "disagree" half the time.
 *
 * `coverage` asks the softer question, which is the one that says whether the model is *ranking* like the
 * player: take candidates from the top of the weight list until their probabilities sum to `mass`, and ask
 * whether the player's move is inside that set. The set's own size is reported with it, because "the player's
 * move is in the 75 % set 81 % of the time" means something different when that set is two moves wide than
 * when it is six.
 *
 * Both read the *honest* view (`liveCandidateView`, which `buildDataset(..., false)` already applied): the
 * oracle hero line that training appends is never part of the pool, so the model is never credited with
 * selecting a move it could not have seen. `top1` is therefore identical to `evaluateModel(...).acc`, and the
 * denominator includes the positions where the player's move is missing from the pool — which is exactly why
 * `inPool` is reported next to it as the ceiling.
 */
import { predictSample } from './model';
import type { Dataset } from './features';
import { liveCandidateView } from './normalize';
import type { Color, V2Analyzed } from './types';

/** Cumulative-mass points the report's ladder is measured at. `1` is the pool ceiling by construction. */
export const COVERAGE_MASSES = [0.5, 0.75, 0.9, 1] as const;

/** The mass the "is the played move in the set?" question is asked at, in the draw table and the report. */
export const COVERAGE_FOCUS = 0.75;

export type CoveragePoint = {
  /** Cumulative probability mass the set has to reach (0..1). */
  mass: number;
  /** Share of positions whose played move is inside that set. */
  share: number;
  /** Mean number of moves the set contains, over every position. */
  setSize: number;
};

/** One held-out position, for the builder's draw table. Never persisted (the model stores scalars only). */
export type AgreementRow = {
  id: string;
  fen: string;
  /** The move the player actually played. */
  uci: string;
  san: string;
  color: Color;
  moveNo: number;
  /** The model's highest-weight move. */
  bestSan: string;
  bestUci: string;
  /** Probability the model gives the move that was played, and the one it prefers. */
  heroProb: number;
  bestProb: number;
  /** 1-based rank of the played move by weight; 0 when it is not in the pool at all. */
  rank: number;
  /** Is the played move inside the smallest top-weight set that reaches 75 %? */
  covered75: boolean;
};

export type AgreementStats = {
  n: number;
  /** Ceiling: share of positions where the played move is in the candidate pool at all. */
  inPool: number;
  top1: number;
  coverage: CoveragePoint[];
  /** Mean model probability of the played move, over the positions where it is in the pool. */
  meanHeroProb: number;
  /** Mean weight-rank of the played move (1 = the model's favourite). */
  meanHeroRank: number;
};

/**
 * Where the played move sits in the model's weight order, and how big the smallest top-weight set reaching
 * `mass` is. `covered` is `rank <= setSize`, and not a separate comparison with `mass`, so the two can never
 * disagree at the boundary.
 */
export function coverageOf(
  probs: number[], heroIdx: number, mass: number,
): { covered: boolean; setSize: number; rank: number; massBefore: number } {
  // Ties break on the candidate index, which is also how `predictSample` picks its argmax (first maximum).
  const order = probs.map((_, index) => index).sort((a, b) => probs[b] - probs[a] || a - b);
  const position = heroIdx >= 0 && heroIdx < probs.length ? order.indexOf(heroIdx) : -1;
  const rank = position + 1;
  let massBefore = 0;
  for (let index = 0; index < position; index++) massBefore += probs[order[index]];
  let cumulative = 0;
  let setSize = order.length;
  for (let index = 0; index < order.length; index++) {
    cumulative += probs[order[index]];
    if (cumulative >= mass - 1e-12) {
      setSize = index + 1;
      break;
    }
  }
  return { covered: rank > 0 && rank <= setSize, setSize, rank, massBefore };
}

/** Scalar agreement of a fitted model on `dataset`, plus the per-position rows behind it. */
export function agreementStats(
  dataset: Dataset, samples: V2Analyzed[], weight: Float64Array,
): { stats: AgreementStats; rows: AgreementRow[] } {
  const rows: AgreementRow[] = [];
  const hits = COVERAGE_MASSES.map(() => 0);
  const sizes = COVERAGE_MASSES.map(() => 0);
  const focus = COVERAGE_MASSES.indexOf(COVERAGE_FOCUS);
  let inPool = 0;
  let top1 = 0;
  let heroProbSum = 0;
  let heroRankSum = 0;
  let ranked = 0;

  for (let sample = 0; sample < dataset.nS; sample++) {
    const view = liveCandidateView(samples[sample]);
    const { best, probs } = predictSample(dataset, sample, weight);
    const heroIdx = dataset.heroIdx[sample];
    const points = COVERAGE_MASSES.map((mass) => coverageOf(probs, heroIdx, mass));
    points.forEach((point, index) => {
      if (point.covered) hits[index] += 1;
      sizes[index] += point.setSize;
    });
    if (heroIdx >= 0) {
      inPool += 1;
      heroProbSum += probs[heroIdx] ?? 0;
      heroRankSum += points[focus].rank;
      ranked += 1;
      if (best === heroIdx) top1 += 1;
    }
    const hero = heroIdx >= 0 ? view.cands[heroIdx] : undefined;
    const favourite = view.cands[best] ?? view.cands[0];
    rows.push({
      id: view.id,
      fen: view.fen,
      // Named the way the pool names it: the candidate's own SAN is what a solver reads, and a position's
      // `san` field can be empty (a synthetic sample, or a game whose move was recorded as UCI only).
      uci: hero?.uci ?? view.uci,
      san: hero?.san ?? view.san,
      color: view.color,
      moveNo: view.moveNo,
      bestSan: favourite?.san ?? favourite?.uci ?? '?',
      bestUci: favourite?.uci ?? '',
      heroProb: hero ? (probs[heroIdx] ?? 0) : 0,
      bestProb: probs[best] ?? 0,
      rank: points[focus].rank,
      covered75: points[focus].covered,
    });
  }

  const n = dataset.nS;
  return {
    stats: {
      n,
      inPool: n ? inPool / n : 0,
      top1: n ? top1 / n : 0,
      coverage: COVERAGE_MASSES.map((mass, index) => ({
        mass,
        share: n ? hits[index] / n : 0,
        setSize: n ? sizes[index] / n : 0,
      })),
      meanHeroProb: ranked ? heroProbSum / ranked : 0,
      meanHeroRank: ranked ? heroRankSum / ranked : 0,
    },
    rows,
  };
}

/**
 * What the bot *plays*, as opposed to what the model prefers: `picks` comes from `simulateMoves`, so the
 * gate's leak/blindness draws and the temperature draw are already applied. `heros[i]` is the played move's
 * candidate index for simulated position `i` (−1 when the pool does not contain it).
 */
export function playedAgreement(
  picks: number[][], probs: number[][], heros: number[],
): { share: number; insideSet75: number } {
  let total = 0;
  let matched = 0;
  let inside = 0;
  picks.forEach((seedPicks) => {
    seedPicks.forEach((pick, index) => {
      const hero = heros[index] ?? -1;
      total += 1;
      if (hero < 0) return;
      if (pick === hero) matched += 1;
      if (coverageOf(probs[index], hero, COVERAGE_FOCUS).covered) inside += 1;
    });
  });
  return { share: total ? matched / total : 0, insideSet75: total ? inside / total : 0 };
}

