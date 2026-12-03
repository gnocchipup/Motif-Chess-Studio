import assert from 'node:assert/strict';
import { Board, ensureZobristLoaded } from 'gigachess/core';
import {
  bandDistance, bandForLoss, mixBandWeights, phaseOf, rankLossOf, summarizeQuality,
  timePressureOf, type QualitySample,
} from '../src/lib/playerQuality';
import { blunderReach, candidateLoss, chooseBandCandidate, searchWinLoss, type BandCandidate } from '../src/lib/selection';
import { normalizeBot, normalizeQuality } from '../src/lib/storage';
import { tacticalStatic } from '../src/lib/tacticalGeometry';
import { classifyWinDrop, moverWinPercent, whiteWinPercent } from '../src/lib/winPercent';
import { DEFAULT_TUNING, type QualityBand, type QualityProfile } from '../src/lib/types';

const UCI = ['a1a2', 'b1b2', 'c1c2', 'd1d2', 'e1e2', 'f1f2', 'g1g2', 'h1h2'];
const SCORES = [0, -20, -80, -160, -300];

function sample(playedIndex: number, cp: number[] = SCORES, turn: 'w' | 'b' = 'w'): QualitySample {
  return {
    fen: '8/8/8/8/8/8/8/K6k w - - 0 1',
    turn,
    played: UCI[playedIndex],
    lines: cp.map((value, index) => ({ uci: UCI[index], whiteCp: value, whiteMate: null })),
    phase: 'middlegame',
  };
}

