import { Chess, type Chess as ChessType, type Square, type PieceSymbol } from 'chess.js';
import { playLine } from './chessMath';
import { opposite, PIECE_NAMES, VALUES, type Color } from './types';
import type { BasisFilter, Evidence, Family, MotifScore } from './types';
import { buildSnapshot, coords, DIAGONAL, getAttackers, KNIGHT_DIRS, ORTHOGONAL, squareOf } from './boardGeometry';
import { BINPROP_PORTED_MOTIFS } from './binpropMotifs';
import { EXTENSION_MOTIFS } from './extensionMotifs';
import { NO, yes, type Activation, type BoardState, type BoardTrajectory, type Predicate } from './motifTypes';

export type { Activation, BoardState, BoardTrajectory, Predicate };

const pieces = (c: ChessType, color?: Color) =>
  c.board().flat().filter(p => p && (!color || p.color === color)) as { square: Square; type: PieceSymbol; color: Color }[];

function rays(c: ChessType, from: Square, type: PieceSymbol, dirs: ReadonlyArray<[number, number]> = DIAGONAL): Square[] {
  const [x, y] = coords(from);
  const result: Square[] = [];
  if (type === 'n' || type === 'p' || type === 'k') {
    for (const [dx, dy] of type === 'n' ? KNIGHT_DIRS : [...DIAGONAL, ...ORTHOGONAL]) {
      const sq = squareOf(x + dx, y + dy);
      if (!sq) continue;
      if (type === 'p' && (dy !== (c.get(from)?.color === 'w' ? 1 : -1) || Math.abs(dx) !== 1)) continue;
      if (type === 'k' || type === 'n' || !c.get(sq)) result.push(sq);
    }
    return result;
  }
  for (const [dx, dy] of dirs) {
    for (let n = 1; n < 8; n++) {
      const sq = squareOf(x + dx * n, y + dy * n);
      if (!sq) break;
      result.push(sq);
      if (c.get(sq)) break;
    }
  }
  return result;
}

const isPassed = (c: ChessType, p: { square: Square; color: Color; type: PieceSymbol }) => {
  if (p.type !== 'p') return false;
  const [x, y] = coords(p.square);
  return !pieces(c, opposite(p.color)).some(
    e => e.type === 'p' && Math.abs(coords(e.square)[0] - x) <= 1 && (coords(e.square)[1] - y) * (p.color === 'w' ? 1 : -1) > 0
  );
};

const shield = (c: ChessType, color: Color) => {
  const k = c.findPiece({ type: 'k', color })[0];
  if (!k) return [];
  const [x, y] = coords(k);
  const dir = color === 'w' ? 1 : -1;
  return [x - 1, x, x + 1]
    .map(u => squareOf(u, y + dir))
    .filter(sq => sq && c.get(sq)?.type === 'p' && c.get(sq)?.color === color) as Square[];
};

const pdef = (id: string, label: string, family: Family, description: string, test: Predicate['test']): Predicate => ({
  id,
  label,
  family,
  description,
  test,
});

