# System Patterns

## Board layouts

Play and Tactics share the content padding, query container and `.play-grid` rules
in `src/index.css`. From 871px up, both use `.board-area` in the center column.
Below that breakpoint, the Tactics toolbar occupies the same space above the board
as the top player row in Play setup.

Game analysis uses a separate `.ga-grid` from 1081px wide and 580px high.
The board column is capped by both width and height so extra space flows to
`.ga-insights`. Keep the evaluation in `GameCharts`. The preview return button
immediately precedes `.game-charts`, which lets CSS shorten the graph during previews.

## Game Story

`storyAdapter.ts` joins the played moves from `readGame` to optional report grades
by one-based ply. Take move numbers from each pre-move FEN, including Black starts.
Use mover-relative win drops to identify swings and White-relative scores to
describe the evaluation. Leave unscored positions unknown during partial scans.

`StoryView` computes frames in six-ply batches, yielding between batches. Each frame
uses up to three played plies, including moves across batch boundaries. Cache frames
by game identity so changing detail or receiving a new report only reassembles
threads, themes and chapters in `src/lib/analysis/story.ts`. Route chapter, moment
and timeline clicks through the workspace's `go` handler to clear previews.

## Shared blunder tags

Use `reviewBlunder` in `gameAnalysis.ts` after a move is classified as a blunder.
Play, Game Analysis and unannotated Lichess games reach it through `analyzeGame`.
Annotated Lichess games call it directly for the player's flagged moves.
Continue both the best and played lines from their last positions, one search at
a time. Each continuation must advance the line. The root move counts as ply 1.
Only plies 1–12 can trigger tags. For a deficit at ply 12, check the played line
through ply 14 and keep the smaller deficit. This preserves M, mate distances,
the original loss band and the bot gate's horizon. Keep original scores and PVs intact.

`blunderNote` applies recoverable capture debt to both lines before comparing
their final balances. M requires a gain of at least one pawn that the played line
fails to match. L requires a final deficit. Missed and allowed mates also qualify.
Count the played ply when converting an opponent's mate distance to plies.

## Standalone review

- App owns `useReview` from `src/components/analysis/` so a view switch keeps the
  current game and results. The hook aborts work and disposes its worker on exit.
  Check the app's engine-busy state before starting and block engine switches during review.
- Pass 1 uses `PostGameAnalyzer.analyzeGame`. Display its White-relative labels and
  chart values directly. Mover-relative winning chances are for grading and comparing
  alternatives only.
- Pass 2 in `src/lib/analysis/review.ts` uses `evaluateMultipvFull` with PVs enabled
  at the root, after the scan's best move and after the played move. Cache by FEN
  within the run. Keep the scan's best move if the MultiPV ranking changes.
- `src/lib/analysis/motifs.ts` scores review trajectories independently of
  `src/lib/motifs.ts` and the model's feature IDs. Evidence plies are one-based.
  Reply evidence needs a one-ply offset because its preview starts with the mistake.
- `readGame` normalizes Stage1 and Stage2 tags before chess.js parses Studio PGNs.
  Use move FENs for numbering because an imported game can begin on Black's turn.

## Layout

Navigation.tsx renders one NAV array for mouse, keyboard and touch. Extend View
in lib/types.ts for new destinations. The v1 builder and batch tools remain reachable
outside NAV. Header portals the title into App's TitleSlot. Descriptions and actions
stay with each page. The dock handle stays interactive even at zero opacity.

Above 870px the Play grid uses a square board row and a flexible chart row.
Setup and the center column span both rows. The scoresheet occupies only the first
row and centers a shorter stack of clocks and moves. Keep the scroll on .move-list.
GameCharts observes the SVG size for both desktop chart modes. Compact Play keeps
its horizontal strip and separate phone review panel.

Use tests/layout.mjs for responsive navigation checks. TEST_BUILD=dist serves a production
build through Playwright routing without a separate web server.

