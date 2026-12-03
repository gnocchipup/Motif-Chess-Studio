import { Chess, type Move } from 'chess.js';
import type { BrowserEngine } from './engine';
import { bookMove } from './polyglot';
import { runSelectiveTacticalSearch, type TacticalSearchResult } from './tactics';
import { DEFAULT_TUNING, type BookRecord, type BotProfile } from './types';

export const uci = (move: Pick<Move, 'from' | 'to' | 'promotion'>) => `${move.from}${move.to}${move.promotion || ''}`;

export type BotDecision = {
  move: Move;
  source: 'book' | 'motif';
  engineOk: boolean;
  tactical?: TacticalSearchResult;
};

export type DecideOptions = {
  remainingClockMs?: number;
  shouldAbort?: () => boolean;
  deterministic?: boolean;
};

async function rankWithin(engine: BrowserEngine, fen: string, depth: number, count: number, budget: number, shouldAbort?: () => boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  try {
    // A cold or busy engine cannot hold up the local search or use up the player's clock.
    return await Promise.race([
      engine.search(fen, depth, count, Math.max(150, Math.round(budget - 24))),
      new Promise<string[]>((resolve, reject) => {
        // Stop the worker so it is free for the next move: abandoning the promise used to leave the
        // engine "busy", which silently dropped every later rank pass in the game (and with it the
        // only memory of Stockfish's order).
        timer = setTimeout(() => { engine.stop?.(); resolve([]); }, budget);
        if (shouldAbort) poll = setInterval(() => { if (shouldAbort()) reject(new Error('Search cancelled.')); }, 22);
      }),
    ]);
  } finally { clearTimeout(timer); clearInterval(poll); }
}

/**
 * The bot's full decision pipeline:
 * 1. Polyglot opening book lookup (instant if in book).
 * 2. Optional Stockfish MultiPV rank-order pass + candidate filter.
 * 3. Selective Tactical Search Layer (minimax variation trees, opponent responses,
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
  const legal = board.moves({ verbose: true });
  if (book) {
    try {
      const opening = bookMove(book, board.fen(), legal);
      if (opening) return { move: opening, source: 'book', engineOk: true };
    } catch { /* invalid book: fall through */ }
  }

  const remaining = options.remainingClockMs ?? Infinity;
  const total = Math.max(0, Math.min(Number.isFinite(searchMs) ? searchMs : 0, remaining - 35));
  const deep = (bot.tuning.tacticalDepth ?? DEFAULT_TUNING.tacticalDepth) >= 6;
  const sfBudget = Math.min(450, total * (deep ? .24 : .44));
  let ranking: string[] = [];
  let engineOk = !!engine;
  if (engine && sfBudget >= 175 && legal.length > 1 && !legal.some((move) => move.san.endsWith('#')) && !options.shouldAbort?.()) {
    try {
      ranking = await rankWithin(engine, board.fen(), bot.tuning.depth, Math.min(legal.length, 18), sfBudget, options.shouldAbort);
    } catch (error) {
      if (error instanceof Error && error.message === 'Search cancelled.') throw error;
      engineOk = false;
    }
  }
  if (options.shouldAbort?.()) throw new Error('Search cancelled.');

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

  const elapsed = performance.now() - started;
  const tactical = await runSelectiveTacticalSearch(
    board,
    pool,
    bot,
    {
      legalMoves: legal,
      budgetMs: Math.max(0, total - elapsed),
      remainingClockMs: options.remainingClockMs === undefined ? undefined : Math.max(0, options.remainingClockMs - elapsed),
      previousMove: previous,
      ranks,
      shouldAbort: options.shouldAbort,
      deterministic: options.deterministic,
    },
  );
  if (options.shouldAbort?.()) throw new Error('Search cancelled.');

  return { move: tactical.chosen, source: 'motif', engineOk, tactical };
}
