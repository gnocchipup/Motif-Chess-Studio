/**
 * BinProp v2 move model — port fidelity and behaviour.
 *
 * Engine-free on purpose: every check here runs on synthetic candidates, so the suite proves the model,
 * the gate and the sampler without Stockfish. Real-engine numbers live in `test-artifacts/v2-probe.ts`.
 */
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { playGame } from '../src/lib/arena';
import { decideBotMove, uci } from '../src/lib/bot';
import { normalizeBot } from '../src/lib/storage';
import { DEFAULT_TUNING, NEW_V2_WIN_SEEN, type BotProfile, type ParsedGame } from '../src/lib/types';
import type { ScoredLine } from '../src/lib/engine';
import { normalizeV2Model, type V2Model } from '../src/lib/modelV2/persisted';
import {
  contextMultiplier, effectiveMissRate, fitMissRates, hiddenMotifIndices, keepProbability, missRateFor, shrinkRate,
} from '../src/lib/modelV2/blindness';
import { DEFAULT_V2_CALIBRATION, histDistance, lossOf, lossesFor, severity, winPercentOf } from '../src/lib/modelV2/calibration';
import { buildDataset, buildRows, winChance } from '../src/lib/modelV2/features';
import { applyGate, resolveGateConfig } from '../src/lib/modelV2/gate';
import {
  mateDistance, makeLayout, nonPawnMaterialPoints, phaseValue, progressPenalty, type V2FeatureConfig,
} from '../src/lib/modelV2/layout';
import {
  DEFAULT_LAM, crossValidate, evaluateModel, fitModel, foldsOf, lambdaVector, rankCandidates, takeSamples,
} from '../src/lib/modelV2/model';
import { MOTIF_IDS, MOTIF_LABELS, bitsFromBoard } from '../src/lib/modelV2/motifBits';
import { MOTIFS } from '../src/lib/motifs';
import { fitV2Model, gameKeyOf, heldOutAgreementRows } from '../src/lib/modelV2/fit';
import { COVERAGE_MASSES, agreementStats, coverageOf, playedAgreement } from '../src/lib/modelV2/agreement';
import { evalLabelOf, REPORT_GATE_DRAWS, inspectCandidates, inspectV2Position } from '../src/lib/modelV2/inspect';
import { createPlayAnalyser, conversionOn, drawConversion, gateConfigFor, toModelLine, V2_MIN_BUDGET_MS, winLabel, winTargetOf } from '../src/lib/modelV2/play';
import { applyMaterialDebt, bandFor, captureValue, materialError, materialLabel, materialProfile, materialWinLoss, parityOfFen, WIN_THRESHOLD, type MaterialProfile } from '../src/lib/modelV2/material';
import { analyseCandidates } from '../src/lib/modelV2/pipeline';
import { SHARED_BOT_FORMAT, SHARED_BOT_VERSION, readSharedBotFile, sharedBotFile } from '../src/lib/modelV2/share';
import { liveCandidateView, withHeroLine } from '../src/lib/modelV2/normalize';
import { normalizeSubset, sampleIndex, temperedSubset, temperatureOf } from '../src/lib/modelV2/sampling';
import { simulateMoves, type SimPosition } from '../src/lib/modelV2/simulate';
import { hashStr, mulberry32, motifBitOn, type V2Analyzed, type V2Cand } from '../src/lib/modelV2/types';

const LAYOUT = makeLayout(MOTIF_IDS, MOTIF_LABELS);
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const MID_FEN = 'r1bq1rk1/ppp2ppp/2n2n2/3p4/3P4/2NBPN2/PPP2PPP/R1BQK2R w KQ - 0 7';
const END_FEN = '8/8/8/3k4/8/8/3KR3/8 w - - 0 1';

const cand = (uci: string, cp: number, rank: number, bitsA = 0, bitsB = 0, extra: Partial<V2Cand> = {}): V2Cand =>
  ({ uci, cp, rank, pv: [uci], depth: 12, bitsA, bitsB, ...extra });

function sample(over: Partial<V2Analyzed> & { cands: V2Cand[]; heroIdx: number }): V2Analyzed {
  return {
    id: 's', gameId: 'g', ply: 30, moveNo: 20, color: 'w', fen: MID_FEN,
    uci: '', san: '', prevUci: '', prevHeroUci: '', timeClass: 'blitz', legalCount: over.cands.length,
    ...over,
  };
}

/** Small deterministic RNG so every stochastic assertion is reproducible. */
const rnd = mulberry32(20261205);

// ---- layout: our 36 motifs, the artifact's column order -------------------------------------------
assert.equal(MOTIF_IDS.length, 36, 'the app ships 36 BinProp motifs');
assert.equal(LAYOUT.nMotifs, 36);
assert.equal(LAYOUT.baseF, 146, 'baseF = 49 SF+trajectory + 19 move-type + 36 + 36 motifs + 6 context');
assert.equal(LAYOUT.offMove, 49);
assert.equal(LAYOUT.offA, 68);
assert.equal(LAYOUT.offB, 104);
assert.equal(LAYOUT.offCtx, 140);
assert.equal(LAYOUT.offProgress, 286, 'one phase slope per SF / move / motif column');
assert.equal(LAYOUT.offOutMpv, 287);
assert.equal(LAYOUT.F, 288, 'F = 144 + 4n; n = 36');
assert.equal(LAYOUT.names[LAYOUT.baseF], `${LAYOUT.names[0]} × phase`);
assert.equal(LAYOUT.names[LAYOUT.offProgress - 1], `${LAYOUT.names[LAYOUT.offB + LAYOUT.nMotifs - 1]} × phase`);
assert.equal(LAYOUT.names[LAYOUT.offProgress], 'slower mate than best (moves/3, cap 2)');
assert.equal(LAYOUT.group[0], 0);
assert.equal(LAYOUT.group[LAYOUT.offMove], 1);
assert.equal(LAYOUT.group[LAYOUT.offA], 2);
assert.equal(LAYOUT.group[LAYOUT.offB], 3);
assert.equal(LAYOUT.group[LAYOUT.offCtx], 4);
assert.equal(LAYOUT.group[LAYOUT.baseF], 5);
assert.equal(LAYOUT.group[LAYOUT.offProgress], 6);
assert.equal(LAYOUT.group[LAYOUT.offOutMpv], 0, 'out-of-MultiPV belongs to the SF group');

// ---- phase / mate-progress helpers ---------------------------------------------------------------
assert.equal(nonPawnMaterialPoints(START_FEN), 24);
assert.equal(phaseValue(START_FEN), 0.5);
assert.equal(nonPawnMaterialPoints(END_FEN), 2, 'a rook is two points of non-pawn material in the 4/2/1 scale');
assert.equal(phaseValue(END_FEN), 2 / 24 - 0.5);
assert.equal(nonPawnMaterialPoints('8/8/8/3k4/8/8/3KQR2/8 w - - 0 1'), 6, 'Q + R = 4 + 2');
assert.equal(mateDistance(2950), 5);
assert.equal(mateDistance(-2950), -5);
assert.equal(mateDistance(120), 0);
assert.equal(progressPenalty(2960, 2960), 0);
assert.equal(progressPenalty(2960, 2930), 1);
assert.equal(progressPenalty(2960, 100), 2);
assert.equal(Math.abs(progressPenalty(-2950, -2930) - 2 / 3) < 1e-9, true);
assert.equal(progressPenalty(-2950, 50), 0);
assert.equal(progressPenalty(120, 20), 0);

// ---- win% scale matches the app's Lichess curve --------------------------------------------------
assert.equal(lossOf(0, 0), 0);
assert.ok(Math.abs(lossOf(0, -100) - (winChance(0) - winChance(-100)) * 50) < 1e-9);
assert.ok(lossOf(0, -100) > 8 && lossOf(0, -100) < 10, '100 cp near equality is about 9 win% of the Lichess curve');
assert.equal(lossOf(0, 50), 0, 'a better-than-best score never counts as a loss');

// ---- every floor is relative to the best line's win%, never absolute win% -------------------------
{
  // The reported example: best line 45 % win, a 20 % floor, so anything under 25 % win is gated.
  const bestCp = -54.5;   // ~45.0 % win for the mover
  const edgeCp = -298.3;  // ~25.0 % win
  assert.ok(Math.abs(winPercentOf(bestCp) - 45) < 0.2, `the best line is ~45 % win (${winPercentOf(bestCp).toFixed(1)})`);
  assert.ok(Math.abs(winPercentOf(edgeCp) - 25) < 0.2, `the edge is ~25 % win (${winPercentOf(edgeCp).toFixed(1)})`);
  const edgePair = [cand('a1a2', bestCp, 1), cand('b1b2', edgeCp, 2)];
  const edgeLoss = lossesFor(edgePair)[1];
  assert.ok(Math.abs(edgeLoss - 20) < 0.2, `so its loss is ~20 win% (${edgeLoss.toFixed(1)})`);
  const strict = { leak: 0, blunderLevel: 0, missMode: 'max' as const };
  // Both gates share the same inclusive boundary: the floor is the most a move may give up.
  assert.equal(applyGate(edgePair, { ...strict, floor: edgeLoss }, {}, {}, mulberry32(1)).kept.length, 2, 'exactly at the floor is inside it');
  assert.equal(applyGate(edgePair, { ...strict, floor: edgeLoss - 0.01 }, {}, {}, mulberry32(1)).kept.length, 1, 'a hair worse and the floor gates it');
  const materialProfileAt = { root: 0, at: [], endPly: 12, end: -100, debt: 0, base: 0, deficit: 100, winLoss: 9.5, gain: 0, gainPly: null, band: 4 as const, short: false };
  assert.equal(materialError(materialProfileAt, { floor: edgeLoss, gate: { 4: 1, 8: 1, 12: 1 } }, edgeLoss), null, 'exactly at the floor is not a material error');
  assert.equal(materialError(materialProfileAt, { floor: edgeLoss - 0.01, gate: { 4: 1, 8: 1, 12: 1 } }, edgeLoss)?.band, 4, 'a hair worse is');
}

// ---- sparse rows: phase mirroring, progress, out-of-MPV, trajectory ------------------------------
const root = { fen: MID_FEN, color: 'w' as const, prevUci: '', prevHeroUci: '' };
const rowsCands = [cand('a1a2', 50, 1), cand('h1h8', 40, 2, 0b1, 0b11)];
const cfgOff: V2FeatureConfig = { sf: true, traj: false, move: true, motifA: true, motifB: true, ctx: false, phase: false };
const cfgOn: V2FeatureConfig = { ...cfgOff, phase: true };
const rowsOff = buildRows(root, rowsCands, LAYOUT, cfgOff);
const rowsOn = buildRows(root, rowsCands, LAYOUT, cfgOn);
assert.ok(Math.max(...rowsOff.cols) < LAYOUT.baseF, 'phase off: no column beyond the legacy block');
{
  const z = phaseValue(MID_FEN);
  assert.ok(z > 0.4 && z <= 0.5, 'a heavy-piece middlegame sits near the top of the phase axis');
  for (let row = 0; row < rowsCands.length; row++) {
    const merged = new Map<number, number>();
    for (let entry = rowsOn.ptr[row]; entry < rowsOn.ptr[row + 1]; entry++) {
      merged.set(rowsOn.cols[entry], (merged.get(rowsOn.cols[entry]) ?? 0) + rowsOn.vals[entry]);
    }
    for (let entry = rowsOff.ptr[row]; entry < rowsOff.ptr[row + 1]; entry++) {
      const column = rowsOff.cols[entry];
      const value = rowsOff.vals[entry];
      assert.ok(Math.abs((merged.get(column) ?? 0) - value) < 1e-9, 'phase on keeps every legacy feature');
      assert.ok(Math.abs((merged.get(column + LAYOUT.baseF) ?? 0) - value * z) < 1e-6, 'and mirrors it as value × phase');
    }
  }
}
{
  // The motif snapshots land in their own groups: after-move bits in motifA, end-of-PV bits in motifB.
  const valueOf = (rows: ReturnType<typeof buildRows>, row: number, column: number) => {
    for (let entry = rows.ptr[row]; entry < rows.ptr[row + 1]; entry++) if (rows.cols[entry] === column) return rows.vals[entry];
    return 0;
  };
  assert.equal(valueOf(rowsOff, 0, LAYOUT.offA), 0);
  assert.equal(valueOf(rowsOff, 1, LAYOUT.offA), 1, 'bit 0 is on right after the move');
  assert.equal(valueOf(rowsOff, 1, LAYOUT.offA + 1), 0);
  assert.equal(valueOf(rowsOff, 1, LAYOUT.offB), 1);
  assert.equal(valueOf(rowsOff, 1, LAYOUT.offB + 1), 1, 'two motifs at the end of the PV');

  const mateCands = [cand('a1a2', 2960, 1), cand('h1h8', 2930, 2), cand('b1b2', 50, 3)];
  const progressRows = buildRows(root, mateCands, LAYOUT, { ...cfgOff, progress: true });
  assert.equal(valueOf(progressRows, 0, LAYOUT.offProgress), 0, 'fastest mate carries no progress penalty');
  assert.equal(valueOf(progressRows, 1, LAYOUT.offProgress), 1);
  assert.equal(valueOf(progressRows, 2, LAYOUT.offProgress), 2);
  assert.ok(!buildRows(root, mateCands, LAYOUT, cfgOff).cols.includes(LAYOUT.offProgress), 'progress off: column not emitted');

  const offListRows = buildRows(root, [cand('a1a2', 50, 0), cand('h1h8', 40, 2)], LAYOUT, cfgOff);
  assert.equal(valueOf(offListRows, 0, LAYOUT.offOutMpv), 1, 'rank 0 carries the out-of-MultiPV flag');
  assert.equal(valueOf(offListRows, 1, LAYOUT.offOutMpv), 0);

  // Trajectory: a listed depth records rank + loss; a depth with no data reads as "not listed" (loss 4).
  const shCand = cand('a1a2', 50, 1, 0, 0, { sh: [1, 0, 3, 20] });
  const trajRows = buildRows(root, [shCand, cand('h1h8', 40, 2)], LAYOUT, { ...cfgOff, traj: true });
  const traj = LAYOUT.offSf + 16; // the trajectory block starts right after the 16 base SF columns
  assert.equal(valueOf(trajRows, 0, traj + 0), 1, 'top-1 at depth 1');
  assert.equal(valueOf(trajRows, 0, traj + 3 + 1), 1, 'top-3 at depth 2');
  assert.ok(Math.abs(valueOf(trajRows, 0, traj + 3 + 2) - 0.2) < 1e-9, 'loss at depth 2 is 20 cp / 100');
  assert.equal(valueOf(trajRows, 0, traj + 6 + 2), 4, 'depth 3 has no data -> "not listed" loss 4');
  assert.equal(valueOf(trajRows, 1, traj + 2), 4, 'a candidate without trajectory data is "not listed" too');
}

// ---- blindness: hidden motifs, shrinkage, rate combination, context ------------------------------
assert.deepEqual(hiddenMotifIndices({ bitsA: 0b0001, bitsB: 0b0011 }, 4), [1], 'hidden = on in B, off in A');
assert.deepEqual(hiddenMotifIndices({ bitsA: 0b0011, bitsB: 0b0011 }, 4), [], 'no hidden motif when the bits agree');
assert.deepEqual(hiddenMotifIndices({ bitsA: 0, bitsB: 0 }, 4), []);
assert.ok(Math.abs(shrinkRate(0, 0, 0.2) - 0.2) < 1e-12, 'zero trials shrink fully to the global rate');
assert.ok(Math.abs(shrinkRate(1, 1, 0.1) - 3 / 21) < 1e-12, 'one trial out of one is pulled toward global');
assert.ok(shrinkRate(1, 1, 0.1) < 0.5, 'shrinkage tames a 100% raw rate');
assert.ok(Math.abs(shrinkRate(900, 1000, 0.1) - 0.9) < 0.02, 'large samples stay close to the raw rate');

const missSource = { missRates: [0.1, 0.4, 0.05, 0.2], missGlobal: 0.05, useMotifs: true };
assert.equal(missRateFor([0], missSource, 'max'), 0.1);
assert.equal(missRateFor([0, 1], missSource, 'max'), 0.4, 'max mode takes the largest hidden rate');
assert.ok(Math.abs(missRateFor([0, 1], missSource, 'noisyOr') - (1 - 0.9 * 0.6)) < 1e-12);
assert.equal(missRateFor([], missSource, 'max'), 0.05, 'no hidden motif falls back to the global rate');
assert.equal(missRateFor([0], { ...missSource, useMotifs: false }, 'max'), 0.05);
const kctx = { nClose: 1, bestCp: 0 };
assert.equal(effectiveMissRate(0.4, kctx, 0), 0, 'blunderLevel 0 never misses');
assert.equal(keepProbability(0.01, 0.001, kctx, 1, true), 1, 'calibrated keep: the model already avoids it more');
assert.ok(Math.abs(keepProbability(0.01, 0.1, kctx, 1, true) - 0.1) < 1e-12, 'calibrated keep = play rate / model prob');
assert.ok(Math.abs(keepProbability(0.01, 0.1, kctx, 1, false) - 0.01) < 1e-12, 'literal keep = the scaled rate itself');
assert.equal(keepProbability(0.4, 0.01, kctx, 0, true), 0);
const calmMultiplier = contextMultiplier({ nClose: 1, bestCp: 0, clock: 120 });
const rushedMultiplier = contextMultiplier({ nClose: 8, bestCp: 600, clock: 3 });
assert.ok(rushedMultiplier > calmMultiplier && rushedMultiplier <= 2 && calmMultiplier >= 0.5);

