/**
 * Building a BinProp v2 model from a PGN collection: which positions are sampled, how the games are split,
 * and how the realism gate is measured.
 *
 * Two procedures here are not cosmetic and must not be "optimised" away:
 *  - **the first `skipMoves` full moves are not sampled at all** — the opening book plays them, so a model
 *    trained on them would be fitting book moves as if they were decisions;
 *  - **holdout and CV folds are grouped by game**, so no position from a game in the training split can
 *    appear in a test split. Without that, consecutive moves of one game leak into the evaluation and the
 *    reported agreement is inflated.
 */
import { Chess } from 'chess.js';
import { agreementStats, playedAgreement, type AgreementRow } from './agreement';
import { fitMissRates, type MissModel } from './blindness';
import { DEFAULT_V2_CALIBRATION, histDistance, heroLoss, lossesFor, meanHeroLoss, severity, type SeverityStats } from './calibration';
import { buildDataset } from './features';
import { evaluateModel, fitModel, rankCandidates, type Model } from './model';
import { V2_CFG_ALL, makeLayout, type Layout, type V2FeatureConfig } from './layout';
import { liveCandidateView } from './normalize';
import { MOTIF_IDS, MOTIF_LABELS } from './motifBits';
import type { V2Model, V2Report } from './persisted';
import { sampleColours, type SampleSelector } from '../pgn';
import { simulateMoves, type SimPosition } from './simulate';
import { temperatureOf } from './sampling';
import type { ParsedGame } from '../types';
import { hashStr, mulberry32, shuffle, type Color, type TimeClass, type V2Analyzed, type V2Calibration, type V2HeroPosition } from './types';

export type SampleV2Options = {
  count: number;
  /** First full move that counts as "not the opening book". */
  skipMoves: number;
  /** Seed for the sample shuffle, so a build is reproducible. */
  seed?: number;
};

/**
 * Game identity for fold grouping: a stable string, never the array index.
 *
 * A `Site` is only an identity when it names *this* game — Lichess and Chess.com put the game id in a URL
 * (`https://lichess.org/abcd1234`). This app writes `Site "Local browser"` for every game it plays
 * (`arena.ts`), and using that constant as the key collapsed a whole exported tournament into one holdout
 * group: the split then handed every position to the holdout, `fitModel` trained on nothing, and the model
 * came back all-zero — no motifs and no engine weights, which the builder showed as "No motif weight survived
 * the shrinkage" (reported 2026-12-06). So a non-URL Site falls through to the participants/date/round, and the
 * collection index is the final tiebreaker so two games between the same players can never share one group.
 */
