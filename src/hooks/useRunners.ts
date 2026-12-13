import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { Color } from 'chess.js';
import { arenaPairing, gauntletPairings, gameStallLimitMs, playGame, roundRobin, runJobs, scoreOf, waitIfPaused, type Pairing, type RunControl } from '../lib/arena';
import { botUsername } from '../lib/identity';
import { EnginePool } from '../lib/enginePool';
import { clearTournament, loadTournament, saveTournament } from '../lib/storage';
import type { BookRecord, BotProfile, PlayedGame, TimeControl, TournamentState, UserProfile } from '../lib/types';

type Deps = {
  botsRef: MutableRefObject<BotProfile[]>;
  booksRef: MutableRefObject<BookRecord[]>;
  userRef: MutableRefObject<UserProfile>;
  notify: (message: string, error?: boolean) => void;
  applyResult?: (whiteId: string, blackId: string, scoreWhite: number) => void;
};

export const USER_ENTRANT_ID = 'user';

export type PendingHumanGame = {
  key: string;
  pairing: Pairing;
  control: TimeControl;
  tournamentId: string;
  whiteName: string;
  blackName: string;
};

/* ------------------------------------------------------------ Tournament */

export type TournamentConfig = {
  botIds: string[];
  mode: 'single' | 'double' | 'gauntlet' | 'arena';
  heroId?: string;
  gamesPerOpponent?: number;
  includeHuman?: boolean;
  humanControl?: TimeControl;
  arenaGames?: number;
  control: TimeControl;
  searchCapMs: number;
  maxMoves: number;
  concurrency: number;
  /** Divides real search time so a simulation can run faster than its clocks (1, 2 or 4). */
  speedScale: number;
};

