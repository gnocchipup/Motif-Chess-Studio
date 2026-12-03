import type { Board, Color } from 'gigachess/core';

export const MATERIAL = [1, 3.15, 3.3, 5, 9.2, 0];
const ORTHOGONALS = [[0, 1], [1, 0], [0, -1], [-1, 0]];
const DIAGONALS = [[1, 1], [-1, 1], [1, -1], [-1, -1]];
const KNIGHTS = [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]];
const DIRECTIONS = [...ORTHOGONALS, ...DIAGONALS];

function makeTargets(square: number, directions: number[][], limit: number) {
  return directions.map(([df, dr]) => {
    const cells: number[] = [];
    for (let step = 1; step <= limit; step++) {
      const f = (square & 7) + df * step, r = (square >> 3) + dr * step;
      if (f < 0 || f > 7 || r < 0 || r > 7) break;
      cells.push(f + r * 8);
    }
    return cells;
  });
}

const attackPaths = Array.from({ length: 2 }, (_, color) => Array.from({ length: 64 }, (_, square) => [
  makeTargets(square, [[1, color ? 1 : -1], [-1, color ? 1 : -1]], 1),
  makeTargets(square, KNIGHTS, 1),
  makeTargets(square, DIAGONALS, 7),
  makeTargets(square, ORTHOGONALS, 7),
  makeTargets(square, DIRECTIONS, 7),
  makeTargets(square, DIRECTIONS, 1),
]));

const roleOf = (piece: number) => (piece - 1) % 6;
const colorOf = (piece: number) => piece <= 6 ? 1 : 0;
const inRing = (square: number, king: number) => Math.abs((square & 7) - (king & 7)) <= 1 && Math.abs((square >> 3) - (king >> 3)) <= 1;

function clearDefense(pieces: Uint8Array, square: number, color: Color, limit: number) {
  for (let role = 0; role < 6; role++) {
    const cost = role === 5 ? 20 : MATERIAL[role];
    if (cost > limit) continue;
    const attacker = (color === 1 ? 1 : 7) + role;
    // Looking back from the target reverses the pawn directions.
    const paths = attackPaths[role === 0 ? 1 - color : color][square][role];
    for (const ray of paths) for (const from of ray) {
      const piece = pieces[from];
      if (piece === attacker) return true;
      if (piece) break;
    }
  }
  return false;
}

/** A move-ordering hint only: tactical lines still have to survive legal replies. */
export function attackPotential(pieces: Uint8Array, square: number, enemyKing: number): number {
  const piece = pieces[square];
  if (!piece || enemyKing < 0) return 0;
  const mover = colorOf(piece) as Color;
  const role = roleOf(piece);
  if (role === 5) return 0;
  let threats = 0, kingCover = 0, kingHit = 0, best = 0;
  for (const ray of attackPaths[mover][square][role]) for (const target of ray) {
    const victim = pieces[target];
    if (inRing(target, enemyKing) && (!victim || colorOf(victim) !== mover)) kingCover += 1;
    if (!victim) continue;
    if (colorOf(victim) !== mover) {
      if (target === enemyKing) kingHit = 1;
      const value = MATERIAL[roleOf(victim)];
      if (value >= 3 && (value > MATERIAL[role] + .1 || !clearDefense(pieces, target, (1 - mover) as Color, Infinity))) {
        threats += 1;
        best = Math.max(best, value);
      }
    }
    break;
  }
  const fork = threats + kingHit >= 2 ? 4.5 : 0;
  const loose = clearDefense(pieces, square, (1 - mover) as Color, MATERIAL[role] - .05) ? .55 : 1;
  return (best * .34 + fork + Math.min(4, kingCover) * .62) * loose;
}

/**
 * True when `byColor` attacks `square` with a piece worth at most `limit`.
 *
 * A move-ordering probe (it ignores pins and is deliberately cheap): the piece that is attacked by
 * something no more valuable than itself is the piece that has to move, and "step it out" is the quiet
 * refutation that breadth pruning otherwise drops.
 */
export function isAttackedBy(pieces: Uint8Array, square: number, byColor: Color, limit = Infinity): boolean {
  return clearDefense(pieces, square, byColor, limit);
}