{
  const missSample = (heroIdx: number, gameId: string): V2Analyzed => sample({
    gameId, heroIdx, cands: [cand('good', 100, 1), cand('bad', -500, 2, 0, 1)],
  });
  const fit = fitMissRates([missSample(1, 'g1'), missSample(0, 'g1'), missSample(0, 'g2'), missSample(0, 'g2')], { floor: 20, nMotifs: 2 });
  assert.equal(fit.missRates.length, 2);
  assert.ok(Math.abs(fit.missGlobal - 0.25) < 1e-12, 'global rate = bad-candidate plays / bad-candidate trials');
  assert.ok(Math.abs(fit.missRates[0] - (1 + 20 * 0.25) / 24) < 1e-12, 'motif rate is shrunk toward global');
  assert.deepEqual(fit.missCounts[0], [4, 1]);
}

// ---- the gate -----------------------------------------------------------------------------------
const gateCands = [cand('a1a2', 100, 1), cand('b1b2', 95, 2), cand('c1c2', 40, 3), cand('d1d2', -200, 4), cand('e1e2', -900, 5)];
const gateCfg = { floor: 20, leak: 0, blunderLevel: 0, missMode: 'max' as const };
const gated = applyGate(gateCands, gateCfg, {}, {}, mulberry32(1));
assert.ok(gated.kept.includes(0), 'floor=20 keeps the best candidate');
assert.ok(gated.kept.includes(1), 'a candidate inside the floor survives');
assert.ok(!gated.kept.includes(3) && !gated.kept.includes(4), 'candidates past the floor are removed');
assert.ok(gated.removed.every((decision) => decision.reason === 'floor'), 'blunderLevel 0 labels removals "floor"');
assert.equal(applyGate([cand('x', 0, 1), cand('y', -3000, 2)], { ...gateCfg, floor: 0 }, {}, {}, mulberry32(2)).kept.length, 1, 'a pathological floor still keeps the best move');
assert.equal(applyGate(gateCands, { ...gateCfg, leak: 1 }, {}, {}, mulberry32(3)).kept.length, gateCands.length, 'leak=1 lets every bad candidate through');
{
  // Discovered extras are cheap heuristic additions: they may only be played when the engine agrees.
  const discovered = applyGate(
    [cand('a1a2', 100, 1), cand('z9z9', -500, 0, 0, 0, { discovered: true })],
    { floor: 20, leak: 1, blunderLevel: 2, missMode: 'max' }, { missGlobal: 1, useMotifs: false }, {}, mulberry32(4),
  );
  assert.equal(discovered.kept.length, 1);
  assert.equal(discovered.removed[0].reason, 'floor');
}
// ---- material banding: where in the line the material bill comes due -------------------------------
assert.equal(parityOfFen(START_FEN), 0);
assert.equal(parityOfFen('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1'), 100, 'one pawn is 100 cp');
assert.deepEqual([1, 4, 5, 8, 9, 12].map((ply) => bandFor(ply)), [4, 4, 8, 8, 12, 12], 'bands: ≤4, ≤8, ≤12');
const bands = { 4: 1, 8: 0.8, 12: 0.6 } as const;
{
  // A queen takes a pawn on ply 2: the deficit appears inside the first band.
  const fen = '4k3/8/8/8/3q4/8/4P3/4K3 w - - 0 1';
  const profile = materialProfile(fen, ['e2e3', 'd4e3'], 'w')!;
  assert.equal(profile.root, -800, 'White starts a queen down');
  assert.equal(profile.end, -900, 'and is a pawn down at the end of the line');
  assert.equal(profile.deficit, 100);
  assert.equal(profile.band, 4, 'below the root at ply 2 -> band 4');
  assert.ok(Math.abs(profile.winLoss - materialWinLoss(100)) < 1e-9);
  assert.ok(profile.winLoss > 9 && profile.winLoss < 10, '100 cp is ~9.5 win% on the Lichess curve');
  assert.equal(materialError(profile, { floor: 5, gate: bands }, 20)?.band, 4, 'a 20 % error that ends a pawn down is a material error');
  assert.equal(materialError(profile, { floor: 5, gate: bands }, 4.9), null, 'the same line under the floor is not one');
  assert.equal(
    materialError(profile, { floor: 12, gate: bands }, 6), null,
    'the floor is the move\'s win% error, not what its material is worth from an even board (reported: Rxb4 -6 % win, -2 material, 12 % floor)',
  );
  assert.equal(materialError(profile, { floor: 0, gate: bands }, 20), null, 'floor 0 = off');
}
{
  // Same loss, but the bill comes due at ply 6: the deeper band is the one that may let it through.
  const profile = materialProfile(
    'r3k3/8/8/8/2N5/8/8/4K2R w - - 0 1',
    ['h1h2', 'a8b8', 'h2h3', 'b8c8', 'h3h4', 'c8c4'], 'w',
  )!;
  assert.equal(profile.at[0].parity, 300, 'the knight is +3 at the root and the shuffle changes nothing');
  assert.equal(profile.end, 0);
  assert.equal(profile.band, 8, 'first below the root at ply 6 -> band 8');
  assert.equal(profile.deficit, 300);
}
{
  // A dip that is given back before the end is not an error at all.
  const profile = materialProfile('r3k3/8/8/8/8/1K6/8/R7 w - - 0 1', ['a1a2', 'a8a2', 'b3a2'], 'w')!;
  assert.equal(profile.at[1].parity, -500, 'the rook is en prise at ply 2');
  assert.equal(profile.end, 0, 'and recaptured by ply 3');
  assert.equal(profile.deficit, 0);
  assert.equal(profile.band, null, 'no band: the line ends level');
  assert.equal(materialError(profile, { floor: 5, gate: bands }, 30), null);
}
assert.equal(materialProfile(START_FEN, [], 'w'), null, 'an empty PV is never guessed at');
assert.equal(materialProfile(START_FEN, ['zzzz'], 'w'), null, 'an unplayable UCI is never guessed at');
{
  // ---- a line the walk cannot read is *unread*, never clean ------------------------------------------
  // Reported 2026-12-06: `31.Nc6` on `2k1rb2/2pq2p1/p5r1/1p1b1p2/3N1P2/3P3P/PPP2QB1/3R1RK1 w - - 2 31`
  // hung a knight to `Qxc6`, read `MATERIAL GATED · mat −8.00 p4 · 100.0 % blocked` in the inspector, and was
  // played in the game anyway. The game's line came back from the ~200 ms pricing call as a stub, and a one-ply
  // profile has no material event to show — so the gate said nothing, and "nothing" read as "clean".
  const FEN = '2k1rb2/2pq2p1/p5r1/1p1b1p2/3N1P2/3P3P/PPP2QB1/3R1RK1 w - - 2 31';
  const full = materialProfile(FEN, ['d4c6', 'd7c6', 'd1d2', 'd5c5'], 'w')!;
  assert.equal(full.root, 100, 'White is a pawn up at the root');
  assert.equal(full.endPly, 3, 'Nc6 Qxc6 Rd2 is read');
  assert.equal(full.deficit, 300, 'and the knight is gone');
  assert.equal(full.band, 4, 'first below the root at ply 2');
  assert.equal(full.short, false);
  assert.equal(materialError(full, { floor: 5, gate: bands }, 38)?.band, 4, 'so the ply-4 band owns it, as the report said');

  const stub = materialProfile(FEN, ['d4c6'], 'w')!;
  assert.equal(stub.endPly, 1);
  assert.equal(stub.deficit, 0, 'one ply cannot show a material event: the mover only moved');
  assert.equal(stub.band, null);
  assert.equal(stub.short, true, 'so the line is unread — and now says so');
  assert.equal(materialError(stub, { floor: 5, gate: bands }, 38), null, 'an unread line is no verdict at all');
  assert.match(materialLabel(stub), /1 ply — too short to read/, 'and the tooltip explains the missing bands');

  // The consequence, measured: with the floor's leak at 90 % a stub line is played ~9 times in 10 while the
  // real line is never played — which is exactly why the pipeline re-prices a stub (`AnalyzeSettings.minPv`).
  const stubCfg = { leak: 0.9, blunderLevel: 0, missMode: 'max' as const, floor: 30, material: { floor: 5, gate: bands } };
  const stubPool = [cand('g1f3', -126, 1), cand('d4c6', -1081, 2)];
  const keptRate = (profiles: (MaterialProfile | null)[]) => {
    const rng = mulberry32(11);
    let kept = 0;
    for (let trial = 0; trial < 2000; trial++) {
      if (applyGate(stubPool, stubCfg, {}, {}, rng, profiles).kept.includes(1)) kept += 1;
    }
    return kept / 2000;
  };
  assert.equal(keptRate([null, full]), 0, 'the real line is banded every time');
  assert.ok(keptRate([null, stub]) > 0.85, 'the stub rides the 90 % floor leak');
}
{
  // ---- a win is the mirror of a loss: a gain held to the end, and the ply it first shows -----------------
  assert.equal(WIN_THRESHOLD, 100, 'a pawn is what counts as winning material');
  const win = materialProfile('r3k3/8/8/8/8/1K6/8/R7 w - - 0 1', ['a1a8', 'e8e7', 'a8a7', 'e7e6'], 'w')!;
  assert.equal(win.gain, 500, 'the rook comes off for good: +5.00');
  assert.equal(win.gainPly, 1, 'and it shows at ply 1, even though the line runs on');
  assert.equal(win.deficit, 0, 'a winning line carries no deficit');
  // …but a gain nobody answered is not a win. Reported 2026-12-06: `33...Rxb2` was priced with the single move
  // `b3b2`, the walk read "gain 100 at ply 1", and the win-sight tier *forced* it while the rook on d8 fell to
  // `Bxd8` next move — the inspector, whose line is long, gated the same move 100 %.
  const unanswered = materialProfile('r3k3/8/8/8/8/1K6/8/R7 w - - 0 1', ['a1a8'], 'w')!;
  assert.equal(unanswered.gain, 500, 'a one-ply line still shows the rook');
  assert.equal(unanswered.gainPly, null, 'but it has not been answered, so it proves no win');
  const givenBack = materialProfile('r3k3/8/8/8/8/1K6/8/R7 w - - 0 1', ['a1a2', 'a8a2', 'b3a2'], 'w')!;
  assert.equal(givenBack.gain, 0, 'a gain that is given back is not a win');
  assert.equal(givenBack.gainPly, null);
  const quiet = materialProfile('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1', ['e2e4'], 'w')!;
  assert.equal(quiet.gain, 0, 'pushing a pawn wins nothing');
  assert.equal(quiet.gainPly, null);

  // The reported position, both shapes, and the conversion tier's verdict on each. The stub is the trap: no deficit
  // (nothing to gate), a "gain" at ply 1 (a win, if you believe a one-move line) — and it is the *only* pool member
  // that looks like a winner, so a bot with the win-sight bands on plays it outright.
  const grabFen = '3r2k1/p1R1B1b1/6p1/5p2/2N5/1r3PP1/1P3P2/5K1R b - - 0 33';
  const grab = materialProfile(grabFen, ['b3b2'], 'b')!;
  assert.equal(grab.gain, 100, 'the stub grabs a pawn');
  assert.equal(grab.gainPly, null, 'and proves no win');
  assert.equal(grab.deficit, 0, 'while the walk has seen no deficit — which is exactly the trap');
  const answered = materialProfile(grabFen, ['b3b2', 'e7d8', 'b2c2'], 'b')!;
  assert.equal(answered.gain, 0, 'the answer takes the rook, so the “win” is gone');
  assert.equal(answered.deficit, 400, 'and the line ends four pawns down');
  assert.equal(answered.band, 4, 'at the shallowest band');
  const asTarget = (profile: MaterialProfile, pv: string[]) => winTargetOf(
    [{ uci: 'b3b2', cp: -700, depth: 12, pv, rank: 0 }] as V2Cand[], [profile], [0],
  );
  assert.equal(asTarget(grab, ['b3b2']), null, 'a one-ply grab is never a win target');
  assert.equal(asTarget(answered, ['b3b2', 'e7d8', 'b2c2']), null, 'and the answered line is a loss, not a win');

  // A win the engine itself calls a blunder is a misread line, not a win this player saw. Reported 2026-12-06:
  // `5.Be2` was forced by `converted +1.00 @p5` while giving up −39 % win, in a position the inspector blocks almost
  // entirely. Past the win floor no material reading may promote a move.
  const fen5 = '4k2r/p7/8/8/8/2b5/1P2K3/R7 w - - 0 1';
  const bluffPool = [
    cand('a1b1', 10, 1, 0, 0, { pv: ['a1b1', 'h8h7', 'b1a1', 'h7h6'] }),
    cand('b2c3', -600, 2, 0, 0, { pv: ['b2c3', 'h8h7', 'c3c4', 'h7h6'] }),
  ];
  const bluffProfiles = bluffPool.map((entry) => materialProfile(fen5, entry.pv, 'w'));
  assert.equal(winTargetOf(bluffPool, bluffProfiles, [0, 1])?.index, 1, 'unbounded, the winning line is the target');
  assert.equal(winTargetOf(bluffPool, bluffProfiles, [0, 1], 15), null, 'but a −40 % line is no win, so nothing is forced');
  // The shipped rule is stricter still: the converted move must be the engine's own top choice (or tie it). A material
  // win on a move the engine ranks below the top is a misread line, not a win — that is `5.Be2` in one sentence.
  const tiePool = [
    cand('a1b1', 0, 1, 0, 0, { pv: ['a1b1', 'h8h7', 'b1a1', 'h7h6'] }),
    cand('b2c3', 0, 2, 0, 0, { pv: ['b2c3', 'h8h7', 'c3c4', 'h7h6'] }),
  ];
  assert.equal(winTargetOf(tiePool, bluffProfiles, [0, 1], 0)?.index, 1, 'the engine’s top line may be converted');
  assert.equal(winTargetOf(bluffPool, bluffProfiles, [0, 1], 0), null, 'a winning line ranked below the top is not');
}

{
  // ---- the mate tier: banded by distance, like a material error ----------------------------------
  // Reported 2026-12-06 (`23.Rxc6`, note said `SF #7`): in a lost position Stockfish gives every
  // "mated in 1" line the same score, so a pool can be 29 arbitrary ties, and the model then breaks the tie
  // by motif weight — `Rxc6` even fires `material_advantage`. The legacy path has always excluded such moves;
  // v2 now bands them on the same three sliders as a material error, by how far away the mate is.
  const bands = { 4: 1, 8: 0.8, 12: 0.6 } as const;
  const strict = { leak: 0, blunderLevel: 0, missMode: 'max' as const, floor: 20 };
  const banded = { ...strict, mate: { gate: bands } };

  // Mated in 1 → 1 ply → band 4 → blocked outright at the default 100 %.
  const near = applyGate([cand('a1a2', 100, 1), cand('b1b2', 90, 2, 0, 0, { mate: -1 })], banded, {}, {}, mulberry32(21));
  assert.deepEqual(near.kept, [0], 'a mated line is gated even though it is inside the win% floor');
  assert.equal(near.removed[0].reason, 'mate');
  assert.equal(near.removed[0].mate, 1, 'the decision carries the distance in moves');
  assert.equal(near.removed[0].mateBand, 4, 'mated in 1 is ply 1 → the first band');
  assert.equal(near.removed[0].bandLeak, 0, 'and the band is its only route in: 100 % blocked');
  // Without a `mate` config the tier is absolute — the pre-banding behaviour any old profile keeps.
  assert.deepEqual(
    applyGate([cand('a1a2', 100, 1), cand('b1b2', 90, 2, 0, 0, { mate: -1 })], strict, {}, {}, mulberry32(21)).kept, [0],
    'no mate config: the tier blocks outright',
  );

  // The distance picks the band, and the band's remainder is the leak — 2n−1 plies for "mated in n".
  const midDecision = applyGate([cand('a1a2', 100, 1), cand('b1b2', 90, 2, 0, 0, { mate: -3 })], banded, {}, {}, mulberry32(22)).bad[0];
  assert.equal(midDecision.mateBand, 8, 'mated in 3 is ply 5 → the ≤8 band');
  assert.ok(Math.abs((midDecision.bandLeak ?? -1) - 0.2) < 1e-9, 'so it survives 20 % of the time');
  const farDecision = applyGate([cand('a1a2', 100, 1), cand('b1b2', 90, 2, 0, 0, { mate: -5 })], banded, {}, {}, mulberry32(23)).bad[0];
  assert.equal(farDecision.mateBand, 12, 'mated in 5 is ply 9 → the ≤12 band');
  assert.ok(Math.abs((farDecision.bandLeak ?? -1) - 0.4) < 1e-9);
  assert.equal(
    applyGate([cand('a1a2', 100, 1), cand('b1b2', 90, 2, 0, 0, { mate: -20 })], banded, {}, {}, mulberry32(24)).bad[0].mateBand,
    12, 'a mate past ply 12 clamps to the deepest band',
  );

  // A positive mate is us mating them — never the tier's business.
  const winning = [cand('a1a2', 100, 1, 0, 0, { mate: 3 }), cand('b1b2', 90, 2, 0, 0, { mate: -1 })];
  assert.deepEqual(applyGate(winning, banded, {}, {}, mulberry32(25)).kept, [0], 'a winning mate is kept');
  // When *every* line gets mated there is nothing to prefer, so the tier stands down (the bot still has a move).
  const allMated = [cand('a1a2', 100, 1, 0, 0, { mate: -1 }), cand('b1b2', 90, 2, 0, 0, { mate: -3 })];
  const forced = applyGate(allMated, banded, {}, {}, mulberry32(26));
  assert.equal(forced.kept.length, 2, 'all lines mated: nothing is gated by the mate tier');
  assert.equal(forced.removed.length, 0);
  // A discovered line is no exception — the tier is about the line, not about how the move got into the pool.
  const withDiscovered = [cand('a1a2', 100, 1), cand('b1b2', 90, 0, 0, 0, { mate: -2, discovered: true })];
  assert.deepEqual(applyGate(withDiscovered, banded, {}, {}, mulberry32(27)).kept, [0]);

  // Seeded rates over the two leaky bands: the band's remainder is exactly the play chance.
  const leakRate = (mate: number) => {
    const rng = mulberry32(0xbead);
    const pair = [cand('a1a2', 100, 1), cand('b1b2', 90, 2, 0, 0, { mate })];
    let leaked = 0;
    for (let trial = 0; trial < 4000; trial++) if (applyGate(pair, banded, {}, {}, rng).kept.length === 2) leaked += 1;
    return leaked / 4000;
  };
  assert.equal(leakRate(-1), 0, 'a ply-4 mate is never played at 100 %');
  assert.ok(Math.abs(leakRate(-3) - 0.2) < 0.03, `a ply-8 mate leaks ~20 % (${(leakRate(-3) * 100).toFixed(1)})`);
  assert.ok(Math.abs(leakRate(-5) - 0.4) < 0.03, `a ply-12 mate leaks ~40 % (${(leakRate(-5) * 100).toFixed(1)})`);
}


