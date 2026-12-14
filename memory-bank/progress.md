# Progress

## Working (verified)

- **Position browser and shared layout (2026-12-14)** The built app passed
  `tests/positions-browser.mjs` with 100 synthetic records and visible scrollbars.
  The list showed six full matches at 1366×768 and five at 1280×720. Expanding
  piece filters preserved the available field width. Opening books imported a
  downloaded Polyglot file through both file selection and a simulated folder
  picker. The import controls fit desktop and mobile widths.

- **Tactics and Game analysis layouts (2026-12-14)** The built app passed
  `tests/visualization.mjs` with identical Play and Tactics board bounds at five
  widths from 360 to 1440px. `tests/analysis-browser.mjs` checks the 45% minimum
  for Insights, the taller Advantage graph and White-relative scores in its header.

- **Play, navigation and remembered Lichess access (2026-12-14)** The desktop
  scoresheet centers beside the board with large clocks along the board edge.
  Navigation arrows sit above the scrolling moves, and the final score follows
  the last move. The top-center handle disappears after three seconds and still
  accepts pointer, touch and keyboard input. Lichess Stats offers opt-in persistence.
  TypeScript, the production build and six Playwright suites passed with TEST_BUILD=dist
  (layout, postgame-browser, lichess-browser, mobile-play, mobile-review and defaults).
  The Lichess suite simulated OAuth and verified cross-tab disconnect and 401 cleanup.
  Post-game analysis used the local Stockfish worker.

- **Game Story and Story Graph (2026-12-14)** added chapter navigation, three detail
  settings, motif timelines and active squares. Analysis adds turning points without
  extra engine searches. Moving Study into the navigation row freed space for the
  main chart. Nine story tests cover segmentation, replay, partial grades and
  custom starts. The analysis browser suite checks board sync, graph expansion,
  mobile widths, Study handoff and a 200-ply replay.

- **Shared blunder tags (2026-12-14)** aligned Play review, Game Analysis and both
  Lichess Stats paths. Short best lines and played lines now continue to the same
  12-ply horizon when possible. Game Analysis defaults to depth 20.
  `tests/lichess.ts` verifies a missed win on ply 11, a lasting loss on ply 12,
  recovery on ply 13 and a false M removed by a ply-12 recapture.
  `tests/matchmaking-analysis.ts` covers repeated one-ply continuations and
  23...Qd6, where Bxc6 Rxb2 Qc8+ clears L and leaves M.
  TypeScript, the production build and all three review browser suites passed.

- **Game analysis (2026-12-14)** added PGN replay, the Play handoff, Stockfish
  accuracy and advantage charts, and clickable motif comparisons at flagged moves.
  TypeScript, the production build and 31 unit checks passed. The analysis and
  post-game Chromium suites covered score signs for both colors, custom move
  numbering, mobile layout, cancellation and restart, and Studio clock headers.

- **Tactics board (2026-12-13)** shows orientation and a draggable grey chip.
  Built-app tests cover flipping by button and F, mouse tracking and cancellation,
  tap input and an emulated touch drag with the diagram frozen.

- **Lichess puzzle queue (2026-12-13)** added puzzle permissions to the existing OAuth
  flow. Signed-in Tactics uses the player's queue and reports completed attempts as
  unrated. Local Elo remains per depth. Guests still train anonymously.

- **Visualization (2026-12-13)** replaced the Tactics placeholder with frozen-board
  Lichess puzzles and independent local Elo per plies-back setting. TypeScript and Vite
  build passed. The built app passed tests/visualization.mjs for tap, drag, SAN, Black
  replies, retries, reveal, session reset, mobile width and ratings after reload. Also
  verified one live puzzle replay and a workspace JSON round trip with two ratings.

- **Workspace refresh (2026-12-13)** added grouped navigation, two training placeholders,
  shorter headings, clearer game controls and a mobile menu. TypeScript, production build,
  Playwright layout and first-run defaults passed. Layout checks cover the ten destinations
  at 360px, both navigation groups, Escape, and Play and Storage at four desktop sizes.

- **Audit repairs (2026-12-13)** cover backup protection, atomic restore, profile updates across
  tabs, analysis cancellation, incremental harvest, tournament pairing identity, clock validation,
  timeout material checks and the workspace hook. See `activeContext.md` for the commit map.

- **Lichess Stats (2026-12-13)** supports optional OAuth, rated/casual selection, three time
  controls, local depth-20 review of unannotated games, daily M/L charts and per-account history
  in the existing workspace backup. Repeat pulls skip saved IDs. See activeContext for test limits.

- **Play:** setup/pause/resign, legal moves, drag + click (mouse **and finger**, premove included),
  promotions, board flip, collapsible setup, live move-time and advantage charts — **Move Times draws both
  clocks at once**: a bar is what the move spent, and the two overlaid lines are the time each side had left
  (White above the axis, Black below) — PGN
  copy/download with `[%clk]`/`[%emt]`. **Premoves** queue leniently and fire strictly
  (`premoveDests`: recaptures onto your own piece, pawn recaptures, pinned pieces; a blocked
  push is still refused), a second premove replaces the first, and an impossible
  click/drop withdraws it. Below 870 px a running game becomes the **phone game screen**:
  no header, no match panel, two player lines with clocks, a horizontally-scrolling scoresheet pinned
  to the newest move, Pause/Resign — **and a finished game becomes the phone review**: the same band plus
  ←/→ arrows at the lower right stays fixed while the report scrolls in a panel underneath, so replaying a
  game never moves the board. Every move knocks (synthesised, mutable from the board footer).
- **Downloading games:** one streamed Lichess request per player with live progress
  (a bar, not a count; Stop aborts the stream), spaced ≥1.2 s apart across the whole app,
  `Retry-After` honoured, and a 429 holding every later request for a minute.
- **Mass builder:** rows show a fixed-label progress bar (Fetching / Analysing / Fitting / Book /
  Rate limit), a note explains a background tab, and the loops yield with `yieldToUi()` — a task,
  not a timer — so a hidden tab no longer stalls the run for a second per item.
- **Bots:** PGN profiling (upload or Lichess/Chess.com fetch with rated/speed filters; sample one
  player, every player, the winners or the losers), 36 BinProp motif weights, 3-ply motif scoring,
  tuning sliders, crafted-puzzle check, save/duplicate/delete.
