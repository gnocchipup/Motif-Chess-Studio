import { Chess, type Move, type Square } from 'chess.js';
import { decideBotMove, isV2Bot, uci } from './bot';
import type { BrowserEngine } from './engine';
import type { EnginePool } from './enginePool';
import { V2_MIN_BUDGET_MS } from './modelV2/play';
import { getPositionFeatures } from './motifs';
import { clockTag, timeControlTag } from './pgn';
import { finishMove, initialClocks, movesUntilControl, thinkTimeMs } from './timing';
import { DEFAULT_TUNING, type BookRecord, type BotProfile, type GameMove, type PlayedGame, type TimeControl } from './types';
import { botUsername } from './identity';
import { computeMatchmakingWeights } from './matchmaking';
import { timeoutResult } from './timeout';

/* ------------------------------------------------------------------ Elo */

export { DEFAULT_RATING, kFactor, eloUpdate } from './elo';

/* ------------------------------------------------------ Round robin / table */

export type Pairing = { white: string; black: string; round: number };

/** Circle-method schedule. `double` repeats every pairing with colours reversed. */
export function roundRobin(ids: string[], double: boolean): Pairing[] {
  const BYE = '__bye__';
  const players = ids.length % 2 ? [...ids, BYE] : [...ids];
  const n = players.length;
  const rounds = n - 1;
  const first: Pairing[] = [];
  const balance = new Map<string, number>(ids.map((id) => [id, 0]));
  let ring = [...players];
  for (let round = 0; round < rounds; round++) {
    for (let board = 0; board < n / 2; board++) {
      const a = ring[board];
      const b = ring[n - 1 - board];
      if (a === BYE || b === BYE) continue;
      // Whoever has had White less often (net) gets it, so colours stay within one game.
      const whiteIsA = (balance.get(a) ?? 0) <= (balance.get(b) ?? 0);
      const [white, black] = whiteIsA ? [a, b] : [b, a];
      balance.set(white, (balance.get(white) ?? 0) + 1);
      balance.set(black, (balance.get(black) ?? 0) - 1);
      first.push({ white, black, round: round + 1 });
    }
    ring = [ring[0], ring[n - 1], ...ring.slice(1, n - 1)];
  }
  if (!double) return first;
  return [...first, ...first.map((p) => ({ white: p.black, black: p.white, round: p.round + rounds }))];
}

/**
 * Gauntlet: a hero plays every opponent `gamesPerOpponent` times, colours alternating each round.
 * Rounds run in order so every opponent gets a game before the next round starts.
 */
export function gauntletPairings(heroId: string, opponentIds: string[], gamesPerOpponent: number): Pairing[] {
  const pairings: Pairing[] = [];
  const opponents = [...new Set(opponentIds)].filter((id) => id !== heroId);
  for (let round = 0; round < Math.max(1, gamesPerOpponent); round++) {
    for (const opponent of opponents) {
      pairings.push(round % 2 === 0
        ? { white: heroId, black: opponent, round: round + 1 }
        : { white: opponent, black: heroId, round: round + 1 });
    }
  }
  return pairings;
}

/**
 * Bot Arena pairing: pick the least-played bot (weighted), then an opponent weighted toward
 * its rating while avoiding its most recent opponents. Colors are random.
 */
export function arenaPairing(
  pool: { id: string; rating: number; games_played: number }[],
  recentPairKeys: string[],
  round: number,
  rng: () => number = Math.random,
): Pairing | null {
  if (pool.length < 2) return null;
  const weightedPick = (items: typeof pool, weights: number[]) => {
    const total = weights.reduce((sum, w) => sum + w, 0);
    if (total <= 0) return items[Math.floor(rng() * items.length)];
    let draw = rng() * total;
    for (let i = 0; i < items.length; i++) {
      draw -= weights[i];
      if (draw <= 0) return items[i];
    }
    return items[items.length - 1];
  };
  const first = weightedPick(pool, pool.map((b) => 1 / (1 + b.games_played * 0.35)));
  const recentOpponents = recentPairKeys
    .map((key) => key.split('|'))
    .filter(([a, b]) => a === first.id || b === first.id)
    .map(([a, b]) => (a === first.id ? b : a))
    .slice(0, 3);
  const others = pool.filter((b) => b.id !== first.id);
  const second = weightedPick(others, computeMatchmakingWeights(others, first.rating, recentOpponents));
  return rng() < 0.5
    ? { white: first.id, black: second.id, round }
    : { white: second.id, black: first.id, round };
}

