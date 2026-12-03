# Progress

## Working (verified)

- **Play:** setup/pause/resign, legal moves, drag + click, promotions, premoves, board flip,
  collapsible setup, live move-time and advantage charts, PGN copy/download with `[%clk]`/`[%emt]`.
- **Bots:** PGN profiling (upload or Lichess/Chess.com fetch with rated/speed filters; sample one
  player, every player, the winners or the losers), 30 BinProp motif weights, 3-ply motif scoring,
  tuning sliders, crafted-puzzle check, save/duplicate/delete.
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
| `tests/quality.ts` | pass (band thresholds, smoothing, monotone rank curve, mixture, 4,000-draw sampler, persistence, endgame eval, guard reach + material tier, engine-measured loss + noise-free guard) |
| `tests/features2.ts` | pass (search-ply breadth curve, slider → reply counts 2..14 / 4..20, width↔depth budget, long-clock budget: 11 s buys 1.01M nodes and an 11-ply plan at breadth 50 / 10 at 100, a 200 ms cap is byte-identical, legacy + quality migration, premove, arena pairing, API filters, rollouts) |
| `tests/tactics.ts` | pass (verified mate, quiet depth, K+P conversion, Qxh5 over Rxf6/Rf4, engine-score lookup, measured-loss gating, undo-pool stress, unsearched-root honesty, long-clock depth 9/11 plies at 11 s vs 7/10 at 2.6 s, clock/cancel) |
| `tests/smoke.ts` | pass (5 games, 65 book moves, 30 motifs, `onMove` progress plies, stall-limit scaling, clocks, backup round-trip) |
| `tests/rating-fit.ts` | pass (gauntlet, Elo, `mbot_`, SF-fit, 32 puzzles, backup) |
| `tests/matchmaking-analysis.ts` | pass |
| `vite build` | pass, single-file `dist/index.html` ≈ 3.71 MB |
| Playwright `test-artifacts/gauntlet-clock.mjs` | pass — clock mode, hero vs 1 opponent × 4 → "2 in play · move 9 · 2 queued" heartbeat → DONE 4 of 4 in 18 s at 4×, 4 review rows, no stall (re-run with the 12 s search ceiling: fast events keep their behaviour) |
| Playwright `test-artifacts/adjudication-report.mjs` | pass — boot build stamp, Data & storage stamp, seeded adjudicated game shows the message + stack and the copy button |
| `test-artifacts/long-budget.ts` + `depth-curve.ts` (scratch) | measured — long clock plans 11 plies at breadth 50/65 and 10 at 100; completes 8 / 8 / 6–7; the 2.6 s regression is byte-identical; Qxh5 still chosen, Rf4 still refuted by Qd5 |

The Storage-overflow assertion inside `tests/layout.mjs` fails on this machine (987 px > 900 px) and is
unrelated to the quality/blunder work; the builder assertions added to that file were verified with the
scratch check above.


Default tactical depth was raised 3 → 7 after this table was first written; all five unit suites and
the production build were re-run afterwards and still pass.

## Known issues / rough edges

- **A long search runs on the main thread.** A 10–12 s move is cooperative-yielded every 8 ms, so the tab
  stays responsive-ish but visibly slow during live play. Moving the tactical search into a worker is the
  real fix and is out of scope; the tournament stall watchdog (`gameStallLimitMs`, 120 s / speedScale) is
  re-armed by every committed move, so a long search cannot trip it.
- **A big maxNodes does not buy the depth the plan promises.** At breadth 50 the start position completes
  eight plies at 460 k nodes and still eight at 1.1 M: 92 % of nodes are quiescence and the 24 k-entry
  transposition table saturates after ~450 k nodes (hits freeze at ≈1 740), so each extra ply costs
  ~2.4× nodes with no table reuse. Eleven plies at eight replies needs ~8–15 M nodes (~80–140 s). The
  width↔depth model (`width^ceil(depth/2)`) is 2–3 orders of magnitude optimistic because it ignores
  quiescence, which is why `effectiveDepth` can say 11 while `completedDepth` says 8 — the note prints
  both, and `completedDepth` is the honest field. A corollary worth knowing: the seconds spent on the
  unfinished deepest pass are *discarded* (partial passes are never mixed into comparisons), so on a long
  clock the move actually chosen comes from the last pass that finished. Stopping when a pass cannot
  finish is part of the same "next levers" list as `TT_LIMIT`.
