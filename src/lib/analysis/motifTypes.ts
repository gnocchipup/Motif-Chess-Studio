import type { Chess as ChessType, Move } from 'chess.js';
import type { BoardSnapshot } from './boardGeometry';
import type { Color, Evidence, Family, PieceSymbol, Square } from './types';

export interface BoardState {
  before: ChessType;
  chess: ChessType;
  beforeSnap: BoardSnapshot;
  snap: BoardSnapshot;
  move: Move;
  mover: Color;
  ply: number;
}

export interface BoardTrajectory {
  root: ChessType;
  mover: Color;
  states: BoardState[];
}

export interface Activation {
  active: boolean;
  evidence?: Evidence;
}

export interface Predicate {
  id: string;
  label: string;
  family: Family;
  description: string;
  sourceLibrary?: string;
  binpropDelta?: number;
  test: (trajectory: BoardTrajectory, state: BoardState) => Activation;
}

export const NO: Activation = { active: false };

export const yes = (
  s: BoardState,
  detail: string,
  square: Square = s.move.to,
  piece: PieceSymbol = s.move.piece
): Activation => ({
  active: true,
  evidence: { ply: s.ply, move: s.move.san, square, piece, detail },
});