export type Standing = {
  id: string; name: string; played: number; wins: number; draws: number; losses: number; points: number; sb: number;
};

/** Points, then Sonneborn-Berger (defeated opponents' points + half of drawn opponents'), then wins. */
export function computeStandings(entrants: { id: string; name: string }[], games: PlayedGame[]): Standing[] {
  const table = new Map<string, Standing>(entrants.map((e) => [e.id, { id: e.id, name: e.name, played: 0, wins: 0, draws: 0, losses: 0, points: 0, sb: 0 }]));
  for (const game of games) {
    const white = game.whiteId ? table.get(game.whiteId) : undefined;
    const black = game.blackId ? table.get(game.blackId) : undefined;
    if (!white || !black) continue;
    white.played += 1; black.played += 1;
    if (game.result === '1-0') { white.wins += 1; white.points += 1; black.losses += 1; }
    else if (game.result === '0-1') { black.wins += 1; black.points += 1; white.losses += 1; }
    else { white.draws += 1; black.draws += 1; white.points += 0.5; black.points += 0.5; }
  }
  for (const game of games) {
    const white = game.whiteId ? table.get(game.whiteId) : undefined;
    const black = game.blackId ? table.get(game.blackId) : undefined;
    if (!white || !black) continue;
    if (game.result === '1-0') white.sb += black.points;
    else if (game.result === '0-1') black.sb += white.points;
    else { white.sb += black.points / 2; black.sb += white.points / 2; }
  }
  return [...table.values()].sort((a, b) => b.points - a.points || b.sb - a.sb || b.wins - a.wins || a.name.localeCompare(b.name));
}

export const scoreOf = (result: PlayedGame['result']) => result === '1-0' ? 1 : result === '0-1' ? 0 : 0.5;

/**
 * How a run is asked to finish.
 *
 * `paused` freezes everything. `stop` is the hard one: the current games are abandoned and nothing is recorded.
 * `drain` is the graceful one — no new game is started, but the games already in play run to their own end and
 * are counted, so the standings never lose a half-played game.
 */
export type RunControl = { stop: boolean; paused: boolean; drain?: boolean };
const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));
export async function waitIfPaused(control: RunControl) {
  while (control.paused && !control.stop) await sleep(150);
}

export async function runJobs<T>(
  jobs: T[], concurrency: number, pool: EnginePool, control: RunControl,
  work: (job: T, engine: BrowserEngine) => Promise<void>,
): Promise<void> {
  let next = 0;
  const lane = async () => {
    for (;;) {
      await waitIfPaused(control);
      // `stop` abandons the lane; `drain` only refuses the *next* job, so the one in hand finishes first.
      if (control.stop || control.drain) return;
      const index = next++;
      if (index >= jobs.length) return;
      const engine = await pool.acquire();
      // A game that was stopped can leave its last search in flight; end it before the worker is handed on, so
      // the next lane is not the one that pays for it (and a v2 bot never loses its model to a stale search).
      // Optional call: the test doubles pass a bare object as an engine.
      try { await work(jobs[index], engine); } finally { engine.stop?.(); pool.release(engine); }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, jobs.length)) }, lane));
}

/* ------------------------------------------------------- Headless game play */

export type Side = { kind: 'bot'; bot: BotProfile } | { kind: 'sf'; depth: number };
export const sideName = (side: Side) => side.kind === 'bot' ? botUsername(side.bot) : `Stockfish 19 (depth ${side.depth})`;

const SF_TUNING = { ...DEFAULT_TUNING, pace: 45, maxThinkSeconds: 8, troubleSeconds: 20 };

export function pressureOf(board: Chess, side: 'w' | 'b') {
  const enemy = side === 'w' ? 'b' : 'w';
  const king = board.findPiece({ type: 'k', color: side })[0];
  let kingPressure = 0;
  if (king) {
    const file = 'abcdefgh'.indexOf(king[0]);
    const rank = Number(king[1]);
    for (let df = -1; df <= 1; df++) for (let dr = -1; dr <= 1; dr++) {
      const f = file + df, r = rank + dr;
      if (f >= 0 && f < 8 && r >= 1 && r <= 8) kingPressure += board.attackers(`${'abcdefgh'[f]}${r}` as Square, enemy).length;
    }
  }
  const tension = board.board().flat().filter((piece) => piece && piece.color === side && piece.type !== 'k' && board.isAttacked(piece.square, enemy)).length;
  return { tension, king: kingPressure };
}

