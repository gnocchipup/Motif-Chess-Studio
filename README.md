# Motif Chess Studio

A front-end-only chess application built with React, Vite, Tailwind CSS, chess.js, and Stockfish 19 Lite (single-threaded WASM). Run `npm install` and `npm run dev` for local development; `npm run build` produces a static site in `dist/`.

## Navigation

Move the pointer to the top center, or tap there, to open the glass menu. Its five icons lead to **Play**, **Train**, **Bots**, **Lichess Stats** and **Data & storage**. Hover over Train or Bots to see their pages, or tap the icon. The menu and its small handle fade away when idle. The same spot still opens it.

With a keyboard, Tab to **Menu**, press Enter, then Tab through the icons. Press Enter to open a group or select a page. Escape closes the menu. The Motif logo at the upper left returns to Play. The page title stays beside it.

## Position Motif DB

Open **Train → Position Motif DB** to browse saved positions. On desktop, use the filters on the left and select a match below the board. **Reveal solution** shows the suggested line and motif explanations on the right. **Practice in Study** opens the position in **PGN / FEN study** with the side to move selected. Return to the database to continue browsing the same results.

Open **Data & storage → Position Motif DB → Harvest PGN** and paste a game or choose a multi-game PGN with headers separating the games. Lichess `[%eval]` comments help shortlist mistakes. Stockfish checks the candidate moves and can scan positions with missing scores. By default the player must start at −1.00 pawns or better, lose at least one pawn of evaluation and give up at least five percentage points of winning chances. All three limits are adjustable.

The database stores the position **before** the error. Each distinct board, side to move, castling rights and en passant target gets one record. Leaving the page stops a harvest. Reimport the file to skip completed positions. From **Game analysis**, save an explained move or all qualifying moves without another engine search. **Find similar** matches primary motifs and material balance, with extra weight for matching emergent motifs.

Studio's JSON backup excludes the position database. Under **Data & storage → Position Motif DB → Manage database**, use **Export SQLite** to save a copy. **Merge from SQLite** adds positions to the current collection. **Replace from SQLite** replaces the collection.

The database worker reads 12 results per page and fetches the selected exercise separately. **Export .fen** includes every match across all pages. Harvesting saves batches of ten to IndexedDB and flushes the remainder on completion or Stop. Periodic SQLite snapshots consolidate these batches. Keep the tab open until saving finishes. SQLite runs in memory, so loading, replacing and exporting large collections still require enough browser memory and disk space.

Run `node --import tsx tests/positions-scale.ts` to check pagination, filtering, stable shuffling and FEN export against 100,000 synthetic records. These records test storage and contain artificial chess annotations. To test a built app with a large import, supply a count and an unused output path to that script, then run `node tests/positions-browser.mjs` with `TEST_BUILD=dist`, `SCALE_DB` set to the generated file and `SCALE_COUNT` set to the same count.

## Visualization puzzles

On desktop, switching between **Play a game** and **Tactics** keeps the board centered at the same size and position. Puzzle settings, instructions and ratings are on the left. The move list, answer field and hints are on the right.

Choose **Train → Tactics** to solve puzzles from a frozen board. Each plies-back setting has a separate local rating starting at 1500. A wrong move or reveal counts as one local loss. You can retry without another rating change.

Guests receive anonymous Lichess puzzles. Connect through **Lichess Stats** to use your personal queue. If you connected before puzzle permissions were added, disconnect and reconnect once. Completed lines are submitted as **unrated** wins or losses on Lichess. Reveals and skips are never submitted, so Lichess may serve the same puzzle again.

## Lichess Stats

Open Motif over HTTPS or localhost and choose **Lichess Stats → Connect Lichess**. By default, the connection lasts for this tab. On a private device, select **Remember this device** to save your Lichess access token in this browser across visits. Uncheck it to keep access in the current tab only, or choose **Disconnect** to remove the connection and request revocation.

Finish any active game before the sign-in redirect. Choose Rated, Casual, or both and click **Pull games**. The first pull checks the latest 100 matching games per time control (blitz, rapid and classical). Selecting both combines them within each 100-game limit.

After a batch finishes, Motif remembers its newest game for that account, time control and rating selection. Later pulls check for new games, up to 100 per time control. Pull regularly to avoid gaps if you play more than 100 games between imports. Switching rating selections can retrieve previously unseen games.

Motif saves game IDs, dates, time controls, rated status and counts per Lichess account in the local profile and workspace JSON. Backups exclude Lichess credentials even when you remember the device. Disconnecting keeps your imported history. Each completed game is saved immediately. Repeat pulls skip every saved ID, even if Lichess adds analysis later. Stay on this screen while importing. Stop keeps completed games.

The graph counts your blunders by local date. Motif uses Lichess judgments when present. For games without analysis, the selected Stockfish 19 build (Lite or Full) reviews the game at depth 20 using Motif's post-game blunder classifier. Large pulls can take hours. Both paths use the same [blunder tags](#blunder-tags) as Play and Game Analysis. The time control menu filters saved history. Rated and Casual control the next import.

## Blunder tags

Play review, Lichess Stats and Game Analysis compare two Stockfish lines starting from the position before a blunder. One starts with the best move and the other with the move played. Each first move counts as ply 1. Motif asks Stockfish to continue short lines up to ply 12 (six moves per side) or the end of the game.

- **M (missed win)** means the best line gains at least a pawn and the played line finishes with less of a gain. Missing a forced mate within the same window also counts.
- **L (material loss)** means the played line leaves the mover down material or allows forced mate within the window. If the mover is down material at ply 12, Motif checks one more move per side for recovery. Those two plies can reduce or clear the loss. They cannot trigger a new tag or increase the amount lost.

If the best line can recover the opponent's last capture, Motif measures both lines against the balance before that capture. Skipping an available equal recapture can therefore earn **L**. A single blunder can earn both tags or neither, so the tag counts need not add up to the blunder total.

## Play

On desktop, choose your opponent, color and clock on the left. The board stays centered through play and review. Roughly two fifths of the center column is reserved for the board controls and graphs. **Move Times** starts with the first move. **Advantage** fills in as post-game analysis runs.

The clocks sit next to the board, above and below the move list. The active clock lights up. The moves scroll independently, so the clocks stay in place. Use the arrows above the moves or select a move or chart point to inspect a position. After the game, the score and result appear below the last move.

If a clock runs out, Motif checks the opponent's mating material in both live and simulated games. A bare king, for example, earns a draw on time. This check considers both players' pieces and bishop square colours. It cannot detect every draw caused by locked pieces.

