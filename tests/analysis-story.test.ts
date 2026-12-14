import test from 'node:test';
import assert from 'node:assert/strict';
import { MOTIF_BASIS } from '../src/lib/analysis/motifs';
import { readGame } from '../src/lib/analysis/review';
import { storyInput } from '../src/lib/analysis/storyAdapter';
import {
  DEFAULT_STORY_OPTIONS,
  assembleStory,
  buildThreads,
  clusterThemes,
  computeFrames,
  moveLabel,
  storyOptionsFor,
  type StoryFrame,
} from '../src/lib/analysis/story';

const ID = MOTIF_BASIS[0].id;
const ID2 = MOTIF_BASIS[1].id;

/** White moves on odd plies, Black on even plies. `hits` lists the own-move indices (0-based) where the motif is active. */
function frames(side: 'w' | 'b', motif: string, ownIdx: number[], total = 14): StoryFrame[] {
  const out: StoryFrame[] = [];
  for (let ply = 1; ply <= total; ply++) {
    const s = ply % 2 === 1 ? 'w' : 'b';
    const k = s === 'w' ? (ply - 1) / 2 : (ply - 2) / 2;
    const hits: StoryFrame['hits'] = {};
    if (s === side && ownIdx.includes(k)) hits[motif] = { square: 'd5', detail: 'test', move: 'Nd5' };
    out.push({ ply, side: s, hits });
  }
  return out;
}

test('threads: persistence and gap tolerance', () => {
  const opts = { ...DEFAULT_STORY_OPTIONS, minSamples: 3, gapTolerance: 1 };
  assert.equal(buildThreads(frames('w', ID, [0, 1, 2]), opts).length, 1);
  assert.equal(buildThreads(frames('w', ID, [0, 1]), opts).length, 0, 'two samples are not a thread');
  // One skipped own move is tolerated and stays a single thread...
  const gapped = buildThreads(frames('w', ID, [0, 1, 3, 4]), opts);
  assert.equal(gapped.length, 1);
  assert.deepEqual(gapped[0].plies, [1, 3, 7, 9]);
  // ...but two skipped moves break it into two short (discarded) pieces.
  assert.equal(buildThreads(frames('w', ID, [0, 1, 4, 5]), opts).length, 0);
  assert.equal(buildThreads(frames('b', ID, [0, 1, 2]), opts)[0].side, 'b');
});

test('themes: same square + overlapping time merge; opposite sides never do', () => {
  const opts = DEFAULT_STORY_OPTIONS;
  const a = frames('w', ID, [0, 1, 2, 3]);
  const b = frames('w', ID2, [0, 1, 2, 3]);
  const merged = a.map((f, i) => ({ ...f, hits: { ...f.hits, ...b[i].hits } }));
  const mergedThemes = clusterThemes(buildThreads(merged, opts), opts);
  assert.equal(mergedThemes.length, 1);
  assert.equal(mergedThemes[0].members.length, 2);

  const other = frames('b', ID2, [0, 1, 2, 3]);
  const both = a.map((f, i) => ({ ...f, hits: { ...f.hits, ...other[i].hits } }));
  assert.equal(clusterThemes(buildThreads(both, opts), opts).length, 2);
});

test('moveLabel marks side and quality', () => {
  assert.equal(moveLabel({ moveNumber: 1, color: 'w', san: 'e4', classification: 'good' }), '1.e4');
  assert.equal(moveLabel({ moveNumber: 15, color: 'b', san: 'Kd7', classification: 'blunder' }), '15...Kd7??');
});

const source = readGame('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7 11. c4 c6 12. Nc3 Qc7 13. Be3 Bb7 14. Rc1 Rac8 15. a3 Qb8 *');
const grades = source.moves.map((_, i) => ({
  ply: i + 1, winBeforeMover: 50, winWhiteAfter: i === 13 ? 85 : 50,
  winDrop: i === 13 ? 35 : 0, classification: i === 13 ? 'blunder' as const : 'good' as const, bestSan: 'O-O',
}));
const analyzed = storyInput(source, grades);

