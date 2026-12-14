# Tech Context

## Stack

| Layer | Choice |
| --- | --- |
| UI | React 19.2 + TypeScript 5.9 (strict, `noUnusedLocals`), Vite 7, Tailwind 4 via `@tailwindcss/vite`, framer-motion, lucide-react |
| Chess rules / PGN | `chess.js` 1.4 (board, history, SAN, PGN, motifs) |
| Fast move generation | `gigachess` 0.7 + `@echecs/zobrist` (packed board, used only inside the tactical search) |
| Engine | `stockfish` 19.0.1 — bundled single-threaded WASM "Lite"; optional "Full" fetched from version-pinned unpkg |
| Storage | `idb` 8 (bots, books, meta, tournaments, file handles) + localStorage (`motif-studio:*` keys) |
| Build | `vite-plugin-singlefile` → one `dist/index.html` (+ `pieces/`, `licenses/`, `stockfish/`) |

## Commands (Windows, this machine)

`npx` is blocked by the PowerShell execution policy (`npx.ps1 cannot be loaded`). Call the binaries
through Node instead, or use `npm.cmd`:

```powershell
node node_modules/typescript/bin/tsc --noEmit          # typecheck (src + vite.config.ts only)
node node_modules/vite/bin/vite.js build               # production single-file build
node node_modules/vite/bin/vite.js preview --port 4319 # serve dist/ for browser tests
node node_modules/tsx/dist/cli.mjs tests/smoke.ts      # unit suites (one per file)
node node_modules/tsx/dist/cli.mjs tests/defaults.ts   # the shipped first-run library (public/defaults/workspace.json)
node node_modules/tsx/dist/cli.mjs tests/fixtures/make-classic-backup.ts  # regenerate tests/fixtures/classic-backup.json
node test-artifacts/run-browser-check.mjs tests/defaults.mjs tests/drag.mjs # browser suites, batched in one detached process
node test-artifacts/run-tsx-suites.mjs tests/smoke.ts tests/modelv2.ts     # unit suites, batched in one detached process
node node_modules/tsx/dist/cli.mjs tests/quality.ts    # band model + sampler
node node_modules/tsx/dist/cli.mjs tests/material.ts   # option B: material gate + port fidelity
node tests/layout.mjs                                  # Playwright suite (needs a server; TEST_URL env)
```

