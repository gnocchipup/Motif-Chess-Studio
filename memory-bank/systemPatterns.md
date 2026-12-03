# System Patterns

## Layout

```
src/
  App.tsx                 # single-page shell: view switching + Play/Library/Builder/Books/Storage screens
  components/             # ChessBoard, GameCharts, ReviewPanel, StudyLab, TournamentView, PuzzleCheck, ui atoms
  hooks/                  # usePersistentState, useRunners (tournament + study runners)
  lib/                    # all decision logic — no React imports, unit-testable
    bot.ts                # bot decision pipeline (book -> SF ranks -> tactical search -> band sampling)
    tactics.ts            # selective tactical search: budget, per-ply breadth, alpha-beta, quiescence, mate proof
    selection.ts          # band assignment + two-stage sampler (pure, injectable RNG)
    playerQuality.ts      # Lichess win% bands, rank-loss curve, band mixture (pure)
    qualityAssess.ts      # assessment pass: scored MultiPV per sampled position (analysis worker only)
    winPercent.ts         # the one Lichess win% / accuracy / classification definition
    tacticalGeometry.ts   # packed-board attack potential + static eval (GigaChess)
    motifs.ts             # 30 BinProp predicates, position features, 3-ply profiling
    timing.ts             # think-time model + clock bookkeeping
    storage.ts            # IndexedDB schema/CRUD, bot normalization/migration, backup import/export
    polyglot.ts           # real Polyglot hashing/book read/write
    engine.ts             # BrowserEngine: Stockfish 19 Lite/Full worker wrapper (rank order only)
    enginePool.ts         # parallel engines for tournaments/study
    arena.ts              # pairings, standings, runJobs, playGame loop
    gameAnalysis.ts       # post-game SF19 d20 evaluation, ACPL, accuracy, annotated PGN
    calibrate.ts, sfFit.ts, puzzleSuite.ts, elo.ts, identity.ts, matchmaking.ts, pgn.ts, premove.ts
  data/                   # tacticsSuite.json (32 Lichess CC0 puzzles)
tests/                    # tsx unit suites (*.ts) + Playwright browser suites (*.mjs)
memory-bank/              # this documentation
```

## Key flows

**Bot move** (`decideBotMove`, `src/lib/bot.ts`)
1. Polyglot book lookup → instant book move, no search.
2. Stockfish MultiPV pass (`searchScored`, depth ≥ 12, bounded by `sfBudget`): rank order **and** scores.
   The candidate filter trims the tail but keeps at least six survivors plus the two worst-ranked moves;
   candidates the engine measured as costing more than `blunderReach` are dropped from the search pool
   (the tail slots first) while at least two remain, so the tactical budget goes to playable moves.
3. `runSelectiveTacticalSearch` scores the survivors, runs the tree, then selects:
   - **measured bot** (`bot.quality` set): `chooseBandCandidate` samples a band from the player's mix
     (`mixBandWeights`), then style — motifs, salience, attack hint, static progress — picks inside it.
   - **unmeasured bot**: the pre-quality path (safety filter, then a softmax over `combinedScore`). Both
     paths treat an engine-graded loss past the guard's reach as unsafe.
   - No engine ⇒ `scores` is empty, `sfLoss` is undefined, and both paths behave exactly as before.

**Profiling population** (`src/lib/pgn.ts`): a `SampleSelector` (`player` / `all` / `winner` /
`loser`) is the single source of truth for which moves a profile learns from. `sampleColours(headers,
selector)` resolves the two sides once per game; `winner`/`loser` read the PGN `Result` tag (restored
in the parser, since chess.js derives it from the movetext termination) and a draw contributes
nothing. The same selector feeds calibration sampling and `createBook(..., selector)` for `Target
only` books, so the measured profile and the tests that judge it never drift onto a different
population. A bare player-name string is still accepted as `{ mode: 'player' }`.

**Move-quality model** (`playerQuality.ts` + `selection.ts`)
- Bands are the Lichess win%-drop thresholds from `winPercent.ts`, with the sub-1% cluster promoted to
  its own `top` band: `top` / `within5` / `within10` / `within15` / `blunder`.
- Assessment (`qualityAssess.ts` → `PostGameAnalyzer.evaluateMultipv`) scores the top 10 lines at depth
  12 per sampled position; `summarizeQuality` stores smoothed shares, mean loss, and the **measured
  `rankLoss` curve** (mean win% lost per Stockfish rank, forced monotone).
- Play time never reads a score for style: a candidate's estimated loss is
  `sfShare·rankLossOf(rank) + (1−sfShare)·lossFromOwnScore`, with `sfShare = sfPreference/100`, halved
  in endgames. When the scored MultiPV pass ran, the engine's measured loss replaces the rank curve
  (`measuredLossLookup`, 40 cp noise floor, mate = full swing) and our own search may raise an estimate
  but never lower it; scores that do not discriminate count as no measurement. Inside a band, quality
  uses a 0.35-pawn temperature and style uses `0.08 + randomness·2.15`.
