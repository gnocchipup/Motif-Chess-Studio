import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { decideBotMove } from '../src/lib/bot';
import type { BrowserEngine } from '../src/lib/engine';
import { exportWorkspace, importWorkspace, starterBots } from '../src/lib/storage';
import { computeSearchBudget, measuredLossLookup, runSelectiveTacticalSearch } from '../src/lib/tactics';
import { DEFAULT_TUNING, DEFAULT_USER, MAX_TACTICAL_DEPTH, type QualityProfile } from '../src/lib/types';

const [original] = starterBots('my-book');
const attacker = { ...original, motifWeights: {}, rating: 1675, games_played: 27, tuning: {
  ...original.tuning, tacticalDepth: MAX_TACTICAL_DEPTH, attackAwareness: 100, defensiveAwareness: 85,
} };

const legacy = JSON.parse(exportWorkspace([attacker], [], DEFAULT_USER));
delete legacy.bots[0].tuning.attackAwareness;
const restoredLegacy = importWorkspace(JSON.stringify(legacy)).bots[0];
assert.equal(restoredLegacy.tuning.attackAwareness, DEFAULT_TUNING.attackAwareness);
assert.equal(restoredLegacy.rating, attacker.rating);
assert.equal(restoredLegacy.games_played, attacker.games_played);
assert.equal(restoredLegacy.bookId, attacker.bookId);
assert.equal(importWorkspace(exportWorkspace([attacker], [], DEFAULT_USER)).bots[0].tuning.tacticalDepth, 11);
assert.equal(importWorkspace(exportWorkspace([attacker], [], DEFAULT_USER)).bots[0].tuning.attackAwareness, 100);

// The key is quiet. A rank-only candidate pool deliberately omits it.
const quietMate = new Chess('7k/8/5K2/8/8/2Q5/8/8 w - - 0 1');
const checkedMoves = quietMate.moves({ verbose: true });
assert.ok(checkedMoves.every((move) => !move.san.endsWith('#')));
const rankOnly = checkedMoves.filter((move) => move.san === 'Qc1');
assert.equal(rankOnly.length, 1);
const quietResult = await runSelectiveTacticalSearch(quietMate, rankOnly, attacker, { deterministic: true, budgetMs: 1800 });
assert.ok(quietResult.verifiedMate);
assert.ok(!rankOnly.some((move) => move.san === quietResult.chosen.san));
assert.ok(!quietResult.chosen.san.endsWith('+'));
assert.equal(quietResult.chosenVariation.pv.length, 3);
assert.ok(quietResult.chosenVariation.replyTree.some(({ line }) => line.length === 3 && line[2].endsWith('#')));
const afterQuiet = new Chess(quietMate.fen());
afterQuiet.move(quietResult.chosen);
for (const defense of afterQuiet.moves({ verbose: true })) {
  assert.ok(new Chess(defense.after).moves().some((move) => move.endsWith('#')), `Mate must survive ${defense.san}`);
}

// Recognition is independent of depth: high awareness rescues an omitted knight fork.
const fork = new Chess('6k1/5r1q/8/8/4N3/8/8/6K1 w - - 0 1');
const forkLegal = fork.moves({ verbose: true });
const quietCandidate = forkLegal.filter((move) => move.san === 'Kg2');
assert.equal(quietCandidate.length, 1);
const forkBot = { ...attacker, tuning: { ...attacker.tuning, tacticalDepth: 3 } };
const aware = await runSelectiveTacticalSearch(fork, quietCandidate, forkBot, { deterministic: true, budgetMs: 700 });
const unaware = await runSelectiveTacticalSearch(fork, quietCandidate, { ...forkBot, tuning: { ...forkBot.tuning, attackAwareness: 0 } }, { deterministic: true, budgetMs: 700 });
assert.ok(aware.variations.some((variation) => variation.san === 'Ng5' && variation.attackHint > 2));
assert.ok(unaware.variations.every((variation) => variation.san !== 'Ng5'));

