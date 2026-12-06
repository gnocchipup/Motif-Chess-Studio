type StoredLine = { depth: number; move: string; cp?: number; mate?: number | null; pv?: string[] };

type SearchRequest = {
  resolve: (moves: string[]) => void;
  /** Set instead of `resolve` by `searchScored`; receives the MultiPV lines with their scores. */
  resolveScored?: (result: ScoredSearchResult) => void;
  reject: (error: Error) => void;
  lines: Map<number, StoredLine>;
  timeout: number;
  /** MultiPV scores are read only when the caller asked for them; `search()` stays move-only. */
  wantScores: boolean;
  /** Side to move in the searched position, used to flip UCI scores to White's point of view. */
  turn: 'w' | 'b';
  /** Read the whole principal variation (not just its first move). */
  wantPv?: boolean;
  /** Depths whose MultiPV lists are recorded for the "how obvious was this move" trajectory. */
  trajDepths?: number[];
  traj?: DepthHistory;
};

const turnOf = (fen: string): 'w' | 'b' => (fen.trim().split(/\s+/)[1] === 'b' ? 'b' : 'w');

/**
 * One MultiPV line with its engine score. `whiteCp`/`whiteMate` are already converted from the engine's
 * side-to-move convention to White's point of view, so callers never deal with the sign.
 *
 * `pv` is the line itself and `sh` is its trajectory (`[rank@d1, loss@d1, …]`), both filled only when the
 * caller asked for them — the BinProp v2 policy needs the PV to evaluate motifs at its end, and the
 * trajectory to describe how obvious a move was at shallow depths.
 */
export type ScoredLine = {
  uci: string;
  rank: number;
  whiteCp: number;
  whiteMate: number | null;
  pv: string[];
  sh?: number[];
  /**
   * The depth the engine had **actually completed** for this line when it answered — not the depth that was
   * asked for. A capped or interrupted pass returns its last finished MultiPV set, and without this number a
   * report cannot say whether two passes saw the same search.
   */
  depth?: number;
};

export type ScoredSearchResult = {
  /** Best move as the engine reported it, even when no PV line survived. */
  best: string | null;
  /** One entry per MultiPV rank, best first. */
  lines: ScoredLine[];
  /** False when the pass was cut short by its own watchdog, so the list may be partial. */
  complete: boolean;
};

import liteEngineJsUrl from 'stockfish/bin/stockfish-19-lite-single.js?url';
import liteEngineWasmUrl from 'stockfish/bin/stockfish-19-lite-single.wasm?url';
import { emptyDepthHistory, extractShallow, recordDepth, type DepthHistory } from './modelV2/trajectory';

export type EngineBuild = 'lite' | 'full';

const FULL_ENGINE_JS_URL =
  'https://unpkg.com/stockfish@19.0.1/bin/stockfish-19-single.js';

const FULL_ENGINE_WASM_URL =
  'https://unpkg.com/stockfish@19.0.1/bin/stockfish-19-single.wasm';
const workerUrls = new Map<EngineBuild, Promise<string>>();
let runtimeBuildPreference: EngineBuild | null = null;

/** Stored with the same key used by usePersistentState('engine.build', ...). */
export function getEngineBuildPreference(): EngineBuild {
  if (runtimeBuildPreference) return runtimeBuildPreference;
  try {
    const raw = localStorage.getItem('motif-studio:engine.build');
    return raw && JSON.parse(raw) === 'full' ? 'full' : 'lite';
  } catch {
    return 'lite';
  }
}

/** Write synchronously so newly-created workers always see the selected build. */
export function setEngineBuildPreference(build: EngineBuild): void {
  runtimeBuildPreference = build;
  try { localStorage.setItem('motif-studio:engine.build', JSON.stringify(build)); } catch { /* runtime preference remains active for this session */ }
}