```
src/
  App.tsx                 # single-page shell: view switching + Play/Library/Builder/Books/Storage screens
  components/             # ChessBoard, GameCharts, ReviewPanel, StudyLab, TournamentView, PuzzleCheck, ui atoms
  hooks/                  # useWorkspace, usePersistentState, useMediaQuery, useRunners (tournament + study)
  lib/                    # all decision logic — no React imports, unit-testable
    bot.ts                # bot decision pipeline (book -> SF ranks -> tactical layer -> band sampling)
    tactical.ts           # dispatcher: option A (selective search) or B (material gate) by tuning
    tactics.ts            # option A: selective search — budget, per-ply breadth, alpha-beta, quiescence, mate proof
    materialEngine.ts     # option B: material-only 0x88 port (Chess-Analysis-Lite), width caps + async yields
    materialGate.ts       # option B: parity gate, attack/defense thresholds, SF exemption, band hand-off
    selection.ts          # band assignment + two-stage sampler (pure, injectable RNG)
    modelV2/              # the v2 policy (ported BinProp move model); see the v2 section below
      layout.ts           # 288-column feature layout for the 36 motifs, phase axis, mate distance
      features.ts         # sparse rows + packed dataset (training view vs honest view)
      motifBits.ts        # the two motif snapshots (after move / end of PV), two-word mask past 32 motifs
      model.ts            # bounded L-BFGS, conditional-logit objective, fit + CV + honest eval
      blindness.ts        # hidden-motif miss rates, context multiplier, calibrated keep probability
      calibration.ts      # win%-loss, severity tables, histogram distance to the player
      agreement.ts        # top-1 vs cumulative-mass coverage (50/75/90/100 %), played-vs-actual
      gate.ts             # the realism gate (floor, leak, blindness, discovered moves)
      sampling.ts         # temperature draw + slider mapping
      simulate.ts         # seeded simulation shared by the gate sweep and tests
      trajectory.ts       # "how obvious was this move" history, shared by both engine adapters
      pipeline.ts         # one position -> candidates (MultiPV + discovered + hero), with motifs
      fit.ts              # sampling, game-grouped split, model build, gate sweep, the report
      persisted.ts        # the frozen V2Model + validation on load
      play.ts             # the play policy: gateConfigFor + planV2Candidates -> probs -> gate -> draw
      inspect.ts          # "why would it play that?": the builder's position report
    playerQuality.ts      # Lichess win% bands, rank-loss curve, band mixture (pure)
    qualityAssess.ts      # assessment pass: scored MultiPV per sampled position (analysis worker only)
    winPercent.ts         # the one Lichess win% / accuracy / classification definition
    tacticalGeometry.ts   # packed-board attack potential + static eval (GigaChess)
    motifs.ts             # 36 BinProp predicates, position features, 3-ply profiling
    timing.ts             # think-time model + clock bookkeeping
    sound.ts              # the one move sound: a synthesised knock (Web Audio, no asset, no dependency)
    yield.ts              # yieldToUi(): a task (scheduler.yield / setImmediate / MessageChannel), never a timer
    storage.ts            # IndexedDB schema/CRUD, bot normalization/migration, backup import/export
    polyglot.ts           # real Polyglot hashing/book read/write
    engine.ts             # BrowserEngine: Stockfish 19 Lite/Full worker wrapper (rank order only)
    enginePool.ts         # parallel engines for tournaments/study
    arena.ts              # pairings, standings, runJobs, playGame loop
    gameAnalysis.ts       # post-game SF19 d20 evaluation, ACPL, accuracy, annotated PGN
    blunderNote.ts        # why a `??` was one: M missed win / L material loss, from the v2 win+material rules
                          #   (materialCheckLine extends either short line to the 12-ply horizon)
    calibrate.ts, sfFit.ts, puzzleSuite.ts, elo.ts, identity.ts, matchmaking.ts, pgn.ts, premove.ts
  data/                   # tacticsSuite.json (32 Lichess CC0 puzzles)
tests/                    # tsx unit suites (*.ts) + Playwright browser suites (*.mjs)
memory-bank/              # this documentation
```

## Key flows

**First run / seeding** (`loadOrSeed`, `src/hooks/useWorkspace.ts`, `defaultWorkspaceFromJson` in `src/lib/storage.ts`)
1. `loadWorkspace()` reads IndexedDB. If `meta.initialized` exists, the saved library is returned and **nothing is
   seeded** — an existing library is never replaced by a later release.
2. Otherwise the shipped seed is fetched once: `${import.meta.env.BASE_URL}defaults/workspace.json`
   (`cache: 'force-cache'`) → `defaultWorkspaceFromJson` → `importWorkspace`, i.e. the same validation a user
   backup takes (`normalizeBot` tuning migration, `normalizeV2Model`, `inspectBook`), plus a guard that refuses a
   seed whose bot points at a book the file does not ship. The file's `user` is ignored.
3. A seed fetch or parse failure uses the classic trio from `STARTER_PGN`. Both paths call
   `replaceWorkspace(bots, books, DEFAULT_USER)` once. The library, user and initialized flag share
   one IndexedDB transaction. On restore, a missing user in a legacy backup preserves the local profile.
4. A storage failure displays temporary starter data. Only a successful boot loads the linked file
   handle. Both screens set `html[data-ready="true"]`, so that signal alone does not prove persistence.

**Profile writes and backups.** `updateProfile` reads the current record inside a write transaction.
Username edits replace only the name. `saveHistory` adds games by account and ID and merges timestamps
monotonically. `recordHumanGame` reads and writes the opponent and player together. Publish changes
to React after commit. A BroadcastChannel tells other tabs to reload the profile. The 900 ms linked
autosave serializes writes with Web Locks when available and reads a fresh database snapshot.

**Review, tournaments and clocks.** An interrupted review rejects the worker's pending job and
invalidates its generation. A late UCI reply cannot complete the replacement worker's job.
Human results require a matching event ID, round, White ID and Black ID before scoring or updating
ratings. `timeoutResult` in `src/lib/timeout.ts` handles both the live clock and arena. It considers
both sides' pieces and bishop square colours because the flagging side can block its own king's escape.

**Browser suites** (`tests/boot.mjs`). `boot(page)` waits for `html[data-ready="true"]`; `seedClassic(page)` loads
`tests/fixtures/classic-backup.json` through **Data & storage → Load backup JSON** for the suites that assert v1
behaviour. `tests/defaults.mjs` is the one suite that runs against the shipped seed on a fresh origin.
`tests/mobile-play.mjs` drives a phone context (`hasTouch`, 360×800) and dispatches real touch input through CDP
(`Input.dispatchTouchEvent`), because a Playwright mouse drag would take the native HTML5 path and prove nothing
about a finger.

