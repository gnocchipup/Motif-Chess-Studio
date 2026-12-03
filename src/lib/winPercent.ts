import type { Color } from 'chess.js';

/**
 * The Lichess win-probability model, kept in one place because three separate features must agree on
 * what "losing 5% of the win chance" means: post-game annotations, player assessment and bot selection.
 * Every threshold in the app comes from `classifyWinDrop`.
 */
export type MoveClassification = 'best' | 'good' | 'inaccuracy' | 'mistake' | 'blunder';

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Lichess win probability (`0..100`) from White's perspective:
 *   Win% = 50 + 50 * (2 / (1 + exp(-0.00368208 * centipawns)) - 1)
 */
export function whiteWinPercent(
  whiteCp: number,
  whiteMate: number | null = null,
  matedSide: Color | null = null,
): number {
  if (matedSide === 'b') return 100;
  if (matedSide === 'w') return 0;
  if (whiteMate !== null) return whiteMate > 0 ? 100 : whiteMate < 0 ? 0 : 50;
  const capped = clamp(whiteCp, -1500, 1500);
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * capped)) - 1);
}

/** White-POV win% converted to the side that is about to move. */
export function moverWinPercent(
  turn: Color,
  whiteCp: number,
  whiteMate: number | null = null,
  matedSide: Color | null = null,
): number {
  const white = whiteWinPercent(whiteCp, whiteMate, matedSide);
  return turn === 'w' ? white : 100 - white;
}

/** Win% the mover gave up compared with the best line available in the same position. */
export function winLoss(bestWinForMover: number, playedWinForMover: number): number {
  return Math.max(0, bestWinForMover - playedWinForMover);
}

/**
 * Lichess per-move accuracy (`0..100`) from win% lost on that move:
 *   Accuracy% = 103.1668 * exp(-0.04354 * winDrop) - 3.1669
 */
export function moveAccuracyPercent(winDropPercent: number): number {
  if (winDropPercent <= 0) return 100;
  return clamp(103.1668 * Math.exp(-0.04354 * winDropPercent) - 3.1669, 0, 100);
}

/**
 * Lichess win-probability drop classifications:
 * - Blunder: >= 15% win drop
 * - Mistake: >= 10% win drop
 * - Inaccuracy: >= 5% win drop
 */
export function classifyWinDrop(winDropPercent: number, isEngineBest = false): MoveClassification {
  if (isEngineBest) return 'best';
  if (winDropPercent >= 15) return 'blunder';
  if (winDropPercent >= 10) return 'mistake';
  if (winDropPercent >= 5) return 'inaccuracy';
  if (winDropPercent < 0.8) return 'best';
  return 'good';
}

export function classificationGlyph(cls: MoveClassification): '' | '?!' | '?' | '??' {
  if (cls === 'blunder') return '??';
  if (cls === 'mistake') return '?';
  if (cls === 'inaccuracy') return '?!';
  return '';
}
