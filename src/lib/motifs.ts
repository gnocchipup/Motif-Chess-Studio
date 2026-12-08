import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js';
import type { BotProfile, MotifStat } from './types';
import { yieldToUi } from './yield';

const FILES = 'abcdefgh';
const VALUES: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
const other = (color: Color): Color => color === 'w' ? 'b' : 'w';
const fileOf = (square: Square) => FILES.indexOf(square[0]);
const rankOf = (square: Square) => Number(square[1]) - 1;
const squareAt = (file: number, rank: number) => `${FILES[file]}${rank + 1}` as Square;
const piecesOf = (board: Chess, type: PieceSymbol, color: Color) => board.findPiece({ type, color });

function pawnProtected(board: Chess, square: Square, color: Color): boolean {
  return board.attackers(square, color).some((attacker) => board.get(attacker)?.type === 'p');
}

function passedPawn(board: Chess, square: Square, color: Color): boolean {
  const file = fileOf(square);
  const rank = rankOf(square);
  return !piecesOf(board, 'p', other(color)).some((enemy) =>
    Math.abs(fileOf(enemy) - file) <= 1 && (color === 'w' ? rankOf(enemy) > rank : rankOf(enemy) < rank));
}

function shieldCount(board: Chess, king: Square, color: Color): number {
  let count = 0;
  for (const shift of [-1, 0, 1]) {
    const file = fileOf(king) + shift;
    if (file < 0 || file > 7) continue;
    for (const step of [1, 2]) {
      const rank = rankOf(king) + (color === 'w' ? step : -step);
      if (rank < 0 || rank > 7) break;
      const occupant = board.get(squareAt(file, rank));
      if (occupant?.type === 'p' && occupant.color === color) {
        count += 1;
        break;
      }
    }
  }
  return count;
}

function connectedRooks(board: Chess, color: Color): boolean {
  const rooks = piecesOf(board, 'r', color);
  if (rooks.length < 2) return false;
  for (let a = 0; a < rooks.length; a++) {
    for (let b = a + 1; b < rooks.length; b++) {
      const first = rooks[a], second = rooks[b];
      const sameFile = fileOf(first) === fileOf(second);
      const sameRank = rankOf(first) === rankOf(second);
      if (!sameFile && !sameRank) continue;
      const start = sameFile ? Math.min(rankOf(first), rankOf(second)) : Math.min(fileOf(first), fileOf(second));
      const end = sameFile ? Math.max(rankOf(first), rankOf(second)) : Math.max(fileOf(first), fileOf(second));
      let clear = true;
      for (let index = start + 1; index < end; index++) {
        const square = sameFile ? squareAt(fileOf(first), index) : squareAt(index, rankOf(first));
        if (board.get(square)) clear = false;
      }
      if (clear) return true;
    }
  }
  return false;
}

function pawnIslands(board: Chess, color: Color): number {
  const occupied = new Set(piecesOf(board, 'p', color).map(fileOf));
  let islands = 0;
  for (let file = 0; file < 8; file++) {
    if (occupied.has(file) && !occupied.has(file - 1)) islands += 1;
  }
  return islands;
}

export type Motif = {
  id: string;
  label: string;
  description: string;
  library: string;
  test: (board: Chess, color: Color) => boolean;
};

