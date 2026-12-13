import type { Chess as ChessType, Color, PieceSymbol, Square } from 'chess.js';
import { opposite, VALUES } from './types';

export interface PieceInfo {
  square: Square;
  type: PieceSymbol;
  color: Color;
  x: number;
  y: number;
}

export interface PinInfo {
  pinned: PieceInfo;
  pinner: PieceInfo;
}

export interface BoardSnapshot {
  fen: string;
  turn: Color;
  grid: (PieceInfo | null)[][];
  pieces: PieceInfo[];
  byColor: Record<Color, PieceInfo[]>;
  kings: Record<Color, PieceInfo | null>;
  kingRing: Record<Color, Square[]>;
  kingZone: Record<Color, Square[]>;
  attackers: Record<Color, Map<Square, PieceInfo[]>>;
  pieceAttacks: Map<Square, Square[]>;
  material: Record<Color, number>;
  stdMaterial: Record<Color, number>;
  nonPawnMaterial: Record<Color, number>;
  pawnsByFile: Record<Color, number[][]>;
  passedPawns: Record<Color, PieceInfo[]>;
  isolatedPawns: Record<Color, PieceInfo[]>;
  backwardPawns: Record<Color, PieceInfo[]>;
  doubledPawns: Record<Color, PieceInfo[]>;
  pawnIslands: Record<Color, number>;
  pinned: Record<Color, Map<Square, PinInfo>>;
  castling: Record<Color, string>;
}

export const ORTHOGONAL: ReadonlyArray<[number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
export const DIAGONAL: ReadonlyArray<[number, number]> = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];
export const ALL_DIRS: ReadonlyArray<[number, number]> = [...ORTHOGONAL, ...DIAGONAL];
export const KNIGHT_DIRS: ReadonlyArray<[number, number]> = [
  [1, 2],
  [2, 1],
  [2, -1],
  [1, -2],
  [-1, -2],
  [-2, -1],
  [-2, 1],
  [-1, 2],
];

export const STD_VAL: Record<PieceSymbol, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 100,
};

export const CENTER_4: ReadonlyArray<Square> = ['d4', 'e4', 'd5', 'e5'];

export function coords(square: string): [number, number] {
  return [square.charCodeAt(0) - 97, Number(square[1]) - 1];
}

export function squareOf(x: number, y: number): Square | null {
  return x >= 0 && x < 8 && y >= 0 && y < 8 ? (`${'abcdefgh'[x]}${y + 1}` as Square) : null;
}

export function relRank(y: number, color: Color): number {
  return color === 'w' ? y : 7 - y;
}

export function squareColor(x: number, y: number): 0 | 1 {
  return ((x + y) & 1) as 0 | 1;
}

export function chebyshev(a: string, b: string): number {
  const [x, y] = coords(a);
  const [u, v] = coords(b);
  return Math.max(Math.abs(x - u), Math.abs(y - v));
}