- **Bot builder v2 (learned move model):** a second, independent builder (`src/lib/modelV2/`) that fits a
  conditional logit over Stockfish's ranked candidates — MultiPV ranks + eval/win-prob loss, shallow
  trajectory, move types, BinProp motifs after the move **and at the end of the PV**, phase slopes, mate
  progress — with a measured realism gate (floor / leak / motif blindness) and a temperature draw. Sampling
  skips the opening book's moves, a quarter of the games is held out by game id, the motif λ is chosen by
  3-fold game-grouped CV, and the gate is chosen by matching the player's own severity table. The report
  prints held-out agreement beside the "always SF #1" baseline and says so when the model does not beat it.
  **The same positions are also reported as a distribution**: 50 / 75 / 90 / 100 % coverage (take moves from the
  top of the weight list until they carry that much probability, then check whether the player's move is in the
  set), each with the set's own width, plus the pool ceiling, the played move's mean rank, and **what the bot
  actually plays** once the gate and the temperature draw are applied. A **held-out draw** table lists those
  positions (player's move, model's pick, ✓/✗ in the 75 % set); a row clicked loads the FEN into the inspector
  with the played move pinned. Top-1 is a harsh test by nature — with several near-equal moves the argmax is
  close to a coin flip — which is what the ladder exists to show.
  A v2 bot is an ordinary `BotProfile` (`tuning.policy` + `modelV2`), so library/Play/tournaments/Elo/books/
  backups and Calibration all keep working; without Stockfish it falls back to the original policy. The screen also
  has its **own opening-book section** (attach / upload `.bin` / Generate with max ply + Target only), a
  **position inspector** (FEN → board → per-candidate model weight → **chance the move is played** — averaged over
  512 seeded gate draws and the temperature draw, so Leak / Blunder floor / Motif blindness / Move randomness all move
  it — with the modal gate verdict and its keep chance, motif pills incl. hidden ones, and a `w · x` score-family
  breakdown with a plain-language summary), and **library routing** so a v2 bot's card opens v2 rather than v1.
  **Material banding** extends the realism gate with a second, independent dimension (`material.ts` walks each
  candidate's PV to ply 12: root parity vs end parity, mover-POV). A move that gives up at least the *Material error
  floor* in win% **and** whose line ends down material is a material error, blocked on the chance of the band where the
  deficit first appears (ply ≤4 / ≤8 / ≤12, default 100/80/60 %, floor 0 = off). The floor grades the **move's** win%
  loss against the best line's win% — never absolute win%, and never what the material is worth from an even board; the
  inspector prints that base (`BEST 16.6% win (the base)`) so a floor can be read at a glance. It does not wait for the
  blunder floor, the best line can never be a material error (its loss is 0), and the band is the only route back into
  play. The inspector shows `mat −2.00 p4 · 100% blocked` (or `· under floor`), a `MATERIAL GATED` verdict, the profile,
  and `Material errors (n blocked)` / `Blunder gated` as separate cells. **A mated line rides the same bands**
  (`MATE GATED`, `· LEAKS THROUGH`, `mate −n` in the move note): `2n − 1` plies for "mated in n" picks the band
  (1–2 moves → ply 4, 3–4 → ply 8, 5+ → ply 12) and that band's block chance is its only route into play, with the
  strictest of mate/material deciding when both apply. It is banded even with the material floor at 0, and Stockfish
  scores every "mated in 1" line the same, so a lost position's pool is a pile of arbitrary ties (29 of 34 legal moves
  on the reported 23.Rxc6 FEN) whose rank is tie-break order, not judgement. **The converse is win conversion**: a line
  that ends a pawn (or more) up — held to the end — or that mates is a *win*, and three **Win bands (attacking)** sliders
  give the chance the player **sees** it by ply 4 / 8 / 12 (a new bot: 100 / 95 / 90; a profile saved before the control:
  0, i.e. off). Seen → the winning move is played outright at 100 % (`CONVERTED`, `converted +1.00 @p8`), weights and
  temperature bypassed; missed → the ordinary distribution, untouched. It is a *selection* rule, not a gate: nothing is
  removed. A capture by the opponent is a debt, not the
  baseline**: the root parity is measured after their move, so `applyMaterialDebt` re-measures every line from the
  pre-capture parity when the engine's best line wins the material back (otherwise the material is gone and nothing moves);
  `bot.ts` reads it from the history's last move, and the inspector takes it from the *Opponent's last move* piece row under
  the board (picking only stages the value — the caption says when the report predates it) because a FEN cannot record the
  last move.
  **An unread line is not a clean line**: a PV the walk cannot read (a stub from the 200 ms pricing floor — measured on
  `31.Nc6`, where `endPly 1 / deficit 0` leaked through the 90 % floor leak in 89.3 % of seeded draws while the real line
  was banded in 100 % of them) is flagged `mat ? · line too short to read` / `mat ? · no line to read` with a
  `Lines too short to read` cell, and the v2 pipeline re-prices it inside its own `searchmoves` batch
  (`AnalyzeSettings.minPv`, four plies) before the gate reads it — taking the PV only, never the score.
  **A pool is a top-N slice, so a played move can be missing — pin it.** `29...Ra8` (`4nk2/rp3pr1/…`, 2026-12-06) sat at
  SF #3, SF #10 and outside the top 10 in three passes of the same lost position (all 25 moves are 7–12 pawns worse than
  best), and the builder could not show it at all. The inspector now takes `playedMove` and hands it to
  `analyseCandidates` as the hero move, so it is priced with `searchmoves` and appears as a row labelled
  `off-list · played` / `SF #n · played`, with its weight, loss, gate verdict and a note saying whether this pass ranked
  it; the builder's **MOVE ACTUALLY PLAYED** box (SAN or UCI, resolved before any search) sets it.




  The inspector also reports the **opening book's own moves and weights** for the pasted FEN
  (`Opening book plays here: c5 ×38 (95.0%) · e5 ×2 (5.0%)`) because the book, not the model, decides those
  moves — `bookOptions()` in `polyglot.ts` is the shared lookup behind both it and `bookMove`. The save-time
  auto-book covers `2 × skip − 2` plies, i.e. every ply the model never sampled (a Black hero's move 11
  included), and both book paths record only the sampled population's moves.
- **Move quality:** a scored Stockfish MultiPV pass (depth 12, 10 lines) measures the target player's
  Lichess win%-loss bands (`top` / `−5` / `−10` / `−15` / `blunder`), the mean loss, exact-top rate,
  outside-list rate, a per-phase breakdown and the rank → win%-loss curve; the bot samples that mix at
  play time with `qualityFidelity` / `qualityShift` / `blunderFidelity`, and calibration compares the
  player's and the bot's realized mixes.
