import type { Color, MaterialLoss, MotifScore } from './types';
export type PieceKey = 'queens' | 'rooks' | 'bishops' | 'knights' | 'pawns';

/** Inclusive count window. `null` means unbounded on that side. */
export interface CountRange {
  min: number | null;
  max: number | null;
}

/** Independent count windows for the side to move ("mover") and the opponent. */
export type PieceCountFilter = Record<PieceKey, { mover: CountRange; opp: CountRange }>;

export interface PiecePresenceSummary {
  hasQueens: boolean;
  hasRooks: boolean;
  hasBishops: boolean;
  hasKnights: boolean;
  moverQueens: number;
  oppQueens: number;
  moverRooks: number;
  oppRooks: number;
  moverBishops: number;
  oppBishops: number;
  moverKnights: number;
  oppKnights: number;
  moverPawns: number;
  oppPawns: number;
  moverMaterial: number;
  oppMaterial: number;
  /** moverMaterial - oppMaterial in standard pawn points (P=1, N=3, B=3, R=5, Q=9). */
  materialDiff: number;
  pieceTags: string;
}

export interface ExerciseRecord {
  id?: number;
  analysis?: { depth: number; pvLength: number; version: number; basis: string };
  /** Normalized 4-field positional FEN key used to enforce uniqueness. */
  fenKey: string;
  /** Full 6-field FEN of the position PRIOR to the original player's error. */
  fen: string;
  mover: Color;
  /** Mover-perspective eval before error in pawn units (e.g. +2.04; mates mapped to ±20.0). */
  evalPawns: number;
  evalCp: number;
  evalMate?: number | null;
  /** Mover-perspective eval after the human's actual error in pawn units (e.g. -3.94). */
  evalAfterPawns: number;
  /** evalPawns - evalAfterPawns in pawn units. */
  evalSwing: number;
  winBefore: number;
  winAfter: number;
  winDrop: number;
  classification: 'inaccuracy' | 'mistake' | 'blunder';
  /** Mover's net material parity in pawn points (mover - opponent, e.g. -2). */
  materialDiff: number;
  moverMaterial: number;
  oppMaterial: number;
  pieces: PiecePresenceSummary;
  bestMoveSan: string;
  bestMoveUci: string;
  bestPvUci: string[];
  bestPvSan: string;
  playedMoveSan: string;
  playedMoveUci: string;
  playedPvUci: string[];
  motifIds: string[];
  motifLabels: string[];
  motifs: MotifScore[];
  /** Motifs that emerge after the first ply of the best continuation. */
  emergentMotifs?: MotifScore[];
  punishmentMotifs: MotifScore[];
  materialLoss?: MaterialLoss;
  white: string;
  black: string;
  whiteElo?: string;
  blackElo?: string;
  event?: string;
  site?: string;
  eco?: string;
  opening?: string;
  /** 1-indexed ply number of the original player's error move. */
  ply: number;
  moveNumber: number;
  createdAt: string;
}

export type ExerciseSort = 'best' | 'winDrop' | 'swing' | 'evalHigh' | 'evalLow' | 'recent' | 'random';

export interface ExerciseFilter {
  minEval: number | null;
  maxEval: number | null;
  minMaterialDiff: number | null;
  maxMaterialDiff: number | null;
  mover: 'any' | Color;
  /** Per-piece min/max counts, set independently for the mover and the opponent. */
  pieceCounts: PieceCountFilter;
  classification: 'any' | 'inaccuracy' | 'mistake' | 'blunder';
  /** Selected motif IDs and whether each chip is currently active (enables 1-click loosening!). */
  selectedMotifs: Array<{ id: string; label: string; active: boolean; role?: 'primary' | 'emergent' }>;
  motifMatchMode: 'all' | 'any';
  /**
   * Keep only positions whose number of stored main motifs is one of these (empty = no restriction).
   * The highest tick (3) means "3 or more".
   */
  mainMotifCounts: number[];
  /** Same for emergent motifs; the highest tick (2) means "2 or more", 0 means "none". */
  emergentMotifCounts: number[];
  searchQuery: string;
  /** Result ordering. 'best' = motif overlap (in ANY mode) then biggest Win% drop. */
  sort: ExerciseSort;
  /** Seed for the stable 'random' ordering; changing it reshuffles. */
  shuffleSeed: number;
}

export interface MotifRelaxationHint {
  label: string;
  activeIds: string[];
  mode: 'all' | 'any';
  count: number;
}

export interface MinerOptions {
  /** Worst allowed mover-perspective eval prior to the error (default -1.00). */
  minMoverEval: number;
  /** Minimum eval swing in pawn units (default 1.00). */
  minEvalSwing: number;
  /** Minimum Lichess Win% error classification (default 'inaccuracy' -> >= 5% Win% drop, excluding +10 -> +8). */
  minClassification: 'inaccuracy' | 'mistake' | 'blunder';
  /** Stockfish search depth for BinProp best-move extraction on each unique FEN (default 12). */
  depth: number;
  /** Sampled trajectory plies for BinProp scoring (default 8). */
  pvLength: number;
  /** If true, also run Stockfish Pass 1 on games lacking Lichess [%eval] tags. */
  fallbackEngineScan: boolean;
}
