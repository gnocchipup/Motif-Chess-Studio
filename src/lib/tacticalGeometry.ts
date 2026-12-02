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

const center = Array.from({ length: 64 }, (_, square) => 7 - Math.abs((square & 7) - 3.5) - Math.abs((square >> 3) - 3.5));

/** Small, symmetric material and activity estimate; captures are resolved by search. */
export function tacticalStatic(board: Board, pieces: Uint8Array): number {
  board.readPieces(pieces);
  let white = 0;
  for (let square = 0; square < 64; square++) {
    const piece = pieces[square];
    if (!piece) continue;
    const role = roleOf(piece);
    if (role === 5) continue;
    const perRank = colorOf(piece) === 1 ? square >> 3 : 7 - (square >> 3);
    const activity = role === 0 ? perRank * .035 + center[square] * .012
      : (role === 1 || role === 2) ? center[square] * .027 + (perRank > 0 ? .06 : 0) : center[square] * .009;
    white += (colorOf(piece) ? 1 : -1) * (MATERIAL[role] + activity);
  }
  return (board.turn ? white : -white) - (board.inCheck() ? .15 : 0);
}