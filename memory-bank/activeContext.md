# Active Context

## Position browsing, imports and shared styles (2026-12-14)

Train → Position Motif DB always opens the browser, even with an empty database.
Keep filters on the left, matching games directly below the same-width board,
and the solution on the right. The list scrolls within a 12-result page.
Data & storage contains Harvest PGN and Manage database. Leaving storage stops
the harvest, including a direct switch to the position browser. SQLite backups
remain separate from the workspace JSON.

Opening books groups individual and folder imports above the PGN creator on
desktop. On narrow screens the import controls precede the library.

Use the shared borderless styles in `src/index.css` with 8px panel corners,
5px controls and boards, and the pill-shaped navigation. Preserve keyboard focus
and move indicators. Reserve stable scrollbar gutters on vertical scrollers,
including textareas. Check overflow against the available document width because
the browser can reserve space even when the scrollbar is hidden.

## Navigation, Play and Lichess (2026-12-14)

The top-center menu hides after idle time. Its handle fades completely after another
three seconds. Keep the hit area available for mouse, touch and keyboard. The logo
and current title share a stable masthead outside the animated workspace.

On desktop, keep setup on the left, the board above the charts in the middle, and
the compact scoresheet centered vertically beside the board. The large clocks sit
against the board-facing edge. Move history scrolls between the player rows.
Review keeps the board fixed and shows the score after the last move.

Tactics shares Play’s board size and position. Keep puzzle setup, instructions and
ratings on the left and move entry, history and hints on the right. Avoid scaling
the board when switching views.

Lichess connections default to the current tab. Remember this device is opt-in
before or after sign-in. Turning it off retains the current tab's access. Disconnect
removes the connection and requests revocation. Saved game history survives.

## Standalone game analysis (2026-12-14)

Reserve at least 45% of the desktop grid for Insights and the two story views.
Show the White-relative score in the Advantage header. The graph is 130px tall,
or 110px during previews to leave room for Back to game.

Under Train → Game analysis, import one PGN, including a custom
FEN start, or open a finished game from Play. Replay works without the engine. The
two-pass review defaults to depth 20, eight plies per explanation and all motif families.
The standalone workspace starts its own scan at the same default depth as Play.
Play, Game Analysis and Lichess Stats share `reviewBlunder`. The 12-ply material
window stays fixed when explanation length changes. A deficit at ply 12 gets
one more move per side to check for recovery. Saved Lichess IDs keep their counts.

Keep evaluations White-relative everywhere, including Black-to-move setups and flipped
boards. Keep the 121 review predicates separate from the 30 bot-personality predicates.
Review explains which ideas appear, disappear or become stronger in competing lines.

The current review lives in memory. Leaving stops the job and preserves partial results.
Insights, Game Story and Story Graph share the board and mainline selection. Story
views are available from six plies onward, including in replay. The graph expands
over notation on desktop. Keep the win-probability curve in the main chart under
the board. The notebook button beside the arrows opens the displayed FEN in Study,
including variation previews. Custom move comparisons, saved reviews and tournament
shortcuts remain future work.

## Visualization training (2026-12-13)

Train → Tactics now runs the visualization exercise from the sibling Chess-Visualization
project. New puzzle requests one Lichess puzzle at the chosen difficulty. Guests use
anonymous requests. Signed-in users share the Lichess Stats OAuth session with
puzzle:read and puzzle:write (older sessions need a reconnect). The authenticated
GET /api/puzzle/next uses the player's queue. When a solver finishes a line, POST
/api/puzzle/batch/mix?nb=0 sends one result with rated:false, win only on clean solves.
Reveals and skips stay local, so Lichess may repeat a puzzle. The board
stays at the position after initialPly + 1 minus the available context (default 4,
capped at initialPly). The move list includes the opponent's setup move when depth > 0.
SAN, UCI and square gestures use the hidden solving position. Replies play automatically.

UserProfile.tacticsRatings stores independent Elo and games_played values keyed by the
selected plies back, including 0. Each starts at 1500 and uses eloUpdate against the
puzzle rating. The first error or reveal scores one loss immediately. Retries are practice,
and a clean finish scores one win. Hints and untouched skips are unscored. Reset session
clears session results only. updateProfile saves ratings alongside the normal profile in
IndexedDB and normalizeUser preserves them in workspace backups. Flip and depth are
localStorage preferences. Full-game Elo is independent. The flip control shows the
bottom color and flags a manual flip relative to the solver. Mouse and touch drags
move a grey chip over the static diagram. A tap parks it on a square. Returning a
drag to its origin or releasing off-board cancels without scoring.

## Workspace refresh (2026-12-13)

Play a game remains the default. Train groups Tactics, Game analysis, Position Motif DB and PGN / FEN study.
Bots groups Tournament, Bot library, Bot builder v2 and Opening books. Lichess Stats and
Data & storage remain standalone. Game analysis opens the review workspace.
Post-game review still works independently. The library retains the
original builder for classic bots and the New bot action.

The shell keeps the forest green, gold and board palette. Page titles now match navigation.
Navigation.tsx owns the five icons and submenus. Keep responsive navigation rules in src/index.css.

## Audit repairs (2026-12-13)

Six local commits cover the twelve audit findings. The numbers below follow the detailed findings.

| Commit | Findings | What changed |
| --- | --- | --- |
| `251e1ce` | 1, 2, 3 | A failed boot leaves the backup detached. Stop retires the analysis worker. Failed material searches during harvest leave the game available for retry. |
| `37d2e4e` | 4, 7, 11 | Human games must match the pending tournament, round and players. Play uses the selected event clock for validation. OAuth asks before leaving the page. |
| `78a7285` | 5, 6, 9 | Restore the profile and library together. Commit stats before displaying them. Merge changes against the latest IndexedDB profile across tabs. |
| `83a4742` | 8 | Both live and simulated timeouts check the opponent's mating material. |
| `8b63862` | 10 | Incremental exports track the latest completed batch separately for each account, time control and rating selection. |
| `ae9f119` | 12 | `useWorkspace` owns startup, profile state, backup and restore. The app supplies board and editor reset callbacks. |

The test matrix and limitations are in `progress.md`. The implementation notes in `systemPatterns.md`
supersede older entries here that describe startup in App.tsx or a separate profile write after seeding.

## Lichess Stats (2026-12-13)

The player can connect Lichess and pull up to 100 recent standard games **per speed** for blitz, rapid
and classical. Classical is included by explicit clarification. Bullet is excluded. Rated and Casual
can be checked together and share the 100-game limit for each speed. They control the next pull.
The chart dropdown filters saved daily counts by time control or shows all three.

**Final decision.** Every saved game ID is final for that account. The earlier idea of rechecking
unannotated games was dropped. Use Lichess's own blunder judgments where analysis exists. Otherwise
run Motif's normal post-game classifier locally with the selected Stockfish 19 Lite or Full at depth 20.
Count only the connected player's moves. M and L can overlap, and some blunders have neither tag.

Each completed game updates the local profile and triggers the existing linked JSON autosave.
Stopping or leaving the view cancels the current review. Pull again to resume within the latest
100 matching games. A large first pull can take hours. Live Lichess authorization and the Full build
still need an end-to-end check. The browser suite used mocked Lichess responses and real Lite WASM.

## Fixed (2026-12-09 — the `L` amount is the end of the material check, not the dip it stopped on)

**The ask.** *"When user plays a game, and asks for game review, our annotations add L / M, and notes the material
lost / missed and at what ply (x) this became obvious. However, what's mentioned is the mat parity deficit at ply x.
The wanted behavior is what should be mentioned is the true mat parity at the end of the mat parity check for
blunders. … One's blunder loses the exchange (R vs minor piece) which is a material loss worth 2 points (5-3). If at
ply 4, the opponent captured the rook, the game review shows that the blunder is worth 5 points of material. However,
the true material worth of the lost material is just 2 points. … Still show the same X."* Exactly right, and the
cause was narrower than the wording suggests: `deficit` was **already** `base − end` (`measure`), but "the end" was
whatever ply the walked line happened to stop on, and the played line is only as long as the engine's PV.

- **Reproduced with the real bundled engine** (`test-artifacts/blunder-exchange-probe.ts`, the app's own shape —
  `Hash 32`, `MultiPV 1`, `go depth 20 movetime 1800`, `parseUciInfoScore`'s acceptance rule). On
  `6k1/5ppp/8/1b6/8/8/5PPP/5RK1 w - - 0 1`, `h3??` and a PV of one move:

  ```
  walk  : p1 2.00 · p2 -3.00            base 2.00 · end -3.00 · deficit 5.00
  note  : L ends 5.00 down by ply 2        ← the whole rook
  ```

  and with the line continued past the recapture (`Bxf1 Kxf1 …` to ply 12) the same position reads
  `p1 2.00 · p2 -3.00 · p3 0.00 … p12 0.00`, `deficit 2.00`, `L ends 2.00 down by ply 2` — the exchange. The three
  reported exchange-loss positions (`16…Rxb4`, `33…Rxb2`, and the h3 fixture above) all read 2.00 when the PV is
  long, so the bug is not the arithmetic but **how long the check ran**: a PV that stops on `…BxR` makes the dip
  (5.00) the "end". PV length is not reliable — 2 of 11 sampled plies of a real game gave a PV shorter than the
  12-ply horizon (`Hash 32`, depth 13-17, 10-18 plies), and a mate line truncates sooner still.
- **`materialCheckLine`** (new, `blunderNote.ts`) continues a short line **by asking the engine for its best play
  from the position it stopped at**, until `1 + line.length` can reach `MATERIAL_HORIZON` (12 plies). The search is
  injected, so the module stays engine-free and the rule stays testable; `MATERIAL_TOP_UP_ATTEMPTS = 2` originally bounded it (superseded on 2026-12-14), an
  empty PV / an unreplayable move / a throwing engine all stop the walk where it is (silence, never a guess), and a
  line that already reaches the horizon is returned untouched and costs nothing.
- **`gameAnalysis.ts`**: `evaluatePlayedMove` grew `playedPv` (it walks `after.pv` unless handed a longer line), and
  `analyzeGame` tops up **only a blunder whose line is short** (`1 + replyPv.length < MATERIAL_HORIZON`) and re-reads
  the note — one extra `evaluateFen` call on the rare move where it matters, the same "re-price a short line" rule
  the v2 builder applies (`AnalyzeSettings.minPv`). The run token is re-checked afterwards, so Stop still wins.
- **`ply` never moves.** It is `firstBelow` — the first sample below `base`, the point where material stops being
  recoverable — and continuing a line can only add plies after it. Only the amount changes, which is the ask.
- **Tests** (`tests/matchmaking-analysis.ts`, cases h/i/j). A hand-built 12-ply exchange (`h3?? Bc4 f4 Bxf1 Kxf1`
  then king shuffling, every move replayed through chess.js first): the 4-ply `replyPv` reads
  `L ends 5.00 down by ply 4` (the reported string), the full line reads `L ends 2.00 down by ply 4`, and both keep
  `ply 4`. `materialCheckLine` is pinned on: the exact FEN it asks about (after the capture), one search, no search
  for a line that already reaches the horizon, an empty continuation, an unreplayable one (`…e2e4` with no pawn on
  e2), and an engine that throws. `evaluatePlayedMove` is pinned both ways (`playedPv` swaps 5.00 for 2.00 and
  changes no score).
- Verified: `tsc` clean; `matchmaking-analysis`, `smoke`, `modelv2` pass; the live probe above prints `note: L ends
  5.00 down by ply 2` → `fixed: L ends 2.00 down by ply 2` against Stockfish 19.
- **Known limits, unchanged and shared with the gate.** Material that only comes due after ply 12 is still
  invisible, and a blunder whose line stops short *and* cannot be continued (a mate line, a dead position) still
  reads the last parity it has — the honest floor, since the alternative is inventing plies.

## Added (2026-12-09 — the phone game review: the board stays, the arrows are under it)

The user reviews games on a phone with Lichess open beside ours and said what was wrong with ours in two
sentences: *"make it like lichess such that the board doesn't move around when replaying moves. the arrows at
the lower right is for moving forward backward"* — and, separately, *"for the time spent graph, let's also
overlay the time remaining graph. no need to add duration, i think they did ave duration per move — no need
for us."* A finished game on a phone used to drop straight back into the ordinary stacked layout: the board
at the top, then the whole match panel below it, so touching any stepping control (a move cell, a chart bar)
either scrolled the page out from under the board or left the board off-screen — and the only arrows were at
the bottom of that long scroll.

- **`phoneReview`** (`src/App.tsx`) is the third Play-screen shape, beside `mobileFocus`:
  `view === 'play' && compactPlay && gameState === 'finished' && moveRecords.length > 0`. It is deliberately
  *not* `mobileFocus` extended: during a game the panel is gone, after it the report is the thing to read —
  so the review keeps the board **band** and the whole panel, and pins the former.
- **The band.** With the page header hidden again, the board area keeps two player lines, the board, the
  board footer and the **reused scoresheet strip**, and gains `.mobile-review-bar`: a `.review-ply` readout
  (`3. a6` / `Starting position`, `aria-live`) on the left and **four arrows at the lower right** — first,
  back, forward, latest — as 40×34 px touch targets. Their `aria-label`s are distinct on purpose
  (`Jump to the first position` / `Step back one move` / `Step forward one move` / `Jump to the latest
  position`) so a locator can never be ambiguous with the desktop set (`First position` / `Previous
  position` / …). The readout exists because the strip may have scrolled the move being viewed away.
- **The report is the only scroll pane.** `.app-shell.review-shell { height: 100dvh; overflow: hidden }` →
  `.main-shell` → `.content` → `.review-play` → `.play-grid.review-grid` are flex columns with
  `min-height: 0`, `.board-area` is `flex: none`, and `.match-panel { flex: 1 1 auto; overflow-y: auto }`.
  The page itself therefore has nothing to scroll (`scrollHeight === innerHeight`, measured), which is what
  actually fixes the report: `scrollIntoView` on `.move-cell.selected` (and the strip chip) can only move
  the report pane now. `.review-play .move-list { flex: 0 0 auto; overflow: visible }` keeps it one pane
  instead of a nested scroller inside the pane. The move-cell call also gained `inline: 'nearest'`.
- The old sidebar once consumed the phone report space. Keep the browser assertion
  `pane.clientHeight >= 150` for the tested portrait viewport. On a 360×640 phone the pane was 33 px, so the board gives the pixels up:
  `.review-play .board-frame { max-width: max(200px, calc(100dvh - 420px)) }` → 210 px board + 141 px pane
  there, and unchanged where there is room (390×844: board 348 / pane 207; 360×800: 318 / 193).
- **A short viewport keeps the ordinary layout.** All of the above lives inside
  `@media (max-width: 870px) and (min-height: 600px)`; a landscape phone (measured 740×360) scrolls the page
  as before rather than clipping the board (board 606 wide, pane 470, page scrollable). The review bar and
  its arrows still render there.
- **The pane's own copy.** `.review-play .match-panel-title-wrap .eyebrow` is hidden: the board already names
  both players, and on a 328 px panel "YOUR MATCH · 16 BOTS IN POOL" wrapped to two lines and ate the short
  pane. Nothing else in the panel changed — the analysis trigger and summary, the charts, the move list, the
  PGN actions, the bottom history controls and "Next Random Opponent" all still there, one scroll away.
- **A finished game enters the review from the top**: the existing `scrollTo` effect now keys on
  `mobileFocus || phoneReview`. Desktop is untouched (`phoneReview` is false), so the zero-scroll fit
  assertions at 1440×900 and 1366×768 still hold.

- **Time remaining, overlaid on the time spent** (`src/components/GameCharts.tsx`). The Move Times tab draws
  one polyline per side, mirrored inside its own half of the chart — White's clock above the axis, Black's
  below — over a shared scale `maxRemaining = max(startMs, every clockMs)`, where `startMs` is the first
  record's `clockMs + usedMs` (the closest read on the starting time a `MoveRecord` carries on its own; no
  time-control prop was added). Each line opens at the left edge with the full clock, joins that side's own
  moves, then runs flat to the right edge because a clock keeps its value after its last move. Colours
  `#9fd8e8` / `#5f9fb8`, `vector-effect: non-scaling-stroke`. The readout and the bar tooltips gained the
  number the graph is about (`5. O-O · 0.0s · 10:23 left`); no duration or average-per-move label, as asked.
  **A remaining line can rise** — with an increment a fast move *gains* clock (measured in the 3+2 fixture),
  so a monotonicity assertion would be a lie; the test pins the mirroring and the full-clock start instead.
- **Tests.** New `tests/mobile-review.mjs` (390×844, touch): the shell shape (no header, one strip, the
  review bar with four arrows, the panel, the charts), the page cannot scroll (844/844), the arrows sit at
  the board's lower right (`right` edge == the board frame's), and a `boardMustNotMove` helper wraps **every**
  stepping control — back, first, forward, latest, a scoresheet chip, a chart bar, and scrolling the pane
  itself — asserting the board's box is identical and neither `window.scrollY` nor `documentTop` moved. It
  also proves the pane is the scroller (`overflow-y: auto`, `scrollHeight > clientHeight`, ≥150 px tall) and
  the chart overlay: two `.remaining-line` polylines, ≥3 points each, all of White's above the axis and all
  of Black's below it, both opening at full clock, with the readout ending `left`.
  `tests/postgame-browser.mjs` gained the desktop half of that (`2` remaining lines on the Move Times tab).
- Verified: `tsc` clean, `vite build` 3,918.33 kB; `mobile-review`, `mobile-play`, `browser`,
  `postgame-browser`, `drag` and `premove` all pass against `vite preview` (`127.0.0.1:4319`).
- **Known limits.** The pane is ~200 px on a 390-wide phone, so roughly half the report is a scroll away;
  Lichess buys room with a collapse-chevron on the board, which we do not have yet — that is the next step
  if the pane ever feels tight. And only `finished` games are pinned: reviewing *during* a game on a phone
  still uses the focus screen, where the footer's "Return to live" is the way back.

## Added (2026-12-09 — a bot library you can carry: **Save all bots** / **Load bots**)

The library could share **one** bot (builder → *Share bot (.json)* → *Import bot*, into the workshop) and could only be
moved as a whole **backup**, which replaces the library, the books and the profile. The user asked for the obvious
middle: save every bot, ratings included, with no user info, and load them back with the file-manager answers to a
collision — then asked the follow-up that decides whether the feature is worth anything: *"can user B get magnus **and**
magnusbook, or only magnus?"* The first version answered "only magnus", which is why the pack is now **version 2 and
carries the books**. Also asked — and answered in the README — was the confusion underneath: **Save bot** writes to
IndexedDB, **Share bot (.json)** is the file, and yes, that file is what **Import bot** reads.

- **New `src/lib/botPack.ts`** — the *bot pack*: `{ format: 'motif-chess-studio/bot-pack', version: 2, exportedAt,
  bots: [...], books: [...] }`. An entry is `BotPackEntry = Omit<BotProfile, 'id' | 'createdAt' | 'updatedAt' |
  'bookId'> & { book?: string }`: the first four are pointers into one browser (an id, local history, a `.bin` in *this*
  IndexedDB) so they never travel, and `book` replaces the link — the **key of a book in the same file**, meaningless
  anywhere else. `rating` and `games_played` travel (the point: "including their current ratings"). `botPackEntry` names
  every field explicitly so a future profile field cannot be exported by accident, and there is still no `user` key.
- **The book travels, because a bot without one is not the bot.** A v2 model never learned its first `skipMoves` moves —
  the opening book is the whole difference between "my repertoire" and "Stockfish's top choice" (the 2026-12-07
  "it doesn't know my opening" report). `botPack(bots, books)` inlines each used book as base64 in `books`
  (`encodeBookData`, the same encoder `exportWorkspace` uses — both now live in `storage.ts`, so a backup and a pack
  cannot drift), **once per book**: two bots built from one repertoire share a key and ship one copy. A bot whose
  `bookId` does not resolve simply ships without a book, which is exactly what it plays with here.
