import test from 'node:test';
import assert from 'node:assert/strict';
import { rankEmergentCandidates, scoreEmergentMotifs, scoreMotifsWithPunishment, trajectory, rivalsFromEngineLines } from '../src/lib/analysis/motifs';
import { whiteWinPercent } from '../src/lib/winPercent';

// Best line reaches a protected knight on d5 at ply 5; the primary negative never does.
const FEN = '4k3/pp4pp/8/8/2P5/2N5/PP3PPP/4K3 w - - 0 1';
const BEST = ['h2h3', 'h7h6', 'g2g3', 'g7g6', 'c3d5'];
const ALT = ['h2h3', 'h7h6', 'g2g3', 'g7g6', 'c4c5'];
const best = trajectory(FEN, BEST, 8);
const alt = trajectory(FEN, ALT, 8);
const ids = (r: ReturnType<typeof rankEmergentCandidates>) => r.map(m => m.id);
const wide = {};
const noExcl = new Set<string>();

// A rival that also reaches Nd5 (so it shows every motif the best line shows).
const sameIdea = (deficit: number) => ({ trajectory: trajectory(FEN, BEST, 8), deficit });
// A rival that never does.
const differentIdea = (deficit: number) => ({ trajectory: trajectory(FEN, ALT, 8), deficit });

test('emergent: a clearly worse rival that shows the same motif vetoes it', () => {
  const baseline = rankEmergentCandidates(best, alt, 'all', noExcl, [], wide);
  assert.ok(baseline.length > 0 && ids(baseline).includes('knight-outpost'));
  const vetoed = rankEmergentCandidates(best, alt, 'all', noExcl, [sameIdea(12)], wide);
  assert.equal(vetoed.length, 0, 'every Nd5 idea also appears in a 12-point-worse line, so none is isolated');
  const tolerated = rankEmergentCandidates(best, alt, 'all', noExcl, [sameIdea(8)], wide);
  assert.ok(ids(tolerated).includes('knight-outpost'), 'an 8-point-worse line only discounts: the default veto is 10');
});

test('emergent: rivals that are near-equal to the best line are ignored', () => {
  const r = rankEmergentCandidates(best, alt, 'all', noExcl, [sameIdea(2)], wide);
  assert.ok(ids(r).includes('knight-outpost'));
  assert.equal(r[0].rivalsChecked, 1, 'the 1-point rival is not counted');
});

test('emergent: a mildly worse rival with the motif discounts, but does not veto', () => {
  const clean = rankEmergentCandidates(best, alt, 'all', noExcl, [differentIdea(10)], wide).find(m => m.id === 'knight-outpost')!;
  const mild = rankEmergentCandidates(best, alt, 'all', noExcl, [sameIdea(5)], wide).find(m => m.id === 'knight-outpost')!;
  assert.ok(clean && mild);
  assert.equal(clean.isolation, 1);
  assert.ok(mild.isolation! < 1 && mild.isolation! > 0.5);
  assert.ok(mild.fit < clean.fit);
  assert.equal(mild.rivalsChecked, 2);
});

test('emergent: absence from every weaker rival keeps full isolation and records the count', () => {
  const r = rankEmergentCandidates(best, alt, 'all', noExcl, [differentIdea(6), differentIdea(12)], wide);
  const o = r.find(m => m.id === 'knight-outpost')!;
  assert.equal(o.isolation, 1);
  assert.equal(o.rivalsChecked, 3);
});

test('emergent: default settings keep at most two, strictly ordered, de-duplicated motifs', () => {
  const r = scoreEmergentMotifs(best, alt);
  assert.ok(r.length >= 1 && r.length <= 2);
  for (let i = 1; i < r.length; i++) assert.ok(r[i - 1].fit >= r[i].fit - 1e-9);
  const families = new Map<string, number>();
  for (const m of r) families.set(m.family, (families.get(m.family) ?? 0) + 1);
  for (const n of families.values()) assert.ok(n <= 2);
});

test('emergent: scoreMotifsWithPunishment forwards rivals and can skip the emergent pass entirely', () => {
  const withVeto = scoreMotifsWithPunishment(best, alt, 'all', { rivals: [sameIdea(12)] });
  assert.equal(withVeto.emergentMotifs.length, 0);
  const skipped = scoreMotifsWithPunishment(best, alt, 'all', { emergent: false });
  assert.deepEqual(skipped.emergentMotifs, []);
});

test('rivalsFromEngineLines: skips listed first moves, dedupes, measures win% deficit, drops illegal lines', () => {
  const line = (pv: string[], cp: number) => ({ pv, moverWin: whiteWinPercent(cp) });
  const lines = [
    line(BEST, 80), // best: skipped
    line(ALT, 20), // primary negative: skipped
    line(['a2a3', 'a7a6'], -150),
    line(['a2a3', 'b7b6'], -150), // duplicate first move: skipped
    line(['zz99'], 0), // illegal: dropped
  ];
  const out = rivalsFromEngineLines(FEN, lines, 70, [BEST[0], ALT[0]], 8);
  // BEST and ALT share first move h2h3, so both are skipped by the first-move list.
  assert.equal(out.length, 1);
  assert.ok(out[0].deficit > 0);
  assert.equal(out[0].trajectory.states[0].move.lan, 'a2a3');
});