// These are browser translations of specific published BinProp binary predicates,
// not the Python discovery/inference pipeline or the full 192-motif catalog.
const BASE_MOTIFS: Motif[] = [
  {
    id: 'development_lead', label: 'Development lead', library: 'deepseek-v4-pro',
    description: 'More minor pieces off the back rank than the opponent.',
    test: (board, color) => {
      const developed = (side: Color) => ['n', 'b'].flatMap((kind) => piecesOf(board, kind as PieceSymbol, side))
        .filter((square) => rankOf(square) !== (side === 'w' ? 0 : 7)).length;
      return developed(color) > 0 && developed(color) > developed(other(color));
    },
  },
  {
    id: 'minor_piece_development', label: 'Developed pieces', library: 'qwen3.5-397b-a17b',
    description: 'At least three knights or bishops have left their starting squares.',
    test: (board, color) => {
      const rank = color === 'w' ? '1' : '8';
      const starts = new Set([`b${rank}`, `c${rank}`, `f${rank}`, `g${rank}`]);
      return [...piecesOf(board, 'n', color), ...piecesOf(board, 'b', color)]
        .filter((square) => !starts.has(square)).length >= 3;
    },
  },
  {
    id: 'central_advanced_pawn', label: 'Central space', library: 'qwen3.5-397b-a17b',
    description: 'A pawn reaches the fifth rank or beyond on a central file.',
    test: (board, color) => piecesOf(board, 'p', color).some((square) =>
      fileOf(square) >= 2 && fileOf(square) <= 5 && (color === 'w' ? rankOf(square) >= 4 : rankOf(square) <= 3)),
  },
  {
    id: 'advanced_pawn_chain_advantage', label: 'Advanced pawns', library: 'deepseek-v4-pro',
    description: 'More pawns advanced to the fifth rank or beyond.',
    test: (board, color) => {
      const advanced = (side: Color) => piecesOf(board, 'p', side)
        .filter((square) => side === 'w' ? rankOf(square) >= 4 : rankOf(square) <= 3).length;
      return advanced(color) > advanced(other(color));
    },
  },
  {
    id: 'stm_castled_with_pawn_shield', label: 'Safe castling', library: 'qwen3.5-397b-a17b',
    description: 'A castled king retains at least two nearby sheltering pawns.',
    test: (board, color) => {
      const king = piecesOf(board, 'k', color)[0];
      if (!king || ![2, 6].includes(fileOf(king))) return false;
      const files = fileOf(king) === 6 ? [5, 6, 7] : [1, 2, 3];
      const ranks = color === 'w' ? [0, 1] : [6, 7];
      return files.flatMap((file) => ranks.map((rank) => board.get(squareAt(file, rank))))
        .filter((piece) => piece?.type === 'p' && piece.color === color).length >= 2;
    },
  },
  {
    id: 'opponent_king_exposure', label: 'King pressure', library: 'qwen3.5-397b-a17b',
    description: 'The enemy king has left its back rank or lost its pawn cover.',
    test: (board, color) => {
      const enemy = other(color);
      const king = piecesOf(board, 'k', enemy)[0];
      if (!king) return false;
      if (rankOf(king) !== (enemy === 'w' ? 0 : 7)) return true;
      const front = enemy === 'w' ? 1 : 6;
      return [-1, 0, 1].filter((shift) => {
        const file = fileOf(king) + shift;
        if (file < 0 || file > 7) return false;
        const pawn = board.get(squareAt(file, front));
        return pawn?.type === 'p' && pawn.color === enemy;
      }).length < 2;
    },
  },
  {
    id: 'king_pawn_shield_intact', label: 'King shelter', library: 'deepseek-v4-pro',
    description: 'A stronger pawn shelter around the king than the opponent has.',
    test: (board, color) => {
      const ownKing = piecesOf(board, 'k', color)[0];
      const enemyKing = piecesOf(board, 'k', other(color))[0];
      return !!ownKing && !!enemyKing && shieldCount(board, ownKing, color) > shieldCount(board, enemyKing, other(color));
    },
  },
  {
    id: 'knight_on_outpost', label: 'Knight outposts', library: 'deepseek-v4-pro',
    description: 'A pawn-supported knight on a central or advanced safe square.',
    test: (board, color) => piecesOf(board, 'n', color).some((square) =>
      pawnProtected(board, square, color) && !pawnProtected(board, square, other(color)) &&
      (color === 'w' ? rankOf(square) >= 3 : rankOf(square) <= 4)),
  },
  {
    id: 'rook_on_open_file', label: 'Open-file rooks', library: 'deepseek-v4-pro',
    description: 'A rook occupies a pawn-free file that the opponent does not.',
    test: (board, color) => {
      const hasOpenFile = (side: Color) => piecesOf(board, 'r', side).some((rook) =>
        ![...piecesOf(board, 'p', 'w'), ...piecesOf(board, 'p', 'b')]
          .some((pawn) => fileOf(pawn) === fileOf(rook)));
      return hasOpenFile(color) && !hasOpenFile(other(color));
    },
  },
  {
    id: 'connected_rooks', label: 'Connected rooks', library: 'deepseek-v4-pro',
    description: 'Two unobstructed rooks connected on a rank or file.',
    test: (board, color) => connectedRooks(board, color) && !connectedRooks(board, other(color)),
  },
  {
    id: 'passed_pawn_protected', label: 'Supported passers', library: 'deepseek-v4-pro',
    description: 'A passed pawn supported by a friendly pawn.',
    test: (board, color) => {
      const count = (side: Color) => piecesOf(board, 'p', side)
        .filter((square) => passedPawn(board, square, side) && pawnProtected(board, square, side)).length;
      return count(color) > count(other(color));
    },
  },
  {
    id: 'stm_fewer_pawn_islands', label: 'Pawn structure', library: 'qwen3.5-397b-a17b',
    description: 'Fewer disconnected pawn groups than the opponent.',
    test: (board, color) => pawnIslands(board, color) < pawnIslands(board, other(color)),
  },
  {
    id: 'material_advantage', label: 'Material edge', library: 'qwen3.5-397b-a17b',
    description: 'The player has more total material than the opponent.',
    test: (board, color) => {
      const total = (side: Color) => (['p', 'n', 'b', 'r', 'q'] as PieceSymbol[])
        .reduce((sum, kind) => sum + piecesOf(board, kind, side).length * VALUES[kind], 0);
      return total(color) > total(other(color));
    },
  },
];