export function gameKeyOf(game: ParsedGame, fallbackIndex: number): string {
  const link = game.headers.Link ?? '';
  const id = /(\d+)\s*$/.exec(link)?.[1];
  if (id) return id;
  const site = game.headers.Site?.trim();
  if (site && site !== '?' && /^https?:\/\//i.test(site)) return site;
  const date = game.headers.UTCDate ?? game.headers.Date ?? '?';
  const round = game.headers.Round ?? '?';
  return `${game.headers.White ?? '?'}/${game.headers.Black ?? '?'}/${date}/${round}#${fallbackIndex}`;
}

/** Rough speed class from the PGN time control (only used by the clock-context features). */
export function timeClassOf(timeControl: string | undefined): TimeClass {
  const raw = (timeControl ?? '').trim();
  if (!raw || raw.includes('/') || raw === '-') return 'daily';
  const match = /^(\d+)(?:\+(\d+))?$/.exec(raw);
  if (!match) return 'daily';
  const total = Number(match[1]) + 40 * Number(match[2] ?? 0);
  return total < 180 ? 'bullet' : total < 600 ? 'blitz' : 'rapid';
}

/**
 * Every position where the selected side was to move after the opening, with the move they actually played.
 *
 * `selector` is the same `SampleSelector` the motif profiler and the opening book take, so a profile, its
 * book and its model can never describe different populations.
 */
export function sampleV2Positions(
  games: ParsedGame[], selector: SampleSelector | string, options: SampleV2Options,
): { samples: V2HeroPosition[]; matchingGames: number; available: number } {
  const resolved: SampleSelector = typeof selector === 'string' ? { mode: 'player', name: selector } : selector;
  const positions: V2HeroPosition[] = [];
  let matchingGames = 0;
  games.forEach((game, gameIndex) => {
    const colours = sampleColours(game.headers, resolved);
    if (!colours.white && !colours.black) return;
    matchingGames += 1;
    const gameId = gameKeyOf(game, gameIndex);
    const timeClass = timeClassOf(game.headers.TimeControl);
    const board = new Chess(game.initialFen);
    const lastUci: Record<Color, string> = { w: '', b: '' };
    game.moves.forEach((move, index) => {
      const uci = `${move.from}${move.to}${move.promotion ?? ''}`;
      const moverSelected = (move.color === 'w' && colours.white) || (move.color === 'b' && colours.black);
      const moveNo = Math.floor(index / 2) + 1;
      if (moverSelected && moveNo >= options.skipMoves) {
        const legalCount = board.moves().length;
        // A forced move is not a decision, so it teaches the model nothing about the player.
        if (legalCount > 1) {
          positions.push({
            id: `${gameId}:${index}`,
            gameId,
            ply: index,
            moveNo,
            color: move.color,
            fen: board.fen(),
            uci,
            san: move.san,
            prevUci: lastUci[move.color === 'w' ? 'b' : 'w'],
            // The feature is "this move touches the square my own last move ended on", so it is tracked
            // per colour and read for the side that is choosing now.
            prevHeroUci: lastUci[move.color],
            timeClass,
            legalCount,
          });
        }
      }
      lastUci[move.color] = uci;
      try {
        board.move({ from: move.from, to: move.to, promotion: move.promotion });
      } catch { /* a malformed move ends the game's usefulness here */ }
    });
  });
  const seeded = shuffle(positions, mulberry32(options.seed ?? 1));
  return {
    samples: seeded.slice(0, Math.max(1, Math.min(options.count, seeded.length))),
    matchingGames,
    available: positions.length,
  };
}

/** Holdout split: whole games only, keyed by `hashStr(gameId) % 4 === 0`, as the artifact does. */
export function splitByGame<T extends { gameId: string }>(samples: T[], holdoutFraction = 0.25): { train: T[]; holdout: T[] } {
  const modulus = holdoutFraction > 0 ? Math.max(2, Math.round(1 / holdoutFraction)) : 0;
  const train: T[] = [];
  const holdout: T[] = [];
  for (const sample of samples) {
    if (modulus > 1 && hashStr(sample.gameId) % modulus === 0) holdout.push(sample);
    else train.push(sample);
  }
  return { train, holdout };
}

export type GateSweepRow = { floor: number; leak: number; blunderLevel: number; distance: number };

export type GateTuning = {
  calibration: V2Calibration;
  sweep: GateSweepRow[];
  hero: SeverityStats;
  botUngated: SeverityStats;
  botGated: SeverityStats;
  /** What the chosen gate + temperature actually plays, against the player's real moves. */
  played: { share: number; insideSet75: number };
  /** The motif blindness model fitted at the chosen floor. */
  miss: MissModel;
  /** True when the chosen gate matched the player's severity table at least as well as no gate. */
  beatsUngated: boolean;
};

const SWEEP_FLOORS = [5, 10, 15, 20, 25, 30];
const SWEEP_LEAKS = [0, 0.1, 0.2, 0.35, 0.5, 0.75, 0.9];
const SWEEP_BLUNDER_LEVELS = [0.5, 1, 2];

/**
 * Measure the realism gate instead of guessing it.
 *
 * Step 1 sweeps `floor × leak` with no motif blindness and keeps the configuration whose *simulated*
 * severity table is closest to the player's own. Step 2 fits the motif miss rates at that floor and sweeps
 * `blunderLevel` (with and without the leak), and the better of the two families wins. Both numbers are the
 * same distance the artifact reports: 1 pp of disagreement on each >5/>10/>20/>40 share, plus mean and p95.
 */
export function tuneGateOnHoldout(
  samples: V2Analyzed[],
  model: Model,
  layout: Layout,
  options: { temperature: number; seeds: number[]; nMotifs: number; missSamples: V2Analyzed[] },
): GateTuning {
  const positions: SimPosition[] = [];
  /** Played-move index per simulated position, and that position's model probabilities — the sim drops
   *  one-candidate positions, so these must be collected in the same pass to stay aligned. */
  const heros: number[] = [];
  const probsList: number[][] = [];
  for (const raw of samples) {
    const sample = liveCandidateView(raw);
    if (sample.cands.length < 2) continue;
    const root = {
      fen: sample.fen, color: sample.color, prevUci: sample.prevUci, prevHeroUci: sample.prevHeroUci, clock: sample.clock,
    };
    const { probs } = rankCandidates(model, root, sample.cands, layout);
    positions.push({ cands: sample.cands, probs, loss: lossesFor(sample.cands), clock: sample.clock });
    heros.push(sample.heroIdx);
    probsList.push(probs);
  }
  const hero = severity(samples.map(heroLoss).filter((value) => Number.isFinite(value)));
  const ungatedSim = simulateMoves(positions, { temperature: options.temperature, seeds: options.seeds, gate: null });
  const ungated = severity(ungatedSim.flat);

  let step1Best = { floor: DEFAULT_V2_CALIBRATION.floor, leak: DEFAULT_V2_CALIBRATION.leak, distance: Infinity };
  let gatedStats = ungated;
  /** The simulation behind `gatedStats` — the configuration that actually won, so its draws can be re-read. */
  let gatedSim = ungatedSim;
  const sweep: GateSweepRow[] = [];
  for (const floor of SWEEP_FLOORS) {
    for (const leak of SWEEP_LEAKS) {
      const gate = { floor, leak, blunderLevel: 0, missMode: 'max' as const };
      const sim = simulateMoves(positions, { temperature: options.temperature, seeds: options.seeds, gate });
      const stats = severity(sim.flat);
      const distance = histDistance(hero, stats);
      sweep.push({ floor, leak, blunderLevel: 0, distance });
      if (distance < step1Best.distance) {
        step1Best = { floor, leak, distance };
        gatedStats = stats;
        gatedSim = sim;
      }
    }
  }

  const miss = fitMissRates(options.missSamples, { floor: step1Best.floor, nMotifs: options.nMotifs, pseudo: 20 });
  const missSource = {
    missRates: miss.missRates, missGlobal: miss.missGlobal, useMotifs: true, calibrated: true,
  };
  let best = { floor: step1Best.floor, leak: step1Best.leak, blunderLevel: 0, distance: step1Best.distance, stats: gatedStats };
  for (const blunderLevel of SWEEP_BLUNDER_LEVELS) {
    for (const leak of [0, step1Best.leak]) {
      const gate = { floor: step1Best.floor, leak, blunderLevel, missMode: 'max' as const };
      const sim = simulateMoves(positions, { temperature: options.temperature, seeds: options.seeds, gate, miss: missSource });
      const stats = severity(sim.flat);
      const distance = histDistance(hero, stats);
      sweep.push({ floor: step1Best.floor, leak, blunderLevel, distance });
      if (distance < best.distance) {
        best = { floor: step1Best.floor, leak, blunderLevel, distance, stats };
        gatedStats = stats;
        gatedSim = sim;
      }
    }
  }

  return {
    calibration: {
      floor: best.floor,
      leak: best.leak,
      typicalLoss: Number(meanHeroLoss(options.missSamples).toFixed(2)),
      blunderLevel: best.blunderLevel,
      missMode: 'max',
      useMotifMiss: true,
      // The fitted rates are play rates; dividing by the model probability is what keeps the realised rate
      // equal to the player's instead of discounting it twice.
      missCalibrated: best.blunderLevel > 0,
    },
    sweep: sweep.sort((a, b) => a.distance - b.distance),
    hero,
    botUngated: ungated,
    botGated: gatedStats,
    played: playedAgreement(gatedSim.picks, probsList, heros),
    miss,
    beatsUngated: best.distance <= histDistance(hero, ungated) + 1e-9,
  };
}

/**
 * The per-position rows behind a model's reported agreement, for the builder's held-out draw table.
 *
 * It re-derives the evaluation split with the same `splitByGame` the build used (and the same
 * "too few games ⇒ evaluate on train, and say so" fallback), then scores the honest candidate view — so a row
 * can never disagree with the numbers in the report above it. Nothing here is persisted: the model stores
 * scalars only, because 400 rows of board positions do not belong in a bot profile.
 */
export function heldOutAgreementRows(samples: V2Analyzed[], model: V2Model, holdoutFraction = 0.25): AgreementRow[] {
  const layout = layoutOfModel(model);
  const { train, holdout } = splitByGame(samples, holdoutFraction);
  // Mirror the build's fallback: never evaluate on an empty set (a collapsed grouping can empty either side).
  const evaluationSet = holdout.length >= 2 && train.length > 0 ? holdout : (train.length ? train : samples);
  const honest = buildDataset(evaluationSet, layout, model.cfg, false);
  return agreementStats(honest, evaluationSet, Float64Array.from(model.w)).rows;
}

export type BuildV2Options = {
  cfg?: V2FeatureConfig;
  /** Motif vocabulary the weights are fitted against (defaults to the app's 30). */
  motifIds?: string[];
  /** Tune the motif L2 strength by game-grouped 3-fold CV (slower, and the honest thing to do). */
  tuneMotifLambda?: boolean;
  holdoutFraction?: number;
  depth: number;
  multipv: number;
  discover: number;
  skipMoves: number;
  /** 0-100 slider that becomes the sampler's temperature. */
  randomness?: number;
  seeds?: number[];
  onProgress?: (stage: string, done: number, total: number) => void;
};

const nextTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Human labels for a motif vocabulary, resolved back to the app's current catalogue. */
export function labelsFor(motifIds: string[]): string[] {
  return motifIds.map((id) => {
    const index = MOTIF_IDS.indexOf(id);
    return index >= 0 ? MOTIF_LABELS[index] : id;
  });
}

/** The layout a saved model must be read with — its own motif order, never the current one. */
export function layoutOfModel(model: V2Model): Layout {
  return makeLayout(model.motifIds, labelsFor(model.motifIds));
}

function topMotifsOf(model: Model, layout: Layout, motifIds: string[]): V2Report['topMotifs'] {
  return motifIds
    .map((id, index) => ({
      id,
      label: labelsFor([id])[0],
      weight: model.w[layout.offA + index] ?? 0,
      phaseShift: model.w[layout.baseF + layout.offA + index] ?? 0,
    }))
    .filter((entry) => Math.abs(entry.weight) > 1e-6 || Math.abs(entry.phaseShift) > 1e-6)
    .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight))
    .slice(0, 12);
}

