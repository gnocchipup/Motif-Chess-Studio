import assert from 'node:assert/strict';
import {
  buildAnnotatedPgn,
  classifyWinDrop,
  computeSideSummary,
  evaluatePlayedMove,
  formatWhiteEval,
  moveAccuracyPercent,
  parseUciInfoScore,
  whiteWinPercent,
  type GameAnalysisReport,
  type PositionEval,
} from '../src/lib/gameAnalysis';
import { computeMatchmakingWeights, pickRandomMatch, pushRecentOpponent } from '../src/lib/matchmaking';
import { starterBots } from '../src/lib/storage';
import type { BotProfile, MoveRecord } from '../src/lib/types';

function makeSeededRng(seed = 123456789) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

async function main() {
  const [template] = starterBots('book');

  // ---- 1) Closest-rating matchmaking across a 200-bot pool
  const bigPool: BotProfile[] = Array.from({ length: 200 }, (_, i) => ({
    ...template,
    id: `bot-${i}`,
    name: `Bot ${i}`,
    rating: 800 + i * 9, // 800 .. 2591
    games_played: 10,
  }));

  const userElo = 1620;
  const rng = makeSeededRng(42);
  let recent: string[] = [];
  let whiteCount = 0;
  let totalDiff = 0;

  for (let game = 0; game < 600; game++) {
    const prevOpponent = recent[0];
    const match = pickRandomMatch(bigPool, userElo, recent, rng)!;
    assert.ok(match, 'match returned');
    if (prevOpponent) {
      assert.notEqual(match.bot.id, prevOpponent, 'never pairs an immediate rematch');
    }
    // Check that recent cooldown window (last 7 opponents in a 200-bot pool) is avoided
    for (const recentId of recent.slice(0, 7)) {
      assert.notEqual(match.bot.id, recentId, 'avoids recent cooldown window in large pool');
    }
    if (match.color === 'w') whiteCount += 1;
    totalDiff += match.ratingDiff;
    recent = pushRecentOpponent(recent, match.bot.id);
  }

  const whiteRatio = whiteCount / 600;
  const avgDiff = totalDiff / 600;
  assert.ok(whiteRatio > 0.42 && whiteRatio < 0.58, `random color balanced: ${whiteRatio}`);
  assert.ok(avgDiff < 160, `weighted toward closest rating (avg diff ${avgDiff.toFixed(1)} vs ~460 uniform)`);

  // Small 2-bot pool still prevents immediate rematches
  const twoBots = bigPool.slice(0, 2);
  const wTwo = computeMatchmakingWeights(twoBots, 1500, [twoBots[0].id]);
  assert.equal(wTwo[0], 0);
  assert.ok(wTwo[1] > 0);

  // ---- 2) White-normalized UCI score parsing
  const wInfo = parseUciInfoScore('info depth 20 seldepth 28 multipv 1 score cp 135 nodes 150000 pv e2e4 e7e5', 'w')!;
  assert.equal(wInfo.whiteCp, 135);
  assert.equal(wInfo.bestUci ?? wInfo.pvMove, 'e2e4');

  const bInfo = parseUciInfoScore('info depth 20 seldepth 28 multipv 1 score cp 135 nodes 150000 pv c7c5 g1f3', 'b')!;
  assert.equal(bInfo.whiteCp, -135, 'Black +135 cp is -135 cp from White POV');
  assert.equal(formatWhiteEval(bInfo.whiteCp, bInfo.whiteMate), '-1.35');

  const bMates = parseUciInfoScore('info depth 20 score mate 3 pv d8h4', 'b')!;
  assert.equal(bMates.whiteMate, -3, 'Black mates in 3 -> -3 from White POV');
  assert.equal(formatWhiteEval(bMates.whiteCp, bMates.whiteMate), '-#3');

  const bGetsMated = parseUciInfoScore('info depth 20 score mate -2 pv g8h8', 'b')!;
  assert.equal(bGetsMated.whiteMate, 2, 'Black gets mated in 2 -> +2 from White POV');
  assert.equal(formatWhiteEval(bGetsMated.whiteCp, bGetsMated.whiteMate), '#2');

  // ---- 3) Lichess win%, accuracy%, and >=5% / >=10% / >=15% error classifications
  assert.equal(Math.round(whiteWinPercent(0) * 100) / 100, 50);
  assert.equal(moveAccuracyPercent(0), 100);
  assert.equal(classifyWinDrop(2.5), 'good');
  assert.equal(classifyWinDrop(5.0), 'inaccuracy');
  assert.equal(classifyWinDrop(10.0), 'mistake');
  assert.equal(classifyWinDrop(15.0), 'blunder');
  assert.equal(classifyWinDrop(18.0, true), 'best', 'engine top choice is never penalized');

  const pos0: PositionEval = {
    ply: 0, fen: 'start', turn: 'w', depth: 20, whiteCp: 25, whiteMate: null, matedSide: null,
    winWhite: whiteWinPercent(25), bestUci: 'e2e4', bestSan: 'e4', evalLabel: '+0.25',
  };
  const pos1: PositionEval = {
    ply: 1, fen: 'after1', turn: 'b', depth: 20, whiteCp: -240, whiteMate: null, matedSide: null,
    winWhite: whiteWinPercent(-240), bestUci: 'e7e5', bestSan: 'e5', evalLabel: '-2.40',
  };
  const rec1: MoveRecord = {
    color: 'w', san: 'f4', from: 'f2', to: 'f4', clockMs: 598000, usedMs: 2000, source: 'human',
  };
  const moveEval = evaluatePlayedMove(1, rec1, pos0, pos1);
  assert.equal(moveEval.classification, 'blunder');
  assert.equal(moveEval.glyph, '??');
  assert.equal(moveEval.cpLoss, 265);
  assert.equal(moveEval.bestSan, 'e4');

  const summaryW = computeSideSummary([moveEval], [pos0, pos1], 'w');
  assert.equal(summaryW.acpl, 265);
  assert.equal(summaryW.blunders, 1);
  assert.ok(summaryW.accuracy > 0 && summaryW.accuracy < 60);

  const report: GameAnalysisReport = {
    targetDepth: 20,
    totalPlies: 1,
    completedPlies: 1,
    status: 'done',
    positions: [pos0, pos1],
    moves: [moveEval],
    summary: { w: summaryW, b: computeSideSummary([], [pos0, pos1], 'b') },
  };
  const pgn = buildAnnotatedPgn({ Event: 'Test', White: 'tester', Black: 'mbot_bot', Result: '*' }, undefined, [rec1], report);
  assert.ok(pgn.includes('[%eval -2.40]') && pgn.includes('[%clk ') && pgn.includes('[%emt '), pgn);

  console.log(`Matchmaking & post-game analysis unit tests passed: avgDiff=${avgDiff.toFixed(1)} Elo over 200 bots, 0 immediate rematches, Lichess accuracy=${summaryW.accuracy}%.`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