// ---- Extended motif helpers -------------------------------------------------

/** Board with `color` to move (null if that would be illegal, e.g. opponent in check). */
function asMover(board: Chess, color: Color): Chess | null {
  if (board.turn() === color) return board;
  const parts = board.fen().split(' ');
  parts[1] = color;
  parts[3] = '-';
  try { return new Chess(parts.join(' ')); } catch { return null; }
}

/** Values of `color`'s pieces that are en prise: attacked and undefended, or attacked by a cheaper piece. */
export function hangingValues(board: Chess, color: Color): number[] {
  const enemy = other(color);
  const result: number[] = [];
  for (const row of board.board()) for (const piece of row) {
    if (!piece || piece.color !== color || piece.type === 'k') continue;
    const attackers = board.attackers(piece.square, enemy);
    if (!attackers.length) continue;
    const cheapest = Math.min(...attackers.map((sq) => VALUES[board.get(sq)!.type]));
    const defended = board.attackers(piece.square, color).length > 0;
    if (!defended || cheapest < VALUES[piece.type]) result.push(VALUES[piece.type]);
  }
  return result;
}

function materialOf(board: Chess, color: Color): number {
  return (['p', 'n', 'b', 'r', 'q'] as PieceSymbol[]).reduce((sum, kind) => sum + piecesOf(board, kind, color).length * VALUES[kind], 0);
}

function kingRing(board: Chess, color: Color): Square[] {
  const king = piecesOf(board, 'k', color)[0];
  if (!king) return [];
  const ring: Square[] = [];
  for (let df = -1; df <= 1; df++) for (let dr = -1; dr <= 1; dr++) {
    const f = fileOf(king) + df, r = rankOf(king) + dr;
    if ((df || dr) && f >= 0 && f < 8 && r >= 0 && r < 8) ring.push(squareAt(f, r));
  }
  return ring;
}

function mobility(board: Chess, color: Color): number {
  return asMover(board, color)?.moves().length ?? 0;
}

function holesControlled(board: Chess, color: Color): number {
  const enemy = other(color);
  const enemyPawns = piecesOf(board, 'p', enemy);
  const ranks = color === 'w' ? [4, 5, 6] : [1, 2, 3];
  let count = 0;
  for (const r of ranks) for (let f = 0; f < 8; f++) {
    const square = squareAt(f, r);
    const canBeHit = enemyPawns.some((pawn) => Math.abs(fileOf(pawn) - f) === 1 && (color === 'w' ? rankOf(pawn) > r : rankOf(pawn) < r));
    if (!canBeHit && board.attackers(square, color).length) count += 1;
  }
  return count;
}

