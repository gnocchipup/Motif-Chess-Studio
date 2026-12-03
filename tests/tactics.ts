import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { decideBotMove } from '../src/lib/bot';
import type { BrowserEngine } from '../src/lib/engine';
import { exportWorkspace, importWorkspace, starterBots } from '../src/lib/storage';
import { computeSearchBudget, runSelectiveTacticalSearch } from '../src/lib/tactics';
import { DEFAULT_TUNING, DEFAULT_USER, MAX_TACTICAL_DEPTH } from '../src/lib/types';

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
assert.equal(deepResult.effectiveDepth, 11);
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
assert.equal(quietDeep.effectiveDepth, 11);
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

// A stalled rank provider must not starve the bot's local decision.
const stalledRanker = { search: () => new Promise<string[]>(() => {}) } as unknown as BrowserEngine;
const started = performance.now();
const decision = await decideBotMove(quietMate, attacker, undefined, stalledRanker, 1100, null, { deterministic: true, remainingClockMs: 60000 });
assert.ok(performance.now() - started < 1400);
assert.ok(decision.tactical?.verifiedMate);
console.log(`Tactical fixtures passed: quiet mate, fork recognition, ${deepResult.completedDepth} plies to a verified mate, ${quietDeep.completedDepth} quiet plies (11 cap), clock limits and cancellation.`);