- **One reader for three files.** `readBotPackFile` detects a pack, a `motif-chess-studio` v2 **backup** (its bots *and*
  books, so a backup can be raided for personalities without replacing everything) or a single **shared bot / bare
  model** (`readSharedBotFile`), and returns `{ entries, books, source, warnings }`. Every entry is built through
  `normalizeBot` (`entryFrom`), so a hand-edited file hits exactly the clamps a profile read from IndexedDB hits (win
  floor 250 → 100, gate depth over the engine ceiling → `MAX_MATERIAL_PLY`, a non-numeric rating → 1500, unknown keys
  dropped). Tuning is read through a key whitelist, and `policy` is never read: a bot is a v2 bot when it brought a
  **validated** model. A model `normalizeV2Model` rejects is refused **by name** — silently downgrading to the motif
  policy would play a bot that is not the one in the file. A **book** is the one thing dropped rather than fatal
  (`booksFrom`: truncated base64, or bytes that are not whole 16-byte Polyglot entries) — it is an attachment, not the
  personality — but it goes into `warnings` ("Broken book could not be read, so a bot that used it arrives without an
  opening book") and the toast repeats it, plus a second warning when a bot points at a book the file does not hold.
- **The three file-copy answers, as pure functions.** `planBotImport(entries, existing, books)` marks a conflict when the
  `mbot_` handle already exists (that handle is the bot's identity in PGNs, standings and the ladder) and defaults it to
  `ignore`; it also carries the incoming book's **name**, so the dialog can say what arrives with the bot.
  `applyBotImport({ items, bots, books, existingBooks })` returns `{ library, written, books, added, replaced,
  duplicated, ignored, attached }`: **ignore** writes nothing; **replace** keeps the saved record's `id` and
  `createdAt`, takes the book the file carries and keeps the attached one only when the file has none; **duplicate**/*add*
  makes a fresh record with `uniqueBotName`, which renames against **handles** — `botUsername` cuts its slug at 20
  characters, so `Name (2)` can still collide and the base is shortened until the suffix lands inside that window. Two
  identically named bots *inside one file* are renamed on their own, because nothing is in conflict and nothing may be
  overwritten.
- **Books are matched by bytes, and only kept ones are saved.** `bookIdFor` looks for identical `data` in the library
  first (`sameBook`), so loading the same pack twice reuses the `.bin` instead of saving it again, and 32 duplicated bots
  share 17 books; a *different* book with the same name becomes `Name (2)` (`uniqueBookName`, case-insensitive); and a
  book is only created when an accepted bot actually opens with it, so ignoring a bot does not litter the library with
  its repertoire.
- **New `src/components/BotImportDialog.tsx`** — the dialog a file manager shows: one row per bot with its handle, Elo,
  games, policy **and the book it arrives with**, the conflict named underneath ("Your library has **Spear6000** — Elo
  1641, 13 games, with an opening book"), a per-row Ignore / Replace / Duplicate, and **Do this for all N conflicts**,
  which spreads the answer you just gave. It only opens when something conflicts: an all-new file is added straight away,
  because a dialog that can only say yes is in the way. Esc, the ×, the overlay and Cancel all dismiss it.
- **`App.tsx`** — the library toolbar gained `Save all` and `Load` (labelled `.board-tool`s beside the mass create/edit
  icons; `.bot-library-tools` replaces the inline flex). `saveAllBots` downloads `motif-bots-<date>.json` (810 KB for the
  shipped 16 bots + 16 books, models included); `loadBotsFile` holds the decoded books in `pendingBooksRef`, plans, skips
  the dialog when nothing conflicts, and `finishBotImport` saves the new books through `saveBook` and then the bots
  through `saveBot`, toasting the counts (`Bots loaded — 3 added · 2 opening books`, or `Nothing loaded: 2 skipped`) with
  the first warning appended. It never calls `replaceWorkspace`: loading merges.
- **Tests.** New `tests/botpack.ts` pins the file (no `user`, no ids, Elo travels, the model survives, the book rides
  along **once** for two bots with its bytes and re-measured counts intact), the round trip into an empty library (bot
  *and* book), the same `.bin` reused on a second load, `Name (2)` for a different book with the same name, each of the
  three answers (replace takes the file's book; a file with no book leaves the attached one alone; duplicate is
  `Name (2)` sharing the imported book), the in-file double, the handle-window rename, the shared-bot / bare-model /
  backup sources (a backup's `bookId` becomes the file's `book` link, so a bot loaded out of a backup still opens with
  its repertoire), every refusal sentence, a corrupt book costing only the book, and the clamps.
  `test-artifacts/botpack-check.mjs` (gitignored, Playwright) runs it against the shipped 16-bot library: save → 16 bots,
  no profile, 16 books (810 KB), the dialog lists 16 conflicts and names each book, *Do this for all* + Replace keeps the
  library at 16 **and reuses all 17 books**, Duplicate doubles it to 32 with `Spear6000 (2)` at ELO 1641 while the book
  count stays 17, the imported copy's builder reads `Attached: Spear6000 · opening`, and an all-new file is added without
  a dialog with its book intact (`botpack-dialog.png`). It also reads the **`title` of the Save all button**: the
  tooltip is the only place a user learns what the file holds, and it still said "without your player profile or
  opening books" for a while after the pack started carrying them — behaviour and copy can drift, so both are pinned.
- **Backup vs pack, measured (same day, question: "my backup json carries the books right?").** Yes: `exportWorkspace`
  base64s the **whole** book store, attached or not, and autosave re-writes it 900 ms after any change to `bots`, `books`
  or `user` (`useEffect` on those three, `writeBackupHandle` → false without permission, which shows as
  NEEDS PERMISSION). `test-artifacts/backup-books-check.mjs` proves the recovery: upload a hand-built one-entry
  `.bin` the seed does not ship (16 bytes: key / move / weight / learn — a valid Polyglot book by `inspectBook`'s rules,
  named after the file), download a backup (18 books, every one base64, the unattached probe included and byte-identical),
  wipe the origin with CDP `Storage.clearDataForOrigin`, reload → **17 books again, i.e. the shipped seed re-seeds the
  library** and nothing of ours survives (this is the part users are surprised by), then *Load backup JSON* → all 18
  books back, the probe reading `1 positions / 1 moves`, and a second export byte-identical. So the honest answer is
  "yes, **if** a backup file exists": nothing outside IndexedDB holds a `.bin` until one is downloaded or linked, and
  the handle lives in IndexedDB (`handles` store), so a wipe loses the *link*, never the file.

## Added (2026-12-09 — a blunder says *why*: **M** missed a win, **L** gave material away)

A `??` was a bare label. Now every blunder carries the bot builder's own two readings, so the review and the bot
explain a mistake with the same vocabulary.

- **One rule, one place.** New `src/lib/blunderNote.ts` → `blunderNote({ beforeFen, color, bestPv, bestWhiteMate,
  playedUci, replyPv, afterWhiteMate, debtCp })` returns `{ tags, missedWin?, materialLoss?, text }` or `null`.
  **M** is the win-conversion tier (`winTargetOf`): the best line's `gain >= WIN_THRESHOLD` with `gainPly !== null`
  (a whole pawn still there at the end of a line that answered back) measured against `base = root + debt`, **or** a
  mate in `n ≤ 6` (`2n − 1 ≤ 12`). **L** is the material gate (`materialError` minus its win% floor — the move is
  already a blunder): the played line's `deficit > 0` banded by the ply where it first falls below `base`, **or** a
  forced mate against the mover. Same 4 / 8 / 12 bands as the sliders, so `L ends 5.00 down by ply 2` reads like the
  inspector.
- **No extra engine pass.** `evaluateFen` already parsed a PV and threw it away; it is now kept on
  `PositionEval.pv` (optional, so hand-built fixtures still typecheck, and only ever assigned from a *non-empty*
  parsed PV so a deeper score line can never blank it), and the played move's own line is reconstructed as
  `[playedUci, ...after.pv]` — the exact shape a MultiPV candidate has for the gate. The debt is the opponent's last
  capture, read from the `chess.js` replay `analyzeGame` already runs (`captures[]` + `captureValue`), because
  `MoveRecord` does not carry `captured`.
- **Silence is not a verdict.** A `short`/empty walk, a FEN chess.js cannot parse (`safeProfile`), or a positional
  blunder with no material or mate inside 12 plies all give `null` — the move keeps its plain `??`. `M` is also
  suppressed when the played line reaches the same win (same material held, or a mate no slower), so "missed" means
  it was genuinely left on the table.
- **Where it shows:** `MoveAnalysis.blunder` → the move list (`g4 ?? L`), the ply inspector (`L` pill +
  `mated in 1`), `SideSummary.missedWins` / `materialLosses` (`1?? 1L`), the chart dot tooltip, and the PGN comment
  (`2. g4 {[%eval #-1] [%clk …] [%emt …] L mated in 1}`). CSS: `.ply-insp-tag`, `.ply-insp-note`, `.move-tag`,
  `.err-counts i.miss/loss`.
- **A dead branch was removed on purpose.** An `afterMatedSide` reading ("the after position is terminal with the
  mover to move") can never happen for a blunder — the opponent is always to move after your move — and the live
  `g4??` reading proved the mate comes from the *score* (`-#1`). It was deleted rather than kept "just in case", and
  the test that fabricated that impossible `PositionEval` was rewritten to the real Fool's Mate score.
- **Tests.** `tests/matchmaking-analysis.ts` grew six cases whose PVs are replayed through chess.js first, so no
  fixture can describe an illegal line: `M` on a won rook (`missed +5.00 by ply 1`), `L` under a `…Nxc3` debt (and
  the same line reading *level* with `debtCp 0`), `L` by mate on Fool's Mate, `L` from a `#-1` score, both tags at
  once (`M missed +5.00 by ply 1 · L ends 5.00 down by ply 2`), and two silences (the win the player took; an empty
  PV). One extra assertion pins that the whole PV survives `parseUciInfoScore`, the only source of `PositionEval.pv`.
  `test-artifacts/blunder-tags-check.mjs` (gitignored, Playwright) retries the Fool's Mate game until the bot's reply
  actually makes `2.g4` a `??` (…e5/…e6 mate, …c5 is only a `?` — a game with no blunder proves nothing), then reads
  the tag out of the move list, the inspector and the clipboard PGN. Verified live: `f3 ? -0.76 | e6 -0.43 |
  g4 ?? L -#1`, inspector `2. g4?? BLUNDER L -#1 -46.1% mated in 1 Best: e4`, side card `0?! 1? 1?? 1L`, PGN
  `2. g4 {… L mated in 1}`.
- `tsc` clean, `vite build` 3 899.30 kB, `matchmaking-analysis` / `modelv2` pass, `postgame-browser.mjs` passes (the
  zero-scroll fit at 1440×900 and 1366×768 survives the extra pills).
- **Known gap:** the live browser run only exercised the *mate* branch. The material-walk branch (and therefore the
  real-engine `PositionEval.pv` feed) is covered by the unit fixtures and the parse assertion, not end-to-end — the
  bot's replies decide whether a deliberately hung piece is a `??`, so a deterministic browser fixture still needs a
  position where the refutation is forced. Same shared limit as the gate: material that only comes due after ply 12
  is invisible, and a position whose d20 output is only `upperbound`/`lowerbound` yields no PV, hence no tag.


## Added (2026-12-09 — ending a tournament finishes the games in play)

`Stop` was the only way out of a run, and it *abandoned* the games in flight: `playGame` returns `null` at the next
move boundary when `isStopped` is true, and `runBotPairing` answers `if (!game) { if (control.stop) return; … }` —
so an arena ended mid-game dropped those games entirely and the standings could never reconcile.

- **`RunControl` gained `drain`** (`src/lib/arena.ts`). `stop` still abandons; `drain` refuses the *next* game and
  lets the ones in hand finish. `runJobs` and the arena lane only added `|| control.drain` where they decide
  whether to *start* something, so what happens to the game already running is unchanged; `playGame`'s
  `isStopped` still reads `stop` alone, which is exactly why a draining game is played to its own end and recorded
  like any other. The round-robin loop with a human breaks out of the round list on either flag and still awaits
  the bot games it already launched.
- **`useTournamentRunner` exposes `end()`** (graceful) beside `stop()` (hard) and a transient `draining` flag
  (never persisted; a reload still restores a running event as `stopped`). `end()` clears `paused` — a paused run
  would never drain — and closes a pending human game, which cannot be "finished". Both endings commit
  `status: 'stopped'`, because the schedule did not complete.
- **UI** (`TournamentView`): **End arena / End tournament** replaces Stop (confirmed, with the contract in the
  `title`); while draining the status row reads *Ending — N games still in play, no new pairings*, **Pause** is
  hidden (it would only stall the drain) and **Stop now** is the escape hatch that abandons the rest and records
  nothing.
- **Tests.** `tests/smoke.ts` pins `runJobs` three ways: every job runs once, `drain` lets the job in hand finish
  and starts nothing else, `stop` never reaches the second job. `tests/tournament-human.mjs`'s human round robin now
  ends a *live* event with **End tournament** (a pending human game is closed by it) and waits for `STOPPED`.
  The arena *mid-flight* drain is **not** covered in the browser on purpose: a bot-vs-bot game keeps the renderer
  busy in its main-thread tactical search, so Playwright cannot get a reliable slot to press End while games are in
  play (every probe showed `page.evaluate` starved for 10 s+ at a stretch, with 1 or 2 lanes, 200 ms caps and 4×
  simulation speed alike) — the same lag a real user feels. That gap is worth a separate look: the arena's
  per-move work is main-thread, and `yieldToUi()` would be the right yield there too.
- Known limit: a draining game is bounded by its own `maxMoves` and clock, and the stall watchdog still
  adjudicates a genuinely silent game — except while the tab is hidden, where the watchdog deliberately does not
  count silence, so a truly hung game keeps the drain open until **Stop now**.

## Added (2026-12-09 — a background mass build keeps moving, and progress is a bar)

- **The yield between long-loop items is no longer a timer.** `MassBuilder.tick` (once per analysed position),
  `fit.nextTick`, `parsePgnCollection` (every 15 games), `profilePositions` (every 12), `collectQualitySamples`
  and `buildSfFitSamples` all yielded with `setTimeout(…, 0)`. A hidden tab clamps that to ≥1 s, then to once a
  minute, and may freeze the page — which is exactly why a background mass build looked like it finished one name
  and then waited for the tab to be clicked (50 positions = 50 timers; 120 games = 8 more). New
  `src/lib/yield.ts` → `yieldToUi()`: `scheduler.yield()` when the host has it, then Node's `setImmediate`, then a
  shared `MessageChannel` task (created once, `port1.onmessage` + an explicit `port1.start()`, a FIFO of
  resolvers). Tasks are not timers, so the loop keeps moving in the background and is no slower in the foreground.
  Two host quirks cost a debug cycle each: Node does **not** auto-start a `MessagePort` from `onmessage` (the
  helper hung until `start()` was added), and an open `MessagePort` **keeps the Node process alive**, so the unit
  suite printed "passed" and then never exited — hence `setImmediate` is preferred in Node and the channel is only
  ever created in a browser. What is still timer-bound, and has to stay: the engine's own `setTimeout` budgets,
  `lichessQueue`'s polite 1.2 s gap (a *slower* gap in the background is not a bug) and painting itself.
- **The mass builder says when the tab is in the background.** A `visibilitychange` watcher sets `backgroundTab`
  and renders `.mass-note`: *"This tab is in the background. The browser slows timers down here (and may freeze the
  page) … The run itself keeps going."* It is not gated on a run, so it appears the moment the view is opened.
- **Progress is a bar, not a count.** `Status` gained `progress` (0..1, absent = indeterminate) and `detail` (the
  tooltip). A running row renders a **fixed 62 px label** (`Fetching` / `Analysing` / `Fitting` / `Book` /
  `Rate limit`) beside a **fixed 92 px bar** (`.row-progress*`, indeterminate bars slide via
  `row-progress-slide`, disabled under `prefers-reduced-motion`), so nothing moves while a count climbs; done and
  error rows keep their text, now ellipsised to 240 px with the full message in `title`. The `LoaderCircle` spinner
  is gone from the row. The two small builders had the same jitter inside a *button*: the v1 Fetch label became
  `Downloading games` with the count moved to a new `builderNote` line (`.builder-note { min-height: 15px }`), and
  BuilderV2 puts it on its existing `stage` line. `startsWith('Downloading')` still drives the spinner.
- **Tests.** `tests/features2.ts` asserts `yieldToUi` resolves **with `globalThis.setTimeout` replaced by a
  thrower**, that it is asynchronous, and that two yields keep their order. New `tests/mass-builder.mjs` opens the
  mass view from the library (status column, six rows, POSITIONS/BOT), fakes `document.visibilityState = 'hidden'`
  + `visibilitychange`, and asserts the note appears and then clears on `visible`. `tests/browser.mjs` is the proof
  the browser path resolves, because its analyze step runs `parsePgnCollection` + `profilePositions` through
  `yieldToUi`.

## Added (2026-12-09 — premoves queue leniently and fetch politely)

Two changes the user asked for after a "sometimes it fires, sometimes it doesn't" report.

- **Premoves are queued optimistically and fired strictly.** The old board built its premove destinations with
  `premovePosition.moves({ square })` — the *legal* moves of the frozen position — so the one case that matters
  most could never be queued: a recapture onto a square still holding your own piece (`…Qxd4`, `Qxd4`). The click
  fell through to `clickSquare`'s owner branch and simply selected the piece instead. New pure
  `premoveDests(frozen, from, color)` (`src/lib/premove.ts`) unions three sources, deduped by destination +
  promotion: (1) the legal list — the only source for the **king**, and the only one that can produce castling
  (the king has to be on the board); (2) the same piece on a board with **our king removed**, which drops the
  "that would expose the king" refusals so a **pinned** piece can be premoved; (3) for every square holding our
  own piece, a clone with an **enemy pawn put there** — an enemy piece, not an empty square, because a pawn
  recaptures diagonally (`dxe5`) and an emptied square would never generate it. A pawn push into an occupied
  square is still refused (it is not a move even after the reply). Firing is untouched: `findPremoveMove` on the
  real board is the only authority, so leniency can cost a queued premove but never play an illegal move.
  A first cut also offered the square our own **king** stood on (removing the king makes it empty) — filtered by
  `ours` before collecting from the kingless board.
- **A premove can be withdrawn.** `ChessBoard` gained `onCancelPremove`; App passes `clearPremove`. Two rules,
  both Lichess-shaped: a **second** premove already replaced the first (`queuePremove` overwrites — now pinned by
  a browser test), and an **impossible attempt** withdraws it — pick any piece and click a square it cannot reach
  (a pick of another own piece is *not* an attempt, so a stray click never cancels), or release a drag off the
  board. The mouse path needs `droppedRef` because `dragend` fires after a successful `drop` too; `attempt()`
  now returns whether it did anything so the drag/finger/drop paths can tell "failed" from "played".
  The drop message the user rejected was not added: an illegal premove is still dropped silently.
- **Downloading from Lichess is one request, spaced.** `fetchLichessGames` was always a single streamed
  `GET /api/games/user/{name}?max=N` (the Lichess spec has **no** page/cursor parameter, and it throttles the
  stream to ~25 games/s anonymous), so batching into 25-game requests would have multiplied round trips for no
  gain. What was missing was politeness *between* calls: `MassBuilder` fetched players back to back. New
  `createLichessQueue({ gapMs })` + the module-level `lichessQueue` in `pgn.ts` serialise every Lichess call
  (one in flight, ≥1.2 s apart, first call free) and `penalise()` holds later callers after a 429
  (`max(waitMs, 60 s)`), per the API's "only make one request at a time" / "wait one minute".
  `fetchLichessGames` also takes `onProgress(games)` and `signal`: `readPgnStream` reads `response.body` with a
  `TextDecoder` and counts `[Event "` **incrementally** (each chunk scanned once with a 7-char carry, so a tag
  split across chunks counts once) — rescanning a 5 000-game body on every chunk would be quadratic. Progress is
  reported at most every 2 KB and once at the end; `!response.body` falls back to `.text()`. Abort rejects with
  `Fetch stopped.` and never retries. The mass builder's **Stop** now aborts the stream (`abortRef`), and both
  builders show `Downloading from Lichess — N games` (the v1 Fetch spinner compares `startsWith('Downloading')`
  because the label now changes).
- **Copy.** The v1 Lichess row gained "Lichess streams about 25 games a second, so 300 games takes roughly 12 s".

Verified: `tsc` clean, `vite build` 3,892.85 kB. New `tests/pgn-fetch.ts` (stubbed `fetch`: chunked body
reassembled with progress `[1, 2]`, abort → `Fetch stopped.`, queue serialisation + 60 ms spacing, `penalise`
delay, 429 → rate-limit copy, and last — because it cools the shared queue — a `Retry-After: 1` retry that
returns the games). `tests/features2.ts` gained eight `premoveDests` assertions (recapture, pawn recapture,
pinned knight, blocked push refused, king strict, castling, promotions, uniqueness, opponent pieces, and
queued→fired `Qxd4+`). `tests/premove.mjs` now proves all three flows (fires, supersede, withdraw) and — after
`mobile-play.mjs` proved flaky — `mobile-play` waits for `YOUR MOVE` in `.live-state` before clicking, because
with a lenient generator its "play any legal move" helper was racing the bot and queueing premoves. Full browser
regression (drag, browser, defaults, postgame, tournament-human, study-session, chesscom) re-run green.

## Added (2026-12-09 — the phone game screen, finger drag, and a move sound)

Three Play-screen changes, two of them mobile-only.

- **A phone game screen.** Below 870 px (`COMPACT_PLAY_QUERY` + `useMediaQuery`, the same breakpoint as the CSS
  single-column stack) a running game now hides **the entire match panel** — setup, charts,
  move list, history controls, PGN actions, analysis — and keeps exactly what answers "what is happening now":
  the opponent's name/rating/clock (`PlayerLine` top), the board, the player's name/rating/clock, the board footer
  (live state, mute, flip), a **horizontal scoresheet** and Pause / Resign. `mobileFocus` is
  `view === 'play' && compactPlay && (gameState === 'playing' || gameState === 'paused')`, so a *finished* game
  returns to the ordinary layout where the analysis and the next opponent live; setup is untouched.
  `gameActions` was hoisted into one JSX value so the same buttons render in the panel (desktop) or under the strip
  (phone) without duplicating the resign confirm.
- **The scoresheet scrolls sideways.** `.mobile-move-strip` is `overflow-x: auto` with `flex: none` chips
  (`1. e4 c5 …`), so only what fits is visible and the earlier moves leave to the left. The strip is pinned to the
  newest move (`scrollLeft = scrollWidth`) and follows a reviewed ply with `scrollIntoView({ inline: 'nearest' })`;
  tapping a chip is the same `setViewPly` the desktop move cell uses (tapping the newest returns to live). The chips
  use a `.strip-move` class, **not** `.move-cell`, so every existing suite that counts `.move-cell` still measures
  the desktop list. Two layout details matter: `.main-shell.focus-play-shell { min-height: auto }` (the shell used to
  force `100vh`, which left the phone page permanently 60 px scrollable — the nav height) and a
  `.main-shell.view-play.focus-play-shell .content` padding rule that has to beat the later `max-width: 650px`
  blocks. With both, `scrollHeight === innerHeight` at 390×844, 360×800 and 870×900.
- **Finger drag** (`ChessBoard.tsx`). The mouse keeps the native HTML5 drag; touch and pen go through pointer events,
  because a browser never starts a native drag from a finger. `pointerdown` on a square records the drag in a ref
  (never state — a `pointermove` must not re-render 64 squares) and captures the pointer, so the moves and the
  release keep arriving after the finger leaves the board; a 5 px threshold separates a drag from a tap, and a tap is
  deliberately **left to the synthesised click**, so tap-to-select/deselect is unchanged. The held piece is an
  absolutely-positioned `.finger-piece` placed imperatively under the finger (`elementFromPoint` + `closest('[data-square]')`
  picks the hovered square), the drag origin shows its legal destinations through `anchor = finger?.from ?? selected`,
  and `attempt` now reads its moves from a new `movesFor(square)` (with `premovePosition` memoised once) so a
  **premove can be dragged** exactly like it can be clicked. A completed drag swallows the click the browser then
  fires on the origin square. `.chess-board.interactive .board-square { touch-action: none }` — only a board that
  accepts moves takes the finger; a reviewed or idle position must still scroll the page.
- **A move sound** (`src/lib/sound.ts`, new). Synthesised, not shipped: a band-passed noise burst (the wooden tock)
  over a fast-decaying low sine (the board taking the weight), 55 ms for a move, darker/heavier for a capture
  (also used for a promotion), two light knocks for castling. Fired from `commitMove`, which is the single funnel for
  human, book, premove and bot moves, so every move is heard. `usePersistentState('play.moveSound', true)` +
  a `moveSoundRef` (commitMove runs from stale closures) and a speaker toggle in the board footer.
  `unlockMoveSound()` is called from `startGame` because iOS will not start an `AudioContext` outside a gesture —
  without it a bot that moves first (the player has black) is silent until the first tap.

Verified: `tsc` clean, `vite build` 3,890.17 kB, the new `tests/mobile-play.mjs` (16 bots seeded, 360×800, CDP
`Input.dispatchTouchEvent` drag e2→e4, header/panel/charts absent, both lines/ratings/clocks present, strip pinned
right and overflowed at 8 plies, no page errors), plus `tests/drag.mjs`, `tests/premove.mjs`, `tests/browser.mjs`
all green against `vite preview`. `tests/layout.mjs` still stops on the **pre-existing** Storage-overflow assertion
(1013 > 900 on this machine) — the scratch `test-artifacts/focus-layout.mjs` covers what it would then check:
desktop in play keeps the panel and has no strip/overflow, and 390/360/870 px focus mode has no horizontal overflow.

## Added (2026-12-07 — the first-run library is data, not code)

A brand-new browser used to start with three hard-coded personalities (`starterBots`: rating 1500, 0 games, no book
of their own) and a book generated in-browser from `STARTER_PGN`. It now starts with the studio's own fitted set:
**16 BinProp v2 personalities, each with its own Polyglot book, at the Elo they settled at in the arena**
(Spear6000 1641 … fanta 1354, 13–20 games each) and a fresh `player` profile at 1500 / 0.

- **The seed is a backup file.** `public/defaults/workspace.json` (854 KB — 16 bots + 17 books, ~297 KB of `.bin`
  as base64) is an ordinary `motif-chess-studio` v2 export; it is copied next to `index.html` by the build.
  `defaultWorkspaceFromJson(raw)` (`src/lib/storage.ts`) runs it through the **same** `importWorkspace` path a user
  backup takes (`normalizeBot` migrations, `normalizeV2Model` validation, `inspectBook`) and additionally refuses a
  seed whose bot points at a book it does not ship. The file's own `user` is ignored: `loadOrSeed` writes
  `DEFAULT_USER`, so the exporter's rating can never become a new player's rating.
- **First run only.** `loadOrSeed()` (`src/App.tsx`) fetches
  `${import.meta.env.BASE_URL}defaults/workspace.json` with `cache: 'force-cache'`, then
  `replaceWorkspace(bots, books)` (bots + books + `initialized` in one transaction) and `saveUser(DEFAULT_USER)`.
  `initialized` remains the only gate — a library someone already has is never replaced by a later release. If the
  fetch fails (offline, `file://`, bad seed) the old generated classic trio is used, so a first run is never empty;
  `starterBots()` / `STARTER_PGN` now exist only for that fallback and as the browser-suite fixture source.
- **Boot signal.** `document.documentElement.dataset.ready = 'true'` once the library has loaded. 26 browser suites
  used `getByRole('option', { name: /positionalist/i })` as their "app is up" wait, which is meaningless now; they
  wait for `html[data-ready="true"]` instead (`tests/boot.mjs`).
- **The suites' library stays separate from the shipped one.** `tests/boot.mjs` also exports
  `seedClassic(page)`, which loads `tests/fixtures/classic-backup.json` (the 3 classic v1 bots + their book,
  produced by `tests/fixtures/make-classic-backup.ts`) through **Data & storage → Load backup JSON**, so the
  suites that assert v1 behaviour (motif notes, the v1 builder, a three-bot ladder, the `improviser` chip) keep
  working. `tests/defaults.mjs` exercises the shipped seed itself on a fresh origin.
- **Kept on request:** bot Elo and `games_played` (the arena run is not wasted), the anonymised display names and
  their `source` strings (`Lichess / Lance5500 · model v2`, `Tiw the Titled`'s Titled-Tuesday PGN filename), and the
  orphan `firouzja2003 repertoire` book. `The Classic Collection` (the old auto-seeded book) is not in the seed.

## Added (2026-12-07 — a hidden mass bot builder, Lichess only)

`src/components/MassBuilder.tsx` is a spreadsheet that builds many v2 bots in one run. A **DEFAULTS** row holds the
Lichess filters (rated + speed checkboxes), the sample-from-target and book-from-target flags, the book min-games
(Polyglot `-min-game`, default 2) and max-ply (22), and every Play-style number (Temp, blunder floor, leak, motif
blindness, rep penalty, material floor, the three error bands, the three win bands). Each player row overrides any
cell — a blank cell inherits the default (numeric cells show the default as a placeholder, so an untouched row simply
follows the defaults). **Start** walks the rows with a username **one at a time**: fetch Lichess → `sampleV2Positions`
(mode `player`, or `all` when SAMPLE is off) → `analysePosition` per position (Stockfish d12, top 10 + 4 discovered)
→ `fitV2Model` → a target-only book (`createBook(..., bookMinCount)`) → `normalizeBot` + `saveBot`, with a per-row
status cell and a Stop button; a failed row shows its error and the batch continues. Reached from the **Bot library** (two
small icons in the toolbar: mass create → `view 'mass'`, mass edit → `view 'massedit'`); the Ctrl+Alt+M shortcut and the
`#mass` hook were removed. `MassEdit.tsx` is the companion: one row per existing bot (name + Elo rating, then Temp…win
bands prefilled from its current tuning), a DEFAULTS row with "Apply defaults to all", and "Save changes" that
`normalizeBot` + `saveBot`s each dirty row — only tuning is touched (model/book/name/rating kept). GAMES TO FETCH in the mass builder is capped at 1000 (its own field); the main Bot builder v2 field
goes to 5000, and the shared `fetchLichessGames` clamp is now 5000. `fetchLichessGames` also **pauses and retries with
backoff** (honours `Retry-After`, ≤6 attempts, 2s→30s) on a 429/503, and both the mass builder row and the v2 download
button show "Lichess rate limit — waiting Ns…", so a big pull or a mass run rides through rate limits instead of
aborting. A blank bot name is a lookalike scramble of the handle (vowel→vowel, consonant→consonant, digit→digit, case
kept), not the raw username. `tsc` clean, `vite build` 3,873.43 kB. Not yet exercised against a live Lichess + engine run.

## Added (2026-12-07 — a Delete bot action in Bot builder v2)

There was no way to delete a v2 bot: delete lived only in the **v1** builder footer (`deleteDraft`), and a bot that
carries a `modelV2` opens in `builder2`, whose aside had Save / Save as new / Share / Import / Play but no delete.
`BuilderV2` now takes an `onDeleteBot` prop and renders a `delete-link` **Delete bot** in the aside when the draft is a
saved record (`bots.some(b => b.id === draft.id)`), disabled while a build or save runs. `App.deleteV2Bot` confirms,
`removeBot`s it from IndexedDB, drops it from `bots`, clears `builderV2BotId` and returns to the library. `tsc` clean,
`vite build` 3,859.30 kB.

## Added (2026-12-07 — a "MIN TIMES PLAYED" filter on the v2 bookmaker)

The Builder v2 opening-book generator (section 06) can now drop thin lines. `createBook(games, name, maxPly,
sample, minCount = 1)` keeps a Polyglot entry only when the sampled population played that move at least
`minCount` times from the same position — that is Polyglot's own `make-book -min-game`, the standard filter
("times played"; the entry weight already *is* that count). It is wired into the manual **Generate .bin** only
(new state `minBookCount`, a **MIN TIMES PLAYED** field beside MAX PLY, and the notify names the floor); the
save-time auto-book still passes no floor, so it keeps every sampled move and never leaves a gap before the
model takes over. A floor nothing reaches throws a clear error instead of writing an empty book. Pinned in
`tests/smoke.ts` (the five starter games play 1.e4 ×3 / 1.d4 ×1 / 1.c4 ×1, so a floor of 2 leaves only 1.e4 at
the start and drops the singles, and a floor of 99 throws). `tsc` clean, `smoke` / `modelv2` pass.

## Fixed (2026-12-07 — a tournament PGN collapsed into one group and trained on nothing)

**Report.** Building a v2 bot from an app-exported tournament PGN ("generic humans", All players) produced a
model whose LEARNED PREFERENCES card read *"No motif weight survived the shrinkage"*. The exported bot JSON was
decisive: `w` was all zeros except the pinned out-of-MPV `-0.8`, with `positionsTrain: 0`, `gamesTrain: 0`,
`topMotifs: []`, `learned: []`, and `holdoutAgreement === sfTop1Agreement` (0.446) — a blank model that just copies
Stockfish's #1. (The earlier "motif features were toggled off" theory was wrong: the JSON shows `cfg.motifA/motifB`
both `true`.)

**Cause.** `arena.ts` writes `[Site "Local browser"]` for every game it plays and no unique `[Link]`, and `gameKeyOf`
returned `Site` as the game identity — so every game in the tournament collapsed to the single key `"Local browser"`.
`splitByGame` therefore saw one "game": for that key's hash it landed entirely in the **holdout**, leaving `train`
empty. `fitModel` on an empty dataset returns `w = 0` everywhere (only `modelBounds` pins the out-of-MPV column to
`-0.8`), and with all-equal zero scores the argmax is candidate 0 = SF #1 — so `holdoutAgreement` equals
`sfTop1Agreement` by construction. The old fallback (`holdout.length >= 2 ? holdout : train`) only guarded the
holdout-empty side, never **train**-empty.

**Fix (`src/lib/modelV2/fit.ts`).**
- `gameKeyOf` treats a `Site` as a game identity only when it is a URL (Lichess/Chess.com put the game id in it); a
  constant venue like `"Local browser"` falls through to `White/Black/Date/Round#index`, so distinct games can never
  share a group and the collection index is a hard uniqueness tiebreaker. A `Link` numeric id still groups duplicate
  imports (a repeated game stays one group).
- `fitV2Model` (and `heldOutAgreementRows`) never train/evaluate on an empty split: if `train` is empty (a collapsed
  grouping, or a single game whose hash lands in the holdout bucket) it trains on **all** samples, sets `holdout = []`,
  and the report says `evaluationSet: 'train'` with `positionsHoldout 0`. Worst case is now an honest "not held out"
  model, never a blank one.

**Evidence.** `tests/modelv2.ts` new block: two `[Site "Local browser"]` games get different keys; the same `Link` id
still groups; a sample set collapsed onto one holdout-hashing game id yields `positionsTrain > 0`,
`evaluationSet 'train'`, and non-zero weights. `tsc` clean, `modelv2` and `smoke` pass. Rebuilding the reported PGN now
splits ~75/25 and learns real motif/engine weights. (A constant *URL* `Site` would still collapse the grouping, but the
empty-train guard keeps the model real — only the honest holdout is lost, which the report states plainly.)

## Reported: 39...Ra8 was played although the inspector says MATERIAL GATED (2026-12-06)

**The report.** `mbot_oh_no_my_queen` (Black, v2) played **39...Ra8** against `mbot_batman_chess` on
`2r3k1/5pp1/7P/5b1P/p3PP2/3K4/8/5BR1 b - - 2 39` (round robin, 2026-12-06). The builder's inspector pins the move and
reads `SF #10 · played · −26.3 % win · mat −3.00 p4 · 100.0 % blocked · 1.0 % → 0.0 %`, verdict **MATERIAL GATED**,
explain *"gives up 26.3 % win, past the 15 % floor → gated → never played · the line ends 3.00 down and first goes below
the root at ply 4 → the ≤4 band blocks 100.0 %"*. `Ra8` is legal and loses the f5 bishop, which the `e4` pawn already
attacks at the root (`39...Be6`, the engine's first choice, is the retreat); the root is already −1.00, the line goes
−4.00 at ply 2, so the deficit is a piece at the **≤4** band.

**Measured (`test-artifacts/ra8-39-probe.ts`, bundled Lite, one process, the game's warm worker shape).** The pool
reproduces: 14 candidates, `Ra8` at SF #8 (the game's warm pass put it #10 — the usual ordering noise among losing
moves), cp −401, **loss 25.4 % win, model weight 0.69 %, material −3.00 at ply 2, band 4, `short: false`** (a 16-ply
PV — this is *not* the `31.Nc6` unread-PV hole). 2 000 seeded gate draws per config, then the temperature draw:

| floor | material floor | Ra8 kept | Ra8 played | why |
| --- | --- | --- | --- | --- |
| 15 | 5 (what the report shows) | **0.0 %** | **0.00 %** | `material` 2000/2000 (band ≤4 at 100 %) |
| 30 | 5 | 0.0 % | 0.00 % | `material` 2000/2000 |
| 15 | 0 (off) | 100 % | 1.75 % | past the floor, but calibrated blindness keeps it: keep = `min(1, missRate / modelProb)` ≈ 1 at p 0.7 % |
| 30 | 0 (off) | 100 % | 1.80 % | 25.4 % is *inside* a 30 % floor — nothing to gate |
| 15 | 30 | 100 % | 1.75 % | `materialError` needs the move's own loss to beat the material floor |

**The answer.** The report is a *reference pass at the sliders on screen*, not a log of the game. With the material tier
as reported (floor 5, bands 100/80/60) the move is impossible — 0 of 2 000 draws — so **the game's material tier was
silent**: either `Material error floor` was 0 (the default for every v2 profile saved before that slider existed, and 0
skips the whole tier), or its floor sat above the move's own 25–30 % loss. With the tier silent nothing else removes it:
a 30 % win floor is *designed* to keep a 26 % loss, a 15 % floor is past it but the **calibrated** blindness keeps a
0.7 %-weight move outright (`keepProbability` = `min(1, missRate / modelProb)`, and the fit's ~2 % miss rate over a
0.7 % probability is 1), and the best tier never fires. What is left is the model's own weight — 0.69 % → **1.8 %** after
`T = 0.5 + 1.5·55/100 = 1.33` (analytic 1.77 %, 1.80 % over 2 000 draws) — so this is a **tail draw that happens about
once in 55 decisions**, not a gate failure.

**What to remember.** A gate verdict is only as live as the slider it was resolved with: the inspector is a
counterfactual, and the *game's* own record is the move-note tooltip (`model v2 · 1% · SF #n · … · gate N` plus
`material −n` when the tier fired, or `model v2 fell back: …` when the v1 path played at all) — read that before treating
a report as evidence about a game. And state the trade-off honestly: material floor 5 in this position blocks 11–13 of
14 candidates, i.e. it makes a lost position engine-like (3 survivors), which is exactly why the feature ships at 0.

**Second report: 33...Rxb2 (same bot, 3 % material floor, new tournament).** `3r2k1/p1R1B1b1/6p1/5p2/2N5/1r3PP1/1P3P2/5K1R b - - 0 33`,
report `off-list · played · −5.9 % win · mat −2.00 p4 · 100.0 % blocked · 5.0 % → 0.0 % · MATERIAL GATED`. Measured
(`rxb2-33-probe.ts`, same warm-worker shape, debt 300 from `33.Bxe7` — not recoverable, so debt 0): with material 3 the
tier gates `Rxb2` **100 % whenever its line is readable** — as a discovered extra at 2500 / 600 / 300 ms (deficit 4.00 →
band ≤4) and as a pinned extra in three further passes (9–14-ply PVs, p4 100 %). Budgets move the pool rather than the
verdict: at 1200 ms `Rxb2` is absent, at 300/600/2500 ms it is present and blocked. My harness never produced a stub here
(0 of 14 `short` at 300–2500 ms) — the game's own pricing call did, which the move note proves below.

**So how did it play it? The move note said so.** `Clock 00:51 / spent 7.2s (2.5s search) / motif on lite · model v2 · 5% ·
outside the SF list · 14 cand · d12 · gate 15 · material −5 · converted +1.00 @p1` — the tier **did** run (`material −5`
is this position's real count, and the save was fine), the gate **kept** the move, and then the **win-sight tier forced
it**: the off-list pricing call had answered with the single move `b3b2`, the material walk read
`end −3.00 · gain 100 · gainPly 1 · deficit 0 · short false` — "a pawn won at ply 1" — and `winTargetOf` made it the
conversion target, which is played outright (`conversion.seen`) before any weight, leak or temperature is consulted. A
stub that *captures* is the one shape `short` cannot catch (the rule deliberately says a ply-1 capture is a genuine
event), so it walked past both the material tier (no deficit) and the "unread is not clean" guard. Reproduced exactly:
`rxb2-33-probe.ts` §E, `winSeen 100/95/90 → win target Rxb2 +1.00 @p1 · seen true · chosen Rxb2`.

**The fix (`material.ts`, `play.ts`, `pipeline.ts`).** `MIN_READ_PLIES = 3` — a **gain** only counts when the line
answered back (our move, their reply, ours; the deficit side keeps its shallower rule because a ply-1 recapture under a
debt is a real verdict and a deficit can never be *forced*). `winTargetOf` additionally refuses a `short` profile and a
line shorter than that, so a hand-built stub cannot slip past either. And the pipeline now gives a line the pricing batch
still could not read **one dedicated re-price** (`reprice`, `REPRICE_FLOOR_MS` 600 ms, stragglers only), so the game's
own pass gets the −4.00 line the inspector has instead of reading a one-move answer as clean. Pinned in
`tests/modelv2.ts`: the 3-ply/4-ply win fixtures still convert at ply 1, `['b3b2']` has `gainPly null` and is no target,
the answered line is a −4.00 material error, and a stubborn pricing batch produces exactly one extra `reprice` call.

Then a v2 bot with material 3 cannot play `Rxb2`: it is gated 100 % when the line is read, and it is never *forced* when
it is not. The other two routes remain the diagnostic to check first — `material −n` missing ⇒ the tier was off in the
game, i.e. the **draft was never saved onto the bot record** (the *model* JSON export carries no tuning at all —
`modelMaterialFloor` lives on `BotProfile.tuning`, so "saving the json" cannot save it); `model v2 fell back: …` ⇒ the v1
pipeline played the move, which no inspector report can describe.

**Third report: 40...Rc5 — the pass was warm, the report's is cold (`engine.ts`, `play.ts`, 2026-12-07).** Gauntlet, same
bot, 3 % material floor, bands 100 / 100 / 80: `r1r2k2/6R1/4p2B/1n2Np2/3P4/P1nP4/5PP1/2R1K3 b - - 18 40`, note
`model v2 · 6% · SF #4 · 14 cand · d12 · gate 15 · material −3 · mate −5`; the inspector had 8 material-blocked (incl.
Rc5) + 5 mated and played nothing but `Ke8`. `rc5-40-parity.ts` printed the two passes side by side: **the material walk
is identical** (`root −3.00 · end −7.00 · def 4.00 · band 4`), the **loss** is not — **2.8 %** warm (its `SF #1` was
`Nd5` at −680) vs **8.7 %** cold (`Ke8` at −522) — and a 3 % floor sits between them. The mate count agreed exactly
(5 = 5) because a mate comes from the *score*, not the PV walk: the tell.

**The cause is the transposition table.** The builder inspects on a fresh `PostGameAnalyzer` worker every time (empty
table); a game reuses one `BrowserEngine` for every move, and a tournament pool reuses that worker across games. A warm
table re-ranks near-equal losing moves, and in a lost position that is the whole difference. **Rejected fix:** a second
"material arm" on the floor (`materialWinLoss(deficit) − materialWinLoss(bestDeficit)`) — it made the game match by
blocking 13 of 14 candidates, turning every material loss in a lost position into an error, which kills sound sacrifices
and legitimate material preferences. Reverted on request (engine judgement only). **The fix that landed:** a v2 ranked
pass is now **cold** — `BrowserEngine.newGame()` (`ucinewgame` + `isready`, awaited through a `resetWaiters` queue) is
called by `decideV2Move` before `analyseCandidates`; `V2Engine.newGame` is optional, so every fake and probe still works,
and the legacy motif paths keep their warm table. After it, the game's pass reproduced the inspector **exactly** —
`0 of 14 candidates read differently`, `material −8 · mate −5`, kept 1, and the bot drew **`Ke8`**. Pinned in
`tests/modelv2.ts` (the table is cleared *before* the ranked pass; an engine without the hook still decides).

**Fourth report: 5.Be2 forced at −39 % win (play.ts, 2026-12-07).** `rnbqk2r/pppp1ppp/5n2/4p3/4P3/3PbN2/PPP2PPP/RN1QKB1R w KQkq - 0 5`,
note `model v2 · 1% · SF #4 · 14 cand · d12 · gate 15 · material −1 · converted +1.00 @p5 · −39% win`; the inspector
keeps only the recapture (`fxe3`) and blocks the other thirteen. Measured (`be2-5-probe.ts`; the *walk* and the conversion
rule are model-independent, and this FEN was run with the oh-no-my-queen model because batman's was not attached): `Be2`
reads `root −3.00 · end −2.00` — **+1.00 held**, because the line ends before the refutation — so the win-sight tier
called it a win, made it the target (ply 5 → band 8 → 95 % seen) and played it outright at 1 % weight, past a gate that
had it 38.5 % worse. **Fix (2026-12-07, on request):** `winTargetOf(…, maxLoss)` and `planV2Candidates` passes **0** — a
win may only be converted on the **engine's own first choice** (or a move that ties it). Anywhere else a "material win" is
a misread line, and material wins on non-top moves are not checked at all. The same turn fixed the debt reference: a
capture debt is now recoverable when the best line **reaches the pre-capture parity anywhere in its walk**, not when its
final sample does — on this position the recapture held parity from ply 1 to ply 9 and dipped at ply 12, so the old
`end >= base` test left the root at −3.00 and every non-recapture read as level. After both changes the same probe (with
the 300 debt the game carries) reproduces the inspector: `material −13 · kept 1`, `drew fxe3`, **1 of 14 rows differing**
(only the best line's cosmetic `band 12` vs `p-`), and the material walks agree move for move. Pinned in
`tests/modelv2.ts`: unbounded the winner is the target, at `maxLoss` 15 a −40 % line is not, at **0** a winner ranked
below the top is not while a tie is; and a hand-built best line that touches the pre-capture parity early pays the debt
(`base 0`, `deficit 3.00`). **Remaining, by design:** below-floor moves are still *kept* by the leak (90 %) and the
calibrated blindness, so a 1 %-weight move can appear; the inspector's modal chip says blocked while its arrow says
~3 % — that is the player's own distribution, not a bug (set Leak 0 for "blocked means never").

**Sharing one bot (`src/lib/modelV2/share.ts`, 2026-12-07).** "Share bot (.json)" writes `{ ...V2Model, bot: { format:
'motif-chess-studio/v2-bot', version: 1, name, description, tuning } }` — the model's own fields stay at the top level, so
a probe or an older build still reads a valid `V2Model`, and the `bot` block carries the policy (`policy`, `randomness`,
`modelFloor/Leak/BlunderLevel/RepeatPenalty`, `modelMaterialFloor` + the three bands, `modelWinSeen4/8/12`), resolved by
`sharedTuningOf` the way `normalizeBot` resolves them (an unset slider takes the model's measured value). "Import bot"
(`readSharedBotFile`) validates with `normalizeV2Model`, refuses an unknown `format` or a newer `version`, clamps every
slider, drops non-numbers (so the model's own value stands), merges over the draft and runs `normalizeBot`; a **bare model
file** still loads and says it carries no play style. The book is deliberately excluded. Pinned in `tests/modelv2.ts`
(round-trip, bare model, clamping, refusal, junk) and verified on the real bot: `share-roundtrip-check.ts` writes
`test-artifacts/onmq-bot-v2.json` (13.4 kB) whose gate comes back byte-identical (`floor 15 · leak 90 · blind 100 ·
material 3 · bands 100/80/60 · winSeen 100/95/90 · randomness 55`).

**Draft vs saved (the fix for "the inspector says X, the game played Y").** Moving a v2 slider edits the *draft*; only
**Save** writes it to the bot record (`BuilderV2.save` → `tuning: {...draft.tuning, policy:'v2'}` → `normalizeBot`
(clamps, and keeps an explicit value — `modelMaterialFloor` 0 is only the fallback for an *absent* field) →
`saveBot`/IndexedDB, same bot id). The game reads `bot.tuning.modelMaterialFloor/Gate4/8/12` and sends them to
`decideV2Move` → `gateConfigFor`, and a tournament re-reads `botsRef.current` per game, so a saved edit applies from the
next game. So a 3 % material floor made an old bot play it — no new bot needed, no refit — and that was the Ra8 cause:
report at the draft (floor 15, material on), saved record at the fitted defaults (floor 30, material **0 = off**).

Even with identical tuning, four things still cannot match, and the report says so: the inspector is a **fixed ~2.5 s cold
reference pass** (`INSPECT_MS`) while a game's pass is clock-derived, ≥ `V2_MIN_BUDGET_MS` and usually longer on a warm
worker (different pool, different ranks); the inspector has **no game history** (repetition prior off); the **capture
debt** is automatic in a game but must be staged in the inspector's *Opponent's last move* box; and the inspector reports
the **chance over 512 seeded draws** where a game draws once (a 1.8 % move can appear; a 0.00 % one cannot). Measured on
the Ra8 FEN at a 3 % material floor: **12 of 14 candidates are material errors, 2.2 survive, Ra8 → 0.00 % in 2 000
draws** — aggressive by design, because every line that ends down material qualifies once the floor is that low.

## Current focus (2026-12-07 — agreement as a distribution, and six more motifs)

**The ask.** Three questions in one: how are v2 bots tested, is "best match vs actual" the right measure, and could the
report show a **75 % coverage** statistic — take moves from the top of the weight list until their weights sum to 75 %,
then ask whether the player's move is inside that set? Plus: how many BinProp motifs do we use, and does the
`test-artifacts/binprop-chess-move-modeling.zip` catalogue hold predicates we have no counterpart for?

**Answers.**
- Testing is five layers: `tests/modelv2.ts` (engine-free unit suite), the build-time `V2Report` (held-out agreement +
  NLL + CV + gate sweep + severity tables), `v2-probe.ts` (same numbers offline with real Stockfish), the position
  inspector (one FEN), and `runCalibration` (replay through `decideBotMove`, which routes a v2 bot through `decideV2Move`).
- "Best match vs actual" **is** `holdoutAgreement` — the argmax of the model's own probabilities over the honest candidate
  view, game-grouped holdout. Three things were missing from it: the pool ceiling (a move outside the top-`multipv`
  slice can never be predicted, so top-1 is capped), the *played* number (gate + temperature, not the model's preference),
  and any statement about ranking rather than argmax.
- The zip holds **192 motifs across 8 libraries**; we used 30 of them. Six concepts recurred across two or more libraries
  with no counterpart here: centre control (attacks on d4/d5/e4/e5), bad bishop / blocked bishop, wing pawn majority,
  a safe check, king activity in simplified positions, and castling rights.

**What shipped.**
- **`src/lib/modelV2/agreement.ts`** (new): `coverageOf(probs, heroIdx, mass)` → `{ covered, setSize, rank, massBefore }`,
  `agreementStats(dataset, samples, weight)` → scalars + per-position rows, `playedAgreement(picks, probs, heros)`.
  `covered` is defined as `rank <= setSize`, never as a separate comparison with `mass`, so the two cannot disagree on a
  boundary. Ties break on candidate index — the same rule `predictSample` uses for its argmax.
- **The ladder** is `[0.5, 0.75, 0.9, 1]` (`COVERAGE_MASSES`); the 100 % point is the pool ceiling by construction, and a
  test pins `coverage(1) === inPool`, the monotone chain, and set sizes 1..n.
- **`fit.ts`**: `agreementStats` on the honest dataset, `holdoutAgreement` now comes from `agreement.stats.top1` (one
  source, identical to `evaluateModel().acc`); `tuneGateOnHoldout` keeps the winning `SimResult` and reports
  `played` / `playedInside`; new `heldOutAgreementRows(samples, model)` re-derives the same split for the builder's table.
- **`V2Report.agreement`** (optional, additive — a report saved before today still renders): `inPool`, `coverage[]`,
  `played?`, `playedInside?`, `meanHeroProb`, `meanHeroRank`.
- **BuilderV2 §05**: four new cells (75 % set share, the set's size, the pool ceiling, the bot as played), the coverage
  ladder as a line, and a **HELD-OUT DRAW** table — player's move, model's pick, ✓/✗ in the 75 % set, rank; clicking a row
  loads that FEN into the inspector with the played move pinned. The aside names the 75 % figure too.
- **Six motifs ported** (`src/lib/motifs.ts`): `center_control`, `bad_bishop`, `wing_pawn_majority`,
  `safe_check_available`, `active_king`, `castling_rights` → **36 motifs**, layout `F = 288` (146 base + 140 slopes).
- **The mask had to be widened first.** `bitsA`/`bitsB` were one `number` (`1 << index`), i.e. a hard ceiling of 32 bits —
  30 used, 2 spare. `MotifBits = number | readonly [number, number]` plus `motifBitOn(bits, index)` in `types.ts`; word 0 is
  motifs 0–31 and word 1 the rest, and the single-word shape is still returned while the catalogue fits in it, so nothing
  persisted had to change (candidate bits are never stored on a bot — only weights, `motifIds`, gate and report).
- **`castling_rights` had an off-by-one**: the castling field is `fen().split(' ')[2]`, not `[3]` (that is en passant). The
  new fixture caught it before it shipped.

**Evidence.** `tests/modelv2.ts` — layout 36/146/288; `coverageOf` on `[0.5, 0.3, 0.2]` (index 1 inside, index 2 outside,
`massBefore` 0.8), the exact boundary `[0.5, 0.25, 0.25]`, a hero outside the pool, tie-breaking, `playedAgreement`
3/4 + 2/4; mask boundary (bit 31 readable, bit 32 in word 1, `hiddenMotifIndices` decoding word 1); the six predicates each
pinned on **and** off (two fixtures for active king, both for bad bishop, plus the start position as the neutral case); the
report's ladder is monotone and `coverage(1) === inPool`; the draw table's ✓ share and top-1 share equal the report's to
1e-12. `tsc` clean, `smoke` (36 motifs) / `quality` / `features2` / `material` / `modelv2` pass.

**What to remember.** Top-1 agreement is a *harsh* test, not a broken one: with several near-equal moves the argmax is
close to a coin flip, and the artifact's own calibration measured 51.6 % top-1 against a 44.8 % "always SF #1" baseline on
397 held-out positions. Report the ladder beside it, always with the set size — "81 % of played moves are inside the 75 %
set" means something different when that set is two moves wide than when it is six — and remember the ceiling: a pool is a
top-N slice, so `inPool` bounds every number above it.

## Earlier focus (2026-12-06 — pin the played move: a pool is a top-N slice, not the truth)

**The report.** On build 8b77472, Black played **29...Ra8** on what was pasted as
`4nk2/rp3fr1/4qp1Q/p2p4/3P1N2/P6P/1PR2PPK/2R5 b - - 2 29` — which is not a legal FEN (`f` where `p` belongs on f7; the
move list's `30.Nxe6+ fxe6` needs f7 = p, so the position is `4nk2/rp3pr1/…` and Ra8 is `a7a8`). The note read
`model v2 · 4% · SF #7 · 14 cand · d12 · gate 30` and **Ra8 was not in the inspector at all**.

**Measured (`test-artifacts/ra8-probe.ts`, bundled Lite, one process, `ucinewgame` for a cold TT).**
- The position is dead for Black: White's best is **+7.46** (Qd7), and **all 25 legal moves are 7–12 pawns worse than
  best**. Nothing here is a judgement call about material or safety.
- Ra8's rank is noise: **SF #3** (cold, MultiPV 14, +8.10) and **SF #10** (cold, MultiPV 25, +12.15) in two passes of the
  same position — and outside the top 10 in the app's own shape (`go depth 12 movetime 2500`, MultiPV 10), where a warm
  worker (the previous position searched first) put it at **#10** instead. My own `decideV2Move` on a warm worker drew a
  pool without it and chose `Qd6`.
- So the game's `SF #7` is a different draw of the same noise, and **nothing was gated**: the note's bare `gate 30` means
  no floor, material or mate removal, Ra8's loss is **1.2 % win**, and its material deficit (9.00 at p4) never reaches the
  5 % material floor. The gate behaved; the *tool* could not report the move.

**What shipped.** The inspector can now be told which move the game played, and prices it:
- `inspect.ts`: `V2InspectInput.playedMove` (UCI) and `V2CandidateReport.played`; `inspectV2Position` passes it to
  `analyseCandidates` as the **hero move**, so it rides the existing `searchmoves` batch and is appended with `rank: 0`
  (the loss base stays the ranked pass's own best, because extras are appended). The row is flagged `played`, and a note
  states whether this pass ranked it (`SF #n`) or not at all, with the model's weight, the play chance, the win% it gives
  up, the gate's verdict, and the top-N-slice explanation; `inspectCandidates` marks the row when the pin is already in
  the pool, so both paths agree.
- `BuilderV2`: a **MOVE ACTUALLY PLAYED** box under the board (the capture picker's box), a text field taking SAN
  (`Nf4`) or UCI (`a7a8`), resolved on a throwaway board **before** any search starts (an unreadable or illegal pin must
  not cost a pass), staged with an amber caption until the report below includes it; the row label reads
  `SF #7 · played` or `off-list · played`. CSS: `.capture-input`, `.inspect-rank.played`.
- `README.md`: the box, the measurement, and what the row means.

**Evidence.** `tests/modelv2.ts`: a pinned move that *is* in the pool is flagged and its note names the rank; a pinned
move that is *not* in the pool reaches `inspectV2Position` as a third row with `rank: 0`, `played: true`, priced through
`searchmoves`, with the loss base unchanged, and the note saying the pass does not rank it; without a pin nothing is added
and no row is flagged. `tsc` clean, `vite build` 3,846.62 kB, `modelv2` passes, and `MOVE ACTUALLY PLAYED` /
`does not rank it at all` / `not pinned` are in the built bundle.

**What to remember.** Every report of "the inspector cannot show the move that was played" (Kd7, Rxb4, Rxc6, Nc6, Ra8) is
the same structural fact: the pool is the top `multipv + discover` of **one** ranked pass, and in a lost position the order
among 25 losing moves is noise. Don't chase the rank — pin the move.

## Earlier focus (2026-12-06 — an unread line is not a clean line: `31.Nc6`)

**The report.** `mbot_gnocchipup` played **31.Nc6** on `2k1rb2/2pq2p1/p5r1/1p1b1p2/3N1P2/3P3P/PPP2QB1/3R1RK1 w - - 2 31`
(note: `model v2 · 3% · SF #7 · 14 cand · d12 · gate 30 · material −12 · −36% win`), and the builder's inspector gated the
same move outright: `DISCOVERED · −38.2% win · mat −8.00 p4 · 100.0% blocked`, 2.4% → 0.0%. The user's read is right and was
confirmed explicitly: **the inspector's behaviour is the expected one** — a ply-4 material error at the shipped 100 % band is
never played. So the bug is the game, not the report.

**Measured, on this machine (`test-artifacts/mat31-probe.ts`, `nc6-decide.ts`, bundled Lite, depth 12).**
- The position is already lost and materially deceptive: root parity **+1.00** (White a pawn up) but the best line is
  **Nf3 −126**. Black's `…Rxg2+ / …Bxg2` wins a pile in every other line: **28 of White's 29 legal moves end down material**
  (4–26.7 pawns), and the pool (MultiPV 10 + 4 discovered) is **13 material errors, all band p4, all blocked** → `kept 1/14`,
  note `model v2 · 30% · SF #1 · 14 cand · d12 · gate 30 · material −13`. "All moves except the top are material blocked" is
  therefore **chess-true here**, not a mis-measurement.
- `Nc6` is **rank 18/29 cold** (cp −1081, deficit 7.00, band p4). Its real line `Nc6 Qxc6 Rd2 …` is a **p4 material error,
  kept in 0 of 2000 seeded gate draws**. A banded move has exactly one route back into play and `bandKeep` is 0 at 100 %, so
  a move the gate bands **can never be played**. Therefore the game's profile for `Nc6` was *not* banded at all.
- The only way that happens: a line the walk cannot read. `materialProfile` on the same move with a **one-ply stub PV**
  returns `endPly 1, end +1.00, deficit 0, band null` → not a material error → **kept in 89.3 % of 2000 draws** (the 90 %
  floor leak). Stub lines are exactly what the off-list pricing floor produces (`PRICING_FLOOR_MS = 200`, `go depth 12
  movetime 200`), and `Nc6` reached both pools **as a discovered extra** — the inspector labels it `DISCOVERED`, and a cold
  pass cannot even list it at rank 7. `gameAnalysis.onMultiLine` keeps whatever the deepest finished info line was, so a warm
  worker that is stopped mid-iteration can hand back a one-move PV. **The gate's silence on an unreadable line was
  indistinguishable from "clean", and the silence leaked.**

**What shipped (correctness only — the bands stay 100 / 80 / 60, by the user's decision).**
- `material.ts`: `MaterialProfile.short` from `measure()`, defined as **`at.length < 2 && deficit === 0 && gain === 0`** —
  "stopped before the opponent replied *and* saw no material event", not simply "fewer than two plies". That distinction is
  load-bearing: under a capture debt a one-ply line **is** a reading (`…Bxc3`, `bxc3` → band 4, which is the whole point of
  `applyMaterialDebt`), and a capture on ply 1 is a genuine gain. `materialError` returns null for a short line explicitly,
  and `materialLabel` prints `1 ply — too short to read` instead of three fake p4/p8/p12 numbers.
- `pipeline.ts`: `AnalyzeSettings.minPv`, and any candidate whose own PV is shorter **rides in the existing batched
  `searchmoves` call** (deduped against the discovered extras, so call counts are unchanged when `minPv` is absent). The
  merge takes **only the PV** from the re-price — `cp`, `mate`, `depth`, `rank` and `discovered` stay as the ranked pass
  reported them, because every floor and every loss is measured against that ranking and a 200 ms top-up must not rewrite it.
- `play.ts` / `inspect.ts`: both pass `minPv: MATERIAL_BANDS[0]` (4 plies — below the shallowest band a deficit cannot be
  placed at all) whenever `gateConfigFor(...).needMaterial`; `decideV2Move` now destructures `needMaterial`.
- `inspect.ts` / `BuilderV2`: `V2CandidateMaterial.short`, row flags `materialShort` / `materialUnread`,
  `summary.materialUnread`, the chip **`mat ? · line too short to read`** (or `mat ? · no line to read`), a
  `Lines too short to read` stat cell, one note sentence, and `.inspect-material.unknown` (muted italic, never gold). The
  stale claim "the engine's first choice is always exempt" (deleted in `8796833`) is gone.

**Evidence.** `tests/modelv2.ts` pins the whole story: the reported FEN's real line is band p4 and kept **0 %**, the stub is
`short: true` and kept **> 85 %** (the hole, stated as a number), the re-price costs one extra call, extends the PV without
duplicating the candidate, leaves `cp`/`rank` untouched and does nothing without `minPv`, and the inspector rows for a short
line and for a candidate with **no** line (`materialUnread`) plus the note. `tsc` clean, `vite build` 3 843.87 kB,
`smoke` / `quality` / `features2` / `material` / `modelv2` / `tactics` pass. README documents the chip and the re-price.

**What to remember.** Strictness was never the bug: in a resignable position the material tier *should* leave one move. The
bug was that "we could not read this line" was reported — and priced — as "this line is clean", which is how a gated move
reaches the board. Whenever a tier reads the engine's PV, ask what it does when the PV is a stub.

## Earlier focus (2026-12-06 — win conversion: a seen win is played outright)

**The ask.** The converse of the loss tiers: "if I see a move which wins material at 8 ply, I'm playing it". Not a clamp
(that word restricts) but a **forced pick**: when the player *sees* a concrete win, that move is played at **100 %**; when
they miss it, **the weight distribution is untouched**. Three sliders ("win bands") are the chance the win is seen, by the
ply at which it first shows — a new bot starts at **100 / 95 / 90** at ply 4 / 8 / 12, well above the error bands' 100 / 80
/ 60, because attacking is easier than defending.

**The trigger (agreed).** A line that ends **a pawn or more up** (`WIN_THRESHOLD = 100`, held to the end — a gain given
back is not a win) **or mates** (`2n − 1` plies). The ply at which that gain first appears picks the band; the shallowest
of the material and mate ply is used, so a mate in 2 counts as visible even if the pawn comes later. **Positional wins are
not covered** — no material, no mate, no conversion — which is the honest limit of "wins material at N ply".

**What shipped.**
- `material.ts`: `WIN_THRESHOLD`, and `MaterialProfile.gain` / `.gainPly` from the same `measure()` walk (the mirror of
  `deficit` / `band`, measured against `base` so a capture debt lines up).
- `play.ts`: `winTargetOf(cands, profiles, kept)` — the **best-rated** winner, its ply and band, restricted to candidates
  the gate kept (a seen win may never force a gated move); `drawConversion(target, seen, rnd)` — **one uniform, always
  consumed**, so configs stay comparable on a seed; `winLabel` (`+1.00` / `#3`); `WinSightConfig`, `conversionOn`.
  `gateConfigFor` returns `convert`, read from `winSeen4/8/12` with **fallback 0 (off)**; `planV2Candidates` walks the PVs
  when the material gate *or* the conversion needs them, draws the conversion **after** the gate, and exposes `winTarget`
  / `conversion` / `convert`; `decideV2Move` uses `conversion.index` when seen (skipping the sampler entirely, so no
  temperature draw is consumed) and notes `converted +1.00 @p8` / `missed win +1.00 @p8`.
- `inspect.ts`: the 512-draw loop draws the conversion per draw and takes the one-hot when seen, so `playWeight` =
  `seen + (1 − seen) × normal` and the sliders move the report; rows gain `converted` / `winPly` / `winBand` /
  `seenChance` / `forcedShare`, an explain that states the win, the ply and the band, `summary.conversions`, and a note
  that says outright that this is a *selection* rule (the pool and the loss base are untouched).
- `types.ts` / `storage.ts`: `Tuning.modelWinSeen4/8/12`; `DEFAULT_TUNING` keeps them at **0** and `NEW_V2_WIN_SEEN`
  (`{4:100, 8:95, 12:90}`) is what `blankV2Bot()` fills, so **loading an old profile cannot change how it plays**;
  `normalizeBot` clamps 0..100 and deletes them from non-v2 bots.
- `BuilderV2` + CSS: a second vertical band block, **Win bands (attacking)**, aria-labels "Chance the player sees a win
  first visible by PLY n", an accent border, the `CONVERTED` verdict and a `Win converted` stat cell.

**Evidence.** `tests/modelv2.ts`: the gain mirror (a rook won at ply 1 → `gain 500 / gainPly 1`; a gain given back → 0 /
null; a pawn push → nothing), `winTargetOf` (target = best winner, mate in 3 → ply 5 → band 8, a gated winner cannot be
forced, no win → null), seeded seen-rates (100/95/90 → 1.00 / 0.95 / 0.90 over 4 000 draws), the always-consumed draw,
`conversionOn`, a `decideBotMove` run on `4k2r/p7/8/8/8/2b5/1P2K3/R7 w - - 0 1` (forced `bxc3` at randomness 100, note
`converted +3.00 @p1`; off → no conversion at all), the inspector row (`converted`, `winPly 1`, `winBand 4`,
`playWeight 1`, `summary.conversions 1`, the note) and the persistence rules. `tsc` clean, `vite build` 3 841.82 kB,
`modelv2` / `smoke` / `quality` / `features2` pass, and `test-artifacts/win-convert-check.mjs` (Playwright, screenshot
`test-artifacts/win-convert.png`) reads it out of the bundle: the seeded profile starts at 0 %, `bxc3` plays 81.8 % → with
ply-4 at 100 % it reads `CONVERTED · wins +4.00 by ply 1 (band ≤4, seen 100.0% of these) → played 100.0 % … forced
outright`, the other two moves drop to 0.0 %, the stats show `1 WIN CONVERTED`, and dropping the band back to 0 restores
the ordinary policy.

**What to watch.** At 100 / 95 / 90 a v2 bot converts essentially every concrete win, so it plays far sharper than the
player it was modelled on — which is the point of the knob (the user calibrates it per bot against the tactics they
actually see or miss). The model and its realism gate were fitted without it, so the honest follow-up is one
`test-artifacts/v2-probe.ts` run to state the agreement cost as a number.

## Earlier focus (2026-12-06 — mate distances ride the material bands)

**The ask.** "Tie it up with the material bands (ply 4, 8, 12): a mate in 12 with the bot's ply-12 at 50 % is a 50 %
chance the move enters the pool." Mates stop being an absolute tier and become a *banded error*, exactly like material.
The ply arithmetic needed one correction: Stockfish's `score mate n` counts moves by the mating side, so "mated in n"
is `2n − 1` plies (mated in 1 = 1 ply, in 6 = 11, in 12 = 23 — not 24). Nothing hinges on it at the 4/8/12 anchors:
mated in 1–2 → band 4, in 3–4 → band 8, in 5 or more → band 12 (`bandFor` clamps above 12).

**What shipped.**
- `gate.ts`: `GateConfig.mate?: { gate: Record<4|8|12, number> }`; `GateDecision` gains `bandLeak` (the banded chance,
  the only route in) and `mateBand` — and `mate` now holds **moves**, not plies. The tier no longer removes outright:
  a mated line's keep is `1 − band[bandFor(2n−1)]`, and when the line is **also** a material error the strictest of
  the two keeps wins (one draw; `reason` names the binding tier, `material` on a tie). No `cfg.mate` — an old profile,
  or a unit test that only cares about the floor — means `gate` 1, i.e. the absolute behaviour. An all-mated pool still
  stands the tier down.
- `play.ts`: `gateConfigFor` reads the three sliders into one `bands` object and puts it on **both** axes — `mate`
  always, `material` only when the floor is above 0 — so turning the material floor off no longer turns mate banding off.
- `inspect.ts`: `matePly` / `mateBand` per row, `surviveChance = bandLeak` for any banded line, `MATE GATED · LEAKS
  THROUGH`, an explain that states distance, band and percentage, `summary.mateBlocked`, and a note carrying the mapping
  plus "the stricter band decides".
- `BuilderV2`: the `· LEAKS THROUGH` prefix variant, a `Mated lines (n blocked)` cell, the block renamed **Error bands**,
  and the three sliders' aria-labels now read "…a material error **or a mate** first seen by PLY n" (the older
  `test-artifacts/material-check.mjs` selector was updated with it).

**Consequence, stated plainly.** At the shipped 100/80/60, `#-1`/`#-2` are still never played, so the Rxc6 fix stands —
but a proven **mated in 3–6** line is now playable 20–40 % of the time. That is the player-sloppiness model applied to
mates, and it is the knob the ask was for.

**Evidence.** `tests/modelv2.ts`: the `2n−1` mapping, `bandLeak` 0 / 0.2 / 0.4, `mateBand` clamping for `#-20`, seeded
rates (100/80/60 → 0 / 20 / 40 % over 4 000 draws), a winning mate untouched, all-mated stand-down, a discovered mated
line gated, **strictest-tier both ways** (mate-in-5 over a ply-4 material error never leaks and reasons `material`;
mate-in-1 over a ply-12 material error reasons `mate`), the inspector row (`mateBand`, `surviveChance 0.4` for a
distant mate and a non-zero play weight), `gateConfigFor` with floor 0 still carrying the bands, and the note text.
`tsc` clean, `vite build` 3 836.86 kB, `modelv2` / `smoke` / `quality` / `features2` pass,
`test-artifacts/mate-tier-check.mjs` on the reported FEN reads `9 MATED LINES (9 BLOCKED)` at the defaults and **5 of
the 9 carrying play weight** once the ply-4 slider drops to 50 % — the knob, proven end to end — and
`test-artifacts/material-check.mjs` still passes with the renamed sliders.

## Earlier focus (2026-12-06 — the v2 pool had no mate tier, so "SF #7" was tie-break noise)

**The report.** `mbot_gnocchipup` played **23.Rxc6** on `2kr1r2/Bpp5/2p2n1p/P3p3/4P3/2R2pP1/1PP1q2P/2Q2RK1 w - - 0 23`
with the note saying `SF #7`, and the builder's inspector did not list the move at all. Third report of this shape
(Kd7, Rxb4, now this), so it was measured instead of guessed at: `test-artifacts/rxc6-check.mjs` (MPV-24 depth sweep
6..14 plus the app's own `go depth 12 movetime M` shapes) and `test-artifacts/rxc6-ties.mjs` (every legal move ranked).

**The measurement.** `Rxc6` is outside the top 24 at **every** depth 6..14, and the note's rank is not a depth story:
the position is lost, `Qg2#` is available to Black, and **29 of the 34 legal moves score exactly `#-1`** (mate in 1).
Ranking all 34: `Rxc6` is **33rd at depth 10** and **11th at depth 12** in a cold engine, with 29 moves sharing its
score — so its "rank" is whichever order the search happened to leave the tie in, and a game's warm worker (one
`BrowserEngine` for a whole game) can put it 7th. The pool the model sampled was ~29 moves it scored identically,
broken by **motif weight** — and `Rxc6` fires `material_advantage` (it wins the c6 pawn), so the model liked it.

**The fix.** `gate.ts` gained the **mate tier**, the same invariant the legacy path has always had ("a move that allows
mate is excluded while any alternative exists"), applied before every other tier: a candidate whose line is mated
(`mate < 0`, mover POV) is removed with `reason: 'mate'` and carries `mate: n` (plies). It never leaks and never
blind-passes (`surviveChance` 0), and it stands down when *every* candidate is mated (there is nothing better to play,
and the bot must still have a move). Ordering is now: **mate → material → win% floor/leak/blindness**.

**Reporting follows.** `decideV2Move` counts mate removals apart from the floor (`mate −n` in the move note, and
`V2Decision.gate.mate`), so `gate 5 (−n)` no longer mixes them. The inspector gained `mateGated`/`mateIn` per row, a
`MATE GATED` verdict, a `Mated lines (blocked)` stat cell, `summary.mateGated`, an explain that says "gets mated in 1
and another move does not → never played (mated lines all score the same, so this row's rank is tie-break order, not
judgement)", and a note that states the mechanism with the measurement. `blunderGated` excludes `mate` removals so the
two gates are never confused.

**Evidence.** `tests/modelv2.ts`: the gate block (`kept [0, 2]` with a mated middle, `removed[0].reason === 'mate'`,
`mate: 1`, a *winning* mate never gated, all-mated stands down, a discovered mated line is gated too), a
`decideBotMove` run whose best line is ~5 % win and whose second line is `whiteMate: -1` (kept `[0]`, note `mate −1`,
and **not** `gate 20 (−1)`), and an inspector run (row `mateGated`/`mateIn`, `playWeight 0`, `surviveChance 0`,
`gets mated in 1`, `summary.mateGated 1`, `blunderGated 0`, the tie note). `tsc` clean, `vite build` 3 835.80 kB,
`smoke` / `quality` / `features2` / `modelv2` pass, and `test-artifacts/mate-tier-check.mjs` (Playwright, screenshot
`test-artifacts/mate-tier.png`) reads it out of the bundle on the reported FEN: 14 candidates, **9 of them
`-#1` → `MATE GATED`, `0.0 %`**, `9 MATED LINES (BLOCKED)`, the note present — and this run put **`Bd4` at `SF #7`**
where the game put `Rxc6`, which is the whole argument in one screenshot.

**What to say next time a rank is disputed.** Ask for the FEN *and* whether the position is lost: if most moves score
the same mate, the rank in the note is tie-break order and the inspector cannot reproduce it. If the ranks differ
without a tie, the suspects are the realised depth (a game's budget vs the inspector's fixed ~2.5 s pass), the build
(Lite vs Full) and the pool width — not the report.

## Earlier focus (2026-12-06 — an opponent capture is a debt, not the material baseline)

**The ask.** "If the last move is a capture, record the capture as debt. Check the material parity of the best line at
ply 12: if it is greater than the debt, `base root material parity += debt`. So this covers the root position being a
capture by the opponent: equal material, the opponent takes a bishop, material parity at the root is −3 — and a line that
ends −3 is not material gated." Exactly right: the gate measures `root − end`, so material the opponent has *already*
taken is invisible to it. `…Bxc3` takes a knight and every line ends −3 → deficit 0 → a bot shuffles instead of
recapturing, with the gate reporting nothing.

**What shipped.**
- `src/lib/modelV2/material.ts`: `captureValue(piece)` (the `chess.js` `Move.captured` value, 100/300/500/900; a
  promotion contributes only what it captured), `MaterialProfile.debt` + `.base`, and `applyMaterialDebt(profiles, debt)`.
  `base` is the parity the deficit is measured against — `root` normally, `root + debt` after a recovered capture — and
  `deficit = max(0, base − end)` with the band from the first ply below **`base`**. Everything in the profile that used
  `root` now reads `base`; `root` itself still reports the true parity (the inspector shows both).
- **The guard is the point** (this is what "if greater than debt" protects): the debt is only re-paid when the engine's
  own **best line** wins the material back by the end of its variation (`best.end >= best.root + debt`). If even the best
  line cannot, the material is gone and moving the reference would make every legal move a material error — so nothing
  changes. `debt ≤ 0`, an empty list and an unreadable best line are all no-ops (the same array is returned).
- `play.ts`: `materialDebt?` on `V2DecideInput` / `V2PlanInput`; `planV2Candidates` walks the PVs as before and hands
  `applyMaterialDebt(...)` to `applyGate`, so the 512 inspector draws and the live decision share one computation.
- `bot.ts`: `materialDebt = previous && previous.color !== board.turn() ? captureValue(previous.captured) : 0` — the game
  history's last move, which every caller already passes (`arena.playGame`, `App.tsx`, calibrate and the puzzle suite pass
  `null`, so those paths carry no debt). The colour test means a caller handing us our own move cannot invent one.
- `inspect.ts`: `materialDebt?`, `V2CandidateMaterial.debt` / `.base`, a `debt +3.00 → base 0.00` segment in the tooltip
  line, "first goes below **the pre-capture parity**" in the explain, and one note stating the debt, the true root and the
  base it is measured from. **A FEN cannot record the last move**, so the builder's section 08 shows a small *Opponent's
  last move* box **under the board** — the mover's own pawn / knight / bishop / rook / queen as buttons plus `none`, drawn
  from the shipped `public/pieces/*.svg` and single-select with click-again to clear — and its value feeds `materialDebt`.
  Picking only *stages* the value (a click never starts an engine pass): the caption turns amber and says the report below
  predates the pick, so a click cannot look like a no-op, and the inspector never prices a different reference parity than
  the bot used.

**Evidence.** `tests/modelv2.ts`: the fixture `4k2r/p7/8/8/8/2b5/1P2K3/R7 w - - 0 1` (a piece down; `bxc3` wins it back)
pins parity/`captureValue`, the hole (`shuffle.deficit === 0`, `materialError` null), the fix (`debt 300`, `base 0`, the
shuffle `deficit 300` at **band 4** — it falls short at ply 1), the label text, the no-op cases (unrecoverable
`4k2r/p7/8/8/8/2b5/4K3/R7`, debt 0, empty, `[null]`), a **bot-level** wiring test (`decideBotMove` on a board whose history
is `…Bxc3`, fake engine returning `bxc3` / `Rb1`: `kept 1` and `material −1` in the note with the capture, `kept 2` without
it, and the quiet move's loss asserted between the 5 % material floor and the 20 % win floor), and an inspector run
(`materialDebt` 0 vs 300 → `debt 3`, `base 0`, `deficit 3`, `playWeight 0`, `materialGated 1`, the note). `tsc` clean,
`vite build` 3 832.84 kB, `smoke` / `quality` / `material` / `features2` / `modelv2` / `tactics` pass, and
`test-artifacts/material-debt-check.mjs` (Playwright on the seeded v2 bot, screenshot `test-artifacts/material-debt.png`)
reads it back out of the built bundle: with `not a capture` no debt note and no `mat −3.00`; picking the knight stages a
"press Inspect" hint that clears when the same button is clicked again (the undo) and after the re-inspection, and then the
note names the pre-capture parity 0.00, `bxc3` stays 81.8 % → 80.1 %, and every non-recapture reads `mat −3.00 p4 ·
100.0 % blocked` / `MATERIAL GATED`.

**Measured detail worth remembering.** The band is where the deficit *first* appears, so a move that never recaptures is
band 4 by construction (it is below the pre-capture parity at ply 1). That is the intended reading — "a human sees this at
once" — but it also means a capture debt plus the default 100 % band removes essentially every non-recapture that is past
the material floor, collapsing the pool to the engine's best move in that position. Raising the floor keeps the quieter
moves playable, which is the knob to reach for if that ever feels too strict.

## Earlier focus (2026-12-06 — the floors are relative to the best line, and the exemption is gone)

**The clarification.** All win% floors are measured against the **best line's own win%**: `loss = win%(cands[0]) −
win%(move)`, one `lossesFor()` array feeding both gates — so best 45 % win with a 20 % floor gates anything under 25 %.
That was already true; what was wrong was the *material* floor's base (fixed in the previous entry) and three bits of
untidiness around it. Four changes, all planned with the user first:

1. **The `index !== 0` exemption is deleted** (`gate.ts`). It was unreachable: the best line's loss is 0 by construction,
   so no positive floor can reach it. `V2CandidateMaterial.exempt`, the `· best line, exempt` chip and the tooltip clause
   are gone with it. What guarantees a movable bot now is stated where it happens: the best line gives up nothing, plus the
   existing "kept is never empty" restore.
2. **The boundary is one rule.** `materialError` now returns `null` when `loss <= floor`, matching the blunder gate's
   inclusive `loss <= floor → kept`. Before, a move giving up exactly the floor was *inside* one gate and *outside* the
   other.
3. **The base is printed.** The inspector summary gained `baseWin` (win% of `cands[0]`, mover POV) and a stat cell
   `BEST 45.3% win (the base)`; the gate note now reads *"Every loss here is measured against the best line, whose win% is
   45.3 — so a 20% floor gates anything under 25.3% win, and the 12% material floor only reaches moves worse than 33.3%
   that also end down material."* That sentence is the whole answer to "12% of what?", which cost us two round trips.
4. **Tests pin the semantics numerically**: `winPercentOf(-54.5) ≈ 45`, `winPercentOf(-298.3) ≈ 25`, loss ≈ 20, so a floor
   of *exactly* that loss keeps the move in both gates and a floor 0.01 lower gates it; the best line can end a rook down
   and still reports `error: false`, `kept: true` with a non-zero play weight.

**Verified.** `tsc` clean, `vite build` 3 830.38 kB, `modelv2` passes (the new base/boundary block included),
`test-artifacts/reported-fen-check.mjs` and `material-check.mjs` pass on the rebuilt bundle. The reported FEN now prints
`16.6% · BEST LINE WIN (THE BASE)` — which is the clearest possible explanation of that report: with the best line at
16.6 % win, a 30 % blunder floor can never gate anything there (no move can lose 30 of 16.6), and a 12 % material floor
only reaches moves under **4.6 %** win, so nothing qualified. `Rxb4` still shows `100.0 % blocked` at a 5 % floor.

## Earlier focus (2026-12-06 — the material floor is the move's win% error)

**The report.** With the **Material error floor at 12 %**, `h5` and `Qc7` were material-gated in the 16.Nd6 position even
though their win% drop was ~6 %, below the floor. Correct — and my fault: I compared the floor with `profile.winLoss`,
i.e. what the material deficit would be worth **from an even board** (−6 pawns ≈ 33 win %). In a position that is already
−4.4 the Lichess curve is flat, so a move can lose 6 % win and still "contain" 33 % worth of material. The user's spec was
the other reading all along: *"move x is an error worth −7 % win"* — the floor grades the **move's error**.

**The rule now.** `materialError(profile, cfg, loss)` takes the move's own win% loss and requires `loss >= cfg.floor`;
the material side contributes (a) the line must **end** down material (`deficit > 0`, so at least a pawn) and (b) the band
comes from where it first goes below the root. `winLoss` stays on the profile as *context* (it is in the tooltip) but is
never the trigger. Everything else is unchanged: the gate does not wait for the blunder floor, the engine's first choice
is exempt, and the band is the only route back (blindness cannot rescue it).

**Consequence worth knowing.** The material floor is now a win%-loss threshold sitting next to the blunder floor: with the
floor at 5 % it catches moves the 30 %-floor bot would have played (`Rxb4`, `h5`, `Qc7`, `f6`, `h6`, `Nf6`, `Ra8` → 0 %);
with it at 12 % nothing in that position qualifies (all losses ≤ ~7 %), so the same moves keep their ordinary weights
(`Rxb4` 29.3 % → 27.4 %, which is what the user originally saw and asked about). A floor *above* the blunder floor is
therefore a "only hard-block material when the move is really costly" setting, which is a useful knob rather than a
contradiction.

**Verified.** `test-artifacts/reported-fen-check.mjs` on their model and FEN now asserts both ends: floor 5 % → `Rxb4`
`100.0 % blocked`, played 0 %, `0 blunder gated / 7 material errors`; floor 12 % → `0 MATERIAL ERRORS`, `h5`/`Qc7`/`Rxb4`
chips read `· under floor` and they are playable (screenshots `reported-fen.png`, `reported-fen-floor12.png`).
`tests/modelv2.ts` pins the rule three ways: `materialError(…, 6)` is null at a 12 % floor and non-null at 5 %, a small
error inside the blunder floor is untouched at 12 % and blocked at 1 %, and the inspector shows the same line ungated at
12 % (`error: false`, playable) and gated at 5 %. `tsc` clean, `vite build` 3 830.09 kB, `modelv2` passes.

## Earlier focus (2026-12-06 — the Rxb4/"Kd7 missing" report: decoupled material gate)

**The report.** On `1rbq1bnr/4kp1p/p1pNp1p1/4P3/1P1p1P2/3P1N2/2P3PP/R1BQK2R b KQ - 1 16` (their model, attached):
`Rxb4` showed `−6% win · mat −2.00 p4 · 100% blocked` yet its weight only moved 29% → 27%, and `16...Kd7` — the move the
bot played — was **not on the inspector list**. Two different faults, one of them mine.

**1. The material gate waited for the blunder floor, and the chip did not say so.** `applyGate` short-circuited every
candidate with `loss <= cfg.floor`, so on this model (fitted floor **30 %**, leak 90 %, blindness 2×) a −6 % move never
reached the material check — while `materialError()` happily reported `100 % blocked` for it. Fixes:
- The material gate is now **its own dimension**: it runs on any candidate except the **engine's first choice** (index 0,
  which is exempt so a sound sacrifice the engine rates best survives and the bot always has a move). `materialApplies =
  banded && index !== 0`, and the `loss <= floor` shortcut is skipped for it.
- For a material error the **band is the only route**: `missRate` is forced to 0 for it, so motif blindness cannot rescue
  a material bill that shows at ply 4 (that is not a calculation miss). `surviveChance` reads `decision.material.leak`.
- Reporting follows the truth: the row says **`MATERIAL GATED`** (not "BLUNDER GATED"), the explain reads *"inside the
  30 % win floor, but its material band blocks it every time → never played"*, the summary gained `blunderGated` (floor
  removals only) next to `materialGated`, `withinFloor` is now counted from losses (not verdicts), and the move note no
  longer double-counts (`gate 30 (−n)` excludes material removals). `V2CandidateMaterial.exempt` drives a
  `· best line, exempt` chip.
- Verified on their model (`test-artifacts/seed-gnocchipup-backup.ts` + `reported-fen-check.mjs`, screenshot
  `reported-fen.png`): 14 candidates, 14 inside the 30 % floor, **0 blunder gated, 7 material errors (7 blocked)**;
  `Rxb4` 29.3 % → **0.0 %**, `f6`/`h6`/`Nf6` likewise, while `Qb6`/`Nh6`/`Qd7`/`Bb7`/`f5`/`a5`/`Rb6` survive.

**2. `Kd7` was never in the depth-12 pool — the game's pass was shallower.** `test-artifacts/kd7-check.mjs` runs the
bundled Lite Stockfish over UCI on that FEN with MultiPV 24: `Kd7` is rank **11** at d6, **9** at d8, **11** at d10 and
**16** at d12 (outside 10 MultiPV + 4 discovered ⇒ invisible to the inspector), while `Rxb4` is 4/11/7/10. So the played
move came from a ~d8 pass — the game is dated 2026-12-05, i.e. the build before `V2_MIN_BUDGET_MS = 2500` floored a v2
decision (a "Thorough 1000 ms" cap gave the rank pass 600 ms). The inspector's reference-pass note now says a played move
can be absent altogether and quotes this measurement; the README does too. **Not a bug, and it should not recur on the
new budget** — but the tooltip's `d…` is the thing to read when a move looks impossible.

**Tests.** `tests/modelv2.ts`: a material error inside the win% floor is still blocked (and still leaks at band 0), the
best candidate survives even when its own line ends down material, a guaranteed miss rate does not save a material error,
and the inspector attributes the removal to `materialGated` rather than `blunderGated`. `tsc` clean, `vite build`
3 829.89 kB, `modelv2` passes, both browser checks pass on the rebuilt bundle.

## Earlier focus (2026-12-06 — material banding for the v2 gate)

**The ask.** A second floor next to the blunder floor — a **material error floor** — plus three small *vertical* sliders
for ply 4 / 8 / 12: capture material parity at the root, then at the end of the engine's line (≤ ply 12; a mid-line dip
that is given back is not an error), and if the line ends down material, gate the move on the chance of the band where
the deficit *first* appears (100 / 80 / 60 % blocked in the request, the remainder played).

**What shipped.** `src/lib/modelV2/material.ts` walks a candidate's PV with chess.js (max 12 plies) and reports
`{ root, at[], endPly, end, deficit, band, winLoss }`; parity is mover-POV centipawns and `winLoss` is what the deficit
would be worth from an even board — reported as context only, never the gate's trigger (see the section above: the floor
grades the move's own win% error). `materialError()` turns a profile plus that loss into a gate verdict. The gate is an extra dimension of the **existing** realism gate, deliberately not a second policy — see
the Rxb4 section above for the final rule (it does not wait for the blunder floor, the engine's first choice is exempt,
and the band is the only route back into play). `planV2Candidates` walks the PVs once per decision (only when the floor is
on) and hands them to `applyGate`, so the inspector's 512 draws and the live decision share one computation.

**Tuning + UI.** `modelMaterialFloor` (0-100 win %, **0 = off**, so every existing v2 bot plays exactly as before),
`modelMaterialGate4/8/12` (0-100, defaults **100/80/60**), clamped in `storage.normalizeBot` and documented in
`DEFAULT_TUNING`. Section 07 gained the `Material error floor` slider (display `off` at 0) and a `Material bands` block of
three vertical ranges (`writing-mode: vertical-lr; direction: rtl`, flat track on purpose so the fill cannot drift from
the thumb). The inspector gained a per-row `mat −2.00 p8 · 80% blocked` chip (gold when it is an error, `under floor`
when it is not), a `Material errors (n blocked)` summary cell, the material profile in the row tooltip, and a note that
states the floor and all three bands. `bot.ts` passes the four tuning fields into `decideV2Move`, and the move note gains
`material −n` when the band actually blocked something.

**Evidence.** `tests/modelv2.ts` covers the whole chain engine-free: parity, band mapping (≤4 / ≤8 / ≤12), a pawn lost on
ply 2 (band 4), a rook lost on ply 6 (band 8), a dip that is recaptured by ply 3 (no band, no error), an empty/garbage
PV (never guessed at), the band-as-leak rates (100 % → 0 leaks, 80 % → ~20 %, 60 % → ~40 % over 4 000 seeded draws), the
"band overrides leak 100 %" rule, floor 0 = off, the slider clamps, and an inspector run where band 4 at 100 % yields
`playWeight 0` and at 0 % leaks. `test-artifacts/material-check.mjs` (real browser, screenshot `material-bands.png` /
`material-report.png`) reads the controls back out of the built bundle: the floor starts `off`, the three bands are
`vertical-lr` at 100/80/60, and on the Rxf2 FEN the report goes from `Material banding is off` to
`4 of these lines end down material … (4 blocked here)` with chips `mat −2.00 p8 · 80.0% blocked`. `tsc` clean,
`vite build` 3 828.88 kB, `smoke` / `quality` / `features2` / `modelv2` pass.

**Deliberate defaults.** The floor ships at 0 (off) because it changes how a bot plays: the bands are the requested
100/80/60 the moment it is raised. A *material* floor of 0 means "no material error threshold", which is the opposite of
the blunder floor's `0 = strictest` — the slider displays `off` for exactly that reason, and the hint says
`0 leaves material alone`.

## Earlier focus (2026-12-06 — "does the v2 book really play the target's moves?")

**The report.** The `gnocchipup` v2 bot answered `1. e4` with `1...e5`, while the player's own repertoire is `...c5`
(and `...e5` "very rarely"). Question: does the Bot builder v2 opening book follow the target player's moves?

**Verdict: the writer was already honest; the bot played e5 because it found no book move at all.** `createBook` computes
`sampleColours` per game from the same `SampleSelector` the model uses, so with *Target only* on it records only the
target's own plies (`chess.move` still advances for the opponent, it just records nothing); each entry's Polyglot weight is
the number of times the sampled population played the move, and `bookMove` draws proportionally. Pinned by
`test-artifacts/book-v2-check.ts` (fixture: 38 `...c5` / 2 `...e5` / 10 white games): after `1. e4` the .bin holds exactly
`c5@38, e5@2`, 20 000 draws come out 95.0 % / 5.0 %, and the rivals' `1.d4` / `...e5` never appear (with *Target only*
off they do — `...e5@12` — which is the only way this symptom is a book fault). Because a v2 model samples from full move
`skip` (12 by default), **the opening is 100 % book**: an e5 on move 1 therefore means `bookMove` returned null, i.e. no
attached book, a book that does not cover that position (e.g. the collection has no games where the hero had Black), or a
book built from `null`/another source. A genuine 2-in-40 draw is the last possibility, not the first.

**What shipped so the question is answerable in the app.**
1. **`bookOptions(book, fen, legal)`** in `polyglot.ts` — the entry lookup, now the single source of truth (`bookMove`
   draws over its list; no behaviour change).
2. **The inspector says who decides.** Section 08 prints `Opening book plays here (gnocchipup · opening): c5 ×38 (95.0%) ·
   e5 ×2 (5.0%). The book decides this move — the model below only plays once the book runs out.` whenever the attached
   book covers the pasted FEN (`.inspect-book`, gold-tinted, engine-free). It renders nothing when the book is silent, so
   the model report stands alone. This is the direct proof for any position, and it exposes a *foreign* book (imported
   `.bin`, or one built with Target only off) immediately.
3. **The one-ply gap is closed.** The save-time auto-book was `2 × skip − 3` = ply 21, i.e. through White's 11th move —
   leaving a **Black** hero's 11th move (ply 22) in neither the book nor the model's sample (it samples `moveNo ≥ skip`).
   It is now `2 × skip − 2` (ply 22), which changes nothing for a White hero and closes the gap for a Black one — the side
   a `...c5` player is on. Caption, README and the v2 notes all state `2 × skip − 2`.

**Evidence.** `tests/smoke.ts` gained the population assertions (`bookOptions` after `1.e4` = the hero's reply only; the
start position = the hero's own first move; an illegal stored move is dropped). `test-artifacts/seed-book-backup.ts` +
`test-artifacts/book-note-check.mjs` (Playwright, screenshot `test-artifacts/book-note-after-e4.png`) read the note back out
of the built bundle: `c5 ×38 (95.0%) · e5 ×2 (5.0%)`, `e4 ×10` at the start, and **no** note after `1. d4`. `tsc --noEmit`
clean, `vite build` 3 819.74 kB, `smoke`, `modelv2`, `features2` pass.

**Note for the next report of this shape:** ask for the bot's `bookId`/attached book first. A v2 bot with no book plays the
model from move one, which is exactly the "it doesn't know my opening" symptom — the book is what knows it.

**A book with 2 078 moves can still be the wrong book.** The follow-up report showed `Attached: GnocchiPup · opening · 2078 moves`,
i.e. a book *is* attached — so the remaining question is provenance, not machinery. Section 06's attached line now names the
population (`… · built from PGN / gnocchipup`) and warns in amber when the book's `source` is `PGN / All players` or
`PGN collection` (Target only off), because that book answers `1. e4` with the *collection's* `...e5`. For a game that is
already played, the decisive field diagnostic is the move tooltip: `… / book` means the book itself drew the move (so its
weights are the problem — mixed population), `… / motif` means no entry matched that position (so the book, or that
game's line, never covered it).

**"But `skip` is 12 — does the book start at ply 12 too?"** No, and it never did: `createBook` walks `game.moves.slice(0,
maxPly)` from the first ply, and `skip` is not even one of its parameters. `skip` is a **training** window; the only thing
it touches in the book is the *end* of the save-time auto-book (`2 × skip − 2`). Both book captions now say this out loud
(and they are `field-caption wrap` — the base `.field-caption` is `nowrap`+ellipsis, so the older, longer copy was being
cut off mid-sentence, which is a good part of why this question came up). `tests/smoke.ts` pins it: a Black-only collection
has **no** ply-1 entry (that position is the opponent's) yet their ply-2 reply is recorded, so nothing was trimmed from the
front of the game.

## Earlier focus (2026-12-06 — the Rxf2 report: Lite and Full are different players)

**The report.** Batman's tournament game (`mbot_batman_chess` vs `mbot_gnocchipup`, 300+3, "Thorough" think time, 1×)
on `6k1/1p4p1/3B4/1KP5/P3rp2/8/1P3r2/2r2R1R w - - 0 34` played **34.Rxf2**, and the review tooltip said
`Clock 01:28 / spent 8.9s / motif · model v2 · 82% · SF #1 · 14 cand · gate 15 (−11)` — while the builder's inspector,
on that same FEN, had **Rxc1 at 82 %** and Rxf2 at 1.3 %.

**Status: the case is narrowed, not closed.** Measurement has eliminated both of my first two explanations, and the
engine is not the obvious difference:

| hypothesis | verdict |
| --- | --- |
| the v2 rank pass was starved by the "Thorough (1000 ms)" cap | **eliminated** — this is nearly a 5-piece ending; d12 completes in ~100 ms and every budget from 300 to 4000 ms returns the same move |
| the game ran Full and the inspector Lite | **eliminated by the user** — both were Lite |
| Lite's plain MultiPV-10 search on this FEN leads with `Rxf2` | **eliminated** — Lite ranks `Rxc1` #1 (+3.28) and `Rxf2` #2 (+0.53) at every budget, cold, Hash 16, depth 12 (`test-artifacts/rxf2-budget.ts`) |
| bound (`upperbound`/`lowerbound`) lines reaching the rank map | **not observed** — zero bound lines in that search, though the asymmetry is real (see below) |

So the play-time **engine output itself was anomalous**: `SF #1` is `cands[0].rank`, i.e. "first line the play adapter
returned", and a clean Lite search never returns `Rxf2` first. The leading suspects, in order:
1. **A worker that was reused while a search was still in flight.** `searchScored` used to write every `info` line into
   whatever request was current and carried no request id, so a previous position's MultiPV lines could land in this
   search's map (a same-side-to-move position where `Rxf2` was #1 would do it). That whole class was fixed on
   **2026-12-06** — `reclaimStale` (terminate the worker), `engine.stop?.()` before `pool.release`, and a recorded
   `fallback` — and this game is dated **2026-12-05**, i.e. played on the build *before* those fixes.
2. **The bound-line asymmetry**: `PostGameAnalyzer` rejects `parsed.bound`, the play handler only guards the
   *trajectory* and would store a partial score at its rank. Unproven here, cheap to harden.
3. **A model JSON that is not the one that played** (re-saved/re-downloaded after the game). This cannot move `SF #1`,
   only the 82 %, so it is a secondary explanation at best.

**What shipped (the user's framing: "show the true performance of our bots in these bot vs bot tests").**
- **The v2 ranked pass is never starved.** `createPlayAnalyser` used to give the main pass 60 % of the budget (600 ms of
  a 1000 ms "Thorough" cap); it now takes **the whole remaining budget**, and the two follow-ups run on fixed floors
  (discovery scan 120 ms, off-list pricing 200 ms — a deliberate ~0.3 s overshoot). `V2_MIN_BUDGET_MS = 2500` is a
  floor for v2 decisions in **arena and live Play**, chosen because it is the inspector's own pass length; it is applied
  before the clock clamps (`remaining·.2`, `remaining − 35`) and divided by Simulation speed. A legacy bot still obeys a
  Fast/Thorough cap exactly (`tests/modelv2.ts` asserts ≥ 2 500 ms for a v2 bot and ≤ 200 ms for a legacy one).
- **Realised depth, everywhere.** `ScoredLine.depth` (from the stored entry) → `toModelLine` prefers it over the
  requested depth → the v2 note gained `d9` (`model v2 · 79% · SF #1 · 14 cand · d9 · gate 5`), and the inspector's
  `d12 × 10 lines` is finally the truth rather than the request.
- **The budget and the build are recorded.** `BotDecision.searchMs` / `.engineBuild`, `GameMove.searchMs` /
  `.engineBuild`, `PlayedGame.searchCapMs` / `.speedScale`, `MoveRecord` likewise; the review tooltip reads
  `spent 8.9s (2.5s search) / motif on full · …`, the review meta prints `1000 ms cap at 4×`, and the inspector's first
  note names its build (`… on Stockfish 19 lite`). `BrowserEngine.buildName` was added for that; `isV2Bot` moved from
  `App.tsx` into `bot.ts` so arena/live play/UI cannot drift.
- **The inspector now says what it is.** A note states it is a *reference pass* (~2.5 s, fixed) and that a game move may
  search less; a second note states that Lite and Full disagree by pawns on a sharp position and that a note is only
  comparable with a report from the same build.

**Measured after the change** (`test-artifacts/polish-check.mjs`, real browser): the live v2 move now reads
`Clock 10:05 / spent 0.7s (2.5s search) / motif on lite / model v2 · 11% · SF #2 · 14 cand · d8 · gate 5 (−2)` — the
2.5 s is the new floor, `d8` is the realised depth, `on lite` is the build. `test-artifacts/slider-check.mjs` still
passes (leak / temperature / floor all move the reported play weights). `tsc --noEmit` clean, `vite build` 3 818.85 kB,
`modelv2`, `smoke`, `quality`, `features2` pass.

**Open, deliberately:** the leading suspect above is the pre-2026-12-06 worker-reuse class — the *fixes* are already in
(one commit earlier), so the honest next step is to harden the bound-line path and to check the next report against the
new telemetry (`on lite`, `(2.5s search)`, `d12`) rather than to guess further. If a fresh game (post-fix build) shows
`SF #1` on a move that a clean search disagrees with, the tooltip now carries everything needed to prove it.

## Earlier focus (2026-12-06, later still — the Play-style sliders now move the reported weights)

**The report.** "In Bot builder v2 nothing happens when I change *Leak through the floor* or *Move randomness* — I
expected the weights to change. Blunder floor works, it changes what moves are gated." Correct on both counts, and
the live bot was fine: `decideV2Move` already passed every slider into the gate and the draw. **The inspector was the
thing lying**, in two independent ways:

1. `planV2Candidates` was called with a fixed RNG (`() => 1`). `1 < leak` and `1 < keepProbability` are never true, so
   a below-floor move was *always* "gated" and its `playWeight` was *exactly 0* — the leak and motif-blindness
   sliders could only ever change a sentence. (`leaked`/`blind` in the summary were dead for the same reason.)
2. `playWeight` was the pool **before** the temperature draw, so `sampleIndex`'s `p^(1/T)` lived only in a caption.

A third, smaller one: the sliders displayed `?? 0` / `?? 20` while `gateConfigFor` falls back to `model.calibration`,
so a model fitted with leak 50 % showed "0 %".

**The fix — report the chance the move is played, not the pre-draw pool.** `inspectCandidates` now averages the whole
pipeline over `REPORT_GATE_DRAWS = 512` seeded gate draws (`mulberry32`, fixed seed ⇒ a report is reproducible) and the
temperature step, so `playWeight` is `Σ_draws [kept ? temperedSubset(normalizeSubset(weighted, kept), T) : 0] / 512`
and still sums to 1. New `keepChance` per row; the modal verdict (`kept`, `verdict`, `surviveChance`) stays for the
row styling and the wording. Shared code instead of copies: `temperedSubset` (new) is the single definition of
`p^(1/T)` and `sampleIndex` now draws from it, and `missSourceFor` (new) is the one miss-rate object `planV2Candidates`
and the inspector both pass to `applyGate`. The builder's sliders show the effective values (explicit slider, else
`model.calibration`), which is also what `inspectNow` passes. Section 07's detail now says the effect is visible below.

**Measured in a real browser** (`test-artifacts/slider-check.mjs`: seeded `v2-backup.json` bot, real Stockfish in the
preview build, the 28.Qxh5 FEN — 14 candidates, 13 gated at the seeded 5 % floor):

| sliders | reported play chance |
| --- | --- |
| baseline (leak 0, randomness 38 → T 1.07) | `Qxh5 100.0%`, 13 gated, "no below-floor move can leak in" |
| leak 80 % | `Qxh5 96.7% · Bb4+ 2.9% · Rf4 0.2% · Rxf6 0.1% …` — "9 below-floor moves can leak in" (the 4 `discovered` extras can never leak, by the gate's invariant) |
| randomness 100 (T 2.00) | `Qxh5 80.2% · Bb4+ 10.8% · Rf4 2.9% · Rxf6 1.5% · Qb1 1.1% …` |
| randomness 0 (T 0.50) | `Qxh5 99.9% · Bb4+ 0.1% …` |
| blunder floor 0 | `Qxh5 100.0%`, 13 gated (this position has one move at 0 % loss) |
| blunder floor 60 | 0 gated, `Qxh5 95.8% · Bb4+ 3.6% · Rf4 0.3% …` |

`test-artifacts/inspect-sliders.ts` is the engine-free probe of the same table (fitted synthetic model, so the leak
sweep 0 → 10 → 50 % and T 0.50 / 1.33 / 2.00 print as numbers). Repetition penalty is still a no-op in the report by
design (no game history ⇒ no repetition prior) — the user's own note, now also what the first note says.

Tests: `tests/modelv2.ts` grew a slider block — leak 0 keeps a below-floor move at 0 and keep-chance 0, leak 60 gives
it weight and `keepChance ≈ 0.6 ± 0.08`, the weights stay a distribution, floor 0 gates a move floor 60 keeps,
temperature 0 vs 100 moves the favourite's weight and flattens the rest, blindness alone can keep a move (miss rate
0.5), and `temperedSubset` is asserted against a 4 000-draw frequency check. Verified: `tsc --noEmit`, `modelv2`,
`smoke`, `quality`, `features2`, `vite build` 3 816.63 kB, `test-artifacts/polish-check.mjs` (14 candidates / 13 gated
/ 65 pills / 6 notes, live move `model v2 · 79% · SF #1 · 14 cand · gate 5 (−2)`) and `test-artifacts/slider-check.mjs`.

## Earlier focus (2026-12-06, later — the candidate pool: 10 → 14, train/serve parity)

**The question.** "Why only 10 candidates in the inspector? I expected 14 — we trained for off-list moves and added
4." The answer had two halves, and the second was a bug:

1. the inspector passed `discover: 0` (my speed choice), so it only ran the MultiPV pass;
2. **live play also only ever saw ~10.** `analyseCandidates` did build the 4 extras (a depth-4 / 20-wide scan plus a
   heuristic top-up) and asked for them to be priced in one `searchmoves` batch — but `createPlayAnalyser` forwarded
   only `wantPv`/`trajDepths`, and `BrowserEngine.searchScored` had no `searchmoves` option at all. That call therefore
   ran a *plain* 4-wide MultiPV search and its lines were filtered to the very extras that had just been chosen
   *because* they were outside the top 10. Result: the extras were dropped, **≈40 % of each v2 move's budget (25 %
   shallow scan + 15 % pricing) bought nothing**, the `out of MultiPV` column and any learned off-list preference were
   dead at play time, and the model played from a narrower pool than it was fitted on (10 instead of 10 + ≤4, and
   training even saw 15 while the hero's off-list move was in the set).

**The fix (user decision: "our goal is to mimic humans as feasible as possible" ⇒ full parity).**
- `engine.ts`: `searchScored` accepts `searchmoves?: string[]` and emits `go depth N movetime M searchmoves …` when the
  filtered list is non-empty (empty ⇒ the command is byte-identical to before, so v1 is untouched).
- `play.ts`: `createPlayAnalyser` forwards the batch; `V2Engine`'s type gained the option (fakes in tests ignore it).
  `decideV2Move`'s note now reports the pool when it is wider than the MultiPV list: `model v2 · 79% · SF #1 · 14 cand
  · gate 5 (−2)`, which is the cheapest live confirmation that parity holds.
- `inspect.ts`: the report carries `discovered` per candidate; the row prints `discovered` instead of `off-list` for
  those, and the scope note already lists `+ N discovered`.
- `BuilderV2.inspectNow` passes `discover: model.discover`, so the report is the pool play builds; section 08's detail
  says how many extras the model asks for and that a report takes a few seconds (three engine calls now).

**Measured (this machine, `test-artifacts/polish-check.mjs`, seeded model `depth 8 · multipv 10 · discover 4`).**
Inspector on the 28.Qxh5 FEN: **14 candidates** (was 10), 13 gated at the seeded 5 % floor, 65 pills, 5 notes
(`d12 × 10 lines + 4 discovered`). A real Play-tab move through `BrowserEngine`: `Clock 10:05 / spent 0.7s / motif /
model v2 · 79% · SF #1 · 14 cand · gate 5 (−2)` — 14 priced candidates, two gated, and the model's confidence moved
from the ~91 % single-list figure to 79 % because the softmax now includes the extras it was trained with.

Tests: `tests/modelv2.ts` grew a pool block — a recording analyser proves `analyseCandidates` makes exactly three calls
(MultiPV, shallow scan, batched `searchmoves`), appends the extras as `rank: 0` / `discovered: true`, and
`createPlayAnalyser` forwards `searchmoves` (and sends none on a plain pass). Suites: `modelv2`, `smoke`, `quality`,
`features2`, `tests/arena.mjs` (real tournaments, no page errors) all pass; `tsc --noEmit` clean; `vite build`
3 815.02 kB.

## Earlier focus (2026-12-06, later — the 25…b5 report: a silent v2 fallback)

**The report.** Position `4r1k1/1B1q2p1/pp3rPp/4bp2/2Pp4/3P4/PPN5/R1BQ1RK1 b - - 0 25` (game
`mbot_hikaru_v2` vs `mbot_gnocchipup`, 1-0): the builder's inspector said **Qxb7 at 100%**, but the game played
**25…b5**. `test-artifacts/qxb7-check.mjs` replayed the PGN: that FEN is **ply 50, i.e. right after 25.Bxb7**, so
25…b5 is the move to explain. Stockfish 19 (MultiPV 10, d13–14) says **Qxb7 +1.95** for Black and **−3.2 … −4.4
for every other move** — recapturing the piece is the only acceptable move. **No path that can see the engine can
play b5**, so the move came from a path that could not: (a) a book move, (b) a *silent* v2 → v1 fallback with a
dead/poisoned engine (v1 without scores plays a piece-down pawn push happily), or (c) a profile that is not the
inspected one.

**Root cause found in the code.** `BrowserEngine.searchScored`/`search` threw **`'Stockfish is busy.'`** whenever a
request was still in flight. A game that is paused/stopped (or a rank pass whose deadline won) leaves its request
alive — `stop()` only posts `stop`; the request clears on the worker's `bestmove` — and `pool.release()` handed
that worker straight to the next lane. The v2 pass then threw, `bot.ts` swallowed it (`catch { /* fall through */ }`),
the v1 path ran on the same poisoned engine, its scored pass failed too, and the move was chosen **score-blind**.
That is the only way `b5` becomes playable, and it is invisible: the review note is whatever v1 wrote.

**The fixes (all additive, all measured).**
- `engine.ts`: **`reclaimStale()`** runs before every search instead of the `'busy'` throw. It resolves the
  abandoned request with an **empty** result (never rejects — a caller that walked away holds a bare `.then`, so a
  rejection would be an unhandled one) and then **terminates the worker**, because engine stdout carries no request
  id and a late `bestmove` would otherwise resolve the *new* search. A fresh worker is spawned by the next `start()`.
- `arena.ts` / `useRunners.ts`: `engine.stop?.()` before `pool.release(engine)` (optional call: test doubles pass a
  bare `{}` as an engine).
- `bot.ts`: **`BotDecision.fallback`** — the reason the v2 policy did not decide — plus **one retry at half the
  budget** (the reclaimed worker nearly always succeeds, and half the budget means a hiccup cannot double the think
  time), and a `console.info` with the reason (`info`, not `warn`: the suites deliberately exercise this path and a
  stderr line makes them look failed). `arena.ts` and `App.tsx` append `model v2 fell back: …` to the move note, so
  the game review explains itself after a reload.
- `App.tsx`: **`isV2Bot(bot)`** = `tuning.policy === 'v2'` **and** a validated `modelV2`, used by library routing,
  the card chip and the tooltip. `normalizeBot` keeps a model even when the flag is missing, so a profile could
  otherwise *look* v2 while playing v1.
- `BuilderV2.save()` forces `policy: 'v2'` when a model is present, and the aside warns when a loaded profile has a
  model but no flag.
- Inspector: reports the pass shape (`d12 × 10 lines` in the play-pool line) and its notes now state both scope
  limits — **book moves never reach the model**, and the report has **no game history**, so the repetition prior is
  off.

**What to tell a future report of this shape.** Hover the move in the game review: `book` ⇒ the book played it;
`model v2 · …` ⇒ the model really chose it (then compare the inspector, which is what the model wanted); a tactical
note or `model v2 fell back: …` ⇒ the model did **not** decide that move, and the note now says why.

Tests: `tests/modelv2.ts` asserts a healthy v2 decision records no `fallback`, and that a thrown engine
(`engine exploded`) and an illegal model choice (`a7a8`) each record one; it also checks the inspector's
`engineDepth` / `engineLines` and its scope note. Verified: `tsc --noEmit`, `vite build` (3 814.65 kB),
`modelv2`, `smoke`, `quality`, `features2`, `tests/arena.mjs` (real tournament + Elo + backup) and
`test-artifacts/polish-check.mjs` all pass.

## Earlier focus (2026-12-06, troubleshooting pass: inspector, v2 books, routing, review shortcuts)

The user's brief: *"make it easier to troubleshoot unwanted bot behaviour"*. Four changes, all additive:

1. **Game review Copy FEN + `f`** (`ReviewPanel.tsx`, shared by the tournament and the Study Lab): a **Copy FEN**
   button copies the *displayed* position (the thing worth pasting into an engine or a bug report), and `f` flips
   the board next to the existing ←/→/Home/End keys. The Play board also accepts `f`. The review toolbar now wraps
   instead of squeezing the arrows.
2. **Position inspector in Bot builder v2** (`src/lib/modelV2/inspect.ts` + section 08): FEN entry, a small
   flip-able board, and a report generated by the pipeline the bot actually plays. `play.ts` was refactored into
   `gateConfigFor` + `planV2Candidates` so `decideV2Move` and the inspector cannot drift; `decideV2Move` keeps its
   exact rng call order (gate, then draw). The inspector's gate runs with a fixed RNG that never leaks, so "gated"
   is deterministic and `surviveChance` states how often the move slips through instead. Per candidate it shows
   model weight → repeat discount → gate verdict → play weight, motif pills (dashed = hidden at the end of the PV),
   and the `w · x` contribution of each feature family (which sums exactly to the score the softmax used).
3. **Opening book in Bot builder v2** (section 06): attach a library book, upload a `.bin`, or **Generate .bin** with
   max ply + *Target only*, via the same `createBook` as v1. The save-time auto-book stays but now always passes the
   sample selector — it used to pass `null` for the one-player mode, i.e. it recorded *both* players' moves, so a
   book could play lines the model never trained on.
4. **Library routing by policy**: a card whose bot has `tuning.policy === 'v2'` + a valid `modelV2` opens Bot builder
   v2 with that model loaded; the card prints a `model v2` chip. The workshop is keyed by bot id, so a different
   bot remounts into a fresh draft, and a stale id (deleted / restored from a backup) degrades to a new workshop.
   The **Bot builder v2** nav item still starts a blank, model-less workshop (so its inspector is disabled until a
   model exists — that is what the polish check tripped over first).

**Measured (this machine).** `test-artifacts/polish-check.mjs` (backup-seeded v2 bot, real preview build): library →
v2 builder for the v2 bot and → v1 builder for the legacy bot; book section has attach/upload/generate; the
inspector on `r4k2/5pp1/p4b2/1p5r/3Pq3/1P2P3/P2B2P1/3Q1RK1 w - - 0 28` (the old 28.Qxh5 report) returned **10
candidates · 1 inside the 5% floor · 9 blunder gated · 50 motif pills · 4 notes**, favourite `Qxh5 +1.54 SF #1
96.7% → 100.0%`; Copy FEN matched the pasted FEN; the board flipped (`a8` → `h1`); a 200 ms two-bot tournament
finished 1-0 by checkmate and its review flipped with `f` and copied `…/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1`.
`tests/modelv2.ts` gained an inspector block (distribution over survivors, `w · x` split, gating, signed pills,
hidden-motif flag, temperature) and still passes with every other unit suite; `tsc --noEmit` and `vite build`
(3 812.78 kB) are clean. `tests/tactics.ts` passes when it owns the machine — its `< 1400 ms` stalled-ranker
assertion fails if a build runs concurrently, which is environmental, not a regression.

## Earlier focus (2026-12-05, Bot Builder v2 — the learned move model)

**The app now has two policies, and the second one changes the philosophy on purpose.** Bot builder v1 asks
"which named motifs does this player like?" and lets a tactical search decide what is playable. **Bot builder
v2** (`src/lib/modelV2/`, ported from `binprop-chess-move-modeling`) asks "given Stockfish's ranked list, which
move would this player pick, and how often do they pick badly?" — and answers with a fitted conditional logit
plus a *measured* realism gate. The user's brief: the "no eval leakage" promise had become the limit on
human-like play; the model reads engine scores, so the honesty guarantee moves from blindness to measurement.

- **Layout** for our 30 motifs: `F = 264` (134 base = 49 SF+trajectory / 19 move-type / 30 after-move motifs /
  30 end-of-PV motifs / 6 ctx, plus 128 phase slopes, 1 progress, 1 out-of-MPV). Verified against the artifact:
  `offA 68`, `offB 98`, `offCtx 128`, `offProgress 262`, `F 264`.
- **Motif snapshots come from our own predicates** (`motifBits.ts`), so the original's FEN turn-flip is gone;
  the end-of-PV snapshot uses the artifact's 4 / 2 / 1 ply rule, and a motif that is off after the move but on
  at the end of the line is a **hidden** motif — the input to the blindness gate.
- **Statistics shared with the app, not duplicated:** `lossOf` is the same Lichess curve as `winPercent.ts`
  (100 cp near equality ≈ 9 win%, asserted), and `phaseValue` uses the **4/2/1** non-pawn scale — not
  `tacticalGeometry.MATERIAL`, which is pawn-valued (a trap the tests now cover).
- **Engine plumbing:** `BrowserEngine.searchScored` and `PostGameAnalyzer.evaluateMultipvFull` gained optional
  PV + per-depth trajectory capture (`trajectory.ts` is the one helper both share), and `evaluateMultipvFull`
  accepts `searchmoves` batches for off-list pricing. Omitting the options keeps every old caller
  byte-identical; `evaluateMultipv` is now a thin wrapper.
- **Procedures kept faithful:** sample only from `moveNo ≥ skipMoves` (default 12, the book's job), hold out
  whole games by `hashStr(gameId) % 4`, tune motif λ by game-grouped 3-fold CV, and choose the gate
  (floor × leak, then blindness × blunderLevel) by matching the *simulated* severity table to the player's.
  `report.evaluationSet` says `'train'` instead of pretending when too few games exist to hold any out.
- **Play is model + gate only** (user decision, 2026-12-05): no tactical search, no material gate. One ranked
  pass (`createPlayAnalyser` budget: main 60 %, discovery 35 %, rest to follow-ups), `rankCandidates`, a
  repetition prior, `applyGate`, then `sampleIndex` at `T = 0.5 + 1.5·randomness/100`. A failing engine falls
  back to the v1 pipeline rather than failing the move; `BotDecision.model` carries the note
  (`model v2 · 31% · SF #2 · gate 20 (−3, 1 missed) · −18% win`).
- **Persistence is additive:** `tuning.policy` + `modelV2` + four gate sliders; `normalizeV2Model` rejects a
  model it cannot trust and `normalizeBot` then drops `policy`, so a damaged model degrades to the old policy.
- **UI:** nav `Bot builder v2` (a separate view, `src/components/BuilderV2.tsx`, own draft and own save), with
  a report that leads with held-out agreement **next to the "always SF #1" baseline** and prints "does NOT
  beat the ungated model" when that is the truth.

**Measured (this machine).** Pure fit + 3-fold CV over 3 λs on 800 synthetic samples × 12 candidates: **2.0 s**
(F = 264) — browser training needs no worker. Motif bits: **1.6 ms per FEN** for all 30 predicates. The Node
probe (`test-artifacts/v2-probe.ts`, real Stockfish, depth 8) ran end to end on `tests/fixtures/sample.pgn`:
11 positions, 14 candidates/position, 0.13 s/position, CV curve + gate sweep + severity tables printed, model
9.8 KB. The browser smoke test (`test-artifacts/builder-v2.mjs`) builds at depth 12 on 12 positions, renders
the report (3 severity rows), saves and shows the bot in the library. **Live play** (`test-artifacts/v2-live-play.mjs`):
a saved v2 bot played a book move and then its own choice in **0.7 s** — `spent 0.7 s / motif / model v2 ·
91% · SF #1 · gate 5` — which is the only check that exercises `BrowserEngine.searchScored` with the new PV +
trajectory options.

**Reference numbers from the artifact** (why this model was worth porting): honest test agreement **51.6 %**
against SF top-1 **44.8 %**; ungated severity `>5 / >10 / >20` = 16.7 / 5.7 / 1.9 % against the hero's
12.8 / 6.0 / 1.8 %; in its tournament "calibrated" scored **1.5/4** between "raw" (0.5) and "clean" (4/4).

**Test repair caused by the new nav item:** `tests/browser.mjs` clicked `{ name: 'Bot builder' }` without
`exact: true`, which now also matches "Bot builder v2" (Playwright strict mode). Fixed to `exact: true`; every
other suite already used `exact`.

## Earlier focus (2026-12-04, the "no move for 60s" adjudication)

**A reported gauntlet game was adjudicated by the stall watchdog while it was still thinking.** The
message came through the new `technical` tracking: `mbot_hikaru_v2 vs mbot_danieldatu`, round 1,
`Adjudicated draw (technical) / no move for 60s`. The deployed bundle's constant is `12e4`, so 60 s is
`gameStallLimitMs(2)` — that run had **Simulation speed 2×**, which is the first thing to check on any
future report of this shape.

*Why the watchdog was wrong, not the game.* It measured wall-clock time since the last **committed move**,
and every input to a legitimate move changed this session: option B's ceiling is the configured ply
(`think time × .86`, measured 22 s and 53 s slices), the search is TypeScript **on the main thread**, so
`Parallel games` lanes interleave and a healthy move costs a multiple of its own slice, and paused time
and background-tab time (where the browser throttles the search's own yields) were indistinguishable
from a hang. So the one number that decides a technical draw was a constant unrelated to how long a move
is actually allowed to take.

*The fix — the watchdog now measures silence, not slowness.*
- `PlayOptions.onActivity` (arena) → `DecideOptions.onActivity` (bot) → `TacticalSearchOptions.onActivity`
  → `MaterialSearchOptions.onActivity`. It fires once before each decision (book lookup, cold worker and
  the search are one continuous "no move yet" gap) and then from inside the search: option B's
  `visit()` (the existing 1024-node checkpoint) and option A's `checkpoint()`.
- `useRunners.ts` accumulates `silenceMs` instead of comparing against `lastMoveAt`, re-arms on `onMove`
  **and** `onActivity`, and does not count time while the run is paused or `document.hidden`. A genuine
  hang still trips; a slow move cannot.
- The failure message is now `no move or search activity for Ns`, so the next report says which clock
  fired.

Measured with `test-artifacts/heartbeat-probe.ts` (12 s slice, d12, breadth 100, Qxh5 position):

| run | move time | beats | worst silent gap |
| --- | --- | --- | --- |
| B, one lane | 12 169 ms | 11 171 | **19 ms** |
| A, one lane | 11 073 ms | 709 | **26 ms** |
| B, two lanes | 12 221 / 12 448 ms | ~8 000 each | **114 / 89 ms** |

114 ms against a 60 s limit is a 500× margin, so the limit can stay where it is (120 s ÷ speed) and still
only fire on a game that has genuinely stopped. Both engines beat from the checkpoint they already run:
option B at its 1024-node visit, option A once per 8 ms yield (`checkpoint`) — *not* per node, which would
be ~1 M no-op calls in 12 s for no extra information. Option A's depths at 11 s are unchanged.

Tests: `tests/material.ts` (the gate reports beats), `tests/tactics.ts` (option A reports beats),
`tests/smoke.ts` (`playGame` arms the watchdog for every decision). Browser regression
`test-artifacts/gauntlet-pause.mjs`: gauntlet at 4× (stall limit 30 s), pause for 35 s after move 1,
resume → DONE 2 of 2 with no `technical` record.

**Follow-up worth considering:** the same heartbeat is what a future "the search is taking 40 s, show it
in the panel" heartbeat would read, and `gameStallLimitMs` is now only a last resort — it no longer needs
to be tuned when budgets change.

## Earlier focus (2026-12-04, option B — the material gate)

**The bot builder now has two tactical engines, and a saved profile can be either.** `tuning.tacticalEngine`
is `'A'` (the selective search, unchanged) or `'B'` (new, the material gate). A profile saved before the
field existed migrates to **A** — loading an old bot never changes how it plays — while new bots start on
B. `bot.ts`, `PuzzleCheck`, calibration and the puzzle suite all go through `runBotTacticalSearch`
(`src/lib/tactical.ts`), so a bot behaves the same everywhere it is used.

- `src/lib/materialEngine.ts` — a TypeScript port of Chess-Analysis-Lite's `engine.js` (same author):
  0x88, material-only eval, alpha-beta + ID, 2^19 TT, null move, killers, MVV-LVA, check extension,
  captures-only quiescence. Faithful: **identical node counts and scores** to the original at
  d4/d6/d8/d10/d12 on five positions (start d12 = 147,789 vs 148,193 nodes, both score 0; the original's
  7.6 M-node run was just its random root shuffle), and perft 1-3 matches chess.js (20/400/8902).
  Added: async checkpoints (deadline + `shouldAbort` + 8 ms yields), per-ply width caps
  (`Infinity` = the original), and `shuffle: false` for determinism.
- `src/lib/materialGate.ts` — the gate. Per root: `parity` (static material), `searched` (material after
  best play to `ply−1`), `loss`, `gain`, `missed`. **Defense** rejects `loss > 0.5 + (1−defense)·4`
  pawns; **attack** (only at ≥70) additionally rejects a decisive miss
  (`best − parity ≥ 1.5` and `missed > 1.5 + (1−attack)·2`). The Stockfish first choice and mate-in-one
  are never gated, and exempt roots bypass the sampler's material tier (`BandCandidate.exempt`).
- Breadth: the four sliders keep their names/anchors but use B's 1..12 skeleton and treat **100 as "no
  pruning"** (the reference setting). `MAX_MATERIAL_PLY = 12`; A keeps `MAX_TACTICAL_DEPTH = 11`, and
  `normalizeBot` clamps per engine.
- Search shape: a shallow screen at `min(ply−1, 3)` for every gated root, then a **global** iterative
  deepening (one pass per depth over all survivors) so candidates stay comparable and the clock cannot be
  eaten by one root. The note reports the reached depth, never the ceiling.
- **The ceiling is the configured ply, not 12 s** (`GATE_SAFETY_MS = 120 s` is only a net). Option A keeps
  `LONG_SEARCH_MS = 12 s`. `MAX THINK` (`maxThinkSeconds`) is now purely the human-pacing cap: default
  **1200 s** (raised from 12), clamped 1–3600 in `normalizeBot` and in the builder field.

**Measured through `decideBotMove` (no Stockfish pass, deterministic, Node on this machine)**

| position | settings | wall | reached | nodes | move |
| --- | --- | --- | --- | --- | --- |
| 28.Qxh5 FEN | d12, default 65, 30/G slice (53 s) | 8.9 s | **12/12** | 6.2 M | Bb4+ |
| middlegame | d12, default 65, 30/G slice (53 s) | 22.0 s | **12/12** | 16.9 M | Qb1 |
| start | d12, default 65, 30/G slice (53 s) | 2.0 s | 12/12 | 1.5 M | Na3 |
| 28.Qxh5 FEN | d12, default 65, 3+2 slice (2.6 s) | 2.7 s | 11/12 | 2.0 M | Rxf6 |
| 28.Qxh5 FEN | d12, **all breadth 100**, 30/G slice | 53.4 s | 10/12 | 47.6 M | Qxh5 |
| 28.Qxh5 FEN | d5, all breadth 100 | 365 ms | 5/5 | 304 k | Qxh5 (avoided Qc2: loses 9) |

So a slow clock really does reach the twelve plies at default breadth; the earlier 12 s constant made the
middlegame stop at d11 and held the full-width run to d9. Full width remains the one setting that is not
a 12-ply promise even with a minute: it spent the whole 53 s slice and reached 10. Nothing changes on a
short clock — the `< 4.5 s` branch is byte-identical.

**Same day — the gate now ranks on a plan, and the circling is gone.** A reported gauntlet game
(`mbot_hikaru_v2` vs `mbot_fh2411`, 2026-12-03) drew by threefold from a completely won rook ending:
`93.Rb7 … 100.Rg7+`, White up R + a6/b6/f6/e3 against a bare king. The cause was structural — every move
is materially equal (+5), `moveSalience` pays **+1.45 for any check**, and B's progress was a style-only
`±0.8` term — and B had **no repetition guard at all**, while the material engine has no repetition,
50-move or insufficient-material detection to inherit.

- `materialGate.ts` now separates **gate** from **rank**: `safety`/`loss`/`gain`/`missed` stay pure
  material; `tacticalScore` (and `combinedScore`) become
  `material + clamp(progress, ±1.5) − repetitionPenalty`, where `progress` is the static-eval change and
  its weight is 1 when the survivors' material spread ≤ 1 pawn and 0.3 otherwise. `variation.materialScore`
  keeps the raw gate number for reviews and tests.
- `repetitionPenalty(seen, undoLastMove, materialAhead)` (exported): `≥2` occurrences → `max(3, ahead)`
  when winning and `0` when not; `1` → 1.2; undoing the opponent's last move → 0.5.
- A **proven mate** now restricts the pool to mating roots (A's `provenRoot` rule): the ±20 clamp in
  `combinedScore` and the saturating win% curve were letting a non-mate tie with a forced mate.
- **Sign bug found and fixed in B:** `tacticalStatic` returns the score **from the side to move**, and
  after our move that is the opponent, so `progress = (−staticAfter − rootStatic)`. Option A's own
  `progressOf` / frontier "quiet progress" heuristics have the *same inversion*; that is **deferred by
  decision** (2026-12-04): A still has broader tactical gaps and its future is undecided, B is the forward
  path for new bots. If A is ever revived, fix its sign with a measurement harness first — its endgame
  tests are tuned around the current behaviour.

Measured: the game position with its real repetition history now plays `Kf2` (a proven mate in 2 — the
audit confirms the engine's mate claims: 15 root moves, **0 mismatches** against a brute-force mate
search), and a 12-ply self-play converts `Kf2 Kh8 Kg3 Kg8 Kh4 Kh8 Kg5 Kg8 Kh6 Kh8 Rb8#` with **zero
repeated positions**. K+R vs K ranks by the plan, and the classic `Rh2 … Rh1` shuttle is penalised.

**The limitation that matters:** `28.Rf4??` is refuted by `…Qd5`, which the material engine rates as
material **parity** through six plies, so option B keeps that move while option A's search rejects it.
B is a nonsense filter, not a replacement for positional calculation — the README says so explicitly,
and `tests/material.ts` asserts it (`f1f4` safe, `d1c2` gated).

Tests: new `tests/material.ts` (port fidelity, breadth mapping incl. 100 = Infinity, clock budget,
nonsense gating, attack/defense thresholds, SF exemption, mate-in-one, cancellation, migration,
deterministic replay). `tests/layout.mjs` now asserts the engine switch exists. The A suites are
unchanged and pass.

Next: run the 32-puzzle suite with B on a measured bot (does the band sampler still pick the puzzle
solution when the gate keeps it?), and consider a node-per-root budget so the quiet-middlegame case
fails faster instead of spending the full clock.

## Earlier focus (2026-12-04, Phase 0 of the search-depth plan)

**The budget is honest now: the clock decides, and the search reports where its nodes went.** Phase 0 of
the plan in this file's "next steps" (pruning plan). It found a *third* cap nobody had counted.

- `App.tsx` hard-capped a deep bot's live move at **5 s** (`tacticalDepth >= 6 ? 5000 : 2800`), so the
  12 s ceiling added to `computeSearchBudget` never applied in a real game — tournaments on the clock
  were the only place a long budget reached the search. Live play now passes `thinkTimeMs × .86` bounded
  by `remaining·.2`, the same rule `arena.ts` uses; shallow bots keep their 2800 ms cap.
- `tactics.ts`: the node ceiling is a **formula below `NODE_CAP_BUDGET_MS` (3 s)** — byte-identical to
  before, which is why 2.6 s and the 200/450/1000 ms event caps are unchanged — and the **safety net
  `MAX_SEARCH_NODES` above it**, so the deadline decides. The old fixed formula stopped an 11 s search
  after 1 012 000 nodes at 9.3 s: ~15 % of the clock was being discarded, and any cheaper search would
  have finished its quota sooner at the same depth.
- Telemetry: `result.debug` gained `realisedWidth`, `qShare`, `nodesPerMs`.
- Measured (`test-artifacts/long-budget.ts`, 900 s clock, 11 s budget, depth 11): depth is **unchanged**
  at 8/9/8 (breadth 50), 7–8/9/8 (65), 6/7/7 (100) — Phase 0 is depth-neutral **on its own**; what changed
  is that the search now spends the whole budget (1 200 000 nodes at breadth 50 instead of 1 012 000) and
  that throughput now converts into depth. The 2.6 s regression is identical in depth (6/10, 7/10, 7/10 —
  100: 6/8, 6/8, 7/8) and the node formula still fires at exactly 239 200 / 257 140 / 299 000 when the
  machine is fast enough. 28.Qxh5 still chosen, 28.Rf4 still refuted by 28…Qd5 (d9 × ~10, cap 11).
- **Where the nodes actually go:** `qShare` 75–93 % (quiescence), and `realisedWidth` 8.5 / 10.3 / 13.6 at
  breadth 50 / 65 / 100 against configured 8 / 10 / 14. On the standard positions the forcing-move
  exemption is *not* inflating the tree — so Phase 3's taper has less headroom here than assumed; it has to
  be measured on a sharp position (the Qxh5 FEN) before it is trusted.
- Next: **Phase 1** — stand-pat/`left === 0` before `legalMoves()` in `quiesce`, reuse the `checked` flag
  inside `tacticalStatic`, drop `orderMoves` at leaves. Behaviour-preserving, and it is the first change
  that can actually convert into depth because the ceiling no longer truncates.

## Earlier focus (2026-12-04, long controls)

**Long time controls now buy depth.** Two hard caps sat above the clock and made a 15+10 move search like
a 3+2 move: `available = min(budgetMs, 5000, …)` in `computeSearchBudget`, and
`MAX_SEARCH_NODES = 420000`, which is exactly what a 4.5 s budget asks for. Both are gone as caps and
kept as safety nets.

- `tactics.ts`: `LONG_SEARCH_MS = 12000` replaces the `5000` literal, so
  `available = min(budgetMs, LONG_SEARCH_MS, remaining·0.22, remaining−30)`; `MAX_SEARCH_NODES` is now
  **1 200 000**. `TT_LIMIT` (24 000) and `NODES_PER_MS` (92) are unchanged, deliberately.
- `bot.ts`: the scored Stockfish pass gets `sfBudget = deep ? min(1600, total·.25) : min(900, total·.5)`
  — a quarter of the move for a deep bot (1.6 s cap) instead of `min(900, total·.32)`. `passDepth` is
  still `max(12, tuning.depth)` and the 175 ms gate is unchanged.
- Width↔depth is still the single source of truth (`width^ceil(depth/2) <= maxNodes`). At 11 s the
  *plan* is now 11 plies at breadth 50/65 and 10 at breadth 100 (it was 11 / 10 / 8).
- **Measured (probe `test-artifacts/long-budget.ts`, 900 s clock, 11 s budget, depth 11):**

  | breadth | position | planned | completed | before (5 s / 420 k) |
  | --- | --- | --- | --- | --- |
  | 50 | start | 11 | 8 | 7 (planned 11) |
  | 50 | middlegame | 11 | 9 | 8 |
  | 50 | pawns | 11 | 8 | 8 |
  | 65 | start | 11 | 8 | 6 (planned 10) |
  | 65 | middlegame | 11 | 8 | 7 |
  | 65 | pawns | 11 | 8 | 7 |
  | 100 | start | 10 | 6 | 6 (planned 8) |
  | 100 | middlegame | 10 | 7 | 6 |
  | 100 | pawns | 10 | 7 | 7 |

  `node rate 104–171 k/s` (within the 70–135 k acceptance band for the board positions; the bare pawn
  ending is the outlier). The 2.6 s / 60 s regression is byte-identical to before (50: 6/10, 7/10,
  7/10 — 100: 6/8), and the reported position still chooses **28.Qxh5** and refutes **28.Rf4** with
  **28...Qd5** at the long budget too.
- **The acceptance target was not met and cannot be met by raising caps.** `completedDepth` saturates:
  at breadth 50 the start position completes 8 plies at 460 k nodes *and* at 1.1 M nodes
  (`test-artifacts/depth-curve.ts`). 92 % of those nodes are quiescence nodes and the 24 k-entry
  transposition table is full after ~450 k nodes (TT hits freeze at ≈1 740), so extra budget is spent
  re-searching without table reuse. Reaching 11 plies at 8 replies needs ~8–15 M nodes ≈ 80–140 s at
  the measured rate. The realistic levers are all outside this change: a bigger `TT_LIMIT`, a cheaper
  quiescence, better ordering (killers/history), and moving the search to a worker.
- Telemetry stays truthful: `effectiveDepth` (plan) and `completedDepth` (realised) are separate
  fields, and the note prints `d8 × ~8 (cap 11)` — the cap is never quoted as the depth.

## Earlier focus (2026-12-04, later session)

**The engine pass now grades the moves (it used to only order them), and the breadth sliders buy real
reply counts.** Both decisions came from the 28.Qxh5 report: a rank alone cannot say what a move costs,
and a slider capped at seven replies cannot express "calculates widely".

- `engine.ts`: `searchScored()` returns MultiPV lines with cp/mate converted to White's point of view
  (mate lines saturate `whiteCp` and carry `whiteMate`). `search()` is unchanged for its other callers.
  A watchdog that fires with lines collected now resolves them as `complete: false` instead of throwing
  the whole pass away.
- `bot.ts`: one pass per move at **depth ≥ 12** with up to 900 ms (`min(900, total × .32)`), feeding both
  the rank order and the scores. Roots the engine measured beyond `blunderReach` are dropped from the
  search pool (tail slots first, floor of two roots) — on the reported position 16 → **8 roots** and
  depth 9.8 instead of ~9 in the same 2.6 s.
- `selection.ts` / `tactics.ts`: `candidateLoss` takes a measured loss in place of the global rank curve
  and our own search can only raise it (`measuredLossLookup`: 40 cp noise floor, mate = full swing, "no
  discrimination" = no measurement). An engine-graded loss past the guard's reach marks a move unsafe in
  *both* selection paths.
- `tactics.ts` breadth: interior `2 + b·0.12` (**2..14**, 50 = 8, 65 = 10, 100 = 14), root `4 + b·0.16`
  (**4..20**); `computeSearchBudget` trades a ply for width so the sliders cannot oversubscribe, and the
  move note reports the realised shape (`d7 × ~10 (cap 10)`). `BreadthControls` hints state the resolved
  reply counts.
- **Invariant change:** "live play never reads an engine score" is retired. Scores are used for grading,
  safety and pruning only; style (bands, motifs, salience) never reads one, and a bot with no engine still
  uses the measured rank curve. Written into `README.md`, `projectbrief.md` and `systemPatterns.md`.

Measured on the reported position: with scores **Qxh5 12/12** (band `top`); with the same rank order and
no scores it is a 4/4 split between Qxh5 and Rxf6 — that split is what the scored pass closes. With the
breadth mapping in place the search still chooses Qxh5 (7 of 10 plies at ~10 replies in 2.5 s) and still
refutes 28.Rf4 with 28...Qd5. Trade-off to watch: at a fixed clock the wider tree costs depth (an 11-ply
bot now completes ~7-8 plies at 2.5 s), which is why the depth is now reported honestly.

## Earlier focus (2026-12-04)

**28.Qxh5 not played (gauntlet, third report): the search only saw captures and checks.** Position
`r4k2/5pp1/p4b2/1p5r/3Pq3/1P2P2P/P2B2P1/3Q1RK1 w - - 0 28` (game `mbot_hikaru_v2` vs `mbot_fh2411`,
1-0). Stockfish 19: **Qxh5 +3.97**, Bb4 +0.41, Rxf6 −1.11, **Rf4 −4.67**. The bot played Rf4 in the game
*and* in the FEN check. Measured with `test-artifacts/qxh5-probe.ts` / `reply-probe.ts`:

- Our search rated `Rf4` **+3.65** (best) off the line `Rf4 Qxf4 exf4` — it had Black *trading queens*,
  because Black's reply set was the top-6 by priority (captures, checks) and the only defence,
  **28...Qd5**, never made the list. With that reply in the set the score collapses to **−3.89**.
- `Rxf6` was rated **+3.96** for the same reason one ply deeper (Black's quiet `...Rf5` / defensive king
  moves were missing); it is now **+0.90** (still optimistic versus Stockfish's −1.11, but no longer
  chosen).
- `28.Qxh5` is now the choice in the FEN check for a measured bot, an aggressive measured bot and the
  legacy path, band `top`.

Fixes (all in `tactics.ts` + `tacticalGeometry.ts`):
1. **Escape-aware ordering.** `isAttackedBy` (a cheap `clearDefense` probe) flags a quiet move that takes
   an attacked piece to a safe square; the flag adds `1.2 + MATERIAL[role]·0.45` to the priority and
   `selectBranchChildren` keeps up to three such escapes even when they fall outside the width.
   Threat analysis now runs at every ply ≤ 5 regardless of `defensiveAwareness`.
2. **Wider opponent replies.** The opponent's plies get `+4` width (`... + 4` in `negamax`), because the
   engine's blind spot is the *opponent's* best quiet resource. Depth cost measured on three standard
   positions: none (d11/4 s start and d9/4 s middlegame reach the same depth as before).
3. **The pool can no longer be narrowed below the top three roots or the engine's first choice.** The
   "calculated win" window (`attack` ≥ .52) was a hard filter, so with `attackAwareness` 99 it discarded
   Qxh5 (Stockfish #1) in favour of a losing capture that scored 0.6 pawns higher locally.
4. **Remaining gap:** our own estimate still grades `Rxf6` optimistically (+0.90 versus Stockfish −1.11),
   so a measured bot can still select it at its "within −5 % win" share; fixing that needs either a deeper
   search or reading engine scores for a safety verdict, which the evaluation-blind invariant forbids.

Regression: `tests/tactics.ts` asserts Qxh5 is chosen, that Rxf6 scores below it, that Rf4 scores ≥2
pawns below it, and that Rf4's reason names **Qd5** (the quiet refutation).

## Earlier focus (2026-12-04)

**Diagnostics for the adjudication report (same day, follow-up).** The user saw the "Cannot read properties of
undefined (reading 'words')" toast again with an empty console. The bundle *did* contain the undo-pool fix
(`+24`, no `+8`), so the likely causes are a stale `dist/index.html` (the single-file bundle is cached
aggressively) or that opening DevTools reloaded the page and cleared the console. Two durable answers:

- A **build stamp** (`__BUILD_ID__`) is logged as `Motif Chess Studio · build …` on boot and shown in
  **Data & storage** ("Build … — quote this when reporting a problem"), so a running copy can always identify
  itself. It is `<short sha>[-dirty] · YYYY-MM-DD HH:mm ±hh:mm`: the commit maps onto `git log`, and the
  offset is explicit because the GitHub Pages build runs on a UTC runner (a deployed `17:25 +00:00` is
  01:25 +08:00, not a stale build). Without `.git` it falls back to the timestamp alone.
- An adjudicated game now persists **`PlayedGame.technical = { message, stack }`**, and the game review shows
  an expandable "Adjudicated: …" box with the stack and a **Copy details** button — so the cause survives a
  reload even if the console was cleared. `useRunners` still logs `console.error('Adjudicated game', …)`.
  Verified with `test-artifacts/adjudication-report.mjs` (boot log, storage stamp, seeded adjudicated game
  renders the box, copy button flips to "Copied").

## Earlier focus (2026-12-04)

**Adjudicated gauntlet game: "Cannot read properties of undefined (reading 'words')".** That message is
gigachess, not our copy: `Board96.makeMove(word, prior)` calls `this.copyInto(prior)`, and
`copyInto(target) { target.words.set(...) }` throws exactly that when the *undo slot* is missing. The
search's packed-board undo pools were `MAX_TACTICAL_DEPTH + 8` = **19 slots (indices 0-18)**, but a line
nests deeper than the nominal depth: a pawn push onto its 6th/7th rank adds a ply (twice per pawn) and
quiescence adds `qPlies` plus one checked ply. Measured with an instrumented `makeMove`/`unmakeMove`
wrapper (`test-artifacts/undo-trace2.ts`): `r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq -` at
`tacticalDepth` 11 / 4 s already nests **20** moves, so `undos[19]` was `undefined` and the game threw ->
the runner adjudicated a technical draw. Fixes: `MAX_SEARCH_PLY = MAX_TACTICAL_DEPTH + 24` (35 slots) for
both pools, plus a `ply >= MAX_SEARCH_PLY - 1` guard in `negamax`, `quiesce` and `proveMate` that returns a
static evaluation, so no future depth/breadth change can index past the pool. The runner also prints the
full failure to the console (`console.error('Adjudicated game', …)`) so a report of "a game was adjudicated"
is diagnosable. Regression: `tests/tactics.ts` runs three pawn-rich/middlegame FENs at full depth and
asserts the search completes (and still reaches ≥ 4 plies, i.e. the cap is not firing early).

## Earlier focus (2026-12-04)

**Gauntlet that "only played game 1" + two material blunders in one game.** Both were diagnosed from the
reported PGN (`mbot_hikaru_v2` vs `mbot_fh2411`, gauntlet, 3+2, clock-following think time) and fixed.

*Why the gauntlet looked dead.* Nothing stalled. With **Bot think time = Time control**, each move's *real*
search time equals the simulated think time, so a 3+2 game spends about as many real minutes as a human
one: the reported game's own `[%emt]` tags sum to **325 s (5.4 min)** for 41 moves. Four games therefore
take ~11 minutes at "Parallel games 2" and ~22 at 1, and the panel only showed counts. Worse, the runner
had a **whole-game wall-clock cap** (`2×TC + 90 s` = 450 s at 3+2), so a legitimate 70–100 move game could
be adjudicated as a technical draw. Fixes: `gameStallLimitMs()` in `arena.ts` replaces the cap with a
**no-move-for-120 s / speedScale** watchdog that every committed move re-arms (`playGame`'s new `onMove`),
the runner publishes `activePly`, the standings bar reads "2 in play · move 12 · 0 queued", and the panel
says plainly that clock mode takes a real game's worth of time. Verified by
`test-artifacts/gauntlet-clock.mjs` (gauntlet, clock mode, 1 hero vs 1 opponent × 4 → live move numbers →
DONE 4 of 4, 4 review rows).

*Why the hero hung a rook.* The reported moves all came from a band choice, not from a search failure:
`27.Rxb1` and `29.Kf3??` both sit on moves the selective search had already refuted (`refuted by Rxc3+`,
`loses material after Nxd1+`). The measured model only hard-excluded **mate**; everything else was reachable
through the blunder band, and `blunderGuard` was used purely as a *weight*, never as a bound on severity —
so a 5 % blunder share was a 5 % chance of throwing a piece. Fixes: `selection.ts` gained `blunderReach(guard)`
(a hard ceiling of `15 + (1−guard)·30` win% loss) and a **material tier** — a candidate whose
`safety.materialLoss ≥ 2` is never chosen while a materially safe candidate is inside the reach, exactly the
rule that already applied to mate. `tactics.ts` now records `materialLoss` (material at stake *and* a measured
swing ≥ 1.2 pawns) and names it in the verdict, and the move note reports the band it was played from
("played Within −15 % win (−18 % win)"). Two supporting fixes: `thinkTimeMs` floors a recapture's budget at
0.7 s outside time trouble (the 2 s recapture budget is what made the fork invisible), and `rankWithin` now
calls the new `BrowserEngine.stop()` when its deadline wins, so an abandoned rank pass no longer leaves the
worker "busy" and silently strips Stockfish's order from every later move.

Measured with `test-artifacts/blunder-*.ts` (gitignored): Stockfish 19 says Bxe3 #1 and Kf3 −1.93 at every
depth from 1 to 9, the search scores Kf3 −2.32 vs Bxe3 +0.34 with verdict "loses material after Nxd1+", and
the band sampler picks Bxe3 in 20/20 runs at the default mixture — but it *did* pick Kf2 (the same hang) once
in 20 with a 60 %-blunder mixture, and at a 250 ms budget the P27 search itself prefers Rxb1 (score 4.96 vs
3.95), which is the other half of the story: short budgets and fat blunder mixtures are what reached these
moves. Regression coverage: `tests/quality.ts` (guard reach monotone, material tier never chosen, full guard
keeps everything out of reach) and `tests/tactics.ts` (the real FEN, blunder-only profile, deterministic +
12 stochastic samples must never play Kf3/Kf2).

## Earlier focus (2026-12-03)

**Move-quality (BinProp band) model shipped.** The bot no longer gates on "a percentage of Stockfish
moves" plus a `1/(1+rank)` decay. It now reproduces the target player's *measured* mix of move quality:

- Assessment scores every sampled position with Stockfish MultiPV (depth 12, top 10 lines) through the
  **analysis** worker, converts each line to Lichess win%, and records the player's move in one of five
  bands: `top` (<0.8% win lost — the indistinguishable cluster), `within5`, `within10`, `within15`,
  `blunder` (>15%). Thresholds come from `classifyWinDrop`, so post-game annotations, assessment and
  play can never drift apart.
- The profile stores smoothed shares, mean loss, `exactTop`, `outsideLines`, a per-phase breakdown, and
  the **measured `rankLoss` curve** (mean win% lost per Stockfish rank, forced monotone).
- At play time a move's loss is estimated from the SF rank (via that curve) blended with the bot's own
  search score, weighted by `sfPreference` and halved in endgames. The bot samples a *band* from the
  measured mix, then style picks inside it. Live play still never reads an engine score.

Three new sliders: `qualityFidelity` (70), `qualityShift` (60), `blunderFidelity` (35). Bots without a
`quality` profile keep the previous selection path exactly, so nothing regresses until re-analysis.

**Endgame sanity fixes (same session):** draw contempt, a twofold-repetition static penalty, a
root-level penalty for returning to a position from the real game, two reserved frontier slots for
quiet progress, endgame static terms (passer advancement, king activity, enemy-king edge distance,
bare-king mop-up), and a time-driven node ceiling.

## Recent changes

- **Builder sampling population (2026-12-03, later session).** The builder's analysis step now chooses
  *which moves* a profile learns from through a **Sample from** select: `player` (exact `White`/`Black`
  header, the old behaviour), `all` (every move in the collection, so several players blend into one
  personality), and `winner` / `loser` (only the side that won or lost each game). `src/lib/pgn.ts`
  owns the shared `SampleSelector` plus `winnerOf` / `sampleColours` / `sampleSelectorLabel`;
  `samplePlayerPositions(games, selector | name, count)` takes it, and `createBook(games, name, maxPly,
  selector | name | null)` accepts it for `Target only` books — profile, calibration and book always
  sample the *same* population. `parsePgnCollection` / `parseSinglePgn` now preserve the explicit
  `[Result "..."]` tag because chess.js overwrites `Result` with the movetext termination. Draws and
  unfinished games contribute nothing to winner/loser sampling, and the UI says so. The notice, the
  saved `source` (e.g. `PGN upload (winners)`) and the calibration heading name the population.
  Verified by `tests/smoke.ts` (per-mode counts on a decisive + drawn pair, book source) and the
  gitignored `test-artifacts/sample-modes.mjs` (all 8 / winners 6 / losers 6 positions in the browser,
  `Losers repertoire` book attached) and `sample-row-responsive.mjs` (no overflow at 390/360 px).

- `src/lib/winPercent.ts` — **new**: the single Lichess win%/accuracy/classification implementation;
  `gameAnalysis.ts` re-exports it so existing imports keep working.
- `src/lib/playerQuality.ts` — **new**: `bandForLoss`, `summarizeQuality`, `rankLossOf`,
  `mixBandWeights`, `bandDistance`, `pickWeighted`, `timePressureOf`, `phaseOf`.
- `src/lib/selection.ts` — **new**: `candidateLoss`, `chooseBandCandidate`, `forcingComplexity`.
- `src/lib/qualityAssess.ts` — **new**: `collectQualitySamples` (analysis worker only) and
  `nonPawnMaterialOf`.
- `src/lib/gameAnalysis.ts` — `parseUciInfoScore` returns `multipv` and accepts rank > 1 when asked;
  `PostGameAnalyzer.evaluateMultipv` collects one scored line per rank.
- `src/lib/sfFit.ts` — `buildSfFitSamples` turns the scored pass into fit samples (one SF sweep for
  both reports); `avgRank` charges the real list length.
- `src/lib/tactics.ts` — contempt + repeat penalty + progress slot + `examined` flag, time-driven
  `maxNodes`, band-aware eligibility, progress term in `combinedScore`.
- `src/lib/tacticalGeometry.ts` — phase-scaled endgame terms and a bare-king mop-up term.
- `src/lib/bot.ts` — candidate pool keeps a tail and at least six survivors.
- `src/lib/calibrate.ts` — optional analyzer adds `playerBands`/`botBands`/`bandDistance` and a
  suggestion when the mixes diverge.

**Pawn-endgame conversion fix (same session, after the hikaru_v2 gauntlet draw).** A won K+P vs K was
drawn because the selective search could not separate the only winning king move from the drawing
ones. Root cause measured with `test-artifacts/endgame-probe*.ts`: the winning plan is a *quiet* pawn
push (`...g2 ... g1=Q`) plus the quiet escort king move (`Kf3`/`Kf2`); both were ranked low and pruned
by `selectBranchChildren`, so `Kf3`, `Kf4`, `Ke4` all scored the same (1.65) and the bot picked by
centrality/check style. Fixes in `src/lib/tactics.ts` `orderMoves`: a non-capturing pawn push onto its
6th/7th rank (`push >= 5`) is now `forcing` (never breadth-pruned) with a priority bump and a +1 ply
depth extension in `negamax`; quiescence also keeps `push >= 5` moves. A king move that lands adjacent
to the push square of one of its own advanced (advance >= 4) passed pawns is treated as `forcing` with
a priority bump (the "king steps in front of its passer" principle), which rescues the quiet `Kf3`/`Kf2`
at interior nodes. Result: the 74...Kf3-only node now scores `Kf3` 9.48 vs `Kf4` 1.74 (Kf4 flagged
unsafe), and the full `decideBotMove` pipeline (SF rank order + measured bands) picks `Kf3` at both
move 72 and move 74. `tests/tactics.ts` gained two regression fixtures for these nodes. Follow-up in
the same session: `selection.ts` `candidateLoss` now trusts SF rank at full `sfPreference` strength in
endgames and returns `max(ownLoss, sfShare · rankLoss)` so a confidently-seen win is never diluted by
the compressed rank→loss curve; and `tactics.ts` suppresses the check style-bonus for non-capturing,
non-promoting checks in pure pawn endings (no non-pawn material), so `72...h2+` now scores 3.74 vs
9.67 for the quiet winning king moves. Regression asserts added in `tests/quality.ts` and
`tests/tactics.ts`.

**Bot Library + explicit builder modes (same session).** Navigation gained a `library` view (`View`
union + `NAV`) between Tournament and Bot builder. `App.tsx` now tracks `builderMode: 'create' |
'edit'`: clicking **Bot builder** in the nav (or the library's "New bot") calls `startNewBot()` → blank
draft + create; clicking a bot card in the library (or a `.saved-bot` in the builder's quick-switch)
calls `selectDraft()` → `builderMode='edit'`. `saveDraft()` only persists an edit when
`botFingerprint(draft)` differs from the stored bot (rating/games/timestamp excluded), and the footer
Save is disabled when nothing changed; "Save as new bot" duplicates instead of overwriting. The
builder's right rail became a scrollable "quick switch" with an "Open bot library" link, and the full,
searchable bot grid scales in the library view. `test-artifacts/library-flow.mjs` (gitignored)
validates grid/search, create-vs-edit and the dirty-guarded save; `tests/arena.mjs` now uses the
library flow for its "saving keeps Elo" check.

**Tournament Phase 1 (same session).** Default per-move budget is now **Time control** (`arena.ts`:
`searchCapMs === 0` → `budget = thinkTimeMs · 0.86`, no fixed clamp), with Fast/Balanced/Thorough still
selectable. This also restores the live Stockfish rank pass in tournaments (it was skipped when the
cap made `sfBudget < 175ms`) and removes the depth-0 greedy fallback that produced the `Bxd6`-style
blunders. The runner warms the `EnginePool` before play (`EnginePool.warm()` + an 8s cap) and surfaces
`warming` / `activeGames` heartbeat text; `ReviewPanel` now handles ←/→/Home/End (tournament **and**
Study Lab review). Human-included events gained **Withdraw** (forfeit remaining games → opponent scores,
via `withdrawHuman`) instead of any "skip/omit"; the pending-game banner is blocking and offers
Withdraw. Arena no longer decrements `reserved` on a failed game (removed an infinite-retry risk).
Decisions: withdrawal = forfeit; multi-session **Resume** is deferred to Phase 2. Regression tests added
to `tests/smoke.ts` (2-player double RR = 2 games, `runJobs` completion, follow-the-clock budget);
Playwright verified 2-bot double RR → DONE 2/2 and the withdrawal path → DONE 3/3.

**Tournament Phase 1b (same session, gauntlet stall).** Reproduced the report: a gauntlet (hero vs one
opponent × 4) makes **4 pairings**; the last two either ran slowly with no progress shown, or a game that
threw vanished (old `catch { failures += 1 }` recorded nothing). Fixes: `PlayOptions.speedScale` — a
**Simulation speed** control (1×/2×/4×, default 1×, `arena.speedScale`) that divides the **real** search
time while the simulated clock still drains the full TC think time (explicit Fast/Balanced/Thorough caps
are unaffected). Runner now wraps each game in a **wall-clock watchdog** and **adjudicates a technical
result** (neutral draw) on a thrown/timed-out game, notifies with the reason, and reports **“N in play ·
M queued”**. Tests: `tests/smoke.ts` asserts `gauntletPairings` length (hero vs 1 × 4 = 4) and the
speed-scaled budget; Playwright verified the gauntlet reaches **DONE · 4 of 4**. (Round-robin / arena
unaffected; the 2-bot double RR is correctly 2 games.)

## Next steps / open items

1. **K+R vs K conversion still circles** (measured with `test-artifacts/endgame-probe.ts`: 2–3 repeated
   positions in 20 plies at depth 9–11). The mop-up term helps but the horizon is short and the opponent
   always finds the best defence. Real fixes are a mobility/box-shrinking term or far deeper search;
   both are out of scope for now. K+P vs K now converts with zero repeated positions.
2. Starter bots still carry `tacticalDepth` 3 / 4 / 2 and game-phase-era breadth numbers; only
   re-analysed bots get a `quality` profile and therefore the band path.
3. `sfFit`'s grid search still fits `{sfPreference, candidateFilter, randomness}` — it should be refit
   over `{qualityFidelity, qualityShift, blunderFidelity, randomness}` now that the sampler is the real
   likelihood model.
4. `tests/layout.mjs` now asserts the three quality sliders exist and that breadth labels keep their ply
   numbers and never mention game phases. The Storage-overflow assertion in that suite fails on this
   machine (987 > 900 px) independently of these changes.
5. Search speed: killer/history ordering is still the next lever for depth (see `engineComparison.md`).
6. ~~Material verdict in the blunder-guard reason~~ — done 2026-12-04: `safety.materialLoss` drives the
   verdict/reason and the selection tier, and the move note names the band the move was played from.
7. Per-move notes could show the drawn band ("top −1.2% win"); `TacticalVariation.quality` already
   carries it — partially done: non-`top` bands are now in the summary note, `top` is still silent.
8. **Watch next:** a real 3+2 gauntlet on the clock at 1× still takes ~5–6 min per game (that is the time
   control working, not a stall). If it feels slow, the levers are Simulation speed and Parallel games, not
   the clock.

## Active decisions

- **Bands are measured, never dialled.** `qualityFidelity`/`qualityShift`/`blunderFidelity` only shape
  the measured mix; they are not free parameters of "strength".
- **`top` is a cluster, not "SF #1".** Exact matches are reported separately as `exactTop`; the cluster
  is what keeps the bot from becoming a Stockfish clone.
- **No profile ⇒ old behaviour.** The legacy selection path is kept verbatim behind `bot.quality`.
- **Assessment may read scores; live play may not.** Only `PostGameAnalyzer` parses centipawns.
- **`blunderGuard` is re-scoped** as "how far into the blunder band the bot may reach", while
  `blunderFidelity` is "how often". Both are persisted and clamped by `normalizeBot`.
- **Renderer picks by index, not by weight value.** `pickWeighted(indices, weights)` — matching by value
  collapsed equal-weight candidates onto the first one (found by `tests/quality.ts`).

## Preferences / conventions observed in this repo

- Comments explain *why* and state the invariant; they never narrate the diff.
- Short, imperative commit subjects, no prefixes (e.g. "Point Stockfish 19 Full copy at unpkg").
- UI copy is chess language; internals stay in `src/lib`.
- Tests assert observable behaviour through exported functions, not internal counters.

- `src/App.tsx` — quality card, three sliders, calibration band comparison, one-pass assessment.
- `tests/quality.ts` — **new** suite; `tests/tactics.ts` and `tests/features2.ts` extended.