{
  // ---- the strictest of the two bands wins -------------------------------------------------------
  // A line can be mated *and* a material error. The queen-hang is the story a human would see, so it can never
  // leak faster than its material band; the mate band binds only when it is the stricter of the two.
  const bands = { 4: 1, 8: 0.8, 12: 0.6 } as const;
  const strict = { leak: 0, blunderLevel: 0, missMode: 'max' as const, floor: 20 };
  const bothCfg = { ...strict, mate: { gate: bands }, material: { floor: 5, gate: bands } };
  const ply4Material: MaterialProfile = { root: 0, at: [], endPly: 12, end: -400, debt: 0, base: 0, deficit: 400, winLoss: 30, gain: 0, gainPly: null, band: 4, short: false };
  const ply12Material: MaterialProfile = { ...ply4Material, band: 12, deficit: 100, end: -100 };
  const mateInFive = cand('b1b2', -400, 2, 0, 0, { mate: -5 });   // ply-12 block (60 %) over a ply-4 material error (100 %)
  const mateInOne = cand('b1b2', -400, 2, 0, 0, { mate: -1 });    // ply-4 block (100 %) over a ply-12 material error (60 %)
  {
    const rng = mulberry32(0xfeed);
    let leaks = 0;
    let reason = '';
    for (let trial = 0; trial < 500; trial++) {
      const result = applyGate([cand('a1a2', 100, 1), mateInFive], bothCfg, {}, {}, rng, [null, ply4Material]);
      if (result.kept.length === 2) leaks += 1;
      if (!reason) reason = result.removed[0]?.reason ?? '';
    }
    assert.equal(leaks, 0, 'a mate inside a ply-4 material error never leaks');
    assert.equal(reason, 'material', 'and the stricter band names itself');
    const decision = applyGate([cand('a1a2', 100, 1), mateInFive], bothCfg, {}, {}, mulberry32(28), [null, ply4Material]).bad[0];
    assert.equal(decision.mate, 5, 'the mate story is still reported');
    assert.equal(decision.bandLeak, 0, 'the combined keep is the stricter one');
  }
  {
    const decision = applyGate([cand('a1a2', 100, 1), mateInOne], bothCfg, {}, {}, mulberry32(29), [null, ply12Material]).removed[0];
    assert.equal(decision.reason, 'mate');
    assert.equal(decision.bandLeak, 0);
    assert.equal(decision.material?.band, 12, 'the material reading is still on the decision');
  }
}

{
  // ---- win conversion: a *seen* win is played outright (100 %), a missed one changes nothing ---------------
  // The mirror of every tier above: those band what a move *loses*; this one bands what the player *notices*.
  const fen = '4k2r/p7/8/8/8/2b5/1P2K3/R7 w - - 0 1';   // bxc3 wins a bishop outright
  const pool = [
    cand('a1b1', 10, 1, 0, 0, { pv: ['a1b1', 'h8h7', 'b1a1', 'h7h6'] }),
    cand('b2c3', 0, 2, 0, 0, { pv: ['b2c3', 'h8h7', 'c3c4', 'h7h6'] }),
  ];
  const profiles = pool.map((entry) => materialProfile(fen, entry.pv, 'w'));
  const target = winTargetOf(pool, profiles, [0, 1])!;
  assert.equal(target.index, 1, 'bxc3 is the winning line');
  assert.equal(target.gain, 300);
  assert.equal(target.ply, 1, 'the win shows at ply 1');
  assert.equal(target.band, 4, 'so it is the band every player sees');
  assert.equal(winLabel(target), '+3.00');
  // A mate counts as a win too, and is banded by 2n−1 like the mate tier.
  const mateWin = winTargetOf([cand('a1b1', 10, 1), cand('b2c3', 0, 2, 0, 0, { mate: 3 })], [null, null], [0, 1])!;
  assert.equal(mateWin.ply, 5, 'mated in 3 for us is 5 plies');
  assert.equal(mateWin.band, 8);
  assert.equal(winLabel(mateWin), '#3');
  // The best-rated winner wins the tie, and a winner the gate removed is never forced.
  assert.equal(winTargetOf(pool, profiles, [1])!.index, 1);
  assert.equal(winTargetOf(pool, profiles, [0]), null, 'a gated winner cannot be forced');
  assert.equal(winTargetOf([cand('a1b1', 10, 1)], [null], [0]), null, 'no win, no conversion');

  // The bands are *seen* percentages: 100 / 95 / 90 at ply 4 / 8 / 12.
  const seen = { 4: 1, 8: 0.95, 12: 0.9 };
  const rateAt = (ply: number) => {
    const rng = mulberry32(0xc0de);
    const sample = { ...target, ply, band: bandFor(ply) };
    let seenCount = 0;
    for (let trial = 0; trial < 4000; trial++) if (drawConversion(sample, seen, rng).seen) seenCount += 1;
    return seenCount / 4000;
  };
  assert.equal(rateAt(1), 1, 'a ply-4 win is always seen at 100 %');
  assert.ok(Math.abs(rateAt(5) - 0.95) < 0.02, `a ply-8 win is seen ~95 % (${(rateAt(5) * 100).toFixed(1)})`);
  assert.ok(Math.abs(rateAt(9) - 0.9) < 0.02, `a ply-12 win is seen ~90 % (${(rateAt(9) * 100).toFixed(1)})`);
  // 0 % never forces — and the uniform is still consumed, so two configurations share one seed stream.
  const off = { 4: 0, 8: 0, 12: 0 };
  let draws = 0;
  const never = drawConversion(target, off, () => { draws += 1; return 0; });
  assert.equal(never.seen, false, '0 % seen never forces');
  assert.equal(draws, 1, 'the draw is consumed even with the feature off');
  assert.equal(conversionOn({ seen: off }), false);
  assert.equal(conversionOn({ seen }), true);
}

{
  // ---- the opponent's last capture is a debt, not a baseline -------------------------------------
  // Equal material, then ...Bxc3 takes a knight: the root is now a piece down, so a line that never wins the
  // piece back reads as *level* against that root. That is the hole this closes.
  assert.equal(captureValue('b'), 300, 'a captured bishop is 3.00 of debt');
  assert.equal(captureValue('Q'), 900, 'case never matters');
  assert.equal(captureValue(undefined), 0, 'a non-capture owes nothing');
  assert.equal(captureValue(null), 0);

  const fen = '4k2r/p7/8/8/8/2b5/1P2K3/R7 w - - 0 1';
  const recapture = materialProfile(fen, ['b2c3'], 'w')!;
  const shuffle = materialProfile(fen, ['a1b1'], 'w')!;
  assert.equal(recapture.root, -300, 'the root is a piece down: the opponent just took the knight on c3');
  assert.equal(recapture.end, 0, 'and bxc3 wins it back at once');
  assert.equal(recapture.deficit, 0, 'so the best line is not a material error');
  assert.equal(recapture.debt, 0, 'no debt is applied until the decision says there was a capture');
  assert.equal(shuffle.deficit, 0, 'and the shuffle that never recaptures reads as level too — the reported hole');
  assert.equal(shuffle.band, null);
  assert.equal(materialError(shuffle, { floor: 5, gate: bands }, 20), null, 'which is why the gate could not see it');

  // With the debt, every line is measured from the pre-capture parity: the recapture is still level, the shuffle
  // is a piece down and falls short at ply 1, so the earliest band owns it.
  const [paidRecapture, paidShuffle] = applyMaterialDebt([recapture, shuffle], 300);
  assert.equal(paidRecapture!.root, -300, 'root keeps reporting the true parity');
  assert.equal(paidRecapture!.debt, 300);
  assert.equal(paidRecapture!.base, 0, 'the reference moves to the parity before the capture');
  assert.equal(paidRecapture!.deficit, 0, 'winning the material back is still not an error');
  assert.equal(paidRecapture!.band, null);
  assert.equal(paidShuffle!.deficit, 300, 'the line that does not win it back now ends a piece down');
  assert.equal(paidShuffle!.band, 4, 'first below the pre-capture parity at ply 1 → band 4');
  assert.equal(materialError(paidShuffle, { floor: 5, gate: bands }, 20)?.band, 4, 'so the band can block it');
  assert.equal(materialError(paidShuffle, { floor: 5, gate: bands }, 4.9), null, 'still only past the material floor');

  // The reference follows what the best line *achieved*, not its last sample: reported 2026-12-06 (after `…Bxe3`), the
  // recapture held parity from ply 1 to ply 9 and dipped to −3.00 at ply 12 for an unrelated reason, and an `end`-only
  // test called the debt unrecoverable — leaving every non-recapture reading as level.
  const lateDip = {
    root: -300, at: [{ ply: 1, parity: 0 }, { ply: 2, parity: -300 }], endPly: 2, end: -300, debt: 0, base: -300,
    deficit: 0, band: null, winLoss: 0, gain: 0, gainPly: null, short: false,
  } as MaterialProfile;
  const [paidDip] = applyMaterialDebt([lateDip], 300);
  assert.equal(paidDip!.debt, 300, 'a best line that touches the pre-capture parity pays the debt');
  assert.equal(paidDip!.base, 0, 'so the reference is the pre-capture parity');
  assert.equal(paidDip!.deficit, 300, 'and the later dip is measured against it');
  assert.match(materialLabel(paidShuffle!), /root −3\.00 · debt \+3\.00 → base 0\.00/, 'and the inspector line says why');

  // The debt is only re-paid when the engine's own best line proves it is recoverable. Here nothing can win the
  // bishop back, so the material is gone and moving the reference would blame every legal move for it.
  const gone = [materialProfile('4k2r/p7/8/8/8/2b5/4K3/R7 w - - 0 1', ['a1b1'], 'w')!,
    materialProfile('4k2r/p7/8/8/8/2b5/4K3/R7 w - - 0 1', ['a1a2'], 'w')!];
  assert.equal(applyMaterialDebt(gone, 300), gone, 'unrecoverable material is not re-measured');
  assert.equal(gone[0].debt, 0);
  // Nothing is touched without a capture either — the very same array comes back.
  const untouched = [recapture, shuffle];
  assert.equal(applyMaterialDebt(untouched, 0), untouched, 'debt 0 leaves the profiles exactly as they were');
  assert.equal(applyMaterialDebt([], 300).length, 0, 'no candidates, no debt');
  assert.equal(applyMaterialDebt([null], 300)[0], null, 'an unreadable best line is never guessed at');
}


{
  // The band *is* the leak: 100 % blocked is never played, 60 % blocked shows up ~40 % of the time.
  const pair = [cand('a1a2', 100, 1), cand('b1b2', -300, 2)];
  const profileAt = (band: 4 | 8 | 12): MaterialProfile => ({
    root: 0, at: [], endPly: 12, end: -100, debt: 0, base: 0, deficit: 100, winLoss: 9.5, gain: 0, gainPly: null, band, short: false,
  });
  const level: MaterialProfile = { root: 0, at: [], endPly: 12, end: 0, debt: 0, base: 0, deficit: 0, winLoss: 0, gain: 0, gainPly: null, band: null, short: false };
  const cfgFor = (blocked: Record<4 | 8 | 12, number>, floor = 5, leak = 0) =>
    ({ ...gateCfg, leak, material: { floor, gate: blocked } });
  const leakRate = (band: 4 | 8 | 12, blocked: number) => {
    const rng = mulberry32(0xbeef);
    let leaked = 0;
    for (let trial = 0; trial < 4000; trial++) {
      const result = applyGate(pair, cfgFor({ 4: blocked, 8: blocked, 12: blocked }), {}, {}, rng, [null, profileAt(band)]);
      if (result.kept.length === 2) leaked += 1;
    }
    return leaked / 4000;
  };
  assert.equal(leakRate(4, 1), 0, 'a ply-4 material error is always blocked at 100 %');
  assert.ok(Math.abs(leakRate(8, 0.8) - 0.2) < 0.03, 'a ply-8 error leaks at the band remainder (~20 %)');
  assert.ok(Math.abs(leakRate(12, 0.6) - 0.4) < 0.03, 'a ply-12 error leaks at the band remainder (~40 %)');
  // The band replaces the generic leak for a material error, and only for one.
  assert.equal(
    applyGate(pair, cfgFor({ 4: 1, 8: 1, 12: 1 }, 5, 1), {}, {}, mulberry32(5), [null, profileAt(4)]).kept.length, 1,
    'the band overrides leak 100 % for a material error',
  );
  assert.equal(
    applyGate(pair, cfgFor({ 4: 1, 8: 1, 12: 1 }, 5, 1), {}, {}, mulberry32(6), [null, level]).kept.length, 2,
    'a line that ends level is judged by the ordinary leak again',
  );
  assert.equal(
    applyGate(pair, cfgFor({ 4: 1, 8: 1, 12: 1 }, 0, 1), {}, {}, mulberry32(7), [null, profileAt(4)]).kept.length, 2,
    'floor 0 leaves the gate alone',
  );
  // ...and it does not wait for the blunder floor: a move inside the floor is still a material error.
  assert.equal(
    applyGate(pair, cfgFor({ 4: 1, 8: 1, 12: 1 }, 5, 1), {}, {}, mulberry32(8), [null, profileAt(4)]).kept.length, 1,
    'a material error inside the win% floor is still blocked',
  );
  assert.ok(
    Math.abs(applyGate(pair, cfgFor({ 4: 0, 8: 0, 12: 0 }, 5, 0), {}, {}, mulberry32(9), [null, profileAt(12)]).kept.length - 2) < 1e-9,
    'and a band of 0 still lets it through inside the floor',
  );
  // The floor is the *move's* win% error: a small error that ends down material is not a material error at a
  // higher floor, even though its material deficit is worth far more than the floor from an even board.
  const closePair = [cand('a1a2', 100, 1), cand('b1b2', 40, 2)];
  const closeLoss = lossesFor(closePair)[1];
  assert.ok(closeLoss > 1 && closeLoss < 12, `the close pair is a small error (${closeLoss.toFixed(1)} win%)`);
  assert.equal(
    applyGate(closePair, { ...gateCfg, material: { floor: 12, gate: { 4: 1, 8: 1, 12: 1 } } }, {}, {}, mulberry32(12), [null, profileAt(4)]).kept.length,
    2,
    'under a 12 % floor the small error keeps the ordinary path (it is inside the 20 % blunder floor)',
  );
  assert.equal(
    applyGate(closePair, { ...gateCfg, material: { floor: 1, gate: { 4: 1, 8: 1, 12: 1 } } }, {}, {}, mulberry32(13), [null, profileAt(4)]).kept.length,
    1,
    'and at a 1 % floor the same line is blocked',
  );
  // The engine's own first line needs no exemption: every loss is measured against it, so its loss is 0 and no
  // positive floor can reach it — a sound sacrifice it rates best always survives, and the bot always has a move.
  const sacrifice = [profileAt(4), null];
  assert.equal(materialError(sacrifice[0], { floor: 5, gate: { 4: 1, 8: 1, 12: 1 } }, 0), null, 'loss 0 is never a material error');
  assert.equal(
    applyGate(pair, cfgFor({ 4: 1, 8: 1, 12: 1 }), {}, {}, mulberry32(10), sacrifice).kept.includes(0), true,
    'the best candidate survives even when its own line ends down material',
  );
  // Motif blindness cannot rescue a material error: the band is its only route back into play.
  const blindMiss = { missRates: [1], missGlobal: 1, useMotifs: false };
  assert.equal(
    applyGate(pair, { ...cfgFor({ 4: 1, 8: 1, 12: 1 }), blunderLevel: 2 }, blindMiss, {}, mulberry32(11), [null, profileAt(4)]).kept.length,
    1,
    'a guaranteed miss rate does not save a material error',
  );
}
{
  // Slider mapping: 0-100 in, gate units out, and a floor of 0 means the whole feature is off.
  const stub = { calibration: { ...DEFAULT_V2_CALIBRATION }, cfg: { motifB: false }, missRates: [], missGlobal: 0 } as unknown as V2Model;
  assert.equal(gateConfigFor(stub, {}).config.material, undefined, 'off until the floor says what an error is');
  const on = gateConfigFor(stub, { materialFloorPercent: 5, materialGate4: 100, materialGate8: 80, materialGate12: 60 });
  assert.equal(on.needMaterial, true);
  assert.equal(on.config.material?.floor, 5);
  assert.equal(on.config.material?.gate[8], 0.8);
  const clamped = gateConfigFor(stub, { materialFloorPercent: 500, materialGate4: 500, materialGate8: -20 });
  assert.equal(clamped.config.material?.floor, 100);
  assert.equal(clamped.config.material?.gate[4], 1);
  assert.equal(clamped.config.material?.gate[8], 0);
  assert.equal(clamped.config.material?.gate[12], 0.6, 'an unset band keeps its documented default');
}

