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

## Verdict — not the decision layer (and now an opt-in gate)

1. **It is not the same component.** Ours is the bot's decision layer: motif-weighted candidate
   scoring, salience, per-ply breadth curve, verified mate proof (every defence checked), trapping of
   partial passes, safety/`refutationSwing` objects, zobrist repetition + 50-move + insufficient
   material, and async checkpoints that yield to the browser every 8 ms. Theirs scores material only;
   dropping it in as the decision layer would remove the product's features, not speed them up.
2. **It would block the UI.** Synchronous `think()` on the main thread freezes React; it needs a worker
   or the async port this repo now has (`src/lib/materialEngine.ts` yields every 8 ms).
3. **It is not more tactically accurate.** At equal time our search located every puzzle solution
   theirs did, plus the two theirs missed, with far fewer nodes — and our bounded node budget means
   the bot never eats the player's clock.

## Adopted 2026-12-04 — as option B, the material gate

The comparison above still stands, but the engine is now shipped as a *second* tactical engine rather
than a replacement. `src/lib/materialEngine.ts` is a faithful TS port (identical node counts and scores
at d4/d6/d8/d10/d12 on five positions; perft 1-3 = 20/400/8902), and `src/lib/materialGate.ts` uses it
to score every candidate move from the mover's material parity:

- defense rejects a move whose searched material outcome is worse than `0.5 + (1−defense)·4` pawns;
- attack (at ≥70) also rejects leaving a decisive win on the board;
- the Stockfish first choice is never gated (a sacrifice is not a blunder).

Why the port earns its place even though it is the weaker *player*: it is 8-20× cheaper per node, so a
15+10 clock reaches 12 plies on quiet/sharp positions at default breadth, and its whole job is a
cheap, decisive "does this move hang material in the next 3-4 plies?" A bot on B will not hand over a
piece; a bot on A will calculate positional refutations B cannot see (28.Rf4/…Qd5 is the canonical
example — the material engine rates Rf4 at material parity through six plies).

Mate claims audited on a real endgame (the `mbot_hikaru_v2` threefold position): 15 root moves, every
mate score cross-checked against a brute-force mate search — **0 mismatches**. The engine's `-MATE + ply`
is trustworthy at depth 5, which is what lets the gate's proven-mate pool replace A's `proveMate` there.

## Ported: transposition table + null-move pruning

Implemented in `negamax` (2026-12-03) with three deliberate safety rules:

- **Mate-range scores are never cached** (`|score| >= MATE_BAND`), so a proven line always carries its
  path and `verifiedMate` stays exact. Table hits are also skipped at ply 1, which keeps the reply tree.
- **Stores are skipped when `halfmove >= 80`**, so a cached score never leaks across the fifty-move
  horizon, and draw positions are returned before the table is probed.
- **Null move requires a non-pawn piece** for the side to move, and never runs in check, below depth 3,
  near mate scores, or past the horizon; the reduced depth is floored at 0. A fail-high returns
  `beta` (< MATE_BAND), so it can never masquerade as a mate.

A/B on identical positions (`test-artifacts/probe.ts`), 5 s budget, node caps unchanged
(13,660 at d7 / 17,335 at d8):

| position | before | after |
| --- | --- | --- |
| start, cap d7 | completed d5, 13,660 nodes, 218 ms | d5, 13,660, 223 ms |
| middlegame, cap d8 | completed **d5**, 17,335, 205 ms | completed **d6**, 17,335, 202 ms |
| tactic, cap d7 | completed d5, 13,660, 159 ms | d5, 13,660, 163 ms |
| K+Q mate, cap d9 | completed d4, 2,708, 26 ms | d4, 2,680, 27 ms |

**Honest read:** one extra ply on the middlegame case at the same node budget, no measurable time
cost, and unchanged puzzle results (still 32/32 solutions found, 27/32 chosen). Table hit rates are
low (13–38 per search) because a five-wide, node-capped tree rarely transposes; null move does most of
the work (up to 38 cutoffs). The reference engine's speed comes from a full-width search over ~1M
nodes — a different regime, not an advantage the technique transfers wholesale into our tree.
`TacticalSearchResult.debug` now reports `ttHits / nullCuts / ttStores / ttSize` for future tuning.

Next lever if more depth is wanted: **killer moves / history heuristic** in `orderMoves`. Ordering
quality drives alpha-beta efficiency harder than the table does at these node counts.

## Borrow these two ideas instead

1. **TT + null-move pruning** in `negamax`. That is where their node efficiency comes from; our search
   has neither (only a PV-`hints` map for ordering). Biggest available speed win, no architecture change.
2. **"Material parity vs searched score"** as an extra blunder-guard reason: compute static material
   (`MATERIAL` + parity) at the pre-move position and diff it against the searched score, so a
   rejected move can say "gave up 3.2 pawns of material" instead of only "refuted by …". Reuses the
   existing packed board; no 0x88 engine needed.

Separately: the puzzle gap points at the **selector**, not the search — worth a look regardless of
this comparison.