- **Search:** two selectable tactical engines per bot. **A** is the GigaChess-backed selective search
  with quiescence, verified mate proof, blunder guard, clock-aware budgets and cancellation, a
  **per-ply breadth curve** (root → horizon), a transposition table and null-move pruning. **B** is the
  **material gate**: a material-only 0x88 search (port of Chess-Analysis-Lite) that scores every
  candidate move from the mover's material parity, discards moves that lose material (defense
  tolerance) or leave a decisive win on the board (attack, at ≥70), and never gates the Stockfish first
  choice. B's ceiling is the **configured ply (max 12)**, not a 12 s wall clock — a 30 min/G game
  completes all twelve plies (`GATE_SAFETY_MS = 120 s` is only a net) — while A keeps `LONG_SEARCH_MS`.
  `tuning.tacticalEngine` persists the choice (old profiles load as A), and `MAX THINK`
  (`maxThinkSeconds`, default 1200 s, clamped 1–3600) is now purely the human-pacing cap. B ranks its
  survivors by material **plus** the static plan (passers, king activity, mop-up) when material is level,
  and guards repetition three ways, so a won endgame converts instead of shuffling.
- **Books:** Polyglot `.bin` read/write, per-bot attachment, folder import, downloads.
- **Analysis:** Stockfish 19 depth-20 post-game report (ACPL, Lichess accuracy, `?!`/`?`/`??`),
  annotated PGN export, clickable eval/time charts. Every `??` also carries the bot builder's own
  reading of *why*: **M** missed a material win or mate inside 12 plies, **L** the move's own line ends
  down material or gets mated (`src/lib/blunderNote.ts`, the win-conversion and material-gate rules
  reused) — shown in the move list, the ply inspector, the side totals and the PGN comment. The `L`
  amount is the parity at the **end** of the 12-ply check (so an exchange loss reads 2.00, never the
  5.00 of the rook that fell), while the ply it names stays the one where the loss first showed; a line
  the engine stopped short of is continued from where it stopped (`materialCheckLine`).
- **Study Lab:** PGN/FEN sessions, practice vs a random bot, Stockfish 19 vs bots sample games with
  simulated clocks, session export.
- **Tournaments:** round robin, double, gauntlet, arena; human entry with a separate live clock;
  pause; **End** (graceful: no new pairing, the games in play are finished and counted) with a
  **Stop now** escape that abandons them; standings with Sonneborn-Berger; Elo updates persisted
  immediately.
- **Builder extras:** calibration report, Stockfish-fit grid search, 32-puzzle suite, linked JSON
  autosave (Chromium).
- **Storage:** IndexedDB workspace + localStorage prefs, JSON backup export/import (v1 and v2), and a first-run
  seed loaded from `public/defaults/workspace.json` (16 fitted bots + 17 books, player reset to `player 1500 / 0`).

## Verification status (last run)