The browser suites expect `127.0.0.1`; `vite preview` binds `localhost` (IPv6) by default, so pass
`--host 127.0.0.1 --port 4319` and set `TEST_URL=http://127.0.0.1:4319`.
Scratch diagnostics live in the gitignored `test-artifacts/`: `endgame-probe.ts` (repetition/shuffle
counts and root score spreads), `builder-check.mjs` (quality sliders + ply labels), `v2-probe.ts` (trains a
BinProp v2 model against real Stockfish under Node and prints agreement / CV / gate / severity numbers),
`builder-v2.mjs` (Playwright: build, report, save, library), `seed-v2-backup.ts` (writes a workspace backup
with a frozen v2 bot + a legacy bot), `polish-check.mjs` (Playwright: library routing, the v2 book
section, the position inspector on the 28.Qxh5 FEN, and the game review's Copy FEN / `f`) and
`qxb7-check.mjs` + `qxb7-game.pgn` (replays a reported game, locates an inspected FEN and prints the
Stockfish MultiPV table for it), `book-v2-check.ts` (the opening book against a 38×…c5 / 2×…e5 fixture:
which moves the .bin holds, 20 000 `bookMove` draws, and what *Target only* off would add), and
`seed-book-backup.ts` + `book-note-check.mjs` (Playwright: import a backup whose v2 bots carry a
target-only book and a Target-only-off one, then read section 06's `built from PGN / …` line, the amber
mixed-population warning, and the inspector's `Opening book plays here` line for the start position,
after 1. e4 and after 1. d4), `material-check.mjs` (Playwright: the material floor slider and the
three vertical band sliders — `writing-mode: vertical-lr`, defaults 100/80/60 — must reach the pipeline;
the report must go from `Material banding is off` to the four material-error rows on the Rxf2 FEN and
move its play weights when the bands go to 0), `material-debt-check.mjs` (Playwright: the inspector's *Opponent's last
move* box under the board — no debt note with nothing picked, then the knight icon staged ("press Inspect") and re-inspected
on `4k2r/p7/8/8/8/2b5/1P2K3/R7 w - - 0 1`: the note names the pre-capture parity 0.00 and every non-recapture reads
`mat −3.00 p4 · 100.0 % blocked`), `rxc6-check.mjs` + `rxc6-ties.mjs` (the 23.Rxc6 report: a MultiPV-24 depth sweep and
the app's own `go depth 12 movetime M` shapes, then **all 34 legal moves ranked** — `Rxc6` is outside the top 24 at every
depth, 29 moves share its `#-1`, and it sits 33/34 at depth 10 vs 11/34 at depth 12, which is what "tie-break order" means),
`mate-tier-check.mjs` (Playwright on the same FEN: 14 candidates, 9 mated at the default bands with `9 blocked` and
`0.0 %`, then the ply-4 slider to 50 % and 5 of them carrying play weight — the knob, end to end), `win-convert-check.mjs`
(Playwright on `4k2r/p7/8/8/8/2b5/1P2K3/R7 w - - 0 1`: the seeded profile starts with the win bands at 0 and forces
nothing, ply-4 → 100 % makes `bxc3` read `CONVERTED … played 100.0 %` and drops the other moves to 0.0 %, and back to 0 %
restores the ordinary policy; screenshot `win-convert.png`), `kd7-check.mjs` (the bundled Lite engine over UCI with
MultiPV 24: the rank of `16...Kd7` and `Rxb4` at depths 6/8/10/12 — Kd7 is 11/9/11/16, so a depth-12
report cannot contain the move a ~d8 game pass played), and `seed-gnocchipup-backup.ts` +
`reported-fen-check.mjs` (the reported model and FEN: `Rxb4` must read `mat −2.00 p4 · 100.0% blocked`,
`MATERIAL GATED`, 29.3 % → 0.0 %, 0 blunder gated / 7 material blocked).
`mat31-probe.ts` + `short-pv-check.ts` (the `31.Nc6` report: every legal move's material profile at depth 12 — 28 of 29 end
down material — and the stub-PV hole as a number, 0 % kept vs 89.3 % over 2 000 seeded gate draws).
`ra8-probe.ts` (one UCI process, `ucinewgame` for a cold TT: every legal move's rank in a lost position, the app's own
`go depth 12 movetime 2500` shape cold and warm, and a full `decideV2Move` — the `29...Ra8` report: 25 moves all 7–12 pawns
worse than best, Ra8 at #3 / #10 / outside the top 10 depending on the pass) and `ra8-39-probe.ts` (the **39...Ra8** game
report on `2r3k1/5pp1/7P/5b1P/p3PP2/3K4/8/5BR1 b - - 2 39`, same model: the game-shape pool with every candidate's
material profile, 2 000 seeded gate draws per config, and `inspectV2Position` at floors 15 and 30 — material floor 5 blocks
it 2 000/2 000, material floor 0 keeps it every draw and plays it ~1.6 % of the time). `rxb2-33-probe.ts` (the **33...Rxb2**
report on `3r2k1/p1R1B1b1/6p1/5p2/2N5/1r3PP1/1P3P2/5K1R b - - 0 33`: the pool at 2500/1200/600/300 ms, the pricing batch
for the off-list move, and §E — a one-ply `b3b2` reading `gain 100 · gainPly 1` and being *forced* by the win-sight tier,
which is what the game's move note shows: `material −5 · converted +1.00 @p1`). `bot-tuning-check.mjs` (prints the gate
every bot *record* carries from a workspace backup, flags a v2 bot with the material tier off, duplicate names, and says
so when handed a model JSON, which carries no tuning at all). `material-floor-persist-check.ts` (edit → save → reload keeps
the sliders). `botpack-check.mjs` (Playwright: library → **Save all** → the pack holds 16 bots with no `user` / ids but
every Elo, plus the 16 `.bin` books (810 KB); **Load** it back → the conflict dialog lists 16 and names each book,
*Do this for all* + **Replace** keeps the library at 16 and reuses all 17 books, then **Duplicate** doubles it to 32 with
`Spear6000 (2)` at ELO 1641 and not one extra `.bin`, and the copy's builder reads `Attached: Spear6000 · opening`;
screenshot `botpack-dialog.png`). `backup-books-check.mjs` (Playwright: upload a one-entry `.bin` the seed does not ship →
**Download backup** holds all 18 books byte-identical, the unattached one included → wipe the origin with CDP
`Storage.clearDataForOrigin` → the reload shows the 17 shipped books and no probe (the wipe was real, and the app
re-seeds) → **Load backup JSON** restores all 18 with identical bytes).





Git is not on PATH; the usable binary is
`C:\Users\Brennen Chua\AppData\Local\hermes\tools\git-2.53.0+3-win32-x64\cmd\git.exe`.
The user normally drives the same repository through **GitHub Desktop**: the agreed split is
**Cline commits, the user pushes** (the Pages deploy runs from `main`), so commit when asked and never
push unless asked explicitly.
Playwright output goes to `test-artifacts/` (gitignored).

## Test matrix

- `tests/repairs.mjs` checks OAuth cancellation during play, a stale engine reply, two-tab profile
  updates, a failed restore and failed startup with a readable handle store.
- `tests/timeout.ts` checks asymmetric material, both colours, bishop complexes and an arena PGN draw.
- The shared `routeBuild(page)` helper in `tests/boot.mjs` supports `TEST_BUILD` for the repairs,
  defaults, Lichess, human tournament, post-game and arena browser suites. Run these with Node.

- `node node_modules/tsx/dist/cli.mjs tests/lichess.ts` covers request filters, failed reviews,
  duplicate IDs, player-only M/L tagging and JSON round trips without credentials.
- `node tests/lichess-browser.mjs` uses Playwright with mocked OAuth and NDJSON plus the real
  Lite worker. It checks depth-only UCI commands, both analysis paths, failed writes, independent
  timestamps for rating selections, repeat pulls, reload, the chart filter, responsive
  widths, remembered sign-in, cross-tab disconnect and clearing an expired token. For a serverless run, build with
  `node node_modules/vite/bin/vite.js build --outDir test-artifacts/lichess-build` and set
  `$env:TEST_BUILD='test-artifacts/lichess-build'` in PowerShell. Leave `TEST_URL` unset.
  Real OAuth requires HTTPS or localhost and returns to the app's current pathname.

- `tests/defaults.ts` — the shipped first-run library: `public/defaults/workspace.json` through
  `defaultWorkspaceFromJson` (16 bots, 17 books, unique ids, every `bookId` resolving, every v2 model surviving
  `normalizeBot`), the default `player` profile stored in the file, all 16 books answering 1.e4 via `bookOptions`,
  an export→import round trip that keeps every rating / game count / book link / model, and a dangling book link
  being rejected.
- `tests/defaults.mjs` — Playwright, fresh origin against the built bundle: the seeded counts and `player 1500 · 0`
  profile in Data & storage, the opponent list / ladder / library / book list matching the seed, a real reply from a
  seeded bot (`Clock … / book`), the export keeping all 16 Elo, and a reload that does not seed twice.

- `tests/botpack.ts` — the library's own file (*Save all bots* / *Load bots*): the pack carries no `user` and no ids but
  does carry every rating, game count, play style, frozen model **and the opening book each bot opens with** (base64, one
  copy per book, re-measured counts); a round trip into an empty library brings the bot *and* the book; a second load
  reuses the same `.bin` by content; a different book with the same name becomes `Name (2)`; the three conflict answers
  (ignore writes nothing; replace keeps `id`/`createdAt` and takes the file's book, or keeps the attached one when the
  file has none; duplicate is `Name (2)` sharing the imported book); two identically named bots in one file renamed on
  their own; the handle-window rename (`botUsername` cuts at 20 characters); a shared bot file, a bare model and a whole
  backup (whose `bookId` becomes the file's `book` link) read through the same entry point; every refusal (not a bot
  file, no bots, newer version, no name, an unreadable model named); a corrupt `.bin` costing only the book, with a
  warning; and the clamps a hand-edited entry hits.
- `tests/smoke.ts` — chess/clock/book/profile/backup/round-robin/Sonneborn-Berger/Elo/game runner.
- `tests/quality.ts` — Lichess band thresholds vs `classifyWinDrop`, mover-POV win%, Dirichlet
  smoothing, monotone rank curve, band-mixture invariants, a 4,000-draw sampler check, profile
  persistence/clamping, and the endgame static eval.
- `tests/modelv2.ts` — the BinProp v2 policy, engine-free: the 288-column layout (36 motifs), phase axis on the
  4/2/1 scale, sparse rows (phase mirroring, progress, out-of-MPV, trajectory "not listed"), the win%
  scale, blindness shrinkage/rates/context/calibrated keeps, the gate's invariants (best kept, leak,
  discovered never passes), sampling + seeded simulation, training-vs-honest views, legacy short weight
  vectors, λ-vector slopes, synthetic learning (phase sign flip, motif preference), game-grouped folds +
  3-fold λ tuning + CV, the full `fitV2Model` report, **the coverage ladder** (`coverageOf` on hand-built
  distributions, the exact boundary, ties, a hero outside the pool; `coverage(1) === inPool`, the monotone
  chain and the set widths in a real fit; `playedAgreement` over seeded draws; `heldOutAgreementRows`
  matching the report to 1e-12), **the two-word motif mask** (bit 31, bit 32 in word 1, hidden motifs on
  word 1) and **the six ported predicates** pinned on and off, `decideBotMove` on the v2 path with a fake engine
  (gate removes the losing move, deterministic replay, engine failure falls back), `normalizeBot`
  persistence (round-trip, truncated vector rejected → legacy policy), and the **position inspector**
  (play weights are a distribution over survivors, `w · x` splits exactly across families, a below-floor
  move is gated with weight 0, pills are signed with hidden motifs flagged, temperature tracks the
  randomness slider). It also pins the **material banding** and the **capture debt**: `captureValue`, the hole
  (`…Bxc3` leaves the root a piece down, so a line that never recaptures had `deficit 0`), the fix (debt 300 → `base 0`,
  the shuffle `deficit 300` at band 4), the no-op cases, a bot-level `decideBotMove` run whose history is the capture, and
  an inspector run with and without `materialDebt`. The **mate tier** is pinned too, and it is banded by distance: the
  `2n − 1` ply mapping (1→4, 3→8, 5→12, `#-20` clamps to 12), `bandLeak` 0 / 0.2 / 0.4, seeded 0 / 20 / 40 % rates,
  a winning mate untouched, all-mated stand-down, a discovered mated line gated, the strictest of mate/material binding
  both ways, a `decideBotMove` note reading `mate −1` (not a floor removal), the inspector row (`mateBand`,
  `surviveChance`) and `gateConfigFor` carrying the bands with the material floor at 0. **Win conversion** is pinned the
  same way: the `gain`/`gainPly` mirror (a rook won at ply 1; a gain given back is not a win), `winTargetOf` (best winner,
  mate in 3 → ply 5 → band 8, a gated winner cannot be forced), seeded seen-rates (100/95/90 → 1.00/0.95/0.90), the
  always-consumed draw, a `decideBotMove` run that forces `bxc3` at randomness 100 (note `converted +3.00 @p1`) and does
  nothing with the bands at 0, the inspector row/summary/note, and `normalizeBot` keeping a legacy profile OFF while
  `NEW_V2_WIN_SEEN` is what a new bot starts with.
  **Unread material lines** are pinned too: on the reported `31.Nc6` FEN the real line (`Nc6 Qxc6 Rd2`) is a ply-4 error
  kept in 0 of 2 000 seeded gate draws, while a one-ply stub is `short: true` and kept in > 85 % of them (the hole, as a
  number); `analyseCandidates` re-prices a stub in its **own** `searchmoves` batch (one extra call, no duplicated candidate,
  `cp`/`rank` untouched, and nothing at all without `minPv`); and the inspector rows for a short line
  (`materialShort`, the chip, the note) and for a candidate with no line at all (`materialUnread`) are asserted.
  **The played-move pin** is pinned as well: a move that is already in the pool is flagged `played` with a note naming
  its rank, a move that is *not* reaches `inspectV2Position` as an extra row (`rank: 0`, `played: true`, priced through
  `searchmoves`, loss base unchanged, note saying the pass does not rank it), and no pin adds nothing.




