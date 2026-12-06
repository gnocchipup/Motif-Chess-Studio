/**
 * Shared types for the BinProp v2 move model.
 *
 * The unit of every number in this folder is **mover-POV centipawns**: a candidate's `cp` is what the
 * engine thinks of the position *for the side that is choosing a move*, and a mate is mapped to
 * `±(3000 − 10·n)` so `mateDistance` can read "how far away is the mate" out of a score. Keeping one
 * convention here is what lets the features, the loss scale and the realism gate agree; the live engine
 * (which speaks White-POV) converts at its own boundary, never inside this folder.
 */

export type Color = 'w' | 'b';
export type TimeClass = 'bullet' | 'blitz' | 'rapid' | 'daily';

export const MATE_CP = 3000;

/** Shallow search depths the "obviousness" trajectory is recorded at. */
export const TRAJ_DEPTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const;

/** One engine line, already converted to mover-POV centipawns. */
export type V2EngineLine = {
  uci: string;
  /** Mover-POV centipawns; mates are saturated to ±(3000 − 10·n). */
  cp: number;
  mate?: number;
  depth: number;
  pv: string[];
  /**
   * Search trajectory flattened as `[rank@d1, loss@d1, rank@d2, loss@d2, …]` for `TRAJ_DEPTHS`.
   * `rank === 0` / `loss === -1` means "the engine did not list this move at that depth".
   */
  sh?: number[];
  /** Set on live-discovered extra candidates: the realism gate may never leak or blind-pass them. */
  discovered?: boolean;
};

/**
 * One BinProp motif snapshot (bit `k` = `MOTIF_IDS[k]`).
 *
 * A `number` rather than the original's hex string because the vocabulary started at 30 predicates, which
 * fit in one 32-bit word. It is no longer capped there: past 32 motifs the snapshot becomes a two-word
 * tuple (word 0 = motifs 0–31, word 1 = 32–63), so growing the catalogue cannot silently wrap every bit
 * onto motif 0. Readers must go through `motifBitOn`, never a raw shift — that is what makes both shapes
 * decode identically and keeps every persisted model readable.
 */
export type MotifBits = number | readonly [number, number];

/** Is motif `index` on in this snapshot? Accepts both the single-word and the two-word shape. */
export function motifBitOn(bits: MotifBits | undefined, index: number): boolean {
  if (bits === undefined || index < 0) return false;
  const word = typeof bits === 'number' ? (index < 32 ? bits : 0) : (bits[index < 32 ? 0 : 1] ?? 0);
  return ((word >>> (index & 31)) & 1) === 1;
}

/** A candidate move: an engine line plus its MultiPV rank and its BinProp motif bits. */
export type V2Cand = V2EngineLine & {
  /** 1-based MultiPV rank; 0 = analysed separately with `searchmoves` (off-list). */
  rank: number;
  san?: string;
  /** BinProp motif snapshot immediately after the move. */
  bitsA?: MotifBits;
  /** BinProp motif snapshot at the end of the engine's principal variation. */
  bitsB?: MotifBits;
};

/** A position where the profiled player was to move and their actual move is known. */
export type V2HeroPosition = {
  id: string;
  gameId: string;
  ply: number;
  moveNo: number;
  color: Color;
  fen: string;
  uci: string;
  san: string;
  prevUci: string;
  prevHeroUci: string;
  clock?: number;
  timeClass: TimeClass;
  legalCount: number;
};

export type V2Analyzed = V2HeroPosition & {
  cands: V2Cand[];
  /** Index into `cands`, or −1 when the player's move is outside the candidate list. */
  heroIdx: number;
  /** The separately analysed player move, kept when it is not in `cands`. */
  heroLine?: V2Cand;
};

export type MissMode = 'max' | 'noisyOr';

/**
 * The realism gate's fitted parameters (all in win% points / fractions, so they survive a model
 * re-train and mean the same thing to every caller).
 */
export type V2Calibration = {
  /** Win% loss above which a candidate is "bad" and the gate may remove it. */
  floor: number;
  /** Chance a below-floor candidate is played anyway (human sloppiness the win% model cannot see). */
  leak: number;
  /** Typical win% loss of the player's own moves, for display and sanity checks. */
  typicalLoss: number;
  /** 0 = never miss a bad move's refutation, 1 = the fitted miss rates, up to 2 = twice those rates. */
  blunderLevel?: number;
  missMode?: MissMode;
  /** False forces the global miss rate (the per-motif rates did not win the held-out check). */
  useMotifMiss?: boolean;
  /** True divides the fitted play-rate by the model probability (importance-weighting correction). */
  missCalibrated?: boolean;
};

export function heroCand(sample: V2Analyzed): V2Cand | undefined {
  return sample.heroIdx >= 0 ? sample.cands[sample.heroIdx] : sample.heroLine;
}

/** FNV-1a over a game id: the only thing fold and holdout assignment may look at. */
export function hashStr(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Seeded RNG so a gate or sampling decision can be replayed exactly. */
export function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(items: T[], rnd: () => number): T[] {
  const copy = items.slice();
  for (let index = copy.length - 1; index > 0; index--) {
    const other = Math.floor(rnd() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}
