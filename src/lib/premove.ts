import type { Move, PieceSymbol, Square } from 'chess.js';

export type Premove = { from: Square; to: Square; promotion?: PieceSymbol };

/** Finds the legal move matching a queued premove, or null when it became illegal. */
export function findPremoveMove(legal: Move[], premove: Premove): Move | null {
  return legal.find(
    (move) => move.from === premove.from && move.to === premove.to && (move.promotion || '') === (premove.promotion || ''),
  ) ?? null;
}