- `tests/tactics.ts` — mate fixtures, fork recognition, quiet-position depth, tight-breadth mate
  regression, long-clock depth (11 s vs 2.6 s at breadth 50), clock limits and cancellation.
- `tests/material.ts` — option B: port fidelity (perft 1-3 vs chess.js, identical scores, determinism),
  breadth mapping (100 = Infinity / no pruning, monotone widths, 12-ply ceiling), the clock-derived budget
  (a 53 s slice completes 12/12 plies, `GATE_SAFETY_MS` is the only absolute ceiling, a 3+2 slice and
  option A's 12 s cap are unchanged), nonsense gating (Qc2 gated, material-neutral Rf4 kept),
  attack/defense thresholds, Stockfish exemption, mate-in-one, cancellation, and the legacy → A /
  new → B migration plus the `maxThinkSeconds` pacing cap (default 1200, clamped 1–3600), and the
  endgame-conversion regressions: the reported `mbot_hikaru_v2` threefold draw now mates with zero
  repeated positions, K+R vs K ranks by the static plan, the `Rh2…Rh1` shuttle is penalised, and
  `repetitionPenalty` is unit-tested.
- `tests/features2.ts` — premove resolution, **the lenient premove destination generator**
  (`premoveDests`: recapture onto an own piece, pawn recapture, pinned knight, a blocked push still
  refused, the king on its strict list, castling, promotions, unique destinations, the opponent's
  pieces offering nothing, and queued→fired `Qxd4+`), **`yieldToUi` with `globalThis.setTimeout` replaced by a
  thrower** (it must still resolve, asynchronously and in order — a timer there is what stalled every long loop
  in a hidden tab), **search-ply breadth curve**, **long-clock search
  budget** (11 s buys a bigger `maxNodes` and a deeper plan; a 200 ms cap is unchanged), arena pairing,
  Lichess/Chess.com API filters, 3-ply rollouts, legacy bot migration.
- `tests/pgn-fetch.ts` — the Lichess download contract with a stubbed `fetch`: a chunked PGN body is
  reassembled in order and `onProgress` reports `[1, 2]` as it lands; aborting rejects with
  `Fetch stopped.`; `createLichessQueue` never runs two tasks at once and spaces them by the gap;
  `penalise()` delays the next task; a 429 with no retries left reports the rate-limit copy; and
  (last, because it cools the shared queue for a minute) a `Retry-After: 1` retry returns the games.
- `tests/rating-fit.ts`, `tests/matchmaking-analysis.ts` — Elo, SF-fit recovery, puzzle data,
  autosave writes, matchmaking spread, post-game accuracy math.
- Browser suites (`browser`, `arena`, `layout`, `rating-browser`, `tactics-browser`,
  `postgame-browser`, `study-session`, `tournament-human`, `chesscom-browser`, `mass-builder`, `mobile-play`,
  `mobile-review`, `premove`, `drag`)
  need `vite` dev/preview on `127.0.0.1:5173` (override with `TEST_URL`). `mobile-play` needs a touch context
  (`newContext({ hasTouch: true, isMobile: true })`) and dispatches `Input.dispatchTouchEvent` over CDP: the mouse
  paths in Playwright never exercise the finger drag. `mobile-review` uses the same touch context and is the one
  suite that checks a *layout invariant* rather than a pixel result: it records `.chess-board`'s bounding box,
  drives every stepping control (the four arrows under the board, a scoresheet chip, a chart bar, a report
  scroll) and asserts the box is identical and `window.scrollY`/`documentTop` never moved — the page must not be
  scrollable at all, because the report panel is the only scroll pane. `mass-builder` fakes a hidden tab by
  `Object.defineProperty(document, 'visibilityState', …)` + a `visibilitychange` event, since Playwright cannot
  really background a page.

## Environment constraints

- **Browser-only.** No Node APIs at runtime; no cross-origin isolation headers (single-threaded
  Stockfish). File System Access features are Chromium-only and degrade to downloads elsewhere.
- **Single-file build.** Anything bundled ships inside `index.html` (~3.6 MB), so large assets must
  stay out of the bundle (the Full engine is fetched at runtime instead).
- **Timing matters.** Bot search is bounded by wall-clock budgets and must abort cleanly
  (`shouldAbort`, `LIMIT` sentinels) because it runs inside the player's clock.
- **Persisted data outlives code.** Tuning and backup shapes must stay backward compatible through
  `normalizeBot` / `importWorkspace` (version 1 and 2 backups both import).
- **No dependencies beyond the listed ones.** Prefer plain TypeScript in `src/lib` over new packages.
