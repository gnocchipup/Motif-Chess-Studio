import { ANALYSIS_DEPTH } from '../gameAnalysis';
import type { Color, PieceSymbol, Square } from 'chess.js';

export type { Color, PieceSymbol, Square };
export type BasisFilter = 'all' | 'tactical' | 'positional';
export type Family =
  | 'Tactical & Material'
  | 'King Safety & Attack'
  | 'Piece Activity'
  | 'Center & Space'
  | 'Pawn Structure'
  | 'Exchanges & Defense'
  | 'Endgame Technique';

export interface Settings {
  depth: number;
  pvLength: number;
  basis: BasisFilter;
}

export const DEFAULT_SETTINGS: Settings = { depth: ANALYSIS_DEPTH, pvLength: 8, basis: 'all' };
export interface Evidence {
  ply: number;
  move: string;
  piece: PieceSymbol;
  square: Square;
  detail: string;
}

export interface MotifScore {
  id: string;
  label: string;
  family: Family;
  fit: number;
  posSupport: number;
  negSupport: number;
  evidence: Evidence;
  description: string;
  sourceLibrary?: string;
  binpropDelta?: number;
  /**
   * Emergent motifs only: share (0-1) of the rival lines' win%-deficit weight in which the motif
   * never activates. 1 = absent from every weaker line that was checked.
   */
  isolation?: number;
  /** Emergent motifs only: how many weaker lines (played line + MultiPV alternatives) were checked. */
  rivalsChecked?: number;
}

/** Engine-derived record of material actually lost along a continuation. */
export interface MaterialLoss {
  loser: Color;
  piece: PieceSymbol;
  square: Square;
  capturedBy: string;
  ply: number;
  value: number;
  netSwing: number;
}

export const PIECE_NAMES: Record<PieceSymbol, string> = {
  p: 'pawn',
  n: 'knight',
  b: 'bishop',
  r: 'rook',
  q: 'queen',
  k: 'king',
};

export const VALUES: Record<PieceSymbol, number> = {
  p: 100,
  n: 320,
  b: 330,
  r: 500,
  q: 900,
  k: 20000,
};

export const opposite = (color: Color): Color => (color === 'w' ? 'b' : 'w');
