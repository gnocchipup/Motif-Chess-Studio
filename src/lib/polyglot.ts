import { Chess, type Move, type PieceSymbol, type Square } from 'chess.js';
import { castling, enPassant, piece, turn } from '@echecs/zobrist';
import { sampleColours, sampleSelectorLabel, type SampleSelector } from './pgn';
import type { BookRecord, ParsedGame, PgnMove } from './types';

const FILES = 'abcdefgh';
const PIECE_NAMES = {
  p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king',
} as const;
const PROMOTIONS = ['', 'n', 'b', 'r', 'q'] as const;

export function hashFen(fen: string): bigint {
  const [placement, side, rights, ep] = fen.split(' ');
  if (!placement || !side || !rights || !ep) throw new Error('Invalid FEN for book lookup.');

  const squares = new Map<string, string>();
  let hash = 0n;
  placement.split('/').forEach((row, rowIndex) => {
    let file = 0;
    for (const symbol of row) {
      if (/\d/.test(symbol)) {
        file += Number(symbol);
        continue;
      }
      const square = `${FILES[file]}${8 - rowIndex}` as Square;
      const type = symbol.toLowerCase() as PieceSymbol;
      if (!(type in PIECE_NAMES)) throw new Error('Invalid piece in FEN.');
      squares.set(square, symbol);
      hash ^= piece(square, PIECE_NAMES[type], symbol === symbol.toUpperCase() ? 'white' : 'black');
      file += 1;
    }
  });

  hash ^= turn(side === 'w' ? 'white' : 'black');
  if (rights.includes('K')) hash ^= castling('white', 'king');
  if (rights.includes('Q')) hash ^= castling('white', 'queen');
  if (rights.includes('k')) hash ^= castling('black', 'king');
  if (rights.includes('q')) hash ^= castling('black', 'queen');

  // Polyglot hashes an en-passant file only when a pawn could capture there.
  if (ep !== '-') {
    const file = FILES.indexOf(ep[0]);
    const pawnRank = side === 'w' ? Number(ep[1]) - 1 : Number(ep[1]) + 1;
    const pawn = side === 'w' ? 'P' : 'p';
    if ([file - 1, file + 1].some((f) => f >= 0 && f < 8 && squares.get(`${FILES[f]}${pawnRank}`) === pawn)) {
      hash ^= enPassant(ep[0] as 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h');
    }
  }
  return hash;
}

function encodedMove(move: PgnMove): number {
  const fromFile = FILES.indexOf(move.from[0]);
  const fromRank = Number(move.from[1]) - 1;
  let to = move.to;
  // Polyglot records castling as king-to-rook instead of the UCI king destination.
  if (move.san.startsWith('O-O-O')) to = move.from === 'e1' ? 'a1' : 'a8';
  else if (move.san.startsWith('O-O')) to = move.from === 'e1' ? 'h1' : 'h8';
  const promotion = Math.max(0, PROMOTIONS.indexOf((move.promotion || '') as typeof PROMOTIONS[number]));
  return (promotion << 12) | (fromRank << 9) | (fromFile << 6) | ((Number(to[1]) - 1) << 3) | FILES.indexOf(to[0]);
}

function decodedMove(value: number): { from: Square; to: Square; promotion?: PieceSymbol } {
  const from = `${FILES[(value >> 6) & 7]}${((value >> 9) & 7) + 1}` as Square;
  let to = `${FILES[value & 7]}${((value >> 3) & 7) + 1}` as Square;
  if (from === 'e1' && to === 'h1') to = 'g1';
  if (from === 'e1' && to === 'a1') to = 'c1';
  if (from === 'e8' && to === 'h8') to = 'g8';
  if (from === 'e8' && to === 'a8') to = 'c8';
  const promotion = PROMOTIONS[(value >> 12) & 7] as PieceSymbol | undefined;
  return { from, to, ...(promotion ? { promotion } : {}) };
}

export function inspectBook(data: ArrayBuffer): { entryCount: number; positionCount: number } {
  if (!data.byteLength || data.byteLength % 16 !== 0) {
    throw new Error('A Polyglot .bin book must contain complete 16-byte entries.');
  }
  const view = new DataView(data);
  let previous = -1n;
  let positionCount = 0;
  for (let offset = 0; offset < data.byteLength; offset += 16) {
    const key = view.getBigUint64(offset, false);
    if (key < previous) throw new Error('Polyglot entries must be sorted by position key.');
    if (key !== previous) positionCount += 1;
    previous = key;
  }
  return { entryCount: data.byteLength / 16, positionCount };
}

/**
 * Every move the book holds for this position, with its weight (the number of times the sampled
 * population played it). Empty when the book does not cover the position. The book is the whole
 * record of a player's opening, so this is also what the builder's inspector shows: a book move is
 * played instantly and never scored, and the model must not take the credit for it.
 */
export function bookOptions(book: BookRecord, fen: string, legal: Move[]): { move: Move; weight: number }[] {
  if (!book.data.byteLength) return [];
  const view = new DataView(book.data);
  const key = hashFen(fen);
  let low = 0;
  let high = book.entryCount;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (view.getBigUint64(middle * 16, false) < key) low = middle + 1;
    else high = middle;
  }
  const choices: { move: Move; weight: number }[] = [];
  for (let index = low; index < book.entryCount && view.getBigUint64(index * 16, false) === key; index++) {
    const decoded = decodedMove(view.getUint16(index * 16 + 8, false));
    const move = legal.find((candidate) => candidate.from === decoded.from && candidate.to === decoded.to && (candidate.promotion || '') === (decoded.promotion || ''));
    if (move) choices.push({ move, weight: Math.max(1, view.getUint16(index * 16 + 10, false)) });
  }
  return choices;
}

