# Progress

## Working (verified)

- **Play:** setup/pause/resign, legal moves, drag + click, promotions, premoves, board flip,
  collapsible setup, live move-time and advantage charts, PGN copy/download with `[%clk]`/`[%emt]`.
- **Bots:** PGN profiling (upload or Lichess/Chess.com fetch with rated/speed filters), 30 BinProp
  motif weights, 3-ply motif scoring, tuning sliders, crafted-puzzle check, save/duplicate/delete.
- **Search:** GigaChess-backed selective tactical search with quiescence, verified mate proof,
  blunder guard, clock-aware budgets and cancellation; **per-ply breadth curve** (root → horizon);
  transposition table and null-move pruning inside `negamax`.
- **Books:** Polyglot `.bin` read/write, per-bot attachment, folder import, downloads.
- **Analysis:** Stockfish 19 depth-20 post-game report (ACPL, Lichess accuracy, `?!`/`?`/`??`),
  annotated PGN export, clickable eval/time charts.
- **Study Lab:** PGN/FEN sessions, practice vs a random bot, Stockfish 19 vs bots sample games with
  simulated clocks, session export.
- **Tournaments:** round robin, double, gauntlet, arena; human entry with a separate live clock;
  pause/stop; standings with Sonneborn-Berger; Elo updates persisted immediately.
- **Builder extras:** calibration report, Stockfish-fit grid search, 32-puzzle suite, linked JSON
  autosave (Chromium).
- **Storage:** IndexedDB workspace + localStorage prefs, JSON backup export/import (v1 and v2).

## Verification status (last run)

| Check | Result |
| --- | --- |
| `tsc --noEmit` | clean |
| `tests/features2.ts` | pass (search-ply breadth curve, premove, arena pairing, API filters, rollouts) |
| `tests/tactics.ts` | pass (mate in 3 at depth 11, 6 quiet plies, tight-breadth mate, clock/cancel) |
| `tests/smoke.ts` | pass (5 games, 65 book moves, 30 motifs, clocks, backup round-trip) |
| `tests/rating-fit.ts` | pass (gauntlet, Elo, `mbot_`, SF-fit, 32 puzzles, backup) |
| `tests/matchmaking-analysis.ts` | pass |
| `vite build` | pass, single-file `dist/index.html` ≈ 3.7 MB |
| Playwright (builder tuning section) | pass — labels read ply 1/4/8/11 at depth 11, 1/2.2/3.8/5 at depth 5, no phase wording |

Default tactical depth was raised 3 → 7 after this table was first written; all five unit suites and
the production build were re-run afterwards and still pass.

## Known issues / rough edges

- Transposition-table hit rates are low (13–38 per search) because the tree is five-wide and
  node-capped; null move does most of the pruning work. Further depth needs better move ordering
  (killers/history), not a bigger table.
- The 32-puzzle suite finds every solution inside `variations` but the selector discards 4–5 of them.
- Breadth labels show fractional plies at shallow depths (e.g. "Breadth ply 2.8" at depth 7).
- Starter bots keep explicit shallow depths (3 / 4 / 2) and game-phase-era breadth numbers.
- `hangingValues` reports material *at stake* (a defended pawn attacked by an equal piece counts);
  it is not a verdict that material is lost — that needs the search or a parity diff.
- `tests/tactics.ts` mate fixture depends on which proven line the search finds first; the assertion
  checks a replayed mate rather than a specific PV length.
- The Full Stockfish build needs network access on first use (~94 MB WASM); Lite is bundled.
- File System Access autosave is Chromium-only.

## Evolution of decisions

1. **Single breadth → curve.** One breadth value split into four when bots needed to tire (or not).
2. **Curve was by fullmove (game phase).** Implemented as `breadthAtMove(tuning, fullmove)` with
   anchors at moves 1/16/31/46+; README described "tire early / drop off in the endgame".
3. **Curve corrected to search ply (current).** The controls now shape the tree: anchors at plies
   1/4/8/11 rescaled to the searched depth, interpolated per ply, converted to a branching-width
   multiplier, with checks/evasions/promotions/material-winning captures exempt from pruning. A low
   late-ply value keeps early branching wide and only tightens near the horizon, even at depth 11.
4. **Repo-local git was unavailable on PATH.** Commits use the bundled git under
   `%LOCALAPPDATA%\hermes\tools\git-2.53.0+3-win32-x64\cmd\git.exe`; `npx`/`npm` scripts are invoked
   through `node node_modules/...` because PowerShell blocks `*.ps1` shims.
5. **Default tactical depth 3 → 7.** Depth 3 compressed the four breadth anchors into 1/1.6/2.4/3;
   7 gives new personalities 1/2.8/5.2/7. Only `DEFAULT_TUNING` changed, so existing bots and the
   three starter personalities keep their stored depths.
6. **`Chess-Analysis-Lite` engine evaluated, not adopted.** Its material-only 0x88 search is far
   faster per node but is a different component; our search located more puzzle solutions at equal
   time. Findings, numbers and the two ideas worth borrowing (TT + null move, material-parity verdict)
   are in `engineComparison.md`.
7. **TT + null-move pruning ported (2026-12-03).** Mate-range scores are excluded from the table and
   null move is gated on non-pawn material, so verified mates, reply trees and fifty-move draws keep
   their previous behaviour. Measured: +1 ply on a middlegame position at the same node budget and no
   time cost; `TacticalSearchResult.debug` exposes hit/cutoff counts.
