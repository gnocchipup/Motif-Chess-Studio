/**
 * Motif-aware "blindness": which bad moves does the player fail to notice?
 *
 * A bad candidate is one whose win% loss exceeds the gate's floor. Its **hidden** motifs are the BinProp
 * motifs that are off right after the move (`bitsA`) but on at the end of the engine's principal variation
 * (`bitsB`) — i.e. the refutation only becomes visible once you calculate the line.
 *
 * Per-motif miss rates are fitted on the player's games: every bad candidate carrying motif m contributes
 * one trial, and a hit when the player actually played it. The raw rate is shrunk toward the global rate
 * with a pseudo-count (20), so a motif seen three times cannot claim a 100 % miss rate.
 *
 * At play time the gate "misses" a bad candidate with that probability; otherwise it notices the problem and
 * removes it. This is how a bot reproduces *which kinds* of mistakes its player makes instead of a flat
 * error rate.
 */
import { lossesFor } from './calibration';
import { winChance } from './features';
import { withHeroLine } from './normalize';
import type { MissMode, V2Analyzed } from './types';

export type MissModel = {
  missRates: number[];
  /** Global per-candidate miss rate; also the fallback for unseen or empty motif sets. */
  missGlobal: number;
  /** [trials, hits] per motif, for the report. */
  missCounts: [number, number][];
  pseudo: number;
};

/** Indices of motifs that are off in `bitsA` but on in `bitsB` ("hidden until the PV plays out"). */
export function hiddenMotifIndices(cand: { bitsA?: number; bitsB?: number }, nMotifs: number): number[] {
  if (!nMotifs) return [];
  const a = cand.bitsA ?? 0;
  const b = cand.bitsB ?? 0;
  const hidden: number[] = [];
  for (let motif = 0; motif < nMotifs; motif++) {
    if (((b >>> motif) & 1) === 1 && ((a >>> motif) & 1) === 0) hidden.push(motif);
  }
  return hidden;
}

export type FitMissOptions = {
  /** Win% points: candidates above this are "bad". */
  floor: number;
  nMotifs: number;
  /** Shrinkage pseudo-count (default 20). */
  pseudo?: number;
};

export function fitMissRates(samples: V2Analyzed[], opt: FitMissOptions): MissModel {
  const pseudo = opt.pseudo ?? 20;
  const trials = new Float64Array(opt.nMotifs);
  const hits = new Float64Array(opt.nMotifs);
  let globalTrials = 0;
  let globalHits = 0;
  for (const raw of samples) {
    const sample = withHeroLine(raw);
    const losses = lossesFor(sample.cands);
    for (let index = 0; index < sample.cands.length; index++) {
      if (losses[index] <= opt.floor) continue;
      const hit = sample.heroIdx === index;
      globalTrials += 1;
      if (hit) globalHits += 1;
      for (const motif of hiddenMotifIndices(sample.cands[index], opt.nMotifs)) {
        trials[motif] += 1;
        if (hit) hits[motif] += 1;
      }
    }
  }
  const global = globalTrials ? globalHits / globalTrials : 0;
  const missRates = new Array<number>(opt.nMotifs);
  const missCounts: [number, number][] = [];
  for (let motif = 0; motif < opt.nMotifs; motif++) {
    missRates[motif] = (hits[motif] + pseudo * global) / (trials[motif] + pseudo);
    missCounts.push([trials[motif], hits[motif]]);
  }
  return { missRates, missGlobal: global, missCounts, pseudo };
}

export type MissSource = {
  missRates?: number[];
  missGlobal?: number;
  /** False ignores the per-motif rates and uses the global rate only. */
  useMotifs?: boolean;
  /**
   * Optional probability calibration. The fitted rates are *play* rates, but a gate that keeps the
   * candidate with that probability double-discounts it: the model already gives the move a low
   * probability. With `calibrated`, the keep probability is min(1, rate / modelProb).
   */
  calibrated?: boolean;
  /** Model probabilities for this position (required by `calibrated`). */
  modelProbs?: number[];
};

export function missRateFor(hidden: number[], miss: MissSource, mode: MissMode = 'max'): number {
  const global = miss.missGlobal ?? 0;
  if (!miss.useMotifs || !miss.missRates || !hidden.length) return global;
  const rates = hidden.map((motif) => miss.missRates![motif] ?? global);
  if (mode === 'noisyOr') {
    let survive = 1;
    for (const rate of rates) survive *= 1 - Math.min(1, rate);
    return 1 - survive;
  }
  return Math.max(...rates);
}

export type GateContext = {
  /** Seconds left for the mover, as reported by the clock. */
  clock?: number;
  /** Candidates within 10 win% of the best. */
  nClose: number;
  bestCp: number;
};

/**
 * Small bounded multipliers on the miss rate: time trouble, more near-equal candidates (more room to pick
 * the wrong one) and decided positions (played less carefully). Clipped to [0.5, 2].
 */
export function contextMultiplier(ctx: GateContext): number {
  let multiplier = 1;
  if (ctx.clock !== undefined) {
    if (ctx.clock < 5) multiplier *= 1.5;
    else if (ctx.clock < 10) multiplier *= 1.3;
    else if (ctx.clock < 20) multiplier *= 1.15;
    else if (ctx.clock > 60) multiplier *= 0.95;
  }
  multiplier *= 1 + Math.min(0.4, 0.08 * Math.max(0, ctx.nClose - 1));
  if (Math.abs(winChance(ctx.bestCp)) > 0.6) multiplier *= 1.15;
  return Math.min(2, Math.max(0.5, multiplier));
}

/** Miss rate after context and `blunderLevel` scaling; `blunderLevel` 0 means "never miss". */
export function effectiveMissRate(base: number, ctx: GateContext, blunderLevel: number): number {
  if (blunderLevel <= 0) return 0;
  return Math.min(0.95, Math.max(0, base * contextMultiplier(ctx) * blunderLevel));
}

/** Probability that a bad candidate stays in the pool (literal or importance-weighted). */
export function keepProbability(raw: number, modelProb: number, ctx: GateContext, blunderLevel: number, calibrated: boolean): number {
  const scaled = effectiveMissRate(raw, ctx, blunderLevel);
  if (!calibrated) return scaled;
  if (scaled <= 0) return 0;
  return Math.min(1, scaled / Math.max(1e-9, modelProb));
}

/** Pseudo-count shrinkage (exposed for tests). */
export function shrinkRate(hits: number, trials: number, global: number, pseudo = 20): number {
  return (hits + pseudo * global) / (trials + pseudo);
}
