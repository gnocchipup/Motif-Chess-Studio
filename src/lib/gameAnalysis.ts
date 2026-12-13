import { Chess, type Color } from 'chess.js';
import { blunderNote, LOSS_CHECK_PLIES, materialCheckLine, type BlunderInput, type BlunderNote } from './blunderNote';
import { captureValue, MATERIAL_HORIZON } from './modelV2/material';
import { emptyDepthHistory, extractShallow, recordDepth, type DepthHistory } from './modelV2/trajectory';
import { clockTag } from './pgn';
import type { MoveRecord } from './types';
import {
  classifyWinDrop, classificationGlyph, moveAccuracyPercent, whiteWinPercent, type MoveClassification,
} from './winPercent';

// Re-exported so every existing import path (UI, tests, calibration) keeps working.
export { classifyWinDrop, classificationGlyph, moveAccuracyPercent, whiteWinPercent };
export type { MoveClassification };

export const ANALYSIS_DEPTH = 20;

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
  /**
   * The engine's own line at the reported depth, up to 20 plies. The blunder note's material walk is the only
   * reader (`blunderNote.ts`), and it costs nothing: the PV arrives on the `info` line that already carries the
   * score. Absent when the search only produced bound lines or the position is terminal.
   */
  pv?: string[];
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
  /**
   * Why a blunder was a blunder, in the bot builder's own terms: **M** it missed a win the engine could see,
   * **L** it gave material away (`blunderNote.ts`). Absent for every other classification, and absent when
   * neither reading applies — a purely positional error stays unlabelled rather than guessed at.
   */
  blunder?: BlunderNote;
};