**The Play screen's three shapes** (`src/App.tsx`). One breakpoint, three layouts, and the switch is in JS because
the phone shapes *remove* panels rather than restyling them: `compactPlay = useMediaQuery('(max-width: 870px)')`
mirrors the CSS single-column stack. `mobileFocus = view === 'play' && compactPlay && playing|paused` renders
the header-less, panel-less game screen (two `PlayerLine`s with name/rating/clock, the board, the board footer,
`.mobile-move-strip`, and the shared `gameActions`). `phoneReview = view === 'play' && compactPlay && finished &&
moveRecords.length > 0` is the finished-game shape: the same band plus `.mobile-review-bar` (a `.review-ply`
readout and four arrows at the lower right) stays **fixed**, and the whole `.match-panel` scrolls under it as
the only scroll pane — `.app-shell.review-shell` is `height: 100dvh; overflow: hidden`, the flex chain down to
`.play-grid.review-grid` keeps `min-height: 0`, and `.board-area` is `flex: none`. That is what makes stepping
through a game unable to move the board; all of it lives in `@media (max-width: 870px) and (min-height: 600px)`,
with the board shrinking (`max-width: max(200px, calc(100dvh - 420px))`) on small phones and a landscape
viewport keeping the ordinary page-scroll layout. Every other panel returns on `finished` too, one scroll away.
`ChessBoard` splits its input the same way: a mouse keeps `draggable`/`drop`, a finger goes through pointer
events (`FingerDrag` in a ref, pointer capture, `elementFromPoint` for the target square,
`anchor = finger?.from ?? selected`, `movesFor()` for legality, and a swallowed click after a drop).

**Premoves** (`premoveDests`, `src/lib/premove.ts`; `queuePremove` + the fire effect in `src/App.tsx`).
1. **Queue** — while `turn !== humanColor`, `ChessBoard` builds a frozen board (`premovePosition`: the FEN's turn
   set to the human, en passant cleared) and offers `premoveDests(frozen, from, color)`: the legal list, the same
   piece with our king removed (pins), and each own-piece square swapped for an enemy pawn (recaptures). Only the
   king keeps the strict list, because castling needs a king on the board.
2. **Replace / withdraw** — `queuePremove` overwrites, so a second premove supersedes the first; a failed attempt
   (a click or drop on a square the selected piece cannot reach, or off the board) calls `onCancelPremove`, which
   App wires to `clearPremove`.
3. **Fire** — when the turn flips back, the effect looks the premove up in the *real* legal list
   (`findPremoveMove`) and commits it 30 ms later; anything else is dropped silently, like Lichess. A real move,
   Pause or a new game also clears it.

**Lichess Stats** (`src/components/LichessStats.tsx`, `src/lib/lichessAuth.ts`, `src/lib/lichessStats.ts`).
The OAuth flow uses PKCE S256. The verifier, state and remember choice stay in
sessionStorage through the redirect. One shared promise exchanges the code across
StrictMode mounts. The connection defaults to sessionStorage. Opting in moves it
to localStorage under motif.lichess.session. Keep credentials out of workspace
data and backups. watchConnection refreshes Stats and Tactics on storage events.
Disconnect requests revocation. Disconnect and 401 clear only the matching token.

Pull makes three sequential authenticated NDJSON requests with `max=100` each. Optional `History.since`
stores a creation timestamp per speed and selection (rated, casual or both) for each account.
Only advance after the entire newest-first batch succeeds. The next request includes the boundary
timestamp and checks saved game IDs before running Stockfish. Older backups without timestamps get
one regular pull per selection. No historical backfill or regrading of saved IDs.
For annotated games, select only the player's `judgment.name === 'Blunder'` plies and use local
before/after lines with `reviewBlunder`. Otherwise replay SAN through chess.js
and use `PostGameAnalyzer.analyzeGame` and its side summary. Both paths use the selected engine
with `maxPlyMs: null` for depth-only searches. During harvest a failed or empty continuation on a live
position fails the review. The ordinary review retains its time budget and best-effort continuation.

`UserProfile.lichessStats` holds per-account game IDs, dates, speed, rated and analysis flags, and
blunder, M, L and untagged counts. `normalizeUser` calls `normalizeStats` to whitelist fields on
profile load and workspace import/export. Save each finished game to IndexedDB. The linked JSON
file follows the usual debounced autosave. Abort or failure leaves an unfinished game eligible for retry.

**Builder Lichess downloads** (`fetchLichessGames`, `src/lib/pgn.ts`). One streamed request per player (`max` 1–5000); the
endpoint has no paging, and Lichess throttles the stream to ~25 games/s, so the politeness lives between calls:
`lichessQueue.run()` serialises builder requests and spaces them `LICHESS_GAP_MS` (1200 ms) apart, with
`penalise()` holding later callers for a minute after a 429. `readPgnStream` counts `[Event "` incrementally while
the body arrives (`onProgress`) and honours `signal`, which is what the mass builder's Stop aborts. Retries (6) stay
inside the queued task so a retry never overlaps another caller's request.

**Bot move** (`decideBotMove`, `src/lib/bot.ts`)
1. Polyglot book lookup → instant book move, no search.
2. **Policy dispatch.** If `tuning.policy === 'v2'` and a validated `modelV2` is on the profile, the whole decision
   goes through `decideV2Move` (`src/lib/modelV2/play.ts`): one ranked pass → model probabilities → realism gate →
   temperature draw. That path runs **no tactical search**. A thrown pass, a missing engine or a corrupt model falls
   through to step 3 instead of producing no move; `BotDecision.model` carries the v2 note for the move list.
3. Stockfish MultiPV pass (`searchScored`, depth ≥ 12, bounded by `sfBudget`): rank order **and** scores.
   The candidate filter trims the tail but keeps at least six survivors plus the two worst-ranked moves;
   candidates the engine measured as costing more than `blunderReach` are dropped from the search pool
   (the tail slots first) while at least two remain, so the tactical budget goes to playable moves.
   For option B the engine's first choice is pinned back into the pool (the gate exempts it).
