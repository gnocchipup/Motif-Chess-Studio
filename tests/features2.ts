import assert from 'node:assert/strict';
import { Chess, type Square } from 'chess.js';
import { arenaPairing } from '../src/lib/arena';
import { fetchChessComGames, fetchLichessGames } from '../src/lib/pgn';
import { findPremoveMove, premoveDests } from '../src/lib/premove';
import { yieldToUi } from '../src/lib/yield';
import { rolloutToThreePly } from '../src/lib/motifs';
import { normalizeBot, starterBots } from '../src/lib/storage';
import {
  averageBranchWidth, averageBreadth, branchWidthAtPly, breadthAnchorPlies, breadthAtPly, breadthWidthMultiplier,
  computeSearchBudget, MAX_SEARCH_NODES, NODE_CAP_BUDGET_MS, rootWidthFromBreadth, selectBranchChildren,
} from '../src/lib/tactics';
import { DEFAULT_TUNING, MAX_TACTICAL_DEPTH } from '../src/lib/types';

async function main() {
  // Premove resolution against the position after the opponent's move.
  const afterE5 = new Chess('rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2');
  const legal = afterE5.moves({ verbose: true });
  assert.equal(findPremoveMove(legal, { from: 'e4', to: 'e5' })?.san, 'e5');
  assert.equal(findPremoveMove(legal, { from: 'e4', to: 'e6' }), null, 'illegal premove is discarded');

  // A premove is queued leniently and fired strictly. The offered destinations answer "could this be legal
  // once the opponent has moved?"; `findPremoveMove` above still decides what is actually played.
  const frozenBoard = (fen: string, human: 'w' | 'b') => {
    const parts = fen.split(' ');
    parts[1] = human;
    parts[3] = '-';
    return new Chess(parts.join(' '));
  };
  const dests = (fen: string, human: 'w' | 'b', from: Square) => premoveDests(frozenBoard(fen, human), from, human).map((move) => `${move.to}${move.promotion ?? ''}`);

  // The recapture: the destination still holds our own knight, so no legal-move list can reach it.
  const recaptureFen = '3q3k/8/8/8/3N4/8/8/3Q3K w - - 0 1';
  assert.ok(dests(recaptureFen, 'w', 'd1').includes('d4'), 'a recapture onto our own piece is offered');
  assert.ok(
    !new Chess(recaptureFen).moves({ square: 'd1', verbose: true }).some((move) => move.to === 'd4'),
    'the legal list still refuses that square, which is why the premove needs its own generator',
  );
  // A pawn recaptures diagonally, so the square has to look capturable, not merely empty.
  assert.ok(dests('7k/8/8/4B3/3P4/8/8/7K w - - 0 1', 'w', 'd4').includes('e5'), 'a pawn recapture is offered');
  // A pin is a fact about this position, not about the one the premove lands in.
  assert.ok(dests('4r2k/8/8/8/8/8/4N3/4K3 w - - 0 1', 'w', 'e2').includes('c3'), 'a pinned piece can be premoved');
  // …but a pawn push into an occupied square is not a move even after the reply.
  assert.deepEqual(dests('7k/8/8/3p4/3P4/8/8/7K w - - 0 1', 'w', 'd4'), [], 'a blocked pawn push is not offered');
  // The king keeps the strict list, castling keeps working, and its own square is never "capturable".
  assert.deepEqual(dests('4r2k/8/8/8/8/8/8/4K3 w - - 0 1', 'w', 'e1').sort(), ['d1', 'd2', 'f1', 'f2'], 'a king in check is offered its legal squares only');
  assert.ok(dests('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'w', 'e1').includes('g1'), 'castling is still offered');
  const promotionDests = dests('r6k/1P6/8/8/8/8/8/7K w - - 0 1', 'w', 'b7');
  assert.ok(promotionDests.includes('a8q') && promotionDests.includes('b8q'), 'a promotion premove carries its piece');
  const recaptureOffers = dests(recaptureFen, 'w', 'd1');
  assert.equal(new Set(recaptureOffers).size, recaptureOffers.length, 'premove destinations are unique');
  assert.deepEqual(premoveDests(frozenBoard(recaptureFen, 'w'), 'd8', 'w'), [], 'the opponent’s pieces offer nothing');
  // Queued, then fired: the queen takes back on d4 once black has taken there.
  const recaptureLive = new Chess('3q3k/8/8/8/3N4/8/8/3Q3K b - - 0 1');
  recaptureLive.move({ from: 'd8', to: 'd4' });
  assert.equal(findPremoveMove(recaptureLive.moves({ verbose: true }), { from: 'd1', to: 'd4' })?.san, 'Qxd4+');

  // A hidden tab clamps timers (and may freeze the page), which is what made a background mass build look like it
  // had stopped. The yield between items must therefore not go through the timer queue at all.
  const realSetTimeout = globalThis.setTimeout;
  const order: string[] = [];
  let settled = false;
  try {
    (globalThis as { setTimeout: typeof setTimeout }).setTimeout = (() => { throw new Error('yieldToUi went through a timer'); }) as unknown as typeof setTimeout;
    const pending = yieldToUi().then(() => { settled = true; });
    assert.equal(settled, false, 'the yield is asynchronous, not a no-op');
    await pending;
    order.push('first');
    await yieldToUi();
    order.push('second');
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
  assert.deepEqual(order, ['first', 'second'], 'yieldToUi hands the thread back without a timer');

  // Breadth controls describe the search tree, not the game phase: anchors at plies 1 / 4 / 8 / 11.
  const curve = { ...DEFAULT_TUNING, tacticalDepth: MAX_TACTICAL_DEPTH, breadthEarly: 90, breadthMidEarly: 80, breadthMidLate: 40, breadthLate: 20 };
  assert.deepEqual(breadthAnchorPlies(MAX_TACTICAL_DEPTH).map(({ ply }) => ply), [1, 4, 8, MAX_TACTICAL_DEPTH]);
  assert.equal(breadthAtPly(curve, 1, MAX_TACTICAL_DEPTH), 90);
  assert.equal(breadthAtPly(curve, 4, MAX_TACTICAL_DEPTH), 80);
  assert.equal(breadthAtPly(curve, 8, MAX_TACTICAL_DEPTH), 40);
  assert.equal(breadthAtPly(curve, MAX_TACTICAL_DEPTH, MAX_TACTICAL_DEPTH), 20);
  assert.equal(breadthAtPly(curve, 6, MAX_TACTICAL_DEPTH), 60, 'interpolates between adjacent controls');
  assert.equal(breadthAtPly(curve, 40, MAX_TACTICAL_DEPTH), 20, 'never passes the horizon control');

  // The four controls rescale to the configured depth, so the last one always describes the horizon.
  assert.deepEqual(breadthAnchorPlies(5).map(({ ply }) => Number(ply.toFixed(2))), [1, 2.2, 3.8, 5]);
  assert.equal(breadthAnchorPlies(1).every(({ ply }) => ply === 1), true);
  assert.equal(breadthAtPly(curve, 1, 5), 90);
  assert.equal(breadthAtPly(curve, 5, 5), 20);

  // Breadth becomes a branching-width multiplier: 0 keeps only the best child, 50 is the baseline.
  assert.ok(Math.abs(breadthWidthMultiplier(0) - 0.3) < 1e-9);
  assert.ok(Math.abs(breadthWidthMultiplier(50) - 1) < 1e-9);
  assert.ok(Math.abs(breadthWidthMultiplier(100) - 1.7) < 1e-9);
  assert.ok(breadthWidthMultiplier(20) < breadthWidthMultiplier(60));

  // A low late-ply value leaves early plies alone and prunes hard at the horizon, even at depth 11.
  const lateLow = { ...DEFAULT_TUNING, tacticalDepth: MAX_TACTICAL_DEPTH, breadthEarly: 80, breadthMidEarly: 80, breadthMidLate: 30, breadthLate: 5 };
  const lateHigh = { ...lateLow, breadthLate: 95 };
  assert.equal(branchWidthAtPly(lateLow, 1, MAX_TACTICAL_DEPTH), branchWidthAtPly(lateHigh, 1, MAX_TACTICAL_DEPTH));
  assert.ok(branchWidthAtPly(lateLow, MAX_TACTICAL_DEPTH, MAX_TACTICAL_DEPTH) < branchWidthAtPly(lateHigh, MAX_TACTICAL_DEPTH, MAX_TACTICAL_DEPTH));
  // A low root value prunes aggressively near the root, below every later ply of the same curve.
  const rootLow = { ...DEFAULT_TUNING, tacticalDepth: MAX_TACTICAL_DEPTH, breadthEarly: 0, breadthMidEarly: 90, breadthMidLate: 90, breadthLate: 90 };
  assert.equal(branchWidthAtPly(rootLow, 1, MAX_TACTICAL_DEPTH), 2);
  assert.ok(branchWidthAtPly(rootLow, 4, MAX_TACTICAL_DEPTH) > branchWidthAtPly(rootLow, 1, MAX_TACTICAL_DEPTH));
  assert.ok(averageBreadth(rootLow, MAX_TACTICAL_DEPTH) < averageBreadth({ ...rootLow, breadthEarly: 90 }, MAX_TACTICAL_DEPTH));

  // The sliders buy real reply counts: 2..14 interior, 4..20 at the root, 50 in the middle of each range.
  const flat = (breadth: number) => ({ ...DEFAULT_TUNING, tacticalDepth: MAX_TACTICAL_DEPTH, breadthEarly: breadth, breadthMidEarly: breadth, breadthMidLate: breadth, breadthLate: breadth });
  assert.equal(branchWidthAtPly(flat(0), 4, MAX_TACTICAL_DEPTH), 2);
  assert.equal(branchWidthAtPly(flat(50), 4, MAX_TACTICAL_DEPTH), 8);
  assert.equal(branchWidthAtPly(flat(100), 4, MAX_TACTICAL_DEPTH), 14);
  assert.equal(rootWidthFromBreadth(0), 4);
  assert.equal(rootWidthFromBreadth(50), 12);
  assert.equal(rootWidthFromBreadth(100), 20);
  assert.equal(Math.round(averageBranchWidth(flat(100), MAX_TACTICAL_DEPTH)), 14);

  // Forcing moves survive ordinary breadth pruning; quiet children do not.
  const ranked = [{ forcing: false }, { forcing: false }, { forcing: true }, { forcing: false }, { forcing: true }];
  assert.deepEqual(selectBranchChildren(ranked, 2), [ranked[0], ranked[1], ranked[2], ranked[4]]);
  assert.equal(selectBranchChildren(ranked, 9).length, ranked.length);
  assert.deepEqual(selectBranchChildren(ranked, 1), [ranked[0], ranked[2], ranked[4]]);

  // The search budget follows the root control, not the fullmove number.
  const opening = new Chess();
  const openingLegal = opening.moves({ verbose: true });
  const narrowRoot = computeSearchBudget(opening, { tuning: { ...DEFAULT_TUNING, tacticalDepth: MAX_TACTICAL_DEPTH, breadthEarly: 0 } } as never, openingLegal, {});
  const wideRoot = computeSearchBudget(opening, { tuning: { ...DEFAULT_TUNING, tacticalDepth: MAX_TACTICAL_DEPTH, breadthEarly: 100 } } as never, openingLegal, {});
  assert.ok(narrowRoot.rootBreadth < wideRoot.rootBreadth, 'a low root breadth prunes near the root');
  assert.ok(narrowRoot.rootBreadth >= 2 && wideRoot.rootBreadth <= openingLegal.length);
  assert.ok(narrowRoot.maxNodes < wideRoot.maxNodes, 'a tight curve shrinks the node budget');
  const sameRootsLate = computeSearchBudget(opening, { tuning: { ...DEFAULT_TUNING, tacticalDepth: MAX_TACTICAL_DEPTH, breadthLate: 5 } } as never, openingLegal, {});
  assert.equal(sameRootsLate.rootBreadth, computeSearchBudget(opening, { tuning: { ...DEFAULT_TUNING, tacticalDepth: MAX_TACTICAL_DEPTH, breadthLate: 100 } } as never, openingLegal, {}).rootBreadth, 'the horizon control does not change root width');
  // Width and depth share one budget: asking for a very wide tree at a deep horizon gives up a ply rather
  // than silently searching six nodes per branch.
  const wideDeep = computeSearchBudget(opening, { tuning: flat(100) } as never, openingLegal, {});
  const narrowDeep = computeSearchBudget(opening, { tuning: flat(0) } as never, openingLegal, {});
  assert.ok(wideDeep.averageWidth > narrowDeep.averageWidth, 'a wide bot is genuinely wider');
  assert.ok(wideDeep.effectiveDepth <= narrowDeep.effectiveDepth, 'width is paid for in depth');

  // A long time control buys depth. Two hard caps used to sit above the clock: the search took at most
  // 5 s per move however much time was left, and `maxNodes` stopped at 420k, which is exactly what a
  // 4.5 s budget asks for. So a 15+10 clock searched like a 3+2 one. The ceiling is now the named
  // LONG_SEARCH_MS (12 s) and the node budget follows the clock; 200 ms is untouched.
  const longClock = computeSearchBudget(opening, { tuning: flat(50) } as never, openingLegal, { remainingClockMs: 900000, budgetMs: 11000 });
  const shortClock = computeSearchBudget(opening, { tuning: flat(50) } as never, openingLegal, { remainingClockMs: 60000, budgetMs: 2600 });
  assert.equal(longClock.budgetMs, 11000, '11 s of a long clock is spent, not capped at 5 s');
  assert.equal(shortClock.budgetMs, 2600, 'a short budget is spent in full');
  assert.equal(shortClock.maxNodes, 239200, 'below the threshold the node formula is byte-identical');
  assert.equal(longClock.maxNodes, MAX_SEARCH_NODES, 'above it the clock is the limiter and the cap is only a safety net');
  assert.ok(longClock.maxNodes > shortClock.maxNodes * 4, `a long clock buys a bigger node budget (${longClock.maxNodes} vs ${shortClock.maxNodes})`);
  assert.equal(longClock.effectiveDepth, MAX_TACTICAL_DEPTH, 'breadth 50 fits the whole 11-ply skeleton on a long clock');
  assert.ok(longClock.effectiveDepth > shortClock.effectiveDepth, 'and it plans deeper than 2.6 s at the same breadth');
  // The handover is exactly NODE_CAP_BUDGET_MS: at the threshold the planning formula still rules (so a
  // 2.6 s search, a 200 ms cap and a 3 s one behave as they always did), just above it the clock does.
  const atThreshold = computeSearchBudget(opening, { tuning: flat(50) } as never, openingLegal, { remainingClockMs: 900000, budgetMs: NODE_CAP_BUDGET_MS });
  const overThreshold = computeSearchBudget(opening, { tuning: flat(50) } as never, openingLegal, { remainingClockMs: 900000, budgetMs: NODE_CAP_BUDGET_MS + 100 });
  assert.ok(atThreshold.maxNodes < MAX_SEARCH_NODES, `at ${NODE_CAP_BUDGET_MS} ms the formula still sets the ceiling (${atThreshold.maxNodes})`);
  assert.equal(overThreshold.maxNodes, MAX_SEARCH_NODES, 'just above it the safety net does');
  assert.equal(overThreshold.effectiveDepth, atThreshold.effectiveDepth, 'the ceiling handover does not change the planned shape');
  // The width↔depth loop is still the single source of truth: breadth 100 cannot fit 11 plies at 1.2M
  // nodes, so it gives up exactly one ply and says so.
  const wideLong = computeSearchBudget(opening, { tuning: flat(100) } as never, openingLegal, { remainingClockMs: 900000, budgetMs: 11000 });
  assert.equal(wideLong.effectiveDepth, 10, 'a wide tree at a long clock trades one ply for its width');
  assert.ok(wideLong.averageWidth > longClock.averageWidth);
  // A fast-event cap must behave exactly as before: 200 ms of a 60 s clock, and the node budget the old
  // 92 nodes/ms formula asked for. Raising the ceiling cannot leak into a capped event.
  const fastCap = computeSearchBudget(opening, { tuning: flat(65) } as never, openingLegal, { remainingClockMs: 60000, budgetMs: 200 });
  assert.equal(fastCap.budgetMs, 200, 'a 200 ms cap is unchanged');
  assert.equal(fastCap.maxNodes, 19780, 'and so is the node budget a 200 ms search gets');
  assert.equal(fastCap.effectiveDepth, 8, 'a 200 ms search still plans eight plies at breadth 65');

  // Legacy single-breadth bots migrate to a flat curve.
  const [template] = starterBots('book');
  const legacy = normalizeBot({ ...template, tuning: { ...template.tuning, tacticalBreadth: 81, breadthEarly: undefined, breadthMidEarly: undefined, breadthMidLate: undefined, breadthLate: undefined } as never });
  assert.equal(legacy.tuning.breadthEarly, 81);
  assert.equal(legacy.tuning.breadthLate, 81);
  assert.equal(breadthAtPly(legacy.tuning, 1, MAX_TACTICAL_DEPTH), 81);
  assert.equal(breadthAtPly(legacy.tuning, MAX_TACTICAL_DEPTH, MAX_TACTICAL_DEPTH), 81);

  // A bot saved before the quality model existed keeps its behaviour and gains default sliders.
  const preQuality = normalizeBot({ ...template, tuning: { ...template.tuning, qualityFidelity: undefined, qualityShift: undefined, blunderFidelity: undefined } as never });
  assert.equal(preQuality.tuning.qualityFidelity, DEFAULT_TUNING.qualityFidelity);
  assert.equal(preQuality.tuning.qualityShift, DEFAULT_TUNING.qualityShift);
  assert.equal(preQuality.tuning.blunderFidelity, DEFAULT_TUNING.blunderFidelity);
  assert.equal(preQuality.quality, undefined, 'an unmeasured bot has no quality mix to reproduce');

  // 3-ply rollout reaches three plies from the root move.
  const rolled = rolloutToThreePly(new Chess().fen(), { from: 'e2', to: 'e4' });
  assert.equal(rolled.history().length, 3);
  assert.equal(rolled.turn(), 'b');

  // Arena pairing: distinct bots, no immediate repeat of the same pairing, colors vary.
  const pool = Array.from({ length: 8 }, (_, i) => ({ id: `b${i}`, rating: 1200 + i * 150, games_played: i * 3 }));
  let state = 987654321;
  const rng = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return (state >>> 0) / 4294967296; };
  const recent: string[] = [];
  let previousPair = '';
  let whiteFirst = 0;
  for (let i = 0; i < 120; i++) {
    const pairing = arenaPairing(pool, recent, 1, rng)!;
    assert.ok(pairing && pairing.white !== pairing.black);
    const pairKey = [pairing.white, pairing.black].sort().join('|');
    assert.notEqual(pairKey, previousPair, 'arena never repeats the same pairing back-to-back');
    if (pairing.white < pairing.black) whiteFirst += 1;
    recent.unshift(pairKey);
    recent.splice(24);
    previousPair = pairKey;
  }
  assert.ok(whiteFirst > 30 && whiteFirst < 90, `arena colors vary (${whiteFirst}/120)`);

  // Lichess multi-speed filter is sent as one perfType list; all speeds omits it.
  const requested: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    requested.push(url);
    return { ok: true, text: async () => '[Event "x"]\n\n1. e4 e5 *' } as Response;
  }) as typeof fetch;
  await fetchLichessGames('tester', 'all', ['blitz', 'rapid'], 10);
  assert.match(requested[0], /perfType=blitz%2Crapid/);
  await fetchLichessGames('tester', 'rated', ['bullet', 'blitz', 'rapid', 'classical'], 10);
  assert.ok(!requested[1].includes('perfType'), 'all speeds = no perfType filter');
  assert.match(requested[1], /rated=true/);
  globalThis.fetch = originalFetch;

  // Chess.com month fetch filters by time_class and rated flag.
  const chesscomCalls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    chesscomCalls.push(url);
    if (url.endsWith('/games/archives')) {
      return { ok: true, json: async () => ({ archives: ['https://api.chess.com/pub/player/tester/games/2024/03'] }) } as Response;
    }
    return {
      ok: true,
      json: async () => ({
        games: [
          { pgn: 'blitz-rated', time_class: 'blitz', rated: true },
          { pgn: 'bullet-rated', time_class: 'bullet', rated: true },
          { pgn: 'rapid-casual', time_class: 'rapid', rated: false },
        ],
      }),
    } as Response;
  }) as typeof fetch;
  const fetched = await fetchChessComGames('tester', 2024, 3, 'all', ['blitz', 'rapid']);
  assert.equal(fetched, 'blitz-rated\n\nrapid-casual');
  const fetchedRated = await fetchChessComGames('tester', 2024, 3, 'rated', ['blitz', 'rapid', 'bullet']);
  assert.equal(fetchedRated, 'blitz-rated\n\nbullet-rated');
  globalThis.fetch = originalFetch;

  console.log('Feature tests passed: premove destinations (lenient queue, strict fire), a timer-free UI yield, search-ply breadth curve, long-clock search budget, arena pairing, Lichess/Chess.com filters, 3-ply rollout.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