export function buildSnapshot(chess: ChessType): BoardSnapshot {
  const fen = chess.fen();
  const fenParts = fen.split(' ');
  const turn = (fenParts[1] as Color) || chess.turn();
  const castlingField = fenParts[2] || '-';
  const castling: Record<Color, string> = {
    w: [...castlingField].filter(c => c === 'K' || c === 'Q').join(''),
    b: [...castlingField].filter(c => c === 'k' || c === 'q').join(''),
  };

  const grid: (PieceInfo | null)[][] = Array.from({ length: 8 }, () => Array<PieceInfo | null>(8).fill(null));
  const pieces: PieceInfo[] = [];
  const byColor: Record<Color, PieceInfo[]> = { w: [], b: [] };
  const kings: Record<Color, PieceInfo | null> = { w: null, b: null };
  const material: Record<Color, number> = { w: 0, b: 0 };
  const stdMaterial: Record<Color, number> = { w: 0, b: 0 };
  const nonPawnMaterial: Record<Color, number> = { w: 0, b: 0 };
  const pawnsByFile: Record<Color, number[][]> = {
    w: Array.from({ length: 8 }, () => []),
    b: Array.from({ length: 8 }, () => []),
  };

  const rawBoard = chess.board();
  for (let row = 0; row < 8; row++) {
    const y = 7 - row;
    for (let x = 0; x < 8; x++) {
      const cell = rawBoard[row][x];
      if (!cell) continue;
      const info: PieceInfo = { square: cell.square, type: cell.type, color: cell.color, x, y };
      grid[x][y] = info;
      pieces.push(info);
      byColor[cell.color].push(info);
      if (cell.type === 'k') {
        kings[cell.color] = info;
      } else {
        material[cell.color] += VALUES[cell.type];
        stdMaterial[cell.color] += STD_VAL[cell.type];
        if (cell.type === 'p') {
          pawnsByFile[cell.color][x].push(y);
        } else {
          nonPawnMaterial[cell.color] += STD_VAL[cell.type];
        }
      }
    }
  }

  // King rings (dist == 1) and king zones (dist <= 2)
  const kingRing: Record<Color, Square[]> = { w: [], b: [] };
  const kingZone: Record<Color, Square[]> = { w: [], b: [] };
  for (const c of ['w', 'b'] as Color[]) {
    const k = kings[c];
    if (!k) continue;
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        if (dx === 0 && dy === 0) continue;
        const sq = squareOf(k.x + dx, k.y + dy);
        if (!sq) continue;
        kingZone[c].push(sq);
        if (Math.max(Math.abs(dx), Math.abs(dy)) === 1) kingRing[c].push(sq);
      }
    }
  }

  // Attack maps for every piece (pawn attacks always include diagonal capture squares)
  const attackers: Record<Color, Map<Square, PieceInfo[]>> = { w: new Map(), b: new Map() };
  const pieceAttacks = new Map<Square, Square[]>();
  const addAttack = (p: PieceInfo, sq: Square, list: Square[]) => {
    list.push(sq);
    let bucket = attackers[p.color].get(sq);
    if (!bucket) {
      bucket = [];
      attackers[p.color].set(sq, bucket);
    }
    bucket.push(p);
  };

  for (const p of pieces) {
    const list: Square[] = [];
    if (p.type === 'p') {
      const dir = p.color === 'w' ? 1 : -1;
      for (const dx of [-1, 1]) {
        const sq = squareOf(p.x + dx, p.y + dir);
        if (sq) addAttack(p, sq, list);
      }
    } else if (p.type === 'n') {
      for (const [dx, dy] of KNIGHT_DIRS) {
        const sq = squareOf(p.x + dx, p.y + dy);
        if (sq) addAttack(p, sq, list);
      }
    } else if (p.type === 'k') {
      for (const [dx, dy] of ALL_DIRS) {
        const sq = squareOf(p.x + dx, p.y + dy);
        if (sq) addAttack(p, sq, list);
      }
    } else {
      const dirs = p.type === 'r' ? ORTHOGONAL : p.type === 'b' ? DIAGONAL : ALL_DIRS;
      for (const [dx, dy] of dirs) {
        for (let step = 1; step < 8; step++) {
          const nx = p.x + dx * step;
          const ny = p.y + dy * step;
          const sq = squareOf(nx, ny);
          if (!sq) break;
          addAttack(p, sq, list);
          if (grid[nx][ny]) break;
        }
      }
    }
    pieceAttacks.set(p.square, list);
  }

  // Exact absolute pins from both kings
  const pinned: Record<Color, Map<Square, PinInfo>> = { w: new Map(), b: new Map() };
  for (const c of ['w', 'b'] as Color[]) {
    const k = kings[c];
    if (!k) continue;
    const enemy = opposite(c);
    for (const [dx, dy] of ALL_DIRS) {
      const isOrtho = dx === 0 || dy === 0;
      let candidate: PieceInfo | null = null;
      for (let step = 1; step < 8; step++) {
        const nx = k.x + dx * step;
        const ny = k.y + dy * step;
        if (nx < 0 || nx > 7 || ny < 0 || ny > 7) break;
        const cell = grid[nx][ny];
        if (!cell) continue;
        if (!candidate) {
          if (cell.color === c) candidate = cell;
          else break;
        } else {
          if (cell.color === enemy && (cell.type === 'q' || (isOrtho ? cell.type === 'r' : cell.type === 'b'))) {
            pinned[c].set(candidate.square, { pinned: candidate, pinner: cell });
          }
          break;
        }
      }
    }
  }

  // Pawn structural analysis (passed, isolated, backward, doubled, pawn islands)
  const passedPawns: Record<Color, PieceInfo[]> = { w: [], b: [] };
  const isolatedPawns: Record<Color, PieceInfo[]> = { w: [], b: [] };
  const backwardPawns: Record<Color, PieceInfo[]> = { w: [], b: [] };
  const doubledPawns: Record<Color, PieceInfo[]> = { w: [], b: [] };
  const pawnIslands: Record<Color, number> = { w: 0, b: 0 };

  for (const c of ['w', 'b'] as Color[]) {
    const enemy = opposite(c);
    const dir = c === 'w' ? 1 : -1;
    let inIsland = false;
    for (let f = 0; f < 8; f++) {
      if (pawnsByFile[c][f].length > 0) {
        if (!inIsland) {
          pawnIslands[c]++;
          inIsland = true;
        }
      } else {
        inIsland = false;
      }
    }

    for (const p of byColor[c]) {
      if (p.type !== 'p') continue;
      const rr = relRank(p.y, c);

      // Passed pawn: no enemy pawn ahead on same or adjacent files
      let passed = true;
      for (let f = Math.max(0, p.x - 1); f <= Math.min(7, p.x + 1); f++) {
        if (pawnsByFile[enemy][f].some(ey => relRank(ey, c) > rr)) {
          passed = false;
          break;
        }
      }
      if (passed) passedPawns[c].push(p);

      // Doubled pawn: more than one friendly pawn on this file
      if (pawnsByFile[c][p.x].length > 1) doubledPawns[c].push(p);

      // Isolated pawn: no friendly pawn on adjacent files
      const left = p.x > 0 ? pawnsByFile[c][p.x - 1] : [];
      const right = p.x < 7 ? pawnsByFile[c][p.x + 1] : [];
      if (left.length === 0 && right.length === 0) {
        isolatedPawns[c].push(p);
      } else {
        // Backward pawn: all friendly neighboring pawns are strictly further advanced,
        // and stop square is controlled by an enemy pawn or occupied
        const hasBehindOrEven = [...left, ...right].some(ny => relRank(ny, c) <= rr);
        if (!hasBehindOrEven) {
          const stopSq = squareOf(p.x, p.y + dir);
          if (stopSq) {
            const enemyPawnAttacksStop = (attackers[enemy].get(stopSq) ?? []).some(a => a.type === 'p');
            const blocked = grid[p.x][p.y + dir] !== null;
            if (enemyPawnAttacksStop || blocked) backwardPawns[c].push(p);
          }
        }
      }
    }
  }

  return {
    fen,
    turn,
    grid,
    pieces,
    byColor,
    kings,
    kingRing,
    kingZone,
    attackers,
    pieceAttacks,
    material,
    stdMaterial,
    nonPawnMaterial,
    pawnsByFile,
    passedPawns,
    isolatedPawns,
    backwardPawns,
    doubledPawns,
    pawnIslands,
    pinned,
    castling,
  };
}

