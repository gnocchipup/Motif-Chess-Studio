# System Patterns

## Layout

```
src/
  App.tsx                 # single-page shell: view switching + Play/Builder/Storage screens (~1.7k lines)
  components/             # ChessBoard, GameCharts, ReviewPanel, StudyLab, TournamentView, PuzzleCheck, ui atoms
  hooks/                  # usePersistentState, useRunners (tournament + study runners)
  lib/                    # all decision logic — no React imports, unit-testable
    bot.ts                # bot decision pipeline (book -> SF ranks -> tactical search)
    tactics.ts            # selective tactical search: budget, per-ply breadth, alpha-beta, quiescence, mate proof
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
2. Optional Stockfish MultiPV rank pass (bounded by `sfBudget`), candidate filter trims the tail.
3. `runSelectiveTacticalSearch` scores the survivors, runs the tree, applies the safety gate, then
   samples among eligible moves using motif/salience/tactical scores and `randomness`.

**Selective tactical search** (`src/lib/tactics.ts`)
- `computeSearchBudget` derives `effectiveDepth`, `budgetMs`, `rootBreadth`, `quiescenceWidth`,
  `qPlies`, `maxNodes` from the tuning block + remaining clock + position complexity.
- Root candidates are ordered by forcing-ness/SF rank, scored, and sliced to `rootBreadth`; a
  forcing tail (up to 3) is always appended.
- `negamax` widens/narrows per tree level from the **breadth curve**; in-check nodes keep every
  evasion; otherwise checks / promotions / material-winning captures survive pruning.
- A per-search **transposition table** (exact/lower/upper bounds, keyed by the repetition key) skips
  repeated subtrees, and **null-move pruning** (R = 3, gated on non-pawn material) cuts quiet nodes.
  Mate-range scores are never cached, and ply 1 never takes a table hit, so proven lines keep their
  paths and the reply tree stays intact.
- `quiesce` continues captures, promotions and checks past the nominal horizon.
- `proveMate` is a separate, check-only proof search that reports a mate only after verifying every
  legal defence (null moves are cues, never proof).
- Any limit/timeout raises a `LIMIT`/`PROOF_LIMIT` sentinel; partial passes are never mixed into
  final comparisons.
- Speed/quality reference: `engineComparison.md` benchmarks this search against the material-only
  0x88 engine from Chess-Analysis-Lite and records why it was not adopted.

**Breadth curve invariant (important, recently corrected)**
The four tuning fields `breadthEarly / breadthMidEarly / breadthMidLate / breadthLate` describe the
**shape of the search tree**, not the phase of the game:
- anchors at plies **1 / 4 / 8 / 11** of the 1–11 depth skeleton (`BREADTH_ANCHORS`);
- rescaled to the depth actually searched (`breadthAnchorPlies`), so the last control is always the
  horizon (depth 5 → plies 1 / 2.2 / 3.8 / 5);
- `breadthAtPly` interpolates piecewise-linearly; `breadthWidthMultiplier` maps 0→0.30, 50→1.00,
  100→1.70; `branchWidthAtPly` applies it per level; `averageBreadth` sizes the node budget.
- `selectBranchChildren` is the only ordinary pruning helper — it keeps the ranked head **and every
  `forcing` move** (`mate || check || promotion || capture that wins material`).
- Do **not** reintroduce `fullmove`-based breadth. Labels/tooltips live in `BreadthControls` in
  `src/App.tsx` and must state the resolved ply numbers.

**Tournaments / arena** (`hooks/useRunners.ts` + `lib/arena.ts`): jobs run through `runJobs` with a
concurrency limit and an `EnginePool`; `waitIfPaused` supports pause/stop; results commit through a
single `commit` reducer that also persists to IndexedDB and updates both bots' Elo. A human game
inside a tournament parks the runner on a promise until `completeHumanGame` resolves it.

## Recurring patterns

- **Persisted state is always normalized.** `normalizeBot` clamps every tuning field and migrates
  legacy profiles (missing fields fall back to `DEFAULT_TUNING`, one flat breadth becomes a flat
  curve).
- **Budgeted async loops** yield to the event loop (`checkpoint`), honor `shouldAbort`, and throw
  sentinels instead of returning partial "results".
- **Immutable updates via functional state setters** in React; refs mirror bots/books so long-running
  async runners never read stale state.
- **Non-React core.** Anything testable lives in `src/lib` and takes plain arguments.
- **Test everything through public exports.** Suites import from `src/lib/*` exactly as the app does.
