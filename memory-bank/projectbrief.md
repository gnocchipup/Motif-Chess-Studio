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
2. **Human-like opponents.** A bot = 30 BinProp motif weights + a tuning block (pacing, Stockfish
   depth/filter, randomness, tactical depth and a four-point breadth curve, attack/defence awareness,
   blunder guard, trouble threshold) + optional Polyglot book + rating.
3. **Published-model honesty.** Only the documented subset of BinProp motifs is implemented; nothing
   claims to reproduce the original Python/LLM discovery pipeline or all 192 motifs.
4. **Evaluation-blind live play.** Live bots never read Stockfish scores — MultiPV is used for rank
   order only. Post-game analysis (Stockfish 19 depth 20) is a separate, explicitly started worker.
5. **Tactical safety.** A local selective tactical search (GigaChess move generation + quiescence +
   verified mate proof) screens for blunders before the bot commits, bounded by wall-clock time,
   node counts and the player's own clock.
6. **Deterministic, testable core.** All decision logic is plain TypeScript under `src/lib/` with
   `tsx` unit suites and Playwright browser suites; no logic depends on React to be testable.

## Scope boundaries (non-goals)

- No variants, no server, no accounts, no telemetry, no cloud sync.
- No real-time multiplayer; PGN/FEN import and bot-vs-bot/bot-vs-human local play only.
- Images/assets are static from `public/`; the shipped bundle is a single `dist/index.html`.

## Source of truth

`README.md` is the exhaustive user-facing manual. This memory bank is the engineering operating
manual: where things live, what invariants must hold, and what is currently in flight.
