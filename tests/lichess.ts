import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { DEFAULT_SETTINGS } from '../src/lib/analysis/types';
import { exportPath, processGame, mergeHistory, windowKey, type Result } from '../src/lib/lichessStats';
import { exportWorkspace, importWorkspace } from '../src/lib/storage';
import { DEFAULT_USER } from '../src/lib/types';
import { PostGameAnalyzer } from '../src/lib/gameAnalysis';
import { trends, rangeStart } from '../src/lib/lichessTrends';

{
  const dates = [[2024, 0, 1], [2024, 0, 2], [2024, 0, 8], [2024, 1, 1], [2025, 0, 1]];
  const games: Result[] = dates.map(([year, month, day], i) => ({
    id: String(i), date: new Date(year, month, day).getTime(), speed: 'rapid', rated: true,
    analyzed: true, M: i, L: 0, blunders: i, other: 0,
  }));
  for (const [i, interval] of ['All time', 'Quarterly', 'Monthly', 'Weekly', 'Daily'].entries()) {
    const chart = trends(games, (i + 1) * 110);
    assert.equal(chart.interval, interval);
    assert.equal(chart.points.length, i + 1);
    assert.equal(chart.points.reduce((sum, p) => sum + p.count, 0), 5);
  }
  assert.equal(trends(games, 440).points[0].M, 0.5);
  assert.equal(trends(games, 220).points[0].M, 1.5);
  assert.equal(trends(games, 110, 'Daily').points.length, 5);
  assert.deepEqual(trends(games, 110, 'Quarterly').points.map(p => p.label), ['Q1 2024', 'Q1 2025']);
  const march = new Date(2024, 2, 31);
  assert.equal(rangeStart('1M', march), +new Date(2024, 1, 29));
  assert.equal(rangeStart('3M', march), +new Date(2023, 11, 31));
  assert.equal(rangeStart('6M', march), +new Date(2023, 8, 30));
  assert.equal(rangeStart('YTD', march), +new Date(2024, 0, 1));
  assert.equal(rangeStart('1Y', march), +new Date(2023, 2, 31));
}

for (const [rated, casual, expected] of [[true,true,null],[true,false,'true'],[false,true,'false']] as const) {
  const params = new URL(exportPath('alice', 'rapid', rated, casual), 'https://lichess.org').searchParams;
  assert.equal(params.get('rated'), expected);
  assert.equal(params.get('max'), '100');
  assert.equal(params.get('perfType'), 'rapid');
}
const known = new Map<string, Result>();
const game = { id: 'abcdefgh', createdAt: 1700000000000, speed: 'rapid' as const, variant: 'standard', rated: true,
  players: { white: { user: { id: 'bob' } }, black: { user: { id: 'alice' } } }, moves: 'e4 f6 d4 g5' };