- `mixBandWeights` = measured shares × `qualityShift` tilt × (blunder band scaled by
  `blunderFidelity`, the blunder guard and clock pressure); `fidelity` scales the whole mixture toward
  "top band only". A move that `allowsMate` and an unexamined root can never be selected.
- `blunderGuard` also bounds **severity**, not just frequency: `blunderReach(guard)` = `15 + (1−guard)·30`
  win% is a hard ceiling on the estimated loss (anything past it is unreachable while something inside is
  available), and a candidate whose `safety.materialLoss ≥ 2` is skipped while a materially safe candidate
  is inside the reach — the same "while an alternative exists" rule as mate. Without the material tier a fat
  measured blunder share reproduced literal piece hangs (see activeContext, 2026-12-04).
- Blunders are shaped to look human: `exp(-(loss-15)/8)` favours near-misses, and sharp positions or a
  short clock make them likelier. The move note names the band it was played from when it is not `top`.

**Selective tactical search** (`src/lib/tactics.ts`)
- `computeSearchBudget` derives `effectiveDepth`, `budgetMs`, `rootBreadth`, `quiescenceWidth`,
  `qPlies`, `maxNodes` from the tuning block + remaining clock + position complexity.
- **The clock is the budget.** `budgetMs` is
  `min(options.budgetMs, LONG_SEARCH_MS (12 s), remaining·0.22, remaining−30)` (times the tuning factor),
  and there is no other ceiling: live play used to cap a deep bot at 5 s in `App.tsx` *and* the search
  capped itself at 5 s, so a 15+10 clock searched exactly like a 3+2 one. `App.tsx` now passes
  `thinkTimeMs × .86` (bounded by `remaining·.2`) exactly as the tournament runner does.
- **Node ceiling: a formula below `NODE_CAP_BUDGET_MS` (3 s), a safety net above it.** At or below 3 s
  `maxNodes = budgetMs × NODES_PER_MS (92) × breadth scale`, byte-identical to the old behaviour (a 2.6 s
  budget asks for 239–299 k, a 200 ms cap for 19 780). Above 3 s `maxNodes = MAX_SEARCH_NODES` (1.2 M) and
  the **deadline** decides, because the fixed formula stopped a long search ~15 % short of its budget
  (1 012 000 nodes in 9.3 s of 11 s) and therefore hid every throughput win: a cheaper search just
  finished its node quota sooner at the same depth.
- `NODES_PER_MS = 92` is a deliberate *floor*, not a measurement: measured throughput is 76–170 k nodes/s
  (median ≈ 110 k) across the standard positions and runs, so the short-budget ceiling fires slightly
  before the wall clock and the last, incomplete pass is dropped rather than half-trusted. It is also what
  keeps short budgets byte-identical; the long-budget path does not use it at all.
- Search telemetry (`result.debug`) reports `realisedWidth` (mean children actually expanded per interior
  node), `qShare` (share of nodes spent in quiescence) and `nodesPerMs`, so "make the search cheaper" is
  measured rather than assumed. Measured on the standard positions: realisedWidth 8.3–8.8 at breadth 50
  (configured 8), 10.1–10.5 at 65, 12.6–13.9 at 100; qShare 75–93 %.
- Realised depth is `completedDepth`, and it lags `effectiveDepth` on a long budget: the tree is
  ~92 % quiescence nodes and the transposition table (24 k entries) saturates after ~450 k nodes, so
  each extra ply costs ~2.4× nodes (measured at breadth 50 on the start position: 460 k → 8 plies,
  644 k → 8, 1.01 M → 8). The move note prints both numbers (`d8 × ~8 (cap 11)`); never quote the cap
  as the depth.
- Root candidates are ordered by forcing-ness/SF rank, scored, and sliced to `rootBreadth`; a
  forcing tail (up to 3) is always appended.
- `negamax` widens/narrows per tree level from the **breadth curve**; in-check nodes keep every
  evasion; otherwise checks / promotions / material-winning captures survive pruning, and up to three
  **escapes** (a quiet move taking an attacked piece to a safe square, flagged with `isAttackedBy`) are
  kept too. The opponent's plies get a `+4` width floor, because the engine's blind spot is *their* best
  quiet resource — a defensive king move or a queen stepping away, which is what rated 28.Rf4/28.Rxf6 as
  winning in the 2026-12-04 gauntlet game.
- A per-search **transposition table** (exact/lower/upper bounds, keyed by the repetition key) skips
  repeated subtrees, and **null-move pruning** (R = 3, gated on non-pawn material) cuts quiet nodes.
  Mate-range scores are never cached, and ply 1 never takes a table hit, so proven lines keep their
  paths and the reply tree stays intact.
- `quiesce` continues captures, promotions and checks past the nominal horizon.
- The packed board needs one reusable undo clone per nested ply. The pool is `MAX_SEARCH_PLY`
  (`MAX_TACTICAL_DEPTH + 24`) and every recursive routine stops at `MAX_SEARCH_PLY - 1` with a static
  score — the cell count must exceed depth + pawn-push extensions + quiescence, or gigachess'
  `makeMove(word, undefined)` crashes with "Cannot read properties of undefined (reading 'words')".