function pawnWeaknesses(board: Chess, color: Color): number {
  const files = piecesOf(board, 'p', color).map(fileOf);
  let weak = 0;
  for (let f = 0; f < 8; f++) {
    const n = files.filter((x) => x === f).length;
    if (n > 1) weak += n - 1;
    if (n && !files.includes(f - 1) && !files.includes(f + 1)) weak += n;
  }
  return weak;
}

function checkingMoves(board: Chess, color: Color): Move[] {
  const mover = asMover(board, color);
  if (!mover) return [];
  return mover.moves({ verbose: true }).filter((move) => move.san.includes('+') || move.san.includes('#'));
}

function infiltrators(board: Chess, color: Color): number {
  const enemy = other(color);
  return board.board().flat().filter((piece) => piece && piece.color === color && !['p', 'k'].includes(piece.type) &&
    (color === 'w' ? rankOf(piece.square) >= 4 : rankOf(piece.square) <= 3) &&
    board.attackers(piece.square, enemy).length === 0).length;
}

function ringPressure(board: Chess, color: Color): number {
  const enemy = other(color);
  return kingRing(board, enemy).filter((square) => board.attackers(square, color).length > 0 &&
    board.attackers(square, enemy).every((sq) => board.get(sq)?.type === 'k')).length;
}

/** The four central squares, the ones "control of the centre" is measured on. */
const CENTRE: Square[] = ['d4', 'd5', 'e4', 'e5'];

/** Chebyshev distance from the nearest central square (0 = sitting on one). */
function centreDistance(square: Square): number {
  let best = 7;
  for (const target of CENTRE) {
    best = Math.min(best, Math.max(Math.abs(fileOf(square) - fileOf(target)), Math.abs(rankOf(square) - rankOf(target))));
  }
  return best;
}

/** Bishops of `side` that stand behind three or more of their own pawns: no scope, no targets. */
function lockedBishops(board: Chess, side: Color): number {
  const pawns = piecesOf(board, 'p', side);
  const light = (square: Square) => (fileOf(square) + rankOf(square)) % 2 === 1;
  return piecesOf(board, 'b', side).filter((bishop) =>
    pawns.filter((pawn) => light(pawn) === light(bishop)).length >= 3).length;
}

/** Non-pawn pieces still on the board for `side` — what decides whether an active king is even relevant. */
function heavyCount(board: Chess, side: Color): number {
  return (['n', 'b', 'r', 'q'] as PieceSymbol[]).reduce((sum, kind) => sum + piecesOf(board, kind, side).length, 0);
}