3. `runBotTacticalSearch` (`src/lib/tactical.ts`) dispatches on `tuning.tacticalEngine`:
   - **A** (`runSelectiveTacticalSearch`, `tactics.ts`) — the selective search described below.
   - **B** (`runMaterialGate`, `materialGate.ts`) — the material gate described below.
   Both return the same `TacticalSearchResult`, then selection is identical:
   - **measured bot** (`bot.quality` set): `chooseBandCandidate` samples a band from the player's mix
     (`mixBandWeights`), then style — motifs, salience, attack hint, static progress — picks inside it.
   - **unmeasured bot**: the pre-quality path (safety filter, then a softmax over `combinedScore`). Both
     paths treat an engine-graded loss past the guard's reach as unsafe.
   - No engine ⇒ `scores` is empty, `sfLoss` is undefined, and both paths behave exactly as before.

**Option B — the material gate** (`materialEngine.ts` + `materialGate.ts`)
- `materialEngine.ts` is a faithful TypeScript port of Chess-Analysis-Lite's `engine.js` (same author,
  zero dependencies): 0x88 board, material-only eval, alpha-beta + iterative deepening, 2^19-entry
  Zobrist table, null-move pruning, killers, MVV-LVA ordering, check extension, captures-only
  quiescence, mate from "no legal move". Verified against the original: identical node counts and
  scores at d4/d6/d8/d10/d12 on five positions, and perft 1-3 matches chess.js (20 / 400 / 8902).
  Three additions the app needs: **async checkpoints** (deadline + `shouldAbort` + an 8 ms yield every
  1024 nodes, so React stays responsive and the search aborts cleanly), **per-ply width caps**
  (`widthAtPly` / `quiescenceWidthAtPly`, `Infinity` = the original engine), and **determinism**
  (`shuffle: false` instead of the original's `Math.random()` root shuffle).
- The gate scores **each root move separately** (`scoreRoot`: make, search, negate) so every candidate
  has an *exact* score — a MultiPV pass would only give null-window bounds for the non-best moves.
  `parity` = static material at the root (mover POV); `loss = max(0, parity − searched)`;
  `gain = max(0, searched − parity)`; `missed = max(0, bestSearched − searched)` where `bestSearched`
  is the max over the **deepest completed cohort** (a one-ply screen has not seen the reply yet).
- **Defense** (hard, every root): reject when `loss > 0.5 + (1 − defense) · 4` pawns. This is how a bot
  reproduces a player who makes the same tactical mistakes; 100 refuses even a pawn.
- **Attack** (hard only at `attack ≥ 0.70`, and only when a decisive win existed):
  reject when `bestSearched − parity ≥ 1.5` **and** `missed > 1.5 + (1 − attack) · 2`. Below 0.70 it is
  a style preference only, so a material-engine hallucination cannot discard a positional move.
- **Exemptions:** the Stockfish first choice (rank 0) and mate-in-one are never rejected; exempt roots
  carry `exempt: true`, `materialLoss: 0`, and `chooseBandCandidate` never applies its material tier to
  them (that is what keeps a legitimate sacrifice alive). No engine pass ⇒ no exemption.
- **Gate ≠ rank.** The verdicts (`safe`, `materialLoss`, `loss`, `gain`, `missed`, `allowsMate`) are pure
  material; the number selection sees is
  `tacticalScore = material + clamp(progress, ±1.5) − repetitionPenalty`, with `progress` measured from
  the static eval (`variation.staticAfter`) and weighted 1 when the survivors' material spread ≤ 1 pawn,
  0.3 otherwise. `variation.materialScore` keeps the raw gate number. A proven mate restricts the pool to
  the mating roots, so the ±20 clamp in `combinedScore` / the saturating win% curve cannot tie a non-mate
  with a forced mate.
- **`staticAfter` is the side-to-move POV.** `tacticalStatic` scores for the side to move, and after our
  move that is the opponent, so our own evaluation is its negation:
  `progress = (−staticAfter − rootStatic)`. **Known issue:** option A's `progressOf` and its frontier
  "quiet progress" slot use `staticAfter − rootStatic` and sort by `staticAfter`, i.e. the same inversion;
  A survives because its search score carries the endgame terms. Do not copy A's sign.
- **Repetition guard** (B only, A has `REPEAT_PENALTY`/`backtracks`/contempt): a position already seen
  costs 1.2 rank pawns, a claimable-draw repetition costs `max(3, materialAhead)` when winning and 0 when
  not, and undoing the opponent's last move costs 0.5.
- Two passes: a shallow screen at `min(ply − 1, 3)` for every gated root (the 3-4 ply nonsense catch),
  then a **global** iterative deepening — one pass per depth over all survivors — so a candidate cannot
  eat the clock and the reported depth is one the whole cohort reached. The move note reports the reached
  depth (`material d12/12 × ~10`), never the ceiling.
- **The ceiling is the configured ply, not a wall-clock constant.** `computeMaterialGateBudget` bounds
  the gate by the caller's pacing slice (`thinkTime × .86` in live play and in tournaments),
  `remaining × .22`, `remaining − 30` and `GATE_SAFETY_MS = 120 s` — so a 30 min/G game really does buy
  twelve plies instead of stopping at 12 s, while the `< 4.5 s` short-clock branch is byte-identical.
  Option A keeps `LONG_SEARCH_MS = 12 s`; `MAX THINK` (`maxThinkSeconds`, default 1200, clamped 1–3600)
  is only the human-pacing cap, so it no longer decides how deep either engine searches.
- **Breadth semantics differ from A:** the four controls keep their names and 1/4/8/horizon anchors,
  but use the gate's own 1..12 skeleton (`breadthAtPly(..., skeleton)`), and **100 means "no pruning"**
  — the reference setting where the verdict equals the unmodified engine. Lower values cap children
  (2..14) and root candidates (4..20). `materialRootWidth` / `materialWidthAtPly` /
  `materialQuiescenceWidth` / `meanMaterialWidth` are the single source of that mapping.
- `normalizeBot` migrates a profile saved without the field to **A** (loading never changes play) and
  clamps `tacticalDepth` to 12 for B, 11 for A. New bots start on B.
- Measured (Node, this machine), 30/G-style 53 s pacing slice at default breadth: qhx5 FEN 8.9 s to
  **12/12**, a quiet middlegame 22.0 s to **12/12**, start 2.0 s to 12/12. A 3+2 slice (2.6 s) still
  answers in 2.7 s (11/12 on that sharp position). Under the old 12 s constant the middlegame stopped at
  11 and full width at 9 — that is why the ceiling is now the ply. Full width is still not a 12-ply
  promise; breadth below 100 is what makes the horizon reliable.

**The v2 policy — `src/lib/modelV2/`** (ported from the BinProp move-modelling project)
- **Layout.** `n` motifs cost four columns each: `49` SF + trajectory, `19` move-type, `2n` motif (after the move and
  at the end of the PV), `6` clock context = `74 + 2n` base columns, plus one phase slope for each of the `68 + 2n`
  non-context columns, the mate-progress column and the out-of-MultiPV flag → **F = 144 + 4n**. At the shipped 36 motifs
  that is 146 base, 140 slopes and **F = 288**. Motif order is frozen with the model (`motifIds`), so a reordered
  catalogue cannot silently corrupt an old weight vector. `phaseValue` uses BinProp's **4/2/1** non-pawn scale — *not*
  `tacticalGeometry.MATERIAL` (which is pawn-valued), or every position would sit somewhere else on the slope than in
  training.
- **The motif snapshot is two words.** A JS number holds 32 bits and the catalogue outgrew that, so `MotifBits` is
  `number | readonly [number, number]` and every reader goes through `motifBitOn(bits, index)` (word 0 = motifs 0–31,
  word 1 = the rest). The single-word shape is still produced while the catalogue fits in it, and candidate bits are never
  persisted (a bot stores weights, `motifIds`, gate and report), so widening the mask cost no migration. A raw shift anywhere
  is the bug this prevents: `1 << 32` wraps onto motif 0 and silently merges two predicates.
- **Units.** Every cp inside the folder is **mover-POV**, with mates saturated to `±(3000 − 10n)` so `mateDistance` can
  read them. `engine.ts` and `gameAnalysis.ts` convert at their own boundary (White-POV → mover-POV, `±10000` mates →
  `±3000`), and `lossOf` reuses the app's one Lichess curve, so a gate floor in win% means the same thing everywhere.
- **Objective.** `softmax(w · x)` per position, L2 with per-group strengths (`sf 0.5`, `move 1`, `motif 25`, `ctx 2`,
  slopes `4×` their source group), fitted by bounded L-BFGS with projected gradients. `modelBounds` forbids a positive
  weight on eval loss, shallow-depth loss or mate progress and pins the out-of-MPV weight to `−0.8` when the dataset has
  no negative rank-0 moves — that pin is what stops an oracle hero line from teaching the model its own identity.
- **Agreement is reported as a distribution, not only as an argmax** (`agreement.ts`). `top1` is the strict question —
  the model's highest-weight move *is* the move that was played — and it is capped by `inPool` (a move outside the
  top-`multipv` slice can never be predicted), so the report always shows that ceiling next to it. The **coverage ladder**
  asks the ranking question instead: sort candidates by weight, take the shortest prefix whose probabilities reach
  `mass` ∈ {0.5, 0.75, 0.9, 1}, and check whether the played move is in it. `covered` is defined as `rank <= setSize`
  (never a second comparison with `mass`, or the two can disagree at the boundary) and ties break on candidate index,
  the same rule `predictSample` uses for its argmax — which is why `coverage(1) === inPool` and
  `top1 ≤ coverage(.5) ≤ coverage(.75) ≤ coverage(.9)` hold exactly. The set's **width** is always reported with the
  share: "81 % of played moves are inside the 75 % set" means something different when the set holds two moves than six.
  `playedAgreement` reads the gate sweep's own `SimResult`, so the report can also say what the **bot** plays once the
  leak, the blindness draws and the temperature draw are applied — a number that is always ≤ the model's own agreement.
  The per-position rows are returned by `heldOutAgreementRows`, which re-derives the *same* split as `fitV2Model`; they
  stay in React state and are never persisted.