- Click a piece and destination, or drag it — with a mouse **or a finger**. A finger drag lifts the piece under your thumb, marks the square it is hovering and drops it where you let go; a plain tap still selects, exactly like a click. Legal moves, promotions, checks, history navigation, board flip, resignation, clipboard **Copy PGN**, and `.pgn` downloads are supported. **Premoves work like Lichess:** during the bot's turn, select one of your pieces and a destination and the move plays automatically if it is still legal on your turn (including a chosen promotion piece). A premove is queued *optimistically* and checked only when it fires, so the squares offered are the ones that could become legal: a recapture onto the square your own piece stands on (`…Qxd4`, `Qxd4`), a pawn recapture (`…Bxe5`, `dxe5`), or a piece that is currently pinned. If the bot's reply makes the premove illegal it is dropped silently, exactly as Lichess does — but a pawn push into a square that is still occupied is never offered, because that is not a chess move even after the reply. A second premove replaces the first, and a premove can be withdrawn: pick any piece and send it somewhere it cannot reach (or drop it off the board). Making a real move, pausing, or starting a new game clears a queued premove.
- **The phone game screen.** At 870 px wide or less, starting a game hides the setup and full move list. The board sits between the two players and clocks. The horizontal scoresheet keeps the latest move in view. Tap an earlier move to review that position or the newest one to return to live play. Pause and Resign stay below the board.
- **The phone game review.** When the game ends on a phone the same band stays at the top — the two player lines, the board, the board footer, the scoresheet, and now **←/→ arrows at the lower right** (first, back, forward, latest, plus the move you are looking at) — and the report scrolls in a panel underneath: accuracy and ACPL, the charts, the move list and the PGN actions. That is Lichess' shape, and it exists for one reason: **the board never moves while you replay a game.** Stepping with the arrows, tapping a scoresheet chip, clicking a move cell or a bar in the time chart scrolls only that report panel — the page itself has nothing to scroll — so the board stays exactly where it is. (A short viewport, such as a landscape phone, keeps the ordinary scrolling layout instead.)
- **A piece on the board.** Every move — yours, a book move or the bot's — makes a short synthesised knock, heavier for a capture and doubled for castling. The speaker button in the board footer mutes it, and that choice is remembered.
- **Closest-Rating Random Pairing & Random Color:** Clicking **Random Match** in setup or **Next Random Opponent** after a game assigns a random color (White or Black) and samples an opponent from your bot pool weighted toward your current Elo while blocking immediate rematches and avoiding recent opponents. Both human and bot Elo ratings update after completed games.
- **Game setup** folds when play starts. Use **Setup** to reopen it or **Hide** to collapse it. After a game, the left panel offers another opponent, a rematch and Stockfish analysis.
- **Stockfish 19 Depth 20 Post-Game Analysis:** Clicking **Analyze Game (SF19 · d20)** runs a dedicated post-game UCI evaluation worker (with live ply progress and **Stop** control); live bots use Stockfish only for rank order and move grading, never for style. It computes White-normalized evaluations, engine best moves, ACPL, Lichess accuracy percentage, and Lichess win-probability error classifications (`Inaccuracy ≥5%`, `Mistake ≥10%`, `Blunder ≥15%`), embedding `[%eval ...]` annotations when copying or downloading PGN. Blunders can also carry [M and L tags](#blunder-tags).
- **Synchronized Evaluation & Move Time SVG Charts:** Interactive **Advantage** and **Move Times** SVG charts show White/Black advantage swings and error markers (`?!`, `?`, `??`). **Move Times draws both clocks at once:** a bar is what that move spent, and the two overlaid lines are the time each side had **left** after it — White's line above the axis, Black's below, on one shared scale, so you can see who was thinking and who was running out of time in the same picture. Clicking any point or bar jumps the board and scoresheet inspector to that ply, and the readout names both numbers (`5. O-O · 0.0s · 10:23 left`).
- Stage 1 accepts base minutes, increment seconds, and a move count `N` or `G`. `G` disables Stage 2. At a side's Nth move, its Stage 1 increment is awarded, then its Stage 2 base time is added. Subsequent moves use the Stage 2 increment. Each side transitions independently.
- Clocks use elapsed wall time, including time spent in background tabs. A side at zero forfeits. Pause/resume suspends both clocks. PGN exports include `TimeControl`, stage headers, `[%clk ...]`, and `[%emt ...]` on moves.
- A matching Polyglot move is chosen by book weight and played without search or human pacing. If a position is absent from the attached book, normal bot play resumes immediately.

## Bot Decision Pipeline & Selective Tactical Search Layer

Stockfish 19 Lite single-threaded WASM is bundled from the `stockfish` npm package (inlined into the single-file build) and run in a Web Worker. When there's time, a MultiPV pass supplies both the **rank order and the scores** for the candidate list. The scores are graded against the same Lichess win% curve the player profile was measured with, so a move's cost is *measured* instead of inferred from a global rank→loss average; they also tell the search which candidates are already lost and can be skipped, and they never decide style (bands, motifs and salience still choose inside a band). The candidate filter trims lower-ranked suggestions, but local search can restore checks, captures, promotions, evasions, promising quiet threats and the escape moves that answer a threat. A slow or unavailable engine does not prevent the bot from calculating its own move — it falls back to the measured rank curve exactly as before.

Before a move is chosen, `src/lib/tactics.ts` runs an interruptible, clock-aware **Selective Tactical Search Layer**:

1. **Candidate ordering and variations:** The bot considers learned motifs and human salience alongside checks, captures, promotions, and threats. It deepens promising variations with selective alpha-beta search, a transposition table and null-move pruning. Packed move generation uses [GigaChess](https://github.com/itshak/gigachess) (MIT); rules, histories, PGNs, and motif learning still use chess.js.
2. **Quiescence and safety:** Captures, promotions, and check evasions continue past the nominal horizon. Known mating losses and large tactical losses are screened out where possible. Incomplete depth passes are not mixed into final comparisons.
3. **Attack awareness (`0-100%`):** Sets how strongly the bot looks for forks, king pressure, and quiet mating threats, and how much it favors a calculated material win over a style preference. The focused mate search only reports a verified mate after checking every legal defense.
4. **Tactical depth (`1-11` plies before quiescence):** A ceiling, not a promise of completing every line to that depth. Defensive awareness and blunder guard are separate settings. Time trouble and complexity limit search depth, width, and node count. The clock sets the budget, so a long time control really does buy depth: a deep bot's move is bounded by its think time (a **20-minute pacing ceiling** by default, so the clock decides) split between the scored Stockfish pass (at most a quarter of the move) and this search, not by a fixed 5 s cap, and the node budget follows that time instead of stopping at a fixed ceiling. This search itself stops at 12 s (`LONG_SEARCH_MS`); option B below has no such constant and keeps deepening until the configured ply or the pacing slice runs out. Move history shows the searched depth and a line when available.
5. **Breadth curve (Root / ply 4 / ply 8 / Horizon):** Four sliders replace the old single breadth setting, and they describe the *shape of the search tree*, not the phase of the game. Each value sets how many candidate moves survive at its ply, in real reply counts: the interior range is **2 to 14** (50 is eight replies) and the root **4 to 20**. The four anchors sit at plies 1, 4, 8 and 11 of the 1-11 depth skeleton and are rescaled to the depth actually searched (a 5-ply search anchors at plies 1 / 2.2 / 3.8 / 5), with piecewise-linear interpolation between them. Width and depth share one budget: when the requested width does not fit the node budget the search gives up a ply instead of spreading itself thin, and the move note reports the realised shape (`d7 × ~10 (cap 10)`). Checks, forced evasions, promotions, material-winning captures and up to three escapes from a threat are never removed by ordinary breadth pruning. Older bots keep their single breadth value on every point of the curve.
6. **3-ply BinProp motifs:** Both learning and live selection judge motifs three plies deep — the player's (or bot's) move, the opponent's reply, and the next move — instead of only the immediate board. Profiling uses the real continuation from the PGN for the played move and best-salience rollouts for alternatives. Live, the motif score is recomputed on the tactical search's principal variation; when search completes fewer than 3 plies or the bot is in time trouble, it falls back to the instinctive 1-ply motif score.
7. **Move quality (Lichess win%).** Analysis also measures how much win chance each sampled move gave up against Stockfish's best line, using the same Lichess win-probability curve as the post-game report. Moves fall into five bands: *Top Stockfish* (within 0.8% win of the best line, a cluster that usually holds several moves), *within −5%*, *within −10%*, *within −15%*, and *worse than −15%* (blunders). The measured mix is saved on the bot together with the average win% cost of each Stockfish rank, and it is what the bot draws from when it moves: it picks a band first, then lets motifs, salience and progress inside that band decide the move. At play time the engine's own MultiPV scores grade each candidate with the *same* curve (so the cost is measured, not inferred), while style stays blind: bands, motifs and salience choose the move, and a bot with no engine available falls back to the measured rank curve.

Use **Bot builder > Tune the instincts & tactics > Try a puzzle position** to paste a FEN and see the current unsaved profile's move, variation, and reached depth. The check isolates local tactics and motifs by skipping book moves and Stockfish hints. For puzzles you can try Attack awareness around 85-100% and a 9-11 ply ceiling; keep the settings lower for more fallible opponents.

Thinking time uses clock remaining, moves until the next control, opening/middlegame/endgame phase, checks and forcing moves, recaptures, attacked pieces, king-zone pressure, trouble compression, and log-normal jitter. The pacing slider and per-bot maximum think time shape the result. Search is bounded by a wall-time budget; any remaining allocation is a short deliberate pause, and urgency skips unnecessary waiting.

### Two tactical engines (Bot builder > Tune the instincts & tactics)

The tactical layer is selectable per bot and stored in the profile, so it survives backup/restore. Every profile saved before the switch existed keeps **A**, so loading an old bot never changes how it plays.

- **A · Selective search** — the layer described above (`src/lib/tactics.ts`): alpha-beta with quiescence, null-move pruning, a transposition table and a verified mate proof, with a 1–11 ply ceiling.
- **B · Material gate** — `src/lib/materialGate.ts` runs a fast material-only 0x88 search (a TypeScript port of [Chess-Analysis-Lite](https://github.com/gnocchipup/Chess-Analysis-Lite)'s `engine.js`, same author, zero dependencies) over the candidate moves. For each candidate it asks one question: *after this move, with best play to N plies, what does material look like?* The answer is compared with the material parity the bot is standing in, and a move that gives up material is discarded before the band sampler ever sees it. This is the strict nonsense filter — a move that hangs a piece, walks into a fork or steps in front of a mate never gets played — and **the configured ply is its ceiling, not a wall-clock constant**: on a slow control it keeps deepening until it has searched the twelve plies you asked for (bounded by the pacing slice the clock hands it, with a 120 s safety net), while a 3+2 move still answers in a fraction of a second. A move note reads like `material d9/12 × ~10 / 41 moves gated / avoided Qc2: loses 9.00 material after Qxc2`.

B's two awareness sliders act on that material verdict, deliberately asymmetrically:

- **Defensive awareness** is the bot's tolerance for its own losses: a move whose searched material outcome is worse than `0.5 + (1 − defense) · 4` pawns is discarded. 100 refuses even a pawn; 0 will hand over a queen. That is how a bot reproduces a player who makes the same tactical mistakes.
- **Attack awareness** is how hard it punishes *your* mistakes. At **70%+** it also discards a move that leaves a decisive material win on the board (the best outcome ≥ 1.5 pawns better, and the miss past `1.5 + (1 − attack) · 2` pawns). Below 70% that is only a preference, so a material-only verdict can never throw away a good positional move.

**The Stockfish first choice is never gated** (nor a mate in one): a legitimate sacrifice can look materially losing for several plies, and the engine pass already knows it is the best move. That exemption is what lets a real piece sacrifice keep being played.

B's breadth sliders keep their names and anchors (root / ply 4 / ply 8 / horizon, rescaled to the configured 1–12 depth) but treat **100 as "no pruning at all"** — the setting where the gate's verdict is exactly the unmodified material engine's, at the cost of possibly not finishing inside the clock. Lower values cap how many children each ply keeps (2–14) and how many candidate moves enter the gate (4–20). The move note always reports the depth it *reached*, never the configured ceiling.

**Honest limitation:** a material-only gate cannot see a positional refutation. In the 2026-12-04 gauntlet position `28.Rf4??` is refuted by `…Qd5`, which the material engine rates at material parity through six plies, so option B keeps that move while option A's selective search rejects it. Pick B for a fast "never hangs anything" opponent, A when positional punishment matters more than speed.

**Conversion.** In a dead-won endgame every move is materially equal, so material alone cannot rank them. B therefore ranks the survivors by the **plan**: the material score plus the phase-scaled static evaluation option A uses at its leaves (passer advancement, king centralisation, enemy-king edge distance, mop-up), bounded to ±1.5 pawns and weighted down to 0.3 when material already separates the moves. Three guards back it up: a move the gate *proved* mates is the only kind eligible while one exists; returning to a position that already occurred costs 1.2 pawns of rank; and reaching a position that has occurred twice costs at least a whole piece's worth while the bot is winning (a draw is never "progress" from a winning position). The gate verdicts themselves stay material-only — a plan score can never resurrect a material blunder. Regression: the 2026-12-03 `mbot_hikaru_v2` vs `mbot_fh2411` game, which shuffled `93.Rb7 … 100.Rg7+` into a threefold draw from R+3P against a bare king, now mates in nine plies with no repeated position.

## Bot Builder v2 — the learned move model

The original builder asks *"which named motifs does this player like?"* and then lets a tactical search decide what is
playable. **Bot Builder v2** (a separate screen, `src/lib/modelV2/`) asks a different question: *"given Stockfish's ranked
list of moves, which one would this player actually pick, and how often do they pick badly?"*

It is a deliberate change of philosophy. The old pipeline kept live play evaluation-blind ("scores grade, style stays
blind"); the v2 model **reads the engine's scores as its input**. What keeps that honest is not blindness but
**measurement**:

- the model is fitted on the player's own games and scored on **games it never trained on**;
- every feature it uses is reproducible at play time (no "the player played this" hint);
- the realism gate is *measured* against the player's own error rate instead of dialled by hand.

**Building one.** Load PGNs (upload or Lichess/Chess.com download), choose the sample population, then set **Skip moves**
(default 12) and a position count. The first *Skip moves* full moves are never sampled — the opening book plays them, so
they are not decisions. Choose which **preferences** to learn (engine evaluation is always in; search trajectory,
move-type priors, motifs after the move, motifs at the **end of the engine's line**, phase-dependent slopes, mate
progress), and whether to **tune the motif λ by 3-fold CV**. Press **Build model v2**.

**What happens per position.** One Stockfish MultiPV pass (depth 12, top 10 lines) records each line's score, its whole
principal variation, and — for depths 1 to 11 — where the move stood when the search was still shallow (its
"obviousness"). Up to four further promising legal moves are discovered and priced with a batched `searchmoves` call, and
the player's own move is always priced too, even when it fell outside the top 10. Then two BinProp snapshots are taken
for every candidate: the motifs right after the move, and the motifs at the end of the engine's line. A motif that is off
after the move but on at the end of the line is a **hidden** motif — the refutation only appears if you calculate.

**What is fitted.** A conditional logit (`softmax(w · x)`) over 288 weights, shrunk per group (motif weights hardest),
with domain bounds that forbid the model from rewarding a bigger evaluation loss, a slower mate, or a move outside
MultiPV. A quarter of the games is held out by game id, and the motif λ is chosen by game-grouped 3-fold
cross-validation, so neither number can be inflated by consecutive moves of the same game.

**The report.** Held-out agreement (how often the model's top pick is the player's move) next to the "always play
Stockfish #1" baseline — a model that cannot beat that baseline has not earned its place, and the report says so. Then
the same positions asked as a **distribution**: take moves from the top of the weight list until they carry 50 / 75 / 90 %
of the model's probability and check whether the played move is in that set. Top-1 is a harsh test — with several
near-equal moves the argmax is close to a coin flip — so the report shows the whole ladder (share covered **and** how
many moves the set holds), the pool ceiling (how often the played move is in the candidate list at all), the played move's
mean weight-rank, and **what the bot actually plays** once the gate and the temperature draw are applied. A held-out draw
below the numbers lists every position it was measured on (player's move, model's pick, ✓/✗ in the 75 % set); clicking a
row loads that position into the inspector, with the move that was played already pinned. Then the 3-fold CV curve, the
learned motif weights (signed, with their phase shift), and the **realism gate**: a move that
gives up more than the floor in win% is removed, unless the player's own fitted leak or one of their measured
**blind spots** (hidden motifs they do not calculate) keeps it. The gate is chosen by matching the simulated severity
table (`>5%`, `>10%`, `>20%`, mean, p95) to the player's measured one, and the report shows all three tables: player,
ungated bot, gated bot.

**Playing it.** A v2 bot is still a normal bot — library, Play, tournaments, ratings and backups all work, and
**Calibration** still runs. At play time it makes **one** ranked engine pass (with the same depth, line count and
discovery setting the data was built with — 10 MultiPV lines **plus up to four discovered moves outside that list,
priced in one `searchmoves` batch**), turns the candidates into probabilities, applies the gate, and samples with a
temperature. The move note reports the pool size when it is wider than the MultiPV list and the depth the engine
actually reached: `model v2 · 79% · SF #1 · 14 cand · d9 · gate 5`. There is **no tactical search**: the player's
distribution *is* the policy, and their mistakes are part of it. One tier sits alongside the floor: a line that gets
**mated** is a *mate error*, banded like a material error by **how far away the mate is** — `2n − 1` plies for "mated
in n", so mated in 1–2 moves is the ply-4 band (blocked 100 % by default), in 3–4 the ply-8 band (80 %), in 5 or more
the ply-12 band (60 %), and the remainder is the chance it is played (`MATE GATED`, or `MATE GATED · LEAKS THROUGH` when
the band let it through, and `mate −n` in the move note). The three **Error bands** sliders govern both tiers, and they
do not need the material floor: a mate is banded either way. When a line is both mated and a material error, the
**stricter band** decides, so a queen hung at ply 2 can never leak faster than the ply-4 band allows. That is not
cosmetic — Stockfish gives every "mated in 1" line the *same* score, so in a lost position a pool can be 29
arbitrary ties: on `2kr1r2/Bpp5/2p2n1p/P3p3/4P3/2R2pP1/1PP1q2P/2Q2RK1 w - - 0 23` **29 of the 34 legal moves are
`#-1`**, and the engine ranks `Rxc6` 11th of 34 in one cold run and 33rd in another — a rank among them is tie-break
order, not judgement, so the inspector cannot and does not reproduce it (and at the shipped bands, `#-1` is never
played).
**The converse — converting a win.** A winning move is treated the mirror way: a line that ends **a pawn or more up**
(held to the end, not a gain given back) or that **mates** is a *win*, and the ply at which it first shows is how hard it
is to spot. A win also has to be **answered**: the line must run at least three plies (our move, the reply, and the
material still ours), because a one-move line that grabs a pawn proves nothing about the piece that falls next — measured
on `33...Rxb2` (2026-12-06), which a game *forced* off exactly such a stub while its inspector gated it. And it has to be
a **good** move: if the engine rates the line past the win floor, that "win" is a misread line, not a win, and nothing is
forced (measured 2026-12-06: `5.Be2` was forced by `converted +1.00 @p5` at **−39 % win**, in a position where the
inspector plays only the recapture — the walk had read a pawn held at the end of a line whose refutation fell outside
it). Three **Win
bands (attacking)** sliders say how often this player *sees* such a win — a new bot starts at
**100 / 95 / 90 %** at ply 4 / 8 / 12 (attack is easier than defence, so these sit above the error bands), while any
profile saved before the control existed plays **0 %**, i.e. off. When the win is seen the winning move is **played
outright** — 100 %, whatever the weights, the leak or the temperature say (`CONVERTED`, and `converted +1.00 @p8` in the
move note); when it is missed nothing changes and the ordinary distribution stands (`missed win +1.00 @p8`). It is a
selection rule, not a gate: no candidate is removed, the pool and the loss base stay exactly as they were.
Three sliders adjust the policy — move randomness
(temperature), the blunder floor, the leak, motif blindness and a repetition penalty (a memoryless model would
shuffle in a drawn position; the player does not). Without Stockfish a v2 bot falls back to the original motif path
rather than pretending to have a model.

**Material banding.** A sixth control holds a move to its *material*: a move that gives up at least the **Material error
floor** (in win%, the same units as the blunder floor) **and** whose engine line ends down material is a *material error*,
and the three small **band** sliders then decide how often it is blocked — by the ply at which its material deficit first
appears: **100%** if it shows on or before ply 4 (a human sees that), **80%** by ply 8, **60%** by ply 12, and the
remainder is the chance it is played anyway. **Every floor — and every `−x% win` in the report — is relative to the best
line's own win%** (`win%(best) − win%(move)`), never absolute win%: with the best line at 45% win, a 20% floor gates
anything under 25%, a move that gives up exactly the floor is still inside it, and the summary prints
`BEST 45.3% win (the base)` so the numbers can be read without guessing. The floor is compared with **the move's own win%
loss**, not with what the material is worth from an even board: in a lost position a six-pawn line is worth ~33 win% from
parity, so the other rule gated `h5`/`Qc7` (−6% win) at a 12% floor. The deficit is *root parity minus parity at the end of the line* (mover-POV;
1 pawn = 100), so a line that dips and gives the material back before its end is not an error at all, and the band comes
from the ply where it first goes below the root. The gate does **not** wait for the blunder floor — a −6% move that ends
two pawns down is a material error even with a 30% fitted floor — and two rules keep it honest: the engine's own **first
choice** can never be a material error (every loss is measured against it, so its loss is 0 and no positive floor reaches
it — a sound sacrifice it rates best survives, and the bot always has a move), and for a material error the **band is the
only route** back into play, because a material bill that shows up at ply 4 is not a calculation miss (motif blindness
cannot rescue it). The floor is **off at 0**, which leaves the gate exactly as it was.
**A capture by the opponent is a debt, not a baseline.** The root parity is measured *after* their last move, so when they
have just taken a piece the position is already down that material and a line that never wins it back ends "level" — the
gate could not see it. So the last capture is recorded as a **debt** (the captured piece's value, read from the game's own
move history; a promotion records only what it took) and, when the engine's **best line reaches the pre-capture parity
anywhere in its walk**, every candidate is measured from the *pre-capture* parity instead. Equal material, `…Bxc3` takes a
knight, `bxc3` wins it back: the recapture is still level, and a quiet move that never recaptures is now a piece down at
ply 1, i.e. a band-4 material error. The walk matters, not its last sample: measured 2026-12-06 (after `…Bxe3`), the
recapture held the pre-capture parity from ply 1 to ply 9 and dipped at ply 12 for an unrelated reason, and an
end-of-line test called the debt unrecoverable — leaving every non-recapture reading as level. If the best line never
reaches that parity, the material is treated as gone and nothing
changes — the gate never blames every legal move for a loss that is no longer avoidable. A FEN cannot record the last move,
so the inspector asks directly: an **Opponent's last move** box sits under the board with the mover's own pawn, knight,
bishop, rook and queen as buttons (plus `none`) — click the piece the opponent just took, then press **Inspect** (the box
says when the report below predates the pick). The report then prints the debt, the base it measures from, and the reason
in one note.


The inspector reports the whole story per candidate: `mat −2.00 p4 · 100% blocked` (or `· under floor`),
`root 0.00 · p4 −2.00 · p8 −2.00 · p12 −2.00 · ends −2.00` in the tooltip, a `Material errors (n blocked)` cell beside
`Blunder gated`, a `MATERIAL GATED` verdict so the two gates are never confused, and one note that states the floor and
every band. A line the engine hands back too short to read — a stub PV from the 200 ms pricing floor — is reported as
`mat ? · line too short to read` (or `mat ? · no line to read`) with a `Lines too short to read` cell, because **unread is
not clean**: the live policy re-prices such a line in that same batch (to four plies, the shallowest band) before the gate
reads it, so a report and a game cannot disagree about whether a move ends down material (reported 2026-12-06 as `31.Nc6`).

A pool is a top-N slice of one ranked pass, so the move a game actually played need not be in it at all — measured on
`29...Ra8` (`4nk2/rp3pr1/4qp1Q/…`, 2026-12-06), the same position ranked it SF #3, SF #10 and outside the top 10 in three
cold passes, because every one of Black's 25 moves there is ~7-12 pawns worse than best and the order among them is noise.
The **MOVE ACTUALLY PLAYED** box under the board pins it (SAN such as `Nf4`, or UCI such as `a7a8`, staged like the capture
picker — a pin never starts a pass on its own): the report prices it with `searchmoves` and its row reads `off-list · played`
(or `SF #n · played`), carrying the model's weight, the loss and the gate's verdict, so a report can always explain the move
a game made even when this pass cannot rank it.


**The ranked pass is the whole policy, so it is never starved — and it starts cold.** On the v2 path one search decides
the move, so the
pass takes the entire budget the clock allows (the two cheap follow-ups — a depth-4 discovery scan and the off-list
pricing — run on 120/200 ms floors instead of taking a share), and a v2 move is never given less than **2.5 s** of
real search in a tournament or in Play. That floor is the builder inspector's own pass length, so a reviewed game and
a report describe the same search; it is still clamped by the clock (`20 % of what is left`, `remaining − 35 s`) and
divided by **Simulation speed**. The pass also **clears the transposition table first** (`ucinewgame`): the inspector
runs on a fresh analyser worker every time, while a game reuses one worker (and a tournament pool reuses it across
games), and a warm table re-orders near-equal moves. Measured 2026-12-06 on
`r1r2k2/6R1/4p2B/1n2Np2/3P4/P1nP4/5PP1/2R1K3 b - - 18 40`: the same 2.5 s depth-12 pass ranked `Nd5` first warm and
`Ke8` first cold, which moved `Rc5`'s win% loss from 2.8 % to 8.7 % — across a 3 % material floor, so the bot played a
move the report blocked. A legacy bot is unchanged and still obeys a "Fast (200 ms)" or "Thorough (1000 ms)"
cap exactly, and keeps its warm table. Every committed move records how much search it actually bought (`searchMs`), the
depth reached, and the
engine build that decided it, so the review tooltip reads `Clock 10:05 / spent 0.7s (2.5s search) / motif on lite ·
model v2 · …` instead of leaving the real budget to be guessed.

**Opening book.** Bot builder v2 has its own book section (attach a library book, upload a `.bin`, or **Generate .bin** with a max ply and *Target only*), using the same Polyglot writer as the original builder, and the attached line names the book's **population** as well as its size: `Attached: GnocchiPup · opening · 2,078 moves · built from PGN / gnocchipup`. A book whose `source` is `PGN / All players` or `PGN collection` (Target only off) is flagged in amber there, because a book of everyone's moves plays everyone's moves — it will answer `1. e4` with the collection's `...e5`, not the player's `...c5`. Every book starts at **ply 1** — the builder's *Skip moves* is a training window for the model and never trims the front of the book; it only decides where the book ends. Saving a project with no book attached builds one automatically from ply 1 to ply `2 × skip − 2`, i.e. exactly the moves the model never saw (the model samples from full move `skip`, so its last unsampled plies are White's and Black's `skip − 1` moves — 21 and 22 at the default skip of 12), so the book and the model cannot overlap or leave a gap. Both paths record only the **sampled population's** moves, so a book never plays lines the model was not fitted on: with *Target only* on, the entry after `1. e4` is the target's own reply (`c5 ×38 · e5 ×2`), never an opponent's `e5`.

**Inspecting a position.** The last section of Bot builder v2 is a troubleshooting bench: paste a **FEN**, and press **Inspect** (Copy FEN / Start are next to it; the little board flips). It runs the *same* pipeline the bot plays — one ranked Stockfish pass, the learned weights, the repetition prior and the realism gate — and reports it move by move:

- every candidate's SAN, mover-POV evaluation, SF rank (or `discovered` for a move found outside the MultiPV list), and the win% it gives up;
- its **model weight** (what the learned distribution wanted) and its **play weight** — the chance the move is actually played, averaged over the gate's leak/blindness draws and the temperature draw, so *every* play-style slider moves it;
- why it ended where it did, e.g. *"Model 31.0% → repeat ×0.80 = 24.8% · gives up 34.2% win, past the 20% floor → gated (8.4% chance it slips through)"*;
- **motif pills** — each motif the move turns on with the weight it activates, dashed when the motif is only visible at the end of the engine's line (the blindness gate's input);
- a **score-family breakdown** (`engine evaluation`, `move type`, `motifs after the move`, `motifs at the end of the PV`, `phase shift`, `mate progress`) showing how much each family pushed that candidate up or down, and
- a summary of how the final weights were produced: how many candidates were inside the floor, how many the gate removed, the leak and blindness settings, any repetition discount, and the temperature.

When the attached book covers the pasted position it says so first, with the book's own moves and weights (`Opening book plays here: c5 ×38 (95%) · e5 ×2 (5%)`). A book move is played instantly and never scored, so that is the honest answer for the opening — and the direct way to check that a book follows the target player rather than the collection.

A move the bot actually played can be **missing from this list entirely**, and that is not a bug: the list is a reference pass. In the reported game `16...Kd7` is **rank 16** at depth 12 (outside 10 MultiPV + 4 discovered) but **rank 9** at depth 8, so the game's own pass must have stopped around d8 — which the move tooltip's `d…` and its spent seconds confirm. Since `V2_MIN_BUDGET_MS` (2.5 s) floors a v2 decision in Play and in a tournament, a new game searches the same pass the inspector describes.

The gate is evaluated deterministically (a fixed draw that never leaks) so a report is reproducible; the "slip through" chance is printed instead of being rolled. The report also states its own limits: it lists the engine pass it ran and the build (`d12 × 10 lines + 4 discovered` on Stockfish 19 lite), it **never sees book moves** (a book move is played without the model), and it has **no game history**, so the repetition prior is off — a move the game discounted for repeating is not discounted here.

**Lite and Full can disagree, so the review names the build.** The app ships the 1.7 MB single-threaded **Lite** build
and can download the 94 MB **Full** one (Data & storage → engine build). Measured on
`6k1/1p4p1/3B4/1KP5/P3rp2/8/1P3r2/2r2R1R w - - 0 34` (2026-12-06): both reach depth 12 in about 100 ms and **Full
ranks `Rxf2` first where Lite ranks `Rxc1` first by 3.3 pawns**. Since the model trusts `SF #1`, a build difference
alone would change the move — so the move note, the tooltip and the inspector all name the build they ran on, and a
report is only comparable with a game move decided on the same one. (That particular report turned out **not** to be a
build difference — both runs were Lite — but ruling it out is now a one-line check instead of a day of guessing.)

**When the game disagrees with the inspector**, hover the move in the game review. The tooltip names the path that produced it — `book` means an opening-book move (the model is not consulted), `model v2 · …` means the model really chose it — and it names the **seconds of real search** and the **engine build** behind it (`… / spent 8.9s (2.5s search) / motif on full · model v2 · 82% · SF #1 · 14 cand · d12 · gate 15`). A note containing **`model v2 fell back: …`** means the model could not run for that move (for example Stockfish was busy after a paused game) and the bot played the original motif pipeline instead — that path has no engine grading, so it can be far worse than anything the inspector shows. The reason is stored with the game, printed to the console, and survives a reload. Three things can legitimately make a game move differ from a report: **a different engine build** (Lite vs Full), **a different depth** (the `d…` segment says what the game reached), and **game history** (the repetition prior, which a report does not have).

**Library routing.** A bot saved by Bot builder v2 belongs in Bot builder v2: clicking it in **Bot library** opens that workshop with its frozen model, motif order and gate loaded (`model v2` is printed on the card). Bots without a v2 model still open in the original builder. The **Bot builder v2** nav item always starts a fresh, model-less workshop.

**Compatibility.** `tuning.policy` and `modelV2` are additive. A bot saved before they existed keeps the original
pipeline; a v2 model that fails validation (a weight vector that does not match its motif list, an out-of-range gate)
is dropped on load and the bot falls back to the original path instead of half-playing.

## Game analysis

Open **Train → Game analysis** and paste or upload one PGN, or choose **Use sample game**. You can also select **Open in Game analysis** after finishing a game in Play. **Load for replay** opens the board immediately without starting Stockfish.

Choose **Analyze game** to scan every position and calculate accuracy for both players. Stockfish then compares up to five candidate lines at inaccuracies, mistakes and blunders. Select a flagged move to compare the best line with the played move and the engine’s suggested reply. Click a motif to see the position and highlighted square that support it.

On desktop, **Insights**, **Game Story** and **Story Graph** share the right panel, which takes up at least 45% of the workspace. The board and **Advantage** graph are on the left, with notation in the middle.

- Read the evaluation in the **Advantage** graph header. **Positive scores favor White.** Negative scores favor Black. The side to move and board orientation never change the signs.
- The default target is depth 20, matching Play review, with eight plies per explanation and all motifs enabled. The explanation length does not change the 12-ply blunder check. Searches are time-limited, so the engine may stop short of the target. Change the settings and choose **Reanalyze** to apply them.
- Use the arrow keys to step through moves, Home and End to jump to the start or finish, F to flip the board and Escape to leave a preview.
- Leaving the workspace stops a running search. The current review stays available until you load another game, choose **New game** or refresh the page.

Use the notebook button beside the move arrows to open the displayed position in **PGN / FEN study**. This also works while previewing a variation.

### Game Story and Story Graph

Load a game with at least six half-moves and switch from **Insights** to either story view. Both work during replay, before you run Stockfish.

- **Game Story** groups recurring motifs into chapters. Select a chapter to jump to its first position or a highlighted move to see a specific moment. Use **Detail** to choose fewer, longer chapters or more, shorter ones.
- **Story Graph** shows when up to 14 prominent themes appear and fade. Select a point on the timeline to move the board. The list below shows the active motifs and squares for that move. On desktop, use the expand button to give the graph the space normally used by notation.

These views describe patterns in the moves played. Run **Analyze game** to see how those moves affected winning chances. Large swings can change chapter boundaries and add turning points to the narrative. The win-probability curve appears in the main chart below the board.

## PGN Profiling And Books

The builder accepts multiple standard-chess PGNs or, on request, downloads public games. **Lichess** takes a username, a game limit, rated/casual/all and any combination of bullet/blitz/rapid/classical speed checkboxes. **Chess.com** takes a username and a month/year (the public API has no game-count limit; that month's archive is downloaded), with the same rated and speed filters applied to each game's time class. **Sample from** then decides which moves the profile learns: **One player** (the exact `White`/`Black` header), **All players** (every move in the collection, so several players can be blended into one personality), **Winners** (only the moves of the side that won each game) or **Losers** (only the losing side). Winners and losers come from the PGN's `Result` tag, so draws and unfinished games are skipped there. Choose a random position count and analyze. For each sampled decision it compares 3-ply motifs after the played move with motifs after up to eight legal alternatives. The resulting preference lift is stored in the bot profile.

This browser implementation ports **36 binary predicates** (material, safety/hanging pieces, mobility, bishop pair, central presence and central-square control, checks and forking checks, a safe check, king safety, king-zone pressure, holes, infiltration, space, passed pawns, pawn health, a wing pawn majority, bad bishops, king activity in simplified positions, castling rights, development, and more) from the published [BinProp](https://github.com/oripress/BinProp) chess motif libraries. It does not run the original Python/LLM discovery and inference pipeline or claim coverage of all 192 published chess motifs (the catalogue in the reference project holds 192 predicates across eight libraries; the six added most recently — centre control, bad bishop, queenside majority, safe check, active king, castling rights — were each proposed independently by two or more of those libraries and had no counterpart here). Unsupported variants/invalid PGNs are skipped.

The integrated book maker writes real sorted, weighted Polyglot `.bin` entries from PGNs, optionally restricted to the sampled moves (one player, all players, winners or losers) and a maximum ply. Upload individual `.bin` files, import all `.bin` files from a selected folder, download generated books, or attach books from the library to any bot. Castling and en-passant follow the Polyglot encoding/hash rules.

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

**Ending an event finishes the games in play.** **End arena** / **End tournament** starts no new pairing, lets every game currently in play reach its own end (a normal result, adjudication or time forfeit — never an abandoned game), counts it, and then closes the event as `STOPPED`. The panel shows *Ending — N games still in play, no new pairings* while that happens, and a **Stop now** button remains for the case where a game must be abandoned outright (those games are not counted). Pause is hidden while an event is ending, because it would only stall the drain. A human game that has not been played yet is closed with the event — there is nothing to finish.


Choose bots and a Single (1x) or Double (2x, colours reversed) round robin. Colours are assigned so no bot is more than one game off balance. Standings update after every game: points, W/D/L, and **Sonneborn-Berger** (points of opponents you beat plus half the points of opponents you drew), then wins. Review any finished game, export the tournament as one `.pgn`, pause or stop at any time. In the game review, ←/→ step a move, Home/End jump to either end, **`f` flips the board**, **Copy FEN** puts the position on the board on your clipboard (paste it straight into the v2 inspector or an engine), and **PGN** downloads that one game.

Each bot stores `rating` (start 1500) and `games_played`. After every game both bots are updated with standard Elo (K = 40 for a bot's first 20 games, then 20) and saved to IndexedDB immediately, so ratings survive reloads, builder saves, and are included in JSON backups. Study-Lab games against Stockfish do not affect ratings. The latest tournament (standings and games) is also kept in IndexedDB; it is not part of the JSON backup. Games in progress when the page is closed are discarded.

A game is never abandoned for being slow. It is only recorded as an *Adjudicated draw (technical)* when it reports **no move and no search activity** for the stall limit (120 s ÷ *Simulation speed*), and that clock only runs while the event is not paused and this tab is visible — a long option-B search, two parallel games sharing one main thread, or a minute spent on another tab cannot end a game. The review panel shows the exact failure message and stack for any adjudicated game.

## Gauntlets, Player Rating, And Bot Usernames

- **Usernames.** Every bot is shown as `mbot_<name>` (for example `mbot_the_positionalist`) in lists, PGN headers, standings, and ratings, so it can never be mistaken for the real person it was modelled on. Your own username is saved in the browser and in backups; it cannot start with `mbot_`.
- **Gauntlet.** In **Tournament**, choose *Gauntlet*, a hero bot and the opponents (2, 4, 6 or 10 games each). The hero plays every selected opponent with colours alternating each round. Every game updates the ratings of both bots, and the hero row is highlighted. The hero's provisional status (K 40 until 20 games) is shown.
- **Your rating.** Full games from **Play a game** are rated against the bot you play, with the same Elo rules (zero-sum; K 40 for the first 20 games). Resigning or losing on time counts as a loss. A game resigned before any move is not rated. **PGN/FEN practice, Study Lab games, puzzles, and tournaments never change your rating.**
- **Motif vs Stockfish slider.** `sfPreference` (0 trusts learned motifs, 100 trusts Stockfish's ranking; 50 is neutral). On a measured bot it sets how much of a move's estimated win% cost comes from the Stockfish rank (via the measured rank curve) rather than from the bot's own search — Stockfish ranks count for less in endgames, where every quiet move evaluates alike.
- **Quality sliders.** *Quality fidelity* (`qualityFidelity`, 70) is how strictly the bot copies the measured mix of good, loose and bad moves; 0 keeps only the player's best band, which is exactly how a bot without analyzed games plays. *Play better than them* (`qualityShift`, 60) tilts the measured mix toward the better bands, so the bot keeps the player's style with fewer errors — raise it for a stronger you. *Blunder realism* (`blunderFidelity`, 35) is the share of the measured "worse than −15% win" band the bot may actually play: slips just past the threshold are far likelier than collapses, a short clock or a sharp position makes them likelier, and a move that allows mate is never played while an alternative exists. Set it to 0 to forbid blunders entirely.
- **Stockfish fit and move quality (Analyze motifs).** One scored Stockfish pass measures the player's positions at depth 12 over the top 10 lines and feeds both cards. *Stockfish fit* compares the top lines with what the player played; a grid search over *Motif vs SF*, *SF filter* and *motif randomness* finds the settings whose softmax choice assigns the highest likelihood to the moves you actually played. The *Move quality* card shows the measured band mix, the average win% given up per move, how often the player matched Stockfish's first choice, how often they fell outside its list, and the endgame mix. Both are approximate descriptions of the bot's own rules, not claims about your strength.
- **Puzzle suite.** 32 verified puzzles from the Lichess puzzle database (CC0; mate-in-one/two, forks, pins, skewers, discovered attacks and back-rank mates, rated 1500–2245). Each puzzle runs the bot's real move pipeline; "solved" means its first move matched the solution. The default is **bot only**, so the suite measures tactics rather than Stockfish. Tick *Include Stockfish ranks* to see engine-assisted results. Results are kept on the bot.
- **Autosave.** In Chromium, link a backup file (*New backup file* or *Use existing backup*). Every bot, rating and profile change is then written to that JSON file about a second later. The file handle is kept in the browser; after a reload the browser may ask you to *Allow autosave* again. The browser library remains the source of truth, so edits made to the file by another program are overwritten on the next save. Other browsers keep using manual download and upload.
- **Backup format.** Backups are now version 2 and include your profile. Version 1 backups still import.

## Calibration

Builder step 05 replays N random positions (default 100) where the sampled side was to move — the same population chosen in step 02 (one player, all players, winners or losers). For each one it compares the player's actual move, Stockfish 19 at depth 12, and the bot's full pipeline (book, filter, motifs, guard) with the current unsaved settings. It reports bot-player, SF-player and bot-SF agreement, plus how often the player and the bot leave material hanging. When the analysis engine is available it also scores both sides' moves on the same lines and shows the player's and the bot's move-quality bands side by side with a percentage distance between the two mixes, so you can see whether the bot really plays like the player. It then suggests changes: guard or filter if the bot hangs more than the player, filter/depth/randomness if it is weaker or more engine-like, quality fidelity or quality shift if the mixes differ, and more profiling positions if agreement is low. Each position links to Lichess analysis. The report is saved with the bot.

## Browser Storage, Engine Delivery And Backup

The app is a static browser application. It does not need a backend, account, server-side runtime, or remote database, so it can be hosted on GitHub Pages. Chess rules, clocks, bot decision-making, PGN parsing, motif profiling, and book generation run in the browser.

- **IndexedDB** stores bot profiles and their ratings, your player profile, opening-book binaries, the latest tournament snapshot/results, and the linked-backup file handle.
- **localStorage** stores small interface preferences and the active study session. These records are scoped to the current browser profile and site origin.
- **First run** seeds a browser that has no saved workspace with the shipped library — the studio's own fitted personalities, each with its own Polyglot opening book, arriving at the Elo they settled at in the arena — and a new `player` profile at 1500 with 0 rated games. The seed is an ordinary backup file (`defaults/workspace.json`, served next to `index.html`), loaded through the same import path as **Load backup JSON** and fetched only once, for a browser that has never been seeded. A browser that cannot fetch it (offline, or the page opened straight from disk) starts with the classic three-personality set instead. A library you already have is never replaced by a later release.
- **Stockfish 19 Lite** is the default bundled single-threaded WASM worker (about 1.7 MB). In **Data & storage**, a user may explicitly switch to **Stockfish 19 Full**, which fetches the full single-threaded worker and its matching WASM from the version-pinned `stockfish@19.0.1` unpkg package. The WASM download is about 94 MB and is not part of the app bundle. The single-threaded build does not require cross-origin isolation headers, unlike the multi-threaded full build. Switching back to Lite restores the bundled engine. The full build needs a network connection on first use. Each parallel worker loads its own copy of the network; post-game analysis also creates a separate worker. Keep tournament parallelism low on memory-limited devices.
- **Network requests:** PGN fetches occur only when the user explicitly requests games from Lichess or Chess.com. Selecting the Full engine fetches its worker/WASM assets from unpkg. The app does not upload imported PGNs or bot profiles for analysis. If a user opens a generated Lichess analysis link, that selected position's FEN is included in the URL sent to Lichess.
- **Downloading from Lichess is one request, not a batch.** The export endpoint streams a whole PGN in one response (there is no page/cursor parameter), and Lichess throttles that stream to about 25 games a second for anonymous callers, so splitting a single download into 25-game requests would only multiply round trips. The app therefore keeps one request per player, reads the body as it arrives (**a progress bar** instead of a changing count, and **Stop** aborts the stream), and honours the API's "only make one request at a time" by spacing consecutive Lichess calls at least 1.2 s apart across the whole app — so a mass run waits between players. A `429` pauses that download with `Retry-After` (or exponential backoff) *and* holds every later request for a minute. A **hidden tab** is throttled by the browser (timers drop to one second, then to once a minute, and the page may be frozen), which is why a background mass build can look stalled until you return: the work no longer waits on a timer, and the mass builder says so when the tab is in the background.

Use **Data & storage > Download backup** to export one JSON file containing the player profile, bot profiles/ratings, and complete base64-encoded `.bin` contents. **Load backup JSON** replaces the current local bot/book library and restores the profile. The latest tournament snapshot (standings and finished games) is stored separately in the same browser's IndexedDB and is not part of this JSON export. The active study session and interface preferences live in localStorage and are not included. Ordinary one-off play games are not kept as a persistent game archive. The engine choice is a browser preference, not part of the backup.
**The backup is the only copy of your books that lives outside the browser.** Every book in the library is written into it — base64, byte for byte, including books no bot is attached to — so if the browser profile, the site data or the whole machine is lost, the books come back with the bots. Two consequences worth knowing: the file exists only once you download it or link it (**New backup file** / **Use existing backup**, Chromium, autosaved about a second after every change), and a browser whose storage has been cleared starts again from the shipped library, so after a wipe you restore with **Load backup JSON** (or *Use existing backup*, which imports it and re-links autosave). Clearing site data also forgets the linked file's *handle* — the file itself is untouched, you only have to point at it again. Unlike the bot library's own *Save all* pack, which carries only the books a bot opens with, a backup carries the whole book library.
**Sharing one bot.** *Bot builder v2 → **Share bot (.json)*** writes a single file that holds the fitted model **and** the
play style which decides its moves — the win floor, the leak, motif blindness, the repetition penalty, the material error
floor with its three ply bands, the win-sight bands and move randomness — plus the bot's name and description.
***Import bot*** reads it back into the workshop (then **Save bot** adds it to the library). The model keeps its own fields
at the top level, so a bare model file from before sharing still loads — it carries no play style, so the sliders already
on screen stand, and the builder says so. Imported sliders are clamped to their real ranges, an unknown file format or a
file written by a newer version is refused, and the opening book is **not** included in this one-bot file (a Polyglot
`.bin` is a separate artifact: attach one after importing, or let the model play its own first moves). **Save bot**,
**Save as new bot** and **Share bot** are three different things: the first two write to *this browser's* library, and
only **Share bot** produces a file.

**Saving and loading the whole library — with the opening books.** *Bot library → **Save all*** writes one
`motif-bots-<date>.json` holding every bot — the Elo and game count it has settled at, its play style, its frozen model —
**and the Polyglot book it opens with**, base64-encoded exactly as a backup stores one. The books are there because a v2
bot without one has no repertoire at all: the model never learned its first moves, so it answers like an engine. A book
used by two bots is written once, and a bot with no book says so by simply having none. What the file still leaves out is
your player profile, which is what separates it from **Data & storage → Download backup**: a backup replaces a library
(profile, bots, ratings and books), while this one is loaded *into* one.
***Load***, next to it, reads it back — and also accepts one *Share bot* file, a bare model, or a whole backup, taking
each bot's book out of that last one too.
Loading merges; it never replaces the library. A bot whose `mbot_` handle is already there opens the same choice a file
manager gives when you copy files into a folder that has them: **Ignore** (keep yours, skip this one), **Replace**
(overwrite it — the record keeps its place in the list and its creation date, and takes the book the file carries, or
keeps the one already attached when the file has none), or **Duplicate** (keep both; the arrival is renamed `Name (2)`,
`Name (3)`…). **Do this for all N conflicts** applies the answer you just gave to every other conflict. A file whose bots
are all new is added without asking. Elo travels as written, so a bot arrives at the rating it settled at and a *Replace*
overwrites the saved rating too. Each row also names the book the bot arrives with, and the bot in your library it would
land on.
A book is matched by its **bytes**, never by its name: loading a pack twice reuses the `.bin` already in your library
instead of saving a second copy, a book shared by several bots is stored once, and a *different* book that happens to
have the same name arrives as `Name (2)`. A `.bin` that cannot be read costs that book, not the bot — the bot still
arrives, without a repertoire, and the toast says which book failed and why. Books attached to a bot you *ignore* are not
imported: the library only gains repertoires something actually opens with.



In **Bots → Opening books**, the **Import books** controls sit above **Create a book** on desktop. **Upload .bin** lets you select one or more Polyglot files. **Open folder** copies every `.bin` file directly inside the selected folder, skipping subfolders. Both options save copies in the browser. Later changes to the original files do not sync.

**Open folder** and **Save to folder** require the File System Access API, typically available in Chrome or Edge in a secure context. **Save to folder** writes `motif-studio-backup.json` to a chosen directory. Linked autosave writes the same workspace backup format, and the browser may ask for file permission again after a reload. Use a downloaded backup before clearing site data or switching browsers. Other browsers can use ordinary file downloads and uploads.

## Deploying To GitHub Pages

`npm run build` produces a static `dist/` folder: a single `index.html` (Vite, CSS, React and the bundled Stockfish 19 Lite worker/WASM inlined by `vite-plugin-singlefile`) plus `pieces/`, `licenses/` and `stockfish/` copied from `public/`. Asset URLs in the build are relative (`./pieces/wN.svg`), so the site works both from a project subpath such as `https://<user>.github.io/<repo>/` and from a user or custom-domain root. There are no server routes and no client-side router, so no SPA rewrite rule, `404.html` or cross-origin isolation headers are required. `npm run build` followed by `npm run preview` shows the exact files that get published.

`.github/workflows/deploy.yml` builds and publishes the folder with GitHub's Pages actions:

1. Push this repository to GitHub with `main` as the default branch.
2. In **Settings > Pages > Build and deployment**, set **Source** to **GitHub Actions**.
3. Push to `main`, or run **Deploy to GitHub Pages** from the **Actions** tab. The workflow runs `npm ci`, then `npm run build`, adds `dist/.nojekyll`, and deploys `dist/`.

github.io serves the site over HTTPS, which the File System Access API (linked autosave and **Save to folder**) requires. The optional Stockfish 19 Full build still downloads its worker and WASM from unpkg at runtime.

## Verification And Credits

For game analysis, run `node --import tsx --test tests/analysis-*.test.ts tests/matchmaking-analysis.ts`. With Vite running and Playwright Chromium installed, run `node tests/analysis-browser.mjs` and `node tests/postgame-browser.mjs` to check standalone review and the handoff from Play.

Run `npx tsx tests/smoke.ts` for chess/clock/book/profile/backup/round-robin/Sonneborn-Berger/Elo/game-runner checks, `npx tsx tests/botpack.ts` for the library's own file (*Save all bots* / *Load bots*: what it carries, the three conflict answers, and every refusal), `npx tsx tests/tactics.ts` for puzzle fixtures and clock/cancellation regressions, `npx tsx tests/material.ts` for option B (port fidelity, gate thresholds, Stockfish exemption, legacy-bot migration), `npx tsx tests/rating-fit.ts` for gauntlet pairing, full-game Elo, `mbot_` handles, Stockfish-fit recovery, puzzle data and autosave writes, and `npx tsx tests/features2.ts` for premove destinations (lenient queue, strict fire), the search-ply breadth curve, arena pairing, Lichess/Chess.com filters and 3-ply rollouts. `npx tsx tests/pgn-fetch.ts` covers the streamed download (progress, abort, one-request-at-a-time pacing, Retry-After). Browser suites (`browser`, `arena`, `layout`, `rating-browser`, `tactics-browser`, `postgame-browser`, `study-session`, `tournament-human`, `chesscom-browser`, `mass-builder`, `mobile-play`, `mobile-review`, `premove`, `drag`) exercise gameplay, study sessions, human/arena tournaments, Chess.com fetching (stubbed), premoves and the phone review (the board must not move while a game is replayed) in Chromium when a local Vite server is available.

- [Stockfish.js](https://github.com/nmrugg/stockfish.js) / GPLv3; the distributed license is in `public/stockfish/Copying.txt`.
- [BinProp](https://github.com/oripress/BinProp) / MIT; motif ideas and names from Ori Press and Alexander Golubev.
- [chess.js](https://github.com/jhlywa/chess.js) / BSD-2-Clause.
- [Lichess cburnett pieces](https://github.com/lichess-org/lila/tree/master/public/piece/cburnett).
