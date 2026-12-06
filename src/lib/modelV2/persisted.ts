/**
 * The frozen, JSON-safe BinProp v2 model that lives on a bot profile.
 *
 * Everything a bot needs at play time is here — weights, the motif vocabulary they refer to, the search
 * settings they were fitted with, the realism gate and the measured report — so a saved profile cannot
 * drift away from the model it was built with.
 */
import { makeLayout, type V2FeatureConfig } from './layout';
import type { Lambdas } from './model';
import type { SeverityStats } from './calibration';
import type { V2Calibration } from './types';

export type V2Report = {
  ranAt: string;
  /** Games and positions that went into the training split. */
  gamesTrain: number;
  positionsTrain: number;
  /** Games and positions held out of training entirely, and scored honestly. */
  gamesHoldout: number;
  positionsHoldout: number;
  /** Which split the agreement/severity numbers below were measured on. */
  evaluationSet: 'holdout' | 'train';
  /** Full moves skipped at the start (the opening book's job). */
  skipMoves: number;
  /** Share of held-out positions whose move the model ranks first, and the "always SF #1" baseline. */
  holdoutAgreement: number;
  sfTop1Agreement: number;
  holdoutNll: number;
  /**
   * The distribution view of the same held-out positions (see `agreement.ts`): how far down the weight list
   * the player's move actually sits. Optional because reports saved before 2026-12-07 do not carry it.
   */
  agreement?: {
    /** Ceiling: the played move is in the candidate pool at all. */
    inPool: number;
    /** The ladder: share of positions covered, and how many moves the set holds, at 50 / 75 / 90 / 100 %. */
    coverage: { mass: number; share: number; setSize: number }[];
    /** What the bot actually plays once the gate and the temperature draw are applied. */
    played?: number;
    /** Share of those draws that landed inside the 75 % set. */
    playedInside?: number;
    meanHeroProb: number;
    meanHeroRank: number;
  };
  /** Motif L2 strengths tried by game-grouped 3-fold CV, and the one that won. */
  cvFoldCount: number;
  cvFolds: { lam: number; nll: number }[];
  cvBest: number | null;
  /** The measured gate sweep, cheapest first. */
  gateSweep: { floor: number; leak: number; blunderLevel: number; distance: number }[];
  /** True when the chosen gate matched the player's severity table at least as well as no gate. */
  gateBeatsUngated: boolean;
  severityHero: SeverityStats;
  severityBotUngated: SeverityStats;
  severityBotGated: SeverityStats;
  /** The strongest learned preferences, for the builder's report card. */
  topMotifs: { id: string; label: string; weight: number; phaseShift: number }[];
  /** Measured per-phase weight of each preference family, for the "what did it learn" summary. */
  learned: { name: string; weight: number }[];
};

export type V2Model = {
  version: 1;
  cfg: V2FeatureConfig;
  /** Motif order the weight vector was fitted against — never assume the app's current order. */
  motifIds: string[];
  w: number[];
  lam: Lambdas;
  /** The search shape the data was produced with; play must use the same one. */
  depth: number;
  multipv: number;
  discover: number;
  calibration: V2Calibration;
  missRates: number[];
  missGlobal: number;
  missCounts: [number, number][];
  report: V2Report;
};

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const flag = (value: unknown, fallback = false) => (value === undefined ? fallback : value === true);

/**
 * Validate a stored model before it is allowed to play.
 *
 * A v2 bot is *only* its weights, so a half-read model would be worse than no model: the motif order must
 * match the vector length exactly (a reordered catalogue reads as garbage otherwise), every weight must be
 * finite, and the gate must be inside its documented ranges. Anything that fails returns `undefined`, which
 * makes `normalizeBot` fall back to the legacy policy instead of playing a corrupted one.
 */
