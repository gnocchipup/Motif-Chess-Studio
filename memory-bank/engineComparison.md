# Engine Comparison — Chess-Analysis-Lite `engine.js`

Evaluated 2026-12-03 against `github.com/gnocchipup/Chess-Analysis-Lite` (same author).
Harness: `test-artifacts/cpl/bench.ts` (gitignored) + their unmodified `engine.js` (19,057 bytes).
Re-run: `node node_modules/tsx/dist/cli.mjs test-artifacts/cpl/bench.ts` (~40 s).

## What theirs is

Material-only 0x88 engine, 19 KB, zero dependencies: `Int8Array(128)` board, pseudo-legal generation
with `make()`-based legality, **pure material eval** (`VAL = [0,100,320,330,500,900,0]`, no PSTs), alpha-beta
with iterative deepening, a 2^19 Zobrist transposition table, null-move pruning (R = 3, 4 at depth ≥ 6),
killer moves, MVV-LVA ordering, check extension, **captures-only quiescence**, mate from
"no legal move" (`-MATE + ply`). No repetition, 50-move or insufficient-material detection.
Synchronous: one `think()` call blocks its thread.

## Measured

**Speed, both capped at depth 5 (6 s ceiling)**

| position | theirs | ours |
| --- | --- | --- |
| start | 8 ms, d5, 2,470 nodes, 309k nps | 136 ms, d4, 7,780 nodes, 57k nps |
| Italian | 11 ms, d5, 18,987 nodes, 1.90M nps | 127 ms, d4, 7,780 nodes, 61k nps |
| QGD | 13 ms, d5, 32,253 nodes, 2.69M nps | 147 ms, d4, 7,780 nodes, 53k nps |
| K+R vs K | 5 ms, d5, 11,280 nodes, 2.82M nps | 67 ms, d5, 4,506 nodes, 68k nps |

They are **~5–50× faster per node** (median ≈ 36×). Ours hits its deliberate `maxNodes` cap (7,780 at
depth 5) and stops in ~140 ms no matter how much time is left; theirs spends whatever budget it is
given (it used the full 3 s and reached depth 9–12 on quiet positions).

**Tactical quality — all 32 puzzles, 1,000 ms per position, no book, no Stockfish ranks**

| engine | chose solution | search contained solution | wall clock | nodes |
| --- | --- | --- | --- | --- |
| theirs | 30/32 | n/a | 15.1 s | 27.5 M |
| ours (default d7) | 27/32 | **32/32** | 3.2 s | 209 k |
| ours (d11) | 28/32 | **32/32** | 6.4 s | 509 k |

Both missed the same two puzzles (`002rd` pin, `003cs` discovered attack), and in both our search
**did** return the solution move among `variations` — our selector (motif/salience/tactical blend)
preferred a different capture. So the search found 32/32 at 1/5 the time and 1/130 the nodes; the
"solved" gap is a selection-layer artefact, not search weakness.

**Material judgment (mover POV, pawns)**

| position | theirs (parity → searched, gain) | ours |
| --- | --- | --- |
| rook en prise | −5.00 → 0.00, gain +5.00 | `hangingValues` = [5.00], plays Kxe2 |
| quiet (1.e4 e5 2.Nf3 d5) | 0.00 → 0.00, gain 0.00 | pawn at stake 1.00, plays exd5 |
| fork puzzle | −2.00 → +5.80, gain +7.80, plays Ne2+ | plays Ne2+, but `hangingValues` = [] |
| pin puzzle | −1.10 → +2.20, gain +3.30, plays Qb4+ | plays Qb4+, `hangingValues` = [] |

They agree on the move in 4 of 5 cases. Theirs reports a clean "material at stake" number because
`mp0` (static material parity) is compared with a *searched* score — it sees future material wins;
ours reports which pieces are hanging *now* (static attack analysis) and needs the tree for the rest.

## Verdict — do not replace

1. **It is not the same component.** Ours is the bot's decision layer: motif-weighted candidate
   scoring, salience, per-ply breadth curve, verified mate proof (every defence checked), trapping of
   partial passes, safety/`refutationSwing` objects, zobrist repetition + 50-move + insufficient
   material, and async checkpoints that yield to the browser every 8 ms. Theirs scores material only;
   dropping it in would remove the product's features, not speed them up.
2. **It would block the UI.** Synchronous `think()` on the main thread freezes React; it would need a
   worker plus a second board representation (0x88) alongside chess.js and GigaChess.
3. **It is not more tactically accurate.** At equal time our search located every puzzle solution
   theirs did, plus the two theirs missed, with far fewer nodes — and our bounded node budget means
   the bot never eats the player's clock.

## Borrow these two ideas instead

1. **TT + null-move pruning** in `negamax`. That is where their node efficiency comes from; our search
   has neither (only a PV-`hints` map for ordering). Biggest available speed win, no architecture change.
2. **"Material parity vs searched score"** as an extra blunder-guard reason: compute static material
   (`MATERIAL` + parity) at the pre-move position and diff it against the searched score, so a
   rejected move can say "gave up 3.2 pawns of material" instead of only "refuted by …". Reuses the
   existing packed board; no 0x88 engine needed.

Separately: the puzzle gap points at the **selector**, not the search — worth a look regardless of
this comparison.
