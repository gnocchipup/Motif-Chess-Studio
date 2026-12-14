import { Chess } from 'chess.js';
import { whiteWinPercent, type GameAnalysisReport, type MoveAnalysis, type PostGameAnalyzer } from '../gameAnalysis';
import { playLine } from './chessMath';
import { rivalsFromEngineLines, scoreMotifsWithPunishment, trajectory } from './motifs';
import { detectMaterialLoss } from './punishment';
import type { Settings } from './types';

export function readGame(raw: string) {
  const pgn = raw.trim();
  if (!pgn) throw new Error('Paste or upload a PGN first.');
  const movetext = pgn.replace(/\{[^}]*\}|;[^\n]*/g, ' ').replace(/^(?:\s*\[.*?\]\s*)+/, '');
  if (/\n\s*\[\w+\s+"/.test(movetext) || /(?:1-0|0-1|1\/2-1\/2|\*)\s*1\./.test(movetext)) {
    throw new Error('Please import one game at a time.');
  }
  const board = new Chess();
  // Studio's multi-stage clock tags contain digits, which chess.js 1.4
  // accepts when writing headers but rejects when parsing tag names.
  board.loadPgn(pgn.replace(/^\[Stage([12])(?=\s+")/gm, (_, n) => n === '1' ? '[StageOne' : '[StageTwo'));
  const moves = board.history({ verbose: true });
  if (!moves.length) throw new Error('The PGN contains no moves.');
  return { headers: board.getHeaders(), moves, start: moves[0].before };
}

export const flagged = (m: MoveAnalysis) => m.glyph !== '';
export type ReviewLine = ReturnType<typeof playLine>;
export type Insight = ReturnType<typeof explain>;
type Candidate = { pv: string[]; moverWin: number };

// Compare the refutation with a weaker reply from the same position. Avoid
// attributing an advantage to a particular idea when the replies are tied.
function replyIdeas(fen: string, lines: Candidate[], settings: Settings) {
  const [top, ...others] = lines;
  const weaker = others.find(other => top.moverWin - other.moverWin >= 7);
  if (!weaker) return [];
  const length = settings.pvLength - 1;
  const { motifs } = scoreMotifsWithPunishment(
    trajectory(fen, top.pv, length), trajectory(fen, weaker.pv, length),
    settings.basis, { emergent: false },
  );
  // The preview starts one move earlier, with the actual mistake.
  return motifs.map(m => ({ ...m, evidence: { ...m.evidence, ply: m.evidence.ply + 1 } }));
}

export function explain(fen: string, best: ReviewLine, played: ReviewLine,
  rivals: ReturnType<typeof rivalsFromEngineLines>, settings: Settings, replies: Candidate[]) {
  const scores = scoreMotifsWithPunishment(
    trajectory(fen, best.uci, settings.pvLength),
    trajectory(fen, played.uci, settings.pvLength),
    settings.basis, { rivals },
  );
  const replyMotifs = replyIdeas(played.fens[0], replies, settings)
    .filter(m => !scores.punishmentMotifs.some(other => other.id === m.id));
  return { best, played, ...scores, replyMotifs, loss: detectMaterialLoss(fen, played.uci) };
}

// Keep the scan's best move stable even if the shallower five-line search reorders candidates.
export async function explainGame(engine: Pick<PostGameAnalyzer, 'evaluateMultipvFull'>,
  report: GameAnalysisReport, settings: Settings, signal: AbortSignal,
  publish: (ply: number, insight: Insight) => void) {
  const cache = new Map<string, Candidate[]>();
  async function search(fen: string) {
    signal.throwIfAborted();
    const hit = cache.get(fen);
    if (hit) return hit;
    const { lines } = await engine.evaluateMultipvFull(fen, settings.depth, 5, 2500, { wantPv: true });
    signal.throwIfAborted();
    const white = fen.split(' ')[1] === 'w';
    const result = lines.map(line => {
      // Only the relative strength of rival plans depends on whose turn it is.
      const chance = whiteWinPercent(line.whiteCp, line.whiteMate);
      return { pv: line.pv?.length ? line.pv : [line.uci], moverWin: white ? chance : 100 - chance };
    });
    cache.set(fen, result);
    return result;
  }

  for (const move of report.moves.filter(flagged)) {
    const before = report.positions[move.ply - 1];
    const after = report.positions[move.ply];
    const fen = before.fen;
    const candidates = await search(fen);
    const root = playLine(fen, [move.bestUci]);
    if (!root.fens.length) throw new Error('No legal best move returned. Try a deeper scan.');
    const replies = await search(root.fens[0]);
    const refutations = await search(after.fen);
    const top = candidates.find(c => c.pv[0] === move.bestUci);
    const continuation = replies[0]?.pv ?? (top?.pv ?? before.pv ?? []).slice(1);
    const best = playLine(fen, [move.bestUci, ...continuation], settings.pvLength);
    const played = playLine(fen, [move.playedUci, ...(refutations[0]?.pv ?? after.pv ?? [])], settings.pvLength);
    const rivals = rivalsFromEngineLines(fen, candidates, top?.moverWin ?? move.winBeforeMover,
      [move.bestUci, move.playedUci], settings.pvLength);
    publish(move.ply, explain(fen, best, played, rivals, settings, refutations));
  }
}
