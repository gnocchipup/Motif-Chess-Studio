import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXTENSION_MOTIFS } from '../src/lib/analysis/extensionMotifs';
import { trajectory } from '../src/lib/analysis/motifs';

/** Mirror a FEN across ranks 1<->8 and swap White<->Black. */
function mirrorFen(fen: string): string {
  const [placement, turn, castling, ep, half, full] = fen.split(' ');
  const board = placement
    .split('/')
    .reverse()
    .map(row => [...row].map(ch => (ch >= 'a' && ch <= 'z' ? ch.toUpperCase() : ch >= 'A' && ch <= 'Z' ? ch.toLowerCase() : ch)).join(''))
    .join('/');
  const cast =
    castling === '-'
      ? '-'
      : [...castling]
          .map(ch => (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase()))
          .sort((a, b) => 'KQkq'.indexOf(a) - 'KQkq'.indexOf(b))
          .join('');
  return `${board} ${turn === 'w' ? 'b' : 'w'} ${cast} ${ep === '-' ? '-' : `${ep[0]}${9 - Number(ep[1])}`} ${half} ${full}`;
}
const mirrorUci = (u: string) => `${u[0]}${9 - Number(u[1])}${u[2]}${9 - Number(u[3])}${u[4] ?? ''}`;

/** One hand-built position + legal move per predicate; the property must hold after the move. */
const CASES: Record<string, [string, string]> = {
 'x-king-opposition':['8/8/8/4k3/8/3K4/4P3/8 w - - 0 1','d3e3'],
 'x-king-escorts-passer':['8/8/8/3PK3/8/8/8/6k1 w - - 0 1','e5e6'],
 'x-zugzwang-squeeze':['k7/8/1K6/8/8/8/8/7R w - - 0 1','h1h7'],
 'x-exchange-up-conversion':['rn2k3/ppp5/8/8/8/8/PPP5/R2RK3 w - - 0 1','e1f2'],
 'x-avoid-simplification-behind':['rnbqkbnr/pppppppp/8/8/8/8/PP6/RNBQKBNR w KQkq - 0 1','b1c3'],
 'x-rook-cuts-off-king':['8/8/6k1/8/8/8/8/K4R2 w - - 0 1','a1b1'],
 'x-outside-passer':['8/5ppp/4k3/P7/8/4K3/5PPP/8 w - - 0 1','e3d3'],
 'x-connected-passers':['8/8/8/3PP3/8/8/8/K6k w - - 0 1','a1b1'],
 'x-minority-attack':['r1bq1rk1/ppp2ppp/2n2n2/3pp3/1P6/2N2N2/P2PPPPP/R1BQ1RK1 w - - 0 1','g1h1'],
 'x-pawn-breakthrough':['8/1pp5/8/PPP5/8/8/8/K6k w - - 0 1','a1b1'],
 'x-iqp-blockade':['r4rk1/pp3pp1/8/3p4/3N4/8/PP3PP1/R4RK1 w - - 0 1','g1h1'],
 'x-chain-base-attack':['6k1/8/4p3/3p1P2/8/8/8/6K1 w - - 0 1','g1f1'],
 'x-undouble-pawns':['4k3/8/8/8/1p6/2P5/2P5/4K3 w - - 0 1','c3b4'],
 'x-blockade-passer':['4k3/8/8/8/8/3p4/3N4/4K3 w - - 0 1','e1f1'],
 'x-pawn-roller':['4k3/8/8/2P5/1P6/8/8/4K3 w - - 0 1','e1d1'],
 'x-rook-behind-enemy-passer':['3R4/7k/8/8/8/3p4/8/4K3 w - - 0 1','e1f1'],
 'x-fianchetto-long-diagonal':['4k3/8/8/8/8/8/6B1/4K3 w - - 0 1','e1d1'],
 'x-good-bishop':['4k3/8/8/8/2B5/8/PPP5/4K3 w - - 0 1','e1d1'],
 'x-sixth-rank-knight':['4k3/8/4N3/3P4/8/8/8/4K3 w - - 0 1','e1d1'],
 'x-eliminate-bishop-pair':['4k3/8/8/3b4/8/2N5/8/2b1K3 w - - 0 1','c3d5'],
 'x-opposite-bishops-attack':['r4bk1/5ppp/8/8/2B5/8/5PPP/R4RK1 w - - 0 1','g1h1'],
};

const OPENING = trajectory('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', ['e2e4', 'e7e5', 'g1f3', 'b8c6'], 4);

test('every extension predicate has a case and unique id/label', () => {
  assert.equal(EXTENSION_MOTIFS.length, Object.keys(CASES).length);
  for (const p of EXTENSION_MOTIFS) assert.ok(CASES[p.id], `missing case for ${p.id}`);
  assert.equal(new Set(EXTENSION_MOTIFS.map(p => p.id)).size, EXTENSION_MOTIFS.length);
  assert.equal(new Set(EXTENSION_MOTIFS.map(p => p.label.toLowerCase())).size, EXTENSION_MOTIFS.length);
});

for (const p of EXTENSION_MOTIFS) {
  test(`${p.id}: fires on its target position, identically when colours are mirrored, and not in a plain opening`, () => {
    const [fen, uci] = CASES[p.id];
    const w = trajectory(fen, [uci], 4);
    const b = trajectory(mirrorFen(fen), [mirrorUci(uci)], 4);
    const aw = p.test(w, w.states[0]);
    assert.equal(aw.active, true, `${p.id} should fire`);
    assert.ok(aw.evidence?.detail, `${p.id} should give a board witness`);
    assert.equal(p.test(b, b.states[0]).active, true, `${p.id} should also fire for the mirrored colours`);
    assert.equal(OPENING.states.some(s => p.test(OPENING, s).active), false, `${p.id} must not fire in an opening`);
  });
}

test('extension predicates are colour-symmetric on a general middlegame/endgame corpus', () => {
  const corpus: Array<{ fen: string; line: string[] }> = [
    { fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4', line: ['e1g1', 'f8c5', 'c2c3'] },
    { fen: 'r3k2r/pp1nbppp/2p1pn2/3p4/2PP4/2N2NP1/PP2PPBP/R1BQ1RK1 w kq - 0 8', line: ['c4d5', 'e6d5', 'c1f4'] },
    { fen: '6k1/p1p2pp1/1p5p/3P4/2P5/4K3/PP4PP/3R4 w - - 0 28', line: ['e3d4', 'g8f8', 'd1e1'] },
    { fen: 'r2q1rk1/ppp2ppp/2n1bn2/3pp3/3PP3/2N2N2/PPP1BPPP/R1BQ1RK1 w - - 0 8', line: ['d4e5', 'f6e4', 'c3e4'] },
    { fen: '8/5pk1/6p1/R6p/8/6P1/5PKP/3r4 w - - 0 40', line: ['a5a7', 'd1d2', 'g2f3'] },
  ];
  for (const c of corpus) {
    const tW = trajectory(c.fen, c.line, 4);
    const tB = trajectory(mirrorFen(c.fen), c.line.map(mirrorUci), 4);
    for (const p of EXTENSION_MOTIFS) {
      for (let i = 0; i < tW.states.length; i++) {
        assert.equal(p.test(tW, tW.states[i]).active, p.test(tB, tB.states[i]).active, `asymmetry in ${p.id} ply ${i + 1} (${c.fen})`);
      }
    }
  }
});
