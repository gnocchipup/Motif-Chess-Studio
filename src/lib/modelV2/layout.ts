/**
 * The model's feature layout, rebuilt for this app's 36-motif vocabulary.
 *
 * Column order is the original's: the legacy block (SF + trajectory, move-type, motifs after the move,
 * motifs at the end of the PV, clock context), then one phase-slope column per non-context column, then
 * the mate-progress column, then the out-of-MultiPV indicator. A weight vector shorter than `F` (a model
 * trained without phase slopes) reads as zero slopes, so old models score exactly as they were fitted.
 *
 * With `n` motifs: `49` SF/trajectory + `19` move-type + `2n` motif + `6` context = `74 + 2n` base columns,
 * `68 + 2n` slopes (the context block gets none), `1` progress and `1` out-of-MultiPV flag →
 * **F = 144 + 4n**. At the shipped 36 motifs that is 146 base, 140 slopes and F = 288.
 */

import { TRAJ_DEPTHS } from './types';

export type V2FeatureConfig = {
  sf: boolean;
  traj: boolean;
  move: boolean;
  motifA: boolean;
  motifB: boolean;
  ctx: boolean;
  /**
   * Phase-dependent preferences: every SF / move-type / motif weight gets a slope in the game phase, so
   * e.g. "gives check" can be loved in the middlegame and ignored in the endgame.
   */
  phase?: boolean;
  /**
   * Mate-progress feature: where a forced mate exists, candidates are scored by how many extra moves to
   * mate they take (and by how long they delay being mated).
   */
  progress?: boolean;
};

/** What the Builder v2 trains by default: every motif family, end-of-PV, phase slopes, mate progress. */
export const V2_CFG_ALL: V2FeatureConfig = {
  sf: true, traj: true, move: true, motifA: true, motifB: true, ctx: false, phase: true, progress: true,
};

export const SF_NAMES = [
  'SF top-1 move',
  'SF rank 2',
  'SF rank 3',
  'SF rank 4-5',
  'SF rank 6-10',
  'log eval loss',
  'eval loss (cp/100, cap 3)',
  'win-prob loss',
  'loss <= 10cp',
  'loss <= 30cp',
  'top-1 x log(#near-equal moves)',
  'top-1 x gap to 2nd (cp/100)',
  'loss x decided position',
  'top-1 x winning (>2.5)',
  'top-1 x losing (<-2.5)',
  'top-1 x clear-best (gap>=1.0)',
];
export const N_SF_BASE = SF_NAMES.length;

export const TRAJ_NAMES = TRAJ_DEPTHS.flatMap((depth) => [
  `top-1 @ depth ${depth}`, `top-3 @ depth ${depth}`, `loss @ depth ${depth}`,
]);

/** SF columns including the trajectory block (49 with depth 1-11). */
export const SF_ALL_NAMES = [...SF_NAMES, ...TRAJ_NAMES];

export const MOVE_NAMES = [
  'capture',
  'captured value',
  'gives check',
  'promotion',
  'castling',
  'pawn move',
  'knight move',
  'bishop move',
  'rook move',
  'queen move',
  'king move',
  'recapture',
  'same piece as own last move',
  'retreat (non-pawn)',
  'pawn double push',
  'centralisation gain',
  'capture gain (victim - mover)',
  'move distance',
  'pawn advance rank',
];

export const CTX_NAMES = [
  'top-1 x clock<10s',
  'top-1 x clock<20s',
  'top-1 x bullet',
  'capture x clock<10s',
  'check x clock<10s',
  'recapture x clock<10s',
];


export const PHASE_GROUP = 5;
export const PROGRESS_GROUP = 6;
export const PROGRESS_NAMES = ['slower mate than best (moves/3, cap 2)'];
export const OUTMPV_NAME = 'out of MultiPV (separately analysed)';

export type Layout = {
  F: number;
  names: string[];
  /** 0 sf, 1 move, 2 motifA, 3 motifB, 4 ctx, 5 phase slope (of column `c - baseF`), 6 progress. */
  group: Uint8Array;
  nMotifs: number;
  motifIds: string[];
  offSf: number;
  offMove: number;
  offA: number;
  offB: number;
  offCtx: number;
  /** Number of original columns; the phase-slope columns live at [baseF, offProgress). */
  baseF: number;
  offPhase: number;
  offProgress: number;
  offOutMpv: number;
};

const layoutCache = new Map<string, Layout>();

/**
 * Build (or fetch) the layout for a motif vocabulary. `motifIds` is stored with the model because the
 * order is the meaning of every motif column — if `MOTIFS` is ever reordered, an old model still reads
 * its own order.
 */