- `proveMate` is a separate, check-only proof search that reports a mate only after verifying every
  legal defence (null moves are cues, never proof).
- Any limit/timeout raises a `LIMIT`/`PROOF_LIMIT` sentinel; partial passes are never mixed into
  final comparisons.
- **Endgame sanity (added 2026-12-03).** A draw scores `-clamp(static·0.5, ±1.2)` from the side to
  move (contempt), a position already seen in the line takes a further `REPEAT_PENALTY = 0.18` static
  penalty, and a root that returns to a position from the real game loses 1.1 priority. The root
  frontier reserves up to two slots for the highest static-progress quiet moves, so a passed-pawn push
  cannot be pruned out by forcing-move bonuses. `maxNodes` follows the clock
  (`~92 nodes/ms × breadth scale`) instead of a fixed formula: the old formula stopped after ~30k nodes
  with most of the budget unspent.
- `TacticalVariation.examined` marks roots that completed a search. Only those carry a score, a band or
  a safety verdict; unsearched roots are never chosen and never reported as "refuted".
- `tacticalGeometry.tacticalStatic` stays material + activity in the middlegame and adds endgame terms
  scaled by `phase = 1 − nonPawn/60`: passed-pawn advancement, a pawn on the seventh, doubled/isolated
  penalties, king centralisation, enemy-king edge distance, king proximity, and a mop-up term when the
  enemy has a bare king. Without those terms every quiet endgame move evaluates the same, which is what
  produced the circling.
- Speed/quality reference: `engineComparison.md` benchmarks this search against the material-only
  0x88 engine from Chess-Analysis-Lite and records why it was not adopted.

**Breadth curve invariant (important, recently corrected)**
The four tuning fields `breadthEarly / breadthMidEarly / breadthMidLate / breadthLate` describe the
**shape of the search tree**, not the phase of the game:
- anchors at plies **1 / 4 / 8 / 11** of the 1–11 depth skeleton (`BREADTH_ANCHORS`);
- rescaled to the depth actually searched (`breadthAnchorPlies`), so the last control is always the
  horizon (depth 5 → plies 1 / 2.2 / 3.8 / 5);
- `breadthAtPly` interpolates piecewise-linearly between them (0–100 settings);
- those settings buy **real reply counts**: interior `2 + b·0.12` → **2..14** (50 = 8, 65 = 10, 100 = 14)
  and root `4 + b·0.16` → **4..20** (`branchWidthAtPly`, `rootWidthFromBreadth`). The old
  `4.2 × (0.3 + b/100 × 1.4)` topped out at seven replies, so "calculates widely" was not expressible;
- `averageBranchWidth` sizes the budget, and `computeSearchBudget` **trades a ply for width**:
  while `averageBranchWidth^ceil(depth/2)` exceeds the node budget it drops `effectiveDepth` (floor 3),
  so the sliders cannot oversubscribe. The move note reports the realised shape (`d7 × ~10 (cap 10)`).
- `selectBranchChildren` is the only ordinary pruning helper — it keeps the ranked head, every
  `forcing` move (`mate || check || promotion || capture that wins material`) and up to three `escaping`
  moves (a quiet move that takes an attacked piece to a safe square).
- Do **not** reintroduce `fullmove`-based breadth. Labels/tooltips live in `BreadthControls` in
  `src/App.tsx` and must state the resolved ply numbers **and** the resolved reply counts.

**Tournaments / arena** (`hooks/useRunners.ts` + `lib/arena.ts`): jobs run through `runJobs` with a
concurrency limit and an `EnginePool`; `waitIfPaused` supports pause/stop; results commit through a
single `commit` reducer that also persists to IndexedDB and updates both bots' Elo. A human game
inside a tournament parks the runner on a promise until `completeHumanGame` resolves it. A game is only
abandoned when it stops producing moves: `gameStallLimitMs(speedScale)` (120 s / speed) is re-armed by
`playGame`'s `onMove` callback, which is also what feeds the panel's live "move N" heartbeat — there is no
whole-game wall-clock cap, because on the clock at 1× a 3+2 game legitimately runs for minutes.

## Recurring patterns

- **Bug reports carry their own evidence.** `__BUILD_ID__` is `<short sha>[-dirty] · YYYY-MM-DD HH:mm ±hh:mm`
  (commit + offset made explicit, since the Pages build runs on a UTC runner), printed on boot and shown in
  Data & storage, and an adjudicated game stores `PlayedGame.technical = { message, stack }` so the review
  panel can show and copy it after a reload.
- **Persisted state is always normalized.** `normalizeBot` clamps every tuning field and migrates
  legacy profiles (missing fields fall back to `DEFAULT_TUNING`, one flat breadth becomes a flat
  curve).
- **Budgeted async loops** yield to the event loop (`checkpoint`), honor `shouldAbort`, and throw
  sentinels instead of returning partial "results".
- **Immutable updates via functional state setters** in React; refs mirror bots/books so long-running
  async runners never read stale state.
- **Non-React core.** Anything testable lives in `src/lib` and takes plain arguments.
- **Test everything through public exports.** Suites import from `src/lib/*` exactly as the app does.