const deeper = new Chess('6k1/8/4K3/8/8/2Q5/8/8 w - - 0 1');
const deepResult = await runSelectiveTacticalSearch(deeper, [], attacker, { deterministic: true, budgetMs: 3000 });
// The depth skeleton may be 11, but width and depth share one budget: a wide bot gives up a ply instead of
// spreading itself thin, so the effective depth is budget-bound rather than fixed.
assert.ok(deepResult.effectiveDepth >= 8 && deepResult.effectiveDepth <= MAX_TACTICAL_DEPTH,
  `budget-bound depth ${deepResult.effectiveDepth} of ${MAX_TACTICAL_DEPTH} (width ~${Math.round(deepResult.averageWidth)})`);
assert.ok(deepResult.verifiedMate, deepResult.summaryNote);
// A proven mate ends the deepening pass, so a longer mate can stop it earlier than a quiet search would.
assert.ok(deepResult.chosenVariation.pv.length >= 5, deepResult.summaryNote);
assert.ok(deepResult.completedDepth >= 4, deepResult.summaryNote);
const replay = new Chess(deeper.fen());
for (const san of deepResult.chosenVariation.pv) replay.move(san);
assert.ok(replay.isCheckmate());
assert.equal(deeper.fen(), '6k1/8/4K3/8/8/2Q5/8/8 w - - 0 1');

// Deep search is bounded by the breadth curve, not by the game phase: a quiet position still deepens.
const quietPosition = new Chess('r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4');
const quietDeep = await runSelectiveTacticalSearch(quietPosition, [], attacker, { deterministic: true, budgetMs: 3000 });
assert.ok(quietDeep.effectiveDepth >= 8 && quietDeep.effectiveDepth <= MAX_TACTICAL_DEPTH, `budget-bound depth ${quietDeep.effectiveDepth}`);
assert.ok(quietDeep.completedDepth >= 6, quietDeep.summaryNote);
assert.ok(!quietDeep.verifiedMate);

// A tight search-ply breadth curve must not stop the bot from proving a forced mate.
const tightCurve = { ...attacker, tuning: { ...attacker.tuning, breadthEarly: 60, breadthMidEarly: 0, breadthMidLate: 0, breadthLate: 0 } };
const tightResult = await runSelectiveTacticalSearch(quietMate, rankOnly, tightCurve, { deterministic: true, budgetMs: 1800 });
assert.ok(tightResult.verifiedMate, `tight breadth still verifies the mate: ${tightResult.summaryNote}`);
assert.ok(tightResult.chosenVariation.pv.length >= 3);

const middle = new Chess();
const urgent = computeSearchBudget(middle, attacker, middle.moves({ verbose: true }), { remainingClockMs: 120, budgetMs: 4200 });
assert.ok(urgent.budgetMs < 30 && urgent.effectiveDepth === 1);
let cancel = false;
const timer = setTimeout(() => { cancel = true; }, 25);
const interrupted = await runSelectiveTacticalSearch(middle, [], attacker, { budgetMs: 3000, shouldAbort: () => cancel });
clearTimeout(timer);
assert.ok(interrupted.interrupted && cancel);
assert.ok(interrupted.elapsedMs < 500, `Search took ${interrupted.elapsedMs} ms to honor cancellation`);
assert.ok(middle.moves().includes(interrupted.chosen.san));
// A long search reports that it is alive, so a tournament watchdog re-arms instead of calling it stuck.
let aBeats = 0;
await runSelectiveTacticalSearch(middle, [], attacker, { budgetMs: 900, onActivity: () => { aBeats += 1; } });
assert.ok(aBeats > 1, `option A reported ${aBeats} activity beats while it searched`);