/** Original 43 core executable predicates. */
export const CORE_MOTIF_BASIS: Predicate[] = [
  pdef('hanging-capture', 'Hanging piece capture', 'Tactical & Material', 'A capture wins a piece that has no remaining defender.', (_t, s) => {
    const m = s.move;
    if (!m.captured || s.chess.isAttacked(m.to, s.chess.turn())) return NO;
    return yes(s, `${m.san} captures the undefended ${PIECE_NAMES[m.captured]} on ${m.to}.`);
  }),
  pdef('double-attack', 'Double attack / fork', 'Tactical & Material', 'The moved piece attacks at least two king, queen, rook, bishop, or knight targets.', (_t, s) => {
    const m = s.move;
    if (m.piece === 'p' || m.piece === 'k') return NO;
    const targets = (s.snap.pieceAttacks.get(m.to) ?? []).filter(q => {
      const p = s.chess.get(q);
      return p && p.color !== m.color && (p.type === 'k' || VALUES[p.type] >= 300);
    });
    return targets.length >= 2
      ? yes(s, `${m.san} places the ${PIECE_NAMES[m.piece]} on ${m.to}, attacking ${targets.join(' and ')} simultaneously.`)
      : NO;
  }),
  pdef('absolute-pin', 'Absolute pin', 'Tactical & Material', 'A sliding attack immobilizes a piece against its king.', (t, s) => {
    const enemy = opposite(t.mover);
    const first = [...s.snap.pinned[enemy].values()][0];
    const k = s.snap.kings[enemy];
    if (!first || !k) return NO;
    return yes(
      s,
      `The ${PIECE_NAMES[first.pinner.type]} on ${first.pinner.square} pins the ${PIECE_NAMES[first.pinned.type]} on ${first.pinned.square} to the king on ${k.square}.`,
      first.pinned.square,
      first.pinned.type
    );
  }),
  pdef('relative-pin', 'Relative pin', 'Tactical & Material', 'A piece shields a more valuable queen or rook along an attack ray.', (_t, s) => {
    const m = s.move;
    if (!'qrb'.includes(m.piece)) return NO;
    const dirs = m.piece === 'r' ? ORTHOGONAL : m.piece === 'b' ? DIAGONAL : [...ORTHOGONAL, ...DIAGONAL];
    const [x, y] = coords(m.to);
    for (const [dx, dy] of dirs) {
      let target: Square | undefined;
      for (let n = 1; n < 8; n++) {
        const sq = squareOf(x + dx * n, y + dy * n);
        if (!sq) break;
        const p = s.chess.get(sq);
        if (!p) continue;
        if (p.color === m.color) break;
        if (!target) {
          if (VALUES[p.type] < 900 && p.type !== 'k') {
            target = sq;
            continue;
          }
          break;
        }
        if (p.type !== 'k' && VALUES[p.type] > VALUES[s.chess.get(target)!.type]) {
          return yes(
            s,
            `${m.san} pins the ${PIECE_NAMES[s.chess.get(target)!.type]} on ${target} against the ${PIECE_NAMES[p.type]} on ${sq}.`,
            target,
            s.chess.get(target)!.type
          );
        }
        break;
      }
    }
    return NO;
  }),
  pdef('skewer', 'Skewer / X-ray', 'Tactical & Material', 'A queen or king is attacked in front of a second valuable piece.', (_t, s) => {
    const m = s.move;
    if (!'qrb'.includes(m.piece)) return NO;
    const dirs = m.piece === 'r' ? ORTHOGONAL : m.piece === 'b' ? DIAGONAL : [...ORTHOGONAL, ...DIAGONAL];
    const [x, y] = coords(m.to);
    for (const [dx, dy] of dirs) {
      let front: Square | undefined;
      for (let n = 1; n < 8; n++) {
        const sq = squareOf(x + dx * n, y + dy * n);
        if (!sq) break;
        const p = s.chess.get(sq);
        if (!p) continue;
        if (p.color === m.color) break;
        if (!front && (p.type === 'k' || p.type === 'q')) {
          front = sq;
          continue;
        }
        if (front && VALUES[p.type] >= 300) {
          return yes(
            s,
            `${m.san} x-rays the ${PIECE_NAMES[s.chess.get(front)!.type]} on ${front} and the ${PIECE_NAMES[p.type]} behind it on ${sq}.`,
            front,
            s.chess.get(front)!.type
          );
        }
        break;
      }
    }
    return NO;
  }),
  pdef('discovered-attack', 'Discovered attack / check', 'Tactical & Material', 'Moving a blocker reveals a new attack by a different sliding piece.', (_t, s) => {
    const m = s.move;
    for (const a of s.snap.byColor[m.color].filter(p => 'qrb'.includes(p.type) && p.square !== m.to)) {
      const newAttacks = s.snap.pieceAttacks.get(a.square) ?? [];
      if (!newAttacks.includes(m.from)) continue;
      const oldAttacks = s.beforeSnap.pieceAttacks.get(a.square) ?? [];
      const revealed = newAttacks.filter(q => !oldAttacks.includes(q) && s.chess.get(q) && s.chess.get(q)?.color !== m.color);
      if (revealed.length) {
        return yes(s, `${m.san} opens the ${PIECE_NAMES[a.type]} on ${a.square}, revealing an attack on ${revealed[0]}.`, revealed[0], a.type);
      }
    }
    return NO;
  }),
  pdef('overloaded-defender', 'Overloaded defender', 'Tactical & Material', 'One defending piece is responsible for multiple attacked targets.', (_t, s) => {
    for (const d of s.snap.pieces.filter(p => p.type !== 'k')) {
      const charges = (s.snap.pieceAttacks.get(d.square) ?? []).filter(q => {
        const p = s.chess.get(q);
        return p?.color === d.color && VALUES[p.type] >= 300 && getAttackers(s.snap, opposite(d.color), q).length > 0;
      });
      if (charges.length >= 2) {
        return yes(s, `The ${PIECE_NAMES[d.type]} on ${d.square} must defend both ${charges[0]} and ${charges[1]}.`, d.square, d.type);
      }
    }
    return NO;
  }),
  pdef('back-rank-mate', 'Back-rank mate threat', 'Tactical & Material', 'A legal rook or queen move delivers mate on the enemy back rank.', (t, s) => {
    if (s.snap.turn !== t.mover) return NO;
    const turn = t.mover;
    const enemy = opposite(turn);
    const oppK = s.snap.kings[enemy];
    const backY = turn === 'w' ? 7 : 0;
    if (!oppK || oppK.y !== backY) return NO;
    const backChar = turn === 'w' ? '8' : '1';
    const hasMajorBackThreat = s.snap.byColor[turn].some(
      p => (p.type === 'r' || p.type === 'q') && (s.snap.pieceAttacks.get(p.square) ?? []).some(sq => sq[1] === backChar)
    );
    if (!hasMajorBackThreat) return NO;
    for (const m of s.chess.moves({ verbose: true })) {
      if (!'rq'.includes(m.piece) || !m.san.endsWith('#')) continue;
      if (m.to[1] === backChar) return yes(s, `${m.san} is a legal back-rank checkmate on ${m.to}.`, m.to, m.piece);
    }
    return NO;
  }),
  pdef('trapped-piece', 'Trapped piece', 'Tactical & Material', 'An attacked minor piece has no safe destination.', (_t, s) => {
    for (const p of s.snap.pieces.filter(p => 'nb'.includes(p.type))) {
      const enemy = opposite(p.color);
      if (getAttackers(s.snap, enemy, p.square).length === 0) continue;
      const dests = (s.snap.pieceAttacks.get(p.square) ?? []).filter(sq => s.chess.get(sq)?.color !== p.color);
      if (!dests.length || dests.every(sq => getAttackers(s.snap, enemy, sq).length > 0)) {
        return yes(s, `The ${PIECE_NAMES[p.type]} on ${p.square} is attacked and has no safe square.`, p.square, p.type);
      }
    }
    return NO;
  }),
  pdef('deflection-sacrifice', 'Deflecting sacrifice', 'Tactical & Material', 'A checking capture offers material while exposing another target.', (_t, s) => {
    const m = s.move;
    if (!m.captured || !m.san.includes('+') || !s.chess.isAttacked(m.to, s.chess.turn())) return NO;
    const reply = s.chess.moves({ verbose: true }).find(r => r.to === m.to && r.captured);
    if (reply && VALUES[m.piece] > VALUES[reply.piece]) {
      return yes(s, `${m.san} offers the ${PIECE_NAMES[m.piece]} on ${m.to} to force a defensive reply.`);
    }
    return NO;
  }),
  pdef('castling', 'King castling / evacuation', 'King Safety & Attack', 'The king castles into a less exposed position.', (_t, s) =>
    s.move.isKingsideCastle() || s.move.isQueensideCastle()
      ? yes(s, `${s.move.san} castles ${s.move.isKingsideCastle() ? 'kingside' : 'queenside'}, moving the king to ${s.move.to}.`)
      : NO
  ),
  pdef('castling-rights', 'Stripping castling rights', 'King Safety & Attack', "A capture removes an opponent's remaining castling right.", (_t, s) => {
    const before = s.before.fen().split(' ')[2];
    const after = s.chess.fen().split(' ')[2];
    const enemy = s.chess.turn();
    const lost = [...before].some(right => right !== '-' && (right === right.toUpperCase() ? 'w' : 'b') === enemy && !after.includes(right));
    return lost && s.move.captured === 'r'
      ? yes(s, `${s.move.san} removes the rook on ${s.move.to} and the opponent's castling rights.`)
      : NO;
  }),
  pdef('central-king', 'Central king exposure', 'King Safety & Attack', 'The enemy king remains in the center with fewer than two shielding pawns.', (t, s) => {
    const enemy = opposite(t.mover);
    const k = s.snap.kings[enemy]?.square;
    if (!k || !['d', 'e'].includes(k[0]) || ['1', '8'].includes(k[1]) || shield(s.chess, enemy).length >= 2) return NO;
    return yes(s, `After ${s.move.san}, the king on ${k} is exposed in the center with ${shield(s.chess, enemy).length} shielding pawns.`, k, 'k');
  }),
  pdef('king-ring', 'King-zone ring pressure', 'King Safety & Attack', 'At least three squares in the enemy king ring are attacked.', (t, s) => {
    const ring = s.snap.kingRing[opposite(t.mover)];
    const controlled = ring.filter(q => (s.snap.attackers[t.mover].get(q)?.length ?? 0) > 0);
    return controlled.length >= 3
      ? yes(s, `${s.move.san} contributes to control of ${controlled.slice(0, 4).join(', ')} around the enemy king.`, controlled[0])
      : NO;
  }),
  pdef('pawn-shield', 'Pawn shield preservation', 'King Safety & Attack', 'A castled king retains at least two pawns in its immediate shield.', (t, s) => {
    const k = s.snap.kings[t.mover]?.square;
    const p = shield(s.chess, t.mover);
    return k && ['g', 'c'].includes(k[0]) && p.length >= 2
      ? yes(s, `After ${s.move.san}, pawns on ${p.join(', ')} preserve the king's shelter on ${k}.`, p[0], 'p')
      : NO;
  }),
  pdef('shield-rupture', 'Pawn shield rupture', 'King Safety & Attack', 'The move removes or advances a pawn in a king shield.', (_t, s) => {
    const enemy = s.chess.turn();
    const before = shield(s.before, enemy);
    const after = shield(s.chess, enemy);
    const lost = before.find(q => !after.includes(q));
    return lost && (s.move.to === lost || s.move.from === lost)
      ? yes(s, `${s.move.san} breaks the pawn shield at ${lost}, exposing the king on ${s.snap.kings[enemy]?.square}.`, lost, 'p')
      : NO;
  }),
  pdef('check-sequence', 'Consecutive check sequence', 'King Safety & Attack', 'The attacking side gives check on two successive turns.', (t, s) => {
    const checks = t.states.filter(x => x.move.color === t.mover && x.move.san.includes('+'));
    return s.move.color === t.mover && s.move.san.includes('+') && checks.length >= 2
      ? yes(s, `${checks.map(x => x.move.san).join(' and ')} keep the opposing king on the defensive.`)
      : NO;
  }),
  pdef('king-escape', 'King to safety', 'King Safety & Attack', 'The king moves out of check to a square not attacked by the opponent.', (_t, s) =>
    s.move.piece === 'k' && s.before.isCheck() && !s.chess.isAttacked(s.move.to, s.chess.turn())
      ? yes(s, `${s.move.san} moves the king out of check to the protected square ${s.move.to}.`)
      : NO
  ),
  pdef('open-file', 'Open-file rook activation', 'Piece Activity', 'A rook occupies a file containing no pawns.', (t, s) => {
    const open = s.snap.byColor[t.mover].find(
      p => p.type === 'r' && p.square[0] === s.move.to[0] && s.snap.pawnsByFile.w[p.x].length === 0 && s.snap.pawnsByFile.b[p.x].length === 0
    );
    return open && (s.move.to === open.square || s.move.piece === 'p')
      ? yes(s, `${s.move.san} activates the rook on ${open.square} along the open ${open.square[0]}-file.`, open.square, 'r')
      : NO;
  }),
  pdef('semi-open-file', 'Semi-open file rook', 'Piece Activity', 'A rook occupies a file clear of friendly pawns but containing an enemy pawn.', (t, s) => {
    const enemy = opposite(t.mover);
    const r = s.snap.byColor[t.mover].find(
      p => p.type === 'r' && s.snap.pawnsByFile[t.mover][p.x].length === 0 && s.snap.pawnsByFile[enemy][p.x].length > 0
    );
    return r && s.move.piece === 'r' && s.move.to === r.square
      ? yes(s, `${s.move.san} puts the rook on the semi-open ${r.square[0]}-file at ${r.square}.`, r.square, 'r')
      : NO;
  }),
  pdef('seventh-rank', '7th-rank rook invasion', 'Piece Activity', 'A rook reaches the enemy seventh rank (second rank for Black).', (t, s) =>
    s.move.piece === 'r' && s.move.to[1] === (t.mover === 'w' ? '7' : '2')
      ? yes(s, `${s.move.san} invades the seventh rank with the rook on ${s.move.to}.`)
      : NO
  ),
  pdef('bishop-pair', 'Bishop pair retention', 'Piece Activity', 'Both bishops remain available for complementary diagonal play.', (t, s) => {
    const bishops = s.snap.byColor[t.mover].filter(p => p.type === 'b');
    return bishops.length === 2
      ? yes(s, `${s.move.san} retains both bishops, preserving coverage of both diagonal colors.`, bishops[0].square, 'b')
      : NO;
  }),
  pdef('knight-outpost', 'Knight outpost occupation', 'Piece Activity', 'A knight occupies the fourth–sixth rank, supported by a pawn and immune to enemy pawn attacks.', (t, s) => {
    const m = s.move;
    if (m.piece !== 'n' || Number(m.to[1]) < (t.mover === 'w' ? 4 : 3) || Number(m.to[1]) > (t.mover === 'w' ? 6 : 5)) return NO;
    const [x, y] = coords(m.to);
    const dir = t.mover === 'w' ? 1 : -1;
    const support = [squareOf(x - 1, y - dir), squareOf(x + 1, y - dir)].some(
      q => q && s.chess.get(q)?.type === 'p' && s.chess.get(q)?.color === t.mover
    );
    const safe = !s.snap.byColor[opposite(t.mover)].some(p => p.type === 'p' && Math.abs(p.x - x) === 1 && (p.y - y) * dir > 0);
    return support && safe ? yes(s, `${m.san} establishes a pawn-supported knight outpost on ${m.to}, safe from enemy pawns.`) : NO;
  }),
  pdef('development', 'Central development tempo', 'Piece Activity', 'A back-rank minor piece develops toward the center.', (_t, s) =>
    'nb'.includes(s.move.piece) && s.move.from[1] === (s.move.color === 'w' ? '1' : '8') && ['c', 'd', 'e', 'f'].includes(s.move.to[0])
      ? yes(s, `${s.move.san} develops the ${PIECE_NAMES[s.move.piece]} from ${s.move.from} to ${s.move.to}.`)
      : NO
  ),
  pdef('rim-avoidance', 'Avoiding offside rim pieces', 'Piece Activity', 'A knight leaves the edge for a more influential square.', (_t, s) =>
    s.move.piece === 'n' && ['a', 'h'].includes(s.move.from[0]) && !['a', 'h'].includes(s.move.to[0])
      ? yes(s, `${s.move.san} brings the knight off the rim from ${s.move.from} to ${s.move.to}.`)
      : NO
  ),
  pdef('rook-lift', 'Rook lift activation', 'Piece Activity', 'A rook leaves its starting rank to activate along a new rank.', (_t, s) =>
    s.move.piece === 'r' && s.move.from[1] === (s.move.color === 'w' ? '1' : '8')
      ? yes(s, `${s.move.san} lifts the rook to ${s.move.to}, increasing its horizontal reach.`)
      : NO
  ),
  pdef('central-control', 'Central square control', 'Center & Space', 'The moving side controls at least three of d4, e4, d5, and e5.', (t, s) => {
    const center = (['d4', 'e4', 'd5', 'e5'] as Square[]).filter(q => (s.snap.attackers[t.mover].get(q)?.length ?? 0) > 0);
    return center.length >= 3
      ? yes(
          s,
          `After ${s.move.san}, ${t.mover === 'w' ? 'White' : 'Black'} controls ${center.join(', ')} in the center.`,
          center.includes(s.move.to as Square) ? s.move.to : center[0]
        )
      : NO;
  }),
  pdef('central-break', 'Timely central pawn break', 'Center & Space', 'A c-, d-, or e-pawn challenges the center by a capture or two-square advance.', (_t, s) =>
    s.move.piece === 'p' &&
    ['c', 'd', 'e'].includes(s.move.from[0]) &&
    (s.move.isBigPawn() || !!s.move.captured) &&
    ['c', 'd', 'e', 'f'].includes(s.move.to[0])
      ? yes(s, `${s.move.san} challenges the center from ${s.move.from} to ${s.move.to}.`)
      : NO
  ),
  pdef('battery', 'Queen–bishop battery', 'Center & Space', 'Queen and bishop align on an open diagonal toward the enemy king or center.', (t, s) => {
    const enemyKing = s.snap.kings[opposite(t.mover)]?.square;
    for (const q of s.snap.byColor[t.mover].filter(p => p.type === 'q')) {
      for (const b of s.snap.byColor[t.mover].filter(p => p.type === 'b')) {
        const dx = Math.sign(b.x - q.x);
        const dy = Math.sign(b.y - q.y);
        if (Math.abs(b.x - q.x) !== Math.abs(b.y - q.y) || !dx) continue;
        const ray = rays(s.chess, q.square, 'q', [[dx, dy]]);
        if (ray.includes(b.square) && ray.some(sq => sq === enemyKing || ['d4', 'e4', 'd5', 'e5'].includes(sq))) {
          return yes(s, `The queen on ${q.square} and bishop on ${b.square} form a diagonal battery after ${s.move.san}.`, b.square, 'b');
        }
      }
    }
    return NO;
  }),
  pdef('space-advantage', 'Space advantage in enemy half', 'Center & Space', 'The moving side has at least three more pawn-controlled squares in the enemy half.', (t, s) => {
    const controlled = (color: Color) =>
      new Set(
        s.snap.byColor[color]
          .filter(p => p.type === 'p')
          .flatMap(p => s.snap.pieceAttacks.get(p.square) ?? [])
          .filter(q => (color === 'w' ? Number(q[1]) >= 5 : Number(q[1]) <= 4))
      ).size;
    const own = controlled(t.mover);
    const other = controlled(opposite(t.mover));
    return own - other >= 3
      ? yes(s, `After ${s.move.san}, ${own} enemy-half squares are pawn-controlled, compared with ${other} for the opponent.`, s.move.to, 'p')
      : NO;
  }),
  pdef('central-outpost', 'Protected central outpost', 'Center & Space', 'A minor piece occupies a pawn-protected central square.', (t, s) => {
    const m = s.move;
    if (!'nb'.includes(m.piece) || !['d4', 'e4', 'd5', 'e5'].includes(m.to)) return NO;
    const [x, y] = coords(m.to);
    const dir = t.mover === 'w' ? 1 : -1;
    return [squareOf(x - 1, y - dir), squareOf(x + 1, y - dir)].some(
      q => q && s.chess.get(q)?.type === 'p' && s.chess.get(q)?.color === t.mover
    )
      ? yes(s, `${m.san} anchors the ${PIECE_NAMES[m.piece]} on ${m.to} with pawn support.`)
      : NO;
  }),
  pdef('passed-pawn', 'Passed pawn creation', 'Pawn Structure', 'A pawn has no opposing pawn ahead on its own or adjacent files.', (t, s) => {
    const created = s.snap.passedPawns[t.mover].filter(p => !isPassed(s.before, p));
    return created.length
      ? yes(
          s,
          `${s.move.san} creates a passed pawn on ${created[0].square}; no enemy pawn can block or attack its path from an adjacent file.`,
          created[0].square,
          'p'
        )
      : NO;
  }),
  pdef('passed-advance', 'Passed pawn advance', 'Pawn Structure', 'An existing passed pawn moves closer to promotion.', (t, s) =>
    s.move.piece === 'p' &&
    isPassed(s.before, { square: s.move.from, color: s.move.color, type: 'p' }) &&
    (t.mover === 'w' ? Number(s.move.to[1]) > Number(s.move.from[1]) : Number(s.move.to[1]) < Number(s.move.from[1]))
      ? yes(s, `${s.move.san} advances the passed pawn to ${s.move.to}.`)
      : NO
  ),
  pdef('isolated-pawns', 'Inflicting isolated pawns', 'Pawn Structure', 'The move leaves an enemy pawn without a friendly pawn on an adjacent file.', (t, s) => {
    const enemy = opposite(t.mover);
    const prevIsolated = new Set(s.beforeSnap.isolatedPawns[enemy].map(p => p.square));
    const fresh = s.snap.isolatedPawns[enemy].find(p => !prevIsolated.has(p.square));
    return fresh
      ? yes(s, `${s.move.san} leaves the pawn on ${fresh.square} isolated, with no friendly pawn on an adjacent file.`, fresh.square, 'p')
      : NO;
  }),
  pdef('doubled-pawns', 'Inflicting doubled pawns', 'Pawn Structure', 'A capture or exchange leaves enemy pawns doubled on the same file.', (t, s) => {
    const enemy = opposite(t.mover);
    const fresh = s.snap.doubledPawns[enemy].find(
      p => s.snap.pawnsByFile[enemy][p.x].length > s.beforeSnap.pawnsByFile[enemy][p.x].length
    );
    return fresh
      ? yes(s, `${s.move.san} leaves opposing pawns doubled on the ${fresh.square[0]}-file.`, fresh.square, 'p')
      : NO;
  }),
  pdef('pawn-chain', 'Pawn chain integrity', 'Pawn Structure', 'At least two friendly pawns form a diagonal protective chain.', (t, s) => {
    const pawns = s.snap.byColor[t.mover].filter(p => p.type === 'p');
    const dir = t.mover === 'w' ? 1 : -1;
    for (const p of pawns) {
      for (const dx of [-1, 1]) {
        const sq = squareOf(p.x + dx, p.y + dir);
        if (sq && s.snap.grid[p.x + dx][p.y + dir]?.type === 'p' && s.snap.grid[p.x + dx][p.y + dir]?.color === t.mover) {
          return yes(s, `After ${s.move.san}, the pawn on ${p.square} protects ${sq}, maintaining a pawn chain.`, p.square, 'p');
        }
      }
    }
    return NO;
  }),
  pdef('promotion-threat', 'Promotion threat', 'Pawn Structure', 'A legal move promotes a pawn, or a passed pawn reaches its seventh rank.', (t, s) => {
    if (s.move.color !== t.mover) return NO;
    if (s.move.promotion) return yes(s, `${s.move.san} promotes on ${s.move.to}.`, s.move.to, 'p');
    const rank = t.mover === 'w' ? '7' : '2';
    return s.move.piece === 'p' && s.move.to[1] === rank && isPassed(s.chess, { square: s.move.to, color: s.move.color, type: 'p' })
      ? yes(s, `${s.move.san} places a passed pawn on ${s.move.to}, one step from promotion.`, s.move.to, 'p')
      : NO;
  }),
  pdef('defender-removal', 'Eliminating a key defender', 'Exchanges & Defense', 'A capture removes a piece that was defending an attacked target or the king ring.', (_t, s) => {
    const m = s.move;
    if (!m.captured || m.captured === 'p') return NO;
    const victimColor = opposite(m.color);
    const ring = s.beforeSnap.kingRing[victimColor];
    const targets = (s.beforeSnap.pieceAttacks.get(m.to) ?? []).filter(q => {
      const p = s.before.get(q);
      return p?.color === victimColor && (ring.includes(q) || VALUES[p.type] >= 300) && s.before.isAttacked(q, m.color);
    });
    return targets.length
      ? yes(s, `${m.san} removes the ${PIECE_NAMES[m.captured]} that was defending ${targets[0]} from ${m.to}.`)
      : NO;
  }),
  pdef('simplification', 'Favorable endgame simplification', 'Exchanges & Defense', 'A significant exchange reduces material when the moving side is ahead.', (t, s) => {
    const diff = s.beforeSnap.material[t.mover] - s.beforeSnap.material[opposite(t.mover)];
    return !!s.move.captured && VALUES[s.move.captured] >= 300 && diff >= 100 && s.snap.material[t.mover] < 3000
      ? yes(s, `${s.move.san} simplifies with a ${Math.round((diff / 100) * 10) / 10}-pawn material advantage.`, s.move.to)
      : NO;
  }),
  pdef('queen-retention', 'Avoiding premature queen trade', 'Exchanges & Defense', 'Both queens remain on the board while the kings are still in the middlegame.', (t, s) => {
    const ourQ = s.snap.byColor[t.mover].find(p => p.type === 'q');
    const oppQ = s.snap.byColor[opposite(t.mover)].find(p => p.type === 'q');
    return s.move.piece !== 'q' && ourQ && oppQ && s.snap.material[t.mover] > 2500
      ? yes(s, `${s.move.san} keeps the queens on the board, retaining dynamic attacking possibilities.`, ourQ.square, 'q')
      : NO;
  }),
  pdef('material-parity', 'Preserving material parity', 'Exchanges & Defense', 'The moving side retains at least material equality.', (t, s) => {
    const enemy = opposite(t.mover);
    const diff = s.snap.material[t.mover] - s.snap.material[enemy];
    const old = s.beforeSnap.material[t.mover] - s.beforeSnap.material[enemy];
    return diff >= 0 && old >= 0
      ? yes(
          s,
          `After ${s.move.san}, ${t.mover === 'w' ? 'White' : 'Black'} retains ${diff === 0 ? 'material equality' : `a ${Math.round((diff / 100) * 10) / 10}-pawn material advantage`}.`,
          s.move.to
        )
      : NO;
  }),
  pdef('defensive-resource', 'Defensive check response', 'Exchanges & Defense', 'A legal response resolves check without leaving the king attacked.', (_t, s) =>
    s.before.isCheck() && !s.chess.isCheck()
      ? yes(s, `${s.move.san} answers the check on ${s.beforeSnap.kings[s.move.color]?.square}.`, s.move.to)
      : NO
  ),
  pdef('favorable-trade', 'Favorable piece exchange', 'Exchanges & Defense', 'A capture wins at least as much material as the value of the capturing piece.', (_t, s) => {
    const m = s.move;
    if (!m.captured || VALUES[m.captured] < VALUES[m.piece]) return NO;
    const defenders = s.chess.isAttacked(m.to, s.chess.turn());
    return !defenders || VALUES[m.captured] >= VALUES[m.piece]
      ? yes(
          s,
          `${m.san} captures the ${PIECE_NAMES[m.captured]} on ${m.to} with the ${PIECE_NAMES[m.piece]}${defenders ? '; a recapture is available' : ''}.`
        )
      : NO;
  }),
];

