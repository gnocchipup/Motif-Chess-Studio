/**
 * Sparse feature rows for the conditional-logit move model.
 *
 * One row per candidate move. Everything here is derived from data that exists at play time (the engine's
 * MultiPV lines, the FEN and the move itself) — an oracle "the player actually played this" candidate is
 * added only while training, never while evaluating or playing, which is what makes the held-out numbers
 * honest.
 */

import { N_SF_BASE, phaseValue, progressPenalty, type Layout, type V2FeatureConfig } from './layout';
import { TRAJ_DEPTHS, hashStr, type Color, type TimeClass, type V2Analyzed, type V2Cand } from './types';
import { liveCandidateView, withHeroLine } from './normalize';

/** Lichess win probability mapped to [−1, 1]; multiply a difference by 50 for win% points. */
export function winChance(cp: number): number {
  return 2 / (1 + Math.exp(-0.00368208 * cp)) - 1;
}

const PIECE_VAL: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const PIECE_IDX: Record<string, number> = { p: 0, n: 1, b: 2, r: 3, q: 4, k: 5 };


/** The board as 64 square strings, index 0 = a1. */
function boardOf(fen: string): string[] {
  const board = new Array<string>(64).fill('');
  const rows = fen.split(' ')[0].split('/');
  for (let row = 0; row < 8; row++) {
    let file = 0;
    for (const char of rows[row]) {
      if (char >= '1' && char <= '8') file += Number(char);
      else board[(7 - row) * 8 + file++] = char;
    }
  }
  return board;
}

type MoveLite = {
  from: string;
  to: string;
  piece: string;
  color: Color;
  captured: string;
  promotion: boolean;
  castle: boolean;
  check: boolean;
  double: boolean;
};

function moveInfo(board: string[], uci: string, san: string | undefined): MoveLite | null {
  if (uci.length < 4) return null;
  const from = uci.slice(0, 2);
  const to = uci.slice(2, 4);
  const piece = board[(from.charCodeAt(1) - 49) * 8 + from.charCodeAt(0) - 97];
  if (!piece) return null;
  const target = board[(to.charCodeAt(1) - 49) * 8 + to.charCodeAt(0) - 97];
  const kind = piece.toLowerCase();
  let captured = target ? target.toLowerCase() : '';
  if (kind === 'p' && from[0] !== to[0] && !target) captured = 'p'; // en passant
  return {
    from,
    to,
    piece: kind,
    color: piece === piece.toUpperCase() ? 'w' : 'b',
    captured,
    promotion: uci.length > 4,
    castle: kind === 'k' && Math.abs(to.charCodeAt(0) - from.charCodeAt(0)) === 2,
    check: !!san && (san.includes('+') || san.includes('#')),
    double: kind === 'p' && Math.abs(to.charCodeAt(1) - from.charCodeAt(1)) === 2,
  };
}

export type RootCtx = {
  fen: string;
  color: Color;
  prevUci: string;
  prevHeroUci: string;
  clock?: number;
  timeClass?: TimeClass;
};

export type Rows = {
  ptr: number[];
  cols: number[];
  vals: number[];
};

const sqFile = (square: string) => square.charCodeAt(0) - 97;
const sqRank = (square: string) => square.charCodeAt(1) - 49;
/** Chebyshev distance from the centre, 0..3.5. */
const cdist = (square: string) => Math.max(Math.abs(sqFile(square) - 3.5), Math.abs(sqRank(square) - 3.5));
const bitOn = (mask: number | undefined, index: number) => mask !== undefined && ((mask >>> index) & 1) === 1;

/**
 * One sparse row per candidate. `cands` must be ordered best-first (MultiPV order) because the loss
 * features are all measured against `cands[0]`.
 */
