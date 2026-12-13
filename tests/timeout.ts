import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { timeoutResult } from '../src/lib/timeout';
import { playGame } from '../src/lib/arena';
import type { BrowserEngine } from '../src/lib/engine';

const endgame = (black: string, white: string) => new Chess(black + '/8/8/8/8/8/8/' + white + ' w - - 0 1');
for (const [black, white, outcome] of [
  ['7k', 'KQ6', '1/2-1/2'],
  ['6nk', 'KQ6', '1/2-1/2'],
  ['6nk', 'KR6', '0-1'],
  ['5nnk', 'K7', '0-1'],
  ['6bk', 'KR6', '1/2-1/2'],
  ['6bk', 'KB6', '1/2-1/2'],
  ['6bk', 'K1B5', '0-1'],
  ['6bk', 'KN6', '0-1'],
  ['6rk', 'K7', '0-1'],
]) assert.equal(timeoutResult(endgame(black, white), 'w').result, outcome);
assert.equal(timeoutResult(new Chess(), 'b').result, '1-0');
assert.equal(timeoutResult(new Chess(), 'w').result, '0-1');
const side = { kind: 'sf', depth: 2 } as const;
const stage = { minutes: 0, increment: 0, moves: 'G' } as const;
const game = await playGame({
  startFen: endgame('7k', 'KR6').fen(), white: side, black: side, books: [],
  control: { primary: stage, secondary: stage }, engine: { search: async () => [] } as unknown as BrowserEngine,
  maxMoves: 3, searchCapMs: 10, isStopped: () => false, waitIfPaused: async () => {},
});
assert.equal(game?.result, '1/2-1/2');
assert.match(game!.pgn, /insufficient mating material/);
console.log('Timeout material checks passed');