// Browser translations of further published BinProp motifs (names/ideas from
// claude-opus-5, fable-5, glm-5.2, gpt-5.6-sol libraries; simplified predicates).
const EXTRA_MOTIFS: Motif[] = [
  { id: 'own_camp_safe', label: 'Safe camp', library: 'claude-opus-5', description: 'None of the player\'s pieces is hanging or attacked by a cheaper piece.', test: (b, c) => hangingValues(b, c).length === 0 },
  { id: 'enemy_piece_hanging', label: 'Hanging enemy piece', library: 'fable-5', description: 'An enemy minor piece or better is en prise.', test: (b, c) => hangingValues(b, other(c)).some((v) => v >= 3) },
  { id: 'material_lead_two', label: 'Clear material lead', library: 'glm-5.2', description: 'At least two points more material than the opponent.', test: (b, c) => materialOf(b, c) - materialOf(b, other(c)) >= 2 },
  { id: 'mobility_advantage', label: 'Mobility edge', library: 'glm-5.2', description: 'At least five more legal moves than the opponent.', test: (b, c) => mobility(b, c) >= mobility(b, other(c)) + 5 },
  { id: 'bishop_pair_advantage', label: 'Bishop pair', library: 'glm-5.2', description: 'Owns the bishop pair while the opponent has at most one bishop.', test: (b, c) => piecesOf(b, 'b', c).length >= 2 && piecesOf(b, 'b', other(c)).length <= 1 },
  {
    id: 'central_piece_value_lead', label: 'Central presence', library: 'glm-5.2', description: 'Two or more points of extra material in the central c3-f6 box.',
    test: (b, c) => {
      const sum = (side: Color) => b.board().flat().filter((p) => p && p.color === side && p.type !== 'k' && fileOf(p.square) >= 2 && fileOf(p.square) <= 5 && rankOf(p.square) >= 2 && rankOf(p.square) <= 5).reduce((s, p) => s + VALUES[p!.type], 0);
      return sum(c) >= sum(other(c)) + 2;
    },
  },
  { id: 'central_pawn_majority', label: 'Central majority', library: 'glm-5.2', description: 'More pawns on the d- and e-files than the opponent.', test: (b, c) => { const n = (s: Color) => piecesOf(b, 'p', s).filter((sq) => [3, 4].includes(fileOf(sq))).length; return n(c) > n(other(c)); } },
  { id: 'dual_check_sources', label: 'Checking options', library: 'glm-5.2', description: 'Legal checks available from at least two different pieces.', test: (b, c) => new Set(checkingMoves(b, c).map((m) => m.from)).size >= 2 },
  {
    id: 'royal_fork_check', label: 'Forking checks', library: 'glm-5.2', description: 'A check that captures, or then attacks, an enemy rook or queen.',
    test: (b, c) => {
      const mover = asMover(b, c);
      if (!mover) return false;
      return checkingMoves(b, c).some((move) => {
        if (move.captured === 'r' || move.captured === 'q') return true;
        const after = new Chess(mover.fen());
        after.move(move);
        return after.board().flat().some((p) => p && p.color === other(c) && (p.type === 'r' || p.type === 'q') && after.attackers(p.square, c).includes(move.to));
      });
    },
  },
  {
    id: 'king_zone_piece_attack', label: 'King-zone attackers', library: 'glm-5.2', description: 'Two or more non-pawn pieces bear on the enemy king zone; fewer bear on ours.',
    test: (b, c) => {
      const count = (side: Color) => new Set(kingRing(b, other(side)).flatMap((sq) => b.attackers(sq, side)).filter((sq) => !['p', 'k'].includes(b.get(sq)!.type))).size;
      return count(c) >= 2 && count(other(c)) < 2;
    },
  },
  { id: 'king_ring_pressure', label: 'Weak king squares', library: 'claude-opus-5', description: 'More undefended squares hit around the enemy king than around ours.', test: (b, c) => ringPressure(b, c) > ringPressure(b, other(c)) },
  {
    id: 'castled_vs_central_king', label: 'Castled vs central king', library: 'gpt-5.6-sol', description: 'Own king sheltered on a wing while the enemy king sits on the d/e file.',
    test: (b, c) => {
      const own = piecesOf(b, 'k', c)[0], opp = piecesOf(b, 'k', other(c))[0];
      return !!own && !!opp && [0, 1, 2, 6, 7].includes(fileOf(own)) && shieldCount(b, own, c) >= 2 && [3, 4].includes(fileOf(opp)) && materialOf(b, c) + materialOf(b, other(c)) > 40;
    },
  },
  {
    id: 'space_wedge', label: 'Space wedge', library: 'claude-opus-5', description: 'Several advanced pawns, at least one central, and more than the opponent.',
    test: (b, c) => {
      const adv = (s: Color) => piecesOf(b, 'p', s).filter((sq) => s === 'w' ? rankOf(sq) >= 3 : rankOf(sq) <= 4);
      const mine = adv(c);
      return mine.length >= 3 && mine.some((sq) => fileOf(sq) >= 2 && fileOf(sq) <= 5) && mine.length > adv(other(c)).length;
    },
  },
  { id: 'permanent_holes', label: 'Holes in enemy camp', library: 'claude-opus-5', description: 'Controls two or more extra deep squares that enemy pawns can never cover.', test: (b, c) => holesControlled(b, c) >= holesControlled(b, other(c)) + 2 },
  { id: 'safe_infiltration', label: 'Safe infiltration', library: 'claude-opus-5', description: 'More unchallenged pieces posted in the enemy half.', test: (b, c) => { const n = infiltrators(b, c); return n >= 1 && n > infiltrators(b, other(c)); } },
  {
    id: 'advanced_passed_pawn', label: 'Advanced passer', library: 'gpt-5.6-sol', description: 'A passed pawn on the sixth or seventh rank; the opponent has none.',
    test: (b, c) => {
      const has = (s: Color) => piecesOf(b, 'p', s).some((sq) => passedPawn(b, sq, s) && (s === 'w' ? rankOf(sq) >= 5 : rankOf(sq) <= 2));
      return has(c) && !has(other(c));
    },
  },
  { id: 'fewer_pawn_weaknesses', label: 'Healthier pawns', library: 'gpt-5.6-sol', description: 'At least two fewer doubled or isolated pawns than the opponent.', test: (b, c) => pawnWeaknesses(b, c) + 2 <= pawnWeaknesses(b, other(c)) },
  // ---- Ported later (2026-12-07) from the same published catalogue, after auditing all 192 predicates:
  // each of these was proposed independently by two or more libraries and had no counterpart here.
  { id: 'center_control', label: 'Centre control', library: 'qwen3.5-397b-a17b', description: 'Attacks more of the four central squares than the opponent.', test: (b, c) => { const held = (side: Color) => CENTRE.filter((square) => b.attackers(square, side).length > 0).length; return held(c) > held(other(c)); } },
  { id: 'bad_bishop', label: 'Bad bishop', library: 'deepseek-v4-pro', description: 'Own bishops run free of their own pawns while the opponent has one shut in behind them.', test: (b, c) => lockedBishops(b, c) < lockedBishops(b, other(c)) },
  { id: 'wing_pawn_majority', label: 'Queenside majority', library: 'deepseek-v4-pro', description: 'More pawns on the queenside than the opponent, with both sides still owning a wing.', test: (b, c) => { const wing = (side: Color) => { const pawns = piecesOf(b, 'p', side); return { left: pawns.filter((square) => fileOf(square) <= 3).length, total: pawns.length }; }; const mine = wing(c); const theirs = wing(other(c)); return mine.total >= 5 && theirs.total >= 5 && mine.left > theirs.left; } },
  {
    id: 'safe_check_available', label: 'Safe check', library: 'claude-opus-5', description: 'A check the opponent cannot answer by simply taking the checking piece.',
    test: (b, c) => {
      const mover = asMover(b, c);
      if (!mover) return false;
      // Six is a cap, not a chess rule: a position with fifteen checks is not one where "having a check" is
      // the interesting fact, and each one costs a board copy.
      return checkingMoves(b, c).slice(0, 6).some((move) => {
        const after = new Chess(mover.fen());
        try { after.move({ from: move.from, to: move.to, promotion: move.promotion }); } catch { return false; }
        const attackers = after.attackers(move.to, other(c));
        if (!attackers.length) return true;
        const cheapest = Math.min(...attackers.map((square) => VALUES[after.get(square)!.type]));
        return cheapest > VALUES[move.piece];
      });
    },
  },
  { id: 'active_king', label: 'Active king', library: 'claude-opus-5', description: 'In a simplified position the player\'s king stands closer to the centre than the opponent\'s.', test: (b, c) => { if (heavyCount(b, c) + heavyCount(b, other(c)) > 6) return false; const own = piecesOf(b, 'k', c)[0]; const enemy = piecesOf(b, 'k', other(c))[0]; return !!own && !!enemy && centreDistance(own) < centreDistance(enemy); } },
  { id: 'castling_rights', label: 'Castling rights', library: 'gpt-5.6-sol', description: 'The player can still castle on at least one side while the opponent cannot.', test: (b, c) => { const rights = b.fen().split(' ')[2] ?? '-'; const has = (letters: string[]) => letters.some((letter) => rights.includes(letter)); return has(c === 'w' ? ['K', 'Q'] : ['k', 'q']) && !has(c === 'w' ? ['k', 'q'] : ['K', 'Q']); } },
];