assert.equal(resolveGateConfig({}, undefined), null, 'no options and no calibration -> no gate');
assert.equal(resolveGateConfig({ floor: 20 }, undefined)?.floor, 20);
assert.equal(resolveGateConfig({}, { ...DEFAULT_V2_CALIBRATION, floor: 7, leak: 0.25 })?.leak, 0.25, 'a calibrated model opts the gate in');

// ---- sampling and the seeded simulation ----------------------------------------------------------
assert.equal(sampleIndex([0.2, 0.7, 0.1], 0.01), 1, 'temperature 0 is argmax');
assert.equal(sampleIndex([0.2, 0.5, 0.3], 1.2, mulberry32(9)), sampleIndex([0.2, 0.5, 0.3], 1.2, mulberry32(9)));
assert.ok(Math.abs(normalizeSubset([0.2, 0.5, 0.3], [0, 2])[0] - 0.4) < 1e-12);
assert.deepEqual(normalizeSubset([0, 0], [0, 1]), [0.5, 0.5], 'an all-zero pool becomes uniform rather than NaN');
assert.ok(temperatureOf(55) > 1.3 && temperatureOf(55) < 1.36, 'the default slider lands near the artifact 1.2');
{
  // `temperedSubset` is the distribution `sampleIndex` draws from, which is what the inspector reports. If the
  // two drift apart the report stops explaining the bot, so the frequency is checked against the formula.
  const flat = temperedSubset([0.5, 0.5], 0.5);
  assert.ok(Math.abs(flat[0] - 0.5) < 1e-12, 'a uniform pool stays uniform at any temperature');
  const sharp = temperedSubset([0.9, 0.1], 0.5);
  assert.ok(Math.abs(sharp[0] - (0.9 * 0.9) / (0.9 * 0.9 + 0.1 * 0.1)) < 1e-12, 'p^(1/T) is renormalised');
  assert.deepEqual(temperedSubset([0.2, 0.7, 0.1], 0.01), [0, 1, 0], 'T 0 is one-hot on the argmax');
  assert.ok(Math.abs(temperedSubset([0.2, 0.7, 0.1], 1.2).reduce((sum, p) => sum + p, 0) - 1) < 1e-12);
  const drawn = new Array<number>(2).fill(0);
  const sampler = mulberry32(424242);
  for (let i = 0; i < 4000; i++) drawn[sampleIndex([0.7, 0.3], 1.5, sampler)] += 1;
  assert.ok(Math.abs(drawn[0] / 4000 - temperedSubset([0.7, 0.3], 1.5)[0]) < 0.03, 'the sampler draws the tempered distribution');
}

{
  const positions: SimPosition[] = [
    { cands: gateCands, probs: [0.1, 0.1, 0.1, 0.35, 0.35], loss: lossesFor(gateCands), clock: 8 },
    { cands: gateCands, probs: [0.1, 0.1, 0.1, 0.35, 0.35], loss: lossesFor(gateCands), clock: 100 },
  ];
  const seeds = [11, 22, 33];
  const runA = simulateMoves(positions, { temperature: 1.2, seeds, gate: gateCfg, miss: {} });
  const runB = simulateMoves(positions, { temperature: 1.2, seeds, gate: gateCfg, miss: {} });
  assert.deepEqual(runA, runB, 'a fixed-seed gated simulation is bit-for-bit reproducible');
  assert.ok(runA.flat.every((loss) => loss <= 20 + 1e-9), 'floor 20 removes every >20-loss draw');
  const ungated = simulateMoves(positions, { temperature: 1.2, seeds, gate: null });
  assert.ok(Math.max(...ungated.flat) > 20, 'the ungated sampler really does reach the tail the gate bounds');
}

// ---- severity tables and their distance ----------------------------------------------------------
{
  const hero = severity([0, 1, 2, 30, 60]);
  assert.equal(hero.n, 5);
  assert.ok(Math.abs(hero.over[20] - 0.4) < 1e-12);
  assert.ok(Math.abs(hero.hist['0–5'] - 0.6) < 1e-12);
  assert.equal(histDistance(hero, hero), 0);
  assert.ok(histDistance(hero, severity([0, 0, 0, 0, 0])) > 1, 'a blunder-free bot is far from a human one');
}

// ---- training view vs honest view (no oracle leakage) --------------------------------------------
{
  const offList = sample({
    id: 'off', uci: 'x1x2', heroIdx: 1, cands: [cand('a1a2', 50, 1), cand('x1x2', -100, 0)], heroLine: cand('x1x2', -100, 0),
  });
  const trained = withHeroLine(offList);
  assert.equal(trained.heroIdx, 1, 'the separately analysed move is found in the list');
  const honest = liveCandidateView(offList);
  assert.equal(honest.cands.length, 1, 'the oracle-only rank-0 line is dropped');
  assert.equal(honest.heroIdx, -1, 'and the player move is then out of reach');
  assert.ok(honest.heroLine, 'the dropped line is still available for reporting');
  assert.equal(liveCandidateView(trained).heroIdx, -1);

  const oracleSet = buildDataset([offList], LAYOUT, cfgOff, true);
  const honestSet = buildDataset([offList], LAYOUT, cfgOff, false);
  assert.equal(oracleSet.heroIdx[0], 1);
  assert.equal(honestSet.heroIdx[0], -1, 'honest evaluation cannot see the answer');
  assert.equal(oracleSet.gameHash[0], honestSet.gameHash[0], 'both views hash the same game');
}

// ---- legacy weight vectors still score identically ------------------------------------------------
{
  const legacyWeights = new Array<number>(LAYOUT.baseF).fill(0);
  legacyWeights[0] = 0.7;
  legacyWeights[1] = -1.5;
  const paddedWeights = [...legacyWeights, ...new Array<number>(LAYOUT.F - LAYOUT.baseF).fill(0)];
  const legacyModel = { version: 1 as const, cfg: cfgOff, w: legacyWeights, lam: DEFAULT_LAM, nTrain: 0, names: [] };
  const paddedModel = { ...legacyModel, w: paddedWeights };
  const legacyRank = rankCandidates(legacyModel, root, rowsCands, LAYOUT);
  const paddedRank = rankCandidates(paddedModel, root, rowsCands, LAYOUT);
  assert.deepEqual(legacyRank.probs, paddedRank.probs, 'a model without slope weights scores like the padded one');
  assert.equal(legacyRank.best, 0, 'liking the top rank decides the position');
}

// ---- L2 strengths: the slope penalty is phase λ × the source group λ ------------------------------
{
  const lv = lambdaVector(LAYOUT, { sf: 0.5, move: 1, motif: 25, ctx: 2, phase: 4 });
  assert.equal(lv[0], 0.5);
  assert.equal(lv[LAYOUT.offMove], 1);
  assert.equal(lv[LAYOUT.offA], 25);
  assert.equal(lv[LAYOUT.offCtx], 2);
  assert.equal(lv[LAYOUT.baseF + 0], 2, 'slope penalty = phase lambda × the source group lambda');
  assert.equal(lv[LAYOUT.baseF + LAYOUT.offA], 100);
  assert.equal(lv[LAYOUT.offProgress], 1, 'progress defaults to the move-type lambda');
  assert.equal(lambdaVector(LAYOUT, { ...DEFAULT_LAM, progress: 3 })[LAYOUT.offProgress], 3);
}

// ---- what the model can actually learn: phase-dependent taste ------------------------------------
{
  const phaseCfg: V2FeatureConfig = { sf: true, traj: false, move: true, motifA: false, motifB: false, ctx: false, phase: true };
  const phaseSample = (fen: string, heroIdx: number, id: string, quiet: [string, string], check: [string, string]): V2Analyzed =>
    sample({
      id, gameId: id, fen, heroIdx,
      cands: [cand(quiet[0], 20, 1, 0, 0, { san: quiet[1] }), cand(check[0], 20, 2, 0, 0, { san: check[1] })],
    });
  const phaseSamples: V2Analyzed[] = [];
  for (let index = 0; index < 150; index++) {
    // The player loves checks with the heavy pieces on and avoids them once the board is bare.
    phaseSamples.push(phaseSample(MID_FEN, 1, `m${index}`, ['a1a2', 'Ra2'], ['h1h8', 'Rh8+']));
    phaseSamples.push(phaseSample(END_FEN, 0, `e${index}`, ['e2e3', 'Re3'], ['e2e5', 'Re5+']));
  }
  const phaseModel = fitModel(phaseSamples, LAYOUT, phaseCfg, { lam: { phase: 0.01 }, maxIter: 200 }).model;
  const checkColumn = LAYOUT.offMove + 2;
  const weightMid = phaseModel.w[checkColumn] + phaseValue(MID_FEN) * phaseModel.w[LAYOUT.baseF + checkColumn];
  const weightEnd = phaseModel.w[checkColumn] + phaseValue(END_FEN) * phaseModel.w[LAYOUT.baseF + checkColumn];
  assert.ok(weightMid > 0.5 && weightEnd < -0.5, `phase model learns "checks good in the middlegame, bad in the endgame" (mid ${weightMid.toFixed(2)}, end ${weightEnd.toFixed(2)})`);
  const flatModel = fitModel(phaseSamples, LAYOUT, { ...phaseCfg, phase: false }, { maxIter: 200 }).model;
  assert.equal(Math.sign(flatModel.w[checkColumn]), Math.sign(weightEnd), 'a flat model carries one check weight, so it mis-applies the endgame taste');
  assert.ok(flatModel.w.slice(LAYOUT.baseF, LAYOUT.offProgress).every((value) => Math.abs(value) < 1e-9), 'phase off: slope weights stay at zero');
}

// ---- what the model can actually learn: a motif preference ---------------------------------------
{
  const motifCfg: V2FeatureConfig = { sf: false, traj: false, move: false, motifA: true, motifB: false, ctx: false };
  const motif = 7;
  const motifSamples: V2Analyzed[] = [];
  for (let index = 0; index < 60; index++) {
    motifSamples.push(sample({
      id: `k${index}`, gameId: `k${index}`, heroIdx: 0,
      cands: [cand('a1a2', 10, 1, 1 << motif), cand('h1h8', 10, 2, 0)],
    }));
  }
  const motifModel = fitModel(motifSamples, LAYOUT, motifCfg, { lam: { motif: 1 } }).model;
  assert.ok(motifModel.w[LAYOUT.offA + motif] > 0.5, 'the motif the player always picks gets a positive weight');
  const tie = [cand('a1a2', 10, 1, 0), cand('h1h8', 10, 2, 1 << motif)];
  assert.equal(rankCandidates(motifModel, root, tie, LAYOUT).best, 1, 'and it decides an otherwise equal position');
  const avoided = fitModel(motifSamples.map((entry) => ({ ...entry, heroIdx: 1 })), LAYOUT, motifCfg, { lam: { motif: 1 } }).model;
  assert.ok(avoided.w[LAYOUT.offA + motif] < -0.5, 'a motif the player always avoids gets a negative weight');
}

// ---- game-grouped folds, 3-fold λ tuning, and honest cross-validation ----------------------------
{
  const cvCfg: V2FeatureConfig = { sf: true, traj: false, move: true, motifA: true, motifB: false, ctx: false };
  const cvSamples: V2Analyzed[] = [];
  for (let game = 0; game < 6; game++) {
    for (let move = 0; move < 4; move++) {
      const heroIdx = rnd() < 0.5 ? 0 : 1;
      cvSamples.push(sample({
        id: `g${game}s${move}`, gameId: `g${game}`, heroIdx,
        cands: [
          cand('a1a2', 10, 1, rnd() < 0.5 ? 1 << 3 : 0, 0, { san: 'Ra2' }),
          cand('h1h8', 5, 2, rnd() < 0.5 ? 1 << 3 : 0, 0, { san: 'Rh8+' }),
        ],
      }));
    }
  }
  const dataset = buildDataset(cvSamples, LAYOUT, cvCfg, true);
  const folds = foldsOf(dataset, 3);
  assert.equal(folds.reduce((sum, fold) => sum + fold.length, 0), cvSamples.length, 'every sample lands in exactly one fold');
  const gamesIn = (fold: number[]) => new Set(fold.map((index) => cvSamples[index].gameId));
  for (let a = 0; a < folds.length; a++) {
    for (let b = a + 1; b < folds.length; b++) {
      const first = gamesIn(folds[a]);
      const second = gamesIn(folds[b]);
      assert.ok([...first].every((game) => !second.has(game)), 'a game never appears in two folds');
    }
  }
  const subset = takeSamples(dataset, folds[0]);
  assert.equal(subset.nS, folds[0].length);
  const expectedRows = folds[0].reduce((sum, index) => sum + (dataset.sampleStart[index + 1] - dataset.sampleStart[index]), 0);
  assert.equal(subset.rowPtr.length - 1, expectedRows, 'takeSamples repacks exactly the selected rows');

  const tuned = fitModel(cvSamples, LAYOUT, cvCfg, { tuneMotif: [1, 25], folds: 3, maxIter: 40 });
  assert.ok([1, 25].includes(tuned.lam.motif), 'the tuned lambda is one of the candidates');
  assert.ok(Number.isFinite(tuned.cvNll ?? NaN), 'and its held-out NLL is reported');
  const untuned = fitModel(cvSamples, LAYOUT, cvCfg, { maxIter: 40 });
  assert.equal(untuned.cvNll, undefined, 'no tuning requested, no CV claimed');
  const cv = crossValidate(cvSamples, LAYOUT, cvCfg, untuned.lam, 3);
  assert.equal(cv.n, cvSamples.length);
  assert.ok(cv.acc >= 0 && cv.acc <= 1 && Number.isFinite(cv.nll));
  const honest = evaluateModel(buildDataset(cvSamples, LAYOUT, cvCfg, false), Float64Array.from(tuned.model.w));
  assert.equal(honest.n, cvSamples.length);
}

// ---- a split that hands every game to the holdout must still train a real model -------------------
{
  // Reported 2026-12-06: a tournament PGN exported by this app stamps every game `[Site "Local browser"]`
  // (arena.ts) and carries no unique Link. gameKeyOf returned that constant for every game, so splitByGame
  // treated the whole collection as ONE game; when that bucket landed in the holdout, fitModel trained on
  // nothing and returned an all-zero model — the builder showed "No motif weight survived the shrinkage" and a
  // bot whose agreement merely equalled "always SF #1". A constant venue Site must never be a game identity.
  const venueGame = (index: number): ParsedGame => ({
    headers: { Site: 'Local browser', Date: '2026.12.06', Round: '1', White: 'A', Black: 'B', Result: '1-0' },
    moves: [],
  });
  assert.ok(gameKeyOf(venueGame(0), 0) !== gameKeyOf(venueGame(1), 1),
    'two games with the same venue Site get different keys');
  const linked = (id: string, index: number): ParsedGame => ({ headers: { Link: `https://www.chess.com/game/live/${id}` }, moves: [] });
  assert.equal(gameKeyOf(linked('12345678', 0), 5), gameKeyOf(linked('12345678', 9), 6),
    'the same Link id still groups (a duplicate import is one game)');

  // A collection that still collapses to one grouping key which hashes into the holdout bucket must train on
  // everything and say so — never an all-zero model.
  let singleId = '';
  for (let i = 0; i < 500 && !singleId; i++) if (hashStr(`collapse${i}`) % 4 === 0) singleId = `collapse${i}`;
  assert.ok(singleId, 'found a game id whose hash lands in the holdout bucket');
  const collapsed: V2Analyzed[] = [];
  for (let move = 0; move < 8; move++) {
    collapsed.push(sample({
      id: `${singleId}:${move}`, gameId: singleId, heroIdx: move % 2, fen: MID_FEN,
      cands: [
        cand('a1a2', 20, 1, 0, 0, { san: 'Ra2' }),
        cand('h1h8', 15, 2, 1 << 5, 0, { san: 'Rh8+' }),
        cand('b1b2', 10, 3, 0, 0, { san: 'Rb2' }),
      ],
    }));
  }
  const collapsedModel = await fitV2Model(collapsed, { depth: 8, multipv: 3, discover: 0, skipMoves: 0, randomness: 55 });
  assert.ok(collapsedModel.report.positionsTrain > 0, 'an all-in-one-group split still trains on positions');
  assert.equal(collapsedModel.report.evaluationSet, 'train', 'and reports that the number is not held out');
  assert.ok(collapsedModel.w.some((value) => Math.abs(value) > 1e-9), 'the fitted model is not all zeros');
}

