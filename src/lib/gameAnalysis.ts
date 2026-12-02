import { Chess, type Color } from 'chess.js';
import { clockTag } from './pgn';
import type { MoveRecord } from './types';

export const ANALYSIS_DEPTH = 20;

export type MoveClassification = 'best' | 'good' | 'inaccuracy' | 'mistake' | 'blunder';

export type PositionEval = {
  ply: number;
  fen: string;
  turn: Color;
  depth: number;
  whiteCp: number;
  whiteMate: number | null;
  matedSide: Color | null;
  winWhite: number;
  bestUci: string;
  bestSan: string;
  evalLabel: string;
};

export type MoveAnalysis = {
  ply: number;
  color: Color;
  playedSan: string;
  playedUci: string;
  bestUci: string;
  bestSan: string;
  evalBeforeLabel: string;
  evalAfterLabel: string;
  whiteCpAfter: number;
  whiteMateAfter: number | null;
  winWhiteAfter: number;
  winBeforeMover: number;
  winAfterMover: number;
  winDrop: number;
  cpLoss: number;
  accuracy: number;
  classification: MoveClassification;
  glyph: '' | '?!' | '?' | '??';
};

export type SideSummary = {
  acpl: number;
  accuracy: number;
  inaccuracies: number;
  mistakes: number;
  blunders: number;
  movesAnalyzed: number;
};

export type GameAnalysisReport = {
  targetDepth: number;
  totalPlies: number;
  completedPlies: number;
  status: 'running' | 'done' | 'stopped' | 'error';
  positions: PositionEval[];
  moves: MoveAnalysis[];
  summary: { w: SideSummary; b: SideSummary };
  error?: string;
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Formats a White-normalized score string (`+0.35`, `-1.20`, `#3`, `-#2`, `1-0`, `0-1`).
 */
export function formatWhiteEval(whiteCp: number, whiteMate: number | null, matedSide: Color | null = null): string {
  if (matedSide === 'b') return '1-0';
  if (matedSide === 'w') return '0-1';
  if (whiteMate !== null) {
    return whiteMate > 0 ? `#${whiteMate}` : `-#${Math.abs(whiteMate)}`;
  }
  const pawns = whiteCp / 100;
  if (Math.abs(pawns) < 0.005) return '0.00';
  return `${pawns > 0 ? '+' : ''}${pawns.toFixed(2)}`;
}

/**
 * Lichess win probability (`0..100`) from White's perspective:
 *   Win% = 50 + 50 * (2 / (1 + exp(-0.00368208 * centipawns)) - 1)
 */
export function whiteWinPercent(
  whiteCp: number,
  whiteMate: number | null = null,
  matedSide: Color | null = null,
): number {
  if (matedSide === 'b') return 100;
  if (matedSide === 'w') return 0;
  if (whiteMate !== null) return whiteMate > 0 ? 100 : whiteMate < 0 ? 0 : 50;
  const capped = clamp(whiteCp, -1500, 1500);
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * capped)) - 1);
}

/**
 * Lichess per-move accuracy (`0..100`) from win% lost on that move:
 *   Accuracy% = 103.1668 * exp(-0.04354 * winDrop) - 3.1669
 */
export function moveAccuracyPercent(winDropPercent: number): number {
  if (winDropPercent <= 0) return 100;
  return clamp(103.1668 * Math.exp(-0.04354 * winDropPercent) - 3.1669, 0, 100);
}

/**
 * Lichess win-probability drop classifications:
 * - Blunder: >= 15% win drop
 * - Mistake: >= 10% win drop
 * - Inaccuracy: >= 5% win drop
 */
export function classifyWinDrop(winDropPercent: number, isEngineBest = false): MoveClassification {
  if (isEngineBest) return 'best';
  if (winDropPercent >= 15) return 'blunder';
  if (winDropPercent >= 10) return 'mistake';
  if (winDropPercent >= 5) return 'inaccuracy';
  if (winDropPercent < 0.8) return 'best';
  return 'good';
}

export function classificationGlyph(cls: MoveClassification): '' | '?!' | '?' | '??' {
  if (cls === 'blunder') return '??';
  if (cls === 'mistake') return '?';
  if (cls === 'inaccuracy') return '?!';
  return '';
}