async function createWorkerUrl(build: EngineBuild): Promise<string> {
  const jsUrl = build === 'full' ? FULL_ENGINE_JS_URL : liteEngineJsUrl;
  const jsResponse = await fetch(jsUrl, { cache: 'force-cache' });
  if (!jsResponse.ok) {
    throw new Error(build === 'full'
      ? `Could not download the Stockfish 19 Full worker from unpkg (HTTP ${jsResponse.status}).`
      : `Could not load the bundled Stockfish 19 Lite worker (HTTP ${jsResponse.status}).`);
  }
  const jsBlob = await jsResponse.blob();
  const jsBlobUrl = URL.createObjectURL(new Blob([jsBlob], { type: 'text/javascript' }));

  if (build === 'full') {
    // The full-strength NNUE binary is deliberately not bundled. Stockfish.js reads
    // this URL from the worker URL fragment and fetches the ~94 MB WASM from the CDN.
    return `${jsBlobUrl}#${encodeURIComponent(FULL_ENGINE_WASM_URL)}`;
  }

  const wasmResponse = await fetch(liteEngineWasmUrl, { cache: 'force-cache' });
  if (!wasmResponse.ok) throw new Error(`Could not load the bundled Stockfish 19 Lite WASM (HTTP ${wasmResponse.status}).`);
  const wasmBlobUrl = URL.createObjectURL(new Blob([await wasmResponse.blob()], { type: 'application/wasm' }));
  return `${jsBlobUrl}#${encodeURIComponent(wasmBlobUrl)}`;
}

/**
 * Creates a Worker-compatible URL for the selected Stockfish build.
 * Lite assets are bundled with the app. The optional Full build fetches its
 * matching worker glue and WASM from a version-pinned CDN only when selected.
 */
export function engineWorkerUrl(): Promise<string> {
  const build = getEngineBuildPreference();
  const cached = workerUrls.get(build);
  if (cached) return cached;
  const pending = createWorkerUrl(build).catch((error: unknown) => {
    workerUrls.delete(build);
    throw error;
  });
  workerUrls.set(build, pending);
  return pending;
}

const UCI_MOVE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

export class BrowserEngine {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private resolveReady: (() => void) | null = null;
  private rejectReady: ((error: Error) => void) | null = null;
  private loadingTimer = 0;
  private request: SearchRequest | null = null;
  private generation = 0;
  private build: EngineBuild = 'lite';
  /** Callers waiting for a `readyok` that answers a `newGame()` reset (see below), oldest first. */
  private resetWaiters: (() => void)[] = [];
  public status: 'idle' | 'loading' | 'ready' | 'error' = 'idle';

  /**
   * Which Stockfish this instance is running. Recorded on every decision because the two builds are not the
   * same player: on `6k1/1p4p1/3B4/1KP5/P3rp2/8/1P3r2/2r2R1R w - - 0 34` (2026-12-06) Full ranks `Rxf2` first
   * and Lite ranks `Rxc1` first by 3.3 pawns, so a note from one build cannot be explained by a report from the
   * other.
   */
  get buildName(): EngineBuild { return this.build; }

  constructor(private onStatus?: (status: BrowserEngine['status']) => void) {}

  private setStatus(status: BrowserEngine['status']) {
    this.status = status;
    this.onStatus?.(status);
  }

