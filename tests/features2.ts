import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { arenaPairing } from '../src/lib/arena';
import { fetchChessComGames, fetchLichessGames } from '../src/lib/pgn';
import { findPremoveMove } from '../src/lib/premove';
import { rolloutToThreePly } from '../src/lib/motifs';
import { normalizeBot, starterBots } from '../src/lib/storage';
import { breadthAtMove, computeSearchBudget } from '../src/lib/tactics';
import { DEFAULT_TUNING } from '../src/lib/types';

async function main() {
  // Premove resolution against the position after the opponent's move.
  const afterE5 = new Chess('rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2');
  const legal = afterE5.moves({ verbose: true });
  assert.equal(findPremoveMove(legal, { from: 'e4', to: 'e5' })?.san, 'e5');
  assert.equal(findPremoveMove(legal, { from: 'e4', to: 'e6' }), null, 'illegal premove is discarded');

  // Breadth curve interpolates early -> mid-early -> mid-late -> late by fullmove.
  const curve = { ...DEFAULT_TUNING, breadthEarly: 90, breadthMidEarly: 80, breadthMidLate: 40, breadthLate: 20 };
  assert.equal(breadthAtMove(curve, 1), 90);
  assert.equal(breadthAtMove(curve, 16), 80);
  assert.equal(breadthAtMove(curve, 31), 40);
  assert.equal(breadthAtMove(curve, 60), 20);
  assert.equal(breadthAtMove(curve, 23.5), 60);
  const lateBudget = computeSearchBudget(
    new Chess('8/8/8/8/8/8/8/K6k w - - 0 50'),
    { tuning: curve } as never,
    new Chess('8/8/8/8/8/8/8/K6k w - - 0 50').moves({ verbose: true }),
    {},
  );
  const earlyBudget = computeSearchBudget(
    new Chess(),
    { tuning: curve } as never,
    new Chess().moves({ verbose: true }),
    {},
  );
  assert.ok(lateBudget.rootBreadth < earlyBudget.rootBreadth, 'late-game breadth drops off');

  // Legacy single-breadth bots migrate to a flat curve.
  const [template] = starterBots('book');
  const legacy = normalizeBot({ ...template, tuning: { ...template.tuning, tacticalBreadth: 81, breadthEarly: undefined, breadthMidEarly: undefined, breadthMidLate: undefined, breadthLate: undefined } as never });
  assert.equal(legacy.tuning.breadthEarly, 81);
  assert.equal(legacy.tuning.breadthLate, 81);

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

  console.log('Feature tests passed: premove resolution, breadth curve, arena pairing, Lichess/Chess.com filters, 3-ply rollout.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