export function getAttackers(snap: BoardSnapshot, color: Color, sq: Square): PieceInfo[] {
  return snap.attackers[color].get(sq) ?? [];
}

export function attackedByPawn(snap: BoardSnapshot, color: Color, sq: Square): boolean {
  return getAttackers(snap, color, sq).some(a => a.type === 'p');
}

/** Can a pawn of `byColor` push 1 or 2 squares to attack `sq` (exact BinProp _push_hit)? */
export function canPawnPushHit(snap: BoardSnapshot, sq: Square, byColor: Color): boolean {
  const [f, r] = coords(sq);
  const dir = byColor === 'w' ? 1 : -1;
  const homeRank = byColor === 'w' ? 1 : 6;
  for (const df of [-1, 1]) {
    const ff = f + df;
    if (ff < 0 || ff > 7) continue;
    for (const steps of [1, 2]) {
      const pr = r - dir * (steps + 1);
      if (pr < 0 || pr > 7) continue;
      if (steps === 2 && pr !== homeRank) continue;
      const pawn = snap.grid[ff][pr];
      if (!pawn || pawn.type !== 'p' || pawn.color !== byColor) continue;
      let clear = true;
      for (let k = 1; k <= steps; k++) {
        if (snap.grid[ff][pr + dir * k] !== null) {
          clear = false;
          break;
        }
      }
      if (clear) return true;
    }
  }
  return false;
}

