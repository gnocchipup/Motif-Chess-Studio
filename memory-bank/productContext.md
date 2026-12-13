# Product Context

## Why the product exists

Engine play is accurate but characterless. Players who want a *specific opponent* — "how would this
club player punish me?", "what does my own style look like from the other side?" — have no way to
build one. Motif Chess Studio turns a PGN collection into a bot whose move choices are explained by
named, checkable chess motifs, with human pacing and human weaknesses.

## Problems it solves

| Problem | Product answer |
| --- | --- |
| Which kinds of blunders keep recurring in my games? | Lichess Stats charts daily missed wins (M) and material losses or mates (L) across blitz, rapid and classical. Local review covers games without Lichess analysis. |
| Generic engines all feel the same | Bots are profiled from 36 binary motifs (material, safety, mobility, king pressure, structure, centre control, pawn majorities) plus style sliders |
| "Why did it play that?" is unanswerable | Every move carries a tactical note: searched depth, PV, motif count, and the blunder-guard reason when a move is avoided |
| Bots that never blunder feel fake | A measured blunder band: the bot reproduces the player's own rate of "worse than −15% win" moves, weighted toward near-misses and gated by a realism slider, the blunder guard and the clock |
| "Be like me, but better" is not expressible | The measured mix is tilted toward the better bands by *Play better than them*, so the bot keeps the player's style while making fewer errors |
| Testing a bot needs a GUI | Calibration replays real positions (player vs Stockfish d12 vs bot) and reports agreement, hangs and concrete slider suggestions |
| Opening prep is separate from play | Polyglot `.bin` books are generated in-app and attached per bot |
| Motifs alone cannot say "how often" | Bot builder v2 fits a **learned distribution over Stockfish's ranked moves** (binprop-chess-move-modeling) that reproduces the player's *rate* of good and bad moves, with a realism gate measured against their own severity table |
| "It only matches 50 % of moves" sounds broken | The report separates the strict test (top pick = the move played) from **coverage**: does the move sit inside the group carrying 50/75/90 % of the model's weight, and how wide is that group? Plus the pool ceiling and what the gate-and-temperature bot actually plays |

## How it should feel

- **Character first.** Copy and layout treat bots as personalities ("The Positionalist", "The
  Attacker", "The Improviser"), never as engines.
- **Honest.** Copy distinguishes a proven mate from a guess, a book move from a search, and a
  measured result from a suggestion. Claims stay inside what the code actually does.
- **Fast feedback.** Calibration, Stockfish fit, puzzle suite and the puzzle-position check all run
  on the *unsaved* draft so a slider can be judged immediately.
- **Quiet, dense, readable UI.** Dark studio aesthetic, gold accents, compact numeric telemetry,
  collapsible setup so the board never scrolls away on a laptop.

## Users

1. **The player** — wants a believable opponent and a private rating, never a lecture.
2. **The bot builder** — has PGNs, wants a specific opponent, and wants to see why it behaves that way.
3. **The tester** — runs tournaments, gauntlets and the arena to place bots on an Elo ladder.

## UX invariants worth protecting

- Warn before leaving the tab for Lichess sign-in. Cancelling leaves the current game intact.
- A failed workspace load must leave linked backups untouched. Chart totals reflect committed games.
- When a tournament game is already open, returning to that pairing resumes the same board.

- A bot label is always `mbot_<name>`; the human username can never start with `mbot_`.
- Ratings are zero-sum Elo (K 40 for the first 20 games, then 20). Study, puzzle and arena-practice
  games never change the *player's* rating.
- Every slider must explain itself in plain chess language, not in engine jargon.
