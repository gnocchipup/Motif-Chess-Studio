import type { Color, PieceSymbol, Square } from 'chess.js';
import type { V2Model } from './modelV2/persisted';

export type View = 'play' | 'tactics' | 'analysis' | 'positions' | 'study' | 'tournament' | 'library' | 'builder' | 'builder2' | 'mass' | 'massedit' | 'books' | 'storage' | 'lichess';

export type UserProfile = {
  tacticsRatings?: Record<number, { rating: number; games_played: number }>;
  lichessStats?: import('./lichessStats').History[];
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
  /**
   * Which tactical machinery the bot runs before it commits:
   * - `A` = the selective tactical search (`tactics.ts`: quiescence, verified mate proof, endgame eval).
   * - `B` = the material gate (`materialGate.ts`): a fast material-only search that discards moves
   *   which lose material in the next few plies, then hands the survivors to the same band sampler.
   *
   * A bot saved before this field existed keeps `A` (`normalizeBot` migrates it), so loading an old
   * profile never changes how it plays. New bots start on `B`.
   */
  tacticalEngine: 'A' | 'B';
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
  /**
   * How strictly the bot reproduces the target player's measured move-quality mix (0 ignores the
   * measurement and keeps only the best band, 100 follows it exactly). The mix itself is measured
   * during profiling; see `QualityProfile`.
   */
  qualityFidelity: number;
  /** Tilts the measured mix toward better bands: 50 leaves it alone, 100 plays only their best moves. */
  qualityShift: number;
  /** Share of the measured "worse than -15 win%" band the bot is allowed to realise. */
  blunderFidelity: number;
  /**
   * Which policy decides a move. Absent means the legacy motif + tactical path — that is what every bot
   * built before this field existed keeps, and what a v2 bot without a usable model falls back to.
   */
  policy?: 'v2';
  /** v2 gate: the win% loss above which a move counts as bad (0-100). */
  modelFloor?: number;
  /** v2 gate: 0-100 chance a bad move is replayed anyway. */
  modelLeak?: number;
  /** v2 gate: 0-100, where 100 is twice the player's fitted blind spots. */
  modelBlunderLevel?: number;
  /**
   * v2 gate, material banding: a move that is already past the blunder floor is also held to its material.
   * This is the win% a material deficit must cost before it counts as a *material error* (0 = off).
   */
  modelMaterialFloor?: number;
  /**
   * v2 gate, material banding: 0-100 chance a material error is *blocked*, by the ply at which the deficit
   * first appears in the engine's line (on or before 4 / 8 / 12). The remainder is the chance it is played
   * anyway — a human sees a two-move material loss, and rarely sees one eight plies out.
   */
  modelMaterialGate4?: number;
  modelMaterialGate8?: number;
  modelMaterialGate12?: number;
  /**
   * v2 win conversion: 0-100 chance this player *sees* a win that only becomes visible by ply N — a pawn (or more)
   * held to the end of the engine's line, or a forced mate. A seen win is played outright (100 %, whatever the
   * weights or the temperature say); a missed one leaves the ordinary policy untouched. 0 = never force, which is
   * what every profile saved before these fields plays.
   */
  modelWinSeen4?: number;
  modelWinSeen8?: number;
  modelWinSeen12?: number;
  /** 0-100 discount applied to a move that recreates an earlier position (0 = off). */
  modelRepeatPenalty?: number;
};

export type MotifStat = {
  observed: number;
  baseline: number;
};

/**
 * Five move-quality bands measured against Stockfish's best line, using the Lichess win% curve.
 * `top` is the indistinguishable cluster (<= 0.8 win% lost, which includes SF's first choice);
 * the rest are the Lichess inaccuracy / mistake / blunder thresholds (5 / 10 / 15 win%).
 */
export type QualityBand = 'top' | 'within5' | 'within10' | 'within15' | 'blunder';

/**
 * What the target player's moves actually looked like during profiling. Shares are Dirichlet-smoothed
 * so a small sample cannot claim a 0% or 40% blunder rate; `rankLoss` is the measured win% loss of
 * each Stockfish rank, which is what lets live play reason about quality without reading engine scores.
 */