// Roots the search never reached carry no verdict, and a repetition of a real game position is not
// mistaken for progress.
for (const variation of quietDeep.variations) {
  if (variation.examined) continue;
  assert.equal(variation.safety.refutedBy, undefined, 'an unsearched root is never reported as refuted');
  assert.notEqual(quietDeep.chosen.san, variation.san, 'an unsearched root is never chosen');
}

// A won K+P endgame converts: the pawn advances and no position is reached twice.
const kpk = new Chess('8/8/8/4k3/8/8/4P3/4K3 w - - 0 1');
const endgameBot = { ...attacker, tuning: { ...attacker.tuning, randomness: 0, tacticalDepth: 11, tacticalBreadth: 65, breadthEarly: 65, breadthMidEarly: 65, breadthMidLate: 65, breadthLate: 65 } };
const played: string[] = [];
const seen = new Set<string>();
let repeated = 0;
for (let ply = 0; ply < 8; ply++) {
  const key = kpk.fen().split(' ').slice(0, 4).join(' ');
  if (seen.has(key)) repeated += 1;
  seen.add(key);
  const decision = await decideBotMove(kpk, endgameBot, undefined, null, 2200, null, { deterministic: true, remainingClockMs: 300000 });
  played.push(decision.move.san);
  kpk.move(decision.move);
}
assert.equal(repeated, 0, `no repeated position while converting: ${played.join(' ')}`);
assert.ok(played.some((san) => /^e\d/.test(san)), `the passed pawn advances: ${played.join(' ')}`);

// A measured bot records which quality band it drew from.
const measuredBot = {
  ...endgameBot,
  quality: {
    ranAt: new Date(0).toISOString(), depth: 12, lines: 10, positions: 120,
    counts: { top: 40, within5: 40, within10: 20, within15: 10, blunder: 10 },
    shares: { top: 0.35, within5: 0.33, within10: 0.17, within15: 0.08, blunder: 0.07 },
    meanLoss: 4.4, exactTop: 0.3, outsideLines: 0.05,
    rankLoss: [0, 1.5, 3.1, 4.9, 7.2, 9.8, 12.6, 15.4], outsideLoss: 25,
    byPhase: {
      opening: { top: 0.4, within5: 0.35, within10: 0.15, within15: 0.06, blunder: 0.04 },
      middlegame: { top: 0.35, within5: 0.33, within10: 0.17, within15: 0.08, blunder: 0.07 },
      endgame: { top: 0.3, within5: 0.3, within10: 0.2, within15: 0.1, blunder: 0.1 },
    },
  },
};
const banded = await decideBotMove(new Chess('8/8/8/4k3/8/8/4P3/4K3 w - - 0 1'), measuredBot, undefined, null, 2200, null, { deterministic: true, remainingClockMs: 300000 });
assert.ok(banded.tactical?.chosenVariation.quality, 'the chosen move carries the band it came from');
assert.equal(banded.tactical?.chosenVariation.examined, true);

// Regression for the hikaru_v2 endgame: a won K+P ending where only one king move converts. The
// search must see the promotion race (quiet pawn push -> g1=Q) and pick the escorting king move
// (74...Kf3), not a more central but drawing one (74...Kf4). See motif-studio gauntlet 2026.12.03.
const onlyKf3 = await runSelectiveTacticalSearch(
  new Chess('8/8/8/8/8/4k1p1/8/7K b - - 0 75'), [], endgameBot, { deterministic: true, budgetMs: 2600 },
);
assert.equal(onlyKf3.chosen.san, 'Kf3', `only Kf3 wins the K+P ending; chose ${onlyKf3.chosen.san}`);
const kf3Variation = onlyKf3.variations.find((variation) => variation.san === 'Kf3');
const kf4Variation = onlyKf3.variations.find((variation) => variation.san === 'Kf4');
assert.ok(kf3Variation && kf4Variation && kf3Variation.tacticalScore > kf4Variation.tacticalScore + 3,
  'the winning Kf3 must clearly outscore the drawing Kf4');

