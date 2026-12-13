import { Chess, type Move } from 'chess.js';

export function uciMove(uci: string): { from: string; to: string; promotion?: string } | null {
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) return null;
  return { from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci[4] ? { promotion: uci[4] } : {}) };
}

export function playLine(
  fen: string,
  line: string[],
  maxPlies = Infinity
): { san: string[]; fens: string[]; moves: Move[]; uci: string[] } {
  const chess = new Chess(fen);
  const san: string[] = [];
  const fens: string[] = [];
  const moves: Move[] = [];
  const uci: string[] = [];
  for (const raw of line.slice(0, maxPlies)) {
    const move = uciMove(raw);
    if (!move) break;
    try {
      const played = chess.move(move);
      san.push(played.san);
      moves.push(played);
      fens.push(chess.fen());
      uci.push(raw);
    } catch {
      break;
    }
  }
  return { san, fens, moves, uci };
}
