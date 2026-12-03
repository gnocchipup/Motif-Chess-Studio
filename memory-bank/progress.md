# Progress

## Working (verified)

- **Play:** setup/pause/resign, legal moves, drag + click, promotions, premoves, board flip,
  collapsible setup, live move-time and advantage charts, PGN copy/download with `[%clk]`/`[%emt]`.
- **Bots:** PGN profiling (upload or Lichess/Chess.com fetch with rated/speed filters), 30 BinProp
  motif weights, 3-ply motif scoring, tuning sliders, crafted-puzzle check, save/duplicate/delete.
- **Search:** GigaChess-backed selective tactical search with quiescence, verified mate proof,
  blunder guard, clock-aware budgets and cancellation; **per-ply breadth curve** (root → horizon).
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

## Known issues / rough edges

- Breadth labels show fractional plies at shallow depths (e.g. "Breadth ply 1.6" at depth 3); precise
  but visually noisy.
- Starter bot breadth values were authored as game-phase shapes and have not been re-tuned as
  deliberate search-tree shapes.
- `tests/tactics.ts` mate fixture depends on which proven line the search finds first; the assertion
  now checks a replayed mate rather than a specific PV length.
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