const center = Array.from({ length: 64 }, (_, square) => 7 - Math.abs((square & 7) - 3.5) - Math.abs((square >> 3) - 3.5));

/**
 * Small, symmetric material and activity estimate; captures are resolved by search.
 *
 * The endgame terms fade in as the heavy pieces come off (`phase`), because the middlegame score must
 * stay material-and-activity only: a won K+R endgame where every shuffle scored the same is what made
 * the bot circle instead of convert.
 */
export function tacticalStatic(board: Board, pieces: Uint8Array): number {
  board.readPieces(pieces);
  const pawns: [number[], number[]] = [[], []];
  const kingSquare = [-1, -1];
  const nonPawnByColor = [0, 0];
  const piecesByColor = [0, 0];
  let white = 0;
  let nonPawn = 0;
  for (let square = 0; square < 64; square++) {
    const piece = pieces[square];
    if (!piece) continue;
    const role = roleOf(piece);
    const color = colorOf(piece);
    if (role === 5) { kingSquare[color] = square; piecesByColor[color] += 1; continue; }
    if (role === 0) pawns[color].push(square);
    else { nonPawn += MATERIAL[role]; nonPawnByColor[color] += MATERIAL[role]; }
    piecesByColor[color] += 1;
    const perRank = color === 1 ? square >> 3 : 7 - (square >> 3);
    const activity = role === 0 ? perRank * .035 + center[square] * .012
      : (role === 1 || role === 2) ? center[square] * .027 + (perRank > 0 ? .06 : 0) : center[square] * .009;
    white += (color ? 1 : -1) * (MATERIAL[role] + activity);
  }

  const phase = Math.max(0, Math.min(1, 1 - nonPawn / 60));
  if (phase > 0) {
    for (let color = 0; color < 2; color++) {
      const sign = color ? 1 : -1;
      const own = pawns[color];
      const enemy = pawns[color ? 0 : 1];
      for (const square of own) {
        const file = square & 7;
        const rank = square >> 3;
        const perRank = color ? rank : 7 - rank;
        let passed = true;
        for (const other of enemy) {
          const otherRank = other >> 3;
          const ahead = color ? otherRank > rank : otherRank < rank;
          if (ahead && Math.abs((other & 7) - file) <= 1) { passed = false; break; }
        }
        let bonus = 0;
        // A passer is worth more the closer it is to promotion, and the threat matters most once the
        // board is otherwise empty.
        if (passed) bonus += (0.05 + perRank * 0.05) * (0.35 + 0.65 * phase);
        if (passed && perRank === 6) bonus += 0.3;
        if (!own.some((other) => other !== square && Math.abs((other & 7) - file) <= 1)) bonus -= 0.04;
        white += sign * bonus;
      }
      for (let file = 0; file < 8; file++) {
        const count = own.filter((square) => (square & 7) === file).length;
        if (count > 1) white -= sign * 0.05 * (count - 1);
      }
      const king = kingSquare[color];
      const enemyKing = kingSquare[color ? 0 : 1];
      if (king >= 0) white += sign * center[king] * 0.05 * phase;
      if (king >= 0 && enemyKing >= 0) {
        // Converting a won endgame means walking the king in and cutting the enemy king off, so the
        // search needs a gradient toward the edge and toward the opposition.
        white += sign * (7 - center[enemyKing]) * 0.04 * phase;
        const distance = Math.max(
          Math.abs((king & 7) - (enemyKing & 7)),
          Math.abs((king >> 3) - (enemyKing >> 3)),
        );
        white += sign * (7 - distance) * 0.03 * phase;
        // Mop-up: a bare enemy king and no pawns of our own means mate is the only plan. Without this
        // term every rook shuffle in a won K+R vs K scores the same and the bot circles forever.
        const enemyColor = color ? 0 : 1;
        const bareEnemy = piecesByColor[enemyColor] === 1 && pawns[enemyColor].length === 0;
        if (bareEnemy && own.length === 0 && nonPawnByColor[color] >= 4.5) {
          const edge = 7 - center[enemyKing];
          white += sign * (edge + (7 - distance)) * 0.045 * phase;
        }
      }
    }
  }

  return (board.turn ? white : -white) - (board.inCheck() ? .15 : 0);
}