/** Complete unified executable motif basis: 43 core + 57 ported BinProp + 21 extension predicates. */
export const MOTIF_BASIS: Predicate[] = [...CORE_MOTIF_BASIS, ...BINPROP_PORTED_MOTIFS, ...EXTENSION_MOTIFS];

export function trajectory(fen: string, line: string[], length: number): BoardTrajectory {
  const root = new Chess(fen);
  const mover = root.turn();
  const played = playLine(fen, line, length);
  const before = new Chess(fen);
  let prevSnap = buildSnapshot(before);
  const states: BoardState[] = played.moves.map((move, i) => {
    const beforeClone = new Chess(before.fen());
    const afterClone = new Chess(played.fens[i]);
    const nextSnap = buildSnapshot(afterClone);
    const state: BoardState = {
      before: beforeClone,
      chess: afterClone,
      beforeSnap: prevSnap,
      snap: nextSnap,
      move,
      mover,
      ply: i + 1,
    };
    before.move(move.san);
    prevSnap = nextSnap;
    return state;
  });
  return { root, mover, states };
}

export function supportScores(t: BoardTrajectory, predicate: Predicate, decay = 0.24): { support: number; evidence?: Evidence } {
  let activeWeight = 0;
  let totalWeight = 0;
  let evidence: Evidence | undefined;
  t.states.forEach((state, i) => {
    const weight = Math.exp(-decay * i);
    totalWeight += weight;
    const activation = predicate.test(t, state);
    if (activation.active) {
      activeWeight += weight;
      evidence ??= activation.evidence;
    }
  });
  return { support: totalWeight ? activeWeight / totalWeight : 0, evidence };
}