export type PlayOptions = {
  white: Side; black: Side; books: BookRecord[]; control: TimeControl; engine: BrowserEngine;
  startFen?: string; searchCapMs: number; maxMoves: number; headers?: Record<string, string>; round?: number;
  /** Real search time is divided by this so a simulation can run faster than its clocks (default 1). */
  speedScale?: number;
  /** Fired after every committed move, so a runner can watch progress instead of guessing a game's length. */
  onMove?: (ply: number, move: GameMove) => void;
  /**
   * Fired while a move is still being thought about: once before the decision and then from inside the
   * bot's search. A runner's stall watchdog re-arms on it, so **silence** means "nothing is happening",
   * not "the search is slow". Without it, a legitimate 12-ply gate on a slow clock (or two lanes sharing
   * one main thread) is indistinguishable from a hung game.
   */
  onActivity?: () => void;
  isStopped: () => boolean; waitIfPaused: () => Promise<void>;
};

/**
 * How long a game may go without a new move **or any search activity** before it is treated as stuck.
 *
 * Games are not capped by total duration any more: on the clock at 1× a 3+2 game legitimately spends
 * about as many real minutes as a real one (the PGN's own `[%emt]` tags), so a whole-game cap either
 * kills healthy games or has to be so long that it never fires.
 *
 * This number is only the *last resort* limit. The runner feeds its watchdog with `PlayOptions.onMove`
 * and `PlayOptions.onActivity`, and counts only time that could make progress (the run is not paused and
 * the tab is visible), so a slow move cannot trip it — only a game that has genuinely gone quiet can.
 */
export function gameStallLimitMs(speedScale = 1): number {
  return Math.round(120_000 / Math.max(1, speedScale));
}

/**
 * Plays one complete game with simulated clocks (no real waiting): each move's
 * "thinking time" comes from the same human-pacing model used in live play and
 * is deducted from the multi-stage clock, so clocks, increments, stage changes
 * and time forfeits all behave as in a real game. Returns null if stopped.
 */
