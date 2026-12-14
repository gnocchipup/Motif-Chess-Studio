import { Chess, DEFAULT_POSITION, type Move, type Color } from 'chess.js';
import { opposite } from './types';
import type { Settings } from './types';
import { classifyWinDrop, moverWinPercent } from '../winPercent';
import type { GameAnalysisReport, PostGameAnalyzer } from '../gameAnalysis';
import { explain, type Insight } from './review';
import { rivalsFromEngineLines } from './motifs';
import { playLine } from './chessMath';
import type { MinerOptions, PiecePresenceSummary, ExerciseRecord } from './exercises';
export const DEFAULT_MINER_OPTIONS: MinerOptions = {
  minMoverEval: -1.0,
  minEvalSwing: 1.0,
  minClassification: 'inaccuracy',
  depth: 12,
  pvLength: 8,
  fallbackEngineScan: true,
};

/** Normalize a FEN to its 4-field positional identity (board, turn, castling, ep) for strict deduplication. */
export function normalizeFenKey(fen: string): string {
  return fen.trim().split(/\s+/).slice(0, 4).join(' ');
}

/** Compute piece counts and mover-perspective material parity (P=1, N=3, B=3, R=5, Q=9) for `fen`. */
export function summarizePiecePresence(fen: string): PiecePresenceSummary {
  const chess = new Chess(fen);
  const mover = chess.turn();
  const opp = opposite(mover);
  const counts = {
    w: { q: 0, r: 0, b: 0, n: 0, p: 0 },
    b: { q: 0, r: 0, b: 0, n: 0, p: 0 },
  };

  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell || cell.type === 'k') continue;
      counts[cell.color][cell.type]++;
    }
  }

  const pts = (c: Color) =>
    counts[c].q * 9 + counts[c].r * 5 + counts[c].b * 3 + counts[c].n * 3 + counts[c].p * 1;
  const moverMaterial = pts(mover);
  const oppMaterial = pts(opp);
  const materialDiff = moverMaterial - oppMaterial;

  const hasQueens = counts.w.q + counts.b.q > 0;
  const hasRooks = counts.w.r + counts.b.r > 0;
  const hasBishops = counts.w.b + counts.b.b > 0;
  const hasKnights = counts.w.n + counts.b.n > 0;

  const tags: string[] = [];
  if (hasQueens) tags.push('Q');
  if (hasRooks) tags.push('R');
  if (hasBishops) tags.push('B');
  if (hasKnights) tags.push('N');
  const pieceTags = tags.length ? tags.join(' ') : 'Pawn endgame';

  return {
    hasQueens,
    hasRooks,
    hasBishops,
    hasKnights,
    moverQueens: counts[mover].q,
    oppQueens: counts[opp].q,
    moverRooks: counts[mover].r,
    oppRooks: counts[opp].r,
    moverBishops: counts[mover].b,
    oppBishops: counts[opp].b,
    moverKnights: counts[mover].n,
    oppKnights: counts[opp].n,
    moverPawns: counts[mover].p,
    oppPawns: counts[opp].p,
    moverMaterial,
    oppMaterial,
    materialDiff,
    pieceTags,
  };
}

/**
 * Split a multi-game PGN text into individual single-game PGN strings without being fooled
 * by `[%eval ...]` or `[%clk ...]` annotations inside `{ ... }` comments.
 */
export function splitMultiGamePgn(pgnText: string): string[] {
  const lines = pgnText.replace(/\r\n/g, '\n').split('\n');
  const games: string[] = [];
  let current: string[] = [];
  let inBraceComment = false;
  let seenMovetext = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (!inBraceComment && trimmed.startsWith('[') && /^\[[A-Za-z0-9_]+\s+"/.test(trimmed)) {
      if (seenMovetext && current.length > 0) {
        const joined = current.join('\n').trim();
        if (joined) games.push(joined);
        current = [];
        seenMovetext = false;
      }
      current.push(rawLine);
      continue;
    }

    if (!inBraceComment && trimmed.length > 0 && !trimmed.startsWith('%')) {
      seenMovetext = true;
    }

    current.push(rawLine);

    // Track multi-line `{ ... }` brace comments
    for (let i = 0; i < rawLine.length; i++) {
      const ch = rawLine[i];
      if (ch === '{') inBraceComment = true;
      else if (ch === '}') inBraceComment = false;
    }
  }

  const tail = current.join('\n').trim();
  if (tail) games.push(tail);
  return games;
}