export function fitScore(posSupport: number, negSupport: number): number {
  return Math.max(0, posSupport - negSupport) * (0.35 + 0.65 * posSupport);
}

/**
 * A weaker engine line from the same root that an emergent motif must also be absent from.
 * `deficit` is the win% the rival gives up relative to the positive line.
 */
export interface EmergentRival {
  trajectory: BoardTrajectory;
  deficit: number;
}

export interface EmergentOptions {
  /** A rival at least this much worse (win%) VETOES any motif that activates in it. */
  vetoDeficit?: number;
  /** Rivals closer than this to the positive line are treated as equally good and ignored. */
  minDeficit?: number;
  /** Maximum number of emergent motifs kept. */
  maxCount?: number;
  /** Drop motifs scoring below this fraction of the strongest one. */
  relativeCutoff?: number;
  /** Maximum motifs kept from one family. */
  maxPerFamily?: number;
}

/**
 * Defaults for the emergent pass. These are the knobs to turn if the lists feel too tight (raise
 * `vetoDeficit`, lower `relativeCutoff`) or too loose (the opposite).
 *   - vetoDeficit 10: only a clearly bad line (a mistake or worse) rules a motif out by also showing it;
 *   - minDeficit 3: lines within 3 win% of the best are treated as equally good and ignored;
 *   - maxCount 2: at most two emergent motifs per position.
 */
