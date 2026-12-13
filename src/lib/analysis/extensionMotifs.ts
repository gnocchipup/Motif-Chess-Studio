import type { Color, Family, Square } from './types';
import { opposite } from './types';
import { attackedByPawn, chebyshev, coords, relRank, squareColor, squareOf, type BoardSnapshot } from './boardGeometry';
import { NO, yes, type Predicate } from './motifTypes';

/**
 * Extension predicates: endgame technique, pawn-structure and piece-play ideas that complement the
 * 43 core + 57 BinProp predicates. They are written natively against the BoardSnapshot API,
 * evaluate everything from the trajectory mover's perspective (relative ranks only, no absolute
 * colours) and are verified for colour-mirror symmetry in tests/core.test.ts.
 */
export const EXTENSION_SOURCE = 'Extension · endgame, structure & pieces';

const ext = (id: string, label: string, family: Family, description: string, test: Predicate['test']): Predicate => ({
  id,
  label,
  family,
  description,
  sourceLibrary: EXTENSION_SOURCE,
  test,
});

const dirOf = (c: Color) => (c === 'w' ? 1 : -1);
const totalNonPawn = (sn: BoardSnapshot) => sn.nonPawnMaterial.w + sn.nonPawnMaterial.b;
const hasQueens = (sn: BoardSnapshot) => sn.pieces.some(p => p.type === 'q');
const count = (sn: BoardSnapshot, c: Color, type: string) => sn.byColor[c].filter(p => p.type === type).length;
const pieceCount = (sn: BoardSnapshot) => sn.pieces.filter(p => p.type !== 'p' && p.type !== 'k').length;
const pawnsOf = (sn: BoardSnapshot, c: Color) => sn.byColor[c].filter(p => p.type === 'p');
const isWing = (x: number) => x <= 2 || x >= 5;