// ---- the frozen model on a bot profile, and the play path ---------------------------------------
{
  // A toy training set: six games, four decisions each, three candidates.
  const toySamples: V2Analyzed[] = [];
  for (let game = 0; game < 6; game++) {
    for (let move = 0; move < 4; move++) {
      toySamples.push(sample({
        id: `t${game}:${move}`, gameId: `t${game}`, heroIdx: move % 2, fen: MID_FEN,
        cands: [
          cand('a1a2', 20, 1, 0, 0, { san: 'Ra2' }),
          cand('h1h8', 15, 2, 1 << 5, 0, { san: 'Rh8+' }),
          cand('b1b2', 10, 3, 0, 0, { san: 'Rb2' }),
        ],
      }));
    }
  }
  const model = await fitV2Model(toySamples, { depth: 8, multipv: 3, discover: 0, skipMoves: 0, randomness: 55 });
  assert.equal(model.version, 1);
  assert.equal(model.motifIds.length, 36);
  assert.equal(model.w.length, LAYOUT.F);
  assert.ok(model.report.gateSweep.length > 0, 'the gate sweep is reported');
  assert.equal(model.missRates.length, 36);

  // ---- the agreement block: the strict question and the distribution view of it --------------------
  const agreement = model.report.agreement;
  assert.ok(agreement, 'a fresh report carries the agreement block');
  assert.deepEqual(agreement!.coverage.map((point) => point.mass), [0.5, 0.75, 0.9, 1], 'the ladder is 50 / 75 / 90 / 100 %');
  // Every candidate list here is 3 wide and the hero is index 0 or 1, so nothing can be missing from the pool.
  assert.ok(Math.abs(agreement!.inPool - 1) < 1e-12, 'the pool ceiling is 100 % in this fixture');
  assert.ok(model.report.holdoutAgreement <= agreement!.inPool + 1e-12, 'top-1 agreement can never beat the ceiling');
  assert.ok(model.report.holdoutAgreement >= 0 && model.report.holdoutAgreement <= 1);
  const shares = agreement!.coverage.map((point) => point.share);
  assert.ok(shares[0] <= shares[1] + 1e-12 && shares[1] <= shares[2] + 1e-12 && shares[2] <= shares[3] + 1e-12,
    'the ladder never goes down as the set grows');
  assert.ok(Math.abs(shares[3] - agreement!.inPool) < 1e-12, 'the 100 % set is the pool itself');
  const sizes = agreement!.coverage.map((point) => point.setSize);
  assert.ok(sizes[0] <= sizes[1] && sizes[1] <= sizes[2] && sizes[2] <= sizes[3], 'and the set never shrinks');
  assert.ok(sizes[0] >= 1 && sizes[3] <= 3, 'set sizes stay inside the pool (1..3 candidates here)');
  assert.ok(agreement!.meanHeroRank >= 1 && agreement!.meanHeroRank <= 3, 'the played move has a real rank');
  assert.ok(agreement!.meanHeroProb >= 0 && agreement!.meanHeroProb <= 1);
  assert.equal(typeof agreement!.played, 'number', 'what the bot actually plays is reported');
  assert.ok(agreement!.played! >= 0 && agreement!.played! <= 1, 'and it is a rate');
  assert.ok(agreement!.playedInside! >= 0 && agreement!.playedInside! <= 1);

  // The builder's draw table re-derives the split, so it must agree with the scalars above exactly.
  const agreementRows = heldOutAgreementRows(toySamples, model);
  assert.ok(agreementRows.length > 0, 'the held-out draw has rows');
  const coveredShare = agreementRows.filter((row) => row.covered75).length / agreementRows.length;
  const reportShare = agreement!.coverage.find((point) => Math.abs(point.mass - 0.75) < 1e-9)!.share;
  assert.ok(Math.abs(coveredShare - reportShare) < 1e-12, 'the draw table and the report are the same measurement');
  const top1Share = agreementRows.filter((row) => row.rank === 1).length / agreementRows.length;
  assert.ok(Math.abs(top1Share - model.report.holdoutAgreement) < 1e-12, 'and so is the top-1 number');
  assert.ok(agreementRows.every((row) => row.fen && row.uci && row.san), 'each row can be shown and re-inspected');

  const bot: BotProfile = {
    id: 'v2-bot', name: 'Model bot', description: 'test',
    createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(),
    source: 'test', gamesAnalyzed: 0, samplesAnalyzed: 0, motifWeights: {}, motifStats: {}, bookId: null,
    tuning: { ...DEFAULT_TUNING, policy: 'v2', modelFloor: 20, modelLeak: 0, modelBlunderLevel: 0, modelRepeatPenalty: 0 },
    rating: 1500, games_played: 0, modelV2: model,
  };

  // The engine the policy sees: the best move, a near-equal second, and a piece-losing third.
  const lines: ScoredLine[] = [
    { uci: 'e2e4', rank: 0, whiteCp: 30, whiteMate: null, pv: ['e2e4'] },
    { uci: 'd2d4', rank: 1, whiteCp: 25, whiteMate: null, pv: ['d2d4'] },
    { uci: 'a2a3', rank: 2, whiteCp: -700, whiteMate: null, pv: ['a2a3'] },
  ];
  const fakeEngine = { searchScored: async () => ({ best: 'e2e4', lines, complete: true }), buildName: 'full' };

  const first = await decideBotMove(new Chess(), bot, undefined, fakeEngine as never, 200, null, { deterministic: true });
  assert.ok(first.model, 'the v2 policy explains its move');
  assert.equal(first.tactical, undefined, 'v2 runs no tactical search');
  assert.equal(first.fallback, undefined, 'a healthy v2 decision records no fallback');
  assert.ok(first.model!.kept.includes(first.model!.chosenIndex), 'the move came from the gate-surviving pool');
  assert.ok(first.model!.gate.removed >= 1, 'the gate removed the piece-losing move');
  assert.ok(!first.model!.kept.includes(2), 'a2a3 (-40 win%) is unreachable at floor 20');
  assert.match(first.model!.note, /model v2/);
  assert.match(first.model!.note, /· d8 ·/, 'the note names the depth the engine actually reached');
  assert.ok((first.searchMs ?? 0) > 0, 'the decision records the real budget it was given');
  assert.equal(first.engineBuild, 'full', 'and which Stockfish build answered');
  assert.ok(uci(first.move).length >= 4);

  const second = await decideBotMove(new Chess(), bot, undefined, fakeEngine as never, 200, null, { deterministic: true });
  assert.equal(uci(second.move), uci(first.move), 'a deterministic v2 decision is reproducible');

  // A failing engine must degrade to the legacy path, never to an illegal or missing move — and it must say
  // why, because a silent fallback makes the builder's inspector (which reports the model) look wrong.
  const brokenEngine = { searchScored: async () => { throw new Error('engine exploded'); } };
  const fallback = await decideBotMove(new Chess(), bot, undefined, brokenEngine as never, 400, null, {});
  assert.ok(fallback.move, 'a broken engine still produces a move through the legacy path');
  assert.equal(fallback.model, undefined);
  assert.match(fallback.fallback ?? '', /engine exploded/);

  // A model that picks a move the board does not have is also a recorded fallback, not a silent one.
  const illegalEngine = { searchScored: async () => ({ best: 'e2e4', lines: [{ uci: 'a7a8', rank: 0, whiteCp: 0, whiteMate: null, pv: ['a7a8'] }], complete: true }) };
  const illegal = await decideBotMove(new Chess(), bot, undefined, illegalEngine as never, 400, null, {});
  assert.equal(illegal.model, undefined);
  assert.match(illegal.fallback ?? '', /not legal here/);

  // ---- the opponent's last capture is a debt, not a baseline ---------------------------------------
  // Equal material; ...Bxc3 takes a knight, so the root is a piece down before the bot moves. The recapture is
  // the engine's best line; a quiet move that never wins the knight back is 13 % worse on win%, i.e. *inside*
  // the 20 % blunder floor, so only the material band can keep it off the board.
  const preCapture = '4k2r/p7/8/4b3/8/2N5/1P2K3/R7 b - - 0 1';
  const debtBoard = new Chess(preCapture);
  const tookKnight = debtBoard.move({ from: 'e5', to: 'c3' });
  assert.equal(tookKnight.captured, 'n', 'the fixture is the capture the debt is about');
  const previousMove = debtBoard.history({ verbose: true }).at(-1)!;
  const debtLines: ScoredLine[] = [
    { uci: 'b2c3', rank: 0, whiteCp: 0, whiteMate: null, pv: ['b2c3'] },
    { uci: 'a1b1', rank: 1, whiteCp: -150, whiteMate: null, pv: ['a1b1'] },
  ];
  const debtEngine = { searchScored: async () => ({ best: 'b2c3', lines: debtLines, complete: true }), buildName: 'lite' };
  const debtBot: BotProfile = {
    ...bot,
    tuning: { ...bot.tuning, modelMaterialFloor: 5, modelMaterialGate4: 100, modelMaterialGate8: 80, modelMaterialGate12: 60 },
  };
  const withDebt = await decideBotMove(debtBoard, debtBot, undefined, debtEngine as never, 200, previousMove, { deterministic: true });
  assert.ok(withDebt.model, 'the v2 path decides this position');
  assert.equal(withDebt.model!.kept.length, 1, 'the move that never wins the knight back is gated');
  assert.ok(!withDebt.model!.kept.includes(1), 'and it is the quiet move, not the recapture');
  assert.match(withDebt.model!.note, /material −1/, 'the note names the material band as the reason');

  // The same position, the same bot, the same engine — only the last move is unknown. Without the debt the root
  // is the reference, so the shuffle ends "level" and stays playable: this is the behaviour being fixed.
  const noDebt = await decideBotMove(debtBoard, debtBot, undefined, debtEngine as never, 200, null, { deterministic: true });
  assert.equal(noDebt.model!.kept.length, 2, 'without the last move both candidates are inside the floor');
  const quietLoss = noDebt.model!.cands.length > 1
    ? lossesFor(noDebt.model!.cands)[1] : 0;
  assert.ok(quietLoss > 5 && quietLoss < 20, `the quiet move clears the material floor and stays inside the win floor (${quietLoss.toFixed(1)} %)`);

  // ---- a mated line is never played, and the note says which tier removed it -----------------------
  // The 23.Rxc6 shape: the best line is already ~5 % win, so a "mated in 1" line is *inside* the 20 % floor by
  // win% — the floor alone would keep it. Only the mate tier can stop it, and the note must say so rather than
  // folding it into `gate (−n)`.
  const mateLines: ScoredLine[] = [
    { uci: 'e2e4', rank: 0, whiteCp: -480, whiteMate: null, pv: ['e2e4'] },
    { uci: 'a2a3', rank: 1, whiteCp: -480, whiteMate: -1, pv: ['a2a3'] },
  ];
  const mateEngine = { searchScored: async () => ({ best: 'e2e4', lines: mateLines, complete: true }), buildName: 'lite' };
  const mated = await decideBotMove(new Chess(), bot, undefined, mateEngine as never, 200, null, { deterministic: true });
  assert.ok(mated.model, 'the v2 path decides');
  assert.deepEqual(mated.model!.kept, [0], 'the mated move is never kept');
  assert.equal(mated.model!.gate.mate, 1, 'the decision counts it');
  assert.match(mated.model!.note, /mate −1/, 'and the note names the mate tier');
  assert.ok(!/gate 20 \(−1/.test(mated.model!.note), 'not as a floor removal');

  // ---- a seen win is played outright, whatever the weights and the temperature say -----------------
  // The mirror of the tiers above: `bxc3` wins a bishop at ply 1, so at 100 % seen the move is *forced* — the
  // model's own distribution and the randomness slider never get a say. The line has to answer back (the rook
  // shuffles), because a one-ply "win" is not evidence of anything.
  const winFen = '4k2r/p7/8/8/8/2b5/1P2K3/R7 w - - 0 1';
  const winBoard = new Chess(winFen);
  const winLines: ScoredLine[] = [
    { uci: 'b2c3', rank: 0, whiteCp: 0, whiteMate: null, pv: ['b2c3', 'h8h7', 'c3c4', 'h7h6'] },
    { uci: 'a1b1', rank: 1, whiteCp: -40, whiteMate: null, pv: ['a1b1', 'h8h7', 'b1a1', 'h7h6'] },
  ];
  const winEngine = { searchScored: async () => ({ best: 'b2c3', lines: winLines, complete: true }), buildName: 'lite' };
  const seesWins: BotProfile = {
    ...bot,
    tuning: { ...bot.tuning, randomness: 100, modelWinSeen4: 100, modelWinSeen8: 95, modelWinSeen12: 90 },
  };
  const convertedMove = await decideBotMove(winBoard, seesWins, undefined, winEngine as never, 200, null, {});
  assert.equal(convertedMove.model?.conversion?.seen, true, 'a ply-1 win is always seen');
  assert.equal(uci(convertedMove.move), 'b2c3', 'and the winning move is played, not sampled');
  assert.match(convertedMove.model!.note, /converted \+3\.00 @p1/);
  // Bands at 0 = the feature is off: the same position is the ordinary policy again.
  const bandsOff: BotProfile = {
    ...bot,
    tuning: { ...bot.tuning, randomness: 100, modelWinSeen4: 0, modelWinSeen8: 0, modelWinSeen12: 0 },
  };
  const unconverted = await decideBotMove(new Chess(winFen), bandsOff, undefined, winEngine as never, 200, null, {});
  assert.equal(unconverted.model?.conversion, undefined, 'bands off: nothing is forced');
  assert.ok(!/converted/.test(unconverted.model!.note), 'and the note says nothing about a win');

  // ---- persistence -----------------------------------------------------------------------------
  const saved = normalizeBot(bot);
  assert.equal(saved.tuning.policy, 'v2');
  assert.ok(saved.modelV2, 'a valid model survives a round-trip');
  assert.equal(saved.modelV2!.w.length, LAYOUT.F);
  assert.equal(saved.tuning.modelFloor, 20);

  const truncated = normalizeBot({ ...bot, modelV2: { ...model, w: model.w.slice(0, 10) } as V2Model });
  assert.equal(truncated.modelV2, undefined, 'a weight vector of the wrong length is rejected');
  assert.equal(truncated.tuning.policy, undefined, 'and the bot falls back to the legacy policy');

  const unset = normalizeBot({ ...bot, tuning: { ...bot.tuning, policy: undefined } });
  assert.equal(unset.tuning.policy, undefined);
  assert.equal(unset.tuning.modelFloor, undefined, 'legacy bots carry no v2 sliders');
  // The win-sight bands are a policy change, so a profile saved before them must load OFF — new bots start at
  // 100 / 95 / 90 (see `blankV2Bot`), which is what `NEW_V2_WIN_SEEN` is for.
  assert.deepEqual({ ...NEW_V2_WIN_SEEN }, { 4: 100, 8: 95, 12: 90 }, 'a new bot starts with the win bands on');
  const legacyBands = normalizeBot({
    ...bot,
    tuning: { ...bot.tuning, modelWinSeen4: undefined, modelWinSeen8: undefined, modelWinSeen12: undefined },
  });
  assert.equal(legacyBands.tuning.modelWinSeen4, 0, 'a profile saved without them plays with them off');
  assert.equal(legacyBands.tuning.modelWinSeen12, 0);
  assert.equal(normalizeBot({ ...bot, tuning: { ...bot.tuning, modelWinSeen4: 250 } }).tuning.modelWinSeen4, 100, 'and the slider clamps');
  assert.equal(normalizeBot(bandsOff).tuning.modelWinSeen4, 0, 'an explicit 0 survives a round-trip');

  // ---- a shared bot file carries the policy, not just the weights ------------------------------------
  // Reported 2026-12-06: "the export json after I save should reflect all the updated settings" — it did not, because
  // the file was the *model* and the gate lives on `BotProfile.tuning`. A bot therefore played with whoever loaded it
  // had as defaults. The file the builder writes now carries both, with the model still at the top level.
  const tuned: BotProfile = {
    ...bot,
    name: 'Shared Bot',
    description: 'Borrowed style',
    tuning: {
      ...bot.tuning,
      randomness: 70,
      modelFloor: 15, modelLeak: 90, modelBlunderLevel: 100, modelRepeatPenalty: 30,
      modelMaterialFloor: 3, modelMaterialGate4: 100, modelMaterialGate8: 80, modelMaterialGate12: 60,
      modelWinSeen4: 100, modelWinSeen8: 95, modelWinSeen12: 90,
    },
  };
  const sharedFile = sharedBotFile(tuned.modelV2!, {
    name: tuned.name, description: tuned.description, tuning: tuned.tuning,
  });
  assert.equal(sharedFile.w.length, LAYOUT.F, 'the model keeps its own shape at the top level');
  assert.equal(sharedFile.bot.format, SHARED_BOT_FORMAT);
  assert.equal(sharedFile.bot.version, SHARED_BOT_VERSION);
  assert.equal(sharedFile.bot.name, 'Shared Bot');
  assert.equal(sharedFile.bot.tuning.modelMaterialFloor, 3, 'the material floor travels with the model');
  assert.equal(sharedFile.bot.tuning.modelFloor, 15);
  assert.equal(sharedFile.bot.tuning.modelWinSeen4, 100);
  assert.equal(sharedFile.bot.tuning.randomness, 70);

  // Reading it back, and through `normalizeBot` (what a save runs), reproduces the bot that was shared.
  const sharedRead = readSharedBotFile(JSON.parse(JSON.stringify(sharedFile)));
  assert.ok(sharedRead.bot, 'the bot block comes back');
  const rebuilt = normalizeBot({
    ...tuned, modelV2: sharedRead.model, tuning: { ...tuned.tuning, ...sharedRead.bot!.tuning },
  });
  assert.equal(rebuilt.tuning.policy, 'v2');
  assert.equal(rebuilt.tuning.modelMaterialFloor, 3);
  assert.equal(rebuilt.tuning.modelFloor, 15);
  assert.equal(rebuilt.tuning.modelWinSeen12, 90);

  // A bare model file — what the project used to write — still loads, with no gate to apply.
  const bareModel = readSharedBotFile(bot.modelV2!);
  assert.equal(bareModel.bot, undefined, 'a model export has no bot block');
  assert.equal(bareModel.model.w.length, LAYOUT.F);

  // Hostile or hand-edited input: sliders clamp, non-numbers are dropped (the model's own value then stands), an
  // unknown format and a newer version are refused instead of half-loaded, and junk is not a model at all.
  const wildFile = JSON.parse(JSON.stringify(sharedFile));
  wildFile.bot.tuning = { ...wildFile.bot.tuning, modelMaterialFloor: 250, modelLeak: -40, modelFloor: 'nonsense' };
  const wild = readSharedBotFile(wildFile);
  assert.equal(wild.bot!.tuning.modelMaterialFloor, 100, 'an out-of-range slider clamps');
  assert.equal(wild.bot!.tuning.modelLeak, 0, 'and a negative clamps the other way');
  assert.equal(wild.bot!.tuning.modelFloor, undefined, 'a non-number is dropped');
  assert.throws(() => readSharedBotFile({ ...sharedFile, bot: { ...sharedFile.bot, format: 'someone-else/bot' } }), /not a shared v2 bot/);
  assert.throws(() => readSharedBotFile({ ...sharedFile, bot: { ...sharedFile.bot, version: 99 } }), /newer build/);
  assert.throws(() => readSharedBotFile({ hello: 'world' }), /not a Motif Chess Studio v2 model/);


  // ---- a v2 move's budget survives the event cap --------------------------------------------------
  // The reported 2026-12-06 case, in miniature: an event with a "Thorough (1000 ms)" cap. A legacy bot is
  // bounded by the cap, but a v2 bot's whole policy is one ranked pass, so the pass may not be starved below
  // the builder inspector's own — otherwise the tournament measures a weaker bot than the report describes.
  const legalEngine = {
    buildName: 'lite',
    search: async (fen: string) => new Chess(fen).moves({ verbose: true }).map((move) => uci(move)),
    searchScored: async (fen: string) => {
      const lines = new Chess(fen).moves({ verbose: true }).map((move, rank) => {
        const line = uci(move);
        return { uci: line, rank, whiteCp: 0, whiteMate: null, pv: [line], depth: 9 };
      });
      return { best: lines[0]?.uci ?? null, lines, complete: true };
    },
  } as never;
  const control = { primary: { minutes: 5, increment: 3, moves: 'G' as const }, secondary: { minutes: 5, increment: 3, moves: 'G' as const } };
  const hooks = { isStopped: () => false, waitIfPaused: async () => {} };
  const v2Game = await playGame({
    white: { kind: 'bot', bot }, black: { kind: 'bot', bot: { ...bot, id: 'v2-arena-b', name: 'Arena v2 b' } },
    books: [], control, engine: legalEngine, searchCapMs: 1000, speedScale: 1, maxMoves: 2, ...hooks,
  });
  assert.ok(v2Game, 'the v2 game completes');
  assert.equal(v2Game!.searchCapMs, 1000, 'the game records the event cap');
  assert.equal(v2Game!.speedScale, 1);
  assert.ok(v2Game!.moves.length > 0);
  assert.ok(
    v2Game!.moves.every((move) => (move.searchMs ?? 0) >= V2_MIN_BUDGET_MS),
    `every v2 move got at least the inspector's pass (${v2Game!.moves.map((move) => move.searchMs).join(', ')} against a 1000 ms cap)`,
  );
  assert.ok(v2Game!.moves.some((move) => /model v2/.test(move.tacticalNote ?? '')), 'the v2 policy really decided those moves');
  assert.ok(v2Game!.moves.some((move) => /· d9 ·/.test(move.tacticalNote ?? '')), 'and their notes carry the realised depth');
  assert.ok(v2Game!.moves.every((move) => move.engineBuild === 'lite'), 'every move names the build that decided it');

  // ---- a v2 pass starts cold, like the builder's report ----------------------------------------------
  // The report is a fresh analyser worker's pass; a game shares one worker (and a tournament pool shares it across
  // games), whose transposition table reorders near-equal losing moves. Measured 2026-12-06 (`40...Rc5`): the same
  // 2.5 s depth-12 pass ranked `Nd5` first warm and `Ke8` first cold, moving a move's win% loss from 2.8 % to 8.7 % —
  // across a 3 % material floor. So the v2 policy clears the table before its ranked pass.
  {
    const order: string[] = [];
    const coldEngine = {
      newGame: async () => { order.push('newgame'); },
      searchScored: async () => {
        order.push('search');
        return { best: 'a2a3', lines: [{ uci: 'a2a3', rank: 1, whiteCp: 0, whiteMate: null, pv: ['a2a3'] }], complete: true };
      },
    };
    const cold = await decideBotMove(new Chess(), bot, undefined, coldEngine as never, 2500, null, { deterministic: true });
    assert.ok(cold.model, 'the v2 path decided');
    assert.deepEqual(order.slice(0, 2), ['newgame', 'search'], 'the table is cleared before the ranked pass');
    // A fake without `newGame` still works: the policy asks, it never requires.
    const plainEngine = {
      searchScored: async () => ({ best: 'a2a3', lines: [{ uci: 'a2a3', rank: 1, whiteCp: 0, whiteMate: null, pv: ['a2a3'] }], complete: true }),
    };
    const plain = await decideBotMove(new Chess(), bot, undefined, plainEngine as never, 2500, null, { deterministic: true });
    assert.ok(plain.model, 'and an engine without the reset still decides');
  }

  // The floor is a v2 rule, not a tournament rule: a legacy bot still obeys the cap.
  const legacyBot: BotProfile = { ...bot, id: 'v1-arena', name: 'Arena v1', modelV2: undefined, tuning: { ...bot.tuning, policy: undefined } };
  const v1Game = await playGame({
    white: { kind: 'bot', bot: legacyBot }, black: { kind: 'bot', bot: { ...legacyBot, id: 'v1-arena-b', name: 'Arena v1 b' } },
    books: [], control, engine: legalEngine, searchCapMs: 200, speedScale: 1, maxMoves: 1, ...hooks,
  });
  assert.ok(v1Game && v1Game.moves.length > 0);
  assert.ok(
    v1Game!.moves.every((move) => (move.searchMs ?? 0) <= 200),
    `a legacy bot still obeys the cap (${v1Game!.moves.map((move) => move.searchMs).join(', ')})`,
  );
}

// ---- the position inspector: the same pipeline, reported step by step -----------------------------
{
  // A hand-built model with three deliberate weights: motif 3 liked, motif 5 disliked (hidden), rank-1 liked.
  const weights = new Array<number>(LAYOUT.F).fill(0);
  weights[LAYOUT.offSf + 0] = 0.6;
  weights[LAYOUT.offA + 3] = 1.5;
  weights[LAYOUT.offB + 5] = -0.75;
  const inspected = normalizeV2Model({
    version: 1,
    cfg: { sf: true, traj: false, move: true, motifA: true, motifB: true, ctx: false, phase: false, progress: false },
    motifIds: MOTIF_IDS,
    w: weights,
    lam: DEFAULT_LAM,
    depth: 12,
    multipv: 10,
    calibration: { ...DEFAULT_V2_CALIBRATION, floor: 20, leak: 0, blunderLevel: 0 },
  });
  assert.ok(inspected, 'the hand-built model validates');

  // best / a small slip / a losing move, all legal in the middlegame FEN.
  const inspCands: V2Cand[] = [
    cand('a1b1', 10, 1, 1 << 3, (1 << 3) | (1 << 5), { san: 'Rb1' }),
    cand('c3b5', -40, 2, 0, 0, { san: 'Nb5' }),
    cand('d3h7', -320, 3, 0, 0, { san: 'Bxh7' }),
  ];
  const inspection = inspectCandidates({
    fen: MID_FEN, color: 'w', model: inspected!, cands: inspCands, randomness: 55, engineBuild: 'lite',
  });
  assert.equal(inspection.summary.n, 3);
  assert.equal(inspection.summary.floor, 20, 'the floor comes from the model');
  assert.equal(inspection.summary.engineLines, 3, 'the report says how many engine lines it saw');
  assert.equal(inspection.summary.engineDepth, 12, 'and how deep they were');
  assert.equal(inspection.summary.engineBuild, 'lite', 'the report names the Stockfish build it used');
  assert.match(inspection.notes[0], /Stockfish 19 lite/, 'in the note too, so it is comparable with a game move');
  assert.match(inspection.notes[0], /Book moves never reach the model/, 'the report states its own scope');
  assert.equal(inspection.candidates[2].verdict, 'gated', 'a move past the floor is blunder gated');
  assert.equal(inspection.candidates[2].playWeight, 0, 'and carries no play weight');
  assert.ok(inspection.candidates[2].loss > 20);
  const keptWeight = inspection.candidates.reduce((sum, entry) => sum + entry.playWeight, 0);
  assert.ok(Math.abs(keptWeight - 1) < 1e-9, 'the play weights are a distribution over the survivors');
  for (const entry of inspection.candidates) {
    const total = entry.contributions.reduce((sum, family) => sum + family.value, 0);
    assert.ok(Math.abs(total - entry.score) < 1e-9, `w · x splits exactly across families (${entry.san})`);
  }
  const pills = inspection.candidates[0].pills;
  const liked = pills.find((pill) => pill.id === MOTIF_IDS[3]);
  const hidden = pills.find((pill) => pill.id === MOTIF_IDS[5]);
  assert.ok(liked && !liked.hidden && Math.abs(liked.weight - 1.5) < 1e-9, 'a motif the model likes is a positive pill');
  assert.ok(hidden && hidden.hidden && Math.abs(hidden.weight + 0.75) < 1e-9, 'a motif only visible at the end of the PV is a hidden pill');
  assert.deepEqual(inspection.candidates[0].hidden, [hidden!.label]);
  assert.equal(inspection.summary.temperature, temperatureOf(55));
  const favourite = inspection.candidates[inspection.favouriteIndex];
  assert.ok(favourite.kept, 'the most likely move always comes from the play pool');
  assert.equal(favourite.playWeight, Math.max(...inspection.candidates.map((entry) => entry.playWeight)));
  assert.ok(inspection.notes.length >= 4, 'the report explains how the weights were arrived at');
  assert.match(inspection.candidates[2].explain, /gated/);
  assert.equal(inspection.summary.draws, REPORT_GATE_DRAWS, 'the play weights state how many gate draws they average');
  assert.ok(inspection.notes.some((note) => /averages \d+ seeded gate draws/.test(note)), 'and that the sliders move them');
  assert.equal(evalLabelOf({ cp: 120 }), '+1.20');
  assert.equal(evalLabelOf({ cp: 0 }), '0.00');
  assert.equal(evalLabelOf({ cp: 2950, mate: 5 }), '#5');
  assert.equal(evalLabelOf({ cp: -2950, mate: -5 }), '-#5');

  // Every Play-style slider must move the reported weights. A slider whose only effect is a caption is
  // indistinguishable from a broken one — which is how "Leak through the floor" and "Move randomness" read
  // before this: the gate ran a fixed RNG (so a below-floor move was always 0 %) and the pool was reported
  // before the temperature draw (so T moved nothing).
  const inspectWith = (over: Partial<Parameters<typeof inspectCandidates>[0]>) =>
    inspectCandidates({ fen: MID_FEN, color: 'w', model: inspected!, cands: inspCands, randomness: 55, ...over });

  const noLeak = inspectWith({ leakPercent: 0 });
  const leaky = inspectWith({ leakPercent: 60 });
  assert.equal(noLeak.candidates[2].playWeight, 0, 'leak 0 keeps a below-floor move unreachable');
  assert.equal(noLeak.candidates[2].keepChance, 0);
  assert.equal(noLeak.summary.leaked, 0);
  assert.ok(leaky.candidates[2].playWeight > 0.02, 'raising the leak gives the below-floor move a play weight');
  assert.ok(Math.abs(leaky.candidates[2].keepChance - 0.6) < 0.08, 'and its keep chance follows the slider');
  assert.equal(leaky.summary.leaked, 1, 'the report counts the below-floor move that can now leak in');
  assert.ok(leaky.candidates[0].playWeight < noLeak.candidates[0].playWeight, 'a leaking blunder takes weight from the good move');
  assert.ok(Math.abs(leaky.candidates.reduce((sum, entry) => sum + entry.playWeight, 0) - 1) < 1e-9, 'the weights stay a distribution');

  // Material banding: the band's chance *is* the leak, and it is visible in the reported play weight.
  const libFen = 'r3k3/8/8/8/8/8/8/R3K3 w - - 0 1';
  const libCands: V2Cand[] = [
    cand('a1a2', 0, 1, 0, 0, { pv: ['a1a2'], san: 'Ra2' }),
    cand('a1a7', -300, 2, 0, 0, { pv: ['a1a7', 'a8a7'], san: 'Ra7' }),
  ];
  const libWith = (over: Partial<Parameters<typeof inspectCandidates>[0]>) =>
    inspectCandidates({ fen: libFen, color: 'w', model: inspected!, cands: libCands, randomness: 55, ...over });
  const materialOff = libWith({});
  assert.equal(materialOff.summary.materialFloor, 0, 'the material gate is off until the floor says otherwise');
  assert.equal(materialOff.summary.materialErrors, 0);
  assert.equal(materialOff.candidates[1].material?.deficit, 5, 'the report still shows the line ends a rook down');
  assert.equal(materialOff.candidates[1].material?.band, 4, 'lost by ply 2, so band 4');
  assert.equal(materialOff.candidates[1].material?.error, false);
  const materialOn = libWith({ materialFloorPercent: 5, materialGate4: 100, materialGate8: 80, materialGate12: 60 });
  assert.equal(materialOn.summary.materialFloor, 5);
  assert.equal(materialOn.summary.materialErrors, 1, 'one line ends down material by more than the floor');
  assert.equal(materialOn.candidates[1].material?.gate, 1, 'band 4 blocks it outright');
  assert.equal(materialOn.candidates[1].verdict, 'gated');
  assert.equal(materialOn.candidates[1].playWeight, 0, 'a ply-4 material error at 100 % is never played');
  assert.equal(materialOn.summary.materialGated, 1);
  assert.equal(materialOn.summary.blunderGated, 0, 'the removal is attributed to the material band, not the floor');
  assert.equal(materialOff.summary.blunderGated, 1, 'with the gate off the same move is removed by the floor');
  assert.match(materialOn.candidates[1].explain, /Material: the line ends/);
  // The material gate is not waiting for the win% floor: with a floor of 60 the rook move is *inside* it and
  // is still blocked, which is the report that produced this rule (Rxb4: -6 % win, -2 material at ply 4).
  const insideFloor = libWith({ floor: 60, materialFloorPercent: 5, materialGate4: 100 });
  assert.ok(insideFloor.candidates[1].loss <= 60, 'the move is inside the win% floor here');
  assert.equal(insideFloor.candidates[1].playWeight, 0, 'and the material band still blocks it');
  assert.match(insideFloor.candidates[1].explain, /material band blocks it every time/);
  // The best line can end down material and is still never a material error: every loss is measured against it,
  // so its own loss is 0 and no positive floor can reach it (which is also what keeps a sound sacrifice alive).
  const bestCands: V2Cand[] = [
    cand('a1a7', 0, 1, 0, 0, { pv: ['a1a7', 'a8a7'], san: 'Ra7' }),
    cand('a1a2', -300, 2, 0, 0, { pv: ['a1a2'], san: 'Ra2' }),
  ];
  const bestReport = inspectCandidates({
    fen: libFen, color: 'w', model: inspected!, cands: bestCands, randomness: 55, materialFloorPercent: 5, materialGate4: 100,
  });
  assert.equal(bestReport.summary.baseWin, winPercentOf(0), 'the base is the best line\'s own win%');
  assert.equal(bestReport.candidates[0].material?.deficit, 5, 'the best line does end a rook down');
  assert.equal(bestReport.candidates[0].material?.error, false, 'but a best move is never a material error');
  assert.equal(bestReport.candidates[0].kept, true, 'and it is never material-gated');
  assert.ok(bestReport.candidates[0].playWeight > 0);
  const materialLeaky = libWith({ materialFloorPercent: 5, materialGate4: 0 });
  assert.ok(materialLeaky.candidates[1].playWeight > 0.02, 'band 4 at 0 % lets the same move through');
  assert.ok(materialLeaky.candidates[0].playWeight < materialOn.candidates[0].playWeight, 'and it takes weight from the good move');
  // An unread line is reported as unread. A one-ply PV cannot hold a material event, so the tier passes no
  // judgement — and the row must say that instead of looking clean (the `31.Nc6` report: gated here, played
  // in the game, because the game's pricing call answered with a stub).
  const stubCands: V2Cand[] = [
    cand('a1a2', 0, 1, 0, 0, { pv: ['a1a2', 'a8a7', 'a2a3', 'a7a8'], san: 'Ra2' }),
    cand('a1a7', -300, 2, 0, 0, { pv: ['a1a7'], san: 'Ra7' }),
  ];
  const stubReport = inspectCandidates({
    fen: libFen, color: 'w', model: inspected!, cands: stubCands, randomness: 55, materialFloorPercent: 5, materialGate4: 100,
  });
  assert.equal(stubReport.candidates[0].material?.short, false, 'a four-ply line is read');
  assert.equal(stubReport.candidates[1].material?.short, true, 'a one-ply line is unread');
  assert.equal(stubReport.candidates[1].material?.deficit, 0);
  assert.equal(stubReport.candidates[1].material?.error, false);
  assert.equal(stubReport.candidates[1].materialShort, true, 'and the row carries the reason');
  assert.equal(stubReport.summary.materialUnread, 1);
  assert.equal(stubReport.summary.materialErrors, 0, 'an unread line is not a verdict either way');
  assert.match(stubReport.candidates[1].explain, /unread, not clean/);
  assert.match(stubReport.candidates[1].material!.label, /too short to read/);
  assert.ok(stubReport.notes.some((note) => /too short or unreadable for the material walk/.test(note)));
  // A candidate with no readable line at all is flagged the same way (`materialUnread`), never left blank.
  const blankReport = inspectCandidates({
    fen: libFen, color: 'w', model: inspected!, randomness: 55, materialFloorPercent: 5,
    cands: [cand('a1a2', 0, 1, 0, 0, { pv: ['a1a2', 'a8a7', 'a2a3', 'a7a8'] }), cand('a1a7', -300, 2, 0, 0, { pv: [] })],
  });
  assert.equal(blankReport.candidates[1].material, undefined, 'nothing was measured');
  assert.equal(blankReport.candidates[1].materialUnread, true);
  assert.equal(blankReport.summary.materialUnread, 1);
  assert.match(blankReport.candidates[1].explain, /no readable line/);
  assert.equal(libWith({ materialFloorPercent: 40 }).summary.materialErrors, 0, 'a floor above the move\'s win% error is not an error');
  // The floor is compared with the move's own win% loss: the same rook-losing line is untouched at a 12 % floor
  // and blocked at 5 % (the reported Rxb4 shape: -6 % win, -2 material).
  const closeCands: V2Cand[] = [
    cand('a1a2', 0, 1, 0, 0, { pv: ['a1a2'], san: 'Ra2' }),
    cand('a1b1', -100, 2, 0, 0, { pv: ['a1a7', 'a8a7'], san: 'Ra7' }),
  ];
  const closeWith = (floor: number) => inspectCandidates({
    fen: libFen, color: 'w', model: inspected!, cands: closeCands, randomness: 55, materialFloorPercent: floor,
  }).candidates[1];
  const high = closeWith(12);
  assert.ok(high.loss < 12, `the rook line is a small error (${high.loss.toFixed(1)} win%)`);
  assert.equal(high.material?.deficit, 5, 'and it still ends a rook down');
  assert.equal(high.material?.error, false, 'a 12 % floor does not reach it');
  assert.ok(high.playWeight > 0, 'so it stays playable');
  const low = closeWith(5);
  assert.equal(low.material?.error, true, 'a 5 % floor does');
  assert.equal(low.playWeight, 0, 'and band 4 blocks it outright');

  // The opponent's last capture, reported: a FEN cannot record the last move, so the debt is an input — and the
  // report must price the same reference parity the live decision was given.
  const debtFen = '4k2r/p7/8/8/8/2b5/1P2K3/R7 w - - 0 1';
  const debtCands: V2Cand[] = [
    cand('b2c3', 0, 1, 0, 0, { pv: ['b2c3'], san: 'bxc3' }),
    cand('a1b1', -150, 2, 0, 0, { pv: ['a1b1'], san: 'Rb1' }),
  ];
  const debtInspect = (over: Partial<Parameters<typeof inspectCandidates>[0]>) => inspectCandidates({
    fen: debtFen, color: 'w', model: inspected!, cands: debtCands, randomness: 55,
    materialFloorPercent: 5, materialGate4: 100, materialGate8: 80, materialGate12: 60, ...over,
  });
  const debtBlind = debtInspect({});
  assert.equal(debtBlind.candidates[1].material?.deficit, 0, 'without the last move the shuffle reads as level');
  assert.equal(debtBlind.candidates[1].material?.error, false);
  assert.ok(debtBlind.candidates[1].playWeight > 0, 'so it stays playable — the reported hole');
  const debtSeen = debtInspect({ materialDebt: 300 });
  assert.equal(debtSeen.candidates[0].material?.debt, 3, 'the report carries the debt in pawns');
  assert.equal(debtSeen.candidates[0].material?.base, 0, 'and the parity every deficit is measured against');
  assert.equal(debtSeen.candidates[0].material?.deficit, 0, 'the recapture is still level');
  assert.equal(debtSeen.candidates[1].material?.deficit, 3, 'the shuffle now ends a piece down');
  assert.equal(debtSeen.candidates[1].material?.error, true);
  assert.equal(debtSeen.candidates[1].playWeight, 0, 'and band 4 blocks it outright');
  assert.equal(debtSeen.summary.materialGated, 1);
  assert.match(debtSeen.candidates[1].material!.label, /debt \+3\.00 → base 0\.00/);
  assert.match(debtSeen.candidates[1].explain, /pre-capture parity/);
  assert.ok(debtSeen.notes.some((note) => /last move was a capture/.test(note)), 'and the report says what it was told');

  // The mate tier, reported: a mated line is a row with no play weight, its own verdict, and a note that says
  // why the rank printed beside it means nothing — which is the answer to "the game said SF #7, the report
  // does not even list it".
  const mateCands: V2Cand[] = [
    cand('a1b1', -480, 1, 0, 0, { san: 'Rb1' }),
    cand('c3b5', -480, 2, 0, 0, { san: 'Nb5', mate: -1 }),
  ];
  const mateReport = inspectCandidates({ fen: MID_FEN, color: 'w', model: inspected!, cands: mateCands, randomness: 55 });
  assert.equal(mateReport.candidates[1].mateGated, true);
  assert.equal(mateReport.candidates[1].mateIn, 1);
  assert.equal(mateReport.candidates[1].matePly, 1, 'mated in 1 is one ply');
  assert.equal(mateReport.candidates[1].mateBand, 4);
  assert.equal(mateReport.candidates[1].kept, false);
  assert.equal(mateReport.candidates[1].playWeight, 0, 'a ply-4 mate carries no play weight at 100 %');
  assert.equal(mateReport.candidates[1].surviveChance, 0, 'and no leak or blindness can reach it');
  assert.match(mateReport.candidates[1].explain, /gets mated in 1 \(ply 1 → the ≤4 band blocks 100\.0%\)/);
  assert.equal(mateReport.summary.mateGated, 1);
  assert.equal(mateReport.summary.mateBlocked, 1);
  assert.equal(mateReport.summary.blunderGated, 0, 'the removal is not counted as a floor removal');
  assert.ok(mateReport.notes.some((note) => /scores the same/.test(note)), 'the note explains the tie');

  // A distant mate is banded, so it keeps a play weight: that is the knob the user asked for.
  const distantCands: V2Cand[] = [
    cand('a1b1', -480, 1, 0, 0, { san: 'Rb1' }),
    cand('c3b5', -480, 2, 0, 0, { san: 'Nb5', mate: -5 }),
  ];
  const distant = inspectCandidates({ fen: MID_FEN, color: 'w', model: inspected!, cands: distantCands, randomness: 55 });
  assert.equal(distant.candidates[1].mateBand, 12, 'mated in 5 is ply 9');
  assert.ok(Math.abs(distant.candidates[1].surviveChance - 0.4) < 0.02, 'and the ply-12 band leaves it 40 %');
  assert.ok(distant.candidates[1].playWeight > 0.1, 'so a distant mate is playable — by the band, not by the leak');
  assert.match(distant.candidates[1].explain, /plays|played/);
  // The bands are their own axis: a material floor of 0 turns material banding off, never mate banding.
  const noFloor = gateConfigFor(inspected!, { materialFloorPercent: 0, materialGate4: 50, materialGate8: 40, materialGate12: 30 });
  assert.equal(noFloor.config.material, undefined, 'floor 0 leaves material alone');
  assert.deepEqual(noFloor.config.mate?.gate, { 4: 0.5, 8: 0.4, 12: 0.3 }, 'but the bands still govern mates');

  // Win conversion, reported: a seen win is 100 % of the play weight, and the bands still move it.
  const winFen = '4k2r/p7/8/8/8/2b5/1P2K3/R7 w - - 0 1';
  const winCands: V2Cand[] = [
    cand('a1b1', 0, 1, 0, 0, { san: 'Rb1', pv: ['a1b1', 'h8h7', 'b1a1', 'h7h6'] }),
    cand('b2c3', 0, 2, 0, 0, { san: 'bxc3', pv: ['b2c3', 'h8h7', 'c3c4', 'h7h6'] }),
  ];
  const winReport = inspectCandidates({
    fen: winFen, color: 'w', model: inspected!, cands: winCands, randomness: 55,
    winSeen4: 100, winSeen8: 95, winSeen12: 90,
  });
  assert.equal(winReport.candidates[1].converted, true, 'bxc3 is the win');
  assert.equal(winReport.candidates[1].winPly, 1);
  assert.equal(winReport.candidates[1].winBand, 4);
  assert.equal(winReport.candidates[1].seenChance, 1);
  assert.ok(winReport.candidates[1].playWeight > 0.99, 'a ply-4 win at 100 % is played every draw');
  assert.equal(winReport.summary.conversions, 1);
  assert.match(winReport.candidates[1].explain, /wins \+3\.00 by ply 1 \(band ≤4, seen 100\.0% of these\)/);
  assert.ok(winReport.notes.some((note) => /A win is on the table/.test(note)), 'and the report says what it forced');
  // Bands off: byte-for-byte the ordinary report, with no win note at all.
  const noForce = inspectCandidates({ fen: winFen, color: 'w', model: inspected!, cands: winCands, randomness: 55 });
  assert.equal(noForce.candidates[1].converted, false);
  assert.equal(noForce.summary.conversions, 0);
  assert.ok(!noForce.notes.some((note) => /A win is on the table|win-sight bands are/i.test(note)));


  const loose = inspectWith({ floor: 60 });
  const strict = inspectWith({ floor: 0 });
  assert.ok(strict.summary.gated > loose.summary.gated, 'the floor decides what is gated');
  assert.equal(strict.candidates[1].playWeight, 0, 'a move inside the loose floor is gated by the strict one');
  assert.ok(loose.candidates[1].playWeight > 0);

  // Move randomness: the reported weight is the chance the move is played, so temperature must move it.
  const cold = inspectWith({ randomness: 0 });
  const hot = inspectWith({ randomness: 100 });
  assert.equal(cold.favouriteIndex, hot.favouriteIndex, 'temperature does not change the model, only the draw');
  assert.ok(cold.candidates[cold.favouriteIndex].playWeight > hot.candidates[hot.favouriteIndex].playWeight + 0.02, 'low T sharpens toward the favourite');
  const other = hot.candidates.findIndex((entry, index) => index !== hot.favouriteIndex && entry.playWeight > 0);
  assert.ok(other >= 0 && hot.candidates[other].playWeight > cold.candidates[other].playWeight, 'high T flattens it');

  // Motif blindness: the same below-floor move becomes reachable without any leak, priced by the miss rate.
  const blindModel = normalizeV2Model({
    ...inspected!,
    calibration: { ...inspected!.calibration, leak: 0, blunderLevel: 1 },
    missRates: new Array<number>(30).fill(0.5),
    missGlobal: 0.5,
  })!;
  const blindInspect = inspectCandidates({
    fen: MID_FEN, color: 'w', model: blindModel, cands: inspCands, randomness: 55, leakPercent: 0, blunderLevelPercent: 50,
  });
  assert.ok(blindInspect.candidates[2].playWeight > 0, 'blindness alone can keep a below-floor move');
  assert.ok(blindInspect.candidates[2].surviveChance > 0, 'and the row names the chance it is missed');
  assert.equal(inspectWith({ blunderLevelPercent: 0 }).candidates[2].playWeight, 0, 'blindness 0 removes that route');
}

// ---- the candidate pool: what the model was fitted on is what it plays from ------------------------
{
  // Training prices the MultiPV list **plus** the moves discovered outside it. Play can only match that if
  // the batch reaches the engine, so both halves of the contract are asserted here.
  const calls: { depth: number; multipv: number; searchmoves?: string[] }[] = [];
  const line = (uci: string, cp: number, depth: number) => ({ uci, cp, depth, pv: [uci] });
  const recordingAnalyser = {
    analyse: async (_fen: string, options: { depth: number; multipv: number; searchmoves?: string[] }) => {
      calls.push({ depth: options.depth, multipv: options.multipv, ...(options.searchmoves ? { searchmoves: options.searchmoves } : {}) });
      if (options.searchmoves?.length) return options.searchmoves.map((uci, index) => line(uci, -20 - index, options.depth));
      // A wider-than-MultiPV list is the shallow scan; the narrow one is the main pass.
      if (options.multipv > 3) {
        return [line('a1b1', 10, options.depth), line('c3b5', 5, options.depth), line('d3h7', 0, options.depth),
          line('h2h4', -10, options.depth), line('g2g3', -15, options.depth)];
      }
      return [line('a1b1', 10, options.depth), line('c3b5', 5, options.depth), line('d3h7', 0, options.depth)];
    },
  };
  const discoveredPool = await analyseCandidates(MID_FEN, 'w', recordingAnalyser, { depth: 10, multipv: 3, needB: false, discover: 2 });
  assert.equal(calls.length, 3, 'a discovered pool costs three engine calls (MultiPV, shallow scan, batch)');
  assert.equal(calls[0].multipv, 3);
  assert.ok(calls[1].depth <= 4, 'the extra scan is shallow');
  assert.deepEqual(calls[2].searchmoves, ['h2h4', 'g2g3'], 'and the extras are priced in one batched searchmoves call');
  assert.equal(discoveredPool.cands.length, 5, 'the pool is the MultiPV list plus the discovered extras');
  assert.equal(discoveredPool.cands.filter((cand) => cand.rank === 0 && cand.discovered).length, 2);
  assert.equal(discoveredPool.cands.find((cand) => cand.uci === 'h2h4')?.discovered, true);

  // A stub line — what a warm worker can return from the ~200 ms pricing floor — is re-priced in that same
  // batch, and only its *PV* is taken: the ranked pass owns the score every floor is measured against.
  {
    const calls: { searchmoves?: string[] }[] = [];
    const stubAnalyser = {
      analyse: async (_fen: string, options: { depth: number; multipv: number; searchmoves?: string[] }) => {
        calls.push({ ...(options.searchmoves ? { searchmoves: options.searchmoves } : {}) });
        if (options.searchmoves?.length) {
          return [
            { uci: 'a1b1', cp: -420, depth: options.depth, pv: ['a1b1', 'h7h6', 'b1a1', 'h6h5'] },
            { uci: 'c3b5', cp: -90, depth: options.depth, pv: ['c3b5', 'h7h6', 'b5c7', 'h6h5'] },
          ];
        }
        return [
          { uci: 'a1b1', cp: -400, depth: options.depth, pv: ['a1b1'] },                                  // the stub
          { uci: 'c3b5', cp: -80, depth: options.depth, pv: ['c3b5', 'h7h6', 'b5c7', 'h6h5'] },          // readable
        ];
      },
    };
    const repriced = await analyseCandidates(MID_FEN, 'w', stubAnalyser, { depth: 10, multipv: 2, needB: false, minPv: 4 });
    assert.equal(calls.length, 2, 'one extra call, and only for the stub');
    assert.deepEqual(calls[1].searchmoves, ['a1b1'], 'the stub rides the pricing batch');
    assert.equal(repriced.cands.length, 2, 'a re-priced line is extended, never duplicated');
    assert.equal(repriced.cands[0].pv.length, 4, 'the stub now has a line the material walk can read');
    assert.equal(repriced.cands[0].cp, -400, 'the ranked score is not rewritten by a top-up');
    assert.equal(repriced.cands[0].rank, 1, 'and neither is the rank');
    assert.equal(repriced.cands[1].pv.length, 4, 'a readable line is left exactly as it was');
    assert.equal(calls[1].searchmoves?.length, 1, 'and is not asked for twice');

    // With no `minPv` nothing is re-priced: training paths and callers that never read material pay nothing.
    const untouched = await analyseCandidates(MID_FEN, 'w', stubAnalyser, { depth: 10, multipv: 2, needB: false });
    assert.equal(untouched.cands[0].pv.length, 1, 'no minPv, no re-price');
  }
  {
    // A pricing batch that *still* answers with one move gets one dedicated re-price (`reprice`, a longer floor):
    // an unread line must not survive as "clean" — or, worse, as a ply-1 "win" — because the cheap call was unlucky.
    const calls: { searchmoves?: string[]; reprice?: boolean }[] = [];
    const stubborn = {
      analyse: async (_fen: string, options: { depth: number; multipv: number; searchmoves?: string[]; reprice?: boolean }) => {
        calls.push({
          ...(options.searchmoves ? { searchmoves: options.searchmoves } : {}),
          ...(options.reprice ? { reprice: true } : {}),
        });
        if (options.searchmoves?.length) {
          return options.reprice
            ? [{ uci: 'a1b1', cp: -420, depth: options.depth, pv: ['a1b1', 'h7h6', 'b1a1', 'h6h5'] }]
            : [{ uci: 'a1b1', cp: -420, depth: options.depth, pv: ['a1b1'] }];
        }
        return [{ uci: 'a1b1', cp: -400, depth: options.depth, pv: ['a1b1'] }];
      },
    };
    const rescued = await analyseCandidates(MID_FEN, 'w', stubborn, { depth: 10, multipv: 1, needB: false, minPv: 4 });
    assert.equal(calls.length, 3, 'ranked pass, pricing batch, then one re-price');
    assert.equal(calls[1].reprice, undefined, 'the batch is not a re-price');
    assert.equal(calls[2].reprice, true, 'the straggler gets the longer floor');
    assert.deepEqual(calls[2].searchmoves, ['a1b1'], 'and only the straggler is asked for');
    assert.equal(rescued.cands[0].pv.length, 4, 'the line is finally readable');
    assert.equal(rescued.cands.length, 1, 'never duplicated');
    assert.equal(rescued.cands[0].cp, -400, 'and the ranked score is still the pass’s own');
  }

  // The play adapter must forward that batch, or the extras are dropped and the bot sees only the MultiPV list.
  const recorded: { searchmoves?: string[]; ms: number }[] = [];
  const fakeEngine = {
    searchScored: async (_fen: string, _depth: number, _multipv: number, ms: number, options?: { searchmoves?: string[] }) => {
      recorded.push({ ms, ...(options?.searchmoves ? { searchmoves: options.searchmoves } : {}) });
      return { best: 'a1b1', lines: [{ uci: 'a1b1', rank: 0, whiteCp: 0, whiteMate: null, pv: ['a1b1'] }], complete: true };
    },
  };
  const playAnalyser = createPlayAnalyser(fakeEngine as never, 600);
  await playAnalyser.analyse(MID_FEN, { depth: 10, multipv: 2, searchmoves: ['h2h4', 'g2g3'] });
  assert.deepEqual(recorded[0].searchmoves, ['h2h4', 'g2g3'], 'createPlayAnalyser passes searchmoves through to the engine');
  await playAnalyser.analyse(MID_FEN, { depth: 10, multipv: 2 });
  assert.equal(recorded[1].searchmoves, undefined, 'a plain pass sends no searchmoves at all');

  // ---- the budget split: the ranked pass is the policy, so it gets the budget -----------------------
  // Reported 2026-12-06: a 1000 ms "Thorough" cap left the rank pass 600 ms, Stockfish led with a different
  // move than it does at 2.5 s, and the bot played a move the inspector rated at 1 %. The pass now takes
  // everything and the two cheap follow-ups run on small fixed floors (a deliberate ~0.3 s overshoot).
  assert.equal(V2_MIN_BUDGET_MS, 2500, 'a v2 move never searches less than the builder inspector does');
  const budgetCalls: number[] = [];
  const budgetEngine = {
    searchScored: async (_fen: string, _depth: number, _multipv: number, ms: number) => {
      budgetCalls.push(ms);
      return { best: null, lines: [], complete: true };
    },
  };
  const budgetAnalyser = createPlayAnalyser(budgetEngine as never, 2500);
  await budgetAnalyser.analyse(MID_FEN, { depth: 12, multipv: 10, trajDepths: [1, 2, 3] });
  await budgetAnalyser.analyse(MID_FEN, { depth: 4, multipv: 20, wantPv: false });
  await budgetAnalyser.analyse(MID_FEN, { depth: 12, multipv: 4, searchmoves: ['a1b1', 'h2h4'] });
  assert.equal(budgetCalls[0], 2500, 'the ranked pass gets the whole budget');
  assert.equal(budgetCalls[1], 120, 'the discovery scan runs on a floor');
  assert.equal(budgetCalls[2], 200, 'off-list pricing runs on a floor too');

  // ---- the realised depth survives into the model's line -------------------------------------------
  const realised = toModelLine({ uci: 'a1a2', rank: 0, whiteCp: 10, whiteMate: null, pv: ['a1a2'], depth: 9 }, 'w', 12);
  assert.equal(realised.depth, 9, 'the depth the engine actually reached wins over the one that was asked for');
  const requested = toModelLine({ uci: 'a1a2', rank: 0, whiteCp: 10, whiteMate: null, pv: ['a1a2'] }, 'w', 12);
  assert.equal(requested.depth, 12, 'a line without a realised depth falls back to the request');
}

{
  // ---- a played move can be pinned: a pool is a top-N slice, so it need not be in the list ----------
  // Reported 2026-12-06 on build 8b77472: `29...Ra8` was played on
  // `4nk2/rp3pr1/4qp1Q/p2p4/3P1N2/P6P/1PR2PPK/2R5 b - - 2 29` and was not in the inspector at all.
  // Measured on the bundled engine: every one of Black's 25 legal moves is ~7-12 pawns worse than best
  // (White is winning), and three cold passes of the same position put Ra8 at SF #3, SF #10 and outside the
  // top 10 — the order among moves that all lose is partly noise, and a game's warm worker drew SF #7. So
  // the report is asked for the played move explicitly; it is priced whether or not the pass ranks it.
  const FEN = '4nk2/rp3pr1/4qp1Q/p2p4/3P1N2/P6P/1PR2PPK/2R5 b - - 2 29';
  // A minimal model of its own: the inspector block's fixture is scoped to that block.
  const pinWeights = new Array<number>(LAYOUT.F).fill(0);
  pinWeights[LAYOUT.offSf + 0] = 0.6;
  const inspected = normalizeV2Model({
    version: 1,
    cfg: { sf: true, traj: false, move: true, motifA: true, motifB: true, ctx: false, phase: false, progress: false },
    motifIds: MOTIF_IDS,
    w: pinWeights,
    lam: DEFAULT_LAM,
    depth: 12,
    multipv: 10,
    calibration: { ...DEFAULT_V2_CALIBRATION, floor: 20, leak: 0, blunderLevel: 0 },
  });
  assert.ok(inspected, 'the pin fixture model validates');
  const quietPool: V2Cand[] = [
    cand('e6d7', -746, 1, 0, 0, { pv: ['e6d7', 'f4e6', 'f7e6'], san: 'Qd7' }),
    cand('a7a6', -770, 2, 0, 0, { pv: ['a7a6', 'f4e6', 'f7e6'], san: 'Ra6' }),
  ];
  // In the pool already: the row is flagged, and the note says which rank this pass gave it.
  const inPool = inspectCandidates({ fen: FEN, color: 'b', model: inspected!, cands: quietPool, randomness: 55, playedMove: 'a7a6' });
  assert.equal(inPool.candidates[1].played, true, 'the pinned move is marked even when the pass ranked it');
  assert.equal(inPool.candidates[0].played, undefined, 'and nothing else is');
  assert.ok(inPool.notes.some((note) => /Ra6/.test(note) && /ranks it SF #2/.test(note)), 'the note names the rank');
  // Not in the pool: `inspectV2Position` prices it as an extra, so the row exists with rank 0.
  const calls: (string[] | undefined)[] = [];
  const stubEngine = {
    analyse: async (_fen: string, options: { depth: number; multipv: number; searchmoves?: string[] }) => {
      calls.push(options.searchmoves);
      if (options.searchmoves?.length) {
        return options.searchmoves.map((uci) => ({ uci, cp: -830, depth: options.depth, pv: [uci, 'f4e6', 'f7e6'] }));
      }
      return quietPool.map((entry) => ({ uci: entry.uci, cp: entry.cp, depth: options.depth, pv: entry.pv }));
    },
  };
  const pinned = await inspectV2Position({
    fen: FEN, model: inspected!, analyser: stubEngine, randomness: 55, playedMove: 'a7a8', discover: 0,
  });
  assert.equal(pinned.candidates.length, 3, 'the played move is priced into the pool');
  const playedRow = pinned.candidates.find((row) => row.uci === 'a7a8');
  assert.ok(playedRow, 'the row exists at all — the whole point of pinning it');
  assert.equal(playedRow!.played, true);
  assert.equal(playedRow!.rank, 0, 'rank 0: this pass did not list it');
  assert.equal(playedRow!.san, 'Ra8');
  assert.deepEqual(calls.at(-1), ['a7a8'], 'and it was priced with searchmoves');
  assert.ok(pinned.candidates[0].loss <= pinned.candidates[2].loss, 'the loss base stays the ranked pass\'s best');
  assert.ok(pinned.notes.some((note) => /does not rank it at all/.test(note)), 'the note says the pass did not rank it');
  const unpinned = await inspectV2Position({ fen: FEN, model: inspected!, analyser: stubEngine, randomness: 55, discover: 0 });
  assert.equal(unpinned.candidates.length, 2, 'without a pin nothing is added');
  assert.ok(unpinned.candidates.every((row) => row.played === undefined));
}


// ---- coverage: the cumulative-mass question, and the 32-bit motif boundary ------------------------
{
  // [0.5, 0.3, 0.2]: the 75 % set is the top two moves (50 % → 80 %), so index 1 is inside and index 2 is not.
  const probs = [0.5, 0.3, 0.2];
  const inside = coverageOf(probs, 1, 0.75);
  assert.equal(inside.covered, true, '0.5 is 50 % and 0.8 reaches 75 %, so the second move is in the set');
  assert.equal(inside.setSize, 2);
  assert.equal(inside.rank, 2);
  const outside = coverageOf(probs, 2, 0.75);
  assert.equal(outside.covered, false, 'the third move lies beyond a set that closed at 80 %');
  assert.equal(outside.rank, 3);
  assert.ok(Math.abs(outside.massBefore - 0.8) < 1e-12, '80 % of the weight sits ahead of it');
  // A set that lands exactly on the boundary does not reach one move further.
  const exact = coverageOf([0.5, 0.25, 0.25], 2, 0.75);
  assert.equal(exact.setSize, 2);
  assert.equal(exact.covered, false);
  // Endpoints, a hero outside the pool, and tie-breaking (the same rule predictSample uses for its argmax).
  assert.equal(coverageOf(probs, 0, 1).covered, true, 'the 100 % set is the pool itself');
  assert.equal(coverageOf(probs, 9, 0.5).covered, false, 'a move that is not in the pool is never covered');
  assert.equal(coverageOf(probs, -1, 0.5).rank, 0);
  assert.equal(coverageOf([0.5, 0.5], 0, 0.5).rank, 1);
  assert.equal(coverageOf([0.5, 0.5], 1, 0.5).rank, 2);
  assert.deepEqual([...COVERAGE_MASSES], [0.5, 0.75, 0.9, 1]);

  // The played-move view: every seed counts, and "inside the set" is judged per position, not per draw.
  const simProbs = [[0.5, 0.3, 0.2], [0.5, 0.3, 0.2]];
  const played = playedAgreement([[0, 1], [0, 2]], simProbs, [0, 2]);
  assert.equal(played.share, 3 / 4, 'two of four seeded draws picked the player’s move');
  assert.equal(played.insideSet75, 2 / 4, 'the favourite is inside the set at both seeds; the third move is not');
}

{
  // ---- the two-word motif snapshot -------------------------------------------------------------
  assert.equal(MOTIFS.length, 36, 'the catalogue grew by six');
  assert.equal(motifBitOn(1 << 5, 5), true);
  assert.equal(motifBitOn(1 << 5, 6), false);
  assert.equal(motifBitOn((1 << 31) >>> 0, 31), true, 'bit 31 is readable — the old single-word ceiling');
  assert.equal(motifBitOn([0, 1], 32), true, 'bit 32 lives in the second word');
  assert.equal(motifBitOn([0, 1], 0), false);
  assert.equal(motifBitOn(undefined, 3), false);
  assert.deepEqual(hiddenMotifIndices({ bitsA: [0, 0], bitsB: [0, 1 << 5] }, 40), [37], 'hidden motifs decode word 1 too');
  assert.deepEqual(hiddenMotifIndices({ bitsA: 1, bitsB: 1 | (1 << 7) }, 8), [7]);

  // ---- the six ported predicates, each pinned on and off in a real position ---------------------
  const has = (id: string, fen: string, color: 'w' | 'b') => {
    const index = MOTIF_IDS.indexOf(id);
    assert.ok(index >= 0, `${id} is in the catalogue`);
    return motifBitOn(bitsFromBoard(new Chess(fen), color), index);
  };

  // centre control: two pawns on the fourth rank attack all four central squares; the lone king attacks none.
  const centreFen = '4k3/pp3ppp/8/8/3PP3/8/PP3PPP/4K3 w - - 0 1';
  assert.equal(has('center_control', centreFen, 'w'), true, 'd4 + e4 attack d5 and e5');
  assert.equal(has('center_control', centreFen, 'b'), false, 'and the opponent holds fewer');
  assert.equal(has('center_control', MID_FEN, 'w'), false, 'a balanced centre is not an advantage');

  // bad bishop: three white pawns on the dark squares shut the c1 bishop in, while Black's bishops are free
  // on both colours. With the full pawn wall each bishop sees four of its own pawns, so neither side is bad.
  const badBishopFen = 'rnbqkbnr/pppppppp/8/8/8/8/PP3PPP/RNBQKBNR w KQkq - 0 1';
  assert.equal(has('bad_bishop', badBishopFen, 'w'), true, 'three dark pawns shut c1 in; f1 has only two');
  assert.equal(has('bad_bishop', badBishopFen, 'b'), false);
  assert.equal(has('bad_bishop', START_FEN, 'w'), false, 'the starting wall locks both sides equally');

  // queenside majority: 3 v 2 with both sides still owning a wing.
  const majorityFen = '4k3/pp3ppp/8/8/8/8/PPP2PPP/4K3 w - - 0 1';
  assert.equal(has('wing_pawn_majority', majorityFen, 'w'), true, 'a2 b2 c2 against a7 b7');
  assert.equal(has('wing_pawn_majority', majorityFen, 'b'), false);
  assert.equal(has('wing_pawn_majority', START_FEN, 'w'), false, '4 v 4 is not a majority');

  // safe check: an undefended rook check, and a position with no check at all.
  assert.equal(has('safe_check_available', '4k3/8/8/8/8/8/8/R3K3 w Q - 0 1', 'w'), true, 'Ra8+ cannot be taken');
  assert.equal(has('safe_check_available', '4k3/8/8/8/8/8/8/R3K3 w Q - 0 1', 'b'), false, 'no check exists for Black');
  assert.equal(has('safe_check_available', '4k3/8/8/8/8/8/8/4K3 w - - 0 1', 'w'), false, 'nothing can check');

  // active king: a bare rook ending, where d5 beats d2; and a middlegame, where the motif stands down.
  assert.equal(has('active_king', END_FEN, 'b'), true, 'the black king is on a central square');
  assert.equal(has('active_king', END_FEN, 'w'), false, 'the white king is two squares away');
  assert.equal(has('active_king', MID_FEN, 'w'), false, 'too much material for an active king to mean anything');

  // castling rights: only Black may still castle here.
  assert.equal(has('castling_rights', 'r3k2r/8/8/8/8/8/8/R3K2R w q - 0 1', 'b'), true);
  assert.equal(has('castling_rights', 'r3k2r/8/8/8/8/8/8/R3K2R w q - 0 1', 'w'), false);
  assert.equal(has('castling_rights', START_FEN, 'w'), false, 'when both can castle, neither has the edge');
}

console.log(`model v2 · layout F=${LAYOUT.F} (${LAYOUT.baseF} base + ${LAYOUT.offProgress - LAYOUT.baseF} slopes) · all checks passed`);

