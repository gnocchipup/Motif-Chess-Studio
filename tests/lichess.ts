import assert from 'node:assert/strict';
import { exportPath, processGame, mergeHistory, windowKey, type Result } from '../src/lib/lichessStats';
import { exportWorkspace, importWorkspace } from '../src/lib/storage';
import { DEFAULT_USER } from '../src/lib/types';
import { PostGameAnalyzer } from '../src/lib/gameAnalysis';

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
    ...(++calls === 1 ? { turn: 'b' as const, whiteMate: -1, pv: ['b8c6'] } : { turn: 'w' as const, whiteMate: 1, pv: ['d1h5'] }) };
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
assert.equal(calls, 2);
assert.equal(known.size, 1);
const result = known.get(game.id)!;
known.set(game.id, { ...result, analyzed: false });
await process(annotated);
assert.equal(known.get(game.id)?.analyzed, false);
assert.equal(calls, 2);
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
console.log('Lichess stats checks passed');