export const MOTIFS: Motif[] = [...BASE_MOTIFS, ...EXTRA_MOTIFS];

export type SamplePosition = {
  fen: string;
  move: { from: Square; to: Square; promotion?: PieceSymbol };
  /** The next two plies actually played in the source game, when available. */
  continuation?: { from: Square; to: Square; promotion?: PieceSymbol }[];
};

type MoveLike = { from: Square; to: Square; promotion?: PieceSymbol };

function bestSalienceReply(board: Chess, previous: Move | null): Move | null {
  const moves = board.moves({ verbose: true });
  let best: Move | null = null;
  let bestScore = -Infinity;
  for (const move of moves) {
    const score = moveSalience(board, move, previous) + Math.random() * 0.05;
    if (score > bestScore) { bestScore = score; best = move; }
  }
  return best;
}

/** Rolls a move out to 3 plies: the move itself, then (real continuation or best-salience replies) twice. */
export function rolloutToThreePly(fen: string, first: MoveLike, continuation?: MoveLike[]): Chess {
  const board = new Chess(fen);
  let previous: Move | null = null;
  try {
    previous = board.move(first);
  } catch {
    return board;
  }
  for (let ply = 1; ply < 3; ply++) {
    if (board.isGameOver()) break;
    const next = continuation?.[ply - 1];
    let played: Move | null = null;
    if (next) {
      try { played = board.move(next); } catch { played = null; }
    }
    if (!played) {
      const reply = bestSalienceReply(board, previous);
      if (!reply) break;
      played = board.move(reply);
    }
    if (!played) break;
    previous = played;
  }
  return board;
}