/**
 * Parses a UCI `info` line (whose score is relative to `turn`) into White-POV centipawns & mate.
 */
export function parseUciInfoScore(line: string, turn: Color): {
  depth: number;
  whiteCp: number;
  whiteMate: number | null;
  pvMove: string;
  bound: boolean;
} | null {
  if (!line.startsWith('info ') || !line.includes(' score ')) return null;
  const multipv = line.match(/\bmultipv (\d+)/);
  if (multipv && Number(multipv[1]) > 1) return null;

  const depth = Number(line.match(/\bdepth (\d+)/)?.[1] || 0);
  if (depth <= 0) return null;

  const bound = /\b(upperbound|lowerbound)\b/.test(line);
  const sign = turn === 'w' ? 1 : -1;
  const mateMatch = line.match(/\bscore mate (-?\d+)/);
  const cpMatch = line.match(/\bscore cp (-?\d+)/);
  const pvMove = line.match(/\bpv ([a-h][1-8][a-h][1-8][qrbn]?)/)?.[1] || '';

  if (mateMatch) {
    const rawMate = Number(mateMatch[1]);
    const whiteMate = rawMate * sign;
    const whiteCp = whiteMate > 0
      ? 10000 - Math.min(99, whiteMate) * 50
      : -10000 + Math.min(99, Math.abs(whiteMate)) * 50;
    return { depth, whiteCp, whiteMate, pvMove, bound };
  }
  if (cpMatch) {
    const rawCp = Number(cpMatch[1]);
    return { depth, whiteCp: rawCp * sign, whiteMate: null, pvMove, bound };
  }
  return null;
}

/**
 * Builds a single `MoveAnalysis` comparing `before` (position prior to the move) and `after`.
 */
export function evaluatePlayedMove(
  ply: number,
  record: MoveRecord,
  before: PositionEval,
  after: PositionEval,
): MoveAnalysis {
  const playedUci = `${record.from}${record.to}${record.promotion || ''}`;
  const isEngineBest = Boolean(before.bestUci) && playedUci === before.bestUci;

  const winBeforeMover = record.color === 'w' ? before.winWhite : 100 - before.winWhite;
  const winAfterMover = record.color === 'w' ? after.winWhite : 100 - after.winWhite;
  const winDrop = isEngineBest ? 0 : Math.max(0, winBeforeMover - winAfterMover);

  const cpBeforeMover = record.color === 'w'
    ? clamp(before.whiteCp, -1000, 1000)
    : clamp(-before.whiteCp, -1000, 1000);
  const cpAfterMover = record.color === 'w'
    ? clamp(after.whiteCp, -1000, 1000)
    : clamp(-after.whiteCp, -1000, 1000);
  const cpLoss = isEngineBest ? 0 : Math.max(0, Math.round(cpBeforeMover - cpAfterMover));

  const classification = classifyWinDrop(winDrop, isEngineBest);
  const accuracy = moveAccuracyPercent(winDrop);

  return {
    ply,
    color: record.color,
    playedSan: record.san,
    playedUci,
    bestUci: before.bestUci,
    bestSan: before.bestSan || record.san,
    evalBeforeLabel: before.evalLabel,
    evalAfterLabel: after.evalLabel,
    whiteCpAfter: after.whiteCp,
    whiteMateAfter: after.whiteMate,
    winWhiteAfter: after.winWhite,
    winBeforeMover,
    winAfterMover,
    winDrop,
    cpLoss,
    accuracy,
    classification,
    glyph: classificationGlyph(classification),
  };
}

