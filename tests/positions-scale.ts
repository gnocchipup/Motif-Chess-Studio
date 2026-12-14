/** Standalone storage benchmark. Run with node --import tsx tests/positions-scale.ts [count] [output.sqlite]. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { ExerciseSqliteStore, DEFAULT_EXERCISE_FILTER } from '../src/lib/analysis/exerciseDb';
import { normalizeFenKey, summarizePiecePresence } from '../src/lib/analysis/pgnMiner';
import type { ExerciseRecord } from '../src/lib/analysis/exercises';
import { PAGE_SIZE } from '../src/lib/analysis/positionFilters';

const count = Number(process.argv[2] ?? 100000);
assert.ok(Number.isInteger(count) && count >= 100 && count <= 131072);
const db = new ExerciseSqliteStore({ persist: false });
await db.init();

// Vary 17 squares to generate distinct position keys. Synthetic annotations
// exercise the storage format only and are not intended for chess practice.
function sample(i: number): ExerciseRecord {
  const rank = (bits: number) => bits.toString(2).padStart(8, '0').replaceAll('1','P').replace(/0+/g, zeros => String(zeros.length));
  const fen = '4k3/8/' + rank(i & 255) + '/' + rank((i >> 8) & 255) + '/8/' + (i >= 65536 ? 'P7' : '8') + '/8/4K3 w - - 0 1';
  const pieces = summarizePiecePresence(fen);
  const motifs = Array.from({ length: 3 }, (_, j) => ({
    id: 'm' + ((i+j) % 100), label: 'Idea ' + ((i+j) % 100), family: 'King Safety & Attack' as const,
    fit: 1, posSupport: 1, negSupport: 0, description: 'Synthetic exercise. '.repeat(10),
    evidence: { ply: 1, move: 'Kd1', piece: 'k' as const, square: 'd1' as const, detail: 'Sample. '.repeat(20) },
  }));
  return { fen, fenKey: normalizeFenKey(fen), mover: 'w', evalPawns: 0, evalCp: 0, evalAfterPawns: -2,
    evalSwing: 2, winBefore: 50, winAfter: 32, winDrop: 18, classification: 'blunder',
    pieces, materialDiff: pieces.materialDiff, moverMaterial: pieces.moverMaterial, oppMaterial: 0,
    bestMoveSan: 'Kd1', bestMoveUci: 'e1d1', bestPvUci: ['e1d1'], bestPvSan: '1. Kd1',
    playedMoveSan: 'Kf1', playedMoveUci: 'e1f1', playedPvUci: ['e1f1'],
    motifs, emergentMotifs: motifs.slice(0, 1), punishmentMotifs: motifs.slice(1),
    motifIds: motifs.map(m => m.id), motifLabels: motifs.map(m => m.label),
    white: 'Player ' + i, black: 'Opponent', ply: 1, moveNumber: 1, createdAt: new Date().toISOString() };
}

console.time('Generate and insert');
for (let start = 0; start < count; start += 500) {
  const batch = Array.from({ length: Math.min(500, count - start) }, (_, i) => sample(start + i));
  await db.appendExercises(batch);
}
console.timeEnd('Generate and insert');
assert.equal(db.count(), count);
for (const sort of ['best','recent','random'] as const) {
  const filter = { ...DEFAULT_EXERCISE_FILTER, sort };
  console.time(sort);
  const first = db.page(filter, 0);
  const last = db.page(filter, count);
  console.timeEnd(sort);
  assert.equal(first.rows.length, PAGE_SIZE);
  assert.equal(last.start + last.rows.length, count);
  assert.ok(last.rows.every(r => !first.rows.some(other => r.id === other.id)));
  assert.deepEqual(db.page(filter, 0).rows, first.rows);
}
const filter = { ...DEFAULT_EXERCISE_FILTER, selectedMotifs: [{ id: 'm1', active: true, label: 'Idea 1' }] };
const filtered = db.page(filter, 0);
assert.ok(filtered.count > 0 && filtered.count < count);
assert.equal((await db.exportFens(filter).text()).trim().split('\n').length, filtered.count);
assert.ok(db.getExercise(filtered.rows[0].id).motifIds.includes('m1'));
if (process.argv[3]) writeFileSync(process.argv[3], db.exportSqliteBytes(), { flag: 'wx' });
console.log(count, 'positions verified');
db.dispose();