// With the king already on f3, the pawn must be pushed and only then promoted (g2, Kh2, Kf2, g1=Q):
// a premature g1=Q hangs the queen to Kxg1 and draws.
const pushThenSupport = await runSelectiveTacticalSearch(
  new Chess('8/8/8/8/8/5kp1/8/6K1 b - - 1 76'), [], endgameBot, { deterministic: true, budgetMs: 2600 },
);
assert.equal(pushThenSupport.chosen.san, 'g2', `the passer must be pushed before promoting; chose ${pushThenSupport.chosen.san}`);

// A meaningless tempo check in a pure pawn ending must not outrank the quiet winning king move (the
// game's 72...h2+ that walked the White king toward the corner).
const avoidTempoCheck = await runSelectiveTacticalSearch(
  new Chess('8/8/8/8/8/4k1pp/8/6K1 b - - 3 72'), [], endgameBot, { deterministic: true, budgetMs: 2600 },
);
assert.notEqual(avoidTempoCheck.chosen.san, 'h2+', `a tempo check must not outrank the winning move; chose ${avoidTempoCheck.chosen.san}`);

// The reported gauntlet blunder: 29.Kf3?? walks into ...Nxd1+, winning the d1 rook. The search proves
// the loss, so the quality mixture must not be able to choose it while 29.Bxe3 (winning the knight) is
// on the board — even for a bot whose measured mix is nothing but blunders.
const blunderOnlyProfile: QualityProfile = {
  ranAt: new Date(0).toISOString(), depth: 12, lines: 10, positions: 200,
  counts: { top: 0, within5: 0, within10: 0, within15: 0, blunder: 200 },
  shares: { top: 0, within5: 0, within10: 0, within15: 0, blunder: 1 },
  meanLoss: 18, exactTop: 0, outsideLines: 0.2,
  rankLoss: [0, 2, 4.2, 6.6, 9.2, 12.4, 16, 20], outsideLoss: 36,
  byPhase: {
    opening: { top: 0, within5: 0, within10: 0, within15: 0, blunder: 1 },
    middlegame: { top: 0, within5: 0, within10: 0, within15: 0, blunder: 1 },
    endgame: { top: 0, within5: 0, within10: 0, within15: 0, blunder: 1 },
  },
};
const forkPosition = '8/p3bppp/4k3/4P1P1/4P3/2r1n2P/P5K1/1RBR4 w - - 2 29';
const reckless = {
  ...endgameBot,
  quality: blunderOnlyProfile,
  tuning: { ...endgameBot.tuning, qualityFidelity: 100, qualityShift: 0, blunderFidelity: 100, blunderGuard: 0 },
};
const forkResult = await runSelectiveTacticalSearch(new Chess(forkPosition), [], reckless, {
  deterministic: true, budgetMs: 2600, remainingClockMs: 90000,
});
const kf3Blunder = forkResult.variations.find((variation) => variation.san === 'Kf3');
assert.ok(kf3Blunder && kf3Blunder.safety.materialLoss >= 2,
  'the search must record the material verdict for 29.Kf3??');
assert.match(kf3Blunder.safety.reason ?? '', /(loses material|refuted)/, 'the verdict names the refutation');
assert.notEqual(forkResult.chosen.san, 'Kf3', 'a proven material blunder is never played while Bxe3 exists');
assert.equal(forkResult.chosenVariation.safety.materialLoss, 0,
  `the chosen move must be materially safe; chose ${forkResult.chosen.san}`);
for (let trial = 0; trial < 12; trial++) {
  const sampled = await runSelectiveTacticalSearch(new Chess(forkPosition), [], reckless, {
    budgetMs: 1600, remainingClockMs: 90000,
  });
  assert.ok(!['Kf3', 'Kf2'].includes(sampled.chosen.san),
    `the sampler must never hang the rook; chose ${sampled.chosen.san}`);
}

