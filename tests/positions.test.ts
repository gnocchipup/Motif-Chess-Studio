import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { DEFAULT_MINER_OPTIONS, harvest, normalizeFenKey, parseEval } from '../src/lib/analysis/pgnMiner';
import { ExerciseSqliteStore, DEFAULT_EXERCISE_FILTER, buildFindSimilarFilter } from '../src/lib/analysis/exerciseDb';
import type { ExerciseRecord } from '../src/lib/analysis/exercises';

const game = new Chess();
game.loadPgn('1. f3 e5 2. g4 *');
const fen = game.fen();
const setup = (position: string) => '[SetUp "1"]\n[FEN "' + position + '"]\n\n2... Nc6 *';
const annotated = '[Event "Test"]\n\n1. f3 e5 2. g4 { [%eval #-1] } Nc6 { [%eval -1.5] } *';
const engine = {
  async evaluateFen(position: string) {
    const turn = new Chess(position).turn();
    const black = turn === 'b';
    const bestUci = black ? 'd8h4' : 'e2e4';
    return { fen: position, ply: 0, turn, depth: 12, whiteCp: -150, whiteMate: black ? -1 : null,
      matedSide: null, winWhite: 0, bestUci, bestSan: black ? 'Qh4#' : 'e4', evalLabel: '', pv: [bestUci] };
  },
  async evaluateMultipvFull() { return { depth: 12, lines: [] }; },
};

test('Black missed mate, deduplication, SQLite search and round trip', async () => {
  const db = new ExerciseSqliteStore({ persist: false });
  await db.init();
  const result = await harvest([annotated, setup(fen.replace('0 2', '5 2'))].join('\n\n'),
    DEFAULT_MINER_OPTIONS, engine, new Set(), new AbortController().signal,
    rows => db.appendExercises(rows), () => {});
  assert.equal(result.added, 1);
  assert.equal(result.duplicates, 1);
  const [first] = db.queryExercises(DEFAULT_EXERCISE_FILTER);
  const row = db.getExercise(first.id);
  assert.equal(row.fen, fen);
  assert.equal(row.evalMate, 1);
  assert.equal(row.evalAfterPawns, 1.5);
  assert.equal(row.bestMoveSan, 'Qh4#');
  assert.equal(row.analysis?.depth, 12);
  assert.ok(row.motifs.length);
  const filter = buildFindSimilarFilter(row);
  assert.equal(db.queryExercises(filter).length, 1);
  assert.equal(db.queryExercises({ ...filter, mover: 'w' }).length, 0);
  const bytes = db.exportSqliteBytes();
  await db.loadSqliteFile(bytes);
  assert.equal((await db.appendSqliteFile(bytes)).skippedDuplicates, 1);
  await assert.rejects(db.loadSqliteFile(new Uint8Array(10)));
  assert.equal(db.count(), 1);
  db.dispose();
});

test('missing adjacent evaluations never bridge a gap', async () => {
  const pgn = '1. f3 { [%eval 0] } e5 2. g4 { [%eval #-1] } *';
  const stats = await harvest(pgn, { ...DEFAULT_MINER_OPTIONS, fallbackEngineScan: false },
    { ...engine, evaluateFen: async () => assert.fail('unexpected engine search') }, new Set(),
    new AbortController().signal, async () => assert.fail(), () => {});
  assert.equal(stats.missing, 2);
  assert.deepEqual(parseEval('[%eval #-4,20]'), { whiteMate: -4, whiteCp: 0 });
  assert.notEqual(normalizeFenKey(fen), normalizeFenKey(fen.replace(' b ', ' w ')));
});

test('fallback scans custom starts and flushes finished records when stopped', async () => {
  const controller = new AbortController();
  const saved: ExerciseRecord[] = [];
  await assert.rejects(harvest([setup(fen), annotated].join('\n\n'), DEFAULT_MINER_OPTIONS,
    engine, new Set(), controller.signal, async rows => saved.push(...rows),
    text => { if (text.startsWith('Game 2 of')) controller.abort(); }), { name: 'AbortError' });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].fen, fen);
});