- **Training view vs honest view.** `withHeroLine` appends the player's separately priced move (rank 0) for fitting and
  blindness; `liveCandidateView` drops oracle-only lines for evaluation and play. `foldsOf` and `splitByGame` group by
  `hashStr(gameId)`, so no fold or holdout can contain a game it trained on.
- **The gate.** Bad candidate = win% loss above `floor`. It survives with probability `leak`, or through motif
  **blindness**: motifs that are off right after the move but on at the end of the PV are "hidden", and the fitted
  per-motif miss rate (pseudo-count 20 shrunk to the global rate) says how often this player fails to see them. Context
  multipliers (< 5 s clock ×1.5, more near-equal moves, decided positions) and `blunderLevel` scale that rate; with
  `missCalibrated` the keep probability becomes `rate / modelProb` so the model's own avoidance is not discounted twice.
  Invariants: the best candidate is never removed, and a `discovered` candidate may never leak or blind-pass.
- **Win conversion: a seen win is played outright** (`winTargetOf` / `drawConversion` in `play.ts`, `CONVERTED`). The
  mirror of the loss tiers — those band what a move *loses*, this bands what the player *notices*. Trigger: a line that
  ends **a pawn or more up** (`WIN_THRESHOLD`, held to the end) or **mates**; the ply at which that gain first shows picks
  the band (1–2 → ply 4, 3–4 → ply 8, 5+ → ply 12) and the slider is the chance it is **seen**. Seen → the winning move
  takes 100 % of the play weight, skipping the sampler (no temperature draw is consumed); missed → *nothing changes*. It is
  a **selection rule, not a gate**: no candidate is removed, so the pool, `lossesFor`/`baseWin` and the gate's tiers are
  untouched. Only candidates the gate kept can be forced, and an all-winners pool is fine (there is always one target).
  Defaults: **0 (off)** in `DEFAULT_TUNING` so a profile saved before the control cannot change play, and
  `NEW_V2_WIN_SEEN` (100 / 95 / 90) for a new bot — attack is easier than defence, hence above the 100/80/60 error bands.
  Reported 2026-12-07 as the converse of the mate tier: "if I see a move which wins material at 8 ply, I'm playing it".