/** How much weight each preference family ended up carrying, for the "what did it learn" summary. */
function learnedFamilies(model: Model, layout: Layout): V2Report['learned'] {
  const sumAbs = (from: number, to: number) => {
    let total = 0;
    for (let index = from; index < to; index++) total += Math.abs(model.w[index] ?? 0);
    return Number(total.toFixed(2));
  };
  return [
    { name: 'Engine evaluation', weight: sumAbs(layout.offSf, layout.offSf + 16) },
    { name: 'Search trajectory', weight: sumAbs(layout.offSf + 16, layout.offMove) },
    { name: 'Move types', weight: sumAbs(layout.offMove, layout.offA) },
    { name: 'Motifs after the move', weight: sumAbs(layout.offA, layout.offB) },
    { name: 'Motifs at end of PV', weight: sumAbs(layout.offB, layout.offCtx) },
    { name: 'Phase shifts', weight: sumAbs(layout.baseF, layout.offProgress) },
  ].filter((entry) => entry.weight > 1e-6);
}

/**
 * Fit a complete, frozen model from sampled positions: train on ~75 % of the games, score the held-out
 * games honestly, measure the realism gate on them, and pack the report the builder shows.
 *
 * Every expensive step yields to the event loop first, so the builder can paint its progress instead of
 * freezing the tab for the whole build.
 */