// The undo pool must cover the deepest line the search can reach: the nominal depth, the extra ply a
// 6th/7th-rank pawn push buys (twice per pawn), quiescence and its checked escape. A pawn-rich position
// at full depth used to index past the pool, which surfaced as "Cannot read properties of undefined
// (reading 'words')" from gigachess and adjudicated a tournament game.
const pawnStorm = {
  ...attacker,
  tuning: { ...attacker.tuning, tacticalDepth: MAX_TACTICAL_DEPTH, randomness: 0, attackAwareness: 90, defensiveAwareness: 85 },
};
for (const fen of [
  '8/pppppppp/8/8/8/8/PPPPPPPP/4K2k w - - 0 1',
  '4k3/pp3ppp/8/8/8/8/PP3PPP/4K3 w - - 0 25',
  'r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1',
]) {
  const deep = await runSelectiveTacticalSearch(new Chess(fen), [], pawnStorm, {
    deterministic: true, budgetMs: 3000, remainingClockMs: 120000,
  });
  assert.ok(deep.chosen && Number.isFinite(deep.chosenVariation.tacticalScore),
    `a full-depth search must stay inside its undo pool (${fen})`);
  // The ply cap must not fire in the middle of a searchable position, or the extra undo slots buy nothing.
  assert.ok(deep.completedDepth >= 4, `a full-depth search must still search, not stop at the ply cap (${fen}: ${deep.completedDepth}/${deep.effectiveDepth})`);
}

// The reported gauntlet blunder (28th move of hikaru_v2 vs fh2411). Stockfish 19 in this position:
// 28.Qxh5 +3.97, 28.Bb4 +0.41, 28.Rxf6 -1.11, 28.Rf4 -4.67. The search used to rate the two rook moves
// above the winning recapture because the opponent's reply set held nothing but captures and checks:
// after 28.Rf4 the only defence is the quiet 28...Qd5, and after 28.Rxf6 Black's resource is 28...Rf5 /
// 28...gxf6 followed by quiet defensive king moves.
const winningRecapture = new Chess('r4k2/5pp1/p4b2/1p5r/3Pq3/1P2P2P/P2B2P1/3Q1RK1 w - - 0 28');
const quietRefutation = await runSelectiveTacticalSearch(winningRecapture, [], endgameBot, {
  deterministic: true, budgetMs: 2500, remainingClockMs: 60000,
});
const scoreOfSan = (san: string) => quietRefutation.variations.find((variation) => variation.san === san)?.tacticalScore ?? -Infinity;
assert.equal(quietRefutation.chosen.san, 'Qxh5', `the rook on h5 must be recaptured (chose ${quietRefutation.chosen.san})`);
assert.ok(scoreOfSan('Rxf6') < scoreOfSan('Qxh5'), 'the bishop grab that drops the exchange must score below the recapture');
assert.ok(scoreOfSan('Rf4') < scoreOfSan('Qxh5') - 2, 'the rook move that hangs material must score far below the recapture');
assert.match(
  quietRefutation.variations.find((variation) => variation.san === 'Rf4')?.safety.reason ?? '',
  /Qd5/,
  'the quiet queen escape must be the named refutation, not a phantom capture',
);

