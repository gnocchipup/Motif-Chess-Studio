import { Chess, type Move } from 'chess.js';
import type { BrowserEngine } from './engine';
import { captureValue } from './modelV2/material';
import { decideV2Move, type V2Decision } from './modelV2/play';
import { bookMove } from './polyglot';
import { blunderReach } from './selection';
import { measuredLossLookup, type TacticalSearchResult } from './tactics';
import { runBotTacticalSearch, tacticalEngineOf } from './tactical';
import { DEFAULT_TUNING, type BookRecord, type BotProfile } from './types';

export const uci = (move: Pick<Move, 'from' | 'to' | 'promotion'>) => `${move.from}${move.to}${move.promotion || ''}`;

/**
 * FEN keys (first four fields) of every position the game has passed through, taken from chess.js' own move
 * history so a game that started from a custom FEN is still described correctly. Used by the v2 repetition
 * prior, which is the only memory the model has across moves.
 */
function positionKeys(board: Chess): string[] {
  const moves = board.history({ verbose: true });
  const fens: string[] = [];
  if (moves.length) fens.push(moves[0].before);
  for (const move of moves) fens.push(move.after);
  return fens.map((fen) => fen.split(' ').slice(0, 4).join(' '));
}

export type BotDecision = {
  move: Move;
  source: 'book' | 'motif';
  engineOk: boolean;
  tactical?: TacticalSearchResult;
  /**
   * Set when the BinProp v2 policy chose the move. That path runs no tactical search by design, so a caller
   * that wants to explain a move must read `model.note` when `tactical` is absent.
   */
  model?: V2Decision;
  /**
   * Why a v2 bot did **not** use its model on this move and played the motif path instead. Recorded so the
   * game review can say it: without this, a silent fallback makes the builder's inspector look wrong (it
   * reports what the model *would* play, while the game played something a score-blind path chose).
   */
  fallback?: string;
  /**
   * The real search budget the decision was granted, in milliseconds — after the event's cap, Simulation speed
   * and the clock clamps. The simulated `[%emt]` a game records is a *think-time* number, so without this a
   * review cannot say how much searching a move actually bought (the 2026-12-06 Rxf2 report: `spent 8.9s`,
   * real budget 1000 ms).
   */
  searchMs?: number;
  /**
   * Which Stockfish build answered — `lite` (bundled) or `full` (the 94 MB CDN build). The two disagree about
   * the best move in sharp positions, so a move note is only comparable with a report from the same build.
   */
  engineBuild?: 'lite' | 'full';
};

/** A bot whose whole policy is the learned v2 model (flag **and** a validated model). */
export function isV2Bot(bot: BotProfile): boolean {
  return bot.tuning.policy === 'v2' && !!bot.modelV2;
}

export type DecideOptions = {
  remainingClockMs?: number;
  shouldAbort?: () => boolean;
  deterministic?: boolean;
  /**
   * Fired when the decision starts and re-fired from inside the search while it is running, so a
   * tournament runner can tell "this move is still being calculated" from "this game is stuck".
   */
  onActivity?: () => void;
};

/** One MultiPV line of the engine pass, used to grade and prune the candidate list. */
export type EngineScore = { whiteCp: number; whiteMate: number | null };

type EnginePass = {
  /** Ranked MultiPV order, best first. */
  moves: string[];
  /** White-POV score per move, when the pass returned any. */
  scores: Map<string, EngineScore>;
  /** False when the pass was cut short (partial list, or none at all). */
  complete: boolean;
};

const EMPTY_PASS: EnginePass = { moves: [], scores: new Map(), complete: false };

/**
 * The engine pass that decides *which* moves are considered and *how much each one costs*.
 *
 * Scores are the point: a rank alone can only say "third best", which the measured rank→loss curve reads
 * as a ~3 win% slip, while in a sharp position the third best move can lose the game. The cp values are
 * graded against the same Lichess win% curve the profile was measured with.
 */
async function rankWithin(engine: BrowserEngine, fen: string, depth: number, count: number, budget: number, shouldAbort?: () => boolean): Promise<EnginePass> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  try {
    // A cold or busy engine cannot hold up the local search or use up the player's clock.
    return await Promise.race([
      engine.searchScored(fen, depth, count, Math.max(150, Math.round(budget - 24))).then((result) => {
        const scores = new Map(result.lines.map((line) => [line.uci, { whiteCp: line.whiteCp, whiteMate: line.whiteMate }]));
        const moves = result.lines.map((line) => line.uci);
        // A `bestmove` with no surviving PV line still tells us the move; it just carries no score.
        if (result.best && !moves.includes(result.best)) moves.unshift(result.best);
        return { moves, scores, complete: result.complete && moves.length > 0 } as EnginePass;
      }),
      new Promise<EnginePass>((resolve, reject) => {
        // Stop the worker so it is free for the next move: abandoning the promise used to leave the
        // engine "busy", which silently dropped every later rank pass in the game (and with it the
        // only memory of Stockfish's order).
        timer = setTimeout(() => { engine.stop?.(); resolve(EMPTY_PASS); }, budget);
        if (shouldAbort) poll = setInterval(() => { if (shouldAbort()) reject(new Error('Search cancelled.')); }, 22);
      }),
    ]);
  } finally { clearTimeout(timer); clearInterval(poll); }
}