export function makeLayout(motifIds: string[], motifLabels: string[] = motifIds): Layout {
  const cached = layoutCache.get(motifIds.join('|'));
  if (cached) return cached;
  const n = motifIds.length;
  const names = [
    ...SF_ALL_NAMES,
    ...MOVE_NAMES,
    ...motifLabels.map((label) => `[after move] ${label}`),
    ...motifLabels.map((label) => `[end of PV] ${label}`),
    ...CTX_NAMES,
  ];
  const offSf = 0;
  const offMove = SF_ALL_NAMES.length;
  const offA = offMove + MOVE_NAMES.length;
  const offB = offA + n;
  const offCtx = offB + n;
  const baseF = names.length;
  const baseNames = names.slice();
  const baseGroup = new Uint8Array(baseF);
  for (let index = 0; index < baseF; index++) {
    baseGroup[index] = index < offMove ? 0 : index < offA ? 1 : index < offB ? 2 : index < offCtx ? 3 : 4;
  }
  // Slopes exist for the SF, move-type and motif groups only: a context column is already a
  // time-pressure interaction, so a phase slope on it would be unidentifiable.
  let slopeCount = 0;
  for (let index = 0; index < baseF; index++) {
    if (baseGroup[index] < 4) {
      names.push(`${baseNames[index]} × phase`);
      slopeCount += 1;
    }
  }
  const offProgress = baseF + slopeCount;
  names.push(...PROGRESS_NAMES);
  names.push(OUTMPV_NAME);
  const group = new Uint8Array(names.length);
  group.set(baseGroup);
  for (let index = baseF; index < offProgress; index++) group[index] = PHASE_GROUP;
  for (let index = offProgress; index < offProgress + PROGRESS_NAMES.length; index++) group[index] = PROGRESS_GROUP;
  // The out-of-MultiPV indicator belongs to the SF-eval group: it is a search artefact, not a style.
  for (let index = offProgress + PROGRESS_NAMES.length; index < names.length; index++) group[index] = 0;
  const layout: Layout = {
    F: names.length, names, group, nMotifs: n, motifIds: motifIds.slice(),
    offSf, offMove, offA, offB, offCtx, baseF, offPhase: baseF, offProgress,
    offOutMpv: offProgress + PROGRESS_NAMES.length,
  };
  layoutCache.set(motifIds.join('|'), layout);
  return layout;
}

/**
 * Non-pawn material still on the board, in BinProp's 4 / 2 / 1 points (Q=4, R=2, minor=1; range 0..24).
 *
 * This is deliberately **not** `tacticalGeometry.MATERIAL`, which is a pawn-valued scale (Q=9.2) used by
 * the search. Reading the phase axis off the wrong scale would put every position in a different place on
 * the slope than the model was trained on.
 */
export function nonPawnMaterialPoints(fen: string): number {
  const board = fen.split(' ')[0];
  let total = 0;
  for (let index = 0; index < board.length; index++) {
    const piece = board[index];
    if (piece === 'q' || piece === 'Q') total += 4;
    else if (piece === 'r' || piece === 'R') total += 2;
    else if (piece === 'b' || piece === 'B' || piece === 'n' || piece === 'N') total += 1;
  }
  return total;
}

/** Phase axis for the slope columns: −0.5 = bare endgame, 0 = 12 points of material, +0.5 = full board. */
export function phaseValue(fen: string): number {
  return Math.min(1, nonPawnMaterialPoints(fen) / 24) - 0.5;
}

export function phaseLabel(fen: string): string {
  const material = nonPawnMaterialPoints(fen);
  return material <= 4 ? 'endgame' : material <= 10 ? 'late middlegame' : 'middlegame';
}

/** Mate distance in moves (positive = the mover mates, negative = the mover gets mated); 0 = no mate. */
export function mateDistance(cp: number): number {
  if (cp >= 2900) return Math.round((3000 - cp) / 10);
  if (cp <= -2900) return -Math.round((3000 + cp) / 10);
  return 0;
}

/**
 * Progress penalty of a candidate relative to the best line (≥ 0, capped at 2):
 *  - a forced mate for the mover exists: the extra moves-to-mate this candidate needs (2 if it is not a
 *    mate at all);
 *  - the mover is being mated: how many moves earlier this candidate gets mated (0 if it escapes).
 *
 * The engine's win-probability loss is ~0 between a mate in 3 and a mate in 9, so without this the model
 * cannot tell a pawn push from a pointless check in a won endgame.
 */
export function progressPenalty(bestCp: number, cp: number): number {
  const best = mateDistance(bestCp);
  const cand = mateDistance(cp);
  if (best > 0) return Math.min(2, cand > 0 ? Math.max(0, cand - best) / 3 : 2);
  if (best < 0) return cand < 0 ? Math.min(2, Math.max(0, best - cand) / 3) : 0;
  return 0;
}
