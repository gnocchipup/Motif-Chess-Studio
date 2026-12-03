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
2. Optional Stockfish MultiPV rank pass (bounded by `sfBudget`), candidate filter trims the tail but
   always keeps at least six survivors **plus the two worst-ranked moves**, so the blunder band can be
   populated.
3. `runSelectiveTacticalSearch` scores the survivors, runs the tree, then selects:
   - **measured bot** (`bot.quality` set): `chooseBandCandidate` samples a band from the player's mix
     (`mixBandWeights`), then style — motifs, salience, attack hint, static progress — picks inside it.
   - **unmeasured bot**: the pre-quality path (safety filter, then a softmax over `combinedScore`), so
     every saved bot that has not been re-analysed behaves exactly as before.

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
- Play time never reads a score: a candidate's estimated loss is
  `sfShare·rankLossOf(rank) + (1−sfShare)·lossFromOwnScore`, with `sfShare = sfPreference/100`, halved
  in endgames. Inside a band, quality uses a 0.35-pawn temperature and style uses
  `0.08 + randomness·2.15`.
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
- `breadthAtPly` interpolates piecewise-linearly; `breadthWidthMultiplier` maps 0→0.30, 50→1.00,
  100→1.70; `branchWidthAtPly` applies it per level; `averageBreadth` sizes the node budget.
- `selectBranchChildren` is the only ordinary pruning helper — it keeps the ranked head **and every
  `forcing` move** (`mate || check || promotion || capture that wins material`).
- Do **not** reintroduce `fullmove`-based breadth. Labels/tooltips live in `BreadthControls` in
  `src/App.tsx` and must state the resolved ply numbers.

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