- **A wide tree costs depth, by design.** At breadth 65 (10 replies) a depth-11 bot completes 8 plies in
  an 11 s budget where it used to complete 6–7 in 5 s; at breadth 100 it plans 10 and completes 6–7. The
  move note states the realised shape (`d8 × ~8 (cap 11)`), and `computeSearchBudget` drops a ply rather
  than oversubscribe; if a personality needs the horizon more than the width, lower the late-ply sliders.
- **The scored pass has a price.** It runs at depth ≥ 12 for up to 1.6 s or a quarter of a deep bot's
  budget (was 900 ms / 32 %), so a 10–12 s move gives Stockfish ~1.6 s and the rest to the tactical
  search. Watch tournament timings after any change to either.
- **A very short search budget can invert the ranking.** At a 250 ms budget the P27 node scores the
  refuted `27.Rxb1` 4.96 vs `27.exf5+` 3.95 and plays it (correct from ~400 ms up, verified in
  `test-artifacts/blunder-wide.ts`), and a deep/wide profile never completes its nominal 11 plies — it is
  always interrupted, so its scores are the last *completed* pass. The recapture 0.7 s floor and the
  material tier keep this out of play in normal clock conditions, but a cap of 200 ms with a deep bot can
  still produce shallow play by design.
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
10. **Pawn-endgame conversion via forcing pawn pushes + king escort (2026-12-03).** A won K+P vs K was
   drawn (hikaru_v2 gauntlet, deck: White Kh1 vs Ke3+pg3). The winning plan is all quiet moves
   (`...g2 ... g1=Q` and the escort `Kf3`/`Kf2`), which breadth pruning dropped; our search scored the
   unique winning `Kf3` the same as the drawing `Kf4`/`Ke4`, so selection picked by centrality/check
   style. `orderMoves` now marks a non-capturing pawn push onto its 6th/7th rank (`push >= 5`) as
   forcing (priority +3.4, +1 ply extension in `negamax`, kept in quiescence) and treats a king move
   adjacent to its advanced passer's push square as forcing (priority +3.6) — the "step in front of the
   passer" rule. `Kf3` now scores 9.48 vs `Kf4` 1.74 (unsafe) at the decisive node; the full pipeline
   picks `Kf3` at move 72 and move 74. Regression fixtures added to `tests/tactics.ts`. All unit
   suites + `tsc --noEmit` + `vite build` (3.69 MB) pass.
11. **Endgame selection + check suppression (2026-12-03, follow-up).** `candidateLoss` now trusts the
   engine's rank order at full `sfPreference` strength in endgames and takes the more pessimistic of
   `ownLoss` and `sfShare·rankLossOf(rank)` (instead of averaging, which let a compressed global rank
   curve dilute a confidently-seen win; the old endgame factor was 0.45). And `tactics.ts` suppresses
   the root check bonus and the `moveSalience` `+1.45` check term for non-capturing, non-promoting
   checks when there is no non-pawn material — so the "weird" `72...h2+` now scores 3.74 vs 9.67 for
   the quiet winning king moves. Asserts: `tests/quality.ts` (endgame loss not diluted, rank-lift) and
   `tests/tactics.ts` (tempo check not chosen).
12. **Bot library split from the builder (2026-12-03).** Added a `library` view and a `builderMode`
   (`'create' | 'edit'`). `NAV` "Bot builder" opens create-new; a library card opens edit. `saveDraft`
   is dirty-guarded (fingerprint excludes rating/games/updatedAt) and a "Save as new bot" avoids
   accidental overwrite. The builder rail is now a scrollable quick-switch with an "Open bot library"
   link. Live-verified with `test-artifacts/library-flow.mjs`; all unit suites + `tsc --noEmit` +
   `vite build` (3.70 MB) pass.