- **Mate distances ride the same bands** (`applyGate`, `GateConfig.mate`, `reason: 'mate'`). A line that gets **mated**
  (mover-POV `cand.mate < 0`, in *moves*) is a *mate error* banded by its distance — `2n − 1` plies for "mated in n", so
  1–2 moves → ply 4, 3–4 → ply 8, 5+ → ply 12 — and that band's block chance is its only route back into play (never
  leakable, never blind-passable, exactly like a material error). The three sliders feed both axes, and independently of
  the material floor, so a mate is banded whether or not material banding is on. **When a line is both mated and a
  material error the strictest of the two bands decides**, so a queen hung at ply 2 cannot leak at the mate band's rate.
  An all-mated pool stands the tier down. This is the legacy path's `allowsMate` rule, softened into the band model, and
  it is load-bearing: Stockfish gives every "mated in 1" line the *same* score, so a lost position produces pools of
  arbitrary ties (29 of 34 legal moves on `2kr1r2/…w - - 0 23`), and the model then breaks the tie by motif weight —
  `Rxc6` fires `material_advantage`, which is how 23.Rxc6 was played as "SF #7" while no report could reproduce the rank.
  **A rank inside a mate tie is tie-break order, never judgement.**
- **Material banding, and the capture debt that makes it honest** (`material.ts`). Alongside the win% floor: a candidate
  whose PV (≤ 12 plies) ends below its **base** parity is a *material error*, and its band — the first ply it falls below
  the base, ≤ 4 / ≤ 8 / ≤ 12 — is the chance its band blocks it (defaults 100 / 80 / 60 %, floor 0 = off). The floor is
  compared with the **move's own win% loss**, never with what the material is worth from an even board, and the band is the
  only route back into play (blindness cannot rescue a bill that shows at ply 4). **`base` is `root` normally and
  `root + debt` after a recovered capture:** the root parity is measured *after* the opponent's last move, so material they
  have already taken is invisible to `root − end` — `applyMaterialDebt(profiles, debt)` re-measures every candidate from the
  pre-capture parity, but only when the engine's **best line** wins the material back (`best.end ≥ best.root + debt`);
  otherwise the material is gone and moving the reference would blame every legal move. `bot.ts` derives the debt from the
  game history's last move (`captureValue(previous.captured)`); the inspector takes it as an input because a FEN cannot
  record the last move, and the builder shows it as an **icon row under the board** (the mover's own pieces as buttons,
  staging only — a click never starts an engine pass, and the caption says when the report predates the pick).
  **An unread line is not a clean line.** The walk reads the PV and nothing else, so a stub answer — one move, or a
  `bestmove`-only reply from the 200 ms pricing floor — has no material event to show, and used to read as *clean* instead of
  *unknown*: measured on `31.Nc6` (2026-12-06), `endPly 1 / deficit 0` was kept in 89.3 % of seeded gate draws while the real
  line `Nc6 Qxc6 …` was a ply-4 error kept in 0 %. `MaterialProfile.short` (`at.length < 2 && deficit === 0 && gain === 0`)
  names it; `AnalyzeSettings.minPv` makes `analyseCandidates` re-price such a line **inside the existing `searchmoves`
  batch**, merging only the PV (the ranked pass owns `cp`/`rank`, because every floor is measured against it); and the
  inspector reports `mat ? · line too short to read` plus a `Lines too short to read` cell. A one-ply line that *does* show an
  event stays readable — that is exactly what the capture debt needs (`…Bxc3`, `bxc3` → band 4).



- **Gate tuning is measured, not dialled.** `tuneGateOnHoldout` sweeps `floor × leak` (no blindness) over the held-out
  positions with 5 seeds, picks the minimum histogram distance to the player's severity table, then fits the miss rates
  at that floor and sweeps `blunderLevel`; `report.gateBeatsUngated` states honestly whether the gate beat the ungated
  model. `report.evaluationSet` says `'train'` when too few games existed to hold any out.
- **Play.** `decideV2Move` = one ranked pass (`createPlayAnalyser`) → `planV2Candidates` (`rankCandidates` → repetition
  prior → `applyGate` → renormalised survivors) → `sampleIndex` at `T = 0.5 + 1.5·randomness/100`. The **ranked pass
  takes the whole budget**: on this path one search *is* the policy, so the two follow-ups run on fixed floors instead
  (discovery scan 120 ms, off-list pricing 200 ms — a deliberate ~0.3 s overshoot) and `V2_MIN_BUDGET_MS = 2500` floors
  a v2 decision in arena and live play, before the clock clamps and `/ speedScale`, because that is the builder
  inspector's own pass length (before 2026-12-06 the main pass took 60 % — 600 ms of a 1000 ms "Thorough" cap). Note
  format: `model v2 · 31% · SF #2 · 14 cand · d9 · gate 20 (−3, 1 missed) · −18% win`, where `d9` is the depth the
  engine **actually** completed (`ScoredLine.depth` → `toModelLine`, never the requested depth). `gateConfigFor` resolves
  slider-vs-model defaults, and the inspector reuses both helpers so a report cannot describe a pipeline the bot does
  not run. A legacy bot is untouched: it still obeys Fast/Balanced/Thorough caps exactly.