export const DEFAULT_EMERGENT_OPTIONS: Required<EmergentOptions> = {
  vetoDeficit: 10,
  minDeficit: 3,
  maxCount: 2,
  relativeCutoff: 0.15,
  maxPerFamily: 2,
};

/** Weight of the primary negative (the played / explicitly compared line) in the isolation share. */
const PRIMARY_RIVAL_WEIGHT = 10;
const RIVAL_WEIGHT_MIN = 1;
const RIVAL_WEIGHT_MAX = 15;

/**
 * Turn MultiPV lines from one root position into rivals for the emergent scorer.
 * `skipFirstMoves` lists first moves that must not be used as rivals (the positive line's own
 * first move and the primary negative's first move, which are already compared directly).
 */
export function rivalsFromEngineLines(
  fen: string,
  lines: readonly { pv: string[]; moverWin: number }[],
  positiveWin: number,
  skipFirstMoves: Iterable<string>,
  pvLength: number
): EmergentRival[] {
  const skip = new Set(skipFirstMoves);
  const rivals: EmergentRival[] = [];
  for (const line of lines) {
    const first = line.pv[0];
    if (!first || skip.has(first)) continue;
    const played = playLine(fen, line.pv, pvLength);
    if (!played.uci.length) continue;
    skip.add(first);
    rivals.push({
      trajectory: trajectory(fen, played.uci, pvLength),
      deficit: Math.max(0, positiveWin - line.moverWin),
    });
  }
  return rivals;
}