// Engine scores measure what the rank curve cannot. Stockfish 19 at depth 18 on this position:
// Qxh5 +397, Bb4 +41, Rxf6 -111, Rf4 -467 cp — the rank curve reads "fourth best ≈ 5 win%", the scores
// read a lost game.
const qxh5Scores = new Map([
  ['d1h5', { whiteCp: 397, whiteMate: null }],
  ['d2b4', { whiteCp: 41, whiteMate: null }],
  ['f1f6', { whiteCp: -111, whiteMate: null }],
  ['f1f4', { whiteCp: -467, whiteMate: null }],
]);
const scoreLoss = measuredLossLookup(qxh5Scores, 1);
assert.equal(scoreLoss('d1h5'), 0, 'the engine best costs nothing');
assert.ok((scoreLoss('f1f4') ?? 0) > 30, `Rf4 must be graded a blunder, got ${scoreLoss('f1f4')}`);
assert.ok((scoreLoss('f1f6') ?? 0) > 5, `Rxf6 must at least leave the top band, got ${scoreLoss('f1f6')}`);
assert.equal(scoreLoss('a2a3'), undefined, 'moves the engine did not score carry no measurement');
assert.equal(
  measuredLossLookup(new Map([['a2a3', { whiteCp: 10, whiteMate: null }], ['a2a4', { whiteCp: 30, whiteMate: null }]]), 1)('a2a4'),
  undefined,
  'scores inside the noise floor are not a measurement',
);
assert.equal(
  measuredLossLookup(new Map([['a2a3', { whiteCp: 900, whiteMate: 3 }], ['a2a4', { whiteCp: -900, whiteMate: -3 }]]), 1)('a2a4'),
  100,
  'a mate line is a full swing',
);

// A measured profile, so the band path (which has the guard reach) grades the engine's numbers.
const mixedShares = { top: 0.45, within5: 0.25, within10: 0.13, within15: 0.08, blunder: 0.09 };
const mixedProfile: QualityProfile = {
  ...blunderOnlyProfile,
  counts: { top: 90, within5: 50, within10: 26, within15: 16, blunder: 18 },
  shares: mixedShares,
  byPhase: { opening: mixedShares, middlegame: mixedShares, endgame: mixedShares },
};

// The measured loss gates the choice: told that only the rook grab is good, the bot must stop playing the
// recapture even though its own search prefers it.
const engineSaysRxf6 = new Map([
  ['f1f6', { whiteCp: 500, whiteMate: null }],
  ['d1h5', { whiteCp: -500, whiteMate: null }],
]);
const measuredGate = await runSelectiveTacticalSearch(new Chess('r4k2/5pp1/p4b2/1p5r/3Pq3/1P2P2P/P2B2P1/3Q1RK1 w - - 0 28'), [], { ...endgameBot, quality: mixedProfile }, {
  deterministic: true, budgetMs: 2500, remainingClockMs: 60000, scores: engineSaysRxf6,
});
assert.notEqual(measuredGate.chosen.san, 'Qxh5', `a measured loss must gate the choice (chose ${measuredGate.chosen.san})`);
assert.equal(measuredGate.variations.find((variation) => variation.san === 'Qxh5')?.safety.safe, false,
  'an engine-graded loss is reported as unsafe');
assert.equal(measuredGate.chosen.san, 'Rxf6', 'the engine-graded best move wins even against our own score');