export type SideSummary = {
  acpl: number;
  accuracy: number;
  inaccuracies: number;
  mistakes: number;
  blunders: number;
  /** Blunders tagged `M`: the move missed a material win or a mate inside the 12-ply horizon. */
  missedWins: number;
  /** Blunders tagged `L`: the move's own line ends down material, or gets mated, inside that horizon. */
  materialLosses: number;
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
const UCI_MOVE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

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
 * Parses a UCI `info` line (whose score is relative to `turn`) into White-POV centipawns & mate.
 * MultiPV lines are accepted only when `firstOnly` is false; live play never calls this.
 */
export function parseUciInfoScore(line: string, turn: Color, options: { firstOnly?: boolean } = {}): {
  depth: number;
  multipv: number;
  whiteCp: number;
  whiteMate: number | null;
  pvMove: string;
  pv: string[];
  bound: boolean;
} | null {
  if (!line.startsWith('info ') || !line.includes(' score ')) return null;
  const multipvMatch = line.match(/\bmultipv (\d+)/);
  const multipv = multipvMatch ? Number(multipvMatch[1]) : 1;
  // Post-game analysis and live play only read the principal variation; assessment reads every rank.
  if (multipv > 1 && options.firstOnly !== false) return null;

  const depth = Number(line.match(/\bdepth (\d+)/)?.[1] || 0);
  if (depth <= 0) return null;

  const bound = /\b(upperbound|lowerbound)\b/.test(line);
  const sign = turn === 'w' ? 1 : -1;
  const mateMatch = line.match(/\bscore mate (-?\d+)/);
  const cpMatch = line.match(/\bscore cp (-?\d+)/);
  const pv = line.match(/\bpv (.+)$/)?.[1]?.trim().split(/\s+/).filter((token) => UCI_MOVE.test(token)) ?? [];
  const pvMove = pv[0] ?? '';

  if (mateMatch) {
    const rawMate = Number(mateMatch[1]);
    const whiteMate = rawMate * sign;
    const whiteCp = whiteMate > 0
      ? 10000 - Math.min(99, whiteMate) * 50
      : -10000 + Math.min(99, Math.abs(whiteMate)) * 50;
    return { depth, multipv, whiteCp, whiteMate, pvMove, pv, bound };
  }
  if (cpMatch) {
    const rawCp = Number(cpMatch[1]);
    return { depth, multipv, whiteCp: rawCp * sign, whiteMate: null, pvMove, pv, bound };
  }
  return null;
}

/**
 * The mover's own score, in the model's convention: centipawns, with a mate saturated to ±(3000 − 10n) so
 * `mateDistance` can read the distance. The trajectory and the v2 feature rows are the only callers.
 */
export function moverScoreOf(
  parsed: { whiteCp: number; whiteMate: number | null },
  turn: Color,
): number {
  if (parsed.whiteMate !== null) {
    const moverMate = turn === 'w' ? parsed.whiteMate : -parsed.whiteMate;
    return moverMate > 0
      ? 3000 - Math.min(99, moverMate) * 10
      : -3000 + Math.min(99, Math.abs(moverMate)) * 10;
  }
  return turn === 'w' ? parsed.whiteCp : -parsed.whiteCp;
}

type ReviewMove = Pick<MoveRecord, 'from' | 'to' | 'promotion' | 'color' | 'san'>;

function blunderInput(before: PositionEval, after: PositionEval, playedUci: string, debtCp = 0): BlunderInput {
  return {
    beforeFen: before.fen, color: before.turn, playedUci, debtCp,
    bestPv: before.pv ?? [], bestWhiteMate: before.whiteMate,
    replyPv: after.pv ?? [], afterWhiteMate: after.whiteMate,
  };
}

/** Both lines count the mover's choice as ply one. Keep the original evaluations for scoring and display. */
export async function reviewBlunder(
  before: PositionEval, after: PositionEval, playedUci: string, debtCp: number,
  search: (fen: string) => Promise<PositionEval>, strict: boolean,
): Promise<BlunderNote | null> {
  const input = blunderInput(before, after, playedUci, debtCp);
  const continuation = async (fen: string) => (await search(fen)).pv ?? [];
  const [best = before.bestUci, ...rest] = input.bestPv;
  if (best && input.bestPv.length < MATERIAL_HORIZON) {
    input.bestPv = [best, ...await materialCheckLine(before.fen, best, rest, continuation, strict)];
  }
  input.replyPv = await materialCheckLine(before.fen, playedUci, input.replyPv, continuation, strict);
  const plies = 1 + input.replyPv.length;
  if (plies >= MATERIAL_HORIZON && plies < LOSS_CHECK_PLIES) {
    // A recovery on ply 13 can itself be answered on ply 14. Decide whether
    // to continue from the original deficit, even if we already have ply 13.
    const initial = blunderNote({ ...input, replyPv: input.replyPv.slice(0, MATERIAL_HORIZON - 1) });
    if (!initial?.materialLoss?.deficit) return initial;
    input.replyPv = await materialCheckLine(before.fen, playedUci, input.replyPv, continuation, strict, LOSS_CHECK_PLIES);
  }
  return blunderNote(input);
}

/**
 * Builds a single `MoveAnalysis` comparing `before` (position prior to the move) and `after`.
 *
 * `options.materialDebt` is what the opponent's previous move captured (`captureValue`): the root parity already
 * excludes it, so without it a move that declines to win the piece back would read as level. The same debt is what
 * `play.ts` passes to the bot's gate, which is why the review and the bot agree on a failed recapture.
 *
 * Supply playedPv to override the reply line for a standalone evaluation.
 */
export function evaluatePlayedMove(
  ply: number,
  record: ReviewMove,
  before: PositionEval,
  after: PositionEval,
  options: { materialDebt?: number; playedPv?: string[]; deferNote?: boolean } = {},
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
  // Only a blunder gets an explanation, and only from lines the engine actually handed us: M/L reuse the bot
  // builder's own win-conversion and material readings, so the review and the bot cannot drift apart.
  const blunder = classification === 'blunder' && !options.deferNote
    ? blunderNote({
      ...blunderInput(before, after, playedUci, options.materialDebt),
      replyPv: options.playedPv ?? after.pv ?? [],
    }) ?? undefined
    : undefined;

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
    ...(blunder ? { blunder } : {}),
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
    return { acpl: 0, accuracy: 0, inaccuracies: 0, mistakes: 0, blunders: 0, missedWins: 0, materialLosses: 0, movesAnalyzed: 0 };
  }

  const acpl = Math.round(sideMoves.reduce((sum, m) => sum + m.cpLoss, 0) / sideMoves.length);
  const inaccuracies = sideMoves.filter((m) => m.classification === 'inaccuracy').length;
  const mistakes = sideMoves.filter((m) => m.classification === 'mistake').length;
  const blunders = sideMoves.filter((m) => m.classification === 'blunder').length;
  // Of those blunders, the ones that had a real win on the board (M) and the ones that gave material away (L).
  const missedWins = sideMoves.filter((m) => m.blunder?.tags.includes('M')).length;
  const materialLosses = sideMoves.filter((m) => m.blunder?.tags.includes('L')).length;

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
    missedWins,
    materialLosses,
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
    // The M/L reading rides in the comment text: no PGN tag exists for it, and plain words survive every reader.
    if (moveEval?.blunder) parts.push(moveEval.blunder.text);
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
  /** The line that came with the accepted score — the only thing `PositionEval.pv` is filled from. */
  pv: string[];
  timeout: number;
  resolve: (res: {
    depth: number; whiteCp: number; whiteMate: number | null; bestUci: string; pv: string[];
  }) => void;
  reject: (err: Error) => void;
};

