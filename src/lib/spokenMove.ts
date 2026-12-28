import type { Move } from 'chess.js';

export function spokenDecision(transcript: string) {
  const word = transcript.trim().toLowerCase().replace(/[.!?,]+$/, '');
  if (word === 'go' || word === 'confirm') return 'play';
  if (word === 'back') return 'retry';
  return null;
}

const words = new Map(Object.entries({
  alpha: 'a', alfa: 'a', bravo: 'b', charlie: 'c', delta: 'd',
  echo: 'e', foxtrot: 'f', golf: 'g', hotel: 'h',
  ay: 'a', bee: 'b', be: 'b', see: 'c', sea: 'c', dee: 'd', eff: 'f', gee: 'g', aitch: 'h',
  one: '1', won: '1', two: '2', too: '2', three: '3', four: '4', for: '4',
  five: '5', six: '6', seven: '7', eight: '8', ate: '8',
  pawn: 'P', knight: 'N', night: 'N', bishop: 'B', rook: 'R', queen: 'Q', king: 'K',
  takes: 'x', take: 'x', capture: 'x', captures: 'x', promote: '=', promotes: '=',
}));

// Restrict the whole utterance to a move. Never guess a square from a partial phrase.
export function spokenMoves(legal: Move[], transcript: string): Move[] {
  const text = transcript.toLowerCase().replace(/[^a-z0-9=]+/g, ' ').trim()
    .replace(/\bfox trot\b/g, 'foxtrot').replace(/\b(check|checkmate)$/, '').trim();
  const castle = /^castle (king|queen) ?side$/.exec(text);
  if (castle) return legal.filter(m => m.flags.includes(castle[1] === 'king' ? 'k' : 'q'));

  const tokens = text.match(/[a-z]+|\d+|=/g) ?? [];
  const normalized = tokens.map(token => words.get(token) ?? token).join(' ')
    .replace(/\bto\b$/, '2') // "Echo to" can mean e2.
    .replace(/\b(from|to)\b/g, '').replace(/ /g, '');
  const parsed = /^([PNBRQK])?([a-h][1-8]?|[1-8])?(x)?([a-h][1-8])(?:=?([QRBN]))?$/.exec(normalized);
  if (!parsed) return [];
  const [, piece, origin, takes, destination, promotion] = parsed;
  return legal.filter(m =>
    m.to === destination &&
    (piece ? m.piece === piece.toLowerCase() : origin?.length === 2 || m.piece === 'p') &&
    (!origin || m.from.includes(origin)) &&
    (!takes || m.captured) &&
    (!promotion || m.promotion === promotion.toLowerCase()));
}