export function normalizeV2Model(input: unknown): V2Model | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const raw = input as Partial<V2Model>;
  if (raw.version !== 1) return undefined;
  if (!raw.cfg || typeof raw.cfg !== 'object') return undefined;
  if (!Array.isArray(raw.motifIds) || !raw.motifIds.length) return undefined;
  if (raw.motifIds.some((id) => typeof id !== 'string' || !id)) return undefined;
  const motifIds = raw.motifIds as string[];
  const layout = makeLayout(motifIds);
  if (!Array.isArray(raw.w) || raw.w.length !== layout.F) return undefined;
  if (!raw.w.every(isNumber)) return undefined;
  const lam = raw.lam ?? ({} as Partial<Lambdas>);
  const calibration = (raw.calibration ?? {}) as Partial<V2Calibration>;
  const report = raw.report as V2Report | undefined;
  const nMotifs = motifIds.length;
  const missRates = Array.isArray(raw.missRates)
    ? Array.from({ length: nMotifs }, (_, index) => (isNumber(raw.missRates![index]) ? clamp(raw.missRates![index], 0, 1) : 0))
    : new Array<number>(nMotifs).fill(0);
  const missCounts = Array.isArray(raw.missCounts)
    ? Array.from({ length: nMotifs }, (_, index) => {
      const pair = raw.missCounts![index];
      return (Array.isArray(pair) && isNumber(pair[0]) && isNumber(pair[1]) ? [pair[0], pair[1]] : [0, 0]) as [number, number];
    })
    : Array.from({ length: nMotifs }, () => [0, 0] as [number, number]);
  const cfg: V2FeatureConfig = {
    sf: flag(raw.cfg.sf, true),
    traj: flag(raw.cfg.traj),
    move: flag(raw.cfg.move),
    motifA: flag(raw.cfg.motifA),
    motifB: flag(raw.cfg.motifB),
    ctx: flag(raw.cfg.ctx),
    phase: flag(raw.cfg.phase),
    progress: flag(raw.cfg.progress),
  };
  return {
    version: 1,
    cfg,
    motifIds,
    w: raw.w.slice(),
    lam: {
      sf: isNumber(lam.sf) ? lam.sf : 0.5,
      move: isNumber(lam.move) ? lam.move : 1,
      motif: isNumber(lam.motif) ? lam.motif : 25,
      ctx: isNumber(lam.ctx) ? lam.ctx : 2,
      ...(isNumber(lam.phase) ? { phase: lam.phase } : {}),
      ...(isNumber(lam.progress) ? { progress: lam.progress } : {}),
    },
    depth: isNumber(raw.depth) ? clamp(Math.round(raw.depth), 6, 20) : 12,
    multipv: isNumber(raw.multipv) ? clamp(Math.round(raw.multipv), 2, 24) : 10,
    discover: isNumber(raw.discover) ? clamp(Math.round(raw.discover), 0, 12) : 0,
    calibration: {
      floor: isNumber(calibration.floor) ? clamp(calibration.floor, 0, 100) : 20,
      leak: isNumber(calibration.leak) ? clamp(calibration.leak, 0, 1) : 0,
      typicalLoss: isNumber(calibration.typicalLoss) ? Math.max(0, calibration.typicalLoss) : 0,
      blunderLevel: isNumber(calibration.blunderLevel) ? clamp(calibration.blunderLevel, 0, 2) : 0,
      missMode: calibration.missMode === 'noisyOr' ? 'noisyOr' : 'max',
      useMotifMiss: calibration.useMotifMiss !== false,
      missCalibrated: calibration.missCalibrated === true,
    },
    missRates,
    missGlobal: isNumber(raw.missGlobal) ? clamp(raw.missGlobal, 0, 1) : 0,
    missCounts,
    report: report && typeof report === 'object' ? report : emptyReport(),
  };
}

function emptyReport(): V2Report {
  const zero: SeverityStats = { n: 0, over: {}, mean: 0, median: 0, p95: 0, hist: {} };
  return {
    ranAt: new Date(0).toISOString(),
    gamesTrain: 0, positionsTrain: 0, gamesHoldout: 0, positionsHoldout: 0, evaluationSet: 'train',
    skipMoves: 0, holdoutAgreement: 0, sfTop1Agreement: 0, holdoutNll: 0,
    agreement: { inPool: 0, coverage: [], meanHeroProb: 0, meanHeroRank: 0 },
    cvFoldCount: 0, cvFolds: [], cvBest: null, gateSweep: [], gateBeatsUngated: false,
    severityHero: zero, severityBotUngated: zero, severityBotGated: zero, topMotifs: [], learned: [],
  };
}
