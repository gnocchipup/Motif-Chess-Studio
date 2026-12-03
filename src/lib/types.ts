import type { Color, PieceSymbol, Square } from 'chess.js';

export type View = 'play' | 'study' | 'tournament' | 'builder' | 'books' | 'storage';

export type UserProfile = {
  username: string;
  rating: number;
  games_played: number;
};

export const DEFAULT_USER: UserProfile = { username: 'player', rating: 1500, games_played: 0 };

export type Stage = {
  minutes: number;
  increment: number;
  moves: number | 'G';
};

export type TimeControl = {
  primary: Stage;
  secondary: Stage;
};

export type BotTuning = {
  pace: number;
  depth: number;
  candidateFilter: number;
  randomness: number;
  maxThinkSeconds: number;
  blunderGuard: number;
  tacticalDepth: number;
  /** Legacy flat breadth. New bots derive breadth from the four search-ply curve values below. */
  tacticalBreadth: number;
  // Candidate-breadth curve across the search horizon, not across the game phase. The controls sit at
  // plies 1, 4, 8 and MAX_TACTICAL_DEPTH of the 1-11 skeleton and are rescaled to the depth searched:
  // breadthEarly = root (ply 1), breadthMidEarly = shallow, breadthMidLate = deep, breadthLate = horizon.
  breadthEarly: number;
  breadthMidEarly: number;
  breadthMidLate: number;
  breadthLate: number;
  attackAwareness: number;
  sfPreference: number;
  defensiveAwareness: number;
  troubleSeconds: number;
};

export type MotifStat = {
  observed: number;
  baseline: number;
};

export type CalibrationReport = {
  ranAt: string;
  positions: number;
  botMatchesHuman: number;
  sfMatchesHuman: number;
  botMatchesSf: number;
  humanHangRate: number;
  botHangRate: number;
  bookMoves: number;
  suggestions: string[];
  rows: { fen: string; human: string; sf: string; bot: string; source: string; botHang: boolean; humanHang: boolean }[];
};

export type BotProfile = {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  source: string;
  gamesAnalyzed: number;
  samplesAnalyzed: number;
  motifWeights: Record<string, number>;
  motifStats: Record<string, MotifStat>;
  bookId: string | null;
  tuning: BotTuning;
  rating: number;
  games_played: number;
  calibration?: CalibrationReport;
  sfFit?: SfFitReport;
  puzzleSuite?: PuzzleSuiteReport;
};

export type SfFitReport = {
  ranAt: string;
  positions: number;
  depth: number;
  top1: number;
  top3: number;
  outsideTop: number;
  avgRank: number;
  meanLogLik: number;
  sfPreference: number;
  candidateFilter: number;
  randomness: number;
};

export type PuzzleSuiteReport = {
  ranAt: string;
  solved: number;
  total: number;
  byTheme: Record<string, { solved: number; total: number }>;
  millisPerPuzzle: number;
  engineUsed: boolean;
};

export type BookRecord = {
  id: string;
  name: string;
  data: ArrayBuffer;
  entryCount: number;
  positionCount: number;
  source: string;
  createdAt: string;
};

export type PgnMove = {
  color: Color;
  from: Square;
  to: Square;
  promotion?: PieceSymbol;
  san: string;
};

export type ParsedGame = {
  headers: Record<string, string>;
  initialFen?: string;
  moves: PgnMove[];
};

export type MoveRecord = {
  color: Color;
  san: string;
  from: Square;
  to: Square;
  promotion?: PieceSymbol;
  clockMs: number;
  usedMs: number;
  source: 'human' | 'book' | 'motif';
  tacticalNote?: string;
};

export const DEFAULT_TIME_CONTROL: TimeControl = {
  primary: { minutes: 10, increment: 5, moves: 40 },
  secondary: { minutes: 5, increment: 3, moves: 'G' },
};

export const MAX_TACTICAL_DEPTH = 11;

export const DEFAULT_TUNING: BotTuning = {
  pace: 48,
  depth: 9,
  candidateFilter: 55,
  randomness: 38,
  maxThinkSeconds: 12,
  blunderGuard: 65,
  tacticalDepth: 3,
  tacticalBreadth: 65,
  breadthEarly: 65,
  breadthMidEarly: 65,
  breadthMidLate: 65,
  breadthLate: 65,
  attackAwareness: 62,
  sfPreference: 50,
  defensiveAwareness: 68,
  troubleSeconds: 30,
};
export type GameMove = {
  color: Color;
  san: string;
  from: Square;
  to: Square;
  promotion?: PieceSymbol;
  clockMs: number;
  usedMs: number;
  source: 'book' | 'motif' | 'engine' | 'human';
  tacticalNote?: string;
};

/** One loaded PGN/FEN position in the Study Lab; every game played from it accumulates here. */
export type StudySession = {
  key: string;
  label: string;
  games: PlayedGame[];
  updatedAt: string;
};

export type PlayedGame = {
  id: string;
  round: number;
  white: string;
  black: string;
  whiteId?: string;
  blackId?: string;
  result: '1-0' | '0-1' | '1/2-1/2';
  termination: string;
  startFen: string;
  moves: GameMove[];
  pgn: string;
  control: TimeControl;
};

export type TournamentEntrant = { id: string; name: string; startRating: number; isHuman?: boolean };

export type TournamentState = {
  id: string;
  startedAt: string;
  mode: 'single' | 'double' | 'gauntlet' | 'arena';
  heroId?: string;
  includeHuman?: boolean;
  humanControl?: TimeControl;
  arenaGames?: number;
  control: TimeControl;
  searchCapMs: number;
  maxMoves: number;
  entrants: TournamentEntrant[];
  total: number;
  games: PlayedGame[];
  status: 'running' | 'paused' | 'done' | 'stopped';
};