type Score = { whiteCp: number; whiteMate: number | null; matedSide?: Color | null };
type Headers = Record<string, string>;

export function parseEval(comment?: string): Score | undefined {
  const token = comment?.match(/\[%eval\s+(#?[+-]?\d+(?:\.\d+)?)(?:,\d+)?\s*\]/i)?.[1];
  if (!token) return;
  if (token.startsWith('#')) {
    const whiteMate = Number(token.slice(1));
    return whiteMate ? { whiteCp: 0, whiteMate } : undefined;
  }
  return { whiteCp: Math.round(Number(token) * 100), whiteMate: null };
}

function moverScore(score: Score, side: Color) {
  const sign = side === 'w' ? 1 : -1;
  const mate = score.matedSide ? (score.matedSide === side ? -1 : 1)
    : score.whiteMate ? sign * score.whiteMate : null;
  const cp = mate ? Math.sign(mate) * 2000 : sign * score.whiteCp;
  return { mate, cp, win: moverWinPercent(side, score.whiteCp, score.whiteMate, score.matedSide) };
}

function assess(move: Move, before: Score, after: Score, options: MinerOptions) {
  const a = moverScore(before, move.color), b = moverScore(after, move.color);
  const winDrop = a.win - b.win;
  const classification = classifyWinDrop(winDrop);
  const threshold = { inaccuracy: 5, mistake: 10, blunder: 15 }[options.minClassification];
  if (classification === 'good' || classification === 'best' || winDrop < threshold ||
    (a.mate ?? 0) < 0 || a.cp < options.minMoverEval * 100 || a.cp - b.cp < options.minEvalSwing * 100) return;
  return {
    classification: classification as ExerciseRecord['classification'], evalPawns: a.cp / 100,
    evalAfterPawns: b.cp / 100, evalCp: a.cp, evalMate: a.mate, evalSwing: (a.cp - b.cp) / 100,
    winBefore: a.win, winAfter: b.win, winDrop,
  };
}

function record(move: Move, ply: number, headers: Headers, settings: Settings,
  scores: NonNullable<ReturnType<typeof assess>>, insight: Insight): ExerciseRecord {
  const fen = move.before;
  const pieces = summarizePiecePresence(fen);
  const { best, played, motifs, emergentMotifs, punishmentMotifs, loss } = insight;
  const line = new Chess(fen);
  for (const uci of best.uci) line.move(uci);
  return {
    ...scores, fen, fenKey: normalizeFenKey(fen), mover: move.color, ply, moveNumber: Number(fen.split(' ')[5]),
    pieces, materialDiff: pieces.materialDiff, moverMaterial: pieces.moverMaterial, oppMaterial: pieces.oppMaterial,
    bestMoveSan: best.san[0], bestMoveUci: best.uci[0], bestPvUci: best.uci,
    bestPvSan: line.pgn().split('\n').at(-1)!.replace(/\s*\*$/, ''),
    playedMoveSan: move.san, playedMoveUci: move.lan, playedPvUci: played.uci,
    motifs, motifIds: motifs.map(m => m.id), motifLabels: motifs.map(m => m.label),
    emergentMotifs, punishmentMotifs, materialLoss: loss ?? undefined,
    white: headers.White === '?' ? 'White' : headers.White || 'White', black: headers.Black === '?' ? 'Black' : headers.Black || 'Black', whiteElo: headers.WhiteElo,
    blackElo: headers.BlackElo, event: headers.Event, site: headers.Site, eco: headers.ECO, opening: headers.Opening,
    createdAt: new Date().toISOString(), analysis: { ...settings, version: 1 },
  };
}

export function fromReview(game: { moves: Move[]; headers: Headers }, report: GameAnalysisReport,
  insights: Record<number, Insight>, settings: Settings, onlyPly?: number) {
  const rows: ExerciseRecord[] = [];
  for (const [index, move] of game.moves.entries()) {
    const ply = index + 1, insight = insights[ply];
    if ((onlyPly && ply !== onlyPly) || !insight || insight.best.uci[0] === move.lan) continue;
    const scores = assess(move, report.positions[index], report.positions[ply],
      { ...DEFAULT_MINER_OPTIONS, minEvalSwing: 0, minMoverEval: onlyPly ? -Infinity : -1 });
    if (scores) rows.push(record(move, ply, game.headers, settings, scores, insight));
  }
  return rows;
}

type Engine = Pick<PostGameAnalyzer, 'evaluateFen' | 'evaluateMultipvFull'>;
export async function harvest(raw: string, options: MinerOptions, engine: Engine, existing: Set<string> | ((keys: string[]) => Promise<Set<string>>),
  signal: AbortSignal, save: (rows: ExerciseRecord[]) => Promise<unknown>, progress: (message: string) => void) {
  const games = splitMultiGamePgn(raw);
  const stats = { added: 0, duplicates: 0, rejected: 0, invalid: 0, missing: 0 };
  const seen = new Set<string>();
  const pending: ExerciseRecord[] = [];
  async function flush() {
    if (!pending.length) return;
    const batch = pending.splice(0);
    await save(batch);
    stats.added += batch.length;
  }
  async function search(fen: string) {
    signal.throwIfAborted();
    const result = await engine.evaluateFen(fen, options.depth, null);
    signal.throwIfAborted();
    return result;
  }
  try {
    for (const [i, pgn] of games.entries()) {
      signal.throwIfAborted();
      progress(`Game ${i+1} of ${games.length} · ${stats.added + pending.length} harvested`);
      if (i % 5 === 0) await new Promise(resolve => setTimeout(resolve, 0));
      const board = new Chess();
      try { board.loadPgn(pgn.replace(/^\[Stage([12])(?=\s+")/gm, (_, n) => n === '1' ? '[StageOne' : '[StageTwo')); }
      catch { stats.invalid++; continue; }
      const moves = board.history({ verbose: true });
      if (!moves.length) { stats.invalid++; continue; }
      const known = typeof existing === 'function' ? await existing(moves.map(m => normalizeFenKey(m.before))) : existing;
      const tags = new Map(board.getComments().map(c => [c.fen, parseEval(c.comment)]));
      const cache = new Map<string, Awaited<ReturnType<typeof search>>>();
      async function evaluate(fen: string) {
        if (!cache.has(fen)) cache.set(fen, await search(fen));
        return cache.get(fen)!;
      }
      for (const [index, move] of moves.entries()) {
        signal.throwIfAborted();
        const key = normalizeFenKey(move.before);
        if (seen.has(key) || known.has(key)) { stats.duplicates++; continue; }
        const a = tags.get(move.before) ?? (index === 0 && move.before === DEFAULT_POSITION && tags.get(move.after)
          ? { whiteCp: 15, whiteMate: null } : undefined);
        const b = tags.get(move.after);
        if (a && b) {
          if (!assess(move, a, b, options)) continue;
        } else if (!options.fallbackEngineScan) { stats.missing++; continue; }
        progress(`Game ${i+1}/${games.length} · ply ${index+1}/${moves.length} · ${stats.added + pending.length} harvested`);
        const before = await evaluate(move.before);
        if (before.bestUci === move.lan) { if (a && b) stats.rejected++; continue; }
        const after = await evaluate(move.after);
        const scores = assess(move, before, after, options);
        if (!scores) { if (a && b) stats.rejected++; continue; }
        const best = playLine(move.before, before.pv ?? [], options.pvLength);
        const played = playLine(move.before, [move.lan, ...(after.pv ?? [])], options.pvLength);
        if (best.uci[0] !== before.bestUci || !best.uci.length || (after.bestUci && !played.uci[1])) {
          stats.rejected++; continue;
        }
        const { lines } = await engine.evaluateMultipvFull(move.before, options.depth, 3, 2500, { wantPv: true });
        signal.throwIfAborted();
        const candidates = lines.map(l => ({ pv: l.pv ?? [l.uci], moverWin: moverScore(l, move.color).win }));
        const rivals = rivalsFromEngineLines(move.before, candidates, scores.winBefore,
          [before.bestUci, move.lan], options.pvLength);
        const settings = { depth: options.depth, pvLength: options.pvLength, basis: 'all' as const };
        const insight = explain(move.before, best, played, rivals, settings, []);
        pending.push(record(move, index + 1, board.getHeaders(), settings, scores, insight));
        seen.add(key);
        if (pending.length >= 10) await flush();
      }
    }
  } finally { await flush(); }
  return stats;
}
