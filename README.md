# Motif Chess Studio

A front-end-only chess application built with React, Vite, Tailwind CSS, chess.js, and Stockfish 19 Lite (single-threaded WASM). Run `npm install` and `npm run dev` for local development; `npm run build` produces a static site in `dist/`.

## Play

- Click a piece and destination, or drag on desktop. Legal moves, promotions, checks, history navigation, board flip, resignation, clipboard **Copy PGN**, and `.pgn` downloads are supported. **Premoves work like Lichess:** during the bot's turn, select one of your pieces and a destination; the move plays automatically if it is still legal on your turn (including a chosen promotion piece), and is silently discarded otherwise. Making a real move, pausing, or starting a new game clears a queued premove.
- **Closest-Rating Random Pairing & Random Color:** Clicking **Random Match** in setup or **Next Random Opponent** after a game assigns a random color (White or Black) and samples an opponent from your bot pool weighted toward your current Elo while blocking immediate rematches and avoiding recent opponents. Both human and bot Elo ratings update after completed games.
- **Collapsible Game Setup:** Setup automatically folds once a game starts or finishes (with a **Setup / Hide** toggle anytime) to reclaim vertical space for live move-time charts and post-game Stockfish analysis without page scrolling.
- **Stockfish 19 Depth 20 Post-Game Analysis:** Clicking **Analyze Game (SF19 · d20)** runs a dedicated post-game UCI evaluation worker (with live ply progress and **Stop** control) while keeping live bots strictly evaluation-blind. It computes White-normalized evaluations, engine best moves, ACPL, Lichess accuracy percentage, and Lichess win-probability error classifications (`Inaccuracy ≥5%`, `Mistake ≥10%`, `Blunder ≥15%`), embedding `[%eval ...]` annotations when copying or downloading PGN.
- **Synchronized Evaluation & Move Time SVG Charts:** Interactive **Advantage** and **Move Times** SVG charts show White/Black advantage swings, error markers (`?!`, `?`, `??`), and per-move time spent; clicking any point or bar jumps the board and scoresheet inspector to that ply.
- Stage 1 accepts base minutes, increment seconds, and a move count `N` or `G`. `G` disables Stage 2. At a side's Nth move, its Stage 1 increment is awarded, then its Stage 2 base time is added. Subsequent moves use the Stage 2 increment. Each side transitions independently.
- Clocks use elapsed wall time, including time spent in background tabs. A side at zero forfeits. Pause/resume suspends both clocks. PGN exports include `TimeControl`, stage headers, `[%clk ...]`, and `[%emt ...]` on moves.
- A matching Polyglot move is chosen by book weight and played without search or human pacing. If a position is absent from the attached book, normal bot play resumes immediately.

## Bot Decision Pipeline & Selective Tactical Search Layer

Stockfish 19 Lite single-threaded WASM is bundled from the `stockfish` npm package (inlined into the single-file build) and run in a Web Worker. When there's time, MultiPV supplies **rank order only** (centipawn and mate scores are never parsed). The candidate filter trims lower-ranked suggestions, but local search can restore checks, captures, promotions, evasions, and promising quiet threats. A slow or unavailable engine does not prevent the bot from calculating its own move.

Before a move is chosen, `src/lib/tactics.ts` runs an interruptible, clock-aware **Selective Tactical Search Layer**:

1. **Candidate ordering and variations:** The bot considers learned motifs and human salience alongside checks, captures, promotions, and threats. It deepens promising variations with selective alpha-beta search, a transposition table and null-move pruning. Packed move generation uses [GigaChess](https://github.com/itshak/gigachess) (MIT); rules, histories, PGNs, and motif learning still use chess.js.
2. **Quiescence and safety:** Captures, promotions, and check evasions continue past the nominal horizon. Known mating losses and large tactical losses are screened out where possible. Incomplete depth passes are not mixed into final comparisons.
3. **Attack awareness (`0-100%`):** Sets how strongly the bot looks for forks, king pressure, and quiet mating threats, and how much it favors a calculated material win over a style preference. The focused mate search only reports a verified mate after checking every legal defense.
4. **Tactical depth (`1-11` plies before quiescence):** A ceiling, not a promise of completing every line to that depth. Defensive awareness and blunder guard are separate settings. Time trouble and complexity limit search depth, width, and node count. Move history shows the searched depth and a line when available.
5. **Breadth curve (Root / ply 4 / ply 8 / Horizon):** Four sliders replace the old single breadth setting, and they describe the *shape of the search tree*, not the phase of the game. Each value sets how many candidate moves survive at its ply. The four anchors sit at plies 1, 4, 8 and 11 of the 1-11 depth skeleton and are rescaled to the depth actually searched (a 5-ply search anchors at plies 1 / 2.2 / 3.8 / 5), with piecewise-linear interpolation between them. A low root value prunes hard before the search opens; a low horizon value keeps branching wide early and only tightens near the last ply, even at an 11-ply depth. Checks, forced evasions, promotions and material-winning captures are never removed by ordinary breadth pruning. Older bots keep their single breadth value on every point of the curve.
6. **3-ply BinProp motifs:** Both learning and live selection judge motifs three plies deep — the player's (or bot's) move, the opponent's reply, and the next move — instead of only the immediate board. Profiling uses the real continuation from the PGN for the played move and best-salience rollouts for alternatives. Live, the motif score is recomputed on the tactical search's principal variation; when search completes fewer than 3 plies or the bot is in time trouble, it falls back to the instinctive 1-ply motif score.