/** Is square `sq` safe for a piece of `moverColor` with value `pieceVal`? */
export function isSafeSquareFor(snap: BoardSnapshot, sq: Square, moverColor: Color, pieceVal: number, excludeSq?: Square): boolean {
  const enemy = opposite(moverColor);
  const enemyAtks = getAttackers(snap, enemy, sq);
  if (enemyAtks.length === 0) return true;
  if (enemyAtks.some(a => STD_VAL[a.type] < pieceVal)) return false;
  const defs = getAttackers(snap, moverColor, sq).filter(d => d.square !== excludeSq);
  return defs.length >= enemyAtks.length;
}

/** Fast Static Exchange Evaluation (in BinProp pawn units) for attacker capturing on targetSq. */
export function seeCapture(snap: BoardSnapshot, attacker: PieceInfo, targetSq: Square): number {
  const [tx, ty] = coords(targetSq);
  const target = snap.grid[tx][ty];
  if (!target || target.color === attacker.color) return 0;

  const mover = attacker.color;
  const enemy = opposite(mover);
  const ourPool = getAttackers(snap, mover, targetSq)
    .filter(a => a.square !== attacker.square)
    .map(a => STD_VAL[a.type])
    .sort((a, b) => a - b);
  const oppPool = getAttackers(snap, enemy, targetSq)
    .map(a => STD_VAL[a.type])
    .sort((a, b) => a - b);

  const gains: number[] = [STD_VAL[target.type]];
  let currentPieceVal = STD_VAL[attacker.type];
  let side: Color = enemy;
  let oi = 0;
  let ei = 0;

  while (true) {
    const nextVal = side === enemy ? oppPool[ei++] : ourPool[oi++];
    if (nextVal === undefined) break;
    gains.push(currentPieceVal - gains[gains.length - 1]);
    if (Math.max(-gains[gains.length - 2], gains[gains.length - 1]) < 0) break;
    currentPieceVal = nextVal;
    side = opposite(side);
  }

  for (let i = gains.length - 1; i > 0; i--) {
    gains[i - 1] = -Math.max(-gains[i - 1], gains[i]);
  }
  return gains[0];
}

const seeCache = new WeakMap<BoardSnapshot, Partial<Record<Color, { gain: number; attacker?: PieceInfo; target?: PieceInfo }>>>();
const mobCache = new WeakMap<BoardSnapshot, Partial<Record<Color, { total: number; safe: number; unsafe: number; quietSafeThreats: number; bestThreatPiece?: PieceInfo; bestThreatSq?: Square }>>>();
const chkCache = new WeakMap<BoardSnapshot, Partial<Record<Color, { count: number; distinctSources: PieceInfo[]; firstSq?: Square; royalHit?: { piece: PieceInfo; to: Square; target: PieceInfo } }>>>();

