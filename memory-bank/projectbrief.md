# Project Brief — Motif Chess Studio

## What this is

A front-end-only chess studio (React + Vite + TypeScript) where players face **personality bots**
built from their own games, not generic engines. Everything — rules, clocks, bot decisions, PGN
parsing, motif learning, Polyglot book generation, post-game analysis — runs in the browser. There is
no backend, no account, no server-side runtime and no remote database.

## Core requirements

1. **Local-first.** Bots, opening books, tournaments and the player profile live in IndexedDB;
   interface preferences and the active study session live in localStorage. A JSON backup
   (format `motif-chess-studio`, version 2) round-trips everything except the latest tournament.
2. **Human-like opponents.** A bot = 30 BinProp motif weights + a measured five-band move-quality mix
   (with the rank → win%-loss curve behind it) + a tuning block (pacing, Stockfish depth/filter,
   quality fidelity, quality shift, blunder realism, randomness, tactical depth and a four-point breadth
   curve, attack/defence awareness, blunder guard, trouble threshold) + optional Polyglot book + rating.
3. **Published-model honesty.** Only the documented subset of BinProp motifs is implemented; nothing
   claims to reproduce the original Python/LLM discovery pipeline or all 192 motifs.
4. **Evaluation-blind live play.** Live bots never read Stockfish scores — MultiPV is used for rank
   order only. Player assessment runs a *separate*, explicitly started `PostGameAnalyzer` pass that
   reads centipawns to measure each move's win% cost, and stores only a rank → win%-loss curve plus the
   band mix on the profile. Post-game analysis (Stockfish 19 depth 20) is the same separate worker.
5. **Tactical safety.** A local selective tactical search (GigaChess move generation + quiescence +
   verified mate proof) classifies every searched move into a Lichess win% band. The bot samples a band
   from the target player's measured mix, so blunders are bounded, reproduce a measured rate, and are
   never random: a move that allows mate is excluded while any alternative exists, and the blunder band
   is gated by the blunder guard, the blunder-realism slider and the clock.
6. **Deterministic, testable core.** All decision logic is plain TypeScript under `src/lib/` with
   `tsx` unit suites and Playwright browser suites; no logic depends on React to be testable.

## Scope boundaries (non-goals)

- No variants, no server, no accounts, no telemetry, no cloud sync.
- No real-time multiplayer; PGN/FEN import and bot-vs-bot/bot-vs-human local play only.
- Images/assets are static from `public/`; the shipped bundle is a single `dist/index.html`.

## Source of truth

`README.md` is the exhaustive user-facing manual. This memory bank is the engineering operating
manual: where things live, what invariants must hold, and what is currently in flight.
