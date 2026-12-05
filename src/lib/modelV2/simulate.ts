/**
 * Seeded simulation of the model-sampled bot over cached positions.
 *
 * The builder's gate sweep runs thousands of these draws over held-out positions, so the sweep measures the
 * sampler that actually plays rather than a re-derivation of it. Fixed seeds make two gate configurations
 * comparable and a reported number reproducible.
 */
import type { MissSource } from './blindness';
import { applyGate, type GateConfig } from './gate';
import { normalizeSubset, sampleIndex } from './sampling';
import { mulberry32, type V2Cand } from './types';

export type SimPosition = {
  cands: V2Cand[];
  /** Model probabilities for this position. */
  probs: number[];
  /** Win% loss per candidate. */
  loss: number[];
  clock?: number;
};

export type SimResult = {
  /** [seed][position] */
  losses: number[][];
  /** [seed][position] candidate index */
  picks: number[][];
  flat: number[];
};

export type SimOptions = {
  temperature: number;
  seeds: number[];
  /** null = ungated sampling (the baseline the gate must beat). */
  gate: GateConfig | null;
  miss?: MissSource;
};

export function simulateMoves(positions: SimPosition[], opt: SimOptions): SimResult {
  const losses: number[][] = opt.seeds.map(() => []);
  const picks: number[][] = opt.seeds.map(() => []);
  positions.forEach((position, positionIndex) => {
    opt.seeds.forEach((seed, seedIndex) => {
      let kept = position.cands.map((_, index) => index);
      if (opt.gate) {
        const gateRnd = mulberry32(seed * 7919 + positionIndex * 13 + 1);
        kept = applyGate(position.cands, opt.gate, { ...(opt.miss ?? {}), modelProbs: position.probs }, { clock: position.clock }, gateRnd).kept;
      }
      const subset = normalizeSubset(position.probs, kept);
      const pickRnd = mulberry32(seed * 100003 + positionIndex);
      const pick = kept[sampleIndex(subset, opt.temperature, pickRnd)];
      picks[seedIndex].push(pick);
      losses[seedIndex].push(position.loss[pick]);
    });
  });
  return { losses, picks, flat: losses.flat() };
}
