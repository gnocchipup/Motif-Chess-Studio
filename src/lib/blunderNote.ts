/**
 * Why a move that already lost 15 % of the win chance was a blunder: **M** it missed a win the engine could
 * see, **L** it gave material away.
 *
 * Both readings are the bot builder v2's own, reused rather than re-derived, so a review and the bot can never
 * disagree about what a win or a material error is:
 *  - `M` is the win-conversion tier (`winTargetOf`): the engine's best line wins a whole pawn (`WIN_THRESHOLD`)
 *    that is still there at the end of the walk, from a line that answered back (`MaterialProfile.gainPly`
 *    enforces `MIN_READ_PLIES`), measured against the parity before the opponent's last capture
 *    (`applyMaterialDebt`) — or mates inside the horizon.
 *  - `L` is the material gate (`materialError` without its win% floor, because the move is already a blunder):
 *    the played move's own line ends below that same reference, banded by the ply where it first falls below
 *    it, or the mover gets mated.
 *
 * Nothing here searches. The best line is the PV of the position *before* the move; the played move's own line
 * is that move followed by the PV of the position *after* it — the shape a MultiPV candidate has for the gate —
 * with short lines continued by the review before scoring.
 *
 * Only the first 12 plies can trigger a tag. Review checks one more move per side
 * to see whether the mover recovers a deficit. The bot gate keeps its original horizon.
 *
 * The amount is always the parity at the **end** of the check, never the dip that first showed it — which is why
 * the check has to be long enough to have an end: see `materialCheckLine`.
 */
import { Chess, type Color } from 'chess.js';
import {
  applyMaterialDebt, bandFor, materialProfile, MATERIAL_HORIZON, parityOfFen, pawnsLabel, WIN_THRESHOLD,
  type MaterialBand,
} from './modelV2/material';

/** The two tags a blunder can carry. */
export type BlunderTag = 'M' | 'L';

export const LOSS_CHECK_PLIES = MATERIAL_HORIZON + 2;

/** Highest mate distance inside the horizon: a mate in `n` is `2n − 1` plies out, so `n ≤ 6` for 12 plies. */
export const MATE_HORIZON_MOVES = Math.floor((MATERIAL_HORIZON + 1) / 2);

export type MissedWin = {
  kind: 'material' | 'mate';
  /** Ply at which the win first shows — the axis the win-sight bands read. */
  ply: number;
  /** The band that ply falls in (4 / 8 / 12). */
  band: MaterialBand;
  /** Material gain held to the end of the line, centipawns (0 when the win is a mate). */
  gain: number;
  /** Moves to mate for the mover, when the win *is* a mate. */
  mateIn?: number;
};

export type MaterialLoss = {
  /** Ply at which the line first falls below the pre-capture parity — *when* it became obvious, not how much. */
  ply: number;
  /** The band that ply falls in (4 / 8 / 12). */
  band: MaterialBand;
  /**
   * How much material the line ends down by, centipawns (0 when the only loss is the mate). Read at the end of the
   * check, so a capture that is answered inside it is 2.00 for the exchange, not the 5.00 of the rook that fell on
   * `ply`.
   */
  deficit: number;
  /** Moves to being mated, when the loss is a mate. */
  matedIn?: number;
};

export type BlunderNote = {
  tags: BlunderTag[];
  missedWin?: MissedWin;
  materialLoss?: MaterialLoss;
  /** `M missed +3.00 by ply 8 · L ends 3.00 down by ply 2` — the tooltip and the PGN comment. */
  text: string;
};

export type BlunderInput = {
  /** FEN before the blunder: both walks start here, which is what the bot's own gate measures from. */
  beforeFen: string;
  color: Color;
  /** The engine's best line from `beforeFen` (the before-position PV). */
  bestPv: string[];
  /** White-POV mate of the before position; a mate *for* the mover is a win it missed. */
  bestWhiteMate?: number | null;
  playedUci: string;
  /** The PV of the position *after* the blunder — the engine's best reply onwards. */
  replyPv: string[];
  /** White-POV mate of the after position; a mate *against* the mover is what the move cost. */
  afterWhiteMate?: number | null;
  /** Centipawns the opponent's last move took from the mover (see `captureValue`). */
  debtCp?: number;
};


