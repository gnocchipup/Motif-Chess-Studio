/**
 * Sample normalisation, so training and blindness calibration see the player's actual move even when it
 * fell outside MultiPV, while held-out evaluation can score strictly over the pool the bot will really see.
 */
import type { V2Analyzed } from './types';

/**
 * Training/calibration view: a player move analysed separately with `searchmoves` (rank 0) is appended to
 * the candidate list so conditional-logit training, the eval-loss features and the blindness fit all see
 * it. Idempotent.
 */
export function withHeroLine(sample: V2Analyzed): V2Analyzed {
  if (sample.heroIdx >= 0 || !sample.heroLine) return sample;
  const existing = sample.cands.findIndex((cand) => cand.uci === sample.heroLine!.uci);
  if (existing >= 0) return { ...sample, heroIdx: existing };
  return { ...sample, cands: [...sample.cands, sample.heroLine], heroIdx: sample.cands.length };
}

/**
 * Honest held-out / play-time view: keeps MultiPV candidates and live-discovered candidates, and drops
 * oracle-only hero lines that a bot could not know about. The dropped line is preserved on `heroLine` so
 * a caller can still report "the player's move was outside the engine's list".
 */
export function liveCandidateView(sample: V2Analyzed): V2Analyzed {
  const cands = sample.cands.filter((cand) => cand.rank > 0 || cand.discovered === true);
  if (cands.length === sample.cands.length) return sample;
  const heroIdx = cands.findIndex((cand) => cand.uci === sample.uci);
  const dropped = sample.cands.find((cand) => cand.uci === sample.uci && cand.rank === 0 && !cand.discovered);
  return { ...sample, cands, heroIdx, heroLine: sample.heroLine ?? dropped };
}
