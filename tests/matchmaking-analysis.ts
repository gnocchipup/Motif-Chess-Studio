import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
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
import { blunderNote, materialCheckLine, tagLabel } from '../src/lib/blunderNote';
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
  // The whole line survives the parse: `PositionEval.pv` is a straight copy of this, and it is what the blunder
  // note's material walk reads.
  assert.deepEqual(wInfo.pv, ['e2e4', 'e7e5'], 'the full PV survives parsing');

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

  // ---- 4) M / L blunder tags: the bot builder's own win-conversion and material readings, reused after the fact.
  // Every PV below is replayed through chess.js first, so a fixture can never describe an illegal line.
  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const play = (fen: string, uci: string) => {
    const board = new Chess(fen);
    board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    return board.fen();
  };
  const pv = (fen: string, moves: string[]) => {
    let at = fen;
    for (const move of moves) at = play(at, move);
    return moves;
  };

  // (a) M — Rxa8 wins a whole rook and keeps it; Kc3 leaves it on the board.
  const ROOK_END = 'r3k3/8/8/8/8/1K6/8/R7 w - - 0 1';
  const missedRook = blunderNote({
    beforeFen: ROOK_END, color: 'w',
    bestPv: pv(ROOK_END, ['a1a8', 'e8d7', 'a8b8']), bestWhiteMate: null,
    playedUci: 'b3c3', replyPv: pv(play(ROOK_END, 'b3c3'), ['e8d7']),
  });
  assert.deepEqual(missedRook?.tags, ['M']);
  assert.deepEqual(missedRook?.missedWin, { kind: 'material', ply: 1, band: 4, gain: 500 });
  assert.equal(tagLabel(missedRook!, 'M'), 'missed +5.00 by ply 1');

  // SF19 Full at depth 20. Bxc6 on ply 12 is answered on a different square.
  const qd6Fen = 'r1bq4/p5k1/2p4p/2Np1np1/5p2/1BPQ1P2/PP4PP/4R1K1 b - - 0 23';
  const uciLine = (san: string) => {
    const board = new Chess(qd6Fen);
    return san.split(' ').map(move => board.move(move).lan);
  };
  const qd6 = {
    beforeFen: qd6Fen, color: 'b' as const, playedUci: 'd8d6',
    bestPv: uciLine('Qb6 Kh1 Qxc5 Re5 Kf6 Re2 Bd7 Bc2 Qd6 b4 Rf8 Qd2'),
    replyPv: uciLine('Qd6 Na6 Ne3 Qd4+ Qf6 Qa4 Bxa6 Qxa6 Kh8 Ba4 Rb8 Bxc6 Rxb2 Qc8+ Kg7 Qc7+').slice(1),
  };
  assert.equal(blunderNote({ ...qd6, replyPv: qd6.replyPv.slice(0, 11) })?.materialLoss?.deficit, 100);
  assert.deepEqual(blunderNote(qd6)?.tags, ['M']);
  assert.equal(blunderNote(qd6)?.missedWin?.gain, 300);
  const lateLoss = uciLine('Qd6 Na6 Ne3 Qd4+ Qf6 Qa4 Bxa6 Qxa6 Kh8 Ba4 Rb8 h3 Kg8 Bxc6');
  assert.deepEqual(blunderNote({ ...qd6, replyPv: lateLoss.slice(1) })?.tags, ['M']);
  const answeredRecovery = uciLine('Qd6 Na6 Ne3 Qd4+ Qf6 Qa4 Bxa6 Qxa6 Kh8 Ba4 Rb8 Bxc6 Rxb2 Qxa7');
  assert.deepEqual(blunderNote({ ...qd6, replyPv: answeredRecovery.slice(1) })?.tags, ['M', 'L']);

  // (b) L under a capture debt — `…Nxc3` took a knight, so declining `bxc3` is a loss even though the walk from the
  // root never sees the capture happen. Without the debt the very same line reads as level.
  const DEBT_FEN = 'r1bqkbnr/pppp1ppp/8/4p3/8/2n5/PPPPPPPP/R1BQKBNR w KQkq - 0 3';
  const debt = {
    beforeFen: DEBT_FEN, color: 'w' as const, bestWhiteMate: null,
    bestPv: pv(DEBT_FEN, ['b2c3']), playedUci: 'd2d4', replyPv: pv(play(DEBT_FEN, 'd2d4'), ['d7d5']),
  };
  assert.equal(blunderNote({ ...debt, debtCp: 0 }), null, 'a walk that never sees the capture reads as level');
  const unpaid = blunderNote({ ...debt, debtCp: 300 });
  assert.deepEqual(unpaid?.tags, ['L']);
  assert.deepEqual(unpaid?.materialLoss, { ply: 1, band: 4, deficit: 300 });

  // (c) L by mate through the real post-game path — 2.g4?? allows Qh4#, which Stockfish scores `mate 1` for Black,
  // i.e. `-#1` for White. This is exactly the reading the live build printed for that game.
  const beforeG4 = play(play(START_FEN, 'f2f3'), 'e7e5');
  const beforePos: PositionEval = {
    ply: 2, fen: beforeG4, turn: 'w', depth: 20, whiteCp: 20, whiteMate: null, matedSide: null,
    winWhite: whiteWinPercent(20), bestUci: 'g1h3', bestSan: 'Nh3', evalLabel: '+0.20',
    pv: pv(beforeG4, ['g1h3', 'b8c6']),
  };
  const afterPos: PositionEval = {
    ply: 3, fen: play(beforeG4, 'g2g4'), turn: 'b', depth: 20, whiteCp: -9950, whiteMate: -1, matedSide: null,
    winWhite: whiteWinPercent(-9950, -1), bestUci: 'd8h4', bestSan: 'Qh4#', evalLabel: '-#1',
  };
  const g4: MoveRecord = { color: 'w', san: 'g4', from: 'g2', to: 'g4', clockMs: 590000, usedMs: 1200, source: 'human' };
  const g4Eval = evaluatePlayedMove(3, g4, beforePos, afterPos, { materialDebt: 0 });
  assert.equal(g4Eval.classification, 'blunder');
  assert.deepEqual(g4Eval.blunder?.tags, ['L']);
  assert.equal(g4Eval.blunder?.materialLoss?.matedIn, 1);
  assert.equal(g4Eval.blunder?.text, 'L mated in 1');

  // (d) the same reading from a score: the position `gate.ts` measured, where 29 of White's 34 legal moves are `#-1`.
  const MATED_IN_1 = '2kr1r2/Bpp5/2p2n1p/P3p3/4P3/2R2pP1/1PP1q2P/2Q2RK1 w - - 0 23';
  const mated = blunderNote({
    beforeFen: MATED_IN_1, color: 'w', bestPv: pv(MATED_IN_1, ['c1d1']), bestWhiteMate: null,
    playedUci: 'c3c4', replyPv: [], afterWhiteMate: -1,
  });
  assert.deepEqual(mated?.tags, ['L']);
  assert.equal(mated?.materialLoss?.matedIn, 1);

  // (e) no tag when there is nothing to explain: playing the winning move yourself, and a line too short to read.
  assert.equal(blunderNote({
    beforeFen: ROOK_END, color: 'w', bestPv: pv(ROOK_END, ['a1a8', 'e8d7', 'a8b8']), bestWhiteMate: null,
    playedUci: 'a1a8', replyPv: pv(play(ROOK_END, 'a1a8'), ['e8d7', 'a8b8']),
  }), null, 'the win the player took is not a missed win');
  assert.equal(blunderNote({
    beforeFen: START_FEN, color: 'w', bestPv: [], bestWhiteMate: null, playedUci: 'e2e4', replyPv: [],
  }), null, 'an empty PV is silence, not a verdict');

  // (g) both at once: the best line wins a rook (M) and the played move drops one (L) — the classic double blow.
  const both = blunderNote({
    beforeFen: ROOK_END, color: 'w', bestPv: pv(ROOK_END, ['a1a8', 'e8d7', 'a8b8']), bestWhiteMate: null,
    playedUci: 'b3c3', replyPv: pv(play(ROOK_END, 'b3c3'), ['a8a1']),
  });
  assert.deepEqual(both?.tags, ['M', 'L']);
  assert.equal(both?.text, 'M missed +5.00 by ply 1 · L ends 5.00 down by ply 2');

  /**
   * (h) the amount is the parity at the **end** of the 12-ply check, never the dip it was first seen at.
   *
   * Reported 2026-12-09: a blunder that loses the exchange (a rook for a bishop, so 2.00 of material) was reviewed as
   * `L ends 5.00 down by ply 4` — the whole rook. The engine's PV stopped on the rook capture itself, so the ply the
   * loss *first showed* was also the last ply the walk had, and the dip became the verdict. Answering the capture two
   * plies later inside the same line is the difference between the two numbers, and the ply must not move.
   */
  // White Rf1 + f2/g2/h2 against Black Bb5 + f7/g7/h7: `h3??` allows …Bc4/…Bxf1, `Kxf1` takes it back.
  const EXCHANGE_FEN = '6k1/5ppp/8/1b6/8/8/5PPP/5RK1 w - - 0 1';
  const EXCHANGE_LINE = ['b5c4', 'f2f4', 'c4f1', 'g1f1', 'g8f8', 'f1f2', 'f8e7', 'f2e3', 'e7d6', 'e3d4', 'd6e6'];
  const exchange = (replyPv: string[]) => blunderNote({
    beforeFen: EXCHANGE_FEN, color: 'w', bestPv: [], bestWhiteMate: null, playedUci: 'h2h3', replyPv,
  });
  const stoppedOnCapture = exchange(EXCHANGE_LINE.slice(0, 3));
  assert.equal(stoppedOnCapture?.materialLoss?.ply, 4, 'the rook falls on ply 4');
  assert.equal(stoppedOnCapture?.materialLoss?.deficit, 500, 'a line that stops on the capture bills the whole rook');
  assert.equal(stoppedOnCapture?.text, 'L ends 5.00 down by ply 4', 'this is the reading that was reported');
  const answered = exchange(EXCHANGE_LINE);
  assert.equal(answered?.materialLoss?.ply, 4, 'the ply is where some material became irrecoverable — it does not move');
  assert.equal(answered?.materialLoss?.deficit, 200, 'the exchange, not the rook: 5.00 − 3.00');
  assert.equal(answered?.materialLoss?.band, 4);
  assert.equal(answered?.text, 'L ends 2.00 down by ply 4', 'the true material parity at the end of the check');

  /**
   * (i) which is why the review continues a line that stopped short of the check: see `materialCheckLine`. It asks the
   * caller's engine for the best play **from the position the line stopped at**, and stops as soon as the walk can
   * reach ply 12.
   */
  const asked: string[] = [];
  const continued = await materialCheckLine(EXCHANGE_FEN, 'h2h3', EXCHANGE_LINE.slice(0, 3), async (fen) => {
    asked.push(fen);
    return EXCHANGE_LINE.slice(3);
  });
  let nextPly = 0;
  const singleSteps = await materialCheckLine(EXCHANGE_FEN, 'h2h3', [], async () => [EXCHANGE_LINE[nextPly++]]);
  assert.deepEqual(singleSteps, EXCHANGE_LINE.slice(0, 11), 'even one-ply continuations reach the horizon');
  assert.deepEqual(continued, EXCHANGE_LINE, 'the whole line, in order');
  assert.equal(asked.length, 1, 'one search is enough when the continuation is long');
  assert.equal(
    asked[0],
    play(play(play(play(EXCHANGE_FEN, 'h2h3'), 'b5c4'), 'f2f4'), 'c4f1'),
    'it asks about the position the line stopped at, after the capture',
  );
  assert.equal(
    blunderNote({ beforeFen: EXCHANGE_FEN, color: 'w', bestPv: [], bestWhiteMate: null, playedUci: 'h2h3', replyPv: continued })?.text,
    answered?.text,
    'the continued line reads like the full one',
  );
  let calls = 0;
  const count = async () => { calls += 1; return []; };
  assert.deepEqual(
    await materialCheckLine(EXCHANGE_FEN, 'h2h3', EXCHANGE_LINE, count),
    EXCHANGE_LINE,
    'a line that already reaches the horizon is returned untouched',
  );
  assert.equal(calls, 0, 'and costs no search at all');
  assert.deepEqual(
    await materialCheckLine(EXCHANGE_FEN, 'h2h3', EXCHANGE_LINE.slice(0, 3), count),
    EXCHANGE_LINE.slice(0, 3),
    'a search with nothing to say stops the walk where it is',
  );
  assert.equal(calls, 1, 'and is not retried in a loop');
  assert.deepEqual(
    await materialCheckLine(EXCHANGE_FEN, 'h2h3', ['b5c4', 'e2e4'], count),
    ['b5c4', 'e2e4'],
    'a line that cannot be replayed cannot be continued',
  );
  assert.equal(calls, 1, 'nothing is asked about a position it never reached');
  assert.deepEqual(
    await materialCheckLine(beforeG4, 'g2g4', ['d8h4'], count),
    ['d8h4'],
    'a line that ends in mate has nothing left to continue',
  );
  assert.equal(calls, 1, 'so the mate costs no search');
  assert.deepEqual(
    await materialCheckLine(EXCHANGE_FEN, 'h2h3', EXCHANGE_LINE.slice(0, 3), async () => { throw new Error('engine gone'); }),
    EXCHANGE_LINE.slice(0, 3),
    'an engine that throws is a short reading, not a crashed review',
  );

  // (j) the review's own path: `evaluatePlayedMove` walks `after.pv` unless it is handed the continued line.
  const exchangeBefore: PositionEval = {
    ply: 0, fen: EXCHANGE_FEN, turn: 'w', depth: 20, whiteCp: 0, whiteMate: null, matedSide: null,
    winWhite: whiteWinPercent(0), bestUci: 'f1e1', bestSan: 'Re1', evalLabel: '0.00', pv: [],
  };
  const exchangeAfter: PositionEval = {
    ply: 1, fen: play(EXCHANGE_FEN, 'h2h3'), turn: 'b', depth: 20, whiteCp: -520, whiteMate: null, matedSide: null,
    winWhite: whiteWinPercent(-520), bestUci: 'b5c4', bestSan: 'Bc4', evalLabel: '-5.20', pv: EXCHANGE_LINE.slice(0, 3),
  };
  const h3: MoveRecord = { color: 'w', san: 'h3', from: 'h2', to: 'h3', clockMs: 590000, usedMs: 900, source: 'human' };
  const shortRead = evaluatePlayedMove(1, h3, exchangeBefore, exchangeAfter);
  assert.equal(shortRead.classification, 'blunder');
  assert.equal(shortRead.blunder?.text, 'L ends 5.00 down by ply 4', 'the PV stopped on the capture');
  const continuedRead = evaluatePlayedMove(1, h3, exchangeBefore, exchangeAfter, { playedPv: EXCHANGE_LINE });
  assert.equal(continuedRead.blunder?.text, 'L ends 2.00 down by ply 4', 'the continued line reads the exchange');
  assert.equal(continuedRead.blunder?.materialLoss?.ply, 4, 'the ply is unchanged');
  assert.equal(continuedRead.winDrop, shortRead.winDrop, 'continuing the line changes no score');

  // (f) it rides into the PGN comment and the side summary, which is where a review actually reads it.
  const foolsReport: GameAnalysisReport = {
    targetDepth: 20, totalPlies: 3, completedPlies: 3, status: 'done',
    positions: [beforePos, afterPos], moves: [g4Eval],
    summary: {
      w: computeSideSummary([g4Eval], [beforePos, afterPos], 'w'),
      b: computeSideSummary([], [beforePos, afterPos], 'b'),
    },
  };
  assert.equal(foolsReport.summary.w.materialLosses, 1);
  assert.equal(foolsReport.summary.w.missedWins, 0);
  const foolsPgn = buildAnnotatedPgn({ Event: 'Test', Result: '0-1' }, undefined, [
    { color: 'w', san: 'f3', from: 'f2', to: 'f3', clockMs: 598000, usedMs: 900, source: 'human' },
    { color: 'b', san: 'e5', from: 'e7', to: 'e5', clockMs: 598000, usedMs: 800, source: 'human' },
    g4,
  ], foolsReport);
  assert.ok(foolsPgn.includes('L mated in 1'), foolsPgn);

  console.log(`Matchmaking & post-game analysis unit tests passed: avgDiff=${avgDiff.toFixed(1)} Elo over 200 bots, 0 immediate rematches, Lichess accuracy=${summaryW.accuracy}%, blunder tags M/L verified.`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