/**
 * The bot's full decision pipeline:
 * 1. Polyglot opening book lookup (instant if in book).
 * 2. **BinProp v2 policy** (when `tuning.policy === 'v2'`): one ranked engine pass → learned probabilities →
 *    realism gate → temperature draw. No tactical search runs on that path; a failure falls through to 3.
 * 3. Optional Stockfish MultiPV rank-order pass + candidate filter.
 * 4. Selective Tactical Search Layer (minimax variation trees, opponent responses,
 *    quiescence search, pre-commit tactical safety checks, and BinProp motif selection).
 */
export async function decideBotMove(
  board: Chess,
  bot: BotProfile,
  book: BookRecord | undefined,
  engine: BrowserEngine | null,
  searchMs: number,
  previous: Move | null,
  options: DecideOptions = {},
): Promise<BotDecision> {
  const started = performance.now();
  options.onActivity?.();
  const legal = board.moves({ verbose: true });
  if (book) {
    try {
      const opening = bookMove(book, board.fen(), legal);
      if (opening) return { move: opening, source: 'book', engineOk: true };
    } catch { /* invalid book: fall through */ }
  }

  const remaining = options.remainingClockMs ?? Infinity;
  const total = Math.max(0, Math.min(Number.isFinite(searchMs) ? searchMs : 0, remaining - 35));

  /**
   * What the opponent's last move took from us, when it was a capture. The root position is already down that
   * material, so the material gate cannot see a line that fails to win it back: the debt is handed to the gate,
   * which measures every line from the pre-capture parity once the engine's best line proves it is recoverable.
   * `previous` is the last move of the game history; the colour test keeps a caller that hands us our own move
   * (or a null) from inventing a debt.
   */
  const materialDebt = previous && previous.color !== board.turn() ? captureValue(previous.captured) : 0;

  // BinProp v2: the model *is* the policy. There is no tactical search on this path, so the whole move
  // budget goes into the ranked engine pass. Any failure (no engine, a cancelled worker, a malformed model)
  // falls through to the legacy path below instead of producing no move — and the reason is recorded, because
  // a silent fallback is invisible exactly when someone is trying to explain a bad move.
  let v2Fallback: string | undefined;
  if (bot.tuning.policy === 'v2' && bot.modelV2 && engine) {
    /**
     * One v2 attempt. A shared engine worker can be left holding a search by a game that was stopped, and the
     * first pass then comes back empty (`BrowserEngine` reclaims the worker), so a failure is retried once —
     * at half the budget, so a hiccup can never double the think time.
     */
    const attemptV2 = async (budgetMs: number): Promise<V2Decision | string> => {
      try {
        return await decideV2Move({
          fen: board.fen(),
          color: board.turn(),
          model: bot.modelV2!,
          engine,
          budgetMs,
          remainingClockMs: options.remainingClockMs,
          positions: positionKeys(board),
          randomness: bot.tuning.randomness,
          leakPercent: bot.tuning.modelLeak,
          blunderLevelPercent: bot.tuning.modelBlunderLevel,
          repeatPenaltyPercent: bot.tuning.modelRepeatPenalty,
          materialFloorPercent: bot.tuning.modelMaterialFloor,
          materialGate4: bot.tuning.modelMaterialGate4,
          materialGate8: bot.tuning.modelMaterialGate8,
          materialGate12: bot.tuning.modelMaterialGate12,
          winSeen4: bot.tuning.modelWinSeen4,
          winSeen8: bot.tuning.modelWinSeen8,
          winSeen12: bot.tuning.modelWinSeen12,
          materialDebt,
          floor: bot.tuning.modelFloor,
          deterministic: options.deterministic,
          shouldAbort: options.shouldAbort,
          onActivity: options.onActivity,
        });
      } catch (error) {
        if (error instanceof Error && error.message === 'Search cancelled.') throw error;
        return error instanceof Error ? error.message : 'the engine pass failed';
      }
    };
    let outcome = await attemptV2(Math.max(150, total));
    if (typeof outcome === 'string') outcome = await attemptV2(Math.max(150, total * 0.5));
    if (typeof outcome === 'string') {
      v2Fallback = outcome;
    } else {
      const chosen = legal.find((move) => uci(move) === outcome.uci);
      if (chosen) {
        return {
          move: chosen, source: 'motif', engineOk: true, model: outcome,
          searchMs: Math.round(Math.max(150, total)),
          ...(engine.buildName ? { engineBuild: engine.buildName } : {}),
        };
      }
      v2Fallback = `the model chose ${outcome.uci}, which is not legal here`;
    }
    // `console.info` (not `warn`): a suite that deliberately exercises the fallback must not make the process
    // look failed, while a real game still logs the reason next to the move that shows it.
    console.info(`Bot builder v2 fell back to the motif path for ${bot.name || 'a bot'}: ${v2Fallback}`);
  }
  const deep = (bot.tuning.tacticalDepth ?? DEFAULT_TUNING.tacticalDepth) >= 6;
  // The pass is scored now, so it is worth more than a rank list and gets a bigger slice of the clock.
  // Its depth floor is 12: below that the cp values are too noisy to grade a move against.
  const passDepth = Math.max(12, Math.round(bot.tuning.depth ?? DEFAULT_TUNING.depth));
  // A deep bot spends at most a quarter of its move on the pass: 1.6 s of a 10-12 s budget is a much
  // better Stockfish answer than 0.9 s, but the tactical search still owns the other three quarters.
  // A shallow bot keeps its old half-second-scale slice. The 175 ms gate below is unchanged, so a deep
  // bot under ~700 ms of move budget still skips the pass rather than giving it a noisy sliver — which
  // is what the 200 ms and 450 ms event caps were already doing.
  const sfBudget = deep ? Math.min(1600, total * .25) : Math.min(900, total * .5);
  let pass = EMPTY_PASS;
  let engineOk = !!engine;
  if (engine && sfBudget >= 175 && legal.length > 1 && !legal.some((move) => move.san.endsWith('#')) && !options.shouldAbort?.()) {
    try {
      pass = await rankWithin(engine, board.fen(), passDepth, Math.min(legal.length, 18), sfBudget, options.shouldAbort);
    } catch (error) {
      if (error instanceof Error && error.message === 'Search cancelled.') throw error;
      engineOk = false;
    }
  }
  if (options.shouldAbort?.()) throw new Error('Search cancelled.');

  const ranking = pass.moves;
  const ranks = new Map(ranking.map((move, index) => [move, index]));
  const ordered = ranking.length
    ? [...legal].sort((a, b) => (ranks.get(uci(a)) ?? 999) - (ranks.get(uci(b)) ?? 999))
    : legal;
  const keptCount = ranking.length
    ? Math.min(ordered.length, Math.max(6, ordered.length - Math.floor(ordered.length * bot.tuning.candidateFilter / 100)))
    : ordered.length;
  // The measured blunder band needs low-ranked candidates to exist, so the pool keeps a couple of tail
  // slots instead of cutting the list strictly at the filter percentage.
  const pool = ranking.length && ordered.length > keptCount + 2
    ? [...ordered.slice(0, keptCount), ...ordered.slice(-2)]
    : ordered.slice(0, keptCount);

  // Spend the tactical budget on moves that can still be played. Anything the engine already measured as
  // costing more than the blunder guard reaches is unreachable for both selection paths, so searching it
  // only costs depth on the candidates that matter. Two keep the choice alive; the tail slots (which exist
  // to feed the blunder band) are the first to go, since a move past the reach can never be chosen.
  const lossOf = measuredLossLookup(pass.scores, board.turn() === 'w' ? 1 : 0);
  const reach = blunderReach(bot.tuning.blunderGuard);
  const withinReach = pool.filter((move) => (lossOf(uci(move)) ?? 0) <= reach);
  let searchPool = withinReach.length >= 2 ? withinReach : pool;
  // Option B's gate exempts the engine's first choice, so it has to reach the gate even when the scored
  // pass measured it past the guard's reach: a sacrifice can look lost for several plies and still be
  // the best move. Option A's pool is untouched.
  if (tacticalEngineOf(bot) === 'B' && ranking.length) {
    const engineChoice = legal.find((move) => uci(move) === ranking[0]);
    if (engineChoice && !searchPool.includes(engineChoice)) searchPool = [engineChoice, ...searchPool];
  }

  const elapsed = performance.now() - started;
  const tactical = await runBotTacticalSearch(
    board,
    searchPool,
    bot,
    {
      legalMoves: legal,
      budgetMs: Math.max(0, total - elapsed),
      remainingClockMs: options.remainingClockMs === undefined ? undefined : Math.max(0, options.remainingClockMs - elapsed),
      previousMove: previous,
      ranks,
      scores: pass.scores,
      shouldAbort: options.shouldAbort,
      onActivity: options.onActivity,
      deterministic: options.deterministic,
    },
  );
  if (options.shouldAbort?.()) throw new Error('Search cancelled.');

  return {
    move: tactical.chosen, source: 'motif', engineOk, tactical,
    ...(v2Fallback ? { fallback: v2Fallback } : {}),
    searchMs: Math.round(Math.max(0, total)),
    ...(engine?.buildName ? { engineBuild: engine.buildName } : {}),
  };
}