/**
 * Find concepts that emerge only after the first move of the positive continuation, and isolate
 * the ones that are genuinely distinctive of it.
 *
 * Candidate gate (unchanged): the motif first activates at ply 2+ of the positive line and never
 * activates anywhere in the primary negative line.
 *
 * Isolation against other sub-optimal lines (new): the same motif is then tested against every
 * additional rival line (typically the other MultiPV alternatives from the same root).
 *   - rivals closer than `minDeficit` win% to the positive line are equally good: ignored, because
 *     they may legitimately share the idea;
 *   - a rival at least `vetoDeficit` worse that shows the motif vetoes it: the motif cannot be what
 *     makes the best line better, because a clearly worse line has it too;
 *   - a mildly worse rival that shows the motif only discounts the score, in proportion to its
 *     deficit relative to the total deficit weight of all rivals checked.
 *
 * Survivors are ranked by `fit * isolation`, then pruned with a relative cutoff, a family cap and
 * witness de-duplication so only the highest-signal motifs remain and the rest are discarded.
 */
export function scoreEmergentMotifs(
  positive: BoardTrajectory,
  negative: BoardTrajectory,
  filter: BasisFilter = 'all',
  excludedIds: ReadonlySet<string> = new Set<string>(),
  rivals: readonly EmergentRival[] = [],
  opts: EmergentOptions = {}
): MotifScore[] {
  const { maxCount, relativeCutoff, maxPerFamily } = { ...DEFAULT_EMERGENT_OPTIONS, ...opts };
  const ranked = rankEmergentCandidates(positive, negative, filter, excludedIds, rivals, opts);
  // No absolute fit floor: a one-off activation at ply 5+ is expected to score modestly. Pruning
  // is relative to the strongest isolated motif, so weaker echoes of it are discarded.
  return selectRelevantMotifs(ranked, maxCount, { minSecondaryFit: 0, relativeCutoff, maxPerFamily });
}