/**
 * One scored line of a MultiPV assessment search; `whiteCp`/`whiteMate` are already White-POV.
 * `pv` and `sh` are filled only by `evaluateMultipvFull` (the BinProp v2 builder), so existing callers
 * that only read the score are unaffected.
 */
export type ScoredEngineLine = {
  uci: string;
  whiteCp: number;
  whiteMate: number | null;
  pv?: string[];
  sh?: number[];
  /** Depth the engine had actually completed for this line (not the requested depth). */
  depth?: number;
};

type MultiEvalJob = {
  turn: Color;
  lines: Map<number, { uci: string; whiteCp: number; whiteMate: number | null; depth: number; pv?: string[] }>;
  timeout: number;
  resolve: (res: { depth: number; lines: ScoredEngineLine[] }) => void;
  reject: (err: Error) => void;
  /** Read the whole PV of every line (motif snapshots at its end). */
  wantPv?: boolean;
  /** Depths whose MultiPV lists feed the "how obvious was this move" trajectory. */
  trajDepths?: number[];
  traj?: DepthHistory;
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
  private multiJob: MultiEvalJob | null = null;
  private runToken = 0;
  private workerGeneration = 0;

  private ensureWorker(): Promise<void> {
    if (this.ready) return this.ready;
    const generation = ++this.workerGeneration;
    this.ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
      let startupTimer = 0;
      let startupFailed = false;
      const failStartup = (error: Error) => {
        if (startupFailed || generation !== this.workerGeneration) return;
        startupFailed = true;
        window.clearTimeout(startupTimer);
        this.failWorker(error);
      };
      import('./engine')
        .then((engine) => {
          if (generation !== this.workerGeneration) throw new Error('Analysis cancelled.');
          const build = engine.getEngineBuildPreference();
          const timeoutMs = build === 'full' ? 240000 : 25000;
          startupTimer = window.setTimeout(() => failStartup(new Error(build === 'full'
            ? 'Stockfish 19 Full took too long to load for game analysis.'
            : 'Analysis engine startup timed out.')), timeoutMs);
          return engine.engineWorkerUrl().then((path) => ({ path, build }));
        })
        .then(({ path, build }) => {
          if (generation !== this.workerGeneration || startupFailed || !this.resolveReady) return;
          this.worker = new Worker(path);
          this.worker.onmessage = (ev: MessageEvent<string>) => {
            if (generation !== this.workerGeneration) return;
            String(ev.data)
              .split(/\r?\n/)
              .forEach((line) => this.onLine(line.trim(), startupTimer));
          };
          this.worker.onerror = () => failStartup(new Error(build === 'full'
            ? 'Stockfish 19 Full could not load its WASM from unpkg during analysis.'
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
    if (this.multiJob) { this.onMultiLine(line); return; }
    const job = this.job;
    if (!job) return;

    const parsed = parseUciInfoScore(line, job.turn);
    if (parsed) {
      if (!parsed.bound && parsed.depth >= job.exactDepth) {
        job.exactDepth = parsed.depth;
        job.anyDepth = Math.max(job.anyDepth, parsed.depth);
        job.whiteCp = parsed.whiteCp;
        job.whiteMate = parsed.whiteMate;
        // A deeper score line without a `pv` must not blank out the last line we could walk.
        if (parsed.pv.length) job.pv = parsed.pv;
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
        pv: job.pv,
      });
    }
  }

  /**
   * Collects one scored MultiPV line per rank. Used by player assessment and calibration only:
   * the live bot's `BrowserEngine` stays score-blind by design.
   */
  private onMultiLine(line: string) {
    const job = this.multiJob;
    if (!job) return;
    if (line.startsWith('info ')) {
      const parsed = parseUciInfoScore(line, job.turn, { firstOnly: false });
      if (!parsed || parsed.bound || !parsed.pvMove) return;
      if (job.traj && job.trajDepths && job.trajDepths.includes(parsed.depth)) {
        // The trajectory compares losses at shallow depths, so it wants the mover's own score.
        recordDepth(job.traj, parsed.depth, parsed.multipv, parsed.pvMove, moverScoreOf(parsed, job.turn));
      }
      const previous = job.lines.get(parsed.multipv);
      if (!previous || previous.depth <= parsed.depth) {
        job.lines.set(parsed.multipv, {
          uci: parsed.pvMove, whiteCp: parsed.whiteCp, whiteMate: parsed.whiteMate, depth: parsed.depth,
          ...(job.wantPv ? { pv: parsed.pv } : {}),
        });
      }
      return;
    }
    if (line.startsWith('bestmove ')) {
      window.clearTimeout(job.timeout);
      this.multiJob = null;
      // Reset MultiPV so a later post-game analysis gets a clean single-PV search.
      this.worker?.postMessage('setoption name MultiPV value 1');
      const best = line.split(' ')[1] || '';
      const ranked = [...job.lines.entries()].sort(([a], [b]) => a - b)
        .map(([, entry]) => ({
          uci: entry.uci, whiteCp: entry.whiteCp, whiteMate: entry.whiteMate, depth: entry.depth,
          ...(entry.pv ? { pv: entry.pv } : {}),
          ...(job.traj ? { sh: extractShallow(job.traj, entry.uci) } : {}),
        }));
      if (UCI_MOVE.test(best) && !ranked.some((entry) => entry.uci === best)) {
        ranked.unshift({
          uci: best, whiteCp: job.lines.get(1)?.whiteCp ?? 0, whiteMate: job.lines.get(1)?.whiteMate ?? null,
          depth: job.lines.get(1)?.depth ?? 0,
        });
      }
      job.resolve({ depth: Math.max(0, ...[...job.lines.values()].map((entry) => entry.depth)), lines: ranked });
    }
  }

  /**
   * Scored MultiPV search over the top `lines` replies. Assessment needs the centipawn/mate score of
   * every rank to measure how much win% the player gave up; nothing in live play calls this.
   */
  async evaluateMultipv(
    fen: string, depth: number, lines: number, maxTimeMs: number,
  ): Promise<{ depth: number; lines: ScoredEngineLine[] }> {
    const result = await this.evaluateMultipvFull(fen, depth, lines, maxTimeMs);
    return {
      depth: result.depth,
      lines: result.lines.map(({ uci, whiteCp, whiteMate }) => ({ uci, whiteCp, whiteMate })),
    };
  }

  /**
   * The same search plus the two extras the BinProp v2 builder needs: each line's **principal variation**
   * (so motifs can be evaluated at its end) and its **shallow trajectory** (so "how obvious was this
   * move" is measurable). `searchmoves` restricts the search to a batch of specific moves, which is how
   * off-list candidates and the player's own move are priced.
   */
  async evaluateMultipvFull(
    fen: string, depth: number, lines: number, maxTimeMs: number,
    options: { wantPv?: boolean; trajDepths?: number[]; searchmoves?: string[] } = {},
  ): Promise<{ depth: number; lines: ScoredEngineLine[] }> {
    const board = new Chess(fen);
    if (board.isGameOver()) return { depth, lines: [] };
    if (this.job || this.multiJob) throw new Error('The analysis engine is busy.');
    await this.ensureWorker();
    if (!this.worker) throw new Error('Analysis engine unavailable.');
    const turn = board.turn();
    const count = Math.max(2, Math.min(24, Math.round(lines)));
    const duration = Math.max(200, Math.round(maxTimeMs));
    return new Promise<{ depth: number; lines: ScoredEngineLine[] }>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        this.worker?.postMessage('stop');
        window.setTimeout(() => {
          if (this.multiJob?.timeout === timeout) this.failWorker(new Error('Assessment search timed out.'));
        }, 1500);
      }, duration + 5000);
      this.multiJob = {
        turn, lines: new Map(), timeout, resolve, reject,
        ...(options.wantPv || options.trajDepths?.length ? { wantPv: options.wantPv ?? true } : {}),
        ...(options.trajDepths?.length ? { trajDepths: options.trajDepths, traj: emptyDepthHistory() } : {}),
      };
      this.worker!.postMessage(`setoption name MultiPV value ${count}`);
      this.worker!.postMessage(`position fen ${fen}`);
      const searchmoves = options.searchmoves?.length ? ` searchmoves ${options.searchmoves.join(' ')}` : '';
      this.worker!.postMessage(`go depth ${Math.max(2, Math.min(20, depth))} movetime ${duration}${searchmoves}`);
    });
  }


  async evaluateFen(fen: string, depth: number, maxTimeMs: number | null): Promise<PositionEval & { ply: number }> {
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

    const raw = await new Promise<{
      depth: number; whiteCp: number; whiteMate: number | null; bestUci: string; pv: string[];
    }>(
      (resolve, reject) => {
        const timeout = window.setTimeout(() => {
          // A depth-only harvest must never save a shallow result after a timeout.
          if (maxTimeMs === null) return this.failWorker(new Error('Depth search timed out. Pull again to resume.'));
          this.worker?.postMessage('stop');
          window.setTimeout(() => {
            if (this.job?.timeout === timeout) {
              this.failWorker(new Error('Position evaluation timed out.'));
            }
          }, 1500);
        }, maxTimeMs === null ? 240000 : maxTimeMs + 3500);

        this.job = {
          turn,
          exactDepth: 0,
          anyDepth: 0,
          whiteCp: 0,
          whiteMate: null,
          bestUci: '',
          pv: [],
          timeout,
          resolve,
          reject,
        };
        this.worker!.postMessage(`position fen ${fen}`);
        this.worker!.postMessage(`go depth ${depth}` + (maxTimeMs === null ? '' : ` movetime ${maxTimeMs}`));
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
      pv: raw.pv,
    };
  }

  /**
   * Analyzes an entire finished game at Stockfish 19 depth 20, streaming live updates after every ply.
   */
  async analyzeGame(
    startFen: string | undefined,
    records: ReviewMove[],
    onUpdate: (report: GameAnalysisReport) => void,
    options: { targetDepth?: number; maxPlyMs?: number | null } = {},
  ): Promise<GameAnalysisReport> {
    const targetDepth = options.targetDepth ?? ANALYSIS_DEPTH;
    const maxPlyMs = options.maxPlyMs === undefined ? 1800 : options.maxPlyMs;
    if (this.job || this.resolveReady) this.dispose();
    const token = ++this.runToken;

    const replay = new Chess(startFen);
    const fens: string[] = [replay.fen()];
    /**
     * What each move captured, in ply order. The opponent's last capture is the **debt** the next move's material
     * walk has to re-pay — the root parity already excludes it — and `MoveRecord` does not carry it.
     */
    const captures: (string | undefined)[] = [];
    for (const rec of records) {
      const applied = replay.move({
        from: rec.from,
        to: rec.to,
        ...(rec.promotion ? { promotion: rec.promotion } : {}),
      });
      captures.push(applied?.captured);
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
          // The move at ply i−1 belongs to the opponent: what it captured is the debt ply i has to answer for, or
          // `…Bxc3` followed by a shuffle would read as level material (`applyMaterialDebt`).
          const materialDebt = i >= 2 ? captureValue(captures[i - 2]) : 0;
          const before = positions[i - 1];
          const moveEval = evaluatePlayedMove(i, records[i - 1], before, posEval, { deferNote: true });
          if (moveEval.classification === 'blunder') {
            const note = await reviewBlunder(before, posEval, moveEval.playedUci, materialDebt, (fen) => {
              if (token !== this.runToken) throw new Error('Analysis stopped.');
              return this.evaluateFen(fen, targetDepth, maxPlyMs);
            }, maxPlyMs === null);
            if (token !== this.runToken) return makeReport('stopped');
            if (note) moveEval.blunder = note;
          }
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
    // UCI bestmove has no request ID. Retire the worker before a restart can reuse it.
    this.dispose();
  }

  private failWorker(err: Error) {
    this.workerGeneration++;
    this.rejectReady?.(err);
    this.rejectReady = null;
    this.resolveReady = null;
    if (this.job) {
      window.clearTimeout(this.job.timeout);
      this.job.reject(err);
      this.job = null;
    }
    if (this.multiJob) {
      window.clearTimeout(this.multiJob.timeout);
      this.multiJob.reject(err);
      this.multiJob = null;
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
