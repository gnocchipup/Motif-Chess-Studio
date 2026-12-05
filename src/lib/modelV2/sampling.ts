/**
 * The distribution `sampleIndex` actually draws from: `p^(1/T)`, renormalised.
 *
 * Exported because it is the only honest answer to "what is the chance this move is played?" — the builder's
 * inspector reports it row by row, so moving the Move randomness slider is visible in the numbers instead of
 * only in a temperature caption. Keeping one function means the report and the draw cannot drift apart.
 * temperature <= 0.01 → one-hot on the argmax (the deterministic choice).
 */
export function temperedSubset(probs: number[], temperature: number): number[] {
  if (!probs.length) return [];
  if (temperature <= 0.01) {
    const best = probs.indexOf(Math.max(...probs));
    return probs.map((_, index) => (index === best ? 1 : 0));
  }
  const weights = probs.map((p) => Math.pow(Math.max(p, 1e-12), 1 / temperature));
  const total = weights.reduce((sum, value) => sum + value, 0);
  if (!(total > 0)) return probs.map(() => 1 / probs.length);
  return weights.map((value) => value / total);
}

/**
 * Temperature sampling over the model's probabilities — the same rule the live bot and every offline
 * simulation use, so a calibration sweep measures the sampler that actually plays.
 *
 * temperature <= 0.01 → argmax (deterministic best choice); otherwise a categorical draw over p^(1/T).
 */
export function sampleIndex(probs: number[], temperature: number, rnd: () => number = Math.random): number {
  if (!probs.length) return -1;
  if (temperature <= 0.01) return probs.indexOf(Math.max(...probs));
  const weights = temperedSubset(probs, temperature);
  const target = rnd();
  let cumulative = 0;
  for (let index = 0; index < weights.length; index++) {
    cumulative += weights[index];
    if (target < cumulative) return index;
  }
  return weights.length - 1;
}

/** Renormalise a subset of a probability vector (the pool the gate left behind). */
export function normalizeSubset(probs: number[], indices: number[]): number[] {
  const subset = indices.map((index) => Math.max(0, probs[index] ?? 0));
  const total = subset.reduce((sum, value) => sum + value, 0);
  if (!(total > 0)) return subset.map(() => 1 / Math.max(1, subset.length));
  return subset.map((value) => value / total);
}

/**
 * Slider → temperature. The artifact's calibrated runs used 1.2; `randomness` 55 lands at 1.32, and the
 * ends of the slider stay inside [0.5, 2.0] where the policy is still recognisably the fitted one.
 */
export function temperatureOf(randomnessPercent: number | undefined): number {
  const value = Number.isFinite(randomnessPercent as number) ? Math.min(100, Math.max(0, randomnessPercent as number)) : 55;
  return 0.5 + 1.5 * (value / 100);
}
