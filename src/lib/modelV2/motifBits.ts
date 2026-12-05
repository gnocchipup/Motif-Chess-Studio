/**
 * Motif features for the model, computed with this app's own 30 BinProp predicates.
 *
 * Two snapshots per candidate, exactly as the original: the position right after the move (`bitsA`) and the
 * position at the end of the engine's principal variation (`bitsB`, a 4-ply window snapped to 4 / 2 / 1
 * plies). A motif that is on only at the end of the PV is a *hidden* motif — the refutation becomes visible
 * only if you calculate, which is what the blindness gate reads.
 *
 * The original had to rewrite the FEN's side-to-move to the profiled colour because its motif runner scored
 * "the side to move"; our predicates take the colour explicitly, so no FEN editing is needed.
 */
import { Chess } from 'chess.js';
import { MOTIFS } from '../motifs';
import type { Color } from './types';

export const MOTIF_IDS = MOTIFS.map((motif) => motif.id);
export const MOTIF_LABELS = MOTIFS.map((motif) => motif.label);

/** The PV window the end-of-PV snapshot is taken from. */
export const PV_PLIES = 4;

/** Bitmask of the motifs that hold for `color` in this position. */
export function bitsFromBoard(board: Chess, color: Color): number {
  let mask = 0;
  for (let index = 0; index < MOTIFS.length; index++) {
    // A motif predicate is analytics, never a control-flow decision: one throwing must not stop a build.
    try {
      if (MOTIFS[index].test(board, color)) mask |= 1 << index;
    } catch { /* treat as "motif not observed" */ }
  }
  return mask;
}

export function bitsAt(fen: string, color: Color): number {
  try {
    return bitsFromBoard(new Chess(fen), color);
  } catch {
    return 0;
  }
}

/**
 * The two FENs a candidate is described by: right after the move, and `k` plies into the PV (k = 4 when the
 * PV is at least 4 plies, 2 when at least 2, else 1). Also returns the SAN of the move, which the move-type
 * features need for the check flag.
 */
export function pvPoints(rootFen: string, pv: string[]): { after: string; end: string; san: string } {
  const board = new Chess(rootFen);
  const fens: string[] = [];
  let san = '';
  for (let index = 0; index < Math.min(pv.length, PV_PLIES); index++) {
    const move = pv[index];
    try {
      const played = board.move({ from: move.slice(0, 2), to: move.slice(2, 4), promotion: move[4] });
      if (index === 0) san = played.san;
    } catch {
      break;
    }
    fens.push(board.fen());
  }
  if (!fens.length) return { after: rootFen, end: rootFen, san };
  const n = fens.length;
  const k = n >= 4 ? 4 : n >= 2 ? 2 : 1;
  return { after: fens[0], end: fens[k - 1], san };
}

/** Both motif snapshots of one candidate, plus its SAN. */
export function bitsForPv(rootFen: string, pv: string[], color: Color): { a: number; b: number; san: string } {
  const { after, end, san } = pvPoints(rootFen, pv);
  return { a: bitsAt(after, color), b: bitsAt(end, color), san };
}
