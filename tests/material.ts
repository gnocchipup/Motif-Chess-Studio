import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { MaterialEngine, MATERIAL_MATE } from '../src/lib/materialEngine';
import {
  computeMaterialGateBudget, GATE_SAFETY_MS, materialPlyOf, materialQuiescenceWidth, materialRootWidth,
  materialWidthAtPly, meanMaterialWidth, repetitionPenalty, runMaterialGate,
} from '../src/lib/materialGate';
import { computeSearchBudget } from '../src/lib/tactics';
import { normalizeBot, starterBots } from '../src/lib/storage';
import { DEFAULT_TUNING, MAX_MATERIAL_PLY, MAX_TACTICAL_DEPTH, type BotProfile } from '../src/lib/types';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
/** The gauntlet position from 2026-12-04: 28.Rf4?? was played; the material engine says it loses 3. */
const QHX5 = 'r4k2/5pp1/p4b2/1p5r/3Pq3/1P2P2P/P2B2P1/3Q1RK1 w - - 0 28';

const botWith = (tuning: Partial<BotProfile['tuning']>, quality?: BotProfile['quality']): BotProfile => ({
  id: 'test', name: 'Gate', description: '', createdAt: '', updatedAt: '', source: 'test',
  gamesAnalyzed: 0, samplesAnalyzed: 0, motifWeights: {}, motifStats: {}, bookId: null,
  tuning: { ...DEFAULT_TUNING, tacticalEngine: 'B', ...tuning },
  rating: 1500, games_played: 0, quality,
});

const wide = { breadthEarly: 100, breadthMidEarly: 100, breadthMidLate: 100, breadthLate: 100 };

/** Perft through the engine's own move generator, to prove the port's rules agree with chess.js. */
function materialPerft(fen: string, depth: number): number {
  const engine = new MaterialEngine(fen);
  const internals = engine as unknown as {
    gen: (ply: number, capturesOnly: boolean) => number;
    moves: Int32Array[];
    make: (move: number) => boolean;
    unmake: (move: number) => void;
  };
  const walk = (plies: number): number => {
    if (plies === 0) return 1;
    const count = internals.gen(plies, false);
    const words: number[] = [];
    for (let index = 0; index < count; index++) words.push(internals.moves[plies][index]);
    let total = 0;
    for (const word of words) {
      if (!internals.make(word)) continue;
      total += walk(plies - 1);
      internals.unmake(word);
    }
    return total;
  };
  return walk(depth);
}

function chessPerft(fen: string, depth: number): number {
  const board = new Chess(fen);
  const walk = (plies: number): number => {
    if (plies === 0) return 1;
    let total = 0;
    for (const move of board.moves({ verbose: true })) {
      board.move(move);
      total += walk(plies - 1);
      board.undo();
    }
    return total;
  };
  return walk(depth);
}

