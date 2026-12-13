import { Chess, type Color, type PieceSymbol, type Square } from 'chess.js';
import { PIECE_NAMES } from './types';
import type { MaterialLoss } from './types';

export const MATERIAL_VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
export type { MaterialLoss };

function materialBalance(chess: Chess, perspective: Color): number {
  let total = 0;
  for (const row of chess.board()) {
    for (const p of row) {
      if (!p) continue;
      const v = MATERIAL_VALUE[p.type];
      total += p.color === perspective ? v : -v;
    }
  }
  return total;
}

/**
 * Walk a principal variation and detect the first uncompensated material loss suffered
 * by the side that played the first move of the line.
 *
 * Equal trades (e.g. Qxd3 cxd3) return null because the balance recovers on the recapture;
 * true tactical losses (e.g. 28...Ne6 29.Nb6+ Kc7 30.Rxe6) return the exact piece, square,
 * capturing move, and accurate net pawn swing.
 */
export function detectMaterialLoss(fenStart: string, uciLine: string[]): MaterialLoss | null {
  if (!uciLine.length) return null;
  const board = new Chess(fenStart);
  const mover = board.turn();
  const startDiff = materialBalance(board, mover);

  interface Step {
    ply: number;
    color: Color;
    san: string;
    to: Square;
    piece: PieceSymbol;
    captured?: PieceSymbol;
    diff: number;
    moverCanRecapture: boolean;
  }

  const steps: Step[] = [];
  for (const uci of uciLine) {
    if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) break;
    let played;
    try {
      played = board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    } catch {
      break;
    }
    const diff = materialBalance(board, mover);
    const moverCanRecapture =
      played.color !== mover &&
      board.turn() === mover &&
      board.moves({ verbose: true }).some(m => m.to === played.to && !!m.captured);
    steps.push({
      ply: steps.length + 1,
      color: played.color,
      san: played.san,
      to: played.to,
      piece: played.piece,
      captured: played.captured,
      diff,
      moverCanRecapture,
    });
  }

  if (!steps.length) return null;

  // Determine the settled net swing at the end of the line (ignoring a mid-exchange terminal capture).
  const last = steps[steps.length - 1];
  const settledStep =
    last.color !== mover && last.captured && last.moverCanRecapture && steps.length >= 2
      ? steps[steps.length - 2]
      : last;
  const finalSwing = settledStep.diff - startDiff;
  if (finalSwing > -1) return null;

  // Find the first opponent capture whose material deficit is NOT immediately recaptured.
  let decisive: Step | undefined;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (step.color === mover || !step.captured) continue;
    const prevDiff = i === 0 ? startDiff : steps[i - 1].diff;
    const nextDiff = i + 1 < steps.length ? steps[i + 1].diff : step.diff;
    const uncompensated =
      i + 1 < steps.length
        ? nextDiff - startDiff <= -1 && nextDiff < prevDiff
        : step.diff - startDiff <= -1 && !step.moverCanRecapture;
    if (uncompensated) {
      decisive = step;
      break;
    }
  }

  if (!decisive || !decisive.captured) return null;

  return {
    loser: mover,
    piece: decisive.captured,
    square: decisive.to,
    capturedBy: decisive.san,
    ply: decisive.ply,
    value: MATERIAL_VALUE[decisive.captured],
    netSwing: finalSwing,
  };
}

/** Human-readable sentence describing a detected material loss. */
export function describeMaterialLoss(loss: MaterialLoss, moverLabel?: string): string {
  const who = moverLabel ?? (loss.loser === 'w' ? 'White' : 'Black');
  const piece = PIECE_NAMES[loss.piece];
  const net = Math.abs(loss.netSwing);
  return `${who} loses a ${piece} — the ${piece} on ${loss.square} is taken by ${loss.capturedBy}${
    net >= 1 ? ` (${net.toFixed(0)} pawn${net === 1 ? '' : 's'} down on the line)` : ''
  }.`;
}