const flag = { judgment: { name: 'Blunder' } };
const annotated = { ...game, analysis: [flag, { judgment: { name: 'Mistake' } }, {}, flag] };
let calls = 0;
const engine = new PostGameAnalyzer();
const controller = new AbortController();
const process = (input: typeof game) => processGame(input, 'alice', known, engine, controller.signal, () => {});
engine.evaluateFen = async () => { throw new Error('search interrupted'); };
await assert.rejects(process(game), /search interrupted/);
assert.equal(known.size, 0);
engine.evaluateFen = async (fen, depth, maxMs) => {
  assert.equal(depth, 20);
  assert.equal(maxMs, null);
  return { fen, depth, ply: 0, whiteCp: 0, winWhite: 50, evalLabel: '', bestSan: '', bestUci: '',
    ...(++calls === 1 ? { turn: 'b' as const, whiteMate: -1, pv: ['b8c6'] }
      : { turn: 'w' as const, whiteMate: 1, pv: calls === 2 ? ['d1h5']
        : 'a2a3 a7a6 b2b3 b7b6 c2c3 d7d6 h2h3 h7h6 g2g3 g7g6 f2f3'.split(' ') }) };
};
const normalSearch = engine.evaluateFen;
engine.evaluateFen = async (...args) => {
  if (calls === 2) throw new Error('continuation timed out');
  return { ...await normalSearch(...args), pv: [] };
};
await assert.rejects(process(annotated), /continuation timed out/);
assert.equal(known.size, 0);
engine.evaluateFen = normalSearch;
calls = 0;
await process(annotated);
await process(annotated);
await process(game);
assert.equal(calls, 3, 'before, after and one best-line continuation');
assert.equal(known.size, 1);
const result = known.get(game.id)!;
known.set(game.id, { ...result, analyzed: false });
await process(annotated);
assert.equal(known.get(game.id)?.analyzed, false);
assert.equal(calls, 3);
assert.deepEqual([result.blunders, result.M, result.L, result.other], [1,1,1,0]);
const user = { ...DEFAULT_USER, lichessStats: [{ account: 'alice', games: [result] }] };
const key = windowKey('rapid', true, false);
const updated = mergeHistory(user.lichessStats[0], { account: 'alice', games: [], since: { [key]: result.date } });
const stale = mergeHistory(updated, { account: 'alice', games: [result], since: { [key]: result.date - 1 } });
assert.deepEqual(stale, updated);
assert.equal(stale.since?.[windowKey('rapid', true, true)], undefined);
assert.deepEqual(importWorkspace(exportWorkspace([], [], { ...user, lichessStats: [updated] })).user?.lichessStats, [updated]);
const json = exportWorkspace([], [], { ...user, lichessStats: [{ ...user.lichessStats[0], token: 'secret' }] } as typeof user);
assert(!json.includes('secret'));
assert.deepEqual(importWorkspace(json).user, user);
assert.deepEqual(importWorkspace(exportWorkspace([], [], DEFAULT_USER)).user, DEFAULT_USER);
// Replay the same engine output through Play, Game Analysis and both Lichess paths.
// The best line wins on ply 11. The played line loses on ply 12 and recaptures on ply 13.
const board = new Chess();
const records = ['e4', 'd5', 'Nc3'].map(san => board.move(san));
const root = records[2].before;
const lines = new Map<string, string[]>();
function splitLine(moves: string, split: number, played = false) {
  const replay = new Chess(root);
  const line = moves.split(' ').map(san => replay.move(san));
  const ucis = line.map(m => m.lan);
  const start = played ? 1 : 0;
  lines.set(line[start].before, ucis.slice(start, split));
  lines.set(line[split].before, ucis.slice(split));
}
splitLine('Nf3 a6 a3 b6 b3 h6 h3 g6 g3 e6 exd5 a5', 4);
splitLine('Nc3 a6 a3 b6 b3 h6 h3 g6 g3 e6 f3 dxe4 Nxe4 a5', 12, true);
engine.evaluateFen = async (fen, depth) => {
  const pv = lines.get(fen) ?? [];
  return { fen, depth, ply: 0, turn: new Chess(fen).turn(), whiteCp: 0, whiteMate: null,
    winWhite: fen === records[2].after ? 25 : 50, evalLabel: '', bestSan: '', bestUci: pv[0] ?? '', pv };
};
for (const options of [{}, { targetDepth: DEFAULT_SETTINGS.depth }]) {
  const report = await engine.analyzeGame(undefined, records, () => {}, options);
  assert.equal(report.status, 'done');
  assert.equal(report.targetDepth, 20);
  assert.deepEqual(report.moves[2].blunder?.tags, ['M']);
  assert.equal(report.moves[2].blunder?.missedWin?.ply, 11);
  assert.equal(report.moves[2].blunder?.materialLoss, undefined);
}
for (const analysis of [undefined, [{}, {}, flag]]) {
  const stats = await processGame({ ...game, moves: 'e4 d5 Nc3', analysis }, 'bob', new Map(),
    engine, controller.signal, () => {});
  assert.deepEqual([stats?.blunders, stats?.M, stats?.L, stats?.other], [1, 1, 0, 0]);
}
// A best line cut at the capture can also create a false M. The reply restores parity.
splitLine('Nf3 a6 a3 b6 b3 h6 h3 g6 g3 e6 exd5 exd5', 11);
splitLine('Nc3 a6 a3 b6 b3 h6 h3 g6 g3 e6 f3 dxe4 h4 a5', 5, true);
const corrected = await engine.analyzeGame(undefined, records, () => {});
assert.deepEqual(corrected.moves[2].blunder?.tags, ['L']);
assert.equal(corrected.moves[2].blunder?.materialLoss?.ply, 12);
console.log('Lichess stats checks passed');
