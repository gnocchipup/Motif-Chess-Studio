# Progress

## Working (verified)

- **Play:** setup/pause/resign, legal moves, drag + click, promotions, premoves, board flip,
  collapsible setup, live move-time and advantage charts, PGN copy/download with `[%clk]`/`[%emt]`.
- **Bots:** PGN profiling (upload or Lichess/Chess.com fetch with rated/speed filters), 30 BinProp
  motif weights, 3-ply motif scoring, tuning sliders, crafted-puzzle check, save/duplicate/delete.
- **Move quality:** a scored Stockfish MultiPV pass (depth 12, 10 lines) measures the target player's
  Lichess win%-loss bands (`top` / `−5` / `−10` / `−15` / `blunder`), the mean loss, exact-top rate,
  outside-list rate, a per-phase breakdown and the rank → win%-loss curve; the bot samples that mix at
  play time with `qualityFidelity` / `qualityShift` / `blunderFidelity`, and calibration compares the
  player's and the bot's realized mixes.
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
| `tests/quality.ts` | **new** — pass (band thresholds, smoothing, monotone rank curve, mixture, 4,000-draw sampler, persistence, endgame eval) |
| `tests/features2.ts` | pass (search-ply breadth curve, legacy + quality migration, premove, arena pairing, API filters, rollouts) |
| `tests/tactics.ts` | pass (verified mate, 9 quiet plies, K+P conversion with zero repeats, unsearched-root honesty, clock/cancel) |
| `tests/smoke.ts` | pass (5 games, 65 book moves, 30 motifs, clocks, backup round-trip) |
| `tests/rating-fit.ts` | pass (gauntlet, Elo, `mbot_`, SF-fit, 32 puzzles, backup) |
| `tests/matchmaking-analysis.ts` | pass |
| `vite build` | pass, single-file `dist/index.html` ≈ 3.69 MB |
| Playwright (`test-artifacts/builder-check.mjs`, gitignored) | pass — 16 sliders including the three quality ones; breadth labels read ply values, no phase wording |

The Storage-overflow assertion inside `tests/layout.mjs` fails on this machine (987 px > 900 px) and is
unrelated to the quality work; the builder assertions added to that file were verified with the scratch
check above.


Default tactical depth was raised 3 → 7 after this table was first written; all five unit suites and
the production build were re-run afterwards and still pass.

## Known issues / rough edges

- **K+R vs K still circles.** With depth 9–11 the engine reaches 2–3 repeated positions per 20 plies in
  a bare rook ending (`test-artifacts/endgame-probe.ts`). K+P vs K converts cleanly (0 repeats). The
  fix is a box/mobility term or a much deeper search, not more eval tuning.
- Transposition-table hit rates are low (13–38 per search) because the tree is five-wide and
  node-capped; null move does most of the pruning work. Further depth needs better move ordering
  (killers/history), not a bigger table.
- The 32-puzzle suite finds every solution inside `variations` but the selector discards 4–5 of them.
- Breadth labels show fractional plies at shallow depths (e.g. "Breadth ply 2.8" at depth 7).
- Starter bots keep explicit shallow depths (3 / 4 / 2), game-phase-era breadth numbers, and — because
  they have no `quality` profile — the legacy selection path.
- `hangingValues` reports material *at stake* (a defended pawn attacked by an equal piece counts);
  it is not a verdict that material is lost — the win% band is.
- `tests/layout.mjs`'s Storage-overflow assertion fails on this machine (987 px > 900 px).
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
8. **Rank decay → measured win% bands (2026-12-03).** The old gate was `candidateFilter` (a percentage
   of SF-ranked moves) plus `1/(1+rank)` bonuses in root priority and `combinedScore`. Measured on a
   K+R vs K probe, the searched score spread among quiet moves is ~0.03 pawns, so the selection was
   driven almost entirely by salience — checks got +0.55 and the bot checked forever. The replacement
   measures each move's Lichess win% loss against Stockfish's best line during assessment, stores the
   five-band mix plus a rank → loss curve, and samples a band before letting style choose. Live play
   still never reads a score.
9. **Endgame eval + contempt (2026-12-03).** `tacticalStatic` was material + tiny activity, so a won
   K+R ending had no gradient: `Rh5+` and `Ra5` scored 5.15 and 5.15. Added phase-scaled endgame terms
   (passer advancement, king centralisation, enemy-king edge distance, king proximity, bare-king
   mop-up), draw contempt, a twofold-repetition penalty, a game-history backtrack penalty, and two
   reserved progress slots in the root frontier. The node ceiling now follows the clock (the old
   formula stopped after ~31k nodes at 235 ms of a 2,600 ms budget), which adds ~2–3 plies for free.