export function bookMove(book: BookRecord, fen: string, legal: Move[]): Move | null {
  const choices = bookOptions(book, fen, legal);
  if (!choices.length) return null;
  let draw = Math.random() * choices.reduce((sum, choice) => sum + choice.weight, 0);
  for (const choice of choices) {
    draw -= choice.weight;
    if (draw < 0) return choice.move;
  }
  return choices[choices.length - 1].move;
}

/**
 * Build a Polyglot book from PGN moves. `sample` limits which moves are recorded: `null` keeps every
 * move, a name keeps one player's moves (legacy form), and a `SampleSelector` keeps the same
 * population the motif analysis sampled (all players / winners / losers).
 */
export function createBook(
  games: ParsedGame[], name: string, maxPly: number,
  sample: SampleSelector | string | null = null,
  /**
   * Polyglot `make-book -min-game`: keep a move only if the sampled population played it at least this many
   * times from the same position. 1 keeps every move (the default, so existing callers are unchanged); a
   * higher floor drops one-off novelties so they never enter the repertoire.
   */
  minCount = 1,
): BookRecord {
  const entries = new Map<string, { key: bigint; move: number; count: number }>();
  const selector: SampleSelector | null = typeof sample === 'string' ? { mode: 'player', name: sample } : sample;

  for (const game of games) {
    const colours = selector ? sampleColours(game.headers, selector) : { white: true, black: true };
    if (!colours.white && !colours.black) continue;
    const chess = new Chess(game.initialFen);
    for (const move of game.moves.slice(0, maxPly)) {
      if ((move.color === 'w' && colours.white) || (move.color === 'b' && colours.black)) {
        const key = hashFen(chess.fen());
        const code = encodedMove(move);
        const id = `${key.toString(16)}:${code}`;
        const current = entries.get(id);
        if (current) current.count += 1;
        else entries.set(id, { key, move: code, count: 1 });
      }
      chess.move({ from: move.from, to: move.to, promotion: move.promotion });
    }
  }

  if (!entries.size) throw new Error('No matching moves found to make a book. Check the player name and PGN.');
  // Drop a move the sampled population played fewer than `floor` times from this position — Polyglot's own
  // `-min-game` filter, so a single novelty does not enter the repertoire.
  const floor = Math.max(1, Math.floor(minCount));
  const kept = [...entries.values()].filter((entry) => entry.count >= floor);
  if (!kept.length) {
    throw new Error(floor > 1
      ? `No move was played at least ${floor} times — lower MIN TIMES PLAYED or add games.`
      : 'No matching moves found to make a book. Check the player name and PGN.');
  }
  const sorted = kept.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : a.move - b.move);
  const buffer = new ArrayBuffer(sorted.length * 16);
  const view = new DataView(buffer);
  sorted.forEach((entry, index) => {
    const offset = index * 16;
    view.setBigUint64(offset, entry.key, false);
    view.setUint16(offset + 8, entry.move, false);
    view.setUint16(offset + 10, Math.min(65535, entry.count), false);
    view.setUint32(offset + 12, 0, false);
  });
  return {
    id: crypto.randomUUID(), name, data: buffer,
    entryCount: sorted.length,
    positionCount: new Set(sorted.map((entry) => entry.key.toString())).size,
    source: selector ? `PGN / ${sampleSelectorLabel(selector)}` : 'PGN collection',
    createdAt: new Date().toISOString(),
  };
}