13. **Tournament Phase 1 (2026-12-03).** `playGame` now follows the time control by default
   (`searchCapMs === 0`); tournament UI default is "Time control" with Fast/Balanced/Thorough caps. The
   runner warms the engine pool and shows a preparing/in-play heartbeat; review gained arrow/Home/End
   keys; human-included events support withdrawal (forfeit remaining games). Fixed the arena retry
   decrement and added smoke tests (2-bot double RR = 2, `runJobs` completion, clock-following budget).
   Playwright: 2-bot double RR → DONE 2/2, withdrawal → DONE 3/3, existing human/arena suites pass.
14. **Gauntlet completion + Simulation speed (2026-12-03).** The reported “gauntlet 2 of 4 then nothing”
   was hero-vs-one × 4 = 4 pairings; the tail runners were slow/invisible or a thrown game silently
   vanished. Added `speedScale` (Simulation speed 1×/2×/4×, real search ÷ scale, sim clock unchanged),
   a per-game wall-clock **watchdog**, and **technical adjudication** of thrown/timed-out games so totals
   always reconcile (with a notice). Progress reads “N in play · M queued”. Smoke asserts gauntlet
   pairings (4) + speed-scaled budget; Playwright gauntlet → DONE 4/4. All suites + build (3.70 MB) pass.