async function main() {
  // ---------------------------------------------------------------- 1. the port is faithful
  for (const depth of [1, 2, 3]) {
    assert.equal(materialPerft(START, depth), chessPerft(START, depth), `perft ${depth} must match chess.js`);
  }
  assert.equal(materialPerft(START, 3), 8902);
  assert.equal(new MaterialEngine(START).rootMoves().length, 20);
  assert.equal(new MaterialEngine(QHX5).materialPawns(), -3, 'the engine reads Black three pawns up');

  // Deterministic: same input, same score and line, every time.
  const repeatA = await new MaterialEngine(QHX5).think({ maxDepth: 5, deadline: Date.now() + 5000, shuffle: false });
  const repeatB = await new MaterialEngine(QHX5).think({ maxDepth: 5, deadline: Date.now() + 5000, shuffle: false });
  assert.deepEqual(repeatA, repeatB);
  assert.equal(repeatA?.score, 200, 'Qxh5 wins a pawn for the mover');
  assert.equal(repeatA?.pv.length ? MaterialEngine.uci(repeatA.pv[0]) : '', 'd1h5');

  // Mates are reported as material-infinity, not as a pawn count.
  const mate = await new MaterialEngine('7k/8/5K2/8/8/2Q5/8/8 w - - 0 1').think({ maxDepth: 3, deadline: Date.now() + 5000, shuffle: false });
  assert.ok(mate && Math.abs(mate.score) >= MATERIAL_MATE - 200);

  // ---------------------------------------------------------------- 2. breadth mapping
  const allHigh = { ...DEFAULT_TUNING, ...wide, tacticalEngine: 'B' as const, tacticalDepth: MAX_MATERIAL_PLY };
  assert.equal(materialPlyOf(allHigh), MAX_MATERIAL_PLY);
  assert.equal(materialPlyOf({ ...allHigh, tacticalDepth: 99 }), MAX_MATERIAL_PLY, 'the gate ceiling is 12');
  // 100 means "no pruning at all": every legal move at the root, every child inside the tree.
  assert.equal(materialRootWidth(allHigh, MAX_MATERIAL_PLY), Infinity);
  assert.equal(materialWidthAtPly(allHigh, 4, MAX_MATERIAL_PLY), Infinity);
  assert.equal(materialQuiescenceWidth(allHigh, MAX_MATERIAL_PLY), Infinity);
  assert.equal(meanMaterialWidth(allHigh, MAX_MATERIAL_PLY), Infinity);
  // A normal curve prunes, and more breadth always keeps at least as much as less breadth.
  const midTuning = { ...allHigh, breadthEarly: 65, breadthMidEarly: 65, breadthMidLate: 65, breadthLate: 65 };
  const lowTuning = { ...midTuning, breadthMidEarly: 20, breadthMidLate: 20, breadthLate: 20 };
  assert.ok(materialRootWidth(midTuning, MAX_MATERIAL_PLY) < Infinity);
  assert.ok(materialWidthAtPly(lowTuning, 8, MAX_MATERIAL_PLY) < materialWidthAtPly(midTuning, 8, MAX_MATERIAL_PLY));
  assert.ok(materialWidthAtPly(midTuning, 8, MAX_MATERIAL_PLY) < materialWidthAtPly(allHigh, 8, MAX_MATERIAL_PLY));

  // ---------------------------------------------------------------- 3. the budget follows the clock, not a 12 s constant
  const board = new Chess(QHX5);
  const legal = board.moves({ verbose: true });
  const slow = computeMaterialGateBudget(board, botWith(wide), legal, { remainingClockMs: 900000, budgetMs: 60000 });
  assert.equal(slow.budgetMs, 60000, 'a slow game hands the gate the whole pacing slice');
  const fast = computeMaterialGateBudget(board, botWith(wide), legal, { remainingClockMs: 30000, budgetMs: 60000 });
  assert.ok(fast.budgetMs < slow.budgetMs, 'a short clock gets less');
  assert.equal(computeMaterialGateBudget(board, botWith(wide), legal, { remainingClockMs: 60000, budgetMs: 200 }).budgetMs, 200);
  assert.equal(computeMaterialGateBudget(board, botWith(wide), legal, { remainingClockMs: 60000, budgetMs: 2600 }).budgetMs, 2600, 'a 3+2 slice is unchanged');
  assert.equal(computeMaterialGateBudget(board, botWith(wide), legal, { remainingClockMs: 900000, budgetMs: 999999 }).budgetMs, GATE_SAFETY_MS, 'the safety net is the only absolute ceiling');
  // Option A is deliberately untouched: it keeps its own 12 s cap.
  const startBoard = new Chess(START);
  assert.equal(computeSearchBudget(startBoard, botWith({}), startBoard.moves({ verbose: true }), { remainingClockMs: 900000, budgetMs: 60000 }).budgetMs, 12000);

  // ---------------------------------------------------------------- 4. gating the nonsense move
  const gate = await runMaterialGate(board, [], botWith({ ...wide, tacticalDepth: 5 }), { budgetMs: 900, deterministic: true });
  const byUci = new Map(gate.variations.map((variation) => [variation.uci, variation]));
  assert.equal(gate.variations.length, legal.length, 'all-high root breadth feeds every legal move to the gate');
  // Qc2 walks the queen in front of Black's queen: the "loses in 3-4 plies" case the gate exists for.
  const qc2 = byUci.get('d1c2');
  assert.ok(qc2 && !qc2.safety.safe, 'Qc2 must be gated: it loses the queen');
  assert.ok((qc2?.safety.materialLoss ?? 0) >= 2, 'Qc2 loses at least two pawns of material');
  assert.match(qc2?.safety.reason ?? '', /loses .* material/);
  assert.notEqual(gate.chosen.san, 'Qc2');
  // Rf4 is *positionally* refuted (…Qd5), not materially, so the gate keeps it — that is option A's job
  // and the documented limit of a material-only gate.
  assert.ok(byUci.get('f1f4')?.safety.safe, 'a material-neutral move is not a gate verdict');
  const qxh5 = byUci.get('d1h5');
  assert.ok(qxh5?.safety.safe, 'Qxh5 is safe and wins material');
  assert.ok((qxh5?.tacticalScore ?? 0) >= 1.5);
  assert.ok(gate.completedDepth >= 4, 'the gate reports the plies it actually reached');
  assert.match(gate.summaryNote, /^material d\d+\/5/);

  // The all-high verdict for a root equals the unpruned engine's own per-root score (the invariant).
  const reference = new MaterialEngine(QHX5);
  const referenceRoot = reference.rootMoves().find((root) => root.uci === 'd1h5');
  assert.ok(referenceRoot);
  const referenceScore = await reference.scoreRoot(referenceRoot.word, { maxDepth: 4, deadline: Date.now() + 5000, shuffle: false });
  assert.equal(qxh5?.materialScore, (referenceScore?.score ?? 0) / 100);

  // A long pacing slice lets the gate finish the twelve plies it was asked for — that is the point of
  // removing the 12 s constant. Measured ~9 s, so the suite can afford this one slow case.
  const deep = await runMaterialGate(new Chess(QHX5), [], botWith({ tacticalDepth: MAX_MATERIAL_PLY }), { budgetMs: 45000, deterministic: true });
  assert.equal(deep.effectiveDepth, MAX_MATERIAL_PLY);
  assert.equal(deep.completedDepth, MAX_MATERIAL_PLY, 'a slow game completes all twelve plies at default breadth');

  // ---------------------------------------------------------------- 5. defense tolerance
  // Ba5 gives up two pawns: outside a careless bot's tolerance (4.5), inside the default 1.8.
  const lenient = await runMaterialGate(new Chess(QHX5), [], botWith({ ...wide, tacticalDepth: 5, defensiveAwareness: 0 }), { budgetMs: 900, deterministic: true });
  const lenientSlip = lenient.variations.find((variation) => variation.uci === 'd2a5');
  assert.ok(lenientSlip?.safety.safe, 'defense 0 tolerates a two-pawn slip (the bot makes its player\'s mistakes)');
  const strict = await runMaterialGate(new Chess(QHX5), [], botWith({ ...wide, tacticalDepth: 5, defensiveAwareness: 68 }), { budgetMs: 900, deterministic: true });
  const strictSlip = strict.variations.find((variation) => variation.uci === 'd2a5');
  assert.ok(!strictSlip?.safety.safe, 'the default 68 refuses it');

  // ---------------------------------------------------------------- 6. attack: the missed win
  // Qxh5 wins a rook; every quiet move leaves it on the board, so `missed` is positive and loud.
  const greedy = await runMaterialGate(new Chess(QHX5), [], botWith({ ...wide, tacticalDepth: 5, attackAwareness: 95 }), { budgetMs: 900, deterministic: true });
  const greedyPass = greedy.variations.find((variation) => variation.uci === 'g1h1');
  assert.ok(greedyPass && !greedyPass.safety.safe, 'high attack refuses a move that walks past a rook');
  assert.match(greedyPass?.safety.reason ?? '', /misses .* material/);
  assert.equal(greedy.chosen.san, 'Qxh5');
  const relaxed = await runMaterialGate(new Chess(QHX5), [], botWith({ ...wide, tacticalDepth: 5, attackAwareness: 50 }), { budgetMs: 900, deterministic: true });
  assert.ok(relaxed.variations.find((variation) => variation.uci === 'g1h1')?.safety.safe, 'below 70 attack is a preference, not a gate');
  // The Stockfish first choice is exempt: it may walk past the win and still be played.
  const exempt = await runMaterialGate(new Chess(QHX5), [], botWith({ ...wide, tacticalDepth: 5, attackAwareness: 95 }), {
    budgetMs: 900, deterministic: true, ranks: new Map([['g1h1', 0]]),
  });
  const exemptPass = exempt.variations.find((variation) => variation.uci === 'g1h1');
  assert.ok(exemptPass?.safety.safe && exemptPass.exempt, 'SF #1 is never gated');
  // And an exempt sacrifice survives even the defense gate.
  const sacrifice = await runMaterialGate(new Chess(QHX5), [], botWith({ ...wide, tacticalDepth: 5, defensiveAwareness: 100 }), {
    budgetMs: 900, deterministic: true, ranks: new Map([['d1c2', 0]]),
  });
  const exemptSlip = sacrifice.variations.find((variation) => variation.uci === 'd1c2');
  assert.ok(exemptSlip?.safety.safe && exemptSlip.exempt, 'a legitimate sacrifice that is SF #1 is not gated out');

  // ---------------------------------------------------------------- 7. mates and cancellation
  const mateGate = await runMaterialGate(new Chess('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1'), [], botWith({}), { budgetMs: 500, deterministic: true });
  assert.equal(mateGate.verifiedMate, true);
  assert.ok(mateGate.chosen.san.endsWith('#'));
  await assert.rejects(
    () => runMaterialGate(new Chess(QHX5), [], botWith({}), { budgetMs: 500, shouldAbort: () => true }),
    /Search cancelled/,
  );
  // A search that is still working must say so: the tournament's stall watchdog re-arms on these beats
  // instead of adjudicating a game whose 12-ply gate is merely slow (the reported "no move for 60s").
  let beats = 0;
  const beating = await runMaterialGate(new Chess(QHX5), [], botWith({ tacticalDepth: 6 }), {
    budgetMs: 400, deterministic: true, onActivity: () => { beats += 1; },
  });
  assert.ok(beats > 1, `the gate reported ${beats} activity beats while it searched (${beating.summaryNote})`);

  // ---------------------------------------------------------------- 8. persistence / migration
  const [starter] = starterBots('book');
  const legacy = structuredClone(starter) as unknown as { tuning: Record<string, unknown> };
  delete legacy.tuning.tacticalEngine;
  assert.equal(normalizeBot(legacy as unknown as BotProfile).tuning.tacticalEngine, 'A', 'a legacy profile keeps option A');
  assert.equal(normalizeBot(starter).tuning.tacticalEngine, 'B', 'a starter profile is option B');
  assert.equal(normalizeBot({ ...starter, tuning: { ...starter.tuning, tacticalEngine: 'A' } }).tuning.tacticalEngine, 'A');
  const deepB = normalizeBot({ ...starter, tuning: { ...starter.tuning, tacticalEngine: 'B', tacticalDepth: 12 } });
  assert.equal(deepB.tuning.tacticalDepth, MAX_MATERIAL_PLY);
  const deepA = normalizeBot({ ...starter, tuning: { ...starter.tuning, tacticalEngine: 'A', tacticalDepth: 12 } });
  assert.equal(deepA.tuning.tacticalDepth, MAX_TACTICAL_DEPTH, 'option A keeps its 11-ply ceiling');
  // MAX THINK is a pacing cap: 20 minutes by default, clamped to something finite so a backup cannot
  // carry nonsense into `thinkTimeMs`.
  assert.equal(normalizeBot({ ...starter, tuning: { ...starter.tuning, maxThinkSeconds: 5000 } }).tuning.maxThinkSeconds, 3600);
  assert.equal(normalizeBot({ ...starter, tuning: { ...starter.tuning, maxThinkSeconds: 90 } }).tuning.maxThinkSeconds, 90);
  const noThinkCap = structuredClone(starter) as unknown as { tuning: Record<string, unknown> };
  delete noThinkCap.tuning.maxThinkSeconds;
  assert.equal(normalizeBot(noThinkCap as unknown as BotProfile).tuning.maxThinkSeconds, 1200, 'the pacing cap defaults to 1200 s');

  // Deterministic replay: same position, same choice and note.
  const first = await runMaterialGate(new Chess(QHX5), [], botWith({ ...wide, tacticalDepth: 5 }), { budgetMs: 900, deterministic: true });
  const second = await runMaterialGate(new Chess(QHX5), [], botWith({ ...wide, tacticalDepth: 5 }), { budgetMs: 900, deterministic: true });
  assert.equal(first.chosen.san, second.chosen.san);
  assert.equal(first.summaryNote, second.summaryNote);

  // ---------------------------------------------------------------- 9. endgame conversion
  // The 2026-12-03 gauntlet game (mbot_hikaru_v2 vs mbot_fh2411) shuffled 93.Rb7 … 100.Rg7+ into a
  // threefold draw: White had a rook and three pawns for a bare king, every move was materially equal,
  // and the checks were the only thing style could see. This is that exact position with the game's own
  // repetition history loaded.
  const LOOP_START = '7k/R7/PP3P2/8/4p3/4P3/8/4K3 w - - 7 93';
  const LOOP_TAIL = ['Rb7', 'Kg8', 'Rg7+', 'Kh8', 'Rc7', 'Kg8', 'Rg7+', 'Kh8', 'Rd7', 'Kg8', 'Ra7', 'Kh8', 'Rb7', 'Kg8'];
  const loopBoard = new Chess(LOOP_START);
  for (const san of LOOP_TAIL) assert.ok(loopBoard.move(san), `replay ${san}`);
  const conversion = await runMaterialGate(loopBoard, [], botWith({ tacticalDepth: 6 }), { budgetMs: 2000, deterministic: true, remainingClockMs: 52000 });
  assert.notEqual(conversion.chosen.san, 'Rg7+', 'the move that sealed the draw must not be repeated');
  assert.equal(conversion.verifiedMate, true, 'the forced mate the game missed is found');

  // A deterministic self-play from that position must finish in checkmate, with no repeated position.
  const play = new Chess(LOOP_START);
  for (const san of LOOP_TAIL) play.move(san);
  const positionKey = (board: Chess) => board.fen().split(' ').slice(0, 4).join(' ');
  const seen = new Map<string, number>([[positionKey(play), 1]]);
  const line: string[] = [];
  for (let ply = 0; ply < 14 && !play.isGameOver(); ply++) {
    const step = await runMaterialGate(play, [], botWith({ tacticalDepth: 6 }), { budgetMs: 1200, deterministic: true, remainingClockMs: 52000 });
    play.move(step.chosen);
    line.push(step.chosen.san);
    seen.set(positionKey(play), (seen.get(positionKey(play)) ?? 0) + 1);
  }
  assert.equal(play.isCheckmate(), true, `the won endgame must convert, played ${line.join(' ')}`);
  assert.ok([...seen.values()].every((count) => count === 1), 'no position may repeat while converting');

  // A mate-free won endgame (K+R vs K): the plan decides, not the shuffle style. `staticAfter` is from
  // the side to move after the move (the opponent), so our own evaluation is its negation.
  const progressGate = await runMaterialGate(new Chess('8/8/8/4k3/8/8/4K3/7R w - - 0 1'), [], botWith({ tacticalDepth: 6 }), { budgetMs: 1200, deterministic: true });
  const ours = progressGate.variations.map((variation) => -(variation.staticAfter ?? 0)).sort((a, b) => a - b);
  const median = ours[Math.floor(ours.length / 2)];
  assert.ok(-(progressGate.chosenVariation.staticAfter ?? 0) >= median, 'a level-material endgame is ranked by the plan');

  // Repeating a position that already occurred while winning is penalised (the classic rook shuttle).
  const shuttle = new Chess('8/8/8/4k3/8/8/4K3/7R w - - 0 1');
  for (const san of ['Rh2', 'Ke6', 'Rh1', 'Ke5']) assert.ok(shuttle.move(san), `replay ${san}`);
  const shuttleGate = await runMaterialGate(shuttle, [], botWith({ tacticalDepth: 6 }), { budgetMs: 1200, deterministic: true });
  assert.notEqual(shuttleGate.chosen.san, 'Rh2', 'returning to a seen position is penalised while winning');
  // The guard itself: a claimable draw while winning is punished, a losing bot may repeat happily.
  assert.equal(repetitionPenalty(0, false, 5), 0);
  assert.equal(repetitionPenalty(0, true, 5), 0.5);
  assert.equal(repetitionPenalty(1, false, 5), 1.2);
  assert.equal(repetitionPenalty(2, false, 5), 5);
  assert.equal(repetitionPenalty(2, false, -3), 0);

  console.log('Material gate tests passed: port fidelity, breadth mapping, clock-derived budget (12-ply completion + 120 s net), nonsense gating, attack/defense thresholds, SF exemption, mates, cancellation, migration, pacing cap, and endgame conversion (the reported threefold draw now mates).');
}

await main();