- **The pool is the fitted pool.** `analyseCandidates` prices up to `model.discover` moves found *outside* the MultiPV
  list in one batched `searchmoves` call, appended with `rank: 0` / `discovered: true`. That batch must reach the
  engine: `BrowserEngine.searchScored` gained `searchmoves?: string[]` (emitted only when non-empty, so every existing
  caller is byte-identical) and `createPlayAnalyser` forwards it. Without it the extras were unpriceable and dropped,
  and a v2 bot played 10 candidates where the model was fitted on 10 + ≤4 (training even sees 15 with the hero line).
  The inspector passes `discover: model.discover` for the same reason, and labels those rows `discovered`.
  **A pool is a top-N slice, so the played move can be missing from it — and the report must be able to price it.**
  The order among moves that all lose is partly noise: on `4nk2/rp3pr1/4qp1Q/…` (Black, 2026-12-06) every one of 25 legal
  moves is 7–12 pawns worse than best and `Ra8` ranked SF #3, SF #10 and outside the top 10 in three passes of the same
  position. So the inspector takes `playedMove` and gives it to `analyseCandidates` as the hero move (the `searchmoves`
  path training already uses): the row is appended with `rank: 0` — which keeps the loss base on the ranked pass's own
  best — flagged `played`, labelled `off-list · played` (or `SF #n · played`), and explained by a note that says outright
  that a pool is a top-N slice of one pass. The builder's **MOVE ACTUALLY PLAYED** box (SAN or UCI, resolved on a throwaway
  board before any search, staged like the capture picker) is the input; `inspectCandidates` marks the same row when the pin
  was already in the pool.


- **A fallback is never silent.** `decideBotMove` retries the v2 pass once at half budget (a shared engine worker can
  be reclaimed by `BrowserEngine` mid-flight) and, if it still cannot decide, records `BotDecision.fallback`; the
  runner and live play put that in the move note as `model v2 fell back: …`. A v2 bot that plays the v1 path must be
  visible as such, because the inspector reports what the **model** would play.
- **One search owns the worker.** `BrowserEngine` never throws `'Stockfish is busy.'`: a request nobody is waiting
  for is resolved empty and its worker is terminated before the next search starts (`reclaimStale`), so a game that
  was paused/stopped cannot poison the next move (or the next game on that pool lane); `runJobs` also calls
  `engine.stop?.()` before releasing the worker.
- **Persistence.** `normalizeV2Model` rejects anything it cannot trust (wrong vector length for its motif list,
  non-finite weights, out-of-range gate) and `normalizeBot` then drops `policy`, so a damaged model degrades to the
  original pipeline instead of playing garbage.
- **Inspector** (`inspect.ts`, section 08 of the workshop). `inspectCandidates` is pure: it runs `planV2Candidates`
  with a fixed RNG (`() => 1`) for the **modal verdict**, then reports, per candidate, `weight` (model probability),
  `discounted` (after the repetition prior), `playWeight` (**chance this move is actually played**: averaged over
  `REPORT_GATE_DRAWS` (512) seeded `applyGate` draws and `temperedSubset` at the reported temperature, so it sums to 1
  and *every* Play-style slider moves it), `keepChance` (fraction of draws the gate kept it), `verdict` (`within` /
  `leak` / `blind` / `gated`), `surviveChance` (`1 − (1 − leak)(1 − keepProbability)`), motif `pills` (dashed = hidden
  at the end of the PV) and `contributions` (`w · x` per `Layout.group` family, summing exactly to `score`).
  `temperedSubset` is the one definition of `p^(1/T)` and `sampleIndex` draws from it, so the report and the sampler
  cannot drift; `missSourceFor` is shared with `planV2Candidates` for the same reason. `inspectV2Position` is the async
  wrapper that analyses the FEN through an `Analyser` with the model's own depth/multipv/motif settings. The builder
  drives it with `PostGameAnalyzer` (2.5 s slice) — never `BrowserEngine`, which keeps its score-blind role. Its
  sliders show the **effective** gate values (explicit slider, else `model.calibration`), because a `?? 0` default
  displayed a fitted 50 % leak as 0 %. The report now also states what it *is*: the build that produced it
  (`engineBuild` — Lite or Full), that it is a fixed reference pass (~2.5 s, so a game move may have searched less), and
  that Lite and Full disagree by pawns on a sharp position, so a note is only comparable with a report from the same
  build.
- **Lite and Full can disagree, so the build is recorded.** `BrowserEngine.buildName` /
  `getEngineBuildPreference()` expose which WASM is running, and it is recorded on every decision
  (`BotDecision.engineBuild` → `GameMove.engineBuild` → `MoveRecord.engineBuild`) next to the real budget
  (`searchMs`) and the game's event settings (`PlayedGame.searchCapMs` / `.speedScale`). On
  `6k1/1p4p1/3B4/1KP5/P3rp2/8/1P3r2/2r2R1R w - - 0 34` (2026-12-06) Full ranks `Rxf2` first where Lite ranks
  `Rxc1` first by 3.3 pawns at the same depth (d12 in ~100 ms each), and because a v2 model is "SF #1 in the player's
  style" that alone would change the move — so a note is only comparable with a report from the same build. That
  particular report turned out **not** to be a build difference (both runs were Lite); it exists because ruling the
  hypothesis out must not cost a day of guessing.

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

**Option A — selective tactical search** (`src/lib/tactics.ts`)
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
- `breadthAnchorPlies(depth, skeleton)` / `breadthAtPly(tuning, ply, depth, skeleton)` take the depth
  skeleton as an optional parameter (default `MAX_TACTICAL_DEPTH`, so A is byte-identical). Option B
  passes `MAX_MATERIAL_PLY` (12) and re-interprets 100 as "no pruning" — see the option-B notes above.