export function buildRows(root: RootCtx, cands: V2Cand[], layout: Layout, cfg: V2FeatureConfig, into?: Rows): Rows {
  const out: Rows = into ?? { ptr: [0], cols: [], vals: [] };
  const best = cands[0]?.cp ?? 0;
  const bestWin = winChance(best);
  const nClose = cands.filter((cand) => best - cand.cp <= 30).length;
  const gap12 = cands.length > 1 ? Math.min(best - cands[1].cp, 300) : 300;
  const decided = Math.abs(best) > 250 ? 1 : 0;
  const board = cfg.move || cfg.ctx ? boardOf(root.fen) : null;
  const lowT10 = root.clock !== undefined && root.clock < 10 ? 1 : 0;
  const lowT20 = root.clock !== undefined && root.clock < 20 ? 1 : 0;
  const bullet = root.timeClass === 'bullet' ? 1 : 0;
  const prevTo = root.prevUci.slice(2, 4);
  const prevHeroTo = root.prevHeroUci.slice(2, 4);
  const zPhase = cfg.phase ? phaseValue(root.fen) : 0;
  // Trajectory features are emitted for EVERY candidate in a position that has any trajectory data: a
  // missing `sh` entry means "not listed at that depth" (loss 4), never "no loss" (0).
  const hasTraj = cfg.traj && cands.some((cand) => !!cand.sh);

  for (const cand of cands) {
    const push = (col: number, value: number) => {
      if (value === 0) return;
      out.cols.push(col);
      out.vals.push(value);
      if (cfg.phase && col < layout.baseF) {
        out.cols.push(layout.baseF + col);
        out.vals.push(value * zPhase);
      }
    };
    const loss = Math.max(0, best - cand.cp);
    const top1 = cand.rank === 1 ? 1 : 0;
    if (cfg.sf) {
      const o = layout.offSf;
      push(o + 0, top1);
      push(o + 1, cand.rank === 2 ? 1 : 0);
      push(o + 2, cand.rank === 3 ? 1 : 0);
      push(o + 3, cand.rank === 4 || cand.rank === 5 ? 1 : 0);
      // Out-of-MultiPV candidates belong to the tail rank bucket too, so the rank indicators cannot
      // collectively act as an implicit bonus for rank 0.
      push(o + 4, cand.rank >= 6 || cand.rank === 0 ? 1 : 0);
      push(o + 5, Math.log1p(loss / 10));
      push(o + 6, Math.min(loss, 300) / 100);
      push(o + 7, 5 * (bestWin - winChance(cand.cp)));
      push(o + 8, loss <= 10 ? 1 : 0);
      push(o + 9, loss <= 30 ? 1 : 0);
      push(o + 10, top1 * Math.log(Math.max(1, nClose)));
      push(o + 11, (top1 * gap12) / 100);
      push(o + 12, (Math.min(loss, 300) / 100) * decided);
      push(o + 13, top1 && best > 250 ? 1 : 0);
      push(o + 14, top1 && best < -250 ? 1 : 0);
      push(o + 15, top1 && gap12 >= 100 ? 1 : 0);
    }
    if (hasTraj) {
      const o = layout.offSf + N_SF_BASE;
      for (let index = 0; index < TRAJ_DEPTHS.length; index++) {
        // A shorter search (an interrupted pass) or an off-MPV move without trajectory data reads as
        // "not listed", which is the same encoding the training data uses for the same situation.
        const rank = cand.sh ? (cand.sh[2 * index] ?? 0) : 0;
        const shallowLoss = cand.sh ? (cand.sh[2 * index + 1] ?? -1) : -1;
        push(o + 3 * index, rank === 1 ? 1 : 0);
        push(o + 3 * index + 1, rank >= 1 && rank <= 3 ? 1 : 0);
        push(o + 3 * index + 2, shallowLoss < 0 ? 4 : Math.min(shallowLoss, 400) / 100);
      }
    }
    const move = board ? moveInfo(board, cand.uci, cand.san) : null;
    if (cfg.move && move) {
      const o = layout.offMove;
      const capture = move.captured ? 1 : 0;
      const capturedValue = move.captured ? PIECE_VAL[move.captured] : 0;
      const moverValue = PIECE_VAL[move.piece];
      push(o + 0, capture);
      push(o + 1, capturedValue / 9);
      push(o + 2, move.check ? 1 : 0);
      push(o + 3, move.promotion ? 1 : 0);
      push(o + 4, move.castle ? 1 : 0);
      push(o + 5 + PIECE_IDX[move.piece], 1);
      push(o + 11, capture && move.to === prevTo ? 1 : 0);
      push(o + 12, prevHeroTo && move.from === prevHeroTo ? 1 : 0);
      const deltaRank = sqRank(move.to) - sqRank(move.from);
      const backwards = move.color === 'w' ? deltaRank < 0 : deltaRank > 0;
      push(o + 13, move.piece !== 'p' && backwards ? 1 : 0);
      push(o + 14, move.double ? 1 : 0);
      push(o + 15, (cdist(move.from) - cdist(move.to)) / 3);
      push(o + 16, capture ? Math.max(-1, Math.min(1, (capturedValue - moverValue) / 9)) : 0);
      push(o + 17, Math.max(Math.abs(sqFile(move.to) - sqFile(move.from)), Math.abs(deltaRank)) / 7);
      const relativeRank = move.color === 'w' ? sqRank(move.to) : 7 - sqRank(move.to);
      push(o + 18, move.piece === 'p' ? relativeRank / 7 : 0);
    }
    if (cfg.motifA && cand.bitsA !== undefined) {
      for (let motif = 0; motif < layout.nMotifs; motif++) if (bitOn(cand.bitsA, motif)) push(layout.offA + motif, 1);
    }
    if (cfg.motifB && cand.bitsB !== undefined) {
      for (let motif = 0; motif < layout.nMotifs; motif++) if (bitOn(cand.bitsB, motif)) push(layout.offB + motif, 1);
    }
    if (cfg.progress) push(layout.offProgress, progressPenalty(best, cand.cp));
    if (cfg.sf && cand.rank === 0) push(layout.offOutMpv, 1);
    if (cfg.ctx && move) {
      const o = layout.offCtx;
      const capture = move.captured ? 1 : 0;
      push(o + 0, top1 * lowT10);
      push(o + 1, top1 * lowT20);
      push(o + 2, top1 * bullet);
      push(o + 3, capture * lowT10);
      push(o + 4, (move.check ? 1 : 0) * lowT10);
      push(o + 5, (capture && move.to === prevTo ? 1 : 0) * lowT10);
    }
    out.ptr.push(out.cols.length);
  }
  return out;
}