export function useTournamentRunner(deps: Deps) {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const [tournament, setTournament] = useState<TournamentState | null>(null);
  const [pendingHuman, setPendingHuman] = useState<PendingHumanGame | null>(null);
  const tRef = useRef<TournamentState | null>(null);
  const ctl = useRef<RunControl>({ stop: false, paused: false });
  const waiterRef = useRef<{ key: string; resolve: (game: PlayedGame | null) => void } | null>(null);
  const [warming, setWarming] = useState(false);
  const [activeGames, setActiveGames] = useState(0);
  /** Ply of the most recent move across the games in play, so the panel can show a live heartbeat. */
  const [activePly, setActivePly] = useState(0);
  const [withdrawnHuman, setWithdrawnHuman] = useState(false);
  const humanWithdrawn = useRef(false);
  /** True between "End" and the last game in play finishing: no new pairings, the running ones complete. */
  const [draining, setDraining] = useState(false);

  const commit = useCallback((update: (previous: TournamentState) => TournamentState) => {
    if (!tRef.current) return;
    tRef.current = update(tRef.current);
    setTournament(tRef.current);
    saveTournament(tRef.current).catch(() => {});
  }, []);

  useEffect(() => {
    loadTournament().then((saved) => {
      if (!saved || tRef.current) return;
      const restored: TournamentState = saved.status === 'running' || saved.status === 'paused' ? { ...saved, status: 'stopped' } : saved;
      tRef.current = restored;
      setTournament(restored);
    }).catch(() => {});
  }, []);

  const completeHumanGame = useCallback((key: string, game: PlayedGame): boolean => {
    const waiter = waiterRef.current;
    const event = tRef.current;
    if (!waiter || !event || key !== waiter.key ||
      key !== `${event.id}:${game.round}:${game.whiteId}:${game.blackId}` ||
      event.games.some(item => item.id === game.id)) return false;
    commit(previous => ({ ...previous, games: [...previous.games, game] }));
    depsRef.current.applyResult?.(game.whiteId ?? '', game.blackId ?? '', scoreOf(game.result));
    waiterRef.current = null;
    setPendingHuman(null);
    waiter.resolve(game);
    return true;
  }, [commit]);

  const start = useCallback(async (config: TournamentConfig) => {
    if (tRef.current && (tRef.current.status === 'running' || tRef.current.status === 'paused')) return;
    const { botsRef, notify, userRef } = depsRef.current;
    const bots = config.botIds.map((id) => botsRef.current.find((bot) => bot.id === id)).filter((bot): bot is BotProfile => !!bot);
    const isArena = config.mode === 'arena';
    const includeHuman = Boolean(config.includeHuman) && (config.mode === 'single' || config.mode === 'double');
    if (!isArena && bots.length < 2) return notify('Pick at least two bots for a tournament.', true);
    if (isArena && bots.length < 2) return notify('Pick at least two bots for the arena.', true);

    const user = userRef.current;
    const pairings: Pairing[] = isArena ? [] : includeHuman
      ? roundRobin([USER_ENTRANT_ID, ...bots.map((bot) => bot.id)], config.mode === 'double')
      : config.mode === 'gauntlet' && config.heroId
        ? gauntletPairings(config.heroId, bots.map((bot) => bot.id), config.gamesPerOpponent ?? 2)
        : roundRobin(bots.map((bot) => bot.id), config.mode === 'double');

    const initial: TournamentState = {
      id: crypto.randomUUID(), startedAt: new Date().toISOString(), mode: config.mode,
      heroId: config.mode === 'gauntlet' ? config.heroId : undefined,
      includeHuman: includeHuman || undefined,
      humanControl: includeHuman ? structuredClone(config.humanControl ?? config.control) : undefined,
      arenaGames: isArena ? Math.max(0, config.arenaGames ?? 0) : undefined,
      control: structuredClone(config.control), searchCapMs: config.searchCapMs, maxMoves: config.maxMoves,
      entrants: [
        ...(includeHuman ? [{ id: USER_ENTRANT_ID, name: user.username, startRating: user.rating, isHuman: true }] : []),
        ...bots.map((bot) => ({ id: bot.id, name: botUsername(bot), startRating: bot.rating })),
      ],
      total: isArena ? Math.max(0, config.arenaGames ?? 0) : pairings.length, games: [], status: 'running',
    };
    tRef.current = initial;
    setTournament(initial);
    setPendingHuman(null);
    humanWithdrawn.current = false;
    setWithdrawnHuman(false);
    setActiveGames(0);
    setActivePly(0);
    setDraining(false);
    saveTournament(initial).catch(() => {});
    const control: RunControl = { stop: false, paused: false, drain: false };
    ctl.current = control;
    const concurrency = Math.max(1, Math.min(config.concurrency, Math.max(1, pairings.length || config.concurrency)));
    const pool = new EnginePool(concurrency);
    // Warm the workers while the UI shows "Preparing engines…" so the first games don't look stalled.
    setWarming(true);
    try { await Promise.race([pool.warm(), new Promise<void>((resolve) => setTimeout(resolve, 8000))]); }
    finally { setWarming(false); }
    let failures = 0;

    const nameFor = (id: string) => id === USER_ENTRANT_ID ? user.username : botUsername(botsRef.current.find((bot) => bot.id === id) ?? bots.find((bot) => bot.id === id) ?? { name: id });

    // A withdrawing player forfeits the games they have not played yet; the opponent gets the point.
    const forfeitHumanPairing = (pairing: Pairing) => {
      const humanIsWhite = pairing.white === USER_ENTRANT_ID;
      const result: PlayedGame['result'] = humanIsWhite ? '0-1' : '1-0';
      const whiteName = nameFor(pairing.white);
      const blackName = nameFor(pairing.black);
      const pgn = `[Event "Motif Studio"]\n[Round "${pairing.round}"]\n[White "${whiteName}"]\n[Black "${blackName}"]\n[Result "${result}"]\n[Termination "Withdrawal"]\n\n${result}`;
      const forfeit: PlayedGame = {
        id: crypto.randomUUID(), round: pairing.round, white: whiteName, black: blackName,
        whiteId: pairing.white, blackId: pairing.black,
        result, termination: 'Withdrawal', startFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        moves: [], pgn, control: initial.control,
      };
      commit((previous) => previous.games.some((item) => item.id === forfeit.id) ? previous : { ...previous, games: [...previous.games, forfeit] });
      depsRef.current.applyResult?.(forfeit.whiteId ?? '', forfeit.blackId ?? '', scoreOf(forfeit.result));
    };

    // A technical failure (thrown search or a wall-clock watchdog trip) is recorded as a neutral draw so
    // the pairing counts and the standings/progress totals always reconcile — a game never vanishes.
    const adjudicate = (pairing: Pairing, white: BotProfile, black: BotProfile, termination: string, failure?: unknown): PlayedGame => {
      const whiteName = botUsername(white);
      const blackName = botUsername(black);
      const pgn = `[Event "Motif Studio"]\n[Round "${pairing.round}"]\n[White "${whiteName}"]\n[Black "${blackName}"]\n[Result "1/2-1/2"]\n[Termination "${termination}"]\n\n1/2-1/2`;
      return {
        id: crypto.randomUUID(), round: pairing.round, white: whiteName, black: blackName,
        whiteId: white.id, blackId: black.id, result: '1/2-1/2', termination,
        startFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', moves: [], pgn, control: initial.control,
        // Persisted so the cause survives a reload: the review panel can show and copy it.
        technical: failure === undefined ? undefined : {
          message: failure instanceof Error ? failure.message : String(failure),
          stack: failure instanceof Error ? failure.stack : undefined,
        },
      };
    };
    const speedScale = Math.max(1, config.speedScale || 1);
    // A game is only abandoned when it stops producing moves (see `gameStallLimitMs`); a clock-following
    // 3+2 game legitimately runs for minutes, so there is no total-duration cap.
    const stallLimitMs = gameStallLimitMs(speedScale);

    const runBotPairing = async (pairing: Pairing, engine: import('../lib/engine').BrowserEngine) => {
      const { botsRef: bots_, booksRef, applyResult } = depsRef.current;
      const white = bots_.current.find((bot) => bot.id === pairing.white);
      const black = bots_.current.find((bot) => bot.id === pairing.black);
      if (!white || !black) return;
      let game: PlayedGame | null = null;
      let failure: unknown = null;
      let aborted = false;
      let stallTimer = 0;
      // The watchdog measures **silence**, not slowness. A committed move re-arms it (`onMove`) and so
      // does the search itself (`onActivity`): option B searches to the configured ply, so a slow clock
      // legitimately hands one move tens of seconds, and because that search is TypeScript on the main
      // thread, two lanes in parallel make a healthy move take a multiple of its own slice. Time spent
      // paused, or with the tab in the background (where the browser throttles the search's own yields),
      // is not a game going quiet either. Only a game that produces nothing at all for the whole limit is
      // treated as stuck — which is what "no move for 60s" used to catch by accident.
      let silenceMs = 0;
      let lastTickAt = performance.now();
      const arm = () => { silenceMs = 0; };
      // Resolves only when the game has gone quiet for the whole stall limit, not when it has merely
      // taken a while: the timer is re-armed by every move and every heartbeat the game reports.
      const watchdog = new Promise<null>((resolve) => {
        const tick = () => {
          const now = performance.now();
          if (!control.paused && !document.hidden) silenceMs += now - lastTickAt;
          lastTickAt = now;
          if (silenceMs >= stallLimitMs) { resolve(null); return; }
          stallTimer = window.setTimeout(tick, Math.min(1000, stallLimitMs));
        };
        stallTimer = window.setTimeout(tick, Math.min(1000, stallLimitMs));
      });
      setActiveGames((n) => n + 1);
      try {
        const gamePromise = playGame({
          white: { kind: 'bot', bot: structuredClone(white) }, black: { kind: 'bot', bot: structuredClone(black) },
          books: booksRef.current, control: initial.control, engine, searchCapMs: config.searchCapMs, maxMoves: config.maxMoves,
          speedScale, round: pairing.round,
          onMove: (ply) => { arm(); setActivePly(ply); },
          onActivity: arm,
          headers: {
            Event: config.mode === 'gauntlet' ? 'Gauntlet' : config.mode === 'arena' ? 'Bot Arena' : `Round robin ${config.mode === 'double' ? '(double)' : '(single)'}`,
            WhiteElo: String(Math.round(white.rating)), BlackElo: String(Math.round(black.rating)),
          },
          isStopped: () => control.stop || aborted, waitIfPaused: () => waitIfPaused(control),
        });
        void gamePromise.catch(() => {}); // if the watchdog wins, don't leave a dangling rejection
        game = await Promise.race([gamePromise, watchdog]);
        if (!game && !control.stop) { aborted = true; failure = new Error(`no move or search activity for ${Math.round(stallLimitMs / 1000)}s`); }
      } catch (error) {
        failure = error;
      } finally { window.clearTimeout(stallTimer); setActiveGames((n) => Math.max(0, n - 1)); }
      if (!game) {
        if (control.stop) return;
        aborted = true;
        failures += 1;
        game = adjudicate(pairing, white, black, 'Adjudicated draw (technical)', failure ?? new Error('The game could not be completed.'));
      }
      commit((previous) => ({ ...previous, games: [...previous.games, game!] }));
      applyResult?.(white.id, black.id, scoreOf(game.result));
      if (failure) {
        // Keep the full failure in the console: the toast has to stay short, but a report of "a game was
        // adjudicated" needs the stack to be diagnosable.
        console.error('Adjudicated game', { pairing, failure });
        notify(`A game (${botUsername(white)} vs ${botUsername(black)}) was adjudicated: ${failure instanceof Error ? failure.message : String(failure)}`, true);
      }
    };

    try {
      if (isArena) {
        const target = Math.max(0, config.arenaGames ?? 0);
        const recentPairs: string[] = [];
        let reserved = 0;
        const lane = async () => {
          for (;;) {
            await waitIfPaused(control);
            // Ending the arena stops the *next* pairing, not the game in hand: that one is played out and counted.
            if (control.stop || control.drain) return;
            if (target > 0 && reserved >= target) return;
            reserved += 1;
            const currentBots = depsRef.current.botsRef.current.filter((bot) => config.botIds.includes(bot.id));
            const round = Math.floor(reserved / Math.max(1, currentBots.length)) + 1;
            const pairing = arenaPairing(currentBots, recentPairs, round);
            if (!pairing) { reserved -= 1; return; }
            const engine = await pool.acquire();
            try {
              await runBotPairing(pairing, engine);
              recentPairs.unshift([pairing.white, pairing.black].sort().join('|'));
              recentPairs.splice(24);
            } finally { engine.stop?.(); pool.release(engine); }
          }
        };
        await Promise.all(Array.from({ length: concurrency }, lane));
      } else if (includeHuman) {
        const humanControl = initial.humanControl ?? initial.control;
        const botPairings = pairings.filter((p) => p.white !== USER_ENTRANT_ID && p.black !== USER_ENTRANT_ID);
        const humanPairings = pairings.filter((p) => p.white === USER_ENTRANT_ID || p.black === USER_ENTRANT_ID);
        const rounds = [...new Set(pairings.map((p) => p.round))].sort((a, b) => a - b);
        const botRuns: Promise<void>[] = [];
        for (const round of rounds) {
          if (control.stop || control.drain) break;
          const roundBots = botPairings.filter((p) => p.round === round);
          if (roundBots.length) botRuns.push(runJobs(roundBots, concurrency, pool, control, runBotPairing));
          const hp = humanPairings.find((p) => p.round === round);
          if (!hp) continue;
          // The player withdrew: forfeit the remaining human game and keep the tournament moving.
          if (humanWithdrawn.current) { forfeitHumanPairing(hp); continue; }
          const key = `${initial.id}:${hp.round}:${hp.white}:${hp.black}`;
          const game = await new Promise<PlayedGame | null>((resolve) => {
            waiterRef.current = { key, resolve };
            setPendingHuman({
              key, pairing: hp, control: humanControl, tournamentId: initial.id,
              whiteName: nameFor(hp.white), blackName: nameFor(hp.black),
            });
          });
          waiterRef.current = null;
          setPendingHuman(null);
          if (control.stop) break;
          if (!game) {
            if (humanWithdrawn.current) { forfeitHumanPairing(hp); continue; }
            break; // stopped without a result
          }
        }
        if (!control.stop) await Promise.all(botRuns);
      } else {
        await runJobs(pairings, concurrency, pool, control, runBotPairing);
      }
    } finally {
      pool.dispose();
      // An ended run is `stopped` even though its last games were finished — the schedule did not complete.
      commit((previous) => ({ ...previous, status: control.stop || control.drain ? 'stopped' : 'done' }));
      setDraining(false);
      if (failures) notify(`${failures} game${failures === 1 ? '' : 's'} could not be completed.`, true);
    }
  }, [commit]);

  const pause = useCallback(() => {
    ctl.current.paused = true;
    commit((previous) => previous.status === 'running' ? { ...previous, status: 'paused' } : previous);
  }, [commit]);
  const resume = useCallback(() => {
    ctl.current.paused = false;
    commit((previous) => previous.status === 'paused' ? { ...previous, status: 'running' } : previous);
  }, [commit]);
  const stop = useCallback(() => {
    ctl.current.stop = true; ctl.current.paused = false;
    if (waiterRef.current) { const waiter = waiterRef.current; waiterRef.current = null; setPendingHuman(null); waiter.resolve(null); }
  }, []);
  /**
   * End the event gracefully: no new pairing is started, every game already in play is played to its end and
   * counted, and the tournament then closes as `stopped`. A pending human game cannot be "finished", so it is
   * closed the same way `stop` closes it.
   */
  const end = useCallback(() => {
    if (!tRef.current) return;
    ctl.current.drain = true; ctl.current.paused = false;
    setDraining(true);
    if (waiterRef.current) { const waiter = waiterRef.current; waiterRef.current = null; setPendingHuman(null); waiter.resolve(null); }
  }, []);
  const withdrawHuman = useCallback(() => {
    humanWithdrawn.current = true;
    setWithdrawnHuman(true);
    if (waiterRef.current) { const waiter = waiterRef.current; waiterRef.current = null; setPendingHuman(null); waiter.resolve(null); }
  }, []);
  const clear = useCallback(() => {
    if (tRef.current && (tRef.current.status === 'running' || tRef.current.status === 'paused')) return;
    tRef.current = null;
    setTournament(null);
    setPendingHuman(null);
    clearTournament().catch(() => {});
  }, []);

  return { tournament, pendingHuman, warming, activeGames, activePly, withdrawnHuman, draining, completeHumanGame, start, pause, resume, stop, end, withdrawHuman, clear };
}

