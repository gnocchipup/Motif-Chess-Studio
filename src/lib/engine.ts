type SearchRequest = {
  resolve: (moves: string[]) => void;
  reject: (error: Error) => void;
  lines: Map<number, { depth: number; move: string }>;
  timeout: number;
};

import liteEngineJsUrl from 'stockfish/bin/stockfish-19-lite-single.js?url';
import liteEngineWasmUrl from 'stockfish/bin/stockfish-19-lite-single.wasm?url';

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
  public status: 'idle' | 'loading' | 'ready' | 'error' = 'idle';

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

  private handleLine(line: string) {
    if (line === 'uciok') {
      this.worker?.postMessage('setoption name Hash value 16');
      this.worker?.postMessage('isready');
      return;
    }
    if (line === 'readyok') {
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
      // Only the PV move and rank are used. Centipawn/mate scores are never parsed.
      const rank = Number(line.match(/\bmultipv (\d+)/)?.[1] || 1);
      const depth = Number(line.match(/\bdepth (\d+)/)?.[1] || 0);
      const move = line.match(/\bpv ([a-h][1-8][a-h][1-8][qrbn]?)/)?.[1];
      if (move && (!request.lines.has(rank) || request.lines.get(rank)!.depth <= depth)) {
        request.lines.set(rank, { depth, move });
      }
    }
    if (line.startsWith('bestmove ')) {
      window.clearTimeout(request.timeout);
      this.request = null;
      const best = line.split(' ')[1];
      const moves = [...request.lines.entries()].sort(([a], [b]) => a - b).map(([, line]) => line.move);
      if (UCI_MOVE.test(best) && !moves.includes(best)) moves.unshift(best);
      request.resolve([...new Set(moves.filter((move) => UCI_MOVE.test(move)))]);
    }
  }

  async search(fen: string, depth: number, multipv: number, maxTimeMs: number): Promise<string[]> {
    await this.start();
    if (!this.worker || this.request) throw new Error('Stockfish is busy.');
    return new Promise<string[]>((resolve, reject) => {
      const duration = Math.max(150, Math.round(maxTimeMs));
      const timeout = window.setTimeout(() => {
        this.worker?.postMessage('stop');
        window.setTimeout(() => {
          if (this.request?.timeout === timeout) this.fail(new Error('Stockfish did not finish its search.'));
        }, 1800);
      }, duration + 5000);
      this.request = { resolve, reject, lines: new Map(), timeout };
      this.worker!.postMessage(`setoption name MultiPV value ${Math.max(1, Math.min(32, multipv))}`);
      this.worker!.postMessage(`position fen ${fen}`);
      this.worker!.postMessage(`go depth ${Math.max(2, Math.min(20, depth))} movetime ${duration}`);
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