- Do **not** reintroduce `fullmove`-based breadth. Labels/tooltips live in `BreadthControls` in
  `src/App.tsx` and must state the resolved ply numbers **and** the resolved reply counts; the component
  takes the engine so B's labels say "material gate" and "no pruning" at 100.

**Tournaments / arena** (`hooks/useRunners.ts` + `lib/arena.ts`): jobs run through `runJobs` with a
concurrency limit and an `EnginePool`; `waitIfPaused` supports pause/stop; results commit through a
single `commit` reducer that also persists to IndexedDB and updates both bots' Elo. A human game
inside a tournament parks the runner on a promise until `completeHumanGame` resolves it. A game is only
abandoned when it stops producing **silence-free** progress: the runner re-arms its watchdog on
`playGame`'s `onMove` (which also feeds the panel's live "move N") *and* on `PlayOptions.onActivity`,
which the bot's search fires from its own node checkpoint (`materialEngine.visit` /
`tactics.checkpoint`). The limit itself (`gameStallLimitMs(speedScale)`, 120 s / speed) is only a last
resort: paused time and background-tab time are not counted, so a long option-B search, several lanes
sharing the main thread, or a paused event cannot manufacture a technical draw. There is no whole-game
wall-clock cap, because on the clock at 1× a 3+2 game legitimately runs for minutes.

**Ending a run is two verbs** (`RunControl`): `stop` abandons — the games in play return `null` and are dropped —
while `drain` only refuses the *next* job, so the ones in hand finish and are recorded. Only the "may I start
another?" checks read `drain` (`runJobs`'s lane head, the arena lane), never `playGame`'s `isStopped`, which is
what keeps a draining game ordinary. The runner exposes `end()` for the graceful path (it also clears `paused`
and closes a pending human game) and `stop()` for **Stop now**; both close the event as `stopped`, because the
schedule did not complete.

## Recurring patterns

- **A degraded path must say so.** When a policy cannot run (v2 without a decidable pass, an engine that cannot be
  reached), the decision records why (`BotDecision.fallback`) and the move note carries it. Silent degradation is
  how "the inspector says Qxb7, the game played b5" becomes unexplainable.
- **Library → workshop routing.** `App.openBotInBuilder` sends a bot with `tuning.policy === 'v2'` and a valid
  `modelV2` into `Bot builder v2` (via `builderV2BotId`; the component is keyed by bot id so another bot remounts into
  a fresh draft) and every other bot into the v1 builder. The v2 nav item calls `startNewModelBot`, which is a blank
  draft on purpose — the inspector and Save both need a model, so a fresh workshop asks for a build first.
- **Review keyboard.** `ReviewPanel` (tournament **and** Study Lab) owns ←/→/Home/End plus `f` to flip, and a **Copy
  FEN** button that copies the *displayed* position. The Play board accepts `f` too. Both handlers ignore events from
  `INPUT` / `SELECT` / `TEXTAREA`.
- **Bug reports carry their own evidence.** `__BUILD_ID__` is `<short sha>[-dirty] · YYYY-MM-DD HH:mm ±hh:mm`
  (commit + offset made explicit, since the Pages build runs on a UTC runner), printed on boot and shown in
  Data & storage, and an adjudicated game stores `PlayedGame.technical = { message, stack }` so the review
  panel can show and copy it after a reload.
- **Persisted state is always normalized.** `normalizeBot` clamps every tuning field and migrates
  legacy profiles (missing fields fall back to `DEFAULT_TUNING`, one flat breadth becomes a flat
  curve). A file is no different: `botPack.ts` runs every entry through `normalizeBot` on the way in (and
  refuses an unreadable v2 model by name rather than letting it be downgraded to the motif policy), so a
  hand-edited pack hits exactly the clamps a profile read from IndexedDB hits.
- **A file that carries data into a library merges; only a backup replaces.** `Load bots` (`botPack.ts` →
  `applyBotImport`) answers a collision the way a file manager does — ignore, replace, or keep both under a new
  name — and never calls `replaceWorkspace`. The file carries no `id` or timestamps (they point into one browser), so
  *replace* keeps those from the saved record and overwrites what the file does carry. **Books are matched by content,
  not by name**: the same `.bin` already in the library is reused, so loading a pack twice saves nothing twice and every
  duplicate bot shares one book, while a same-named but different book is renamed. Only books an accepted bot opens with
  are written — ignoring a bot must not litter the library with its repertoire.
- **Budgeted async loops** yield to the event loop (`checkpoint`), honor `shouldAbort`, and throw
  sentinels instead of returning partial "results".
- **A UI yield is a task, not a timer.** Anything that stops mid-loop to let the page paint calls
  `yieldToUi()` (`src/lib/yield.ts`), never `setTimeout(…, 0)`: a hidden tab clamps timers to a second and then
  to once a minute, which turns "yield between items" into "pause the whole run until the tab is clicked".
  The helper prefers `scheduler.yield()`, then Node's `setImmediate` (a `MessagePort` keeps Node alive, so the
  suites would never exit), then a shared `MessageChannel` task with an explicit `port1.start()`.
  Progress that a user reads is a **bar**, not a changing number in the layout — see the mass builder's
  `.row-progress` and the builders' `.builder-note`.
- **Immutable updates via functional state setters** in React; refs mirror bots/books so long-running
  async runners never read stale state.
- **Non-React core.** Anything testable lives in `src/lib` and takes plain arguments.
- **Test everything through public exports.** Suites import from `src/lib/*` exactly as the app does.