export async function fitV2Model(samples: V2Analyzed[], options: BuildV2Options): Promise<V2Model> {
  const motifIds = options.motifIds ?? MOTIF_IDS;
  const layout = makeLayout(motifIds, labelsFor(motifIds));
  const cfg = options.cfg ?? V2_CFG_ALL;
  // A split can hand every game to the holdout — a collection whose games all share one grouping key (the
  // reported case: an exported tournament where every game carries `Site "Local browser"`), or a single game
  // whose hash lands in the holdout bucket. Training on an empty set returns an all-zero model: no engine
  // weights, no motifs, and a bot that only ever copies Stockfish's first move. When that happens, train on
  // everything and score on everything, and let the report say the number is not held out.
  let { train, holdout } = splitByGame(samples, options.holdoutFraction ?? 0.25);
  if (!train.length) { train = samples; holdout = []; }
  const progress = options.onProgress ?? (() => {});
  const temperature = temperatureOf(options.randomness);
  const seeds = options.seeds ?? [101, 202, 303, 404, 505];

  progress('Fitting the model', 0, 3);
  await nextTick();
  const fitted = fitModel(train, layout, cfg, {
    tuneMotif: options.tuneMotifLambda ? [5, 10, 25, 50, 100] : undefined,
    folds: 3,
  });

  progress('Scoring the held-out games', 1, 3);
  await nextTick();
  // With only a handful of games the hash split can hand everything to training; then the numbers below are
  // measured on the training split and the report says so instead of pretending.
  const evaluationSet = holdout.length >= 2 ? holdout : train;
  const honest = buildDataset(evaluationSet, layout, cfg, false);
  const weight = Float64Array.from(fitted.model.w);
  const evaluation = evaluateModel(honest, weight);
  // The distribution view of the same positions: how far down the weight list the player's move sits, and
  // whether it is inside the sets that carry 50 / 75 / 90 % of the model's mass. Its `top1` is the same
  // statistic as `evaluation.acc` (same dataset, same weights), so the report has one source for it.
  const agreement = agreementStats(honest, evaluationSet, weight);
  let sfHits = 0;
  for (let index = 0; index < honest.nS; index++) if (honest.heroIdx[index] === 0) sfHits += 1;

  progress('Measuring the realism gate', 2, 3);
  await nextTick();
  const tuning = tuneGateOnHoldout(evaluationSet, fitted.model, layout, {
    temperature, seeds, nMotifs: layout.nMotifs, missSamples: train,
  });

  const gamesIn = (list: V2Analyzed[]) => new Set(list.map((sample) => sample.gameId)).size;
  const report: V2Report = {
    ranAt: new Date().toISOString(),
    gamesTrain: gamesIn(train),
    positionsTrain: train.length,
    gamesHoldout: gamesIn(holdout),
    positionsHoldout: holdout.length,
    evaluationSet: holdout.length >= 2 ? 'holdout' : 'train',
    skipMoves: options.skipMoves,
    holdoutAgreement: agreement.stats.top1,
    sfTop1Agreement: honest.nS ? sfHits / honest.nS : 0,
    holdoutNll: evaluation.nll,
    agreement: {
      inPool: agreement.stats.inPool,
      coverage: agreement.stats.coverage,
      played: tuning.played.share,
      playedInside: tuning.played.insideSet75,
      meanHeroProb: agreement.stats.meanHeroProb,
      meanHeroRank: agreement.stats.meanHeroRank,
    },
    cvFoldCount: fitted.cvCurve ? 3 : 0,
    cvFolds: fitted.cvCurve ?? [],
    cvBest: fitted.cvNll ?? null,
    gateSweep: tuning.sweep.slice(0, 24),
    gateBeatsUngated: tuning.beatsUngated,
    severityHero: tuning.hero,
    severityBotUngated: tuning.botUngated,
    severityBotGated: tuning.botGated,
    topMotifs: topMotifsOf(fitted.model, layout, motifIds),
    learned: learnedFamilies(fitted.model, layout),
  };
  progress('Packing the model', 3, 3);
  return {
    version: 1,
    cfg,
    motifIds,
    w: fitted.model.w,
    lam: fitted.lam,
    depth: options.depth,
    multipv: options.multipv,
    discover: options.discover,
    calibration: tuning.calibration,
    missRates: tuning.miss.missRates,
    missGlobal: tuning.miss.missGlobal,
    missCounts: tuning.miss.missCounts,
    report,
  };
}