/** Best SEE capture gain available to `color` across all its pieces (excluding pinned pieces). */
export function bestSeeCapture(snap: BoardSnapshot, color: Color): { gain: number; attacker?: PieceInfo; target?: PieceInfo } {
  const bucket = seeCache.get(snap);
  if (bucket?.[color]) return bucket[color]!;
  let best = 0;
  let bestAttacker: PieceInfo | undefined;
  let bestTarget: PieceInfo | undefined;
  const enemy = opposite(color);

  for (const p of snap.byColor[color]) {
    if (snap.pinned[color].has(p.square)) continue;
    const atks = snap.pieceAttacks.get(p.square) ?? [];
    for (const sq of atks) {
      const [tx, ty] = coords(sq);
      const target = snap.grid[tx][ty];
      if (!target || target.color !== enemy || target.type === 'k') continue;
      if (p.type === 'k' && getAttackers(snap, enemy, sq).length > 0) continue;
      const gain = seeCapture(snap, p, sq);
      if (gain > best) {
        best = gain;
        bestAttacker = p;
        bestTarget = target;
      }
    }
  }
  const res = { gain: best, attacker: bestAttacker, target: bestTarget };
  seeCache.set(snap, { ...bucket, [color]: res });
  return res;
}

/** Symmetric pseudo-legal safe and unsafe non-king destination counts for `color`. */
export function pieceMobilityStats(
  snap: BoardSnapshot,
  color: Color
): { total: number; safe: number; unsafe: number; quietSafeThreats: number; bestThreatPiece?: PieceInfo; bestThreatSq?: Square } {
  const bucket = mobCache.get(snap);
  if (bucket?.[color]) return bucket[color]!;
  const enemy = opposite(color);
  let total = 0;
  let safe = 0;
  let unsafe = 0;
  let quietSafeThreats = 0;
  let bestThreatPiece: PieceInfo | undefined;
  let bestThreatSq: Square | undefined;

  for (const p of snap.byColor[color]) {
    if (p.type === 'k' || p.type === 'p') continue;
    if (snap.pinned[color].has(p.square)) continue;
    const atks = snap.pieceAttacks.get(p.square) ?? [];
    const pVal = STD_VAL[p.type];
    for (const sq of atks) {
      const [tx, ty] = coords(sq);
      const occ = snap.grid[tx][ty];
      if (occ && occ.color === color) continue;
      total++;
      const gain = occ ? STD_VAL[occ.type] : 0;
      const enemyAtks = getAttackers(snap, enemy, sq);
      const isSafe =
        gain >= pVal ||
        enemyAtks.length === 0 ||
        (!enemyAtks.some(a => STD_VAL[a.type] < pVal) &&
          getAttackers(snap, color, sq).filter(d => d.square !== p.square).length >= enemyAtks.length);
      if (isSafe) {
        safe++;
        // Quiet safe threat check: empty destination where this piece attacks an undefended or higher-value enemy piece
        if (!occ) {
          const newTargets = attacksFromHypothetical(snap, p.type, tx, ty, color);
          const threatens = newTargets.some(t => {
            const [ux, uy] = coords(t);
            const target = snap.grid[ux][uy];
            if (!target || target.color !== enemy || target.type === 'k') return false;
            return STD_VAL[target.type] > pVal || getAttackers(snap, enemy, t).length === 0;
          });
          if (threatens) {
            quietSafeThreats++;
            if (!bestThreatPiece) {
              bestThreatPiece = p;
              bestThreatSq = sq;
            }
          }
        }
      } else {
        unsafe++;
      }
    }
  }
  const res = { total, safe, unsafe, quietSafeThreats, bestThreatPiece, bestThreatSq };
  mobCache.set(snap, { ...bucket, [color]: res });
  return res;
}

/** Squares a non-pawn piece of type `type` would attack from `(x, y)` on current grid. */
export function attacksFromHypothetical(snap: BoardSnapshot, type: PieceSymbol, x: number, y: number, color: Color): Square[] {
  const out: Square[] = [];
  if (type === 'p') {
    const dir = color === 'w' ? 1 : -1;
    for (const dx of [-1, 1]) {
      const sq = squareOf(x + dx, y + dir);
      if (sq) out.push(sq);
    }
    return out;
  }
  if (type === 'n') {
    for (const [dx, dy] of KNIGHT_DIRS) {
      const sq = squareOf(x + dx, y + dy);
      if (sq) out.push(sq);
    }
    return out;
  }
  if (type === 'k') {
    for (const [dx, dy] of ALL_DIRS) {
      const sq = squareOf(x + dx, y + dy);
      if (sq) out.push(sq);
    }
    return out;
  }
  const dirs = type === 'r' ? ORTHOGONAL : type === 'b' ? DIAGONAL : ALL_DIRS;
  for (const [dx, dy] of dirs) {
    for (let step = 1; step < 8; step++) {
      const nx = x + dx * step;
      const ny = y + dy * step;
      const sq = squareOf(nx, ny);
      if (!sq) break;
      out.push(sq);
      if (snap.grid[nx][ny]) break;
    }
  }
  return out;
}