/**
 * Every motif that passes the emergence gate and the isolation tests, ranked by signal but NOT yet
 * pruned. `scoreEmergentMotifs` applies the display pruning; this is exposed so that detection and
 * pruning can be reasoned about (and tested) separately.
 */
export function rankEmergentCandidates(
  positive: BoardTrajectory,
  negative: BoardTrajectory,
  filter: BasisFilter = 'all',
  excludedIds: ReadonlySet<string> = new Set<string>(),
  rivals: readonly EmergentRival[] = [],
  opts: EmergentOptions = {}
): MotifScore[] {
  const { vetoDeficit, minDeficit } = { ...DEFAULT_EMERGENT_OPTIONS, ...opts };
  const weightOf = (deficit: number) => Math.min(RIVAL_WEIGHT_MAX, Math.max(RIVAL_WEIGHT_MIN, deficit));
  const extra = rivals.filter(r => r.deficit >= minDeficit && r.trajectory.states.length > 0);
  const totalWeight = PRIMARY_RIVAL_WEIGHT + extra.reduce((sum, r) => sum + weightOf(r.deficit), 0);
  const ranked: MotifScore[] = [];

  for (const predicate of MOTIF_BASIS) {
    if (!allowedFamily(predicate.family, filter) || excludedIds.has(predicate.id)) continue;

    let firstPositive: { evidence?: Evidence; index: number } | undefined;
    for (let i = 0; i < positive.states.length; i++) {
      const activation = predicate.test(positive, positive.states[i]);
      if (activation.active) {
        firstPositive = { evidence: activation.evidence, index: i };
        break;
      }
    }

    // Ply 1 activations are ordinary/initial motifs, not newly developed ideas.
    if (!firstPositive || firstPositive.index === 0 || !firstPositive.evidence) continue;

    // Require the concept to remain absent from the entire primary competing continuation.
    if (negative.states.some(state => predicate.test(negative, state).active)) continue;

    // Isolation against the other sub-optimal lines (checked lazily: only for surviving candidates).
    let vetoed = false;
    let presentWeight = 0;
    for (const rival of extra) {
      if (!rival.trajectory.states.some(state => predicate.test(rival.trajectory, state).active)) continue;
      if (rival.deficit >= vetoDeficit) {
        vetoed = true;
        break;
      }
      presentWeight += weightOf(rival.deficit);
    }
    if (vetoed) continue;
    const isolation = 1 - presentWeight / totalWeight;

    const pos = supportScores(positive, predicate);
    const neg = supportScores(negative, predicate);
    ranked.push({
      id: predicate.id,
      label: predicate.label,
      family: predicate.family,
      fit: fitScore(pos.support, neg.support) * isolation,
      posSupport: pos.support,
      negSupport: neg.support,
      evidence: firstPositive.evidence,
      description: firstPositive.evidence.detail,
      sourceLibrary: predicate.sourceLibrary,
      binpropDelta: predicate.binpropDelta,
      isolation,
      rivalsChecked: 1 + extra.length,
    });
  }

  ranked.sort((a, b) => {
    if (Math.abs(b.fit - a.fit) > 1e-6) return b.fit - a.fit;
    // Equal signal: the idea that arrives sooner is the more relevant one.
    if (a.evidence.ply !== b.evidence.ply) return a.evidence.ply - b.evidence.ply;
    const da = a.binpropDelta ?? 0;
    const db = b.binpropDelta ?? 0;
    if (Math.abs(db - da) > 1e-6) return db - da;
    return a.id.localeCompare(b.id);
  });

  return ranked;
}

/** Optional extras for the scorers that also produce emergent motifs. */
export interface ScoreOptions {
  /** Additional weaker lines the emergent motifs must be isolated against. */
  rivals?: readonly EmergentRival[];
  /** Set to false when the caller ignores `emergentMotifs`, to skip that (costly) pass entirely. */
  emergent?: boolean;
  /** Tuning for the emergent pass (veto/ignore thresholds, how many motifs are kept). */
  emergentOptions?: EmergentOptions;
}

export function allowedFamily(family: Family, filter: BasisFilter): boolean {
  if (filter === 'all') return true;
  const tactical = family === 'Tactical & Material' || family === 'King Safety & Attack';
  return filter === 'tactical' ? tactical : !tactical;
}

/**
 * The punishment lens.
 *
 * When diagnosing why a move was bad, only predicates that describe *piece safety and
 * material exchange* are eligible, because those are the mechanisms by which mistakes are
 * actually punished. Positional consequences of a lost piece (extra space, infiltration,
 * weak squares) explain what happened afterwards, not why the move was wrong, so they are
 * excluded from the punishment list.
 */
export const PUNISHMENT_LENS = new Set<string>([
  // Loss & tactical-flaw mechanisms: why a move is wrong.
  'hanging-capture',
  'double-attack',
  'deflection-sacrifice',
  'trapped-piece',
  'overloaded-defender',
  'defender-removal',
  'bp-king-only-defender',
  'bp-moved-piece-left-attacked',
  'bp-check-drives-king-from-post',
]);

/** Predicates representing an attacking move that must be executed by the OPPONENT to punish the mover. */
const OPPONENT_ACTION_PUNISHMENTS = new Set<string>([
  'hanging-capture',
  'double-attack',
  'deflection-sacrifice',
  'defender-removal',
  'bp-check-drives-king-from-post',
]);