/** Mover-POV mate from a White-POV score: `+` is a mate for the mover, `−` a mate against them. */
function moverMate(color: Color, whiteMate: number | null | undefined): number | null {
  if (typeof whiteMate !== 'number') return null;
  return color === 'w' ? whiteMate : -whiteMate;
}

/** `2n − 1`: how far a "mate in n" is, in plies — the same axis `bandFor` bands. */
const matePlies = (moves: number) => 2 * moves - 1;

/**
 * `materialProfile` throws on a FEN chess.js cannot parse. A review must never crash on that, and a position the
 * walk cannot even start from is not a reading — so it reads as silence, exactly like a stub PV.
 */
function safeProfile(fen: string, pv: string[], color: Color) {
  try {
    return materialProfile(fen, pv, color);
  } catch {
    return null;
  }
}

function boardAfter(fen: string, moves: string[]): Chess | null {
  try {
    const board = new Chess(fen);
    for (const uci of moves) {
      if (uci.length < 4) return null;
      board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    }
    return board;
  } catch {
    return null;
  }
}

/** A recovery can reduce the original loss, never introduce or enlarge one. */
function verifiedDeficit(input: BlunderInput, base: number, deficit: number): number {
  if (!deficit || input.replyPv.length < MATERIAL_HORIZON) return deficit;
  const line = [input.playedUci, ...input.replyPv].slice(0, LOSS_CHECK_PLIES);
  const board = boardAfter(input.beforeFen, line);
  if (!board) return deficit;
  const balance = parityOfFen(board.fen()) * (input.color === 'w' ? 1 : -1);
  return Math.min(deficit, Math.max(0, base - balance));
}

/**
 * The line the note's material check walks: the engine's PV after the played move, **continued to the end of the
 * check** when that search stopped short of it.
 *
 * The amount a blunder is billed is the parity at the *end* of the check, and the check is only as long as the line
 * it is handed. Reported 2026-12-09: a blunder that loses the exchange (a rook for a bishop, so 2.00 of material)
 * read `L ends 5.00 down by ply 4` — the line stopped on the rook capture itself, so the "end" was the dip and the
 * whole rook was billed. A mid-line dip that is given back is not an error (`MaterialProfile.end` already says
 * so); a dip the line never got past is the same mistake wearing a disguise.
 *
 * So a short line is continued by asking the engine for its best play **from the position it stopped at**, until
 * the walk can reach `MATERIAL_HORIZON` (12 plies). The caller supplies that one search, which keeps this module
 * engine-free and testable, and nothing happens at all for a line that already reaches the horizon — the common
 * case. A position with nothing left to search (mate, a dead position, a PV that does not extend) stops the walk
 * where it is: the note then reports what could be read, never a guess.
 *
 * The returned line is the *reply* half — `blunderNote` prepends the played move itself. The first `afterPv`
 * entries are kept as given, so a caller that tops up an already-read line cannot change what it read.
 */
export async function materialCheckLine(
  beforeFen: string,
  playedUci: string,
  afterPv: string[],
  search: (fen: string) => Promise<string[]>,
  strict = false,
  targetPlies: number = MATERIAL_HORIZON,
): Promise<string[]> {
  const line = [...afterPv];
  while (1 + line.length < targetPlies) {
    const stopped = boardAfter(beforeFen, [playedUci, ...line]);
    if (!stopped || stopped.isGameOver()) break;
    const fen = stopped.fen();
    const next = strict ? await search(fen) : await search(fen).catch(() => [] as string[]);
    if (strict && !next.length) throw new Error('Stockfish returned no continuation. Pull again to retry.');
    if (!next.length) break;
    line.push(...next);
  }
  return line;
}

/** The clause one tag contributes, e.g. `missed +3.00 by ply 8`, `ends 3.00 down by ply 2`, `mated in 2`. */
export function tagLabel(note: Pick<BlunderNote, 'missedWin' | 'materialLoss'>, tag: BlunderTag): string {
  if (tag === 'M') {
    const win = note.missedWin;
    if (!win) return '';
    return win.kind === 'mate'
      ? `missed #${win.mateIn} by ply ${win.ply}`
      : `missed ${pawnsLabel(win.gain)} by ply ${win.ply}`;
  }
  const loss = note.materialLoss;
  if (!loss) return '';
  if (loss.deficit > 0) return `ends ${(loss.deficit / 100).toFixed(2)} down by ply ${loss.ply}`;
  return `mated in ${loss.matedIn}`;
}