/** Find safe non-sacrificial checking destinations and distinct checking piece sources for `color`. */
export function safeChecksInfo(
  snap: BoardSnapshot,
  color: Color
): { count: number; distinctSources: PieceInfo[]; firstSq?: Square; royalHit?: { piece: PieceInfo; to: Square; target: PieceInfo } } {
  const bucket = chkCache.get(snap);
  if (bucket?.[color]) return bucket[color]!;
  const enemy = opposite(color);
  const enemyKing = snap.kings[enemy];
  if (!enemyKing) return { count: 0, distinctSources: [] };

  const checkingSquares = new Set<Square>();
  const sourceMap = new Map<Square, PieceInfo>();
  let firstSq: Square | undefined;
  let royalHit: { piece: PieceInfo; to: Square; target: PieceInfo } | undefined;

  for (const p of snap.byColor[color]) {
    if (p.type === 'k' || snap.pinned[color].has(p.square)) continue;
    const pVal = STD_VAL[p.type];
    const candidates: Square[] = [];
    if (p.type === 'p') {
      const dir = color === 'w' ? 1 : -1;
      const pushSq = squareOf(p.x, p.y + dir);
      if (pushSq && !snap.grid[p.x][p.y + dir]) candidates.push(pushSq);
      for (const sq of snap.pieceAttacks.get(p.square) ?? []) {
        const [tx, ty] = coords(sq);
        if (snap.grid[tx][ty]?.color === enemy) candidates.push(sq);
      }
    } else {
      for (const sq of snap.pieceAttacks.get(p.square) ?? []) {
        const [tx, ty] = coords(sq);
        if (snap.grid[tx][ty]?.color !== color) candidates.push(sq);
      }
    }

    for (const sq of candidates) {
      const [tx, ty] = coords(sq);
      const newAtks = attacksFromHypothetical(snap, p.type, tx, ty, color);
      if (!newAtks.includes(enemyKing.square)) continue;

      const occ = snap.grid[tx][ty];
      const gain = occ ? STD_VAL[occ.type] : 0;
      const enemyAtks = getAttackers(snap, enemy, sq).filter(a => {
        // Enemy king can only capture if destination is undefended by us
        if (a.type === 'k') {
          return getAttackers(snap, color, sq).filter(d => d.square !== p.square).length === 0;
        }
        return true;
      });
      const safe =
        gain >= pVal ||
        enemyAtks.length === 0 ||
        (!enemyAtks.some(a => STD_VAL[a.type] < pVal) &&
          getAttackers(snap, color, sq).filter(d => d.square !== p.square).length >= enemyAtks.length);

      if (safe) {
        checkingSquares.add(sq);
        sourceMap.set(p.square, p);
        if (!firstSq) firstSq = sq;
        if (!royalHit) {
          if (occ && (occ.type === 'q' || occ.type === 'r')) {
            royalHit = { piece: p, to: sq, target: occ };
          } else {
            const hitMajor = newAtks
              .map(t => {
                const [ux, uy] = coords(t);
                return snap.grid[ux][uy];
              })
              .find(t => t && t.color === enemy && (t.type === 'q' || t.type === 'r'));
            if (hitMajor) royalHit = { piece: p, to: sq, target: hitMajor };
          }
        }
      }
    }
  }

  const res = { count: checkingSquares.size, distinctSources: [...sourceMap.values()], firstSq, royalHit };
  chkCache.set(snap, { ...bucket, [color]: res });
  return res;
}