function stdDev(values: number[]): number {
  if (values.length <= 1) return 0;
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

/**
 * Computes ACPL, error counts, and Lichess-style combined Accuracy % (volatility-weighted + harmonic mean)
 * for one side (`'w'` or `'b'`).
 */
export function computeSideSummary(
  moves: MoveAnalysis[],
  positions: PositionEval[],
  side: Color,
): SideSummary {
  const sideMoves = moves.filter((m) => m.color === side);
  if (!sideMoves.length) {
    return { acpl: 0, accuracy: 0, inaccuracies: 0, mistakes: 0, blunders: 0, movesAnalyzed: 0 };
  }

  const acpl = Math.round(sideMoves.reduce((sum, m) => sum + m.cpLoss, 0) / sideMoves.length);
  const inaccuracies = sideMoves.filter((m) => m.classification === 'inaccuracy').length;
  const mistakes = sideMoves.filter((m) => m.classification === 'mistake').length;
  const blunders = sideMoves.filter((m) => m.classification === 'blunder').length;

  // Harmonic mean of per-move accuracies (guards against 0 with a 1.0 floor like Lichess)
  const harmonicDenom = sideMoves.reduce((sum, m) => sum + 1 / Math.max(1, m.accuracy), 0);
  const harmonicMean = sideMoves.length / harmonicDenom;

  // Volatility-weighted mean across sliding windows of White win%
  const windowSize = Math.min(8, Math.max(2, Math.floor(positions.length / 5)));
  let weightedSum = 0;
  let weightTotal = 0;
  for (const m of sideMoves) {
    const startIdx = Math.max(0, m.ply - windowSize);
    const endIdx = Math.min(positions.length - 1, m.ply + 1);
    const winSlice = positions.slice(startIdx, endIdx + 1).map((p) => p.winWhite);
    const weight = clamp(stdDev(winSlice), 0.5, 12);
    weightedSum += m.accuracy * weight;
    weightTotal += weight;
  }
  const volatilityMean = weightTotal > 0
    ? weightedSum / weightTotal
    : sideMoves.reduce((sum, m) => sum + m.accuracy, 0) / sideMoves.length;

  const combined = sideMoves.length < 3
    ? (volatilityMean + harmonicMean) / 2
    : (volatilityMean + harmonicMean) / 2;

  return {
    acpl,
    accuracy: Math.round(clamp(combined, 0, 100) * 10) / 10,
    inaccuracies,
    mistakes,
    blunders,
    movesAnalyzed: sideMoves.length,
  };
}

function uciToSan(fen: string, uci: string): string {
  if (!uci || uci.length < 4) return '';
  try {
    const chess = new Chess(fen);
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const promotion = uci[4];
    const move = chess.move({ from, to, ...(promotion ? { promotion } : {}) });
    return move ? move.san : '';
  } catch {
    return '';
  }
}

/**
 * Builds a PGN string with `[%clk ...]`, `[%emt ...]`, and (when analyzed) `[%eval ...]` annotations.
 */
export function buildAnnotatedPgn(
  headers: Record<string, string>,
  startFen: string | undefined,
  records: MoveRecord[],
  analysis: GameAnalysisReport | null,
): string {
  const chess = new Chess(startFen);
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined && value !== null) chess.setHeader(key, value);
  }
  const byPly = new Map((analysis?.moves ?? []).map((m) => [m.ply, m]));

  records.forEach((record, index) => {
    chess.move({
      from: record.from,
      to: record.to,
      ...(record.promotion ? { promotion: record.promotion } : {}),
    });
    const moveEval = byPly.get(index + 1);
    const parts: string[] = [];
    if (moveEval) {
      const pgnEval = moveEval.whiteMateAfter !== null
        ? `#${moveEval.whiteMateAfter}`
        : (moveEval.whiteCpAfter / 100).toFixed(2);
      parts.push(`[%eval ${pgnEval}]`);
    }
    parts.push(`[%clk ${clockTag(record.clockMs)}]`);
    parts.push(`[%emt ${clockTag(record.usedMs)}]`);
    chess.setComment(parts.join(' '));
  });

  return chess.pgn({ maxWidth: 100 });
}

type EvalSearchJob = {
  turn: Color;
  exactDepth: number;
  anyDepth: number;
  whiteCp: number;
  whiteMate: number | null;
  bestUci: string;
  timeout: number;
  resolve: (res: { depth: number; whiteCp: number; whiteMate: number | null; bestUci: string }) => void;
  reject: (err: Error) => void;
};

/**
 * Dedicated post-game Stockfish 19 WASM analyzer.
 * Kept strictly separate from `BrowserEngine` so live bots never parse centipawn or mate evaluations.
 */
export class PostGameAnalyzer {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private resolveReady: (() => void) | null = null;
  private rejectReady: ((err: Error) => void) | null = null;
  private job: EvalSearchJob | null = null;
  private runToken = 0;