export async function profilePositions(samples: SamplePosition[], onProgress?: (count: number) => void): Promise<{
  weights: Record<string, number>;
  stats: Record<string, MotifStat>;
}> {
  const observed: Record<string, number> = {};
  const baseline: Record<string, number> = {};
  MOTIFS.forEach((motif) => { observed[motif.id] = 0; baseline[motif.id] = 0; });

  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index];
    const before = new Chess(sample.fen);
    const color = before.turn();
    // 3-ply motif measurement: judge positions after move + reply + next move, not just the immediate board.
    const actual = rolloutToThreePly(sample.fen, sample.move, sample.continuation);
    const alternatives = before.moves({ verbose: true })
      .filter((move) => move.from !== sample.move.from || move.to !== sample.move.to || move.promotion !== sample.move.promotion)
      .sort(() => Math.random() - 0.5).slice(0, 8);
    const alternativeBoards = alternatives.map((move) =>
      rolloutToThreePly(sample.fen, { from: move.from, to: move.to, promotion: move.promotion }),
    );
    for (const motif of MOTIFS) {
      if (motif.test(actual, color)) observed[motif.id] += 1;
      if (alternativeBoards.length) {
        baseline[motif.id] += alternativeBoards.filter((board) => motif.test(board, color)).length / alternativeBoards.length;
      }
    }
    if (index % 12 === 11) {
      onProgress?.(index + 1);
      await yieldToUi();
    }
  }
  onProgress?.(samples.length);
  const stats: Record<string, MotifStat> = {};
  const weights: Record<string, number> = {};
  for (const motif of MOTIFS) {
    const seen = observed[motif.id] / Math.max(1, samples.length);
    const alternative = baseline[motif.id] / Math.max(1, samples.length);
    stats[motif.id] = { observed: seen, baseline: alternative };
    weights[motif.id] = Math.max(-1.5, Math.min(1.8, (seen - alternative) * 4));
  }
  return { weights, stats };
}