  start(): Promise<void> {
    if (this.ready) return this.ready;
    this.build = getEngineBuildPreference();
    this.setStatus('loading');
    this.ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
      const generation = ++this.generation;
      engineWorkerUrl().then((path) => {
        if (generation !== this.generation) return;
        this.worker = new Worker(path);
        this.worker.onmessage = (event: MessageEvent<string>) => {
          String(event.data).split(/\r?\n/).forEach((line) => this.handleLine(line.trim()));
        };
        this.worker.onerror = () => this.fail(new Error(this.build === 'full'
          ? 'Stockfish 19 Full could not load its WASM from unpkg. Check your connection or CDN access, then switch back to Lite.'
          : 'Stockfish WASM could not load in this browser.'));
        this.worker.postMessage('uci');
      }).catch((error: unknown) => this.fail(error instanceof Error ? error : new Error('Stockfish WASM could not be loaded.')));
      // Full WASM is a large first-use download; don't mistake a slow connection for a broken engine.
      const timeoutMs = this.build === 'full' ? 240000 : 30000;
      this.loadingTimer = window.setTimeout(() => this.fail(new Error(this.build === 'full'
        ? 'Stockfish 19 Full took too long to download or start. Check your connection, or switch back to Lite.'
        : 'Stockfish took too long to start.')), timeoutMs);
    });
    return this.ready;
  }

  /**
   * Clear the transposition table, so the next search starts **cold** — the way the builder's report does.
   *
   * The builder inspects on a fresh `PostGameAnalyzer` worker (a new worker per inspection, so an empty table), while a
   * game reuses one `BrowserEngine` whose table already holds every position this game has searched — and a tournament
   * pool reuses that worker across games. That is not cosmetic: measured on
   * `r1r2k2/6R1/4p2B/1n2Np2/3P4/P1nP4/5PP1/2R1K3 b - - 18 40` (2026-12-06, `40...Rc5`), the same 2.5 s depth-12
   * MultiPV pass ranked `Nd5` first on a warm worker and `Ke8` first on a cold one, which moved Rc5's win% loss from
   * 2.8 % to 8.7 % — straight across a 3 % material floor. The v2 policy calls this before its ranked pass, so the game
   * searches the pass the report describes; the legacy motif paths keep their warm table.
   *
   * It never interleaves with a search: a caller that owns the worker (nothing else searching) is the only one let in,
   * and it returns immediately when the engine is not ready.
   */
  async newGame(): Promise<void> {
    if (!this.worker || this.status !== 'ready' || this.request) return;
    await new Promise<void>((resolve) => {
      this.resetWaiters.push(resolve);
      this.worker?.postMessage('ucinewgame');
      this.worker?.postMessage('isready');
    });
  }

  private handleLine(line: string) {
    if (line === 'uciok') {
      this.worker?.postMessage('setoption name Hash value 16');
      this.worker?.postMessage('isready');
      return;
    }
    if (line === 'readyok') {
      // A `readyok` that answers `newGame()` (a reset, not the initial load) belongs to its waiter.
      const waiter = this.resetWaiters.shift();
      if (waiter) { waiter(); return; }
      window.clearTimeout(this.loadingTimer);
      this.setStatus('ready');
      this.resolveReady?.();
      this.resolveReady = null;
      this.rejectReady = null;
      return;
    }
    const request = this.request;
    if (!request) return;
    if (line.startsWith('info ') && line.includes(' pv ')) {
      // The PV move and its rank are always read. Scores are read only for `searchScored`, whose callers
      // use them for grading and pruning; plain `search()` callers stay move-only.
      const rank = Number(line.match(/\bmultipv (\d+)/)?.[1] || 1);
      const depth = Number(line.match(/\bdepth (\d+)/)?.[1] || 0);
      const pv = line.match(/\bpv (.+)$/)?.[1]?.trim().split(/\s+/).filter((token) => UCI_MOVE.test(token)) ?? [];
      const move = pv[0];
      // Bound lines are partial scores; recording them would corrupt both the rank list and the trajectory.
      if (request.trajDepths && request.traj && depth > 0 && !/\b(upperbound|lowerbound)\b/.test(line)) {
        const cp = line.match(/\bscore cp (-?\d+)/);
        const mate = line.match(/\bscore mate (-?\d+)/);
        // UCI scores are already from the side to move, which is exactly what the trajectory compares.
        const score = mate ? (Number(mate[1]) > 0 ? 3000 : -3000) - Math.min(99, Math.abs(Number(mate[1]))) * 10 : Number(cp?.[1] ?? 0);
        if (request.trajDepths.includes(depth) && move) recordDepth(request.traj, depth, rank, move, score);
      }
      if (move && (!request.lines.has(rank) || request.lines.get(rank)!.depth <= depth)) {
        const entry: StoredLine = { depth, move };
        if (request.wantScores) {
          // UCI scores are from the side to move; `collectScored` converts them to White's point of view.
          const cp = line.match(/\bscore cp (-?\d+)/);
          const mate = line.match(/\bscore mate (-?\d+)/);
          entry.cp = cp ? Number(cp[1]) : 0;
          entry.mate = mate ? Number(mate[1]) : null;
        }
        if (request.wantPv) entry.pv = pv;
        request.lines.set(rank, entry);
      }
    }
    if (line.startsWith('bestmove ')) {
      window.clearTimeout(request.timeout);
      this.request = null;
      const best = line.split(' ')[1];
      const entries = [...request.lines.entries()].sort(([a], [b]) => a - b);
      if (request.resolveScored) {
        request.resolveScored(this.collectScored(request, best, true));
        return;
      }
      const moves = entries.map(([, stored]) => stored.move);
      if (UCI_MOVE.test(best) && !moves.includes(best)) moves.unshift(best);
      request.resolve([...new Set(moves.filter((move) => UCI_MOVE.test(move)))]);
    }
  }

  /**
   * MultiPV lines with their scores, converted to White's point of view.
   *
   * A mate line carries `whiteMate` and a saturated `whiteCp`, so callers can use one code path for
   * "winning by mate" and "winning by 10 pawns" without special-casing.
   */
  private collectScored(request: SearchRequest, best: string | null, complete: boolean): ScoredSearchResult {
    const sign = request.turn === 'w' ? 1 : -1;
    const lines: ScoredLine[] = [...request.lines.entries()]
      .sort(([a], [b]) => a - b)
      .map(([rank, stored]) => {
        const mate = stored.mate ?? null;
        const line: ScoredLine = {
          uci: stored.move,
          rank: rank - 1,
          whiteCp: (mate === null ? (stored.cp ?? 0) : mate > 0 ? 10000 : -10000) * sign,
          whiteMate: mate === null ? null : mate * sign,
          pv: stored.pv ?? [stored.move],
          // The realised depth, so a caller can tell a 600 ms pass from a 2.5 s one.
          depth: stored.depth,
        };
        // The trajectory is only computed when the search recorded one: absent means "not measured",
        // which the model encodes as "not listed" rather than as a zero loss.
        if (request.traj) line.sh = extractShallow(request.traj, stored.move);
        return line;
      });
    return { best: best && UCI_MOVE.test(best) ? best : null, lines, complete };
  }

  async search(fen: string, depth: number, multipv: number, maxTimeMs: number): Promise<string[]> {
    this.reclaimStale();
    await this.start();
    if (!this.worker) throw new Error('Stockfish is not available.');
    return new Promise<string[]>((resolve, reject) => {
      const duration = Math.max(150, Math.round(maxTimeMs));
      const timeout = window.setTimeout(() => {
        this.worker?.postMessage('stop');
        window.setTimeout(() => {
          if (this.request?.timeout === timeout) this.fail(new Error('Stockfish did not finish its search.'));
        }, 1800);
      }, duration + 5000);
      this.request = { resolve, reject, lines: new Map(), timeout, wantScores: false, turn: turnOf(fen) };
      this.worker!.postMessage(`setoption name MultiPV value ${Math.max(1, Math.min(32, multipv))}`);
      this.worker!.postMessage(`position fen ${fen}`);
      this.worker!.postMessage(`go depth ${Math.max(2, Math.min(20, depth))} movetime ${duration}`);
    });
  }

  /**
   * Same search, with the MultiPV scores attached. Used by the bot's decision pass: the rank order picks
   * the candidate list, the scores grade how much each move costs (and let the root skip moves that are
   * already lost). A watchdog that fires with lines collected resolves them as `complete: false` instead
   * of throwing a whole pass away — the ranking is still worth more than nothing.
   *
   * `searchmoves` restricts the root to a batch of moves, which is how the v2 policy prices the candidates it
   * discovered *outside* the MultiPV list. Without it that call could only re-rank the same top-N the main
   * pass already had, so the extras were silently dropped — a v2 bot then played from a narrower pool than
   * the model was fitted on (10 lines instead of 10 + up to 4 discovered).
   */
  async searchScored(
    fen: string, depth: number, multipv: number, maxTimeMs: number,
    options: { wantPv?: boolean; trajDepths?: number[]; searchmoves?: string[] } = {},
  ): Promise<ScoredSearchResult> {
    this.reclaimStale();
    await this.start();
    if (!this.worker) throw new Error('Stockfish is not available.');
    return new Promise<ScoredSearchResult>((resolve, reject) => {
      const duration = Math.max(150, Math.round(maxTimeMs));
      const timeout = window.setTimeout(() => {
        this.worker?.postMessage('stop');
        window.setTimeout(() => {
          const request = this.request;
          if (!request || request.timeout !== timeout) return;
          window.clearTimeout(request.timeout);
          this.request = null;
          if (request.resolveScored && request.lines.size) {
            request.resolveScored(this.collectScored(request, null, false));
            return;
          }
          this.fail(new Error('Stockfish did not finish its search.'));
        }, 1800);
      }, duration + 5000);
      this.request = {
        resolve: () => {}, resolveScored: resolve, reject, lines: new Map(), timeout, wantScores: true, turn: turnOf(fen),
        // The PV and the per-depth history are only read when the caller asked: a plain grading pass
        // keeps its old cost and its old result shape.
        ...(options.wantPv ? { wantPv: true } : {}),
        ...(options.trajDepths?.length ? { trajDepths: options.trajDepths, traj: emptyDepthHistory() } : {}),
      };
      // `searchmoves` with no legal value would make Stockfish reject the whole command, so it is filtered
      // and omitted entirely when empty (the plain path stays byte-identical).
      const searchmoves = (options.searchmoves ?? []).filter((move) => UCI_MOVE.test(move));
      this.worker!.postMessage(`setoption name MultiPV value ${Math.max(1, Math.min(32, multipv))}`);
      this.worker!.postMessage(`position fen ${fen}`);
      this.worker!.postMessage(`go depth ${Math.max(2, Math.min(20, depth))} movetime ${duration}${searchmoves.length ? ` searchmoves ${searchmoves.join(' ')}` : ''}`);
    });
  }

  private fail(error: Error) {
    this.setStatus('error');
    window.clearTimeout(this.loadingTimer);
    this.rejectReady?.(error);
    this.rejectReady = null;
    if (this.request) {
      window.clearTimeout(this.request.timeout);
      this.request.reject(error);
      this.request = null;
    }
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
    this.generation += 1;
  }

  /**
   * Drop a search nobody is waiting for any more, before the next one starts.
   *
   * A caller that stopped waiting (a game that was paused or stopped, a rank pass whose own deadline won)
   * leaves its request alive until the worker emits `bestmove`; the worker is then shared again — by the
   * next game in the pool, or by the same bot's next move. That request used to make `searchScored` throw
   * "Stockfish is busy.", which a v2 bot swallows as "no model this move" and a v1 bot swallows as "no
   * ranking": the move is then chosen score-blind, which is how a piece can be left hanging.
   *
   * The stale request is resolved with an **empty** result (never rejected: the abandoned caller may hold a
   * bare `.then`), and the worker is terminated so its late `bestmove` can never resolve the *new* search —
   * engine stdout carries no request id, so restarting is the only safe way to guarantee that.
   */
  private reclaimStale(): void {
    const stale = this.request;
    if (!stale) return;
    window.clearTimeout(stale.timeout);
    this.request = null;
    if (stale.resolveScored) stale.resolveScored({ best: null, lines: [], complete: false });
    else stale.resolve([]);
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
    this.setStatus('idle');
  }

  /** Abort only an in-flight search; an idle, loaded engine is kept warm. */
  cancel() {
    if (this.request) this.dispose();
  }

  /**
   * Ask the current search to stop early. The request stays alive, so its `bestmove` still resolves it
   * and the engine is immediately usable again — a caller that stopped waiting (the bot's rank pass
   * has its own deadline) must not leave the worker "busy" for the next move.
   */
  stop() {
    if (this.request) this.worker?.postMessage('stop');
  }

  dispose() {
    this.fail(new Error('Search cancelled.'));
    this.ready = null;
    this.setStatus('idle');
  }
}