/* ------------------------------------------------------------ Study games */

export type StudyConfig = {
  fen: string; bots: BotProfile[]; gamesPerBot: number; sfSide: Color; sfDepth: number;
  control: TimeControl; searchCapMs: number; maxMoves: number; concurrency: number;
};
export type StudyState = {
  status: 'idle' | 'running' | 'done' | 'stopped'; total: number; games: PlayedGame[]; fen: string; sfSide: Color;
};

export function useStudyRunner(deps: Deps) {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const [state, setState] = useState<StudyState>({ status: 'idle', total: 0, games: [], fen: '', sfSide: 'w' });
  const ctl = useRef<RunControl>({ stop: false, paused: false });
  const running = useRef(false);

  const start = useCallback(async (config: StudyConfig) => {
    if (running.current) return;
    running.current = true;
    const jobs = config.bots.flatMap((bot) => Array.from({ length: config.gamesPerBot }, (_, index) => ({ bot, index })));
    setState({ status: 'running', total: jobs.length, games: [], fen: config.fen, sfSide: config.sfSide });
    const control: RunControl = { stop: false, paused: false };
    ctl.current = control;
    const concurrency = Math.max(1, Math.min(config.concurrency, jobs.length));
    const pool = new EnginePool(concurrency);
    let failures = 0;
    try {
      await runJobs(jobs, concurrency, pool, control, async (job, engine) => {
        const sf = { kind: 'sf' as const, depth: config.sfDepth };
        const bot = { kind: 'bot' as const, bot: structuredClone(job.bot) };
        let game: PlayedGame | null = null;
        try {
          game = await playGame({
            white: config.sfSide === 'w' ? sf : bot, black: config.sfSide === 'w' ? bot : sf,
            books: depsRef.current.booksRef.current, control: config.control, engine, startFen: config.fen,
            searchCapMs: config.searchCapMs, maxMoves: config.maxMoves, round: job.index + 1,
            headers: { Event: 'Study Lab sample game' },
            isStopped: () => control.stop, waitIfPaused: () => waitIfPaused(control),
          });
        } catch { failures += 1; }
        if (game) setState((previous) => ({ ...previous, games: [...previous.games, game!] }));
      });
    } finally {
      pool.dispose();
      running.current = false;
      setState((previous) => ({ ...previous, status: control.stop ? 'stopped' : 'done' }));
      if (failures) depsRef.current.notify(`${failures} sample game${failures === 1 ? '' : 's'} could not be completed.`, true);
    }
  }, []);

  const stop = useCallback(() => { ctl.current.stop = true; ctl.current.paused = false; }, []);
  return { state, start, stop };
}