/** Evaluate punishment support specifically against `blunderer` (opponent strikes OR blunderer's own vulnerable pieces). */
function punishmentSupport(
  t: BoardTrajectory,
  predicate: Predicate,
  blunderer: Color,
  decay = 0.24
): { support: number; evidence?: Evidence } {
  let activeWeight = 0;
  let totalWeight = 0;
  let evidence: Evidence | undefined;
  const isOppAction = OPPONENT_ACTION_PUNISHMENTS.has(predicate.id);

  t.states.forEach((state, i) => {
    const weight = Math.exp(-decay * i);
    totalWeight += weight;
    if (isOppAction && state.move.color === blunderer) return;
    if (predicate.id === 'bp-moved-piece-left-attacked' && state.move.color !== blunderer) return;

    const activation = predicate.test(t, state);
    if (!activation.active || !activation.evidence) return;

    // For static vulnerability predicates (king-only defender, trapped, overloaded), the victim must belong to blunderer.
    if (!isOppAction && predicate.id !== 'bp-moved-piece-left-attacked') {
      const victim = state.chess.get(activation.evidence.square);
      if (!victim || victim.color !== blunderer) return;
    }

    activeWeight += weight;
    evidence ??= activation.evidence;
  });

  return { support: totalWeight ? activeWeight / totalWeight : 0, evidence };
}

/**
 * Dual-direction scoring.
 *
 * `motifs` explains why the POSITIVE trajectory is better (forward separation).
 * `punishmentMotifs` explains why the NEGATIVE trajectory is wrong (inverse separation),
 * scoped strictly to opponent tactical strikes or the mover's own exposed pieces.
 */
export function scoreMotifsWithPunishment(
  positive: BoardTrajectory,
  negative: BoardTrajectory,
  filter: BasisFilter = 'all',
  scoreOpts: ScoreOptions = {}
): {
  motifs: MotifScore[];
  punishmentMotifs: MotifScore[];
  candidateCount: number;
  punishmentCandidateCount: number;
  emergentMotifs: MotifScore[];
} {
  const motifs: MotifScore[] = [];
  const punishmentMotifs: MotifScore[] = [];
  const blunderer = negative.mover;

  for (const predicate of MOTIF_BASIS) {
    if (!allowedFamily(predicate.family, filter)) continue;
    const pos = supportScores(positive, predicate);
    const neg = supportScores(negative, predicate);
    const fit = fitScore(pos.support, neg.support);
    if (pos.evidence && fit >= 0.06) {
      motifs.push({
        id: predicate.id,
        label: predicate.label,
        family: predicate.family,
        fit,
        posSupport: pos.support,
        negSupport: neg.support,
        evidence: pos.evidence,
        description: pos.evidence.detail,
        sourceLibrary: predicate.sourceLibrary,
        binpropDelta: predicate.binpropDelta,
      });
    }
    if (!PUNISHMENT_LENS.has(predicate.id)) continue;
    const pPos = punishmentSupport(positive, predicate, blunderer);
    const pNeg = punishmentSupport(negative, predicate, blunderer);
    const punishFit = Math.max(0, pNeg.support - pPos.support) * (0.35 + 0.65 * pNeg.support);
    if (pNeg.evidence && punishFit >= 0.06) {
      punishmentMotifs.push({
        id: predicate.id,
        label: predicate.label,
        family: predicate.family,
        fit: punishFit,
        posSupport: pPos.support,
        negSupport: pNeg.support,
        evidence: pNeg.evidence,
        description: pNeg.evidence.detail,
        sourceLibrary: predicate.sourceLibrary,
        binpropDelta: predicate.binpropDelta,
      });
    }
  }
  const byFit = (a: MotifScore, b: MotifScore) => {
    if (Math.abs(b.fit - a.fit) > 1e-6) return b.fit - a.fit;
    const da = a.binpropDelta ?? 0;
    const db = b.binpropDelta ?? 0;
    if (Math.abs(db - da) > 1e-6) return db - da;
    return a.id.localeCompare(b.id);
  };
  motifs.sort(byFit);
  punishmentMotifs.sort(byFit);
  const selectedMotifs = selectRelevantMotifs(motifs, 3, {
    minSecondaryFit: 0.08,
    relativeCutoff: 0.32,
    maxPerFamily: 2,
  });
  return {
    motifs: selectedMotifs,
    punishmentMotifs: selectRelevantMotifs(punishmentMotifs, 3, {
      minSecondaryFit: 0.06,
      relativeCutoff: 0.15,
      maxPerFamily: 2,
      dedupeBySquareOnly: true,
    }),
    candidateCount: motifs.length,
    punishmentCandidateCount: punishmentMotifs.length,
    emergentMotifs:
      scoreOpts.emergent === false
        ? []
        : scoreEmergentMotifs(positive, negative, filter, new Set(selectedMotifs.map(m => m.id)), scoreOpts.rivals, scoreOpts.emergentOptions),
  };
}

/**
 * Relevance filter to keep annotations crisp and non-redundant:
 * 1. Top-K cap (default 3, matching BinProp's top-3 display budget).
 * 2. Relative drop-off cutoff: prunes weak tail motifs far below the leading signal.
 * 3. Witness & family deduplication: avoids repeating two motifs about the exact same
 *    piece/square event (e.g., "Open-file rook activation" + "Rook lift" on the same f7 move).
 */
export function selectRelevantMotifs(
  ranked: MotifScore[],
  maxCount = 3,
  opts: {
    minSecondaryFit?: number;
    relativeCutoff?: number;
    maxPerFamily?: number;
    dedupeBySquareOnly?: boolean;
  } = {}
): MotifScore[] {
  if (!ranked.length) return [];
  const {
    minSecondaryFit = 0.08,
    relativeCutoff = 0.32,
    maxPerFamily = 2,
    dedupeBySquareOnly = false,
  } = opts;

  const topFit = ranked[0].fit;
  const floor = Math.max(minSecondaryFit, topFit * relativeCutoff);
  const selected: MotifScore[] = [];
  const familyCounts = new Map<Family, number>();
  const seenWitness = new Set<string>();

  for (const m of ranked) {
    if (selected.length >= maxCount) break;
    if (selected.length > 0 && m.fit < floor) continue;

    const famCount = familyCounts.get(m.family) ?? 0;
    if (selected.length > 0 && famCount >= maxPerFamily) continue;

    const witnessKey = dedupeBySquareOnly
      ? `${m.evidence.ply}:${m.evidence.square}`
      : `${m.family}:${m.evidence.ply}:${m.evidence.square}`;
    if (selected.length > 0 && seenWitness.has(witnessKey)) continue;

    selected.push(m);
    familyCounts.set(m.family, famCount + 1);
    seenWitness.add(witnessKey);
  }

  return selected;
}
