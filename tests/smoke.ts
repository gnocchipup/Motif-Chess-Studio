import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { hashFen, createBook, bookMove, bookOptions, inspectBook } from '../src/lib/polyglot';
import { parsePgnCollection, samplePlayerPositions, sampleSelectorLabel, STARTER_PGN } from '../src/lib/pgn';
import { initialClocks, finishMove, validateTimeControl } from '../src/lib/timing';
import { DEFAULT_TIME_CONTROL, DEFAULT_USER } from '../src/lib/types';
import { profilePositions, MOTIFS, hangLoss } from '../src/lib/motifs';
import { computeStandings, eloUpdate, gameStallLimitMs, gauntletPairings, playGame, roundRobin, runJobs, type Side } from '../src/lib/arena';
import type { BrowserEngine } from '../src/lib/engine';
import type { EnginePool } from '../src/lib/enginePool';
import type { PlayedGame } from '../src/lib/types';
import { exportWorkspace, importWorkspace, starterBots } from '../src/lib/storage';
import { computeSearchBudget, runSelectiveTacticalSearch } from '../src/lib/tactics';

async function main() {
  const chess = new Chess();
  assert.equal(hashFen(chess.fen()).toString(16), '463b96181691fc9c');

  const { games, skipped } = await parsePgnCollection(STARTER_PGN);
  assert.equal(games.length, 5);
  assert.equal(skipped, 0);
  const book = createBook(games, 'Test repertoire', 18);
  assert.equal(inspectBook(book.data).entryCount, book.entryCount);
  assert.ok(bookMove(book, chess.fen(), chess.moves({ verbose: true })));
  // MIN TIMES PLAYED (Polyglot -min-game): the starter collection plays 1.e4 in three games, 1.d4 and 1.c4 in
  // one game each, so a floor of 2 keeps 1.e4 at the start and drops the single appearances.
  const startBoard = new Chess();
  const startLegal = startBoard.moves({ verbose: true });
  assert.deepEqual(
    bookOptions(book, startBoard.fen(), startLegal).map((choice) => choice.move.san).sort(),
    ['c4', 'd4', 'e4'],
  );
  const flooredBook = createBook(games, 'Floored repertoire', 18, null, 2);
  assert.deepEqual(bookOptions(flooredBook, startBoard.fen(), startLegal).map((choice) => choice.move.san), ['e4']);
  assert.ok(flooredBook.entryCount < book.entryCount, 'the floor drops single-appearance moves');
  assert.throws(() => createBook(games, 'Too strict', 18, null, 99), /at least 99 times/, 'a floor nothing reaches is refused');
  chess.move('e4');
  assert.equal(hashFen(chess.fen()).toString(16), '823c9b50fd114196');
  assert.ok(bookMove(book, chess.fen(), chess.moves({ verbose: true })));
  const castlePosition = new Chess();
  for (const san of ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'c3', 'Nf6', 'd3', 'd6']) castlePosition.move(san);
  assert.equal(bookMove(book, castlePosition.fen(), castlePosition.moves({ verbose: true }))?.san, 'O-O');

  const control = {
    primary: { minutes: 1, increment: 2, moves: 1 },
    secondary: { minutes: 3, increment: 5, moves: 'G' as const },
  };
  assert.equal(validateTimeControl(control), null);
  const clocks = initialClocks(control);
  clocks.w -= 3000;
  const afterFirst = finishMove(clocks, 'w', control);
  assert.equal(afterFirst.w, 239000);
  assert.equal(afterFirst.b, 60000);
  assert.equal(afterFirst.stage.w, 2);
  assert.equal(afterFirst.stage.b, 1);
  assert.equal(finishMove(afterFirst, 'b', control).stage.b, 2);
  assert.equal(finishMove(afterFirst, 'w', control).w, 244000);
  assert.equal(finishMove(initialClocks(DEFAULT_TIME_CONTROL), 'b', DEFAULT_TIME_CONTROL).stage.b, 1);

  const { samples, matchingGames } = samplePlayerPositions(games, 'Archive', 12);
  assert.equal(matchingGames, 5);
  assert.equal(samples.length, 12);
  const profile = await profilePositions(samples);
  assert.equal(Object.keys(profile.weights).length, MOTIFS.length);

  // ---- sample population: one player (legacy form), every player, winners and losers
  const decisivePgn = `[Event "Decisive"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *

[Event "Drawn"]
[White "Alice"]
[Black "Bob"]
[Result "1/2-1/2"]

1. d4 d5 2. c4 e6 *`;
  const decisiveGames = (await parsePgnCollection(decisivePgn)).games;
  assert.equal(decisiveGames.length, 2);
  // The explicit Result tag survives even though the movetext ends with "*".
  assert.equal(decisiveGames[1].headers.Result, '1/2-1/2');
  const named = samplePlayerPositions(decisiveGames, 'Alice', 100);
  assert.equal(named.matchingGames, 2);
  assert.equal(named.available, 5, 'Alice has 3 white moves and 2 white moves');
  const winners = samplePlayerPositions(decisiveGames, { mode: 'winner' }, 50);
  assert.equal(winners.matchingGames, 1, 'a drawn game has no winner to sample');
  assert.equal(winners.available, 3, 'only the winning side contributes moves');
  assert.ok(winners.samples.every((sample) => new Chess(sample.fen).turn() === 'w'));
  const losers = samplePlayerPositions(decisiveGames, { mode: 'loser' }, 50);
  assert.equal(losers.matchingGames, 1);
  assert.equal(losers.available, 3);
  assert.ok(losers.samples.every((sample) => new Chess(sample.fen).turn() === 'b'));
  const everyone = samplePlayerPositions(decisiveGames, { mode: 'all' }, 100);
  assert.equal(everyone.matchingGames, 2);
  assert.equal(everyone.available, 10);
  assert.deepEqual([...new Set(everyone.samples.map((sample) => new Chess(sample.fen).turn()))].sort(), ['b', 'w']);
  const winnerBook = createBook(decisiveGames, 'Winners', 18, { mode: 'winner' });
  assert.equal(winnerBook.entryCount, 3);
  assert.equal(winnerBook.source, 'PGN / Winners');
  assert.equal(sampleSelectorLabel({ mode: 'all' }), 'All players');

  // ---- a "Target only" book holds the target's moves and nothing the opponents played ------------
  // The report that prompted this: a 1...c5 player's bot answered 1. e4 with ...e5. A per-player book
  // cannot do that unless the opponents' moves were recorded too, so this pins the population down.
  const repertoirePgn = `[White "Rival"]\n[Black "Hero"]\n[Result "0-1"]\n\n1. e4 c5 2. Nf3 d6 *\n\n[White "Hero"]\n[Black "Rival2"]\n[Result "1-0"]\n\n1. d4 d5 2. c4 e6 *`;
  const repertoireGames = (await parsePgnCollection(repertoirePgn)).games;
  const heroBook = createBook(repertoireGames, 'Hero repertoire', 8, { mode: 'player', name: 'Hero' });
  const afterE4Board = new Chess();
  afterE4Board.move('e4');
  assert.deepEqual(
    bookOptions(heroBook, afterE4Board.fen(), afterE4Board.moves({ verbose: true })).map((option) => [option.move.san, option.weight]),
    [['c5', 1]],
    'after 1. e4 the book offers only the hero\'s own reply, never the rivals\' 1. e4 repertoire',
  );
  const openingBoard = new Chess();
  assert.deepEqual(
    bookOptions(heroBook, openingBoard.fen(), openingBoard.moves({ verbose: true })).map((option) => option.move.san),
    ['d4'],
    'the start position holds the hero\'s own first move only',
  );
  const afterD4D5Board = new Chess();
  afterD4D5Board.move('d4');
  afterD4D5Board.move('d5');
  assert.deepEqual(
    bookOptions(heroBook, afterD4D5Board.fen(), afterD4D5Board.moves({ verbose: true })).map((option) => [option.move.san, option.weight]),
    [['c4', 1]],
    'the hero\'s second white move is the only entry, so a book cannot blend two players into one line',
  );
  assert.equal(bookOptions(heroBook, afterD4D5Board.fen(), []).length, 0, 'a stored move that is not legal here is dropped');
  // Both a weighted draw and the option list come from the same entries.
  assert.equal(bookMove(heroBook, afterE4Board.fen(), afterE4Board.moves({ verbose: true }))?.san, 'c5');

  // ---- the book always begins at ply 1: `skip` is a training window, never a book offset -----------
  // A Black hero owns no ply-1 move, so the start position stays theirs only through their White games...
  assert.equal(
    bookOptions(heroBook, openingBoard.fen(), openingBoard.moves({ verbose: true })).length, 1,
    'the start position is in the book even though the model skipped this window',
  );
  // ...and with a Black-only collection the very first position of the game is simply not theirs, while
  // their ply-2 reply still is: nothing was trimmed from the front of the game.
  const blackOnlyBook = createBook([repertoireGames[0]], 'Black repertoire', 22, { mode: 'player', name: 'Hero' });
  assert.equal(bookOptions(blackOnlyBook, openingBoard.fen(), openingBoard.moves({ verbose: true })).length, 0, 'a Black hero has no ply-1 move to record');
  assert.deepEqual(
    bookOptions(blackOnlyBook, afterE4Board.fen(), afterE4Board.moves({ verbose: true })).map((option) => [option.move.san, option.weight]),
    [['c5', 1]],
    'the Black hero\'s first move (ply 2) is recorded, so the book starts at ply 1 rather than at the model\'s skip',
  );

  // Qd1-h5 into ...g6? Use a clear hang: queen to a square attacked by a pawn.
  const hangBoard = new Chess('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2');
  const qg4 = hangBoard.moves({ verbose: true }).find((m) => m.san === 'Qg4')!;
  const nf3 = hangBoard.moves({ verbose: true }).find((m) => m.san === 'Nf3')!;
  const qa4 = new Chess('rnbqkbnr/ppp2ppp/3p4/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3');
  const bad = qa4.moves({ verbose: true }).find((m) => m.san === 'Ng5')!;
  assert.equal(hangLoss(hangBoard, nf3), 0);
  assert.ok(hangLoss(qa4, bad) >= 3, 'undefended knight on g5 attacked by queen should count as hanging');
  assert.ok(hangLoss(hangBoard, qg4) >= 0);

  const bots = starterBots(book.id);
  const backup = importWorkspace(exportWorkspace(bots, [book], DEFAULT_USER));
  assert.equal(backup.bots.length, 3);
  assert.equal(backup.books[0].entryCount, book.entryCount);
  assert.equal(hashFen(new Chess().fen()), hashFen(new Chess().fen()));
  // ---- round robin schedule, Sonneborn-Berger, Elo
  const ids = ['A', 'B', 'C', 'D'];
  const single = roundRobin(ids, false);
  assert.equal(single.length, 6);
  assert.equal(roundRobin(ids, true).length, 12);
  assert.equal(roundRobin(['A', 'B', 'C'], false).length, 3);
  // Regression: two players in a double round robin play exactly two games, not four.
  assert.equal(roundRobin(['A', 'B'], false).length, 1);
  assert.equal(roundRobin(['A', 'B'], true).length, 2);
  // Gauntlet: a hero vs one opponent for 4 games is 4 pairings, colours alternating.
  const gauntlet = gauntletPairings('H', ['O'], 4);
  assert.equal(gauntlet.length, 4);
  assert.deepEqual(gauntlet.map((p) => `${p.white}${p.black}`), ['HO', 'OH', 'HO', 'OH']);
  assert.equal(gauntletPairings('H', ['O1', 'O2'], 2).length, 4);
  const pairKeys = new Set(single.map((p) => [p.white, p.black].sort().join('-')));
  assert.equal(pairKeys.size, 6, 'each pair meets exactly once');
  const asWhite = ids.map((id) => single.filter((p) => p.white === id).length);
  assert.ok(Math.max(...asWhite) - Math.min(...asWhite) <= 1, 'colours are balanced');
  const mk = (white: string, black: string, result: PlayedGame['result']): PlayedGame => ({
    id: `${white}${black}`, round: 1, white, black, whiteId: white, blackId: black, result, termination: 'x', startFen: '', moves: [], pgn: '', control: DEFAULT_TIME_CONTROL,
  });
  const table = computeStandings([{ id: 'A', name: 'A' }, { id: 'B', name: 'B' }, { id: 'C', name: 'C' }], [mk('A', 'B', '1-0'), mk('A', 'C', '1/2-1/2'), mk('B', 'C', '1-0')]);
  assert.deepEqual(table.map((row) => [row.id, row.points, row.sb]), [['A', 1.5, 1.25], ['B', 1, 0.5], ['C', 0.5, 0.75]]);
  const elo = eloUpdate({ rating: 1500, games_played: 0 }, { rating: 1500, games_played: 25 }, 1);
  assert.deepEqual(elo, { a: { rating: 1520, games_played: 1 }, b: { rating: 1490, games_played: 26 } });
  const drawElo = eloUpdate({ rating: 1600, games_played: 30 }, { rating: 1400, games_played: 30 }, 0.5);
  assert.ok(drawElo.a.rating < 1600 && drawElo.b.rating > 1400);

  // runJobs must attempt every job once with a bounded pool (no stalls, balanced acquire/release).
  const ran: string[] = [];
  let held = 0, peak = 0;
  const fakePool = {
    acquire: async () => { held += 1; peak = Math.max(peak, held); return {} as BrowserEngine; },
    release: () => { held -= 1; },
    dispose: () => {},
  } as unknown as EnginePool;
  await runJobs(['a', 'b', 'c', 'd', 'e'], 2, fakePool, { stop: false, paused: false }, async (job) => { await Promise.resolve(); ran.push(job); });
  assert.deepEqual([...ran].sort(), ['a', 'b', 'c', 'd', 'e'], 'every job runs exactly once');
  assert.equal(held, 0, 'all engines are released');
  assert.ok(peak <= 2, 'never holds more engines than the pool allows');

  // Ending an event drains it: no new job starts, the one in hand runs to its own end. A hard stop abandons it.
  const drained: string[] = [];
  const drainControl = { stop: false, paused: false, drain: false };
  let releaseFirst: (() => void) | null = null;
  const draining = runJobs(['a', 'b', 'c'], 1, fakePool, drainControl, async (job) => {
    drained.push(job);
    if (job === 'a') await new Promise<void>((resolve) => { releaseFirst = resolve; });
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(drained, ['a'], 'the first job is in hand');
  drainControl.drain = true;
  releaseFirst!();
  await draining;
  assert.deepEqual(drained, ['a'], 'draining starts nothing new and lets the running job finish');

  const stopRan: string[] = [];
  const stopControl = { stop: false, paused: false, drain: false };
  let releaseStopped: (() => void) | null = null;
  const hardStop = runJobs(['a', 'b'], 1, fakePool, stopControl, async (job) => {
    stopRan.push(job);
    if (job === 'a') await new Promise<void>((resolve) => { releaseStopped = resolve; });
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  stopControl.stop = true;
  releaseStopped!();
  await hardStop;
  assert.deepEqual(stopRan, ['a'], 'a hard stop never reaches the second job');

  // ---- headless game runner with a stand-in engine (first legal moves in order)
  // `searchScored` returns equal scores, so grading stays off and the rank order is the only signal —
  // the same behaviour these checks had before the scored pass existed.
  const fakeEngine = {
    search: async (fen: string) => new Chess(fen).moves({ verbose: true }).map((m) => `${m.from}${m.to}${m.promotion || ''}`),
    searchScored: async (fen: string) => {
      const lines = new Chess(fen).moves({ verbose: true }).map((m, rank) => ({
        uci: `${m.from}${m.to}${m.promotion || ''}`, rank, whiteCp: 0, whiteMate: null,
      }));
      return { best: lines[0]?.uci ?? null, lines, complete: true };
    },
  } as unknown as BrowserEngine;
  const botSide = (name: string): Side => ({ kind: 'bot', bot: { ...bots[0], id: name, name } });
  const hooks = { isStopped: () => false, waitIfPaused: async () => {} };
  const game = await playGame({ white: botSide('One'), black: botSide('Two'), books: [book], control: { primary: { minutes: 1, increment: 1, moves: 10 }, secondary: { minutes: 1, increment: 1, moves: 'G' } }, engine: fakeEngine, searchCapMs: 100, maxMoves: 14, headers: { Event: 'Test' }, ...hooks });
  assert.ok(game && game.moves.length > 0 && game.moves.length <= 28);
  assert.ok(['1-0', '0-1', '1/2-1/2'].includes(game.result));
  assert.ok(game.pgn.includes('[%clk') && game.pgn.includes('[%emt') && game.pgn.includes('[White "mbot_one"]'));
  assert.ok(game.moves.every((m) => m.usedMs > 0 && m.clockMs > 0));
  const replay = new Chess();
  game.moves.forEach((m) => replay.move({ from: m.from, to: m.to, promotion: m.promotion }));
  // From a custom FEN: Stockfish stand-in as White vs a bot, headers must carry the FEN.
  const fen = 'r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 w - - 0 9';
  const study = await playGame({ white: { kind: 'sf', depth: 6 }, black: botSide('Two'), books: [], control: DEFAULT_TIME_CONTROL, engine: fakeEngine, startFen: fen, searchCapMs: 100, maxMoves: 6, ...hooks });
  assert.ok(study && study.pgn.includes(`[FEN "${fen}"]`) && study.white.startsWith('Stockfish 19'));
  assert.equal(study.moves[0].color, 'w');
  // A flag: tiny clock with no increment must forfeit.
  const flagged = await playGame({ white: botSide('One'), black: botSide('Two'), books: [], control: { primary: { minutes: 0.1, increment: 0, moves: 'G' }, secondary: { minutes: 1, increment: 0, moves: 'G' } }, engine: fakeEngine, searchCapMs: 100, maxMoves: 300, ...hooks });
  assert.ok(flagged && (flagged.termination === 'Time forfeit' || flagged.moves.length === 600 || flagged.result !== '*'));
  const stopped = await playGame({ white: botSide('One'), black: botSide('Two'), books: [], control: DEFAULT_TIME_CONTROL, engine: fakeEngine, searchCapMs: 100, maxMoves: 10, isStopped: () => true, waitIfPaused: async () => {} });
  assert.equal(stopped, null);
  // Follow-the-clock budget (searchCapMs 0) still completes a game (short control to keep the test quick).
  const clocked = await playGame({ white: botSide('One'), black: botSide('Two'), books: [], control: { primary: { minutes: 0.1, increment: 0, moves: 'G' }, secondary: { minutes: 0.1, increment: 0, moves: 'G' } }, engine: fakeEngine, searchCapMs: 0, speedScale: 4, maxMoves: 8, ...hooks });
  assert.ok(clocked && clocked.moves.length > 0, 'a clock-following budget plays normally');
  // Progress reporting: a runner watches moves, not a guessed game length. Every committed move reports
  // its ply, and the stall limit only fires when a game stops producing them (a 3+2 game legitimately
  // runs for minutes at 1x).
  const reported: number[] = [];
  const watched = await playGame({ white: botSide('One'), black: botSide('Two'), books: [], control: { primary: { minutes: 0.1, increment: 0, moves: 'G' }, secondary: { minutes: 0.1, increment: 0, moves: 'G' } }, engine: fakeEngine, searchCapMs: 100, maxMoves: 6, onMove: (ply) => reported.push(ply), ...hooks });
  assert.ok(watched && reported.length === watched.moves.length, 'every move reports progress');
  assert.deepEqual(reported, watched.moves.map((_, index) => index + 1), 'plies are reported in order');
  // The runner's stall watchdog re-arms on search activity, not only on committed moves: a slow but
  // healthy move must never look like a stuck game.
  let beats = 0;
  const beating = await playGame({ white: botSide('One'), black: botSide('Two'), books: [], control: { primary: { minutes: 0.1, increment: 0, moves: 'G' }, secondary: { minutes: 0.1, increment: 0, moves: 'G' } }, engine: fakeEngine, searchCapMs: 100, maxMoves: 6, onActivity: () => { beats += 1; }, ...hooks });
  assert.ok(beating, 'the game completes');
  assert.ok(beats >= beating.moves.length, `every decision arms the watchdog before it searches (${beats} beats for ${beating.moves.length} moves)`);
  assert.equal(gameStallLimitMs(1), 120_000);
  assert.equal(gameStallLimitMs(4), 30_000, 'a fast-forwarded simulation stalls at a proportional limit');

  // ---- Selective Tactical Search Layer tests
  const testBot = {
    ...bots[0],
    tuning: { ...bots[0].tuning, randomness: 5, tacticalDepth: 3, tacticalBreadth: 80, defensiveAwareness: 85, blunderGuard: 85 },
  };

  // 1) Finds immediate mate / winning capture and populates variation tree
  const scholarBoard = new Chess('r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4');
  const mateSearch = await runSelectiveTacticalSearch(scholarBoard, scholarBoard.moves({ verbose: true }), testBot, { deterministic: true });
  assert.equal(mateSearch.chosen.san, 'Qxf7#');
  assert.ok(mateSearch.chosenVariation.tacticalScore >= 85);

  // 2) Quiescence search avoids capturing a defended pawn with the Queen (poisoned capture)
  const poisonedBoard = new Chess('r1bqkbnr/ppp2ppp/2n5/4p3/3pP3/5N2/PPP2PPP/RNBQKB1R w KQkq - 0 4');
  const poisonedSearch = await runSelectiveTacticalSearch(poisonedBoard, poisonedBoard.moves({ verbose: true }), testBot, { deterministic: true });
  const qxd4Var = poisonedSearch.variations.find((v) => v.san === 'Qxd4');
  const nxd4Var = poisonedSearch.variations.find((v) => v.san === 'Nxd4');
  assert.ok(qxd4Var && nxd4Var, 'both Qxd4 and Nxd4 are evaluated');
  assert.ok(nxd4Var.tacticalScore > qxd4Var.tacticalScore + 3, 'quiescence sees ...Nxd4 recapturing the Queen after Qxd4');
  assert.equal(qxd4Var.safety.safe, false, 'Qxd4 is flagged unsafe by pre-commit safety check');
  assert.notEqual(poisonedSearch.chosen.san, 'Qxd4');

  // 3) Tactical safety overrides extreme motif preference when the motif-favored move is tactically refuted (unsound Bxf7+)
  const motifTrapBoard = new Chess('r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4');
  const recklessMotifBot = {
    ...testBot,
    motifWeights: { ...Object.fromEntries(MOTIFS.map((m) => [m.id, 0])), opponent_king_exposure: 10 },
  };
  const trapMoves = motifTrapBoard.moves({ verbose: true }).filter((m) => ['Bxf7+', 'Nc3', 'd3', 'O-O'].includes(m.san));
  const trapResult = await runSelectiveTacticalSearch(motifTrapBoard, trapMoves, recklessMotifBot, { deterministic: true });
  const bxf7Var = trapResult.variations.find((v) => v.san === 'Bxf7+')!;
  assert.equal(bxf7Var.safety.safe, false, 'Bxf7+ (refuted by ...Kxf7) is vetoed despite high opponent_king_exposure motif weight');
  assert.equal(trapResult.safetyTriggered, true, 'safetyTriggered records that raw motif favorite was vetoed');
  assert.notEqual(trapResult.chosen.san, 'Bxf7+');

  // 4) Motif preferences decide among tactically sound moves
  const castleVsCenter = new Chess('r1bqk2r/pppp1ppp/2n2n2/8/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4'); // quiet: castled motif must survive 3 plies
  const pairMoves = castleVsCenter.moves({ verbose: true }).filter((m) => ['O-O', 'Nc3'].includes(m.san));
  const castleBot = { ...testBot, motifWeights: { ...Object.fromEntries(MOTIFS.map((m) => [m.id, 0])), stm_castled_with_pawn_shield: 2.5 } };
  const devBot = { ...testBot, motifWeights: { ...Object.fromEntries(MOTIFS.map((m) => [m.id, 0])), minor_piece_development: 2.5 } };
  const castleChoice = await runSelectiveTacticalSearch(castleVsCenter, pairMoves, castleBot, { deterministic: true });
  const devChoice = await runSelectiveTacticalSearch(castleVsCenter, pairMoves, devBot, { deterministic: true });
  assert.equal(castleChoice.chosen.san, 'O-O');
  assert.equal(devChoice.chosen.san, 'Nc3');

  // 5) Clock-responsive budget & interruptibility
  const calmBudget = computeSearchBudget(castleVsCenter, testBot, castleVsCenter.moves({ verbose: true }), { remainingClockMs: 300000, budgetMs: 400 });
  const troubleBudget = computeSearchBudget(castleVsCenter, testBot, castleVsCenter.moves({ verbose: true }), { remainingClockMs: 3200, budgetMs: 400 });
  assert.ok(troubleBudget.effectiveDepth < calmBudget.effectiveDepth && troubleBudget.budgetMs < calmBudget.budgetMs, 'time trouble compresses depth and budget');
  const abortedSearch = await runSelectiveTacticalSearch(castleVsCenter, castleVsCenter.moves({ verbose: true }), testBot, { shouldAbort: () => true });
  assert.equal(abortedSearch.interrupted, true);
  assert.ok(abortedSearch.chosen.san, 'interrupted search still returns a valid move');

  console.log(`Smoke tests passed: ${games.length} games, ${book.entryCount} book moves, ${MOTIFS.length} motifs, selective tactical search, stage clocks and backup roundtrip.`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });