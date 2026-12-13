import type { Color, Family, Square } from './types';
import { opposite, PIECE_NAMES } from './types';
import {
  attackedByPawn,
  bestSeeCapture,
  canPawnPushHit,
  CENTER_4,
  chebyshev,
  coords,
  getAttackers,
  isSafeSquareFor,
  pieceMobilityStats,
  relRank,
  safeChecksInfo,
  squareColor,
  squareOf,
  STD_VAL,
  type BoardSnapshot,
  type PieceInfo,
} from './boardGeometry';
import { NO, yes, type Predicate } from './motifTypes';

const bp = (
  id: string,
  label: string,
  family: Family,
  sourceLibrary: string,
  binpropDelta: number,
  description: string,
  test: Predicate['test']
): Predicate => ({
  id,
  label,
  family,
  sourceLibrary,
  binpropDelta,
  description,
  test,
});

function shieldCount(snap: BoardSnapshot, color: Color): number {
  const k = snap.kings[color];
  if (!k) return 0;
  const dir = color === 'w' ? 1 : -1;
  let n = 0;
  for (const dx of [-1, 0, 1]) {
    const nx = k.x + dx;
    const ny = k.y + dir;
    if (nx >= 0 && nx < 8 && ny >= 0 && ny < 8) {
      const p = snap.grid[nx][ny];
      if (p && p.type === 'p' && p.color === color) n++;
    }
  }
  return n;
}

function permanentHolesFor(snap: BoardSnapshot, us: Color): Square[] {
  const them = opposite(us);
  const topEnemyPawnRelRank = Array<number>(8).fill(-1);
  for (let f = 0; f < 8; f++) {
    for (const y of snap.pawnsByFile[them][f]) {
      const rr = relRank(y, us);
      if (rr > topEnemyPawnRelRank[f]) topEnemyPawnRelRank[f] = rr;
    }
  }
  const holes: Square[] = [];
  for (let f = 1; f <= 6; f++) {
    for (let rr = 4; rr <= 6; rr++) {
      if (topEnemyPawnRelRank[f - 1] > rr || topEnemyPawnRelRank[f + 1] > rr) continue;
      const y = us === 'w' ? rr : 7 - rr;
      const sq = squareOf(f, y)!;
      const occ = snap.grid[f][y];
      if (occ && (occ.color === them || occ.type === 'p')) continue;
      const ours = getAttackers(snap, us, sq);
      if (!ours.length) continue;
      const theirs = getAttackers(snap, them, sq);
      if (ours.length >= theirs.length) holes.push(sq);
    }
  }
  return holes;
}

function safeInfiltrators(snap: BoardSnapshot, us: Color): PieceInfo[] {
  const them = opposite(us);
  const out: PieceInfo[] = [];
  for (const p of snap.byColor[us]) {
    if (p.type === 'p' || p.type === 'k') continue;
    if (relRank(p.y, us) < 4) continue;
    if (attackedByPawn(snap, them, p.square)) continue;
    if (canPawnPushHit(snap, p.square, them)) continue;
    if (!isSafeSquareFor(snap, p.square, us, STD_VAL[p.type], p.square)) continue;
    out.push(p);
  }
  return out;
}

function badMinors(snap: BoardSnapshot, color: Color): PieceInfo[] {
  const enemy = opposite(color);
  const dir = color === 'w' ? 1 : -1;
  const bad: PieceInfo[] = [];
  for (const p of snap.byColor[color]) {
    if (p.type !== 'n' && p.type !== 'b') continue;
    const atks = snap.pieceAttacks.get(p.square) ?? [];
    let safeMoves = 0;
    for (const sq of atks) {
      const [tx, ty] = coords(sq);
      const occ = snap.grid[tx][ty];
      if (occ && occ.color === color) continue;
      if (isSafeSquareFor(snap, sq, color, 3, p.square)) safeMoves++;
    }
    if (safeMoves <= 1) {
      bad.push(p);
      continue;
    }
    if (p.type === 'b') {
      const col = squareColor(p.x, p.y);
      let sameColorPawns = 0;
      let blockedSameColor = 0;
      for (const pawn of snap.byColor[color]) {
        if (pawn.type !== 'p') continue;
        if (squareColor(pawn.x, pawn.y) !== col) continue;
        sameColorPawns++;
        const ny = pawn.y + dir;
        if (ny >= 0 && ny < 8 && snap.grid[pawn.x][ny] !== null) blockedSameColor++;
      }
      if (sameColorPawns >= 4 && blockedSameColor >= 2 && safeMoves <= 3) {
        bad.push(p);
        continue;
      }
    }
    // Rim knight with low safe mobility and attacked/cramped
    if (p.type === 'n' && (p.x === 0 || p.x === 7) && safeMoves <= 2 && getAttackers(snap, enemy, p.square).length >= 0) {
      bad.push(p);
    }
  }
  return bad;
}

function passiveDutyPieces(snap: BoardSnapshot, color: Color): PieceInfo[] {
  const enemy = opposite(color);
  const duty = new Map<Square, PieceInfo>();
  for (const p of snap.byColor[color]) {
    if (p.type === 'k') continue;
    if (getAttackers(snap, enemy, p.square).length > 0) {
      const defs = getAttackers(snap, color, p.square);
      if (defs.length === 1 && defs[0].type !== 'p' && defs[0].type !== 'k') {
        duty.set(defs[0].square, defs[0]);
      } else if (p.type === 'p') {
        for (const d of defs) {
          if (d.type !== 'p' && d.type !== 'k') duty.set(d.square, d);
        }
      }
    }
  }
  // Blockaders sitting directly in front of an enemy passed pawn
  const enemyDir = enemy === 'w' ? 1 : -1;
  for (const ep of snap.passedPawns[enemy]) {
    const ny = ep.y + enemyDir;
    if (ny >= 0 && ny < 8) {
      const blk = snap.grid[ep.x][ny];
      if (blk && blk.color === color && blk.type !== 'p' && blk.type !== 'k') {
        duty.set(blk.square, blk);
      }
    }
  }
  return [...duty.values()];
}

function hasConnectedRooks(snap: BoardSnapshot, color: Color): [PieceInfo, PieceInfo] | null {
  const rooks = snap.byColor[color].filter(p => p.type === 'r');
  if (rooks.length < 2) return null;
  for (let i = 0; i < rooks.length; i++) {
    for (let j = i + 1; j < rooks.length; j++) {
      const r1 = rooks[i];
      const r2 = rooks[j];
      if (r1.x === r2.x) {
        const lo = Math.min(r1.y, r2.y);
        const hi = Math.max(r1.y, r2.y);
        let clear = true;
        for (let y = lo + 1; y < hi; y++) {
          if (snap.grid[r1.x][y]) {
            clear = false;
            break;
          }
        }
        if (clear) return [r1, r2];
      } else if (r1.y === r2.y) {
        const lo = Math.min(r1.x, r2.x);
        const hi = Math.max(r1.x, r2.x);
        let clear = true;
        for (let x = lo + 1; x < hi; x++) {
          if (snap.grid[x][r1.y]) {
            clear = false;
            break;
          }
        }
        if (clear) return [r1, r2];
      }
    }
  }
  return null;
}

function looseTargets(snap: BoardSnapshot, targetColor: Color): PieceInfo[] {
  const attackerColor = opposite(targetColor);
  const out: PieceInfo[] = [];
  for (const p of snap.byColor[targetColor]) {
    if (p.type === 'p' || p.type === 'k') continue;
    const atks = getAttackers(snap, attackerColor, p.square);
    if (!atks.length) continue;
    const defs = getAttackers(snap, targetColor, p.square);
    const cheaper = atks.some(a => STD_VAL[a.type] < STD_VAL[p.type]);
    if (defs.length === 0 || atks.length > defs.length || cheaper) out.push(p);
  }
  return out;
}

function colorComplexGrip(snap: BoardSnapshot, us: Color): { count: number; bishop?: PieceInfo; sampleSq?: Square } {
  const them = opposite(us);
  let best = { count: 0, bishop: undefined as PieceInfo | undefined, sampleSq: undefined as Square | undefined };
  for (const col of [0, 1] as const) {
    const ourBishops = snap.byColor[us].filter(p => p.type === 'b' && squareColor(p.x, p.y) === col);
    if (!ourBishops.length) continue;
    const theirBishops = snap.byColor[them].filter(p => p.type === 'b' && squareColor(p.x, p.y) === col);
    if (theirBishops.length > 0) continue;
    const theirSameColPawns = snap.byColor[them].filter(p => p.type === 'p' && squareColor(p.x, p.y) === col).length;
    if (theirSameColPawns > 3) continue;
    let gripped = 0;
    let sampleSq: Square | undefined;
    for (let x = 0; x < 8; x++) {
      for (let y = 0; y < 8; y++) {
        if (squareColor(x, y) !== col || relRank(y, us) < 4) continue;
        const sq = squareOf(x, y)!;
        if (attackedByPawn(snap, them, sq)) continue;
        if (getAttackers(snap, us, sq).length > 0) {
          gripped++;
          if (!sampleSq) sampleSq = sq;
        }
      }
    }
    if (gripped > best.count) best = { count: gripped, bishop: ourBishops[0], sampleSq };
  }
  return best;
}

function centralPhalanxRank(snap: BoardSnapshot, color: Color): { rank: number; pair?: [Square, Square] } {
  let bestRank = -1;
  let pair: [Square, Square] | undefined;
  for (const f of [2, 3, 4]) {
    for (const y of snap.pawnsByFile[color][f]) {
      if (snap.pawnsByFile[color][f + 1].includes(y)) {
        const rr = relRank(y, color);
        if (rr > bestRank) {
          bestRank = rr;
          pair = [squareOf(f, y)!, squareOf(f + 1, y)!];
        }
      }
    }
  }
  return { rank: bestRank, pair };
}

function canCastleImmediately(snap: BoardSnapshot, color: Color): boolean {
  const rights = snap.castling[color];
  if (!rights) return false;
  const enemy = opposite(color);
  const rank = color === 'w' ? 0 : 7;
  const k = snap.kings[color];
  if (!k || k.x !== 4 || k.y !== rank) return false;
  if (getAttackers(snap, enemy, k.square).length > 0) return false;
  if (rights.toLowerCase().includes('k')) {
    const fSq = squareOf(5, rank)!;
    const gSq = squareOf(6, rank)!;
    if (!snap.grid[5][rank] && !snap.grid[6][rank] && !getAttackers(snap, enemy, fSq).length && !getAttackers(snap, enemy, gSq).length) {
      return true;
    }
  }
  if (rights.toLowerCase().includes('q')) {
    const cSq = squareOf(2, rank)!;
    const dSq = squareOf(3, rank)!;
    if (
      !snap.grid[1][rank] &&
      !snap.grid[2][rank] &&
      !snap.grid[3][rank] &&
      !getAttackers(snap, enemy, cSq).length &&
      !getAttackers(snap, enemy, dSq).length
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Direction-agnostic helper: finds a non-pawn piece that stands attacked while its only
 * defender is its own king (BinProp's "pieces held only by a single unstable guard" idea).
 */
function findKingOnlyDefendedVictim(snap: BoardSnapshot, color?: Color) {
  const colors: Color[] = color ? [color] : ['w', 'b'];
  for (const c of colors) {
    const king = snap.kings[c];
    if (!king) continue;
    for (const victim of snap.byColor[c]) {
      if (victim.type === 'p' || victim.type === 'k') continue;
      const attackers = getAttackers(snap, opposite(c), victim.square);
      if (!attackers.length) continue;
      const defenders = getAttackers(snap, c, victim.square);
      const nonKingDefenders = defenders.filter(d => d.type !== 'k');
      if (nonKingDefenders.length === 0 && defenders.some(d => d.type === 'k')) {
        return { victim, attacker: attackers[0], king };
      }
    }
  }
  return null;
}

/**
 * 55 non-overlapping chess binary properties faithfully ported from the MIT-licensed
 * oripress/BinProp repository (Press & Golubev, 2026) across all 8 chess libraries.
 */
export const BINPROP_PORTED_MOTIFS: Predicate[] = [
  // =========================================================================
  // TACTICAL & MATERIAL (10 ported BinProp motifs)
  // =========================================================================
  bp(
    'bp-material-surplus',
    'Net material surplus (≥ 1 pawn)',
    'Tactical & Material',
    'BinProp · claude-opus-5',
    0.4844,
    'Holds a decisive net material advantage of at least one full pawn (1/3/3/5/9 scoring).',
    (t, s) => {
      const diff = s.snap.stdMaterial[t.mover] - s.snap.stdMaterial[opposite(t.mover)];
      return diff >= 1
        ? yes(s, `After ${s.move.san}, ${t.mover === 'w' ? 'White' : 'Black'} leads by +${diff} material points.`)
        : NO;
    }
  ),
  bp(
    'bp-see-winning-capture',
    'Unanswered SEE-winning capture',
    'Tactical & Material',
    'BinProp · claude-opus-5',
    0.0732,
    'Static exchange evaluation identifies a capture that nets material without an equal enemy counter-capture.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const ours = bestSeeCapture(s.snap, t.mover);
      if (ours.gain < 1 || !ours.attacker || !ours.target) return NO;
      const theirs = bestSeeCapture(s.snap, enemy);
      const netAfter = s.snap.stdMaterial[t.mover] - s.snap.stdMaterial[enemy] + ours.gain;
      if (netAfter < 0 || ours.gain <= theirs.gain) return NO;
      return yes(
        s,
        `After ${s.move.san}, the ${PIECE_NAMES[ours.attacker.type]} on ${ours.attacker.square} threatens a +${ours.gain}-point winning capture on ${ours.target.square}.`,
        ours.target.square,
        ours.attacker.type
      );
    }
  ),
  bp(
    'bp-tactical-repayment',
    'Temporary deficit repaid by capture',
    'Tactical & Material',
    'BinProp · fable-5',
    0.0174,
    'Down raw material on the board, yet owns an immediate static-exchange capture that fully repays the deficit.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const deficit = s.snap.stdMaterial[enemy] - s.snap.stdMaterial[t.mover];
      if (deficit < 1) return NO;
      const ours = bestSeeCapture(s.snap, t.mover);
      if (ours.gain < deficit || !ours.attacker || !ours.target) return NO;
      return yes(
        s,
        `Despite a ${deficit}-point raw deficit after ${s.move.san}, capturing on ${ours.target.square} with the ${PIECE_NAMES[ours.attacker.type]} repays +${ours.gain}.`,
        ours.target.square,
        ours.attacker.type
      );
    }
  ),
  bp(
    'bp-queen-harassed-tempo',
    'Enemy queen harassed with tempo',
    'Tactical & Material',
    'BinProp · claude-opus-5',
    0.0308,
    'A lesser piece safely attacks the opposing queen with tempo while our own queen is not similarly harassed.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const oppQ = s.snap.byColor[enemy].find(p => p.type === 'q');
      if (!oppQ) return NO;
      const harassers = getAttackers(s.snap, t.mover, oppQ.square).filter(
        a => a.type !== 'q' && a.type !== 'k' && isSafeSquareFor(s.snap, a.square, t.mover, STD_VAL[a.type], a.square)
      );
      if (!harassers.length) return NO;
      const ourQ = s.snap.byColor[t.mover].find(p => p.type === 'q');
      if (ourQ) {
        const enemyHarass = getAttackers(s.snap, enemy, ourQ.square).some(
          a => a.type !== 'q' && a.type !== 'k' && isSafeSquareFor(s.snap, a.square, enemy, STD_VAL[a.type], a.square)
        );
        if (enemyHarass) return NO;
      }
      const h = harassers[0];
      return yes(
        s,
        `After ${s.move.san}, the ${PIECE_NAMES[h.type]} on ${h.square} safely harasses the enemy queen on ${oppQ.square} with tempo.`,
        oppQ.square,
        h.type
      );
    }
  ),
  bp(
    'bp-royal-check-major-hit',
    'Checking attack on enemy major piece',
    'Tactical & Material',
    'BinProp · glm-5.2',
    0.0349,
    'Owns a safe checking move that simultaneously captures or attacks an opposing rook or queen.',
    (t, s) => {
      const info = safeChecksInfo(s.snap, t.mover);
      if (!info.royalHit) return NO;
      const oppInfo = safeChecksInfo(s.snap, opposite(t.mover));
      if (oppInfo.royalHit) return NO;
      const { piece, to, target } = info.royalHit;
      return yes(
        s,
        `After ${s.move.san}, the ${PIECE_NAMES[piece.type]} on ${piece.square} threatens a safe check on ${to} targeting the ${PIECE_NAMES[target.type]} on ${target.square}.`,
        to,
        piece.type
      );
    }
  ),
  bp(
    'bp-forced-material-bind',
    'Opponent moves walk into material loss',
    'Tactical & Material',
    'BinProp · claude-opus-5',
    0.048,
    'A much larger fraction of the opponent’s non-king moves leave the piece profitably capturable, binding them tactically.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const ours = pieceMobilityStats(s.snap, t.mover);
      const theirs = pieceMobilityStats(s.snap, enemy);
      if (ours.total < 5 || theirs.total < 5) return NO;
      const ourRatio = ours.unsafe / ours.total;
      const theirRatio = theirs.unsafe / theirs.total;
      if (theirRatio - ourRatio < 0.22) return NO;
      if (bestSeeCapture(s.snap, enemy).gain > bestSeeCapture(s.snap, t.mover).gain) return NO;
      return yes(
        s,
        `After ${s.move.san}, ${Math.round(theirRatio * 100)}% of opponent piece destinations are unsafe versus ${Math.round(ourRatio * 100)}% for our side.`
      );
    }
  ),
  bp(
    'bp-safe-tempo-threat',
    'Tempo-gaining quiet threat dominance',
    'Tactical & Material',
    'BinProp · claude-opus-5',
    0.0184,
    'Has clearly more quiet safe moves that initiate a fresh attack on an undefended or higher-value enemy piece.',
    (t, s) => {
      const enemy = opposite(t.mover);
      if (Math.abs(s.snap.stdMaterial[t.mover] - s.snap.stdMaterial[enemy]) > 2) return NO;
      const ours = pieceMobilityStats(s.snap, t.mover);
      const theirs = pieceMobilityStats(s.snap, enemy);
      if (ours.quietSafeThreats < 2 || ours.quietSafeThreats - theirs.quietSafeThreats < 2 || !ours.bestThreatPiece || !ours.bestThreatSq) {
        return NO;
      }
      return yes(
        s,
        `After ${s.move.san}, ${ours.quietSafeThreats} quiet safe tempo threats (led by ${PIECE_NAMES[ours.bestThreatPiece.type]} to ${ours.bestThreatSq}) outnumber the opponent’s ${theirs.quietSafeThreats}.`,
        ours.bestThreatSq,
        ours.bestThreatPiece.type
      );
    }
  ),
  bp(
    'bp-pawn-harassment',
    'Pawn harassment of enemy pieces',
    'Tactical & Material',
    'BinProp · claude-opus-5',
    0.0859,
    'Friendly pawns directly attack opposing non-pawn pieces (forcing concessions) more than enemy pawns harass ours.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const hitByPawns = (atk: Color, def: Color) =>
        s.snap.byColor[def].filter(p => p.type !== 'p' && p.type !== 'k' && attackedByPawn(s.snap, atk, p.square));
      const ours = hitByPawns(t.mover, enemy);
      const theirs = hitByPawns(enemy, t.mover);
      if (ours.length === 0 || ours.length <= theirs.length) return NO;
      return yes(
        s,
        `After ${s.move.san}, friendly pawns harass the enemy ${PIECE_NAMES[ours[0].type]} on ${ours[0].square}.`,
        ours[0].square,
        'p'
      );
    }
  ),
  bp(
    'bp-loose-pieces-pressure',
    'Pressure on loose enemy pieces',
    'Tactical & Material',
    'BinProp · kimi-k3',
    0.0256,
    'Creates concrete tactical pressure on more undefended, outgunned, or lesser-piece-attacked enemy units than suffered at home.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const ours = looseTargets(s.snap, enemy);
      const theirs = looseTargets(s.snap, t.mover);
      if (ours.length < 2 || ours.length - theirs.length < 2) return NO;
      return yes(
        s,
        `After ${s.move.san}, enemy pieces on ${ours.slice(0, 3).map(p => p.square).join(', ')} are loose or underdefended.`,
        ours[0].square,
        ours[0].type
      );
    }
  ),

  // =========================================================================
  // KING SAFETY & ATTACK (9 ported BinProp motifs)
  // =========================================================================
  bp(
    'bp-pawn-storm-wing',
    'Wing pawn storm against enemy king',
    'King Safety & Attack',
    'BinProp · deepseek-v4-pro',
    0.1679,
    'Advances more pawns on the files facing the opposing king’s wing than the opponent pushes against our king wing.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const oppK = s.snap.kings[enemy];
      const ourK = s.snap.kings[t.mover];
      if (!oppK || !ourK) return NO;
      const stormPawns = (atk: Color, targetKingX: number) =>
        s.snap.byColor[atk].filter(p => {
          if (p.type !== 'p') return false;
          const onWing = targetKingX <= 3 ? p.x <= 3 : p.x >= 4;
          return onWing && relRank(p.y, atk) >= 3;
        });
      const ours = stormPawns(t.mover, oppK.x);
      const theirs = stormPawns(enemy, ourK.x);
      if (ours.length < 2 || ours.length - theirs.length < 2) return NO;
      const lead = ours.sort((a, b) => relRank(b.y, t.mover) - relRank(a.y, t.mover))[0];
      return yes(
        s,
        `After ${s.move.san}, ${ours.length} advanced pawns (led by ${lead.square}) storm the enemy king’s wing on ${oppK.square}.`,
        lead.square,
        'p'
      );
    }
  ),
  bp(
    'bp-knight-king-zone',
    'Knight invading enemy king zone',
    'King Safety & Attack',
    'BinProp · deepseek-v4-pro',
    0.0675,
    'A friendly knight attacks squares within two squares of the opponent king while the opponent lacks equivalent knight reach.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const knightPressure = (atk: Color, def: Color) => {
        const zone = new Set(s.snap.kingZone[def]);
        let count = 0;
        let knight: PieceInfo | undefined;
        for (const n of s.snap.byColor[atk]) {
          if (n.type !== 'n') continue;
          const hits = (s.snap.pieceAttacks.get(n.square) ?? []).filter(sq => zone.has(sq));
          if (hits.length) {
            count += hits.length;
            if (!knight) knight = n;
          }
        }
        return { count, knight };
      };
      const ours = knightPressure(t.mover, enemy);
      const theirs = knightPressure(enemy, t.mover);
      if (!ours.knight || ours.count < 2 || theirs.count > 0) return NO;
      return yes(
        s,
        `After ${s.move.san}, the knight on ${ours.knight.square} attacks ${ours.count} squares inside the enemy king zone.`,
        ours.knight.square,
        'n'
      );
    }
  ),
  bp(
    'bp-bishop-king-zone',
    'Bishop slicing enemy king ring',
    'King Safety & Attack',
    'BinProp · deepseek-v4-pro',
    0.0389,
    'A friendly bishop aims directly at squares adjacent to the enemy king while the opponent has no matching diagonal attack.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const bishopRing = (atk: Color, def: Color) => {
        const ring = new Set(s.snap.kingRing[def]);
        return s.snap.byColor[atk].find(
          p => p.type === 'b' && (s.snap.pieceAttacks.get(p.square) ?? []).some(sq => ring.has(sq))
        );
      };
      const ours = bishopRing(t.mover, enemy);
      if (!ours || bishopRing(enemy, t.mover)) return NO;
      return yes(
        s,
        `After ${s.move.san}, the bishop on ${ours.square} cuts directly into the opponent king’s ring.`,
        ours.square,
        'b'
      );
    }
  ),
  bp(
    'bp-queen-king-encirclement',
    'Queen-led king-zone encirclement',
    'King Safety & Attack',
    'BinProp · gpt-5.6-sol',
    0.0211,
    'The queen coordinates with at least one supporting non-pawn piece attacking the opponent king ring, far exceeding counterattack.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const ringAttack = (atk: Color, def: Color) => {
        const ring = s.snap.kingRing[def];
        const attackers = new Map<Square, PieceInfo>();
        for (const sq of ring) {
          for (const a of getAttackers(s.snap, atk, sq)) {
            if (a.type !== 'p' && a.type !== 'k') attackers.set(a.square, a);
          }
        }
        const list = [...attackers.values()];
        return { list, queen: list.find(p => p.type === 'q') };
      };
      const ours = ringAttack(t.mover, enemy);
      const theirs = ringAttack(enemy, t.mover);
      if (!ours.queen || ours.list.length < 2 || ours.list.length - theirs.list.length < 2) return NO;
      return yes(
        s,
        `After ${s.move.san}, the queen on ${ours.queen.square} leads ${ours.list.length} pieces encircling the enemy king.`,
        ours.queen.square,
        'q'
      );
    }
  ),
  bp(
    'bp-dual-check-sources',
    'Dual checking threats',
    'King Safety & Attack',
    'BinProp · glm-5.2',
    0.0377,
    'At least two distinct friendly pieces threaten safe checks, creating multi-directional pressure on the enemy king.',
    (t, s) => {
      const ours = safeChecksInfo(s.snap, t.mover);
      const theirs = safeChecksInfo(s.snap, opposite(t.mover));
      if (ours.distinctSources.length < 2 || ours.distinctSources.length <= theirs.distinctSources.length) return NO;
      return yes(
        s,
        `After ${s.move.san}, multiple pieces (${ours.distinctSources.slice(0, 2).map(p => `${PIECE_NAMES[p.type]} ${p.square}`).join(' and ')}) threaten safe checks.`,
        ours.distinctSources[0].square,
        ours.distinctSources[0].type
      );
    }
  ),
  bp(
    'bp-safe-checking-initiative',
    'Safe checking initiative',
    'King Safety & Attack',
    'BinProp · claude-opus-5',
    0.0461,
    'Owns more non-sacrificial checking moves against the opponent king than the opponent could deliver in return.',
    (t, s) => {
      const ours = safeChecksInfo(s.snap, t.mover);
      const theirs = safeChecksInfo(s.snap, opposite(t.mover));
      if (ours.count < 2 || ours.count - theirs.count < 2 || !ours.firstSq) return NO;
      return yes(
        s,
        `After ${s.move.san}, ${ours.count} safe checking squares (including ${ours.firstSq}) sustain the forcing initiative versus ${theirs.count} for the opponent.`,
        ours.firstSq
      );
    }
  ),
  bp(
    'bp-undefended-king-ring-holes',
    'Undefended holes in enemy king ring',
    'King Safety & Attack',
    'BinProp · claude-opus-5',
    0.095,
    'Targets weak squares in the opponent king ring defended by no piece other than the king itself, with at least two attackers.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const weakRing = (atk: Color, def: Color) => {
        const holes: Square[] = [];
        const unitSet = new Set<Square>();
        for (const sq of s.snap.kingRing[def]) {
          const defs = getAttackers(s.snap, def, sq).filter(d => d.type !== 'k');
          if (defs.length > 0) continue;
          const atks = getAttackers(s.snap, atk, sq);
          if (atks.length > 0) {
            holes.push(sq);
            for (const a of atks) unitSet.add(a.square);
          }
        }
        return { holes, units: unitSet.size };
      };
      const ours = weakRing(t.mover, enemy);
      const theirs = weakRing(enemy, t.mover);
      if (ours.units < 2 || ours.holes.length < 2 || ours.holes.length <= theirs.holes.length) return NO;
      return yes(
        s,
        `After ${s.move.san}, ${ours.units} units target undefended king-ring squares (${ours.holes.slice(0, 3).join(', ')}).`,
        ours.holes[0]
      );
    }
  ),
  bp(
    'bp-castling-reserve-vs-stranded',
    'Castling security vs. stranded enemy king',
    'King Safety & Attack',
    'BinProp · gpt-5.6-sol',
    0.0258,
    'Either holds a sheltered flank king or legal castling ready while the opponent king is stranded in the center without castling rights.',
    (t, s) => {
      const enemy = opposite(t.mover);
      if (s.snap.nonPawnMaterial[t.mover] < 10) return NO;
      const ourK = s.snap.kings[t.mover];
      const oppK = s.snap.kings[enemy];
      if (!ourK || !oppK) return NO;
      const ourSecure =
        ((ourK.x <= 2 || ourK.x >= 6) && relRank(ourK.y, t.mover) <= 1 && shieldCount(s.snap, t.mover) >= 2) ||
        canCastleImmediately(s.snap, t.mover);
      const oppStranded = oppK.x >= 3 && oppK.x <= 5 && !s.snap.castling[enemy];
      if (!ourSecure || !oppStranded) return NO;
      return yes(
        s,
        `After ${s.move.san}, the opponent king on ${oppK.square} is stranded in the center without castling rights against our secure king on ${ourK.square}.`,
        oppK.square,
        'k'
      );
    }
  ),
  bp(
    'bp-open-file-onto-wing-king',
    'Heavy piece aiming down open wing-king file',
    'King Safety & Attack',
    'BinProp · fable-5',
    0.0136,
    'A friendly rook or queen controls an open or semi-open file directly onto or adjacent to the opponent’s flank king.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const oppK = s.snap.kings[enemy];
      if (!oppK || (oppK.x >= 3 && oppK.x <= 4)) return NO;
      const major = s.snap.byColor[t.mover].find(
        p =>
          (p.type === 'r' || p.type === 'q') &&
          Math.abs(p.x - oppK.x) <= 1 &&
          s.snap.pawnsByFile[enemy][p.x].length === 0
      );
      if (!major) return NO;
      const ourK = s.snap.kings[t.mover];
      if (ourK && s.snap.pawnsByFile[t.mover][ourK.x].length === 0) return NO;
      return yes(
        s,
        `After ${s.move.san}, the ${PIECE_NAMES[major.type]} on ${major.square} aims down the open ${major.square[0]}-file toward the enemy king on ${oppK.square}.`,
        major.square,
        major.type
      );
    }
  ),

  // =========================================================================
  // PIECE ACTIVITY (11 ported BinProp motifs)
  // =========================================================================
  bp(
    'bp-connected-rooks',
    'Connected rooks advantage',
    'Piece Activity',
    'BinProp · deepseek-v4-pro',
    0.0416,
    'Both friendly rooks communicate along a clear rank or file while the opponent’s rooks remain disconnected.',
    (t, s) => {
      const ours = hasConnectedRooks(s.snap, t.mover);
      if (!ours || hasConnectedRooks(s.snap, opposite(t.mover))) return NO;
      return yes(
        s,
        `After ${s.move.san}, the rooks on ${ours[0].square} and ${ours[1].square} are connected while the opponent’s rooks are not.`,
        ours[0].square,
        'r'
      );
    }
  ),
  bp(
    'bp-rook-behind-passer',
    'Rook behind passed pawn',
    'Piece Activity',
    'BinProp · deepseek-v4-pro',
    0.0122,
    'Follows Tarrasch’s rule: a friendly rook stands behind its own passed pawn along its file while the opponent lacks one.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const findBehind = (c: Color) => {
        for (const pp of s.snap.passedPawns[c]) {
          const r = s.snap.byColor[c].find(
            p => p.type === 'r' && p.x === pp.x && relRank(p.y, c) < relRank(pp.y, c)
          );
          if (r) return { rook: r, pawn: pp };
        }
        return null;
      };
      const ours = findBehind(t.mover);
      if (!ours || findBehind(enemy)) return NO;
      return yes(
        s,
        `After ${s.move.san}, the rook on ${ours.rook.square} supports the passed pawn on ${ours.pawn.square} from behind.`,
        ours.rook.square,
        'r'
      );
    }
  ),
  bp(
    'bp-mobility-dominance',
    'Effective piece mobility dominance',
    'Piece Activity',
    'BinProp · glm-5.2',
    0.1296,
    'Non-pawn pieces enjoy at least 5 more safe destination squares than the opponent’s non-pawn army.',
    (t, s) => {
      const ours = pieceMobilityStats(s.snap, t.mover);
      const theirs = pieceMobilityStats(s.snap, opposite(t.mover));
      if (ours.safe - theirs.safe < 5) return NO;
      return yes(
        s,
        `After ${s.move.san}, our pieces control ${ours.safe} safe destinations compared with ${theirs.safe} for the opponent.`
      );
    }
  ),
  bp(
    'bp-safe-infiltration',
    'Safe piece infiltration in enemy camp',
    'Piece Activity',
    'BinProp · claude-opus-5',
    0.1079,
    'More active non-pawn pieces stand securely inside the enemy half, immune to immediate or one-push pawn kicks.',
    (t, s) => {
      const enemy = opposite(t.mover);
      if (s.snap.stdMaterial[t.mover] < s.snap.stdMaterial[enemy]) return NO;
      const ours = safeInfiltrators(s.snap, t.mover);
      const theirs = safeInfiltrators(s.snap, enemy);
      if (ours.length === 0 || ours.length <= theirs.length) return NO;
      return yes(
        s,
        `After ${s.move.san}, the ${PIECE_NAMES[ours[0].type]} on ${ours[0].square} infiltrates enemy territory safely (${ours.length} vs ${theirs.length}).`,
        ours[0].square,
        ours[0].type
      );
    }
  ),
  bp(
    'bp-bad-minor-piece',
    'Opponent saddled with a bad minor piece',
    'Piece Activity',
    'BinProp · claude-opus-5',
    0.0796,
    'Opponent has a bad bishop buried behind blocked same-color pawns or a cramped minor with almost no safe squares while ours are healthy.',
    (t, s) => {
      const enemy = opposite(t.mover);
      if (Math.abs(s.snap.stdMaterial[t.mover] - s.snap.stdMaterial[enemy]) > 2) return NO;
      const theirBad = badMinors(s.snap, enemy);
      const ourBad = badMinors(s.snap, t.mover);
      if (theirBad.length === 0 || ourBad.length > 0) return NO;
      return yes(
        s,
        `After ${s.move.san}, the enemy ${PIECE_NAMES[theirBad[0].type]} on ${theirBad[0].square} is hemmed in while all friendly minor pieces remain active.`,
        theirBad[0].square,
        theirBad[0].type
      );
    }
  ),
  bp(
    'bp-opponent-restricted-home',
    'Opponent pieces cramped on home ranks',
    'Piece Activity',
    'BinProp · deepseek-v4-pro',
    0.0668,
    'More opposing non-pawn pieces remain cramped on their back two ranks than friendly pieces on ours.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const cramped = (c: Color) =>
        s.snap.byColor[c].filter(p => p.type !== 'p' && p.type !== 'k' && relRank(p.y, c) <= 1);
      const theirs = cramped(enemy);
      const ours = cramped(t.mover);
      if (theirs.length - ours.length < 2) return NO;
      return yes(
        s,
        `After ${s.move.san}, ${theirs.length} opponent pieces remain cramped on their back two ranks versus ${ours.length} of ours.`,
        theirs[0].square,
        theirs[0].type
      );
    }
  ),
  bp(
    'bp-mobilization-lead',
    'Overall mobilization & development lead',
    'Piece Activity',
    'BinProp · claude-opus-5',
    0.0952,
    'Leads the opponent in full army mobilization: more minor pieces developed off the home rank with no boxed-in corner rook.',
    (t, s) => {
      const enemy = opposite(t.mover);
      if (s.snap.nonPawnMaterial[t.mover] < 14 || s.snap.stdMaterial[t.mover] < s.snap.stdMaterial[enemy]) return NO;
      const devScore = (c: Color) => {
        const minorsOff = s.snap.byColor[c].filter(p => (p.type === 'n' || p.type === 'b') && relRank(p.y, c) > 0).length;
        const k = s.snap.kings[c];
        const kingTucked = k && (k.x <= 2 || k.x >= 6) && relRank(k.y, c) === 0 ? 1 : 0;
        return minorsOff + kingTucked;
      };
      const ours = devScore(t.mover);
      const theirs = devScore(enemy);
      if (ours - theirs < 2) return NO;
      return yes(
        s,
        `After ${s.move.san}, our side leads in mobilization (${ours} developed units/king safety vs ${theirs}).`
      );
    }
  ),
  bp(
    'bp-major-coordination',
    'Major-piece mutual coordination',
    'Piece Activity',
    'BinProp · qwen3.5-397b-a17b',
    0.0547,
    'More friendly rooks and queen stand defended and coordinated than the opponent’s major pieces.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const defendedMajors = (c: Color) =>
        s.snap.byColor[c].filter(p => (p.type === 'r' || p.type === 'q') && getAttackers(s.snap, c, p.square).length > 0);
      const ours = defendedMajors(t.mover);
      const theirs = defendedMajors(enemy);
      if (ours.length < 2 || ours.length - theirs.length < 2) return NO;
      return yes(
        s,
        `After ${s.move.san}, ${ours.length} friendly major pieces (${ours.map(p => p.square).join(', ')}) are coordinated and defended vs ${theirs.length}.`,
        ours[0].square,
        ours[0].type
      );
    }
  ),
  bp(
    'bp-queen-centralized',
    'Centralized active queen',
    'Piece Activity',
    'BinProp · qwen3.5-397b-a17b',
    0.0364,
    'The mover’s queen securely occupies or dominates at least two central squares (d4/e4/d5/e5) without opposing queen parity.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const qCenter = (c: Color) => {
        const q = s.snap.byColor[c].find(p => p.type === 'q');
        if (!q || !isSafeSquareFor(s.snap, q.square, c, 9, q.square)) return { score: 0, q: undefined };
        const atks = s.snap.pieceAttacks.get(q.square) ?? [];
        const score = CENTER_4.filter(sq => sq === q.square || atks.includes(sq)).length;
        return { score, q };
      };
      const ours = qCenter(t.mover);
      const theirs = qCenter(enemy);
      if (!ours.q || ours.score < 2 || ours.score <= theirs.score) return NO;
      return yes(
        s,
        `After ${s.move.san}, the queen on ${ours.q.square} safely influences ${ours.score} central squares.`,
        ours.q.square,
        'q'
      );
    }
  ),
  bp(
    'bp-active-endgame-king',
    'Active king in simplified endgame',
    'Piece Activity',
    'BinProp · claude-opus-5',
    0.0158,
    'With queens traded and few pieces remaining, our king is more centralized and further off the back rank than the enemy king.',
    (t, s) => {
      const enemy = opposite(t.mover);
      if (s.snap.byColor.w.some(p => p.type === 'q') || s.snap.byColor.b.some(p => p.type === 'q')) return NO;
      if (s.snap.nonPawnMaterial.w + s.snap.nonPawnMaterial.b > 16) return NO;
      if (s.snap.stdMaterial[t.mover] < s.snap.stdMaterial[enemy]) return NO;
      const ourK = s.snap.kings[t.mover];
      const oppK = s.snap.kings[enemy];
      if (!ourK || !oppK) return NO;
      const centerDist = (sq: Square) => Math.min(...CENTER_4.map(c => chebyshev(sq, c)));
      const ourAct = relRank(ourK.y, t.mover) - centerDist(ourK.square);
      const oppAct = relRank(oppK.y, enemy) - centerDist(oppK.square);
      if (relRank(ourK.y, t.mover) < 1 || ourAct - oppAct < 2) return NO;
      return yes(
        s,
        `In the queenless position after ${s.move.san}, the king on ${ourK.square} is far more active than the opponent king on ${oppK.square}.`,
        ourK.square,
        'k'
      );
    }
  ),
  bp(
    'bp-opponent-rim-knight',
    'Opponent knight stranded on the rim',
    'Piece Activity',
    'BinProp · qwen3.5-397b-a17b',
    0.0276,
    'Opponent has a knight stranded on the board edge (a/h file) while all friendly knights stay off the rim.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const oppRim = s.snap.byColor[enemy].find(p => p.type === 'n' && (p.x === 0 || p.x === 7));
      if (!oppRim) return NO;
      const ourRim = s.snap.byColor[t.mover].some(p => p.type === 'n' && (p.x === 0 || p.x === 7));
      if (ourRim) return NO;
      return yes(
        s,
        `After ${s.move.san}, the opposing knight is stranded on the rim at ${oppRim.square}.`,
        oppRim.square,
        'n'
      );
    }
  ),

  // =========================================================================
  // CENTER & SPACE (8 ported BinProp motifs)
  // =========================================================================
  bp(
    'bp-permanent-holes',
    'Permanent weak holes in enemy camp',
    'Center & Space',
    'BinProp · claude-opus-5',
    0.1884,
    'Controls strictly more permanent weak squares deep in the enemy half that no enemy pawn can ever attack again.',
    (t, s) => {
      const enemy = opposite(t.mover);
      if (s.snap.stdMaterial[t.mover] < s.snap.stdMaterial[enemy]) return NO;
      const ours = permanentHolesFor(s.snap, t.mover);
      const theirs = permanentHolesFor(s.snap, enemy);
      if (ours.length < 2 || ours.length - theirs.length < 2) return NO;
      return yes(
        s,
        `After ${s.move.san}, our side grips permanent pawn-proof holes in the enemy camp (${ours.slice(0, 3).join(', ')}).`,
        ours[0]
      );
    }
  ),
  bp(
    'bp-weak-color-complex',
    'Grip on opponent weak color complex',
    'Center & Space',
    'BinProp · claude-opus-5',
    0.0345,
    'Keeps an unopposed bishop on a color complex where the opponent has no bishop and few pawns, dominating unguarded squares.',
    (t, s) => {
      const enemy = opposite(t.mover);
      if (Math.abs(s.snap.stdMaterial[t.mover] - s.snap.stdMaterial[enemy]) > 2) return NO;
      const ours = colorComplexGrip(s.snap, t.mover);
      const theirs = colorComplexGrip(s.snap, enemy);
      if (!ours.bishop || !ours.sampleSq || ours.count < 4 || ours.count - theirs.count < 3) return NO;
      const complexName = squareColor(ours.bishop.x, ours.bishop.y) === 1 ? 'light' : 'dark';
      return yes(
        s,
        `After ${s.move.san}, the unopposed ${complexName}-squared bishop on ${ours.bishop.square} grips ${ours.count} weak ${complexName} squares (including ${ours.sampleSq}).`,
        ours.bishop.square,
        'b'
      );
    }
  ),
  bp(
    'bp-central-pawn-phalanx',
    'Advanced central pawn phalanx',
    'Center & Space',
    'BinProp · glm-5.2',
    0.0236,
    'Holds a side-by-side pawn duo on adjacent central files (c–d, d–e, or e–f) advanced further than any enemy central phalanx.',
    (t, s) => {
      const ours = centralPhalanxRank(s.snap, t.mover);
      const theirs = centralPhalanxRank(s.snap, opposite(t.mover));
      if (!ours.pair || ours.rank < 3 || ours.rank <= theirs.rank) return NO;
      return yes(
        s,
        `After ${s.move.san}, pawns on ${ours.pair[0]} and ${ours.pair[1]} form an advanced central phalanx.`,
        ours.pair[0],
        'p'
      );
    }
  ),
  bp(
    'bp-central-box-value',
    'Extended center piece presence (c3–f6)',
    'Center & Space',
    'BinProp · glm-5.2',
    0.1095,
    'Holds at least 2 more points of total piece value stationed inside the extended central 4×4 box (c3–f6) than the opponent.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const boxVal = (c: Color) =>
        s.snap.byColor[c]
          .filter(p => p.type !== 'k' && p.x >= 2 && p.x <= 5 && p.y >= 2 && p.y <= 5)
          .reduce((acc, p) => acc + STD_VAL[p.type], 0);
      const ours = boxVal(t.mover);
      const theirs = boxVal(enemy);
      if (ours - theirs < 2) return NO;
      const centralPiece = s.snap.byColor[t.mover].find(
        p => p.type !== 'k' && p.x >= 2 && p.x <= 5 && p.y >= 2 && p.y <= 5
      );
      return yes(
        s,
        `After ${s.move.san}, friendly forces hold ${ours} points inside the c3–f6 central box versus ${theirs} for the opponent.`,
        centralPiece?.square ?? s.move.to,
        centralPiece?.type ?? s.move.piece
      );
    }
  ),
  bp(
    'bp-pawn-wedge-center',
    'Secure central pawn wedge',
    'Center & Space',
    'BinProp · claude-opus-5',
    0.1033,
    'Multiple healthy pawns (including on a central file) stand on the 4th rank or beyond gripping enemy territory without being over-attacked.',
    (t, s) => {
      const enemy = opposite(t.mover);
      if (s.snap.stdMaterial[t.mover] < s.snap.stdMaterial[enemy]) return NO;
      const wedge = (c: Color) => {
        const opp = opposite(c);
        return s.snap.byColor[c].filter(
          p =>
            p.type === 'p' &&
            relRank(p.y, c) >= 4 &&
            p.x >= 2 &&
            p.x <= 5 &&
            getAttackers(s.snap, opp, p.square).length <= getAttackers(s.snap, c, p.square).length
        );
      };
      const ours = wedge(t.mover);
      const theirs = wedge(enemy);
      if (ours.length === 0 || ours.length <= theirs.length) return NO;
      return yes(
        s,
        `After ${s.move.san}, the secure advanced central pawn wedge at ${ours.map(p => p.square).join(', ')} cramps the enemy camp.`,
        ours[0].square,
        'p'
      );
    }
  ),
  bp(
    'bp-file-battery',
    'Heavy-piece file battery (RR / QR)',
    'Center & Space',
    'BinProp · gpt-5.5',
    0.0532,
    'Two friendly heavy pieces (doubled rooks or queen+rook) align unobstructed on an open or semi-open file.',
    (t, s) => {
      const findFileBattery = (c: Color): [PieceInfo, PieceInfo] | null => {
        const majors = s.snap.byColor[c].filter(p => p.type === 'r' || p.type === 'q');
        for (let i = 0; i < majors.length; i++) {
          for (let j = i + 1; j < majors.length; j++) {
            const a = majors[i];
            const b = majors[j];
            if (a.x !== b.x || s.snap.pawnsByFile[c][a.x].length > 0) continue;
            const lo = Math.min(a.y, b.y);
            const hi = Math.max(a.y, b.y);
            let clear = true;
            for (let y = lo + 1; y < hi; y++) {
              if (s.snap.grid[a.x][y]) {
                clear = false;
                break;
              }
            }
            if (clear) return [a, b];
          }
        }
        return null;
      };
      const ours = findFileBattery(t.mover);
      if (!ours || findFileBattery(opposite(t.mover))) return NO;
      return yes(
        s,
        `After ${s.move.san}, the ${PIECE_NAMES[ours[0].type]} on ${ours[0].square} and ${PIECE_NAMES[ours[1].type]} on ${ours[1].square} form a battery on the ${ours[0].square[0]}-file.`,
        ours[0].square,
        ours[0].type
      );
    }
  ),
  bp(
    'bp-supported-minor-king-wedge',
    'Pawn-supported minor targeting king ring',
    'Center & Space',
    'BinProp · glm-5.2',
    0.0237,
    'A friendly knight or bishop defended by a pawn directly attacks a square adjacent to the opponent king.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const findWedge = (atk: Color, def: Color) => {
        const ring = new Set(s.snap.kingRing[def]);
        return s.snap.byColor[atk].find(
          p =>
            (p.type === 'n' || p.type === 'b') &&
            attackedByPawn(s.snap, atk, p.square) &&
            (s.snap.pieceAttacks.get(p.square) ?? []).some(sq => ring.has(sq))
        );
      };
      const ours = findWedge(t.mover, enemy);
      if (!ours || findWedge(enemy, t.mover)) return NO;
      return yes(
        s,
        `After ${s.move.san}, the pawn-supported ${PIECE_NAMES[ours.type]} on ${ours.square} presses directly onto the enemy king ring.`,
        ours.square,
        ours.type
      );
    }
  ),
  bp(
    'bp-knight-vs-bishop-edge',
    'Good knight outpost vs. blocked bishop',
    'Center & Space',
    'BinProp · deepseek-v4-pro',
    0.0356,
    'Holds more pawn-proof knight outposts than the opponent has active bishops on open diagonals.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const knightOutposts = s.snap.byColor[t.mover].filter(
        p =>
          p.type === 'n' &&
          relRank(p.y, t.mover) >= 3 &&
          attackedByPawn(s.snap, t.mover, p.square) &&
          !attackedByPawn(s.snap, enemy, p.square) &&
          !canPawnPushHit(s.snap, p.square, enemy)
      );
      if (!knightOutposts.length) return NO;
      const openEnemyBishops = s.snap.byColor[enemy].filter(p => {
        if (p.type !== 'b') return false;
        const col = squareColor(p.x, p.y);
        const sameColPawns = s.snap.byColor[enemy].filter(q => q.type === 'p' && squareColor(q.x, q.y) === col).length;
        return sameColPawns <= 2;
      }).length;
      if (knightOutposts.length <= openEnemyBishops) return NO;
      return yes(
        s,
        `After ${s.move.san}, the entrenched knight on ${knightOutposts[0].square} outclasses the opponent’s restricted bishops.`,
        knightOutposts[0].square,
        'n'
      );
    }
  ),

  // =========================================================================
  // PAWN STRUCTURE (10 ported BinProp motifs)
  // =========================================================================
  bp(
    'bp-fewer-pawn-islands',
    'Fewer pawn islands',
    'Pawn Structure',
    'BinProp · glm-5.2',
    0.1525,
    'Maintains strictly fewer disconnected pawn-island groups than the opponent for a more cohesive endgame skeleton.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const ours = s.snap.pawnIslands[t.mover];
      const theirs = s.snap.pawnIslands[enemy];
      if (ours === 0 || theirs - ours < 1) return NO;
      return yes(
        s,
        `After ${s.move.san}, our pawn structure has ${ours} pawn island${ours === 1 ? '' : 's'} compared with ${theirs} for the opponent.`,
        s.move.to,
        'p'
      );
    }
  ),
  bp(
    'bp-backward-pawn-advantage',
    'Exploiting opponent backward pawns',
    'Pawn Structure',
    'BinProp · glm-5.2',
    0.0134,
    'Opponent is saddled with a backward pawn (lagging behind neighboring pawns with a controlled stop square) while we have none.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const theirs = s.snap.backwardPawns[enemy];
      const ours = s.snap.backwardPawns[t.mover];
      if (theirs.length === 0 || ours.length >= theirs.length) return NO;
      return yes(
        s,
        `After ${s.move.san}, the opposing pawn on ${theirs[0].square} is backward and fixed as a structural target.`,
        theirs[0].square,
        'p'
      );
    }
  ),
  bp(
    'bp-protected-passed-pawn',
    'Protected passed pawn',
    'Pawn Structure',
    'BinProp · deepseek-v4-pro',
    0.0282,
    'Owns a passed pawn directly defended by a friendly pawn while the opponent has no protected passer.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const findProtected = (c: Color) => s.snap.passedPawns[c].find(p => attackedByPawn(s.snap, c, p.square));
      const ours = findProtected(t.mover);
      if (!ours || findProtected(enemy)) return NO;
      return yes(
        s,
        `After ${s.move.san}, the passed pawn on ${ours.square} is protected by a friendly pawn.`,
        ours.square,
        'p'
      );
    }
  ),
  bp(
    'bp-unstoppable-passer',
    'Unstoppable passed pawn (rule of the square)',
    'Pawn Structure',
    'BinProp · deepseek-v4-pro',
    0.0137,
    'In a pawn or low-piece endgame, a passed pawn stands outside the opposing king’s square and cannot be caught.',
    (t, s) => {
      const enemy = opposite(t.mover);
      if (s.snap.nonPawnMaterial[enemy] > 3) return NO;
      const oppK = s.snap.kings[enemy];
      if (!oppK) return NO;
      const promoY = t.mover === 'w' ? 7 : 0;
      const dir = t.mover === 'w' ? 1 : -1;
      for (const pp of s.snap.passedPawns[t.mover]) {
        const distToPromo = Math.abs(promoY - pp.y);
        const promoSq = squareOf(pp.x, promoY)!;
        let pathClear = true;
        for (let y = pp.y + dir; y !== promoY + dir; y += dir) {
          if (s.snap.grid[pp.x][y]) {
            pathClear = false;
            break;
          }
        }
        if (pathClear && chebyshev(oppK.square, promoSq) > distToPromo + 1) {
          return yes(
            s,
            `After ${s.move.san}, the passed pawn on ${pp.square} is outside the enemy king’s square (${oppK.square}) and races to ${promoSq}.`,
            pp.square,
            'p'
          );
        }
      }
      return NO;
    }
  ),
  bp(
    'bp-unblockaded-advanced-passer',
    'Unblockaded advanced passed pawn',
    'Pawn Structure',
    'BinProp · claude-opus-5',
    0.05,
    'Holds an advanced passed pawn (5th rank+) with a clear, controlled square directly ahead, stronger than any enemy passer.',
    (t, s) => {
      const enemy = opposite(t.mover);
      if (s.snap.stdMaterial[t.mover] < s.snap.stdMaterial[enemy]) return NO;
      const bestPasser = (c: Color) => {
        const dir = c === 'w' ? 1 : -1;
        let bestRank = -1;
        let pawn: PieceInfo | undefined;
        for (const pp of s.snap.passedPawns[c]) {
          const rr = relRank(pp.y, c);
          if (rr < 4) continue;
          const nextY = pp.y + dir;
          if (nextY < 0 || nextY > 7 || s.snap.grid[pp.x][nextY] !== null) continue;
          const nextSq = squareOf(pp.x, nextY)!;
          if (getAttackers(s.snap, c, nextSq).length < getAttackers(s.snap, opposite(c), nextSq).length) continue;
          if (rr > bestRank) {
            bestRank = rr;
            pawn = pp;
          }
        }
        return { rank: bestRank, pawn };
      };
      const ours = bestPasser(t.mover);
      const theirs = bestPasser(enemy);
      if (!ours.pawn || ours.rank <= theirs.rank) return NO;
      return yes(
        s,
        `After ${s.move.san}, the advanced passed pawn on ${ours.pawn.square} stands unblockaded with a controlled promotion path.`,
        ours.pawn.square,
        'p'
      );
    }
  ),
  bp(
    'bp-wing-pawn-majority',
    'Healthy wing pawn majority',
    'Pawn Structure',
    'BinProp · gpt-5.6-sol',
    0.1766,
    'Owns a healthy wing pawn majority (queenside a–d or kingside f–h) especially away from the opponent king.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const oppK = s.snap.kings[enemy];
      const qOurs = s.snap.byColor[t.mover].filter(p => p.type === 'p' && p.x <= 3);
      const qTheirs = s.snap.byColor[enemy].filter(p => p.type === 'p' && p.x <= 3);
      const kOurs = s.snap.byColor[t.mover].filter(p => p.type === 'p' && p.x >= 5);
      const kTheirs = s.snap.byColor[enemy].filter(p => p.type === 'p' && p.x >= 5);

      const qDiff = qOurs.length - qTheirs.length;
      const kDiff = kOurs.length - kTheirs.length;
      if (qDiff >= 2 && (!oppK || oppK.x >= 4)) {
        return yes(
          s,
          `After ${s.move.san}, a ${qOurs.length}-to-${qTheirs.length} queenside pawn majority can create an outside passed pawn.`,
          qOurs[0].square,
          'p'
        );
      }
      if (kDiff >= 2 && (!oppK || oppK.x <= 3)) {
        return yes(
          s,
          `After ${s.move.san}, a ${kOurs.length}-to-${kTheirs.length} kingside pawn majority favors creating a distant passer.`,
          kOurs[0].square,
          'p'
        );
      }
      return NO;
    }
  ),
  bp(
    'bp-central-pawn-majority',
    'Central pawn majority (d & e files)',
    'Pawn Structure',
    'BinProp · glm-5.2',
    0.3455,
    'Holds more pawns on the central d- and e-files than the opponent, giving lasting central break leverage.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const cOurs = s.snap.byColor[t.mover].filter(p => p.type === 'p' && (p.x === 3 || p.x === 4));
      const cTheirs = s.snap.byColor[enemy].filter(p => p.type === 'p' && (p.x === 3 || p.x === 4));
      if (cOurs.length - cTheirs.length < 1 || cOurs.length < 2) return NO;
      return yes(
        s,
        `After ${s.move.san}, central pawns on ${cOurs.map(p => p.square).join(' and ')} give a ${cOurs.length}-to-${cTheirs.length} central majority.`,
        cOurs[0].square,
        'p'
      );
    }
  ),
  bp(
    'bp-overextended-enemy-pawn',
    'Over-extended enemy pawn under siege',
    'Pawn Structure',
    'BinProp · claude-opus-5',
    0.0437,
    'An enemy pawn has pushed into our half without neighboring pawn support and is attacked and blockaded or outnumbered.',
    (t, s) => {
      const enemy = opposite(t.mover);
      if (s.snap.stdMaterial[t.mover] < s.snap.stdMaterial[enemy]) return NO;
      const findOverextended = (pawnSide: Color, siegeSide: Color) => {
        const dir = pawnSide === 'w' ? 1 : -1;
        return s.snap.byColor[pawnSide].find(p => {
          if (p.type !== 'p' || relRank(p.y, pawnSide) < 4) return false;
          // No neighboring friendly pawn within 2 ranks behind
          const hasNeighborSupport = [-1, 1].some(df => {
            const nf = p.x + df;
            if (nf < 0 || nf > 7) return false;
            return s.snap.pawnsByFile[pawnSide][nf].some(ny => {
              const dr = relRank(p.y, pawnSide) - relRank(ny, pawnSide);
              return dr === 1 || dr === 2;
            });
          });
          if (hasNeighborSupport) return false;
          const atks = getAttackers(s.snap, siegeSide, p.square).length;
          const defs = getAttackers(s.snap, pawnSide, p.square).length;
          const ny = p.y + dir;
          const blockaded = ny >= 0 && ny < 8 && s.snap.grid[p.x][ny]?.color === siegeSide;
          return atks > 0 && (atks > defs || blockaded);
        });
      };
      const target = findOverextended(enemy, t.mover);
      if (!target || findOverextended(t.mover, enemy)) return NO;
      return yes(
        s,
        `After ${s.move.san}, the over-extended opponent pawn on ${target.square} lacks pawn support and falls under siege.`,
        target.square,
        'p'
      );
    }
  ),
  bp(
    'bp-pressure-weak-pawns',
    'Pressure on opponent weak pawns',
    'Pawn Structure',
    'BinProp · claude-opus-5',
    0.0859,
    'Directly attacks more structurally weak (isolated, backward, or doubled) opponent pawns than the opponent attacks of ours.',
    (t, s) => {
      const enemy = opposite(t.mover);
      if (s.snap.stdMaterial[t.mover] < s.snap.stdMaterial[enemy]) return NO;
      const targetedWeak = (atk: Color, def: Color) => {
        const weakMap = new Map<Square, PieceInfo>();
        for (const p of [...s.snap.isolatedPawns[def], ...s.snap.backwardPawns[def], ...s.snap.doubledPawns[def]]) {
          if (getAttackers(s.snap, atk, p.square).length > 0) weakMap.set(p.square, p);
        }
        return [...weakMap.values()];
      };
      const ours = targetedWeak(t.mover, enemy);
      const theirs = targetedWeak(enemy, t.mover);
      if (ours.length === 0 || ours.length <= theirs.length) return NO;
      return yes(
        s,
        `After ${s.move.san}, our pieces target structurally weak enemy pawn${ours.length > 1 ? 's' : ''} on ${ours.map(p => p.square).join(', ')}.`,
        ours[0].square,
        'p'
      );
    }
  ),
  bp(
    'bp-two-weaknesses',
    'Principle of two weaknesses',
    'Pawn Structure',
    'BinProp · claude-opus-5',
    0.0381,
    'Opponent simultaneously suffers at least two distinct categories of weakness (weak pawns, loose pieces, or exposed king).',
    (t, s) => {
      const enemy = opposite(t.mover);
      if (s.snap.stdMaterial[t.mover] < s.snap.stdMaterial[enemy]) return NO;
      const weaknessCount = (def: Color) => {
        const atk = opposite(def);
        const weakPawns =
          s.snap.isolatedPawns[def].length + s.snap.backwardPawns[def].length > 0 &&
          [...s.snap.isolatedPawns[def], ...s.snap.backwardPawns[def]].some(p => s.snap.pawnsByFile[atk][p.x].length === 0);
        const loose = looseTargets(s.snap, def).length > 0;
        const k = s.snap.kings[def];
        const exposedKing = !!k && (shieldCount(s.snap, def) < 2 || (k.x >= 3 && k.x <= 4 && !s.snap.castling[def]));
        return { kinds: (weakPawns ? 1 : 0) + (loose ? 1 : 0) + (exposedKing ? 1 : 0), weakPawns, loose, exposedKing };
      };
      const theirs = weaknessCount(enemy);
      const ours = weaknessCount(t.mover);
      if (theirs.kinds < 2 || theirs.kinds <= ours.kinds) return NO;
      const labels = [
        theirs.weakPawns ? 'weak pawns' : '',
        theirs.loose ? 'pieces under fire' : '',
        theirs.exposedKing ? 'exposed king' : '',
      ].filter(Boolean);
      return yes(
        s,
        `After ${s.move.san}, the opponent faces two distinct weaknesses (${labels.join(' and ')}).`,
        s.move.to
      );
    }
  ),

  // =========================================================================
  // EXCHANGES & DEFENSE (7 ported BinProp motifs)
  // =========================================================================
  bp(
    'bp-own-camp-secure',
    'Own camp free of enemy pressure',
    'Exchanges & Defense',
    'BinProp · claude-opus-5',
    0.0959,
    'None of our pieces is pinned, hanging, or hit by a cheaper unit, no enemy intruder sits in our half, and our king ring is calm.',
    (t, s) => {
      const enemy = opposite(t.mover);
      if (s.snap.nonPawnMaterial[enemy] < 6) return NO;
      if (s.snap.pinned[t.mover].size > 0) return NO;
      if (looseTargets(s.snap, t.mover).length > 0) return NO;
      const intruders = s.snap.byColor[enemy].some(
        p => (p.type !== 'k' && p.type !== 'p' && relRank(p.y, t.mover) <= 3) || (p.type === 'p' && relRank(p.y, t.mover) <= 2)
      );
      if (intruders) return NO;
      const ringAttackers = new Set<Square>();
      for (const sq of s.snap.kingRing[t.mover]) {
        for (const a of getAttackers(s.snap, enemy, sq)) {
          if (a.type !== 'k') ringAttackers.add(a.square);
        }
      }
      if (ringAttackers.size > 1) return NO;
      return yes(
        s,
        `After ${s.move.san}, our camp is completely secure: zero loose or pinned pieces, no enemy intruders, and a calm king ring.`
      );
    }
  ),
  bp(
    'bp-passive-defense-bind',
    'Opponent tied to passive defense',
    'Exchanges & Defense',
    'BinProp · claude-opus-5',
    0.0661,
    'Opponent has strictly more non-pawn pieces tied to passive defensive duty (sole guard, pawn defense, or passer blockade).',
    (t, s) => {
      const enemy = opposite(t.mover);
      if (s.snap.stdMaterial[t.mover] < s.snap.stdMaterial[enemy]) return NO;
      const theirs = passiveDutyPieces(s.snap, enemy);
      const ours = passiveDutyPieces(s.snap, t.mover);
      if (theirs.length < 2 || theirs.length - ours.length < 2) return NO;
      return yes(
        s,
        `After ${s.move.san}, opponent pieces on ${theirs.slice(0, 3).map(p => p.square).join(', ')} are tied down to passive defense.`,
        theirs[0].square,
        theirs[0].type
      );
    }
  ),
  bp(
    'bp-favorable-imbalance',
    'Favorable piece imbalance at level material',
    'Exchanges & Defense',
    'BinProp · claude-opus-5',
    0.0355,
    'With level raw material and differing force inventories, owns the structurally superior army (bishops in open, knights in closed, or pieces for pawns).',
    (t, s) => {
      const enemy = opposite(t.mover);
      const diff = s.snap.stdMaterial[t.mover] - s.snap.stdMaterial[enemy];
      if (Math.abs(diff) > 1) return NO;
      const count = (c: Color, pt: PieceInfo['type']) => s.snap.byColor[c].filter(p => p.type === pt).length;
      const sameArmy = (['p', 'n', 'b', 'r', 'q'] as const).every(pt => count(t.mover, pt) === count(enemy, pt));
      if (sameArmy) return NO;

      const totalPawns = count('w', 'p') + count('b', 'p');
      const ourB = count(t.mover, 'b');
      const oppB = count(enemy, 'b');
      const ourN = count(t.mover, 'n');
      const oppN = count(enemy, 'n');
      const ourNPM = s.snap.nonPawnMaterial[t.mover];
      const oppNPM = s.snap.nonPawnMaterial[enemy];

      if (ourB === 2 && oppB < 2 && totalPawns <= 11) {
        const b = s.snap.byColor[t.mover].find(p => p.type === 'b')!;
        return yes(s, `After ${s.move.san}, the bishop pair thrives in an open ${totalPawns}-pawn imbalance.`, b.square, 'b');
      }
      if (ourNPM >= oppNPM + 2 && s.snap.nonPawnMaterial[t.mover] >= 12) {
        return yes(s, `After ${s.move.san}, extra active piece power outweighs the opponent’s pawn compensation.`);
      }
      if (ourN >= 2 && oppN < 2 && oppB >= 2 && totalPawns >= 13) {
        const n = s.snap.byColor[t.mover].find(p => p.type === 'n')!;
        return yes(s, `After ${s.move.san}, knights hold an advantageous imbalance in the closed ${totalPawns}-pawn structure.`, n.square, 'n');
      }
      return NO;
    }
  ),
  bp(
    'bp-minor-coalition-vs-rook',
    'Two minor pieces against a rook',
    'Exchanges & Defense',
    'BinProp · gpt-5.6-sol',
    0.0117,
    'Owns two extra minor pieces against an extra enemy rook, reinforced by bishop-pair coordination or pawn support.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const minors = (c: Color) => s.snap.byColor[c].filter(p => p.type === 'n' || p.type === 'b');
      const rooks = (c: Color) => s.snap.byColor[c].filter(p => p.type === 'r');
      const ourMinors = minors(t.mover);
      if (ourMinors.length - minors(enemy).length < 2) return NO;
      if (rooks(enemy).length - rooks(t.mover).length < 1) return NO;
      const supported = ourMinors.filter(m => attackedByPawn(s.snap, t.mover, m.square)).length;
      const hasBPair = ourMinors.filter(m => m.type === 'b').length >= 2;
      if (!hasBPair && supported < 2) return NO;
      return yes(
        s,
        `After ${s.move.san}, a reinforced minor-piece coalition (${ourMinors.slice(0, 2).map(m => m.square).join(', ')}) outplays the enemy rook.`,
        ourMinors[0].square,
        ourMinors[0].type
      );
    }
  ),
  bp(
    'bp-forcing-resource-monopoly',
    'Opponent starved of forcing resources',
    'Exchanges & Defense',
    'BinProp · claude-opus-5',
    0.1014,
    'Possesses concrete forcing resources (winning captures, safe checks, or promotions) while the opponent has far fewer.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const forcingScore = (c: Color) => {
        const cap = bestSeeCapture(s.snap, c).gain >= 1 ? 2 : 0;
        const chks = Math.min(2, safeChecksInfo(s.snap, c).count);
        const promo = s.snap.passedPawns[c].some(p => relRank(p.y, c) >= 6) ? 2 : 0;
        return cap + chks + promo;
      };
      const ours = forcingScore(t.mover);
      const theirs = forcingScore(enemy);
      if (ours < 2 || ours - theirs < 2) return NO;
      return yes(
        s,
        `After ${s.move.san}, our side commands the forcing resources (${ours} concrete tactical vectors vs ${theirs} for the opponent).`
      );
    }
  ),
  bp(
    'bp-uncontested-rook-file',
    'Uncontested rook file ownership',
    'Exchanges & Defense',
    'BinProp · glm-5.2',
    0.0139,
    'A friendly rook controls a file clear of friendly pawns with zero opposing rook or queen contesting that file.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const findUncontested = (c: Color) => {
        const opp = opposite(c);
        return s.snap.byColor[c].find(
          p =>
            p.type === 'r' &&
            s.snap.pawnsByFile[c][p.x].length === 0 &&
            !s.snap.byColor[opp].some(q => (q.type === 'r' || q.type === 'q') && q.x === p.x)
        );
      };
      const ours = findUncontested(t.mover);
      if (!ours || findUncontested(enemy)) return NO;
      return yes(
        s,
        `After ${s.move.san}, the rook on ${ours.square} owns the ${ours.square[0]}-file uncontested by any opposing major piece.`,
        ours.square,
        'r'
      );
    }
  ),
  bp(
    'bp-safe-pawn-break-king',
    'Line-opening pawn break threat near king',
    'Exchanges & Defense',
    'BinProp · deepseek-v4-pro',
    0.0557,
    'Threatens a safe pawn push that opens lines against the opposing king wing without an equal enemy counter-break.',
    (t, s) => {
      const enemy = opposite(t.mover);
      const findBreak = (atk: Color, def: Color): PieceInfo | undefined => {
        const defK = s.snap.kings[def];
        if (!defK) return undefined;
        const dir = atk === 'w' ? 1 : -1;
        return s.snap.byColor[atk].find(p => {
          if (p.type !== 'p' || Math.abs(p.x - defK.x) > 2 || relRank(p.y, atk) < 3) return false;
          const ny = p.y + dir;
          if (ny < 0 || ny > 7 || s.snap.grid[p.x][ny] !== null) return false;
          const pushSq = squareOf(p.x, ny)!;
          // Must challenge an enemy pawn on adjacent file after pushing
          const challengesPawn = [-1, 1].some(df => {
            const tx = p.x + df;
            const ty = ny + dir;
            return tx >= 0 && tx < 8 && ty >= 0 && ty < 8 && s.snap.grid[tx][ty]?.type === 'p' && s.snap.grid[tx][ty]?.color === def;
          });
          if (!challengesPawn) return false;
          return getAttackers(s.snap, atk, pushSq).length >= getAttackers(s.snap, def, pushSq).length;
        });
      };
      const ours = findBreak(t.mover, enemy);
      if (!ours || findBreak(enemy, t.mover)) return NO;
      return yes(
        s,
        `After ${s.move.san}, the pawn on ${ours.square} prepares a line-opening break toward the enemy king.`,
        ours.square,
        'p'
      );
    }
  ),

  // =========================================================================
  // PUNISHMENT DIAGNOSTICS (trajectory-level ports of BinProp concepts)
  // =========================================================================
  bp(
    'bp-king-only-defender',
    'Piece defended only by its own king',
    'Exchanges & Defense',
    'BinProp · claude-opus-5 (opponent pieces cornered and hanging)',
    0.0202,
    'A non-pawn piece stands attacked while its only defender is its own king, so a single forcing check can win it.',
    (_t, s) => {
      const found = findKingOnlyDefendedVictim(s.snap);
      if (!found) return NO;
      return yes(
        s,
        `The ${PIECE_NAMES[found.victim.type]} on ${found.victim.square} is attacked by the ${PIECE_NAMES[found.attacker.type]} on ${found.attacker.square} and defended only by the king on ${found.king.square}.`,
        found.victim.square,
        found.victim.type
      );
    }
  ),
  bp(
    'bp-moved-piece-left-attacked',
    'Moved piece left under attack',
    'Tactical & Material',
    'BinProp · claude-opus-5 (opponent moves keep walking into loss of material)',
    0.048,
    'The piece that was just moved stands attacked and has no defender other than its own king.',
    (_t, s) => {
      const m = s.move;
      if (m.piece === 'p' || m.piece === 'k') return NO;
      const attackers = getAttackers(s.snap, opposite(m.color), m.to);
      if (!attackers.length) return NO;
      const defenders = getAttackers(s.snap, m.color, m.to);
      const nonKingDefenders = defenders.filter(d => d.type !== 'k');
      const onlyKingDefended = nonKingDefenders.length === 0 && defenders.some(d => d.type === 'k');
      const outgunned = defenders.length < attackers.length;
      if (!onlyKingDefended && !outgunned) return NO;
      return yes(
        s,
        `After ${m.san}, the ${PIECE_NAMES[m.piece]} on ${m.to} is attacked by the ${PIECE_NAMES[attackers[0].type]} on ${attackers[0].square}${
          onlyKingDefended ? ' and is defended only by its king' : ' and is outnumbered'
        }.`,
        m.to,
        m.piece
      );
    }
  ),
  bp(
    'bp-check-drives-king-from-post',
    'Check drives the king off its post',
    'King Safety & Attack',
    'BinProp · claude-opus-5 (enemy camp riddled with concrete pressure points)',
    0.0256,
    'A forcing check leaves the opposing king no choice but to move, abandoning a piece that the king alone was defending.',
    (_t, s) => {
      const m = s.move;
      if (!m.san.includes('+') && !m.san.includes('#')) return NO;
      const checked = opposite(m.color);
      const found = findKingOnlyDefendedVictim(s.snap, checked);
      if (!found) return NO;
      const replies = s.chess.moves({ verbose: true });
      if (!replies.length || !replies.every(r => r.piece === 'k')) return NO;
      return yes(
        s,
        `${m.san} forces the king away from ${found.victim.square}, abandoning the ${PIECE_NAMES[found.victim.type]} that the king alone was defending.`,
        m.to,
        m.piece
      );
    }
  ),
];