export function moveSalience(board: Chess, move: Move, previous?: Move | null): number {
  let score = 0;
  if (previous?.captured && move.to === previous.to && move.isCapture()) score += 2.7;
  if (board.isCheck()) score += 1.2;
  if (move.isCapture()) {
    const victim = move.captured ? VALUES[move.captured] : 1;
    score += 0.9 + (victim >= VALUES[move.piece] ? 0.8 : 0.1);
  }
  if (move.isPromotion()) score += 2.3;
  if (move.isKingsideCastle() || move.isQueensideCastle()) score += 1.5;
  if (['n', 'b'].includes(move.piece) && rankOf(move.from) === (move.color === 'w' ? 0 : 7) && board.moveNumber() < 12) score += 0.7;
  if (move.piece === 'p' && [2, 3, 4, 5].includes(fileOf(move.to))) score += 0.35;
  if (board.isAttacked(move.from, other(move.color))) score += 0.45;
  if (move.piece === 'p' && [0, 7].includes(fileOf(move.from)) && !move.isCapture()) score -= 0.4;
  if (['q', 'r'].includes(move.piece) && !move.isCapture() && (move.color === 'w' ? rankOf(move.to) < rankOf(move.from) : rankOf(move.to) > rankOf(move.from))) score -= 0.28;
  if (/[+#]$/.test(move.san)) score += 1.45;
  return score;
}

/** Net material the mover leaves en prise after `move` (largest hanging piece minus what it captured). */
export function hangLoss(board: Chess, move: Move): number {
  const after = new Chess(board.fen());
  after.move(move);
  if (after.isCheckmate()) return 0;
  const hanging = hangingValues(after, move.color);
  const worst = hanging.length ? Math.max(...hanging) : 0;
  const gained = move.captured ? VALUES[move.captured] : 0;
  return Math.max(0, worst - gained);
}

export type ChoiceOptions = { ranks?: Map<string, number> };

export function chooseMotifMove(board: Chess, candidates: Move[], bot: BotProfile, previous?: Move | null, options: ChoiceOptions = {}): Move {
  const guard = (bot.tuning.blunderGuard ?? 60) / 100;
  const pool = Math.max(1, candidates.length);
  const scores = candidates.map((move) => {
    const after = new Chess(board.fen());
    after.move(move);
    const motifScore = MOTIFS.reduce((sum, motif) => sum + (motif.test(after, move.color) ? (bot.motifWeights[motif.id] || 0) : 0), 0);
    let score = motifScore + moveSalience(board, move, previous) * 0.43;
    // Engine rank order (never the score) is a mild prior; guard scales it.
    const rank = options.ranks?.get(`${move.from}${move.to}${move.promotion || ''}`);
    score += rank === undefined ? -0.6 * guard : (1 - rank / pool) * 1.2 * guard;
    // Human "don't leave pieces hanging" check: a strong player rarely drops material for nothing.
    score -= hangLoss(board, move) * 0.9 * guard;
    return score;
  });
  const maximum = Math.max(...scores);
  const temperature = 0.08 + (bot.tuning.randomness / 100) * 2.25;
  const probabilities = scores.map((score) => Math.exp((score - maximum) / temperature));
  let draw = Math.random() * probabilities.reduce((sum, value) => sum + value, 0);
  for (let index = 0; index < candidates.length; index++) {
    draw -= probabilities[index];
    if (draw < 0) return candidates[index];
  }
  return candidates[candidates.length - 1];
}

export function getPositionFeatures(board: Chess, previous: Move | null, previousTension: number, previousKingPressure: number, opponentThinkMs: number) {
  const color = board.turn();
  const enemy = other(color);
  const legal = board.moves({ verbose: true });
  const king = piecesOf(board, 'k', color)[0];
  let kingPressure = 0;
  if (king) {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const file = fileOf(king) + dx, rank = rankOf(king) + dy;
      if (file >= 0 && file < 8 && rank >= 0 && rank < 8) {
        kingPressure += board.attackers(squareAt(file, rank), enemy).length;
      }
    }
  }
  let tension = 0;
  for (const row of board.board()) for (const occupant of row) {
    if (!occupant || occupant.color !== color || occupant.type === 'k') continue;
    if (board.attackers(occupant.square, enemy).some((square) => {
      const attacker = board.get(square);
      return attacker && VALUES[attacker.type] <= VALUES[occupant.type];
    })) tension += 1;
  }
  const forcingCount = legal.filter((move) => move.isCapture() || move.isPromotion() || /[+#]$/.test(move.san)).length;
  const nonPawnMaterial = (['n', 'b', 'r', 'q'] as PieceSymbol[])
    .reduce((sum, kind) => sum + (piecesOf(board, kind, 'w').length + piecesOf(board, kind, 'b').length) * VALUES[kind], 0);
  const phase = nonPawnMaterial > 45 && board.moveNumber() < 9 ? 'opening' : nonPawnMaterial < 18 ? 'endgame' : 'middlegame';
  return {
    legalCount: legal.length, forcingCount, kingPressure, tension, phase,
    recaptureAvailable: !!previous?.captured && legal.some((move) => move.isCapture() && move.to === previous.to),
    danger: tension > previousTension || kingPressure > previousKingPressure ||
      (board.isCheck() && legal.length > 1) || (opponentThinkMs > 13000 && kingPressure > 0),
  };
}