// A long time control buys depth. On a 15+10 clock an 11-ply bot used to be pinned to 5 s and 420k
// nodes per move, so it planned eight plies at breadth 100 and completed six. The clock now sets the
// budget (up to 12 s) and maxNodes follows it, so breadth 50 plans the whole 11-ply skeleton and the
// search really runs deeper. `completedDepth` stays the honest number: what finished, out of what was
// planned — the note prints both (`d9 × ~8 (cap 11)`), and a long search must stay inside its budget.
const midgame50 = {
  ...endgameBot,
  tuning: { ...endgameBot.tuning, breadthEarly: 50, breadthMidEarly: 50, breadthMidLate: 50, breadthLate: 50 },
};
const longSearch = await runSelectiveTacticalSearch(
  new Chess('r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 w - - 0 9'), [], midgame50,
  { deterministic: true, budgetMs: 11000, remainingClockMs: 900000 },
);
assert.equal(longSearch.budgetMs, 11000, 'the clock sets the budget, not the old 5 s cap');
assert.equal(longSearch.effectiveDepth, MAX_TACTICAL_DEPTH, `breadth 50 must plan all ${MAX_TACTICAL_DEPTH} plies on a long clock`);
assert.equal(Math.round(longSearch.averageWidth), 8, 'breadth 50 is eight replies wide');
assert.ok(longSearch.completedDepth >= 8, `a long clock must reach the deep end of its plan: ${longSearch.summaryNote}`);
assert.ok(longSearch.completedDepth <= longSearch.effectiveDepth, 'a pass never reports more plies than it planned');
assert.match(longSearch.summaryNote, /^d(\d+) × ~8 \(cap 11\)/, `the note states the realised shape: ${longSearch.summaryNote}`);
assert.equal(Number(longSearch.summaryNote.match(/^d(\d+)/)?.[1]), longSearch.completedDepth, 'the note and the result agree on depth');
assert.ok(longSearch.elapsedMs <= longSearch.budgetMs + 1000, `a long search must stay inside its budget (${longSearch.elapsedMs} ms)`);
const longNodes = longSearch.nodesSearched + longSearch.quiescenceNodes;
assert.ok(longNodes > 400000, `a long clock must actually spend the nodes it was given (${longNodes})`);
// Phase 0 telemetry: the search now reports where its budget went and how wide the tree really was, so
// "make the search cheaper" is measurable instead of guessed. The configured curve is a plan; this is
// what happened.
const telemetry = longSearch.debug;
assert.ok(telemetry, 'a search reports its own telemetry');
assert.ok(telemetry!.qShare > 0.6, `quiescence is where most nodes go (${(telemetry!.qShare * 100).toFixed(0)}%)`);
assert.ok(telemetry!.realisedWidth >= longSearch.averageWidth - 0.5 && telemetry!.realisedWidth <= longSearch.averageWidth * 2.5,
  `the realised width must be near the configured one (${telemetry!.realisedWidth.toFixed(1)} vs ${longSearch.averageWidth.toFixed(1)})`);
assert.ok(telemetry!.nodesPerMs > 10 && telemetry!.nodesPerMs < 1000, `throughput is measured (${telemetry!.nodesPerMs.toFixed(0)} nodes/ms)`);
// The short-budget regression: 2.6 s of a 60 s clock must still plan and complete what it did before
// (planned 10, completed 7 at breadth 50) — the long-clock ceiling must not leak into normal play.
const shortBudgetSearch = await runSelectiveTacticalSearch(
  new Chess('r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 w - - 0 9'), [], midgame50,
  { deterministic: true, budgetMs: 2600, remainingClockMs: 60000 },
);
assert.equal(shortBudgetSearch.effectiveDepth, 10, 'a 2.6 s budget still plans ten plies at breadth 50');
assert.ok(Math.abs(shortBudgetSearch.completedDepth - 7) <= 1,
  `a 2.6 s budget still completes about seven plies (±1): ${shortBudgetSearch.summaryNote}`);
assert.ok(shortBudgetSearch.elapsedMs < 3200, `a 2.6 s budget still finishes in about 2.6 s (${shortBudgetSearch.elapsedMs} ms)`);

const stalledRanker = { search: () => new Promise<string[]>(() => {}), searchScored: () => new Promise<never>(() => {}) } as unknown as BrowserEngine;
const started = performance.now();
const decision = await decideBotMove(quietMate, attacker, undefined, stalledRanker, 1100, null, { deterministic: true, remainingClockMs: 60000 });
assert.ok(performance.now() - started < 1400);
assert.ok(decision.tactical?.verifiedMate);
console.log(`Tactical fixtures passed: quiet mate, fork recognition, ${deepResult.completedDepth} plies to a verified mate, ${quietDeep.completedDepth} quiet plies (11 cap), endgame conversion (${played.join(' ')}), gauntlet blunder guard (29.${forkResult.chosen.san} over the Nxd1+ fork), long-clock depth (${longSearch.completedDepth}/${longSearch.effectiveDepth} plies at 11 s vs ${shortBudgetSearch.completedDepth}/${shortBudgetSearch.effectiveDepth} at 2.6 s), clock limits and cancellation.`);