15. **Sample population in the builder (2026-12-03).** Motif analysis, calibration and `Target only`
   books now sample one named player, **every player**, the **winners** or the **losers** through one
   `SampleSelector` in `pgn.ts` (`sampleColours` resolves each game's two sides once). Winner/loser
   read the PGN `Result` tag — restored in the parser because chess.js derives `Result` from the
   movetext termination — and draws/unfinished games are skipped. Backward compatible: a bare
   player-name string still means `mode: 'player'`, so older callers behave the same. Unit suites,
   `tsc --noEmit` and browser checks pass; build 3.71 MB (3,705 kB).
16. **Gauntlet duration + bounded blunders (2026-12-04).** "Only game 1 played" was not a stall: on the
    clock at 1× a 3+2 game really spends ~5.4 real minutes (the reported PGN's own `[%emt]` sum), so four
    games need ~11–22 minutes depending on Parallel games, and the old whole-game wall-clock cap (450 s at
    3+2) could adjudicate a healthy long game. The cap is now a progress watchdog (`gameStallLimitMs`,
    re-armed by `playGame`'s `onMove`) and the panel shows "in play · move N · M queued". The two reported
    "material blunders" were band selections over roots the search had already refuted (`refuted by Rxc3+`,
    `loses material after Nxd1+`): only mate was hard-excluded, and `blunderGuard` only scaled the band's
    weight. It now also bounds severity (`blunderReach` = 15–45 win%), and a researched material verdict
    (`safety.materialLoss ≥ 2`) is never chosen while a safe candidate exists. Supporting: the recapture
    think-time discount has a 0.7 s floor, and an abandoned Stockfish rank pass calls
    `BrowserEngine.stop()` so the worker is not left "busy" for the rest of the game. All unit suites +
    `tsc --noEmit` + build (3.71 MB) pass; Playwright gauntlet-on-the-clock reaches DONE 4/4 with a live
    move counter.
17. **Undo pool sized past the real search depth (2026-12-04).** A tournament game was adjudicated with
    "Cannot read properties of undefined (reading 'words')". That text is gigachess:
    `makeMove(word, prior)` -> `copyInto(prior)` -> `target.words.set(...)`, so it fires when the packed
    board is handed a missing undo slot. The pools were `MAX_TACTICAL_DEPTH + 8` (19 slots) while a line
    nests past that — measured 20 nested moves at `tacticalDepth` 11 in
    `r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq -` — because a 6th/7th-rank pawn push extends the
    search and quiescence adds `qPlies` + 1. Pools are now `MAX_SEARCH_PLY` (depth + 24) with a
    `MAX_SEARCH_PLY - 1` guard returning a static score in `negamax`/`quiesce`/`proveMate`, so no depth or
    breadth change can index past them; the adjudication toast also logs the full failure to the console.
18. **Bug reports identify themselves (2026-12-04).** The adjudication report was unfalsifiable: the toast is
    transient, reloading to open DevTools clears the console, and a cached single-file bundle looks identical
    to a fresh one. `vite.config.ts` now injects `__BUILD_ID__`, logged on boot and shown in Data & storage;
    an adjudicated game stores `PlayedGame.technical = { message, stack }`, rendered as a collapsible block
    with "Copy details" in the review panel. Follow-up minutes later: the stamp is `<short sha>[-dirty] ·
    YYYY-MM-DD HH:mm ±hh:mm` rather than a bare local timestamp — the deployed Pages build runs on a UTC
    runner, so a reported `2026-12-03 17:25` was 01:25 +08:00 on the reporter's clock and only *looked* stale.
20. **Engine-checked grading + honest breadth (2026-12-04, later session).** The MultiPV pass now returns
    scores (`engine.searchScored`), and they grade each candidate against the Lichess curve the profile
    was measured with instead of a global rank → loss average; our own search can raise a measured loss
    but never lower it, and roots the engine measured beyond the guard's reach are dropped from the
    search pool. The breadth sliders now buy real reply counts (interior 2..14, root 4..20) and
    `computeSearchBudget` trades a ply for width, so a wide bot is wide *and* honest about its depth.
    On the reported position: Qxh5 12/12 with scores versus a 4/4 split with rank order alone; pool
    16 → 8 roots, depth 9.8 in the same budget. The "live play never reads an engine score" invariant is
    retired in favour of "scores grade, style stays blind".
21. **Quiet refutations are searched (2026-12-04).** In the third gauntlet report the bot played 28.Rf4
    (Stockfish: −4.67) instead of 28.Qxh5 (+3.97), in the game *and* in the FEN check. Cause: the reply
    set at each node was the top-N by priority, which is captures and checks, so the only defence to
    28.Rf4 — the quiet 28...Qd5 — was never searched and the bot believed Black had to trade queens
    (`Rf4 Qxf4 exf4`). Three changes in `tactics.ts`: escapes (a quiet move that takes an attacked piece
    to a safe square, via `isAttackedBy`) are ordered higher and kept in the reply set; opponent plies get
    a `+4` width floor; and the "calculated win" pool window can no longer drop below the top three roots
    or the engine's first choice. Result: 28.Rf4 now scores −3.89 and 28.Rxf6 +0.90, 28.Qxh5 tops the
    list and is chosen by the FEN check (measured, aggressive and legacy paths). Depth cost on standard
    positions: none measured. Regression fixture added to `tests/tactics.ts`, including an assertion that
    the refutation is named `Qd5`.
22. **Long time controls buy depth (2026-12-04).** `computeSearchBudget` capped every search at 5 s and
    `maxNodes` at 420 k — exactly what a 4.5 s budget asks for — so a depth-11 bot on a 15+10 clock
    searched like a 3+2 one. Both are now named safety nets: `LONG_SEARCH_MS = 12000` in the budget
    `min(...)` and `MAX_SEARCH_NODES = 1200000` (a 2.6 s budget still asks for only 239–299 k, so short
    budgets and 200/450/1000 ms event caps are unchanged — the 2.6 s regression is byte-identical).
    `bot.ts` gives the scored Stockfish pass a quarter of a deep bot's move (`min(1600, total·.25)`)
    instead of 900 ms / 32 %, with the 175 ms gate and the `.5` factor for shallow bots kept. Width↔depth
    stays the only shape authority: at 11 s the plan is 11 plies at breadth 50/65 and 10 at 100 (was
    11/10/8), and `NODES_PER_MS` stays 92 because measured throughput (96–170 k nodes/s) sits above it and
    raising it would also raise every short budget. Measured realised depth 7→8 (start), 8→9
    (middlegame), 6→8 (breadth 65) and 6→7 (breadth 100); the acceptance target of 11 plies did not land,
    and the probe shows why: with 92 % quiescence nodes and a 24 k-entry TT that saturates after ~450 k
    nodes, 1.1 M nodes buy the same 8 plies as 460 k. Raising `TT_LIMIT`, cheapening quiescence,
    killer/history ordering and a worker are the next levers; `effectiveDepth` (plan) and
    `completedDepth` (realised) stay separate and the note prints both (`d8 × ~8 (cap 11)`).
