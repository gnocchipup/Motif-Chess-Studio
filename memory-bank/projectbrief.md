# Project Brief — Motif Chess Studio

## What this is

A front-end-only chess studio (React + Vite + TypeScript) where players face **personality bots**
built from their own games, not generic engines. Everything — rules, clocks, bot decisions, PGN
parsing, motif learning, Polyglot book generation, post-game analysis — runs in the browser. There is
no Motif backend, account system or remote database. Lichess Stats optionally connects to Lichess
to import the player's games for local review.

## Core requirements

1. **Local-first.** Bots, opening books, tournaments and the player profile live in IndexedDB;
   interface preferences and the active study session live in localStorage. A JSON backup
   (format `motif-chess-studio`, version 2) round-trips everything except the latest tournament.
2. **Human-like opponents.** Two policies coexist, chosen per bot by `tuning.policy`. The **original** policy is
   36 BinProp motif weights + a measured five-band move-quality mix (with the rank → win%-loss curve behind it) + a
   tuning block (pacing, Stockfish depth/filter, quality fidelity, quality shift, blunder realism, randomness, tactical
   depth and a four-point breadth curve, attack/defence awareness, blunder guard, trouble threshold) + optional Polyglot
   book + rating. The **v2** policy (`src/lib/modelV2/`) is a learned conditional logit over the engine's own ranked
   candidates — rank, eval/win-probability loss, shallow-search trajectory, move type, BinProp motifs after the move and
   at the end of the engine's line, phase slopes and mate progress — plus a *measured* realism gate (win%-loss floor,
   leak, motif blindness) and a temperature draw; no tactical search runs on that path. Both keep the book and rating.
3. **Published-model honesty.** Only the documented subset of BinProp motifs is implemented (36 of the 192 published
   predicates); nothing claims to reproduce the original Python/LLM discovery pipeline or the whole catalogue.
4. **Engine check for safety, style stays blind — for the original policy only.** A v1 bot runs one MultiPV pass per
   move: the rank order picks the candidate list and the cp/mate scores grade each candidate against the same Lichess
   win% curve the profile was measured with, so a move's cost is measured rather than inferred from a global
   rank→loss average. The scores also tell the search which candidates the engine already rates lost, so it can skip
   them. Style — bands, motifs, salience — never reads a score, and a bot with no engine falls back to the measured
   rank → win%-loss curve exactly as before. Player assessment runs a *separate*, explicitly started `PostGameAnalyzer`
   pass that reads centipawns to measure each move's win% cost, and stores the band mix plus the rank curve on the
   profile. Post-game analysis (Stockfish 19 depth 20) is the same separate worker.
   **The v2 policy deliberately retires that blindness**: there the scored MultiPV list *is* the observation. What keeps
   it honest is measurement instead — a game-grouped holdout the model never trains on, play-time-reproducible features
   (no oracle "the player played this"), and a realism gate chosen by matching the player's own severity table.
5. **Tactical safety.** Two tactical engines are selectable per bot. **A** is a local selective tactical
   search (GigaChess move generation + quiescence + verified mate proof) that classifies every searched
   move into a Lichess win% band. **B** is a material gate: a material-only 0x88 search (a port of
   Chess-Analysis-Lite) that discards any candidate whose searched material outcome is worse than the
   bot's defensive tolerance, and (at high attack awareness) any candidate that walks past a decisive
   material win — with the Stockfish first choice never gated, so legitimate sacrifices survive. A proven
   mate outranks everything, and B ranks the survivors by material **plus** the static plan (passers, king
   activity, mop-up) whenever material is level, with a repetition guard, so a won endgame converts
   instead of shuffling. Either way the bot samples a band from the target player's measured mix, so
   blunders are bounded, reproduce a measured rate, and are never random: a move that allows mate is
   excluded while any alternative exists, and the blunder band is gated by the blunder guard, the
   blunder-realism slider and the clock.
6. **Deterministic, testable core.** All decision logic is plain TypeScript under `src/lib/` with
   `tsx` unit suites and Playwright browser suites; no logic depends on React to be testable.

## Scope boundaries (non-goals)

- Standard chess only. No Motif server, hosted profiles, telemetry or cloud sync.
- No real-time multiplayer; PGN/FEN import and bot-vs-bot/bot-vs-human local play only.
- Images/assets are static from `public/`; the shipped bundle is a single `dist/index.html`.

## Source of truth

`README.md` is the exhaustive user-facing manual. This memory bank is the engineering operating
manual: where things live, what invariants must hold, and what is currently in flight.