Use **Bot builder > Tune the instincts & tactics > Try a puzzle position** to paste a FEN and see the current unsaved profile's move, variation, and reached depth. The check isolates local tactics and motifs by skipping book moves and Stockfish hints. For puzzles you can try Attack awareness around 85-100% and a 9-11 ply ceiling; keep the settings lower for more fallible opponents.

Thinking time uses clock remaining, moves until the next control, opening/middlegame/endgame phase, checks and forcing moves, recaptures, attacked pieces, king-zone pressure, trouble compression, and log-normal jitter. The pacing slider and per-bot maximum think time shape the result. Search is bounded by a wall-time budget; any remaining allocation is a short deliberate pause, and urgency skips unnecessary waiting.

## PGN Profiling And Books

The builder accepts multiple standard-chess PGNs or, on request, downloads public games. **Lichess** takes a username, a game limit, rated/casual/all and any combination of bullet/blitz/rapid/classical speed checkboxes. **Chess.com** takes a username and a month/year (the public API has no game-count limit; that month's archive is downloaded), with the same rated and speed filters applied to each game's time class. Enter the exact `White`/`Black` player header, choose a random position count, and analyze. For each sampled decision it compares 3-ply motifs after the played move with motifs after up to eight legal alternatives. The resulting preference lift is stored in the bot profile.

This browser implementation ports **30 binary predicates** (material, safety/hanging pieces, mobility, bishop pair, central presence, checks and forking checks, king-zone pressure, holes, infiltration, space, passed pawns, pawn health, development, and more) from the published [BinProp](https://github.com/oripress/BinProp) chess motif libraries. It does not run the original Python/LLM discovery and inference pipeline or claim coverage of all 192 published chess motifs. Unsupported variants/invalid PGNs are skipped.

The integrated book maker writes real sorted, weighted Polyglot `.bin` entries from PGNs, optionally restricted to one player's moves and a maximum ply. Upload individual `.bin` files, import all `.bin` files from a selected folder, download generated books, or attach books from the library to any bot. Castling and en-passant follow the Polyglot encoding/hash rules.

## PGN / FEN Study Lab

A **session** is the PGN or FEN currently loaded. Practice games and Stockfish sample games from that position accumulate in one session list (kept in this browser) instead of starting a new file each run; **Download session (.pgn)** exports them all together. Loading a different position starts a fresh session. Study games are exercises and are **never rated**. Practice against a **Random bot** (closest rating to you, avoiding recent study opponents) or use **Next random bot** — in the lab or from the finished game's panel — to rotate opponents without touching your Play-tab opponent or color choices.


Paste one PGN line or a FEN. The preview board shows exactly where games will start; invalid input and finished positions are rejected with a message. Inputs and settings persist across tab switches and reloads.

- **Side defaults.** For a PGN, *Auto* is the side the PGN **ended on** (the colour that played the last move, so you finish your line and the bot answers). For a FEN, *Auto* is the side **to move**. Both the "You play" and "Stockfish plays" selectors can be overridden.
- **Practice vs a bot.** *Follow my line from move 1* starts from the PGN's first position; the bot plays its side of your line instantly while you stay on it. If you deviate (or the line ends) a banner says so and the bot switches to its normal book/engine play. *Start from the end position* (or any FEN) begins at the loaded position. It uses the Play tab's clock, and exports PGN with `[SetUp]/[FEN]` headers when the start is not the standard position.
- **Stockfish 19 vs bots.** Pick bots, games per bot, Stockfish depth, a move limit, per-move search time, parallel games (1-4 Stockfish workers) and a simulated time control. Games start at the PGN's end position or the FEN, with Stockfish on its default side. Step through each game on the board (with clocks), and download every game as one `.pgn`.

Sample games use **simulated clocks**: each move's think time comes from the human-pacing model and is deducted from the multi-stage clock (increments, stage changes and time forfeits all apply) without real waiting, so a game takes about a minute. Games longer than the move limit are adjudicated drawn.

## Tournament and Elo

**Human entry (Single/Double round robin):** Tick *Include me* to join as your username. Bot-vs-bot games use the simulated time control and run in the background while you play your own game live (with the separate **Your games · Live** clock); the next round only starts once your game in the current round finishes. Every game updates the ratings of both players involved.

**Bot Arena:** A non-scheduled recalibration mode. Bots are paired repeatedly by closest rating (least-played bots first, colours random, no immediate repeat pairings) for a chosen number of games (or until stopped). Every result updates both ratings, so new bots find their level and stale ratings converge — use the Elo leaderboard to watch the pool settle.


Choose bots and a Single (1x) or Double (2x, colours reversed) round robin. Colours are assigned so no bot is more than one game off balance. Standings update after every game: points, W/D/L, and **Sonneborn-Berger** (points of opponents you beat plus half the points of opponents you drew), then wins. Review any finished game, export the tournament as one `.pgn`, pause or stop at any time.

Each bot stores `rating` (start 1500) and `games_played`. After every game both bots are updated with standard Elo (K = 40 for a bot's first 20 games, then 20) and saved to IndexedDB immediately, so ratings survive reloads, builder saves, and are included in JSON backups. Study-Lab games against Stockfish do not affect ratings. The latest tournament (standings and games) is also kept in IndexedDB; it is not part of the JSON backup. Games in progress when the page is closed are discarded.

## Gauntlets, Player Rating, And Bot Usernames

- **Usernames.** Every bot is shown as `mbot_<name>` (for example `mbot_the_positionalist`) in lists, PGN headers, standings, and ratings, so it can never be mistaken for the real person it was modelled on. Your own username is saved in the browser and in backups; it cannot start with `mbot_`.
- **Gauntlet.** In **Tournament**, choose *Gauntlet*, a hero bot and the opponents (2, 4, 6 or 10 games each). The hero plays every selected opponent with colours alternating each round. Every game updates the ratings of both bots, and the hero row is highlighted. The hero's provisional status (K 40 until 20 games) is shown.
- **Your rating.** Full games from **Play a game** are rated against the bot you play, with the same Elo rules (zero-sum; K 40 for the first 20 games). Resigning or losing on time counts as a loss. A game resigned before any move is not rated. **PGN/FEN practice, Study Lab games, puzzles, and tournaments never change your rating.**
- **Motif vs Stockfish slider.** `sfPreference` (0 trusts learned motifs, 100 trusts Stockfish's ranking; 50 is neutral). It weights the motif and Stockfish-rank terms in the tactical scorer.
- **Stockfish fit (Analyze motifs).** After profiling, each sampled position is compared with Stockfish's top 8 lines at depth 10. A grid search over *Motif vs SF*, *SF filter* and *motif randomness* finds the settings whose softmax choice most often assigns high likelihood to the move you actually played (filtered-out moves get only a floor probability). The best fit is written to the sliders, and the card shows top-1, top-3, outside-top-8 and average rank. This is an approximate fit of the bot's scoring rules, not a claim about your strength.
- **Puzzle suite.** 32 verified puzzles from the Lichess puzzle database (CC0; mate-in-one/two, forks, pins, skewers, discovered attacks and back-rank mates, rated 1500–2245). Each puzzle runs the bot's real move pipeline; "solved" means its first move matched the solution. The default is **bot only**, so the suite measures tactics rather than Stockfish. Tick *Include Stockfish ranks* to see engine-assisted results. Results are kept on the bot.
- **Autosave.** In Chromium, link a backup file (*New backup file* or *Use existing backup*). Every bot, rating and profile change is then written to that JSON file about a second later. The file handle is kept in the browser; after a reload the browser may ask you to *Allow autosave* again. The browser library remains the source of truth, so edits made to the file by another program are overwritten on the next save. Other browsers keep using manual download and upload.
- **Backup format.** Backups are now version 2 and include your profile. Version 1 backups still import.

## Calibration

Builder step 05 replays N random positions (default 100) where the target player was to move. For each one it compares the player's actual move, Stockfish 19 at depth 12, and the bot's full pipeline (book, filter, motifs, guard) with the current unsaved settings. It reports bot-player, SF-player and bot-SF agreement, plus how often the player and the bot leave material hanging. It then suggests changes: guard or filter if the bot hangs more than the player, filter/depth/randomness if it is weaker or more engine-like than the player, and more profiling positions if agreement is low. Each position links to Lichess analysis. The report is saved with the bot.

## Browser Storage, Engine Delivery And Backup

The app is a static browser application. It does not need a backend, account, server-side runtime, or remote database, so it can be hosted on GitHub Pages. Chess rules, clocks, bot decision-making, PGN parsing, motif profiling, and book generation run in the browser.

- **IndexedDB** stores bot profiles and their ratings, your player profile, opening-book binaries, the latest tournament snapshot/results, and the linked-backup file handle.
- **localStorage** stores small interface preferences and the active study session. These records are scoped to the current browser profile and site origin.
- **Stockfish 19 Lite** is the default bundled single-threaded WASM worker (about 1.7 MB). In **Data & storage**, a user may explicitly switch to **Stockfish 19 Full**, which fetches the full single-threaded worker and its matching WASM from the version-pinned `stockfish@19.0.1` unpkg package. The WASM download is about 94 MB and is not part of the app bundle. The single-threaded build does not require cross-origin isolation headers, unlike the multi-threaded full build. Switching back to Lite restores the bundled engine. The full build needs a network connection on first use. Each parallel worker loads its own copy of the network; post-game analysis also creates a separate worker. Keep tournament parallelism low on memory-limited devices.
- **Network requests:** PGN fetches occur only when the user explicitly requests games from Lichess or Chess.com. Selecting the Full engine fetches its worker/WASM assets from unpkg. The app does not upload imported PGNs or bot profiles for analysis. If a user opens a generated Lichess analysis link, that selected position's FEN is included in the URL sent to Lichess.

Use **Data & storage > Download backup** to export one JSON file containing the player profile, bot profiles/ratings, and complete base64-encoded `.bin` contents. **Load backup JSON** replaces the current local bot/book library and restores the profile. The latest tournament snapshot (standings and finished games) is stored separately in the same browser's IndexedDB and is not part of this JSON export. The active study session and interface preferences live in localStorage and are not included. Ordinary one-off play games are not kept as a persistent game archive. The engine choice is a browser preference, not part of the backup.

On browsers supporting the File System Access API (typically Chrome/Edge in a secure context), **Save to folder** writes `motif-studio-backup.json` to a chosen directory; **Opening books > Open folder** copies its `.bin` files into IndexedDB. This is a copy, not a watched/live folder connection. Linked autosave writes the same workspace backup format, and the browser may ask for file permission again after a reload. Use a downloaded backup before clearing site data or switching browsers. Other browsers can use ordinary file downloads/uploads.

## Deploying To GitHub Pages

`npm run build` produces a static `dist/` folder: a single `index.html` (Vite, CSS, React and the bundled Stockfish 19 Lite worker/WASM inlined by `vite-plugin-singlefile`) plus `pieces/`, `licenses/` and `stockfish/` copied from `public/`. Asset URLs in the build are relative (`./pieces/wN.svg`), so the site works both from a project subpath such as `https://<user>.github.io/<repo>/` and from a user or custom-domain root. There are no server routes and no client-side router, so no SPA rewrite rule, `404.html` or cross-origin isolation headers are required. `npm run build` followed by `npm run preview` shows the exact files that get published.

`.github/workflows/deploy.yml` builds and publishes the folder with GitHub's Pages actions:

1. Push this repository to GitHub with `main` as the default branch.
2. In **Settings > Pages > Build and deployment**, set **Source** to **GitHub Actions**.
3. Push to `main`, or run **Deploy to GitHub Pages** from the **Actions** tab. The workflow runs `npm ci`, then `npm run build`, adds `dist/.nojekyll`, and deploys `dist/`.

github.io serves the site over HTTPS, which the File System Access API (linked autosave and **Save to folder**) requires. The optional Stockfish 19 Full build still downloads its worker and WASM from unpkg at runtime.

## Verification And Credits

Run `npx tsx tests/smoke.ts` for chess/clock/book/profile/backup/round-robin/Sonneborn-Berger/Elo/game-runner checks, `npx tsx tests/tactics.ts` for puzzle fixtures and clock/cancellation regressions, `npx tsx tests/rating-fit.ts` for gauntlet pairing, full-game Elo, `mbot_` handles, Stockfish-fit recovery, puzzle data and autosave writes, and `npx tsx tests/features2.ts` for premove resolution, the search-ply breadth curve, arena pairing, Lichess/Chess.com filters and 3-ply rollouts. Browser suites (`browser`, `arena`, `layout`, `rating-browser`, `tactics-browser`, `postgame-browser`, `study-session`, `tournament-human`, `chesscom-browser`, `premove`, `drag`) exercise gameplay, study sessions, human/arena tournaments, Chess.com fetching (stubbed) and premoves in Chromium when a local Vite server is available.

- [Stockfish.js](https://github.com/nmrugg/stockfish.js) / GPLv3; the distributed license is in `public/stockfish/Copying.txt`.
- [BinProp](https://github.com/oripress/BinProp) / MIT; motif ideas and names from Ori Press and Alexander Golubev.
- [chess.js](https://github.com/jhlywa/chess.js) / BSD-2-Clause.
- [Lichess cburnett pieces](https://github.com/lichess-org/lila/tree/master/public/piece/cburnett).