export type Dataset = {
  nS: number;
  F: number;
  /** Candidate-row offsets, length nS + 1. */
  sampleStart: Uint32Array;
  /** −1 when the player's move is not in the candidate list (honest evaluation only). */
  heroIdx: Int32Array;
  rowPtr: Uint32Array;
  colIdx: Uint16Array;
  vals: Float32Array;
  /** Game id hash: folds and holdout splits may only ever look at this. */
  gameHash: Uint32Array;
};

/**
 * Pack samples into sparse rows.
 *
 * `includeOracleHeroLine`:
 *  - true (training): the player's off-list move is appended as a rank-0 candidate, so the model can learn
 *    from the ~6 % of moves that fall outside MultiPV;
 *  - false (held-out evaluation and play): only MultiPV plus live-discovered moves, i.e. exactly what the
 *    bot will have in front of it.
 */
export function buildDataset(samples: V2Analyzed[], layout: Layout, cfg: V2FeatureConfig, includeOracleHeroLine = true): Dataset {
  const rows: Rows = { ptr: [0], cols: [], vals: [] };
  const sampleStart = new Uint32Array(samples.length + 1);
  const heroIdx = new Int32Array(samples.length);
  const gameHash = new Uint32Array(samples.length);
  samples.forEach((raw, index) => {
    const sample = includeOracleHeroLine ? withHeroLine(raw) : liveCandidateView(raw);
    buildRows(sample, sample.cands, layout, cfg, rows);
    sampleStart[index + 1] = rows.ptr.length - 1;
    heroIdx[index] = sample.heroIdx;
    gameHash[index] = hashStr(sample.gameId);
  });
  return {
    nS: samples.length,
    F: layout.F,
    sampleStart,
    heroIdx,
    rowPtr: Uint32Array.from(rows.ptr),
    colIdx: Uint16Array.from(rows.cols),
    vals: Float32Array.from(rows.vals),
    gameHash,
  };
}