export async function playGame(o: PlayOptions): Promise<PlayedGame | null> {
  const board = new Chess(o.startFen);
  const startFen = board.fen();
  let clocks = initialClocks(o.control);
  const moves: GameMove[] = [];
  const pressure = { w: { tension: 0, king: 0 }, b: { tension: 0, king: 0 } };
  let lastUsed = 0;
  let result: PlayedGame['result'] = '1/2-1/2';
  let termination = 'Move limit (adjudicated draw)';
  const maxPlies = Math.max(2, o.maxMoves * 2);

  for (;;) {
    if (board.isGameOver()) {
      if (board.isCheckmate()) { result = board.turn() === 'w' ? '0-1' : '1-0'; termination = 'Checkmate'; }
      else {
        result = '1/2-1/2';
        termination = board.isStalemate() ? 'Stalemate' : board.isThreefoldRepetition() ? 'Threefold repetition' : board.isInsufficientMaterial() ? 'Insufficient material' : 'Fifty-move rule';
      }
      break;
    }
    if (moves.length >= maxPlies) break;
    await o.waitIfPaused();
    if (o.isStopped()) return null;

    const side = board.turn();
    const player = side === 'w' ? o.white : o.black;
    const history = board.history({ verbose: true });
    const previous = history[history.length - 1] ?? null;
    const legal = board.moves({ verbose: true });
    const features = getPositionFeatures(board, previous, pressure[side].tension, pressure[side].king, lastUsed);
    const movesLeft = movesUntilControl(clocks, side, o.control);
    let chosen: Move;
    let source: GameMove['source'];
    let used: number;
    let tacticalNote: string | undefined;
    // The real search budget this decision got (the simulated `used` cannot answer that).
    let searchMs: number | undefined;
    // Which Stockfish answered, so a review can compare like with like.
    let engineBuild: 'lite' | 'full' | undefined;
    // Simulation speed scales the REAL search time; the simulated clock still drains the full think time,
    // so a 2x/4x event finishes faster in wall-clock while keeping the time-control feel. Explicit caps
    // (Fast/Balanced/Thorough) are already small and are left as-is.
    const speedScale = Math.max(1, o.speedScale ?? 1);
    const moveBudget = (target: number, floorMs = 0) => {
      const base = o.searchCapMs > 0 ? Math.min(o.searchCapMs, target * .86) : (target * .86) / speedScale;
      // A v2 move *is* one ranked pass, so a starved pass makes the bot weaker rather than faster. The floor
      // is the builder inspector's own pass length, divided by Simulation speed so a fast event stays fast.
      return Math.max(base, floorMs / speedScale);
    };
    try {
      if (player.kind === 'bot') {
        const target = thinkTimeMs(features, clocks[side], movesLeft, player.bot.tuning, moves.length);
        const floorMs = isV2Bot(player.bot) ? V2_MIN_BUDGET_MS : 0;
        const budget = Math.max(0, Math.min(moveBudget(target, floorMs), clocks[side] * .2, clocks[side] - 35));
        const book = o.books.find((item) => item.id === player.bot.bookId);
        // Arm the watchdog before the decision, not only when its search starts: a book lookup, a cold
        // engine worker and the search itself are one continuous "no move yet" gap for the runner.
        o.onActivity?.();
        const decision = await decideBotMove(board, player.bot, book, o.engine, budget, previous, {
          remainingClockMs: clocks[side],
          shouldAbort: o.isStopped,
          onActivity: o.onActivity,
        });
        chosen = decision.move;
        source = decision.source;
        searchMs = decision.searchMs;
        engineBuild = decision.engineBuild;
        // A v2 bot that had to fall back says so in the move's note: the builder's inspector reports what the
        // model *would* play, so a silent fallback would look like the inspector being wrong.
        tacticalNote = [
          decision.tactical?.summaryNote ?? decision.model?.note,
          decision.fallback ? `model v2 fell back: ${decision.fallback}` : '',
        ].filter(Boolean).join(' · ') || undefined;
        used = decision.source === 'book' ? Math.round(350 + Math.random() * 900) : target;
      } else {
        const target = thinkTimeMs(features, clocks[side], movesLeft, SF_TUNING, moves.length);
        let ranking: string[] = [];
        o.onActivity?.();
        searchMs = Math.round(Math.max(150, Math.round(moveBudget(target))));
        try { ranking = await o.engine.search(board.fen(), player.depth, 1, searchMs); }
        catch { if (o.isStopped()) return null; }
        chosen = legal.find((move) => uci(move) === ranking[0]) ?? legal[Math.floor(Math.random() * legal.length)];
        source = 'engine';
        used = target;
      }
    } catch (error) {
      if (o.isStopped()) return null;
      throw error;
    }
    if (o.isStopped()) return null;

    if (used >= clocks[side]) {
      ({ result, termination } = timeoutResult(board, side));
      break;
    }
    board.move({ from: chosen.from, to: chosen.to, ...(chosen.promotion ? { promotion: chosen.promotion } : {}) });
    clocks = finishMove({ ...clocks, [side]: clocks[side] - used }, side, o.control);
    board.setComment(`[%clk ${clockTag(clocks[side])}] [%emt ${clockTag(used)}]`);
    moves.push({
      color: side, san: chosen.san, from: chosen.from, to: chosen.to, promotion: chosen.promotion,
      clockMs: clocks[side], usedMs: used, source, tacticalNote,
      ...(searchMs !== undefined ? { searchMs } : {}),
      ...(engineBuild ? { engineBuild } : {}),
    });
    o.onMove?.(moves.length, moves[moves.length - 1]);
    pressure[side] = pressureOf(board, side);
    lastUsed = used;
  }

  const tags: Record<string, string> = {
    Event: 'Motif Studio', Site: 'Local browser', Date: new Date().toISOString().slice(0, 10).replace(/-/g, '.'),
    Round: o.round ? String(o.round) : '-', White: sideName(o.white), Black: sideName(o.black),
    TimeControl: timeControlTag(o.control), ...o.headers, Result: result, Termination: termination,
  };
  for (const [key, value] of Object.entries(tags)) board.setHeader(key, value);
  return {
    id: crypto.randomUUID(), round: o.round ?? 0,
    white: sideName(o.white), black: sideName(o.black),
    whiteId: o.white.kind === 'bot' ? o.white.bot.id : undefined,
    blackId: o.black.kind === 'bot' ? o.black.bot.id : undefined,
    result, termination, startFen, moves, pgn: board.pgn({ maxWidth: 100 }), control: o.control,
    searchCapMs: o.searchCapMs, speedScale: Math.max(1, o.speedScale ?? 1),
  };
}
