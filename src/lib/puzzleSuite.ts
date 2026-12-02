import { Chess } from 'chess.js';
import suite from '../data/tacticsSuite.json';
import { decideBotMove, uci } from './bot';
import type { BrowserEngine } from './engine';
import type { BotProfile, PuzzleSuiteReport } from './types';

export type Puzzle = { id: string; theme: string; rating: number; fen: string; solution: string[]; mate: boolean };
export const PUZZLES = (suite as { puzzles: Puzzle[] }).puzzles;
export const PUZZLE_SOURCE = (suite as { source: string }).source;
export const PUZZLE_MS = 2000;

/**
 * Runs the bot's real move pipeline (no book; live tactics, motifs and Stockfish ranks if ready)
 * on each puzzle. A puzzle counts as solved when the bot's first move is the solver's first move.
 */
export async function runPuzzleSuite(
  bot: BotProfile, engine: BrowserEngine | null, onProgress: (done: number, total: number) => void, cancelled: () => boolean,
): Promise<PuzzleSuiteReport | null> {
  const byTheme: Record<string, { solved: number; total: number }> = {};
  let solved = 0;
  for (let index = 0; index < PUZZLES.length; index++) {
    if (cancelled()) return null;
    const puzzle = PUZZLES[index];
    const board = new Chess(puzzle.fen);
    let ok = false;
    try {
      const decision = await decideBotMove(board, bot, undefined, engine, PUZZLE_MS, null, { shouldAbort: cancelled });
      ok = uci(decision.move) === puzzle.solution[0];
    } catch {
      if (cancelled()) return null;
    }
    if (ok) solved += 1;
    const bucket = byTheme[puzzle.theme] ?? { solved: 0, total: 0 };
    bucket.total += 1;
    if (ok) bucket.solved += 1;
    byTheme[puzzle.theme] = bucket;
    onProgress(index + 1, PUZZLES.length);
  }
  return {
    ranAt: new Date().toISOString(), solved, total: PUZZLES.length, byTheme,
    millisPerPuzzle: PUZZLE_MS, engineUsed: !!engine,
  };
}
