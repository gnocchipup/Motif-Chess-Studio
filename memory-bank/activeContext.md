# Active Context

## Current focus (as of 2026-12-03)

**Correction shipped:** the four breadth sliders now describe **search-ply falloff**, not game phases.
They previously interpolated by *fullmove* (`breadthAtMove(tuning, fullmove)`, anchors at moves
1/16/31/46+), which made them a game-phase curve. That function is deleted.

What is true now (`src/lib/tactics.ts`):

- `BREADTH_ANCHORS` = plies **1 / 4 / 8 / 11** (`breadthEarly`, `breadthMidEarly`,
  `breadthMidLate`, `breadthLate`).
- `breadthAnchorPlies(depth)` rescales those anchors onto the depth actually searched
  (11 → 1/4/8/11; 5 → 1/2.2/3.8/5), so the last control is always the horizon.
- `breadthAtPly(tuning, ply, depth)` interpolates piecewise-linearly; `breadthWidthMultiplier`
  (0→0.30, 50→1.00, 100→1.70); `branchWidthAtPly` per level; `averageBreadth` for the node budget.
- `selectBranchChildren(ordered, width)` is the only ordinary pruning path; it keeps the ranked head
  **plus every `forcing` move** (mate / check / promotion / material-winning capture). In-check nodes
  still keep every evasion. `proveMate` is breadth-independent.
- Root width comes from the ply-1 control (20 legal moves at breadth 0 → 3 candidates), the
  quiescence width from the horizon control, and the deepening loop's frontier slice from the
  interpolated breadth at the iteration depth.

**Deliberate behaviour change:** a flat curve now keeps a flat width at every ply. The old code
applied an implicit `ply >= 5 → width −2` taper that the sliders could not express. Consequence:
the deep mate fixture in `tests/tactics.ts` now proves a **mate in 3 (5-ply PV)** instead of a
7-ply line, so the deepening pass stops at 4 plies; the suite asserts `verifiedMate` + a replayed
mate instead of the old `completedDepth >= 6` / `pv.length >= 7`, and a new quiet-position case
guards deep search (still 6 completed plies at depth 11, 3 s budget).

## Recent changes

- `src/lib/tactics.ts` — ply-based breadth curve, per-level widths, forcing-move protection,
  horizon-driven quiescence width, breadth-driven node budget and frontier slimming.
- `src/App.tsx` — new `BreadthControls` component: labels show the resolved plies
  (`Breadth at root (ply 1)`, `Breadth ply 4`, `Breadth ply 8`, `Breadth at horizon (ply 11)`),
  tooltips cite the configured depth, the curve graphic is sampled per ply with anchor dots and the
  caption `ROOT P1 → P4 → P8 → HORIZON P11 · FORCING MOVES KEPT`, plus a `.tactical-note` explaining
  the tree-shape semantics.
- `src/index.css` — `.tactical-note`, curve spans the slider grid.
- `src/lib/types.ts`, `src/lib/storage.ts` — field docs + migration comment (flat legacy breadth →
  flat curve); no persisted-key renames, so existing bots/backups keep working.
- `README.md` — bullet 5 rewritten around Root / ply 4 / ply 8 / Horizon.
- `tests/features2.ts`, `tests/tactics.ts` — see above.
- `memory-bank/` — bootstrapped.

## Next steps / open items

1. Consider surfacing the search-tree shape in `PuzzleCheck`/move notes (e.g. "width 3 at ply 9")
   now that widths are meaningful per ply.
2. The default `DEFAULT_TUNING.tacticalDepth` is 3, which compresses the anchors to 1/1.6/2.4/3;
   decide whether the builder should default new personalities deeper (6+) so the four controls are
   visibly distinct, or whether the compressed labels are acceptable.
3. Starter bots still carry game-phase-era numbers (e.g. `74/74/72/68`). They read fine as
   root→horizon shapes, but a pass to re-tune them as deliberate tree shapes is unclaimed.
4. No automated check exists that the *labels* match the anchor plies; a Playwright assertion in
   `tests/layout.mjs` would lock that down.

## Active decisions

- **Keep field names** `breadthEarly/MidEarly/MidLate/Late` (persisted in bots and backups); only
  the meaning and the UI copy changed. `tacticalBreadth` survives as the legacy flat value.
- **Scale anchors to the configured depth** rather than pinning them at 1/4/8/11 so no control is
  inert at shallow depths.
- **No new dependencies** for the curve work — plain interpolation in `src/lib/tactics.ts`.

## Preferences / conventions observed in this repo

- Comments explain *why* and state the invariant; they never narrate the diff.
- Short, imperative commit subjects, no prefixes (e.g. "Point Stockfish 19 Full copy at unpkg").
- UI copy is chess language; internals stay in `src/lib`.
- Tests assert observable behaviour through exported functions, not internal counters.