  private ensureWorker(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
      let startupTimer = 0;
      let startupFailed = false;
      const failStartup = (error: Error) => {
        if (startupFailed) return;
        startupFailed = true;
        window.clearTimeout(startupTimer);
        this.failWorker(error);
      };
      import('./engine')
        .then((engine) => {
          const build = engine.getEngineBuildPreference();
          const timeoutMs = build === 'full' ? 240000 : 25000;
          startupTimer = window.setTimeout(() => failStartup(new Error(build === 'full'
            ? 'Stockfish 19 Full took too long to load for game analysis.'
            : 'Analysis engine startup timed out.')), timeoutMs);
          return engine.engineWorkerUrl().then((path) => ({ path, build }));
        })
        .then(({ path, build }) => {
          if (startupFailed) return;
          this.worker = new Worker(path);
          this.worker.onmessage = (ev: MessageEvent<string>) => {
            String(ev.data)
              .split(/\r?\n/)
              .forEach((line) => this.onLine(line.trim(), startupTimer));
          };
          this.worker.onerror = () => failStartup(new Error(build === 'full'
            ? 'Stockfish 19 Full could not load its WASM from jsDelivr during analysis.'
            : 'Stockfish WASM worker failed during analysis.'));
          this.worker.postMessage('uci');
        })
        .catch((error: unknown) => failStartup(error instanceof Error ? error : new Error('Could not initialize Stockfish WASM for analysis.')));
    });
    return this.ready;
  }

  private onLine(line: string, startupTimer: number) {
    if (line === 'uciok') {
      this.worker?.postMessage('setoption name Hash value 32');
      this.worker?.postMessage('setoption name MultiPV value 1');
      this.worker?.postMessage('isready');
      return;
    }
    if (line === 'readyok') {
      window.clearTimeout(startupTimer);
      this.resolveReady?.();
      this.resolveReady = null;
      this.rejectReady = null;
      return;
    }
    const job = this.job;
    if (!job) return;

    const parsed = parseUciInfoScore(line, job.turn);
    if (parsed) {
      if (!parsed.bound && parsed.depth >= job.exactDepth) {
        job.exactDepth = parsed.depth;
        job.anyDepth = Math.max(job.anyDepth, parsed.depth);
        job.whiteCp = parsed.whiteCp;
        job.whiteMate = parsed.whiteMate;
        if (parsed.pvMove) job.bestUci = parsed.pvMove;
      } else if (job.exactDepth === 0 && parsed.depth >= job.anyDepth) {
        job.anyDepth = parsed.depth;
        job.whiteCp = parsed.whiteCp;
        job.whiteMate = parsed.whiteMate;
        if (parsed.pvMove) job.bestUci = parsed.pvMove;
      }
      return;
    }

    if (line.startsWith('bestmove ')) {
      window.clearTimeout(job.timeout);
      this.job = null;
      const best = line.split(' ')[1] || '';
      const bestUci = /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(best) ? best : job.bestUci;
      job.resolve({
        depth: Math.max(job.exactDepth, job.anyDepth),
        whiteCp: job.whiteCp,
        whiteMate: job.whiteMate,
        bestUci,
      });
    }
  }

  private async evaluateFen(fen: string, depth: number, maxTimeMs: number): Promise<PositionEval & { ply: number }> {
    const board = new Chess(fen);
    const turn = board.turn();
    if (board.isGameOver()) {
      if (board.isCheckmate()) {
        const matedSide = turn;
        const whiteCp = matedSide === 'w' ? -10000 : 10000;
        return {
          ply: 0,
          fen,
          turn,
          depth,
          whiteCp,
          whiteMate: 0,
          matedSide,
          winWhite: whiteWinPercent(whiteCp, 0, matedSide),
          bestUci: '',
          bestSan: '',
          evalLabel: formatWhiteEval(whiteCp, 0, matedSide),
        };
      }
      return {
        ply: 0,
        fen,
        turn,
        depth,
        whiteCp: 0,
        whiteMate: null,
        matedSide: null,
        winWhite: 50,
        bestUci: '',
        bestSan: '',
        evalLabel: '0.00',
      };
    }

    await this.ensureWorker();
    if (!this.worker) throw new Error('Analysis engine unavailable.');

    const raw = await new Promise<{ depth: number; whiteCp: number; whiteMate: number | null; bestUci: string }>(
      (resolve, reject) => {
        const timeout = window.setTimeout(() => {
          this.worker?.postMessage('stop');
          window.setTimeout(() => {
            if (this.job?.timeout === timeout) {
              this.failWorker(new Error('Position evaluation timed out.'));
            }
          }, 1500);
        }, maxTimeMs + 3500);

        this.job = {
          turn,
          exactDepth: 0,
          anyDepth: 0,
          whiteCp: 0,
          whiteMate: null,
          bestUci: '',
          timeout,
          resolve,
          reject,
        };
        this.worker!.postMessage(`position fen ${fen}`);
        this.worker!.postMessage(`go depth ${depth} movetime ${maxTimeMs}`);
      },
    );

    const bestSan = uciToSan(fen, raw.bestUci);
    return {
      ply: 0,
      fen,
      turn,
      depth: raw.depth || depth,
      whiteCp: raw.whiteCp,
      whiteMate: raw.whiteMate,
      matedSide: null,
      winWhite: whiteWinPercent(raw.whiteCp, raw.whiteMate, null),
      bestUci: raw.bestUci,
      bestSan,
      evalLabel: formatWhiteEval(raw.whiteCp, raw.whiteMate, null),
    };
  }

  /**
   * Analyzes an entire finished game at Stockfish 19 depth 20, streaming live updates after every ply.
   */
  async analyzeGame(
    startFen: string | undefined,
    records: MoveRecord[],
    onUpdate: (report: GameAnalysisReport) => void,
    options: { targetDepth?: number; maxPlyMs?: number } = {},
  ): Promise<GameAnalysisReport> {
    const targetDepth = options.targetDepth ?? ANALYSIS_DEPTH;
    const maxPlyMs = options.maxPlyMs ?? 1800;
    const token = ++this.runToken;

    if (this.job) {
      this.worker?.postMessage('stop');
    }

    const replay = new Chess(startFen);
    const fens: string[] = [replay.fen()];
    for (const rec of records) {
      replay.move({
        from: rec.from,
        to: rec.to,
        ...(rec.promotion ? { promotion: rec.promotion } : {}),
      });
      fens.push(replay.fen());
    }

    const positions: PositionEval[] = [];
    const moves: MoveAnalysis[] = [];
    const makeReport = (status: GameAnalysisReport['status'], error?: string): GameAnalysisReport => ({
      targetDepth,
      totalPlies: records.length,
      completedPlies: moves.length,
      status,
      positions: [...positions],
      moves: [...moves],
      summary: {
        w: computeSideSummary(moves, positions, 'w'),
        b: computeSideSummary(moves, positions, 'b'),
      },
      ...(error ? { error } : {}),
    });

    onUpdate(makeReport('running'));

    try {
      for (let i = 0; i < fens.length; i++) {
        if (token !== this.runToken) return makeReport('stopped');
        const evaluated = await this.evaluateFen(fens[i], targetDepth, maxPlyMs);
        if (token !== this.runToken) return makeReport('stopped');

        const posEval: PositionEval = { ...evaluated, ply: i };
        positions.push(posEval);

        if (i >= 1) {
          const moveEval = evaluatePlayedMove(i, records[i - 1], positions[i - 1], posEval);
          moves.push(moveEval);
        }
        onUpdate(makeReport(i === fens.length - 1 ? 'done' : 'running'));
      }
      return makeReport('done');
    } catch (err) {
      if (token !== this.runToken) return makeReport('stopped');
      const message = err instanceof Error ? err.message : 'Analysis stopped.';
      const report = makeReport('error', message);
      onUpdate(report);
      return report;
    }
  }

  stop() {
    this.runToken += 1;
    if (this.job) {
      this.worker?.postMessage('stop');
    }
  }

  private failWorker(err: Error) {
    this.rejectReady?.(err);
    this.rejectReady = null;
    this.resolveReady = null;
    if (this.job) {
      window.clearTimeout(this.job.timeout);
      this.job.reject(err);
      this.job = null;
    }
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
  }

  dispose() {
    this.runToken += 1;
    this.failWorker(new Error('Analysis cancelled.'));
  }
}
