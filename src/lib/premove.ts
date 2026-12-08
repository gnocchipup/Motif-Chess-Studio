import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js';

export type Premove = { from: Square; to: Square; promotion?: PieceSymbol };

/** Finds the legal move matching a queued premove, or null when it became illegal. */
export function findPremoveMove(legal: Move[], premove: Premove): Move | null {
  return legal.find(
    (move) => move.from === premove.from && move.to === premove.to && (move.promotion || '') === (premove.promotion || ''),
  ) ?? null;
}

const destKey = (to: Square, promotion?: PieceSymbol) => `${to}${promotion ?? ''}`;

/**
 * The squares a piece can be **premoved** to while the opponent is on move.
 *
 * `frozen` is the opponent's position with the human's colour to move (ChessBoard builds it by flipping the
 * FEN's turn and clearing en passant), so the enemy pieces stand where they stand now. A premove is a guess,
 * so this answers "could this move be legal once the opponent has moved?" rather than "is it legal now?" —
 * and the real check stays where it belongs, in `findPremoveMove`, at the moment the premove fires. Leniency
 * can therefore only cost a queued premove; it can never play an illegal move.
 *
 * Three sources, deduped by destination and promotion:
 *
 * 1. The legal move list as it stands, which is the only source for the **king** (and the only one that can
 *    know about castling: the king has to be on the board for chess.js to generate it).
 * 2. The same piece on a board with **our king removed** — a pin, or "I am in check right now", is a fact
 *    about this position and not about the one the premove lands in, so those refusals are dropped.
 * 3. Each square holding **our own piece** gets an enemy pawn put on it, so the move that will be a capture
 *    once the opponent has taken there is generated: the recapture (`…Qxd4`, `Qxd4`) that no legal-move list
 *    can see, and the pawn recapture (`dxe5`) a cleared square would never offer either.
 *
 * A pawn push into an occupied square is still refused: that is not a chess move even after the reply.
 */
export function premoveDests(frozen: Chess, from: Square, color: Color): Premove[] {
  const mover = frozen.get(from);
  if (!mover || mover.color !== color) return [];
  const found = new Map<string, Premove>();
  const collect = (board: Chess, keep: (to: Square) => boolean = () => true) => {
    for (const move of board.moves({ square: from, verbose: true })) {
      if (!keep(move.to)) continue;
      found.set(destKey(move.to, move.promotion), { from, to: move.to, ...(move.promotion ? { promotion: move.promotion } : {}) });
    }
  };

  collect(frozen);
  if (mover.type !== 'k') {
    // Without our king on the board its square reads as empty, so the piece would "capture" it. The squares
    // our own pieces stand on are only ever offered by the swap below, where the piece is known to leave.
    const ours = new Set(frozen.board().flat().filter((held) => held?.color === color).map((held) => (held as { square: Square }).square));
    const loose = new Chess(frozen.fen());
    for (const kingSquare of loose.findPiece({ type: 'k', color })) loose.remove(kingSquare);
    collect(loose, (to) => !ours.has(to));

    const enemy: Color = color === 'w' ? 'b' : 'w';
    for (const held of frozen.board().flat()) {
      if (!held || held.color !== color || held.type === 'k' || held.square === from) continue;
      const board = new Chess(frozen.fen());
      if (!board.remove(held.square)) continue;
      if (!board.put({ type: 'p', color: enemy }, held.square)) continue;
      for (const move of board.moves({ square: from, verbose: true })) {
        if (move.to !== held.square) continue;
        found.set(destKey(move.to, move.promotion), { from, to: move.to, ...(move.promotion ? { promotion: move.promotion } : {}) });
      }
    }
  }
  return [...found.values()];
}
