import { Chess } from 'chess.js';
import { DEFAULT_RATING, eloUpdate } from './elo';
import type { UserProfile } from './types';

export const initialScore = { rating: DEFAULT_RATING, games_played: 0 };

export function ratePuzzle(user: UserProfile, depth: number, rating: number, solved: boolean): UserProfile {
  const current = user.tacticsRatings?.[depth] ?? initialScore;
  const { a } = eloUpdate(current, { rating, games_played: 0 }, Number(solved));
  return { ...user, tacticsRatings: { ...user.tacticsRatings, [depth]: a } };
}

type Payload = {
  game: { pgn: string };
  puzzle: { id: string; initialPly: number; rating: number; themes: string[]; solution: string[] };
};

export function preparePuzzle({ game, puzzle }: Payload, depth: number) {
  const replay = new Chess();
  replay.loadPgn(game.pgn);
  const history = replay.history({ verbose: true });
  // Lichess indexes the opponent's setup move, which belongs in the context.
  const end = puzzle.initialPly;
  if (!Number.isInteger(end) || !history[end] || !Number.isFinite(puzzle.rating) ||
      !Array.isArray(puzzle.solution) || !puzzle.solution.length) throw new Error('Incomplete puzzle');
  const back = Math.min(depth, end);
  const board = new Chess(history[end - back].after);
  const context = history.slice(end - back + 1, end + 1);
  const solver = new Chess(history[end].after);
  const color = solver.turn();
  const line = puzzle.solution.map(uci => solver.move(uci));
  return { board, context, color, line, back, depth, puzzle };
}
