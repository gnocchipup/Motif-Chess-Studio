import type { Chess, Color } from 'chess.js';

/**
 * Can this side ever mate given the remaining material? The flagging player's
 * pieces can block escape squares, so checking the winner's pieces alone fails.
 * This tests material and bishop square colours, not arbitrary locked positions.
 */
export function hasMatingMaterial(board: Chess, side: Color): boolean {
  const pieces = board.board().flat().filter(piece => piece !== null).filter(piece => piece.type !== 'k');
  const ours = pieces.filter(piece => piece.color === side);
  if (!ours.length) return false;
  if (ours.some(p => p.type === 'q' || p.type === 'r' || p.type === 'p')) return true;
  if (ours.some(p => p.type === 'n')) {
    // Two knights can mate with cooperation. A lone knight needs a helpful blocker.
    return ours.length > 1 || pieces.some(p => p.color !== side && p.type !== 'q');
  }
  // With bishops on only one square colour, a pawn, knight or opposite
  // colour bishop must be available to cover the other colour.
  const colours = new Set(pieces.filter(p => p.type === 'b').map(p => board.squareColor(p.square)));
  return colours.size > 1 || pieces.some(p => p.type === 'p' || p.type === 'n');
}

export function timeoutResult(board: Chess, flagged: Color) {
  const winner = flagged === 'w' ? 'b' : 'w';
  if (!hasMatingMaterial(board, winner)) {
    return { result: '1/2-1/2', termination: 'Time forfeit with insufficient mating material' } as const;
  }
  return { result: winner === 'w' ? '1-0' : '0-1', termination: 'Time forfeit' } as const;
}
