# Active Context

## Current focus (as of 2026-12-03, later session)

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
6. Material verdict in the blunder-guard reason ("gave up 3.2 pawns") is still not implemented.
7. Per-move notes could show the drawn band ("top −1.2% win"); `TacticalVariation.quality` already
   carries it.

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