| Check | Result |
| --- | --- |
| `tsc --noEmit` | clean |
| Audit unit checks (2026-12-13) | Passed defaults, lichess, matchmaking-analysis, quality, timeout and smoke |
| Audit Playwright checks (2026-12-13) | Passed defaults, repairs, lichess-browser, tournament-human, postgame-browser and arena against the production build |
| `vite build` | pass — 2026-12-13 production build in `test-artifacts/lichess-build` |
| Lichess Stats | 2026-12-13 passed `lichess.ts`, `lichess-browser.mjs` (mock API, real Lite), `matchmaking-analysis.ts` and `quality.ts` |
| Playwright `tests/mobile-review.mjs` (390×844, touch) | pass — the finished game on a phone is the review shell: no page header, one scoresheet strip, `.mobile-review-bar` with four arrows at the board's lower right, the report panel and the charts; the page cannot scroll (`844/844`); `boardMustNotMove` around step back / first / forward / latest, a scoresheet chip, a chart bar and a panel scroll (board box identical, `scrollY` 0); the panel is the scroller (`overflow-y: auto`, `scrollHeight 534 > clientHeight 207`, ≥150 px); two `.remaining-line` polylines with ≥3 points, White's all above the axis and Black's all below, both at full clock, readout ending `left` |
| Playwright `tests/mobile-play.mjs` (360×800, touch) | pass — the focus screen is untouched (no header, no panel, no charts, both player lines/clocks/ratings, the strip pinned right and overflowing at 9 plies, the finger drag plays `e4`) |
| Playwright `tests/postgame-browser.mjs` (desktop) | pass — with the overlay assertion (`.times-chart-svg .remaining-line` = 2 on the Move Times tab), the SF19 d20 summary, the Advantage chart, Copy PGN with `[%eval`/`[%clk`/`[%emt`, random-match rotation, and the zero-scroll fit at 1440×900 and 1366×768 all unchanged |
| Playwright `tests/browser.mjs`, `tests/drag.mjs`, `tests/premove.mjs` | pass — live play notes and PGN, the review's Copy FEN/`f`, drag and the three premove flows, no page errors |
| `tests/quality.ts` | pass (band thresholds, smoothing, monotone rank curve, mixture, 4,000-draw sampler, persistence, endgame eval, guard reach + material tier, engine-measured loss + noise-free guard) |
| `tests/modelv2.ts` | pass (layout F=288 / 146 base / 140 slopes for 36 motifs, 4/2/1 phase axis, sparse rows incl. phase mirroring + progress + out-of-MPV + "not listed" trajectory, win% scale, blindness shrinkage/rates/context/calibrated keeps, gate invariants, sampling + seeded simulation, training-vs-honest views, legacy short weights, λ slopes, synthetic phase sign-flip and motif learning, game-grouped folds + 3-fold λ tuning + CV, **coverage maths** — `coverageOf` on `[0.5, 0.3, 0.2]` (index 1 inside, index 2 outside), the exact boundary, a hero outside the pool, tie-breaking, `playedAgreement` 3/4 + 2/4 — the **two-word motif mask** (bit 31 readable, bit 32 in word 1, `hiddenMotifIndices` on word 1), the **six ported predicates** each pinned on and off, `fitV2Model` report incl. the monotone ladder with `coverage(1) === inPool` and a draw table that matches it to 1e-12, `decideBotMove` v2 path with a fake engine + engine-failure fallback, `normalizeBot` v2 persistence/clamping) |
| `test-artifacts/v2-probe.ts` (scratch) | measured — real Stockfish under Node on `tests/fixtures/sample.pgn`: 11 positions, 14 candidates/position, 0.13 s/position (depth 8), CV curve 5→1.6435 … 100→1.6652, gate sweep chose floor 5 (gated mean 0.85 vs ungated 1.04 win%), model 9.8 KB |
| Playwright `test-artifacts/builder-v2.mjs` | pass — builder v2 → PGN + 12 positions / skip 1 → real depth-12 build → report (3 severity rows) → save → bot appears in the library |
| Playwright `test-artifacts/builder-v2.mjs` (after the agreement work) | pass — the report reads agreement 100 %, four coverage cells `100 % / 1.5 moves / 100 % pool / 71 % as played`, the ladder `50% → 100% (1.2) · 75% → 100% (1.5) · 90% → 100% (2.6) · 100% → 100% (14.0)` with the played move 1.0 down the list, a **held-out draw of 11 rows**, the severity table still exactly 3 rows (scoped to its own card), and save → library. The 71 % is the point of reporting `played`: the gate and the temperature draw move weight off the argmax even when the model's top pick is always right on this tiny fixture. Screenshots `v2-agreement-cards.png` / `v2-heldout-draw.png`. Fixed two stale selectors on the way (the PGN file input is no longer the only `input[type=file]`, and the severity table now shares the page with the draw table) |
| Playwright `test-artifacts/v2-live-play.mjs` | pass — save a v2 bot, play it as Black: book move 1, then the model answers `1…e5 2.Nf3`-style with `clock 10:10 / spent 0.7 s / motif / model v2 · 91% · SF #1 · gate 5` (this is the only check that exercises `BrowserEngine.searchScored` with PV + trajectory) |
| Playwright `test-artifacts/polish-check.mjs` | pass — backup-seeded v2 + legacy bots: v2 card → Bot builder v2 (`model v2` chip) and legacy card → v1 builder; the v2 book section has attach/upload/generate; the inspector on the 28.Qxh5 FEN returns 10 candidates / 9 gated / 50 pills / 4 notes with `Qxh5` the favourite; Copy FEN + flip work in both the inspector and a 200 ms tournament's review (`f`) |
| `test-artifacts/qxb7-check.mjs` (scratch) | measured — the reported FEN is ply 50 of the reported PGN (right after `25.Bxb7`); Stockfish 19 MultiPV 10 at d13–14: `Qxb7 +1.95`, every alternative `−3.2 … −4.4`, so no engine-scored path can play `25…b5` (the game's move came from the v1 fallback that the `reclaimStale` + `fallback` fixes now prevent and report) |
| Playwright `tests/arena.mjs` (after the engine changes) | pass — real 2-bot tournaments with real Stockfish workers, ratings persist across a reload, saving keeps Elo, backup round-trip, no page errors |
| Playwright `test-artifacts/polish-check.mjs` (pool parity) | pass — inspector on the 28.Qxh5 FEN now reports **14 candidates / 13 gated / 65 pills / 5 notes** (`d12 × 10 lines + 4 discovered`), and a live Play move through `BrowserEngine` reads `Clock 10:05 / spent 0.7s / motif / model v2 · 79% · SF #1 · 14 cand · gate 5 (−2)` |
| `tests/modelv2.ts` (slider block) | pass — the reported play weights respond to every Play-style slider: leak 0 → below-floor move at 0 % / keep-chance 0, leak 60 → weight > 0 with `keepChance ≈ 0.6 ± 0.08`, weights stay a distribution, floor 0 gates a move floor 60 keeps, randomness 0 vs 100 sharpens/flattens, blindness alone (miss rate 0.5) can keep a move; `temperedSubset` matches a 4 000-draw frequency check and is what `sampleIndex` draws |
| `test-artifacts/rxf2-budget.ts` (scratch) | measured — the 2026-12-06 `Rxf2` FEN, depth 12 · multipv 10 · Hash 16, budget sweep 300/600/1000/2500 ms: **Full** (`single`) ranks `Rxf2` #1 (0.00) with Rh8+ second (−3.36); **Lite** (`lite-single`) ranks `Rxc1` #1 (+3.28) with Rxf2 second (+0.53); both reach d12 in ~100 ms and neither emits a single `upperbound`/`lowerbound` line |
| `tests/modelv2.ts` (budget + telemetry block) | pass — the ranked pass takes the whole budget (2 500 ms in, 2 500 ms out) while the discovery scan gets 120 ms and off-list pricing 200 ms; `V2_MIN_BUDGET_MS` floors a v2 bot at a "Thorough (1000 ms)" event (a real `playGame` gives every move ≥ 2 500 ms) and a legacy bot still obeys a 200 ms cap; every move records `engineBuild`; `toModelLine` prefers the realised depth; the note carries `d8` and the decision records `searchMs` / `engineBuild` |
| Playwright `test-artifacts/polish-check.mjs` (after the budget/telemetry change) | pass — live v2 move reads `Clock 10:05 / spent 0.7s (2.5s search) / motif on lite / model v2 · 11% · SF #2 · 14 cand · d8 · gate 5 (−2)`; inspector still 14 candidates / 13 gated / 65 pills with the build named in its first note |
| Playwright `test-artifacts/slider-check.mjs` | pass — seeded v2 bot, real Stockfish: baseline `Qxh5 100.0%`/13 gated → **leak 80 %** `Qxh5 96.7 · Bb4+ 2.9 · Rf4 0.2 …` ("9 below-floor moves can leak in") → **T 2.00** `Qxh5 80.2 · Bb4+ 10.8 …` → **T 0.50** `Qxh5 99.9 …` → **floor 60** 0 gated `Qxh5 95.8 …` (re-run after the budget/telemetry change) |
| `test-artifacts/inspect-sliders.ts` (scratch) | measured — engine-free fitted model: leak 0 / 10 / 50 % moves the gated move 0.0 → 0.2 → 0.9 %, randomness 0 / 55 / 100 moves the favourite 82.6 → 64.3 → 59.6 % |
| `tests/layout.mjs` | still fails on this machine at the **pre-existing** Storage-overflow assertion (`1013 > 900 px`, it was `987 > 900` before this work). Measured separately: the sidebar's nav ends at 486 px in a 768 px viewport and the page fits exactly (`768/768`, `900/900`), so the extra nav row does not cut anything off |
| `tests/features2.ts` | pass (search-ply breadth curve, slider → reply counts 2..14 / 4..20, width↔depth budget, long-clock budget: 11 s plans 11 plies at breadth 50 / 10 at 100 and its ceiling is `MAX_SEARCH_NODES`, the ceiling hands over exactly at `NODE_CAP_BUDGET_MS`, a 2.6 s budget still asks for 239 200 nodes and a 200 ms cap for 19 780, legacy + quality migration, premove, arena pairing, API filters, rollouts) |
| `tests/tactics.ts` | pass (verified mate, quiet depth, K+P conversion, Qxh5 over Rxf6/Rf4, engine-score lookup, measured-loss gating, undo-pool stress, unsearched-root honesty, long-clock depth 9/11 plies at 11 s vs 7/10 at 2.6 s, telemetry `qShare` / `realisedWidth` / `nodesPerMs`, clock/cancel) |
| `tests/material.ts` | pass (option B: perft 20/400/8902 vs chess.js, identical scores at d5, determinism, 100 = no pruning, 12-ply clamp, clock-derived budget — a 53 s slice completes **12/12 plies**, `GATE_SAFETY_MS` is the only absolute ceiling, a 3+2 slice and option A's 12 s cap are byte-identical — Qc2 gated / Rf4 kept, attack + defense thresholds, SF #1 exemption, mate-in-one, cancellation, legacy → A / new → B, `maxThinkSeconds` default 1200 / clamp 3600, replay determinism, and **endgame conversion**: the reported threefold-draw position now mates with zero repeated positions, K+R vs K ranks by the plan, the `Rh2…Rh1` shuttle is penalised, `repetitionPenalty` cases) |
| `tests/smoke.ts` | pass (5 games, 65 book moves, 36 motifs, `onMove` progress plies, `onActivity` watchdog arming, stall-limit scaling, clocks, backup round-trip) |
| `tests/rating-fit.ts` | pass (gauntlet, Elo, `mbot_`, SF-fit, 32 puzzles, backup) |
| `tests/matchmaking-analysis.ts` | pass |
| `tests/tactics.ts` | pass (… plus option A reports `onActivity` beats while it searches) |
| `tests/material.ts` | pass (… plus the material gate reports `onActivity` beats while it searches) |
| `vite build` | pass, single-file `dist/index.html` ≈ 3.74 MB |
| Playwright `test-artifacts/gauntlet-pause.mjs` | pass — gauntlet at 4× (stall limit 30 s), paused for 35 s after move 7: status stayed `PAUSED … 1 in play`, then resume → DONE 2 of 2 with both games ending `by move limit`, no `technical` record (the reported false adjudication) |
| `test-artifacts/heartbeat-probe.ts` (scratch) | measured — a 12 s slice on the Qxh5 position at d12/breadth 100 beats at worst every **19 ms** solo (B) / **26 ms** (A) and **114 ms** with two lanes sharing the main thread, i.e. a 500× margin under the 60 s limit |
| Playwright `test-artifacts/gauntlet-clock.mjs` | pass — clock mode, hero vs 1 opponent × 4 → "2 in play · move 9 · 2 queued" heartbeat → DONE 4 of 4 in 18 s at 4×, 4 review rows, no stall (re-run with the 12 s search ceiling: fast events keep their behaviour) |
| Playwright `test-artifacts/adjudication-report.mjs` | pass — boot build stamp, Data & storage stamp, seeded adjudicated game shows the message + stack and the copy button |
| Playwright `tests/browser.mjs` | pass — live play (book move + motif move with its note), PGN `[%clk]`/`[%emt]`, calibration report, builder profile, book attach, backup, IndexedDB reload, Black-side book opening, clock forfeit; no page errors. Two stale assertions fixed first: `.calib-report .calib-stats` matches three blocks since the band comparison landed (needs `.first()`), and two `page.goto` calls hard-coded `:5173` instead of `TEST_URL` |
| `test-artifacts/long-budget.ts` + `depth-curve.ts` (scratch) | measured — long clock plans 11 plies at breadth 50/65 and 10 at 100; completes 8–9 / 7–9 / 6–7 and now uses the whole budget (1.2 M nodes where the old formula stopped at 1.01 M); the 2.6 s regression is identical (6/10, 7/10, 7/10 — 100: 6/8, 6/8, 7/8); Qxh5 still chosen, Rf4 still refuted by Qd5; telemetry `qShare` 75–93 %, `realisedWidth` 8.5/10.3/13.6 vs configured 8/10/14 |

| `tests/defaults.ts` | pass — the shipped `public/defaults/workspace.json`: 16 bots (16 fitted v2 models), 17 books / 297 KB, unique ids, every `bookId` resolves, all 16 books answer 1.e4 (`bookOptions`), the file stores `player 1500 / 0`, export→import keeps every rating / game count / book link / model, a dangling book link is rejected |
| Playwright `tests/defaults.mjs` | pass — fresh origin on the built bundle (`vite preview` → `dist/`): Data & storage reads **16 personalities / 17 opening books / 123 rated games**, player `1500 · 0`; opponent list `mbot_spear6000 (1641)` …; ladder head `1641 / 1566 / 1536`; export keeps all 16 Elo and the default profile; the seeded bot answers `Clock 10:05 / spent 0.2s / book`; reload keeps exactly one copy |
| Playwright `tests/drag.mjs`, `tests/premove.mjs`, `tests/study-session.mjs` (shipped library, `boot()`) | pass — drag move on a v2 bot; premove queued during its think and played automatically; two practice sessions vs `mbot_kuang` → `mbot_spear6000` with 2 games in one download |
| Playwright `tests/rating-browser.mjs` (classic fixture, `seedClassic()`) | pass — `mbot_the_positionalist / attacker / improviser` handles, rated game 1500 → 1480, 4-game gauntlet, puzzle suite 18/32; the v1 builder is opened from the library card (its sidebar entry is hidden), which also fixes that suite's pre-existing nav failure |
| Playwright `tests/arena.mjs` (classic fixture) | pass — study PGN with `[%clk]`/`[%emt]`, a 1-game tournament from two selected bots, standings + ladder, "Saving a bot keeps its Elo", backup fields `1500/1 1500/1 1500/0`, no page errors |
| Playwright `tests/tournament-human.mjs` (classic fixture) | pass — human round robin `RUNNING 2 of 3 games`, Bot Arena 2 games / 3 entrants, recalibrated ratings |
| Playwright `tests/browser.mjs` (classic fixture) | pass — live play (book move + motif note), PGN annotations, calibration, the v1 builder via the library's **New bot**, book attach, 4 bots / 2 books backup, IndexedDB reload, Black-side book opening, clock forfeit |
| Playwright `tests/tactics-browser.mjs` (classic fixture) | pass — v1 builder from the library card, tactical depth `End` equals the slider's own max (12 for option B; the old hard-coded 11 was stale), mate-in-two puzzle `12 of 12 plies reached`, save + reload |
| Playwright `tests/chesscom-browser.mjs` (classic fixture) | pass — chess.com month fetch against a routed API, bullet excluded; the v1 builder is reached from a library card |
| Playwright `tests/shots.mjs` | pass — study screenshot taken on the shipped library |
| Playwright `tests/layout.mjs` | still fails on the pre-existing Storage-overflow assertion (`1013 > 900` at 1440×900; Play measures 900/900) — unchanged by the seed work |
| `vite build` | pass — `dist/index.html` 3,882.86 kB **plus** `dist/defaults/workspace.json` (854,644 B); the seed is not inlined into the bundle |
The Storage-overflow assertion inside `tests/layout.mjs` fails on this machine (987 px > 900 px) and is
unrelated to the quality/blunder work; the builder assertions added to that file were verified with the
scratch check above.


Default tactical depth was raised 3 → 7 after this table was first written; all five unit suites and
the production build were re-run afterwards and still pass.

## Known issues / rough edges

- OAuth and game exports were mocked in browser tests. The real Lite worker ran. A live Lichess
  account and Stockfish Full have not been exercised in this workflow.
- Timeout adjudication detects material limitations. It cannot prove every position with locked pieces is dead.
- Profile transactions merge concurrent changes. Editing the same bot in two tabs still has no conflict editor.

- **The phone review's report pane is short.** It is ~207 px on a 390×844 phone, 193 px at 360×800 and 141 px
  at 360×640 (where the board itself shrinks to 210 px). Lichess buys the pane more room with a collapse
  chevron on the board; we do not have one yet, so roughly half the report — the move list, or the analysis
  summary, depending on where it sits — is a scroll away.

- **A long search runs on the main thread.** A 10–12 s move is cooperative-yielded every 8 ms, so the tab
  stays responsive-ish but visibly slow during live play — and since 2026-12-04 live play really does use
  the clock's allocation (a 15+10 bot move is ~10 s; the old `App.tsx` 5 s cap is gone), so live games on
  long controls now *feel* like long games. Moving the tactical search into a worker is the real fix and is
  out of scope; the tournament stall watchdog (`gameStallLimitMs`, 120 s / speedScale) is re-armed by every
  committed move, so a long search cannot trip it.
- **The node ceiling is a formula only below 3 s.** Above `NODE_CAP_BUDGET_MS` the deadline decides and the
  cap is `MAX_SEARCH_NODES`, which means a long move's node count now depends on machine speed (measured
  842 k–1.2 M over 11 s on the same position). Depth follows throughput, which is the point of Phase 0, but
  it also means "the same position searched at 11 s" is no longer bit-reproducible across machines.
- **Phase 0 is depth-neutral on its own.** At 11 s the standard positions complete 8–9 / 7–9 / 6–7 plies
  before and after; what changed is that the clock is actually spent (1.2 M nodes instead of 1.01 M) and
  that throughput can convert into depth. Until Phase 1/2 land, a long move is simply slower for the same
  horizon.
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
23. **The clock decides; the search says where the nodes went (2026-12-04, Phase 0).** The budget was
    capped three times over: `computeSearchBudget` at 5 s, the node formula at 420 k, and — the one nobody
    had counted — `App.tsx` hard-capped a deep bot's *live* move at 5 s
    (`tacticalDepth >= 6 ? 5000 : 2800`), so the 12 s ceiling added earlier never applied in a real game.
    Live play now passes `thinkTimeMs × .86` bounded by `remaining·.2`, exactly like the tournament runner;
    shallow bots keep their 2800 ms cap. The node ceiling is the planning formula below
    `NODE_CAP_BUDGET_MS` (3 s) — byte-identical, so 2.6 s still asks for 239 200 nodes and a 200 ms cap for
    19 780 — and the `MAX_SEARCH_NODES` safety net above it, so the deadline decides; a long search now
    spends its whole budget (1 200 000 nodes at 11 s instead of the 1 012 000 the formula allowed in 9.3 s).
    `result.debug` reports `realisedWidth`, `qShare` and `nodesPerMs`: measured 8.5 / 10.3 / 13.6 realised
    children against configured 8 / 10 / 14 at breadth 50 / 65 / 100, with 75–93 % of nodes in quiescence.
    Depth did **not** move (8–9 / 7–9 / 6–7 plies at 11 s before and after) and the reported position still
    plays 28.Qxh5 with 28.Rf4 refuted by 28…Qd5 — Phase 0 is the enabler, not the win: it removes the
    ceiling that would have swallowed Phase 1/2's throughput gains. `tests/browser.mjs` had also gone
    stale (it is not in the verified set): `.calib-report .calib-stats` matches three blocks since the band
    comparison landed, and two of its `page.goto` calls hard-coded `:5173` instead of `TEST_URL`. Both fixed,
    and the suite now passes end to end.

24. **Eval blindness retired for the v2 policy (2026-12-05).** The "no eval leakage" promise was the thing
    blocking human-like play: a bot that cannot read the engine's scores cannot reproduce a player who *does*
    read them, roughly. Bot builder v2 therefore ships a second policy — the BinProp move model — in which the
    scored MultiPV list is the observation and the player is a distribution over it. Honesty moved from
    blindness to measurement (game-grouped holdout, play-time-reproducible features, a gate chosen by matching
    the player's severity table), and **v1 is untouched**: `tuning.policy` is absent on every existing bot, so
    nothing about how they play changes. Deliberate decision (user, same day): **no tactical search on the v2
    path** — the model plus the gate is the whole policy, their mistakes included; a failing engine falls back
    to the v1 pipeline rather than failing a move. Ported faithfully but re-based on this app's own pieces: the
    4/2/1 phase axis (not `MATERIAL`), our 30 motif predicates (no FEN turn-flip), our Lichess curve, our
    `BrowserEngine`/`PostGameAnalyzer` (extended with PV + trajectory + `searchmoves`), our PGN sampler and
    Polyglot books. Reference numbers from the artifact: 51.6 % honest agreement vs 44.8 % for "always SF #1";
    its calibrated bot scored between "raw" and "clean" in its own tournament. Local verification:
    `tests/modelv2.ts` (engine-free, 12 areas), `test-artifacts/v2-probe.ts` (real Stockfish under Node) and
    `test-artifacts/builder-v2.mjs` (Playwright build → report → save → library). All existing suites,
    `tsc --noEmit` and `vite build` (3 793.70 kB) pass afterwards; the only test repair was `tests/browser.mjs`
    needing `exact: true` for the now-ambiguous "Bot builder" nav button.

**Verified live in the browser** (`test-artifacts/v2-live-play.mjs`): a saved v2 bot opened with a book move,
then answered the model's own choice in **0.7 s** — `clock 10:10 / spent 0.7 s / motif / model v2 · 91% ·
SF #1 · gate 5`. That run is the only one that exercises `BrowserEngine.searchScored` with the new PV +
trajectory options (the builder uses `PostGameAnalyzer` instead), so both engine adapters are now proven.

25. **Troubleshooting pass on the v2 workshop (2026-12-06).** The user asked for the things that make unwanted bot
    behaviour diagnosable, and for the v2 screen to be self-sufficient:
    - **Bot builder v2 got a book section** (attach / upload `.bin` / **Generate .bin** with max ply + *Target only*),
      using the same `createBook` the v1 builder and the Books screen use. The silent auto-book on save stayed, but its
      population was corrected: it passed `null` (every player's moves) for the one-player mode, so the book could
      play lines the model never trained on; it now always passes the sample selector.
    - **A position inspector** closes the loop: FEN → small board → **Inspect** runs the *play* pipeline through
      `PostGameAnalyzer` and reports per candidate the model weight, the repetition discount, the gate verdict
      (with the "could slip through" probability), the play weight, motif pills (dashed = hidden at the end of the
      PV) and a `w · x` breakdown per feature family, plus a plain-language summary. `play.ts` grew
      `gateConfigFor` + `planV2Candidates` so the inspector and `decideV2Move` share one pipeline; the inspector's
      gate is deterministic (fixed RNG that never leaks) so a report is reproducible.
    - **Library routing** now respects the policy: a card whose bot carries a v2 model opens Bot builder v2 with that
      model loaded (the workshop is keyed by bot id so a different bot remounts into a fresh draft), and the card
      shows a `model v2` chip. The v2 nav item still starts a blank, model-less workshop.
    - **Game review** (tournament **and** study) gained **Copy FEN** for the displayed position and **`f`** as a flip
      shortcut alongside ←/→/Home/End; the Play board also accepts `f`.
    Verified with `tests/modelv2.ts` (new inspector block: play weights are a distribution over survivors, `w · x`
    splits exactly across families, a below-floor move is gated with weight 0, pills are signed and hidden motifs are
    flagged, temperature comes from the randomness slider) and `test-artifacts/polish-check.mjs` (backup-seeded v2 bot:
    library → v2 builder, book section present, inspector on the 28.Qxh5 FEN reports 10 candidates / 9 gated / 50
    pills / 4 notes with `Qxh5` the favourite, Copy FEN + flip, then a 200 ms tournament whose review flips with `f`
    and copies its FEN). All unit suites and `vite build` pass.

26. **The 25…b5 report: a silent fallback, fixed (2026-12-06, later).** A v2 bot played `25…b5` in a position where
    the inspector — and Stockfish 19 (`+1.95` for `Qxb7`, `−3.2 … −4.4` for everything else) — says `Qxb7` is the
    only playable move. The inspected FEN was confirmed to be ply 50 (right after `25.Bxb7`), so the question was
    why the model's 100 % pick was not played. Root cause: `BrowserEngine` threw `'Stockfish is busy.'` whenever a
    request was still in flight, which happens when a game is paused/stopped (the request lives until `bestmove`)
    and the pool hands that worker to the next lane; `bot.ts` swallowed the v2 failure, the v1 path ran on the same
    poisoned engine, its scored pass failed too, and the move was chosen **score-blind**. Fixes: `reclaimStale()` in
    `engine.ts` (resolve the abandoned request empty, then restart the worker — never throw, never reject, so there
    is no unhandled promise and no stale `bestmove` can resolve the new search), `engine.stop?.()` before
    `pool.release(engine)`, a recorded `BotDecision.fallback` (plus one retry at half budget) that the move note
    prints as `model v2 fell back: …`, `isV2Bot()` (flag **and** model) for routing/chip/tooltip, `policy: 'v2'`
    forced when the workshop saves a model, and an inspector that reports its pass shape (`d12 × 10 lines`) plus both
    scope limits (book moves never reach the model; no game history ⇒ no repetition prior). Verified with
    `test-artifacts/qxb7-check.mjs` (PGN replay + Stockfish MultiPV), the new `fallback` assertions in
    `tests/modelv2.ts`, `tests/arena.mjs` and `test-artifacts/polish-check.mjs`.

27. **The candidate pool: 10 → 14 (2026-12-06, latest).** The user asked why the inspector showed 10 candidates when
    the model was trained with 10 MultiPV + 4 discovered off-list moves. Two answers: the inspector passed
    `discover: 0` (a speed choice), and — the real bug — **live play could not price its extras at all**.
    `analyseCandidates` built them and asked for a batched `searchmoves` call, but `createPlayAnalyser` forwarded only
    `wantPv`/`trajDepths` and `BrowserEngine.searchScored` had no `searchmoves` option, so that call re-ran a plain
    4-wide MultiPV search and dropped everything outside it. A v2 bot therefore played the 10 MultiPV lines only, the
    `out of MultiPV` column was dead at play time, and ≈40 % of every v2 move's budget (25 % shallow scan + 15 %
    pricing) bought nothing. Decision (user): full train/serve parity — "mimic humans as feasible as possible".
    Fixes: `searchScored` accepts `searchmoves` and emits it only when non-empty (all existing callers byte-identical),
    `createPlayAnalyser` forwards it, `V2Engine` typed for it, the move note reports `· 14 cand` when the pool is
    wider than MultiPV, the inspector passes `discover: model.discover` and labels extras `discovered`. Measured in a
    real browser (`polish-check.mjs`, seeded `depth 8 · multipv 10 · discover 4`): inspector **14 candidates** with
    `+ 4 discovered` in its notes, and a live Play move through `BrowserEngine` reading `model v2 · 79% · SF #1 · 14
    cand · gate 5 (−2)`. `tests/modelv2.ts` now asserts the three-call contract and the `searchmoves` forwarding.

**Known, pre-existing:** `tests/layout.mjs`'s Storage-overflow assertion still fails on this machine
(`1013 > 900 px`; it measured `987 > 900` before this work). The new nav row is not the cause — the sidebar's
nav ends at 486 px in a 768 px viewport and the page height fits exactly at 1440×900 and 1366×768 — but the
number did grow by one row's worth of slack.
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

28. **The Play-style sliders report as well as play (2026-12-06, latest).** The user reported that in Bot builder v2
    "nothing happens" when moving *Leak through the floor* or *Move randomness*, while *Blunder floor* visibly changed
    what was gated. The live policy was already correct — `decideV2Move` passes every slider through `gateConfigFor`
    into `applyGate` and `sampleIndex` — so the fault was the inspector, twice over: it gated with a **fixed RNG**
    (`() => 1`), which can never leak or blind-pass, so below-floor moves were always 0 % no matter what the leak
    slider said; and it reported the pool **before** the temperature draw, so `p^(1/T)` existed only in a caption.
    Decision: the inspector reports the **chance a move is played**, averaging 512 seeded gate draws and the
    temperature step (`playWeight`, sums to 1, plus `keepChance` per row), and keeps the single-draw modal verdict for
    row styling and wording. `temperedSubset` was extracted so `sampleIndex` and the report share one definition of
    `p^(1/T)`, and `missSourceFor` so the report and the policy price blindness with one object. The sliders also
    display the **effective** gate values (explicit slider, else `model.calibration`) — the old `?? 0` default showed a
    fitted 50 % leak as 0 %. Measured in the browser (`slider-check.mjs`): baseline `Qxh5 100.0 %` → leak 80 %
    `Qxh5 96.7 · Bb4+ 2.9 · Rf4 0.2` → T 2.00 `Qxh5 80.2 · Bb4+ 10.8` → floor 60 0 gated. Repetition penalty stays a
    no-op in a report by design (no game history ⇒ no repetition prior), which the first note already states.

29. **The Rxf2 report: two hypotheses measured out, the budget and the build recorded anyway (2026-12-06, latest).**
    Batman's tournament game on `6k1/1p4p1/3B4/1KP5/P3rp2/8/1P3r2/2r2R1R w - - 0 34` played `34.Rxf2` and its tooltip
    said `model v2 · 82% · SF #1`, while the builder's inspector on the same FEN put `Rxc1` at 82 % and `Rxf2` at 1.3 %.
    Measured, not guessed, and both first explanations died:
    - **budget/depth** — the "Thorough (1000 ms)" cap gave the rank pass ~600 ms, but this is nearly a 5-piece ending:
      d12 completes in ~100 ms and every budget from 300 to 4000 ms returns the same move;
    - **different engine builds** — Full does rank `Rxf2` first where Lite ranks `Rxc1` first by 3.3 pawns (a real,
      measured hazard, now documented and named in every note), but **the user was on Lite for both**, so it is not the
      cause here.
    Also checked: bound `upperbound`/`lowerbound` lines parking a wrong move at rank 1 — the analysis adapter rejects
    them and the play adapter only guards the *trajectory*, a genuine asymmetry, but **zero** bound lines came out of
    that search, so it is a suspicion with a probe behind it, not a confirmed bug. `SF #1` is `cands[0].rank` — "first
    line the play adapter returned" — and a clean Lite search never returns `Rxf2` first, so the **play-time engine
    output itself was anomalous**. Leading suspect: the pre-2026-12-06 worker-reuse class (`searchScored` wrote every
    `info` line into whatever request was current, with no request id), which was fixed the day *after* this game
    (`reclaimStale`, `engine.stop?.()` before release, recorded `fallback`).
    Shipped because of it (the user's framing: "show the true performance of our bots in these bot vs bot tests"):
    - the v2 ranked pass takes the **whole** budget (`createPlayAnalyser` gave it 60 %, i.e. 600 ms of a 1000 ms
      "Thorough" cap) and the follow-ups run on 120/200 ms floors; `V2_MIN_BUDGET_MS = 2500` floors v2 decisions in
      arena **and** live Play, before the clock clamps and `/ speedScale`, because that is the inspector's own pass
      length;
    - `ScoredLine.depth` carries the **realised** depth into `toModelLine`, so the note prints `d9` and the inspector's
      `d12 × 10 lines` stops being the request;
    - the budget and the build are recorded (`BotDecision.searchMs`/`.engineBuild` → `GameMove`, `PlayedGame.searchCapMs`
      /`.speedScale`, `MoveRecord`), the review tooltip reads `spent 8.9s (2.5s search) / motif on lite`, and the
      inspector names its build and says it is a fixed reference pass. `isV2Bot` moved into `bot.ts` so the UI, arena
      and live play share one rule.
    Verified: `tests/modelv2.ts` (whole-budget / floor / legacy-cap / `engineBuild` / realised-depth assertions),
    `smoke`, `quality`, `features2`, `tsc --noEmit`, `vite build` 3 818.85 kB, `polish-check.mjs`
    (`spent 0.7s (2.5s search) / motif on lite / … · d8 · …`) and `slider-check.mjs`.

30. **A bot library you can carry: *Save all bots* / *Load bots* (2026-12-09, latest).** The builder could share one bot;
    the library could only be moved as a whole backup (which replaces everything, books and profile included). Now
    `src/lib/botPack.ts` defines a **bot pack** — `motif-chess-studio/bot-pack` **v2**: every bot's profile minus
    `id` / `createdAt` / `updatedAt` / `bookId` (no dangling links, no local history) with `rating`, `games_played` and
    the frozen `modelV2` kept, **plus `books`** — the Polyglot `.bin`s base64-encoded (`encodeBookData`, the encoder
    `exportWorkspace` uses, now shared in `storage.ts`), one copy per book, linked by an entry's `book` key.
    `botPack(bots, books)` builds it and `readBotPackFile()` reads it (and returns `warnings`).
    **Why books:** the user's follow-up — *"can user B get magnus **and** magnusbook?"* — and the answer was no: a v2 bot
    without its book plays Stockfish's first choice, because the model never learned the first `skipMoves` moves. Loading
    matches a book by **content** (`sameBook`), so a second load reuses the `.bin` already there, 32 duplicated bots share
    17 books, and a same-named but different book becomes `Name (2)` (`uniqueBookName`); only books an accepted bot opens
    with are saved. A `.bin` that will not decode costs the book, not the bot, and says so in `warnings` + the toast.
    Reading also accepts one *Share bot* file, a bare model, and a whole `motif-chess-studio` v2 backup (its bots **and**
    books, with the backup's `bookId` becoming the file's `book` link), so three different files reach one button; every
    entry goes through `normalizeBot` in `entryFrom`, with tuning read through a key whitelist and an **unreadable model
    refused by name** instead of being silently downgraded to the legacy policy. Loading merges: `planBotImport` marks a
    conflict by `mbot_` handle (default `ignore`, because doing nothing must never lose a saved bot) and
    `applyBotImport({ items, bots, books, existingBooks })` writes `ignore` / `replace` (keeps the record's id and
    creation date, takes the file's book and keeps the attached one only when the file has none; everything the file
    carries is overwritten, Elo included) / `duplicate` (new id, `Name (2)` via `uniqueBotName`, which renames against
    **handles**, not names, since `botUsername` cuts its slug at 20 characters). New
    `src/components/BotImportDialog.tsx` is the file-copy dialog — per-conflict Ignore/Replace/Duplicate, the book each
    bot arrives with, plus **Do this for all N conflicts** — and it only opens when something actually conflicts.
    Library toolbar: `Save all` and `Load` (`.board-tool`, labelled) beside the mass create/edit icons; the loader writes
    the books through `saveBook` and the bots through `saveBot`, toasting `Bots loaded — 3 added · 2 opening books`.
    Verified: new `tests/botpack.ts` (format, no profile/ids, Elo travels, the book carried once with its bytes intact,
    round trip, book reuse, same-name renaming, all three answers, the in-file double, handle-window renaming, shared bot
    + bare model + backup sources, every refusal, a corrupt book losing only the book, and the clamps a hand-edited file
    hits), `tsc --noEmit`, `vite build` 3 914.26 kB, and `test-artifacts/botpack-check.mjs` (Playwright on the shipped
    16-bot library: save → 16 bots / no `user` / 16 books / 810 KB, dialog lists 16 conflicts with their books, *Do this
    for all* + Replace keeps the library at 16 and reuses all 17 books, Duplicate doubles it to 32 with `Spear6000 (2)`
    at ELO 1641 and no new `.bin`, the copy's builder reads `Attached: Spear6000 · opening`; screenshot
    `botpack-dialog.png`).