/**
 * Read a blunder's `M` / `L` story, or `null` when neither applies (a purely positional blunder, or a line the
 * engine never gave us enough of to judge).
 */
export function blunderNote(input: BlunderInput): BlunderNote | null {
  const best = safeProfile(input.beforeFen, input.bestPv, input.color);
  // `[playedUci, ...replyPv]` is a legal line from the same root whose first move *is* the played move — exactly
  // what the gate sees for a candidate. The opponent's last capture is a debt the root parity cannot show, so it
  // is re-paid here the way `planV2Candidates` re-pays it.
  const played = input.playedUci.length >= 4
    ? safeProfile(input.beforeFen, [input.playedUci, ...input.replyPv], input.color)
    : null;
  const [bestNow, playedNow] = applyMaterialDebt([best, played], input.debtCp ?? 0);

  const bestMate = moverMate(input.color, input.bestWhiteMate);
  const afterMate = moverMate(input.color, input.afterWhiteMate);
  const playedReadable = !!playedNow && !playedNow.short;

  // ---- M: a win the player did not take.
  const wins: MissedWin[] = [];
  if (bestNow && bestNow.gain >= WIN_THRESHOLD && bestNow.gainPly !== null) {
    wins.push({ kind: 'material', ply: bestNow.gainPly, band: bandFor(bestNow.gainPly), gain: bestNow.gain });
  }
  if (bestMate !== null && bestMate > 0 && bestMate <= MATE_HORIZON_MOVES) {
    wins.push({
      kind: 'mate', ply: matePlies(bestMate), band: bandFor(matePlies(bestMate)), gain: 0, mateIn: bestMate,
    });
  }
  /**
   * "Missed" means the played line did not reach the same win: the same material or more held to the end, or a
   * mate no slower. An unreadable played line proves nothing, so it never cancels a win the best line shows.
   */
  const playedReached = (win: MissedWin) => (win.kind === 'mate'
    ? afterMate !== null && afterMate > 0 && afterMate <= (win.mateIn ?? 0)
    : playedReadable && playedNow!.gainPly !== null && playedNow!.gain >= win.gain);
  // The shallowest way the best line wins is the one a human would have had to see.
  const missedWin: MissedWin | undefined = wins.filter((win) => !playedReached(win)).sort((a, b) => a.ply - b.ply)[0];

  // ---- L: material the move gave away.
  // The gate's own rule minus its win% floor: the line ends below the reference, banded by the ply where it first
  // does. `short` is "we could not read this line", which is never a verdict.
  // Two numbers, two questions: `ply` is *when* it became obvious (the first sample below the reference — the point
  // in the game where some material stops being recoverable), `deficit` is *how much* the line ends down by. The
  // amount must never be the dip that ply 2 shows, or an exchange loss (rook for bishop, 2.00) is billed as a whole
  // rook (5.00) — `materialCheckLine` is what keeps the line long enough for the end to mean the end.
  const firstBelow = playedNow
    ? playedNow.at.find((point) => point.parity < playedNow.base)?.ply ?? 0
    : 0;
  const deficit = playedReadable ? verifiedDeficit(input, playedNow!.base, playedNow!.deficit) : 0;
  const materialPly = deficit > 0 ? firstBelow : 0;
  // A forced mate against the mover is a loss even when the material walk has nothing to say (a mate needs no
  // capture). The after position always has the opponent to move, so its score is the only place this can come from.
  const matedIn = afterMate !== null && afterMate < 0 && -afterMate <= MATE_HORIZON_MOVES ? -afterMate : 0;
  const lossPlies = [materialPly, matedIn > 0 ? 1 + matePlies(matedIn) : 0].filter((ply) => ply > 0);
  const materialLoss: MaterialLoss | undefined = lossPlies.length
    ? {
      ply: Math.min(...lossPlies),
      band: bandFor(Math.min(...lossPlies)),
      deficit,
      ...(matedIn > 0 ? { matedIn } : {}),
    }
    : undefined;

  const tags: BlunderTag[] = [];
  if (missedWin) tags.push('M');
  if (materialLoss) tags.push('L');
  if (!tags.length) return null;
  const readings = { ...(missedWin ? { missedWin } : {}), ...(materialLoss ? { materialLoss } : {}) };
  return { tags, ...readings, text: tags.map((tag) => `${tag} ${tagLabel(readings, tag)}`).join(' · ') };
}
