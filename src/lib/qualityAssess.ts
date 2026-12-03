import { Chess } from 'chess.js';
import type { PostGameAnalyzer } from './gameAnalysis';
import type { SamplePosition } from './motifs';
import { phaseOf, type QualitySample, type ScoredLine } from './playerQuality';
import { MATERIAL } from './tacticalGeometry';

/**
 * Assessment pass: replay the target player's positions through a scored Stockfish MultiPV search so
 * the win% cost of each real move can be measured.
 *
 * This is the only place in the app that reads engine scores for a bot profile. Live play stays
 * evaluation-blind: `BrowserEngine` never parses a score, and the bot reasons about quality through
 * the measured rank -> win%-loss curve instead.
 */
export const QUALITY_DEPTH = 12;
export const QUALITY_LINES = 10;
export const QUALITY_MOVETIME_MS = 700;

const uciOf = (move: { from: string; to: string; promotion?: string }) =>
  `${move.from}${move.to}${move.promotion || ''}`;

/** Non-pawn material on the board, used for the phase split of the quality profile. */
export function nonPawnMaterialOf(fen: string): number {
  const board = new Chess(fen).board();
  let total = 0;
  for (const row of board) for (const piece of row) {
    if (!piece || piece.type === 'p' || piece.type === 'k') continue;
    total += MATERIAL['pnbrqk'.indexOf(piece.type)];
  }
  return total;
}

export async function collectQualitySamples(
  samples: SamplePosition[],
  analyzer: PostGameAnalyzer,
  onProgress: (done: number, total: number) => void,
  cancelled: () => boolean,
): Promise<QualitySample[]> {
  const out: QualitySample[] = [];
  for (let index = 0; index < samples.length; index++) {
    if (cancelled()) break;
    const sample = samples[index];
    const board = new Chess(sample.fen);
    let lines: ScoredLine[] = [];
    try {
      const result = await analyzer.evaluateMultipv(sample.fen, QUALITY_DEPTH, QUALITY_LINES, QUALITY_MOVETIME_MS);
      lines = result.lines.slice(0, QUALITY_LINES);
    } catch {
      if (cancelled()) break;
    }
    if (lines.length) {
      out.push({
        fen: sample.fen,
        turn: board.turn(),
        played: uciOf(sample.move),
        lines,
        phase: phaseOf(nonPawnMaterialOf(sample.fen), board.moveNumber()),
      });
    }
    onProgress(index + 1, samples.length);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return out;
}