test('story: chapters are contiguous, ordered and cover the whole game', () => {
  const story = assembleStory(analyzed, computeFrames(analyzed), storyOptionsFor('balanced'));
  assert.ok(story.chapters.length >= 2);
  assert.equal(story.chapters[0].startPly, 1);
  assert.equal(story.chapters[story.chapters.length - 1].endPly, analyzed.moves.length);
  story.chapters.forEach((c, i) => {
    assert.equal(c.index, i + 1);
    assert.ok(c.endPly >= c.startPly);
    if (i > 0) assert.equal(c.startPly, story.chapters[i - 1].endPly + 1);
    assert.ok(c.title.length > 0 && c.blurb.length > 0);
  });
  assert.equal(story.chapters[0].startReason, 'opening');
  assert.ok(story.evalSeries && story.evalSeries.length === analyzed.moves.length);
});

test('story: deterministic, and detail level changes the number of chapters monotonically', () => {
  const f = computeFrames(analyzed);
  const a = JSON.stringify(assembleStory(analyzed, f, storyOptionsFor('balanced')));
  const b = JSON.stringify(assembleStory(analyzed, computeFrames(analyzed), storyOptionsFor('balanced')));
  assert.equal(a, b);
  const n = (d: 'fewer' | 'balanced' | 'more') => assembleStory(analyzed, f, storyOptionsFor(d)).chapters.length;
  assert.ok(n('fewer') <= n('balanced') && n('balanced') <= n('more'));
});

test('story: a big evaluation swing forces a boundary right after it', () => {
  const f = computeFrames(analyzed);
  const swing = analyzed.moves.filter(m => m.grade && m.grade.winDrop >= 20);
  assert.ok(swing.length > 0, 'fixture has big swings');
  const story = assembleStory(analyzed, f, { ...storyOptionsFor('more'), swingBoundary: 20 });
  const starts = new Set(story.chapters.map(c => c.startPly));
  assert.ok(swing.some(m => starts.has(m.ply + 1)), 'some chapter starts right after a big swing');
});

test('story: works for reader-mode games without engine data', () => {
  const pgn = '[White "A"]\n[Black "B"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7 *';
  const game = storyInput(readGame(pgn));
  const story = assembleStory(game, computeFrames(game), storyOptionsFor('balanced'));
  assert.equal(story.evalSeries, null);
  assert.ok(story.chapters.length >= 1);
  assert.equal(story.chapters[0].winStart, null);
  assert.ok(story.chapters.every(c => c.moments.every(m => m.kind !== 'turning-point')));
});

test('partial analysis keeps unscored moves out of the curve and chapter end', () => {
  const input = storyInput(source, grades.slice(0, 2));
  const full = computeFrames(input);
  assert.deepEqual(full, [...computeFrames(input, undefined, 0, 6), ...computeFrames(input, undefined, 6)]);
  const story = assembleStory(input, full, DEFAULT_STORY_OPTIONS);
  assert.deepEqual(story.evalSeries, [{ ply: 1, white: 50 }, { ply: 2, white: 50 }]);
  assert.equal(story.chapters[0].winEnd, null);
});

test('Black to move from a custom position keeps move numbers and White perspective', () => {
  const game = readGame('[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4Q3/4K3 b - - 0 27"]\n\n27... Kd7 28. Qb5+ *');
  const input = storyInput(game, [{ ...grades[0], winBeforeMover: 20, winWhiteAfter: 85 }]);
  assert.equal(moveLabel(input.moves[0]), '27...Kd7');
  assert.equal(moveLabel(input.moves[1]), '28.Qb5+');
  const story = assembleStory(input, computeFrames(input), DEFAULT_STORY_OPTIONS);
  assert.equal(story.chapters[0].winStart, 80);
  assert.equal(story.evalSeries?.[0].white, 85);
  assert.match(story.chapters[0].subtitle, /27–28/);
});
