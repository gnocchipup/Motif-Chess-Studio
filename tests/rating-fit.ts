import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { gauntletPairings, roundRobin } from '../src/lib/arena';
import { botUsername, normalizeUser, rateFullGame, validUsername } from '../src/lib/identity';
import { fitSfSliders, type SfFitSample } from '../src/lib/sfFit';
import { PUZZLES, runPuzzleSuite } from '../src/lib/puzzleSuite';
import { exportWorkspace, importWorkspace, starterBots, writeBackupHandle, type BackupHandle } from '../src/lib/storage';
import { DEFAULT_USER } from '../src/lib/types';

async function main() {
  const [bot] = starterBots('book');

  // mbot_ handles: always prefixed, never reserved for players.
  assert.equal(botUsername({ name: 'The Positionalist' }), 'mbot_the_positionalist');
  assert.equal(botUsername({ name: '  Sunday Gambit!! ' }), 'mbot_sunday_gambit');
  assert.equal(botUsername({ name: '???' }), 'mbot_bot');
  assert.equal(validUsername('ada_99'), null);
  assert.ok(validUsername('x'), 'too short');
  assert.ok(validUsername('mbot_impostor'), 'players cannot use the bot prefix');
  assert.equal(normalizeUser({ username: 'mbot_x', rating: 1200 }).username, 'player');

  // Gauntlet: the hero meets each opponent in every round, colours alternate, opponents never meet.
  const gauntlet = gauntletPairings('hero', ['hero', 'a', 'b', 'c'], 4);
  assert.equal(gauntlet.length, 12);
  assert.ok(gauntlet.every((p) => p.white === 'hero' || p.black === 'hero'));
  for (const opponent of ['a', 'b', 'c']) {
    const games = gauntlet.filter((p) => p.white === opponent || p.black === opponent);
    assert.equal(games.length, 4);
    assert.equal(games.filter((p) => p.white === 'hero').length, 2, 'colours alternate');
  }
  assert.equal(roundRobin(['x', 'y', 'z'], false).length, 3, 'round robin unchanged');

  // Full-game Elo is zero-sum between the player and the bot, and counts games.
  const rated = rateFullGame({ ...DEFAULT_USER }, { ...bot, rating: 1500, games_played: 0 }, 1);
  assert.ok(rated.user.rating > 1500 && rated.bot.rating < 1500);
  assert.equal(Math.round((rated.user.rating - 1500) + (rated.bot.rating - 1500)), 0);
  assert.equal(rated.user.games_played, 1);
  assert.equal(rated.bot.games_played, 1);

  // Stockfish fit recovers the player's style: #1 players want a high Stockfish share,
  // players who prefer the motif favourite (ranked 3rd by Stockfish) want a low one.
  const lines = ['e2e4', 'd2d4', 'g1f3', 'b1c3', 'f1c4', 'a2a3', 'h2h3', 'c2c4'];
  const sfFollower: SfFitSample[] = Array.from({ length: 40 }, () => ({
    fen: 'x', played: lines[0], lines, motif: [0.1, 0, -0.2, 0, 0, 0, 0, 0],
  }));
  const motifFollower: SfFitSample[] = Array.from({ length: 40 }, () => ({
    fen: 'x', played: lines[2], lines, motif: [-0.4, 0, 2.2, 0, 0, 0, 0, 0],
  }));
  const engineStyle = fitSfSliders(sfFollower)!;
  assert.ok(engineStyle.params.sfPreference >= 60, `SF follower fit ${engineStyle.params.sfPreference}`);
  assert.equal(engineStyle.report.top1, 1);
  assert.equal(engineStyle.report.outsideTop, 0);
  const motifStyle = fitSfSliders(motifFollower)!;
  assert.ok(motifStyle.params.sfPreference <= 40, `motif follower fit ${motifStyle.params.sfPreference}`);
  assert.ok(motifStyle.report.top3 === 1 && motifStyle.report.top1 === 0);
  assert.equal(fitSfSliders([]), null);

  // Puzzle suite: every bundled solution is legal from its position; the runner honours cancellation.
  assert.equal(PUZZLES.length, 32);
  for (const puzzle of PUZZLES) {
    const board = new Chess(puzzle.fen);
    const first = puzzle.solution[0];
    assert.ok(board.move({ from: first.slice(0, 2), to: first.slice(2, 4), promotion: first[4] }), `${puzzle.id} first move legal`);
    if (puzzle.mate) {
      const replay = new Chess(puzzle.fen);
      for (const uci of puzzle.solution) replay.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      assert.ok(replay.isCheckmate(), `${puzzle.id} ends in checkmate`);
    }
  }
  assert.equal(await runPuzzleSuite(bot, null, () => {}, () => true), null);

  // Backups carry the player profile and round-trip it.
  const restored = importWorkspace(exportWorkspace([bot], [], { username: 'ada', rating: 1612, games_played: 9 }));
  assert.deepEqual(restored.user, { username: 'ada', rating: 1612, games_played: 9 });
  assert.equal(JSON.parse(exportWorkspace([bot], [], DEFAULT_USER)).version, 2);

  // Autosave writes the full workspace only when the file permission is granted.
  const written: string[] = [];
  const grantedHandle: BackupHandle = {
    name: 'motif-studio-backup.json',
    queryPermission: async () => 'granted',
    createWritable: async () => ({ write: async (data: string) => { written.push(data); }, close: async () => {} }),
  };
  const deniedHandle: BackupHandle = { ...grantedHandle, queryPermission: async () => 'prompt' };
  const saved = exportWorkspace([bot], [], { username: 'ada', rating: 1500, games_played: 0 });
  assert.equal(await writeBackupHandle(grantedHandle, saved), true);
  assert.equal(written[0], saved, 'autosave writes the exported workspace');
  assert.equal(await writeBackupHandle(deniedHandle, saved), false, 'no write without permission');
  assert.equal(written.length, 1);

  console.log(`Rating and fit tests passed: gauntlet pairings, full-game Elo, mbot_ handles, SF-fit recovery (${engineStyle.params.sfPreference} vs ${motifStyle.params.sfPreference}), ${PUZZLES.length} puzzles, profile backup.`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