export type QualityProfile = {
  ranAt: string;
  depth: number;
  lines: number;
  positions: number;
  counts: Record<QualityBand, number>;
  shares: Record<QualityBand, number>;
  /** Mean win% given up per move against Stockfish's best line. */
  meanLoss: number;
  /** Share of moves that were exactly Stockfish's first choice. */
  exactTop: number;
  /** Share of moves that fell outside the MultiPV list entirely (folded into `blunder`). */
  outsideLines: number;
  /** Mean win% loss per Stockfish rank, forced monotone non-decreasing. */
  rankLoss: number[];
  /** Estimated win% loss for a move that was not in the MultiPV list at all. */
  outsideLoss: number;
  byPhase: Record<'opening' | 'middlegame' | 'endgame', Record<QualityBand, number>>;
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
  /** Measured band mix of the player's moves and of the bot's moves over the same positions. */
  playerBands?: Record<QualityBand, number>;
  botBands?: Record<QualityBand, number>;
  /** Total-variation distance between the two mixes: 0 identical, 1 disjoint. */
  bandDistance?: number;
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
  /** Measured move-quality mix of the target player; absent until the PGNs are analyzed. */
  quality?: QualityProfile;
  /**
   * The frozen BinProp v2 policy, when `tuning.policy === 'v2'`. This is the whole decision model: a saved
   * bot plays exactly the weights, motif order, search shape and gate that are stored here.
   */
  modelV2?: V2Model;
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
  /** Real search budget this move got, in milliseconds (the simulated `usedMs` is think time, not search). */
  searchMs?: number;
  /** Which Stockfish build decided it: Lite and Full disagree about the best move in sharp positions. */
  engineBuild?: 'lite' | 'full';
};

export const DEFAULT_TIME_CONTROL: TimeControl = {
  primary: { minutes: 10, increment: 5, moves: 40 },
  secondary: { minutes: 5, increment: 3, moves: 'G' },
};

export const MAX_TACTICAL_DEPTH = 11;
/**
 * Option B's ceiling. The material gate is 8-20x cheaper per node than the selective search, so a
 * slow clock (15+10) can actually reach twelve plies; fast controls stop earlier and report the
 * depth they reached. Option A keeps its own 11-ply ceiling untouched.
 */
export const MAX_MATERIAL_PLY = 12;

export const DEFAULT_TUNING: BotTuning = {
  pace: 48,
  depth: 9,
  candidateFilter: 55,
  randomness: 38,
  maxThinkSeconds: 1200,
  blunderGuard: 65,
  tacticalDepth: 7,
  tacticalEngine: 'B',
  tacticalBreadth: 65,
  breadthEarly: 65,
  breadthMidEarly: 65,
  breadthMidLate: 65,
  breadthLate: 65,
  attackAwareness: 62,
  sfPreference: 50,
  defensiveAwareness: 68,
  troubleSeconds: 30,
  qualityFidelity: 70,
  qualityShift: 60,
  blunderFidelity: 35,
  // The v2 material gate starts off (floor 0): it changes how a bot plays, so it is the user's call. The bands
  // are already the example the feature was specified with — 100 / 80 / 60 % blocked at ply ≤4 / ≤8 / ≤12.
  modelMaterialFloor: 0,
  modelMaterialGate4: 100,
  modelMaterialGate8: 80,
  modelMaterialGate12: 60,
  // Win conversion ships OFF here on purpose: it changes how a bot plays (a seen win is forced outright), so a
  // profile saved before it existed must keep playing as it did. A new bot fills these from `NEW_V2_WIN_SEEN`.
  modelWinSeen4: 0,
  modelWinSeen8: 0,
  modelWinSeen12: 0,
};

/**
 * What a **new** v2 bot starts with for the win-sight bands: the player sees a win that shows at once, and misses
 * about one in ten that only lands twelve plies out. Attack is easier than defence, so these sit well above the
 * error bands' 100 / 80 / 60 — a human finds the tactic far more often than they spot the refutation.
 */
export const NEW_V2_WIN_SEEN = { 4: 100, 8: 95, 12: 90 } as const;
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
  /**
   * The real search budget this move was granted, in milliseconds. `usedMs` is the *simulated* think time that
   * drains the clock, so it cannot answer "how much engine did this move buy" — which is exactly what the
   * 2026-12-06 Rxf2 report needed (`spent 8.9s`, real budget 1000 ms).
   */
  searchMs?: number;
  /**
   * Which Stockfish build decided this move. Lite and Full disagree about the best move in sharp positions
   * (2026-12-06: Full `Rxf2`, Lite `Rxc1` +3.28), so a note is only comparable with a report from the same one.
   */
  engineBuild?: 'lite' | 'full';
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
  /**
   * The event's real-search settings, copied onto the game so a review can reconstruct what a move cost:
   * `0` = follow the clock; otherwise the per-move cap in milliseconds. `speedScale` divides the real time.
   * Before this a review had no way to tell a "Thorough (1000 ms)" game from a clock-following one.
   */
  searchCapMs?: number;
  speedScale?: number;
  /**
   * Why a game had to be adjudicated as a technical result. Kept on the record so the failure survives a
   * page reload (the toast is transient and the console is cleared by one) and can be copied out.
   */
  technical?: { message: string; stack?: string };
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