export const EXTENSION_MOTIFS: Predicate[] = [
  // ---------------------------------------------------------------- Endgame Technique
  ext(
    'x-king-opposition',
    'Seizing the king opposition',
    'Endgame Technique',
    'In a pawn-dominated ending our king faces the enemy king with one square between them and the opponent to move.',
    (t, s) => {
      const sn = s.snap;
      const enemy = opposite(t.mover);
      if (sn.turn !== enemy || totalNonPawn(sn) > 6 || !sn.pieces.some(p => p.type === 'p')) return NO;
      const a = sn.kings[t.mover];
      const b = sn.kings[enemy];
      if (!a || !b) return NO;
      const dx = Math.abs(a.x - b.x);
      const dy = Math.abs(a.y - b.y);
      if (!((dx === 0 && dy === 2) || (dy === 0 && dx === 2))) return NO;
      return yes(s, `After ${s.move.san}, the king on ${a.square} holds the direct opposition against the king on ${b.square} with the opponent to move.`, a.square, 'k');
    }
  ),
  ext(
    'x-king-escorts-passer',
    'King escorting a passed pawn',
    'Endgame Technique',
    'Without queens, our king walks level with or ahead of our own advanced passed pawn, closer to it than the enemy king.',
    (t, s) => {
      const sn = s.snap;
      const enemy = opposite(t.mover);
      const k = sn.kings[t.mover];
      const ek = sn.kings[enemy];
      if (!k || !ek || hasQueens(sn) || totalNonPawn(sn) > 10) return NO;
      for (const pp of sn.passedPawns[t.mover]) {
        const rr = relRank(pp.y, t.mover);
        if (rr < 3) continue;
        const d = chebyshev(k.square, pp.square);
        if (d <= 2 && relRank(k.y, t.mover) >= rr && d < chebyshev(ek.square, pp.square)) {
          return yes(s, `The king on ${k.square} escorts the passed pawn on ${pp.square}, closer to it than the enemy king.`, k.square, 'k');
        }
      }
      return NO;
    }
  ),
  ext(
    'x-zugzwang-squeeze',
    'Squeezing toward zugzwang',
    'Endgame Technique',
    'In a reduced-material position the opponent, to move and not in check, has only one to three legal moves left.',
    (t, s) => {
      const sn = s.snap;
      const enemy = opposite(t.mover);
      if (sn.turn !== enemy || totalNonPawn(sn) > 12 || s.chess.isCheck() || s.chess.isGameOver()) return NO;
      if (sn.stdMaterial[t.mover] < sn.stdMaterial[enemy] - 1) return NO;
      const n = s.chess.moves().length;
      if (n < 1 || n > 3) return NO;
      const k = sn.kings[enemy];
      return yes(s, `After ${s.move.san}, the opponent has only ${n} legal move${n === 1 ? '' : 's'} and any concession loses ground.`, k?.square ?? s.move.to, 'k');
    }
  ),
  ext(
    'x-exchange-up-conversion',
    'Converting an extra exchange',
    'Endgame Technique',
    'Without queens we have a rook for a minor piece more than the opponent, with pawns roughly level.',
    (t, s) => {
      const sn = s.snap;
      const enemy = opposite(t.mover);
      if (hasQueens(sn) || totalNonPawn(sn) > 22) return NO;
      const minors = (c: Color) => count(sn, c, 'n') + count(sn, c, 'b');
      const rookEdge = count(sn, t.mover, 'r') - count(sn, enemy, 'r');
      const minorDeficit = minors(enemy) - minors(t.mover);
      const pawnGap = Math.abs(count(sn, t.mover, 'p') - count(sn, enemy, 'p'));
      if (rookEdge !== 1 || minorDeficit !== 1 || pawnGap > 1) return NO;
      return yes(s, `After ${s.move.san}, we are up the exchange in a queenless position and can convert it.`, s.move.to);
    }
  ),
  ext(
    'x-avoid-simplification-behind',
    'Keeping pieces on when behind',
    'Endgame Technique',
    'Trailing by at least two points of material, our side avoids any trade or loss of pieces along the line, keeping practical chances alive.',
    (t, s) => {
      const root = t.states[0].beforeSnap;
      const sn = s.snap;
      const enemy = opposite(t.mover);
      if (root.stdMaterial[t.mover] - root.stdMaterial[enemy] > -2) return NO;
      if (sn.stdMaterial[t.mover] - sn.stdMaterial[enemy] > -2) return NO;
      if (pieceCount(root) < 4 || pieceCount(sn) < pieceCount(root)) return NO;
      return yes(s, `Down material, ${s.move.san} keeps all ${pieceCount(sn)} pieces on the board instead of simplifying.`);
    }
  ),
  ext(
    'x-rook-cuts-off-king',
    'Rook cutting off the enemy king',
    'Endgame Technique',
    'A safe, far-ranging rook on the file or rank next to the enemy king confines it to one side of the board.',
    (t, s) => {
      const sn = s.snap;
      const enemy = opposite(t.mover);
      const ek = sn.kings[enemy];
      if (!ek || totalNonPawn(sn) > 16) return NO;
      for (const r of sn.byColor[t.mover]) {
        if (r.type !== 'r' || chebyshev(r.square, ek.square) < 2) continue;
        const reach = sn.pieceAttacks.get(r.square) ?? [];
        const onFile = Math.abs(r.x - ek.x) === 1 && reach.filter(q => coords(q)[0] === r.x).length >= 5;
        const onRank = Math.abs(r.y - ek.y) === 1 && reach.filter(q => coords(q)[1] === r.y).length >= 5;
        if (onFile || onRank) {
          return yes(s, `The rook on ${r.square} cuts the king on ${ek.square} off ${onFile ? 'along its file' : 'along its rank'}.`, r.square, 'r');
        }
      }
      return NO;
    }
  ),
  ext(
    'x-outside-passer',
    'Outside passed pawn',
    'Endgame Technique',
    'A passed pawn on a rim file, far from the pawns on the other wing, will deflect the enemy king.',
    (t, s) => {
      const sn = s.snap;
      if (totalNonPawn(sn) > 12) return NO;
      for (const pp of sn.passedPawns[t.mover]) {
        if (pp.x > 1 && pp.x < 6) continue;
        if (relRank(pp.y, t.mover) < 2) continue;
        const far = sn.pieces.filter(p => p.type === 'p' && Math.abs(p.x - pp.x) >= 3).length;
        if (far >= 2) return yes(s, `The passed pawn on ${pp.square} is an outside passer, far from the remaining pawns.`, pp.square, 'p');
      }
      return NO;
    }
  ),

  // ---------------------------------------------------------------- Pawn Structure
  ext(
    'x-connected-passers',
    'Connected passed pawns',
    'Pawn Structure',
    'Two advanced passed pawns stand on adjacent files and support each other’s advance.',
    (t, s) => {
      const pp = s.snap.passedPawns[t.mover].filter(p => relRank(p.y, t.mover) >= 3);
      for (let i = 0; i < pp.length; i++) {
        for (let j = i + 1; j < pp.length; j++) {
          if (Math.abs(pp[i].x - pp[j].x) === 1) {
            return yes(s, `The passed pawns on ${pp[i].square} and ${pp[j].square} are connected.`, pp[i].square, 'p');
          }
        }
      }
      return NO;
    }
  ),
  ext(
    'x-minority-attack',
    'Wing minority attack',
    'Pawn Structure',
    'With fewer pawns than the opponent on a wing, our side advances a pawn there to create a structural weakness.',
    (t, s) => {
      const sn = s.snap;
      const enemy = opposite(t.mover);
      if (totalNonPawn(sn) < 8) return NO;
      for (const files of [[0, 1, 2], [5, 6, 7]]) {
        const ours = pawnsOf(sn, t.mover).filter(p => files.includes(p.x));
        const theirs = pawnsOf(sn, enemy).filter(p => files.includes(p.x));
        if (ours.length < 1 || ours.length > 2 || theirs.length !== ours.length + 1) continue;
        const pushed = ours.find(p => relRank(p.y, t.mover) >= 3);
        if (pushed) {
          return yes(s, `With ${ours.length} pawns against ${theirs.length} on the wing, the pawn on ${pushed.square} launches a minority attack.`, pushed.square, 'p');
        }
      }
      return NO;
    }
  ),
  ext(
    'x-pawn-breakthrough',
    'Pawn breakthrough',
    'Pawn Structure',
    'Three advanced pawns on adjacent files face two or fewer defenders in a pawn ending, so a sacrifice forces a passed pawn.',
    (t, s) => {
      const sn = s.snap;
      const enemy = opposite(t.mover);
      if (totalNonPawn(sn) > 6) return NO;
      for (let f = 0; f <= 5; f++) {
        const ours: number[] = [];
        for (let x = f; x <= f + 2; x++) {
          const adv = sn.pawnsByFile[t.mover][x].filter(y => relRank(y, t.mover) >= 3);
          if (adv.length !== 1) break;
          ours.push(adv[0]);
        }
        if (ours.length !== 3) continue;
        const theirs: number[] = [];
        for (let x = f; x <= f + 2; x++) theirs.push(...sn.pawnsByFile[enemy][x]);
        if (theirs.length < 1 || theirs.length > 2) continue;
        if (!theirs.some(ey => ours.some(oy => relRank(ey, t.mover) > relRank(oy, t.mover)))) continue;
        return yes(s, `Three pawns on the ${'abcdefgh'[f]}–${'abcdefgh'[f + 2]} files face only ${theirs.length}, setting up a breakthrough.`, squareOf(f + 1, ours[1]) ?? s.move.to, 'p');
      }
      return NO;
    }
  ),
  ext(
    'x-iqp-blockade',
    'Blockading an isolated central pawn',
    'Pawn Structure',
    'A knight, bishop or rook sits directly in front of an isolated d- or e-pawn, freezing the pawn and the pieces behind it.',
    (t, s) => {
      const sn = s.snap;
      const enemy = opposite(t.mover);
      for (const ip of sn.isolatedPawns[enemy]) {
        if (ip.x !== 3 && ip.x !== 4) continue;
        const y = ip.y + dirOf(enemy);
        if (y < 0 || y > 7) continue;
        const b = sn.grid[ip.x][y];
        if (b && b.color === t.mover && (b.type === 'n' || b.type === 'b' || b.type === 'r')) {
          return yes(s, `The ${b.type === 'n' ? 'knight' : b.type === 'b' ? 'bishop' : 'rook'} on ${b.square} blockades the isolated pawn on ${ip.square}.`, b.square, b.type);
        }
      }
      return NO;
    }
  ),
  ext(
    'x-chain-base-attack',
    'Undermining the base of a pawn chain',
    'Pawn Structure',
    'Our pawn attacks the unsupported base pawn of an enemy pawn chain.',
    (t, s) => {
      const sn = s.snap;
      const enemy = opposite(t.mover);
      const d = dirOf(enemy);
      for (const base of pawnsOf(sn, enemy)) {
        for (const side of [-1, 1]) {
          const head = sn.grid[base.x + side]?.[base.y + d];
          if (!head || head.type !== 'p' || head.color !== enemy) continue;
          const backed = [-1, 1].some(dx => {
            const c = sn.grid[base.x + dx]?.[base.y - d];
            return c && c.type === 'p' && c.color === enemy;
          });
          if (backed) continue;
          const attacker = sn.grid[base.x - side]?.[base.y + d];
          if (attacker && attacker.type === 'p' && attacker.color === t.mover) {
            return yes(s, `The pawn on ${attacker.square} attacks ${base.square}, the base of the chain supporting ${head.square}.`, attacker.square, 'p');
          }
        }
      }
      return NO;
    }
  ),
  ext(
    'x-undouble-pawns',
    'Repairing doubled pawns',
    'Pawn Structure',
    'Our pawn structure becomes healthier: fewer doubled pawns than at the start of the line.',
    (t, s) => {
      const root = t.states[0].beforeSnap.doubledPawns[t.mover].length;
      const now = s.snap.doubledPawns[t.mover].length;
      if (root === 0 || now >= root) return NO;
      return yes(s, `${s.move.san} reduces our doubled pawns from ${root} to ${now}.`, s.move.to, 'p');
    }
  ),
  ext(
    'x-blockade-passer',
    'Blockading an enemy passed pawn',
    'Pawn Structure',
    'One of our pieces stands on the stop square directly in front of an advanced enemy passed pawn.',
    (t, s) => {
      const sn = s.snap;
      const enemy = opposite(t.mover);
      for (const pp of sn.passedPawns[enemy]) {
        if (relRank(pp.y, enemy) < 3) continue;
        const y = pp.y + dirOf(enemy);
        if (y < 0 || y > 7) continue;
        const b = sn.grid[pp.x][y];
        if (b && b.color === t.mover && b.type !== 'p') {
          return yes(s, `The piece on ${b.square} blockades the passed pawn on ${pp.square}.`, b.square, b.type);
        }
      }
      return NO;
    }
  ),

  // ---------------------------------------------------------------- Center & Space
  ext(
    'x-pawn-roller',
    'Connected wing pawn roller',
    'Center & Space',
    'Two adjacent advanced wing pawns, safe from enemy pawn attack, roll forward to gain space and open lines.',
    (t, s) => {
      const sn = s.snap;
      const enemy = opposite(t.mover);
      const adv = pawnsOf(sn, t.mover).filter(p => isWing(p.x) && relRank(p.y, t.mover) >= 3);
      for (let i = 0; i < adv.length; i++) {
        for (let j = i + 1; j < adv.length; j++) {
          const a = adv[i];
          const b = adv[j];
          if (Math.abs(a.x - b.x) !== 1 || Math.abs(a.y - b.y) > 1) continue;
          if (attackedByPawn(sn, enemy, a.square) || attackedByPawn(sn, enemy, b.square)) continue;
          return yes(s, `The pawns on ${a.square} and ${b.square} form an unattacked wing roller.`, a.square, 'p');
        }
      }
      return NO;
    }
  ),

  // ---------------------------------------------------------------- Piece Activity
  ext(
    'x-rook-behind-enemy-passer',
    'Rook behind the enemy passed pawn',
    'Piece Activity',
    'Our rook attacks the enemy passed pawn from behind along its file, keeping it blocked or under pressure.',
    (t, s) => {
      const sn = s.snap;
      const enemy = opposite(t.mover);
      for (const pp of sn.passedPawns[enemy]) {
        if (relRank(pp.y, enemy) < 2) continue;
        for (const r of sn.byColor[t.mover]) {
          if (r.type !== 'r' || r.x !== pp.x || relRank(r.y, enemy) >= relRank(pp.y, enemy)) continue;
          const lo = Math.min(r.y, pp.y) + 1;
          const hi = Math.max(r.y, pp.y);
          let clear = true;
          for (let y = lo; y < hi; y++) if (sn.grid[pp.x][y]) clear = false;
          if (clear) return yes(s, `The rook on ${r.square} stands behind the enemy passed pawn on ${pp.square}.`, r.square, 'r');
        }
      }
      return NO;
    }
  ),
  ext(
    'x-fianchetto-long-diagonal',
    'Fianchettoed bishop on the long diagonal',
    'Piece Activity',
    'A bishop on b2/g2 (or b7/g7) sees the central long-diagonal square with an open path.',
    (t, s) => {
      const sn = s.snap;
      const absY = t.mover === 'w' ? 3 : 4;
      for (const b of sn.byColor[t.mover]) {
        if (b.type !== 'b' || relRank(b.y, t.mover) !== 1 || (b.x !== 1 && b.x !== 6)) continue;
        const target = squareOf(b.x === 1 ? 3 : 4, absY);
        if (target && (sn.pieceAttacks.get(b.square) ?? []).includes(target)) {
          return yes(s, `The fianchettoed bishop on ${b.square} controls ${target} along the long diagonal.`, b.square, 'b');
        }
      }
      return NO;
    }
  ),
  ext(
    'x-good-bishop',
    'Good bishop outside its pawn chain',
    'Piece Activity',
    'Few of our pawns stand on our bishop’s colour, so the bishop is mobile and not blocked by its own pawns.',
    (t, s) => {
      const sn = s.snap;
      const pawns = pawnsOf(sn, t.mover);
      if (pawns.length < 3) return NO;
      for (const b of sn.byColor[t.mover]) {
        if (b.type !== 'b') continue;
        const col = squareColor(b.x, b.y);
        const same = pawns.filter(p => squareColor(p.x, p.y) === col).length;
        if (same <= 2 && (sn.pieceAttacks.get(b.square) ?? []).length >= 6) {
          return yes(s, `The bishop on ${b.square} is unhindered: only ${same} of our pawns share its colour.`, b.square, 'b');
        }
      }
      return NO;
    }
  ),
  ext(
    'x-sixth-rank-knight',
    'Knight outpost on the sixth rank',
    'Piece Activity',
    'A pawn-protected knight on our sixth rank cannot be driven away by an enemy pawn.',
    (t, s) => {
      const sn = s.snap;
      const enemy = opposite(t.mover);
      for (const n of sn.byColor[t.mover]) {
        if (n.type !== 'n' || relRank(n.y, t.mover) !== 5) continue;
        const supported = (sn.attackers[t.mover].get(n.square) ?? []).some(a => a.type === 'p');
        if (supported && !attackedByPawn(sn, enemy, n.square)) {
          return yes(s, `The knight on ${n.square} is a protected sixth-rank outpost that no pawn can challenge.`, n.square, 'n');
        }
      }
      return NO;
    }
  ),
  ext(
    'x-eliminate-bishop-pair',
    'Eliminating the bishop pair',
    'Piece Activity',
    'The opponent started the line with two bishops and has been reduced to one or none.',
    (t, s) => {
      const enemy = opposite(t.mover);
      if (count(t.states[0].beforeSnap, enemy, 'b') < 2 || count(s.snap, enemy, 'b') >= 2) return NO;
      return yes(s, `After ${s.move.san}, the opponent no longer owns the bishop pair.`, s.move.to);
    }
  ),

  // ---------------------------------------------------------------- King Safety & Attack
  ext(
    'x-opposite-bishops-attack',
    'Opposite-coloured bishops favour the attacker',
    'King Safety & Attack',
    'With heavy pieces on and bishops of opposite colours, our bishop eyes the enemy king zone, where the attacker is effectively a piece up.',
    (t, s) => {
      const sn = s.snap;
      const enemy = opposite(t.mover);
      const ours = sn.byColor[t.mover].filter(p => p.type === 'b');
      const theirs = sn.byColor[enemy].filter(p => p.type === 'b');
      if (ours.length !== 1 || theirs.length !== 1) return NO;
      if (squareColor(ours[0].x, ours[0].y) === squareColor(theirs[0].x, theirs[0].y)) return NO;
      const heavy = (c: Color) => sn.byColor[c].some(p => p.type === 'r' || p.type === 'q');
      if (!heavy(t.mover) || !heavy(enemy)) return NO;
      const zone = new Set<Square>(sn.kingZone[enemy]);
      if (!(sn.pieceAttacks.get(ours[0].square) ?? []).some(q => zone.has(q))) return NO;
      return yes(s, `Bishops of opposite colours: the bishop on ${ours[0].square} bears on the enemy king with no rival bishop to oppose it.`, ours[0].square, 'b');
    }
  ),
];
