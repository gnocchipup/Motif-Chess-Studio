import { Chess } from 'chess.js';
import { blunderNote, materialCheckLine } from './blunderNote';
import { captureValue } from './modelV2/material';
import { ANALYSIS_DEPTH, type PostGameAnalyzer } from './gameAnalysis';

export const speeds = ['blitz', 'rapid', 'classical'] as const;
export type Speed = typeof speeds[number];
export type Result = {
  id: string; speed: Speed; rated: boolean; date: number; analyzed: boolean;
  blunders: number; M: number; L: number; other: number;
};
type WindowKey = `${Speed}-${'rated' | 'casual' | 'both'}`;
export type History = { account: string; games: Result[]; since?: Partial<Record<WindowKey, number>> };

export function windowKey(speed: Speed, rated: boolean, casual: boolean): WindowKey {
  return `${speed}-${rated && casual ? 'both' : rated ? 'rated' : 'casual'}`;
}

export function mergeHistory(current: History | undefined, delta: History): History {
  const games = new Map(current?.games.map(g => [g.id, g]));
  for (const game of delta.games) if (!games.has(game.id)) games.set(game.id, game);
  const since = { ...current?.since };
  for (const key of Object.keys(delta.since ?? {}) as WindowKey[]) {
    since[key] = Math.max(since[key] ?? 0, delta.since?.[key] ?? 0);
  }
  return { account: delta.account, games: [...games.values()], ...(Object.keys(since).length ? { since } : {}) };
}

export function normalizeStats(raw?: History[]): History[] | undefined {
  if (!Array.isArray(raw)) return;
  const histories: History[] = [];
  for (const h of raw) {
    if (typeof h?.account !== 'string' || !/^[\w-]+$/.test(h.account) || !Array.isArray(h.games)) continue;
    const games = new Map<string, Result>();
    for (const g of h.games) {
      if (!g || typeof g.id !== 'string' || !/^[\w-]{8}$/.test(g.id) || !speeds.includes(g.speed)
        || typeof g.rated !== 'boolean' || typeof g.analyzed !== 'boolean'
        || !Number.isFinite(new Date(g.date).getTime()) || typeof g.date !== 'number'
        || ![g.M, g.L, g.other, g.blunders].every(n => Number.isSafeInteger(n) && n >= 0)) continue;
      const { id, speed, rated, date, analyzed, blunders, M, L, other } = g;
      games.set(id, { id, speed, rated, date, analyzed, blunders, M, L, other });
    }
    const since: History['since'] = {};
    for (const speed of speeds) {
      for (const mode of ['rated', 'casual', 'both'] as const) {
        const key = `${speed}-${mode}` as const;
        const value = h.since?.[key];
        if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= Date.now()) since[key] = value;
      }
    }
    histories.push({ account: h.account, games: [...games.values()], ...(Object.keys(since).length ? { since } : {}) });
  }
  return histories;
}

export function exportPath(account: string, speed: Speed, rated: boolean, casual: boolean, since?: number) {
  const params = new URLSearchParams({ perfType: speed, max: '100', evals: 'true', moves: 'true', sort: 'dateDesc' });
  if (!rated && !casual) throw new Error('Choose rated or casual games.');
  if (rated !== casual) params.set('rated', String(rated));
  // Include the boundary instant. ID deduplication handles ties.
  if (since) params.set('since', String(since));
  return '/api/games/user/' + encodeURIComponent(account) + '?' + params;
}

type Player = { user?: { id: string } };
type ExportGame = {
  id: string; createdAt: number; rated: boolean; variant: string; speed: Speed;
  players: { white: Player; black: Player }; moves?: string;
  analysis?: { judgment?: { name: string } }[];
};
export async function processGame(
  game: ExportGame, account: string, known: Map<string, Result>,
  engine: Pick<PostGameAnalyzer, 'analyzeGame' | 'evaluateFen'>,
  signal: AbortSignal, progress: (done: number, total: number) => void,
) {
  if (known.has(game.id) || game.variant !== 'standard' || !speeds.includes(game.speed)) return;
  const color = game.players.white.user?.id === account ? 'w' : game.players.black.user?.id === account ? 'b' : null;
  if (!color) return;
  signal.throwIfAborted();
  const result: Result = { id: game.id, date: game.createdAt, speed: game.speed, rated: game.rated,
    analyzed: true, blunders: 0, M: 0, L: 0, other: 0 };
  const moves = game.moves?.trim() ? game.moves.trim().split(/\s+/) : [];
  const board = new Chess();
  if (!game.analysis?.length) {
    if (!moves.length) return;
    const report = await engine.analyzeGame(undefined, moves.map(san => board.move(san)),
      r => progress(r.completedPlies, r.totalPlies), { targetDepth: ANALYSIS_DEPTH, maxPlyMs: null });
    signal.throwIfAborted();
    if (report.status !== 'done') throw new Error(report.error || 'Local review stopped.');
    const summary = report.summary[color];
    result.blunders = summary.blunders;
    result.M = summary.missedWins;
    result.L = summary.materialLosses;
    result.other = report.moves.filter(m => m.color === color && m.classification === 'blunder' && !m.blunder).length;
    known.set(game.id, result);
    return result;
  }
  const search = (fen: string) => {
    signal.throwIfAborted();
    return engine.evaluateFen(fen, ANALYSIS_DEPTH, null);
  };
  const targets = new Set<number>();
  game.analysis?.forEach((entry, i) => {
    if (entry?.judgment?.name === 'Blunder' && i % 2 === (color === 'w' ? 0 : 1)) targets.add(i);
  });
  if (targets.size) {
    let debtCp = 0;
    for (let i = 0; i <= Math.max(...targets); i++) {
      const move = board.move(moves[i]);
      if (targets.has(i)) {
        const before = await search(move.before);
        const after = await search(move.after);
        const playedUci = move.lan;
        const line = await materialCheckLine(move.before, playedUci, after.pv ?? [], async fen => (await search(fen)).pv ?? [], true);
        const tags = blunderNote({ beforeFen: move.before, color, playedUci, debtCp,
          bestPv: before.pv ?? [], bestWhiteMate: before.whiteMate, replyPv: line, afterWhiteMate: after.whiteMate })?.tags ?? [];
        result.blunders++;
        if (!tags.length) result.other++;
        for (const tag of tags) result[tag]++;
      }
      debtCp = captureValue(move.captured);
    }
  }
  signal.throwIfAborted();
  known.set(game.id, result);
  return result;
}