function lcg(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function profileWith(shares: Partial<Record<QualityBand, number>> = {}): QualityProfile {
  const merged = { ...{ top: 0.3, within5: 0.3, within10: 0.2, within15: 0.1, blunder: 0.1 }, ...shares };
  return {
    ranAt: new Date(0).toISOString(), depth: 12, lines: 10, positions: 100,
    counts: { top: 30, within5: 30, within10: 20, within15: 10, blunder: 10 },
    shares: merged, meanLoss: 4.2, exactTop: 0.3, outsideLines: 0.04,
    rankLoss: [0, 1.4, 2.9, 4.6, 6.5, 8.8, 11.4, 14.2], outsideLoss: 25,
    byPhase: { opening: merged, middlegame: merged, endgame: merged },
  };
}

async function main() {
  // ---- Bands use the same thresholds as post-game analysis, so the two can never drift apart.
  const bands: [number, QualityBand][] = [
    [0, 'top'], [0.79, 'top'], [0.8, 'within5'], [4.99, 'within5'],
    [5, 'within10'], [9.99, 'within10'], [10, 'within15'], [14.99, 'within15'], [15, 'blunder'], [40, 'blunder'],
  ];
  for (const [loss, expected] of bands) assert.equal(bandForLoss(loss), expected, `${loss}% -> ${expected}`);
  const mapped: Record<string, QualityBand> = {
    best: 'top', good: 'within5', inaccuracy: 'within10', mistake: 'within15', blunder: 'blunder',
  };
  for (const loss of [0.2, 2, 7, 12, 30]) assert.equal(bandForLoss(loss), mapped[classifyWinDrop(loss)]);
  assert.equal(bandForLoss(30, true), 'top', 'Stockfish first choice is always the top band');

  // ---- Win% is mover-relative and matches the published Lichess curve.
  assert.ok(Math.abs(whiteWinPercent(0) - 50) < 1e-9);
  assert.ok(whiteWinPercent(100) > 50 && whiteWinPercent(-100) < 50);
  assert.ok(Math.abs(moverWinPercent('w', 100) - whiteWinPercent(100)) < 1e-9);
  assert.ok(Math.abs(moverWinPercent('b', 100) - (100 - whiteWinPercent(100))) < 1e-9);
  assert.ok(searchWinLoss(0, -1) > 5, 'a full pawn is worth more than 5% win');
  assert.equal(searchWinLoss(-1, 0), 0, 'a better move never has a loss');


  // ---- summarizeQuality: exact band attribution, smoothing, monotone rank curve, outside lines.
  const graded = summarizeQuality([
    sample(0),                        // played the best move
    sample(1),                        // -1.6% -> within5
    sample(2),                        // -7.3% -> within10
    sample(3),                        // -14.3% -> within15
    sample(4),                        // -25%   -> blunder
    sample(0, [...SCORES].reverse(), 'b'),  // black to move, Stockfish order is black-best first
    { ...sample(0), played: 'a7a6' },  // outside the MultiPV list
  ], { depth: 12, lines: 5 });
  assert.equal(graded.positions, 7);
  assert.equal(graded.counts.top, 2);
  assert.equal(graded.counts.within5, 1);
  assert.equal(graded.counts.within10, 1);
  assert.equal(graded.counts.within15, 1);
  assert.equal(graded.counts.blunder, 2, 'an unlisted move counts as a blunder');
  assert.ok(Math.abs(graded.exactTop - 2 / 7) < 1e-9);
  assert.ok(graded.outsideLines > 0.13 && graded.outsideLines < 0.15);
  assert.ok(graded.meanLoss > 0 && graded.meanLoss < 45);
  const total = Object.values(graded.shares).reduce((sum, value) => sum + value, 0);
  assert.ok(Math.abs(total - 1) < 1e-9, 'shares are normalized');
  for (let rank = 1; rank < graded.rankLoss.length; rank++) {
    assert.ok(graded.rankLoss[rank] >= graded.rankLoss[rank - 1], `rank loss is monotone at ${rank}`);
  }
  assert.ok(graded.rankLoss.length >= 8);
  assert.ok(graded.outsideLoss >= 20 && graded.outsideLoss <= 45);
  assert.equal(rankLossOf(graded, 0), 0, 'the best rank costs nothing');
  assert.ok(rankLossOf(graded, 5) > rankLossOf(graded, 1), 'deeper ranks cost more');
  assert.equal(rankLossOf(graded, undefined), graded.outsideLoss);

  // ---- In an endgame a confident loss is not diluted by the compressed rank→loss curve (a win and a
  //      draw are often rank #1 vs #2), and a rank tie is lifted out of the top band by rank order.
  const behind: BandCandidate = { uci: 'kf4', score: 1.7, style: 0, rank: 1, allowsMate: false, examined: true };
  const confidentLoss = searchWinLoss(9.5, behind.score);
  const endLoss = candidateLoss(behind, 9.5, graded, 0.9, 'endgame');
  const midLoss = candidateLoss(behind, 9.5, graded, 0.9, 'middlegame');
  assert.ok(endLoss >= confidentLoss - 1e-9, `a confident endgame loss is not diluted (${endLoss.toFixed(2)} >= ${confidentLoss.toFixed(2)})`);
  assert.ok(endLoss > midLoss, 'endgames trust the search where the middlegame blend would understate it');
  const rankTie: BandCandidate = { uci: 'tie', score: 9.5, style: 0, rank: 1, allowsMate: false, examined: true };
  assert.equal(bandForLoss(candidateLoss(rankTie, 9.5, graded, 0.9, 'endgame')), 'within5',
    'rank order lifts a search-tied rank-1 move out of the top band');

  // A small sample cannot claim an extreme blunder rate: the Dirichlet prior pulls it in.
  const tiny = summarizeQuality([sample(4, [0, -300])]);
  assert.ok(tiny.shares.blunder < 0.35, `smoothed blunder share ${tiny.shares.blunder}`);

  // ---- The mixture: fidelity, quality shift and blunder gating.
  const measured = profileWith();
  const neutral = mixBandWeights(measured, { fidelity: 100, qualityShift: 50, blunderFidelity: 100, guard: 0, timePressure: 0 });
  assert.ok(Math.abs(Object.values(neutral).reduce((sum, value) => sum + value, 0) - 1) < 1e-9);
  const careful = mixBandWeights(measured, { fidelity: 100, qualityShift: 100, blunderFidelity: 100, guard: 0 });
  assert.ok(careful.top > neutral.top && careful.blunder < neutral.blunder, 'quality shift plays better moves');
  const noBlunders = mixBandWeights(measured, { fidelity: 100, qualityShift: 50, blunderFidelity: 0, guard: 0 });
  assert.equal(noBlunders.blunder, 0);
  assert.ok(noBlunders.top > neutral.top, 'removing blunders redistributes to the best band');
  const pressed = mixBandWeights(measured, { fidelity: 100, qualityShift: 50, blunderFidelity: 100, guard: 0, timePressure: 1 });
  assert.ok(pressed.blunder > neutral.blunder, 'a short clock makes slips likelier');
  const guarded = mixBandWeights(measured, { fidelity: 100, qualityShift: 50, blunderFidelity: 100, guard: 100 });
  assert.ok(guarded.blunder < neutral.blunder, 'the blunder guard caps the bad band');
  const ignored = mixBandWeights(measured, { fidelity: 0, qualityShift: 50, blunderFidelity: 100, guard: 0 });
  assert.equal(ignored.top, 1, 'fidelity 0 keeps only the best band');
  assert.equal(mixBandWeights(undefined, {}).top, 1, 'an unmeasured bot has no mixture to reproduce');
  assert.equal(bandDistance(measured.shares, measured.shares), 0);
  assert.ok(bandDistance(measured.shares, ignored) > 0);

  // ---- Phase and clock helpers.
  assert.equal(phaseOf(60, 2), 'opening');
  assert.equal(phaseOf(30, 20), 'middlegame');
  assert.equal(phaseOf(6, 40), 'endgame');
  assert.equal(timePressureOf(undefined, DEFAULT_TUNING), 0);
  assert.equal(timePressureOf(300_000, DEFAULT_TUNING), 0);
  assert.ok(timePressureOf(1_000, DEFAULT_TUNING) > 0.5);


  // ---- Sampler: realized bands follow the mixture, blunders stay below it, and no unsafe or
  //      unsearched root can ever be chosen.
  const candidates: BandCandidate[] = [
    { uci: 'best', score: 0, style: 0, rank: 0, allowsMate: false, examined: true },
    { uci: 'good', score: -0.3, style: 0, rank: 1, allowsMate: false, examined: true },
    { uci: 'loose', score: -0.9, style: 0, rank: 2, allowsMate: false, examined: true },
    { uci: 'bad', score: -2.1, style: 0, rank: 3, allowsMate: false, examined: true },
    { uci: 'slip', score: -4, style: 0, rank: 4, allowsMate: false, examined: true },
    { uci: 'mate', score: 0.5, style: 0, rank: 0, allowsMate: true, examined: true },
    { uci: 'ghost', score: 9, style: 0, rank: 0, allowsMate: false, examined: false },
  ];
  const samplingTuning = { ...DEFAULT_TUNING, qualityFidelity: 100, qualityShift: 50, blunderFidelity: 100, blunderGuard: 0 };
  const rng = lcg(20261203);
  const trials = 4000;
  const counts: Record<string, number> = {};
  for (let trial = 0; trial < trials; trial++) {
    const choice = chooseBandCandidate(candidates, {
      profile: measured, tuning: samplingTuning, phase: 'middlegame',
      timePressure: 0, complexity: 0, randomness: 0, rng,
    });
    const picked = candidates[choice.index].uci;
    counts[picked] = (counts[picked] ?? 0) + 1;
  }
  assert.equal(counts.mate ?? 0, 0, 'a mate-allowing move is never chosen while alternatives exist');
  assert.equal(counts.ghost ?? 0, 0, 'an unsearched root is never chosen');
  const share = (band: string) => (counts[band] ?? 0) / trials;
  const target = mixBandWeights(measured, { fidelity: 100, qualityShift: 50, blunderFidelity: 100, guard: 0, timePressure: 0 });
  const fourBands: QualityBand[] = ['top', 'within5', 'within10', 'within15'];
  const targetFour = {} as Record<QualityBand, number>;
  const realizedFour = {} as Record<QualityBand, number>;
  const targetTotal = fourBands.reduce((sum, band) => sum + target[band], 0);
  const realizedValues: Record<string, number> = { top: share('best'), within5: share('good'), within10: share('loose'), within15: share('bad') };
  const realizedTotal = fourBands.reduce((sum, band) => sum + realizedValues[band], 0);
  for (const band of fourBands) {
    targetFour[band] = target[band] / targetTotal;
    realizedFour[band] = realizedValues[band] / Math.max(1e-9, realizedTotal);
  }
  const drift = bandDistance(targetFour, realizedFour);
  assert.ok(drift < 0.05, `sampler reproduces the measured mix (TVD ${drift.toFixed(3)})`);
  assert.ok(share('slip') > 0 && share('slip') < target.blunder, 'slips happen, but below the measured rate');

  // Nobody blunders on demand: fidelity 0 means the worst band is never played.
  for (let trial = 0; trial < 200; trial++) {
    const choice = chooseBandCandidate(candidates, {
      profile: measured, tuning: { ...samplingTuning, blunderFidelity: 0 }, phase: 'middlegame', randomness: 0, rng,
    });
    assert.notEqual(candidates[choice.index].uci, 'slip');
  }

  // Realistic slips: a 16% slip is far more common than a 40% collapse.
  const slips: BandCandidate[] = [
    { uci: 'nearMiss', score: -1.75, style: 0, rank: 0, allowsMate: false, examined: true },
    { uci: 'collapse', score: -6, style: 0, rank: 1, allowsMate: false, examined: true },
  ];
  const blunderOnly = profileWith({ top: 0, within5: 0, within10: 0, within15: 0, blunder: 1 });
  let near = 0;
  for (let trial = 0; trial < 500; trial++) {
    const choice = chooseBandCandidate(slips, {
      profile: blunderOnly, tuning: samplingTuning, phase: 'middlegame', timePressure: 1, complexity: 1, randomness: 0, rng,
    });
    if (slips[choice.index].uci === 'nearMiss') near += 1;
  }
  assert.ok(near > 400, `near-misses dominate the bad band (${near}/500)`);

  // ---- The blunder guard bounds severity, not just frequency, and a move the search refuted by
  //      winning material is never played while a materially safe move exists. (The gauntlet's
  //      29.Kf3?? walked into ...Nxd1+ because the mixture was free to pick any refuted root.)
  assert.equal(blunderReach(0), 45, 'no guard still refuses a total collapse');
  assert.equal(blunderReach(100), 15, 'a full guard stops at the blunder line');
  assert.ok(blunderReach(65) < blunderReach(30) && blunderReach(30) < blunderReach(0), 'a stronger guard reaches less far');
  const greedyTuning = { ...DEFAULT_TUNING, qualityFidelity: 100, qualityShift: 0, blunderFidelity: 100, blunderGuard: 0 };
  const blunderOnlyMix = profileWith({ top: 0, within5: 0, within10: 0, within15: 0, blunder: 1 });
  const sharpChoice: BandCandidate[] = [
    { uci: 'best', score: 0, style: 0, rank: 0, allowsMate: false, examined: true },
    { uci: 'hangsRook', score: -5.5, style: 6, rank: 0, allowsMate: false, examined: true, materialLoss: 5 },
    { uci: 'sloppy', score: -6, style: 0, rank: 9, allowsMate: false, examined: true },
  ];
  const greedyRng = lcg(7);
  for (let trial = 0; trial < 300; trial++) {
    const choice = chooseBandCandidate(sharpChoice, {
      profile: blunderOnlyMix, tuning: greedyTuning, phase: 'middlegame',
      timePressure: 1, complexity: 1, randomness: 1, rng: greedyRng,
    });
    assert.notEqual(sharpChoice[choice.index].uci, 'hangsRook',
      'a move the search proved loses material is never chosen while a safe move exists');
  }
  for (let trial = 0; trial < 300; trial++) {
    const choice = chooseBandCandidate(sharpChoice, {
      profile: blunderOnlyMix, tuning: { ...greedyTuning, blunderGuard: 100 }, phase: 'middlegame',
      timePressure: 1, complexity: 1, randomness: 1, rng: greedyRng,
    });
    assert.equal(sharpChoice[choice.index].uci, 'best', 'a full guard keeps every candidate inside its reach out of play');
  }

  // ---- Engine-measured loss (the scored MultiPV pass): a real measurement replaces the rank curve.
  const measuredBlunder: BandCandidate = { uci: 'rf4', score: 3, style: 6, rank: 1, allowsMate: false, examined: true, sfLoss: 40 };
  assert.equal(candidateLoss(measuredBlunder, 3.2, measured, 0.9, 'middlegame'), 40,
    'a measured loss is not diluted by our own optimistic score');
  assert.equal(bandForLoss(candidateLoss(measuredBlunder, 3.2, measured, 0.9, 'middlegame')), 'blunder');
  const measuredFree: BandCandidate = { ...measuredBlunder, sfLoss: 0 };
  assert.ok(candidateLoss(measuredFree, 3.2, measured, 0.9, 'middlegame') < 2,
    'a move the engine scores as best stays cheap even if our search dislikes it a little');
  const measuredAndHated: BandCandidate = { ...measuredBlunder, sfLoss: 1, score: -4 };
  assert.ok(candidateLoss(measuredAndHated, 3.2, measured, 0.9, 'middlegame') > 2,
    'our own search may raise a measured estimate');
  // The sampler honours the guard reach: a measured 40 win% loss is unreachable at the default guard.
  const guardedCandidates: BandCandidate[] = [
    { uci: 'fine', score: 0, style: 0, rank: 0, allowsMate: false, examined: true, sfLoss: 0 },
    measuredBlunder,
  ];
  const guardedRng = lcg(11);
  for (let trial = 0; trial < 200; trial++) {
    const choice = chooseBandCandidate(guardedCandidates, {
      profile: blunderOnlyMix, tuning: DEFAULT_TUNING, phase: 'middlegame',
      timePressure: 1, complexity: 1, randomness: 1, rng: guardedRng,
    });
    assert.equal(guardedCandidates[choice.index].uci, 'fine', 'a measured 40 win% loss is never played');
  }

  const fixed = normalizeQuality({ ...measured, shares: { top: 2, within5: 2, within10: 0, within15: 0, blunder: 0 } })!;
  assert.ok(Math.abs(fixed.shares.top - 0.5) < 1e-9, 'shares are re-normalized on load');
  assert.equal(normalizeQuality({ ...measured, shares: { top: 'x' } as never }), undefined);
  assert.equal(normalizeQuality(undefined), undefined);
  const clamped = normalizeBot({ tuning: { qualityFidelity: 500, qualityShift: -20, blunderFidelity: 42 }, quality: measured } as never);
  assert.equal(clamped.tuning.qualityFidelity, 100);
  assert.equal(clamped.tuning.qualityShift, 0);
  assert.equal(clamped.tuning.blunderFidelity, 42);
  assert.ok(clamped.quality, 'a valid profile survives normalization');

  // ---- The static eval needs a gradient in quiet endgames, or every shuffle scores the same.
  await ensureZobristLoaded();
  const scratch = new Uint8Array(64);
  const evalOf = (fen: string) => tacticalStatic(Board.fromFen(fen), scratch);
  assert.ok(evalOf('4k3/8/8/8/4P3/8/8/4K3 w - - 0 1') > evalOf('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1'), 'a passer is worth more as it advances');
  assert.ok(evalOf('k7/8/8/8/8/8/8/K6R w - - 0 1') > evalOf('8/8/3k4/8/8/8/8/K6R w - - 0 1'), 'mop-up prefers the enemy king on the edge');

  console.log('Quality tests passed: Lichess bands, smoothing, monotone rank curve, mixture, sampler, persistence, endgame eval.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
