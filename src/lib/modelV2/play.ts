/**
 * The BinProp v2 play policy: one ranked engine pass, the learned distribution over it, the realism gate,
 * and a temperature draw.
 *
 * There is deliberately **no tactical search here**. The model's whole point is that the player's choices
 * are a distribution over the engine's candidate list, not the output of our own search filter; the gate is
 * the only thing that removes moves, and it removes them by measured win% cost. A bot that cannot run the
 * engine falls back to the legacy path in `bot.ts` rather than pretending to have a model.
 */
import { Chess } from 'chess.js';
import type { ScoredLine } from '../engine';
import type { MissSource } from './blindness';
import { layoutOfModel } from './fit';
import { rankCandidates } from './model';
import { analyseCandidates, trajectoryDepthsFor } from './pipeline';
import { applyGate, type GateConfig } from './gate';
import { materialProfile, applyMaterialDebt, type MaterialBand, type MaterialProfile } from './material';
import { normalizeSubset, sampleIndex, temperatureOf } from './sampling';
import type { V2Model } from './persisted';
import type { V2Cand, V2EngineLine } from './types';

/** The slice of `BrowserEngine` the policy needs (so tests can pass a fake). */
export type V2Engine = {
  searchScored(
    fen: string, depth: number, multipv: number, maxTimeMs: number,
    options?: { wantPv?: boolean; trajDepths?: number[]; searchmoves?: string[] },
  ): Promise<{ best: string | null; lines: ScoredLine[]; complete: boolean }>;
};

export type V2DecideInput = {
  fen: string;
  color: 'w' | 'b';
  model: V2Model;
  engine: V2Engine;
  /**
   * Wall-clock budget for the ranked pass, in milliseconds. The pass *is* the policy on this path, so it gets
   * all of it; the two cheap follow-ups (discovery scan, off-list pricing) run on small floors instead.
   */
  budgetMs: number;
  /** Milliseconds left on the mover's clock, used by the gate's time-pressure multiplier. */
  remainingClockMs?: number;
  /** FEN keys (first four fields) of positions that already occurred, for the repetition prior. */
  positions?: string[];
  /** 0-100 slider; converted to the sampler's temperature. */
  randomness?: number;
  /** 0-100 slider: chance a below-floor move is replayed anyway (×100). */
  leakPercent?: number;
  /** 0-100 slider: 0 = never miss a refutation, 100 = twice the fitted miss rates. */
  blunderLevelPercent?: number;
  /** 0-100 slider: 0 = ignore repetitions, 100 = never repeat. */
  repeatPenaltyPercent?: number;
  /** 0-100 win%: material deficit a bad move must be worth to count as a material error (0 = off). */
  materialFloorPercent?: number;
  /** 0-100: chance a material error is blocked, by the band where the deficit first appears. */
  materialGate4?: number;
  materialGate8?: number;
  materialGate12?: number;
  /**
   * Centipawns the opponent's last move took from the mover, when that move was a capture. The material gate
   * then measures every line from the parity *before* that capture (see `applyMaterialDebt`), so a move that
   * fails to win the piece back is a material error rather than an invisible one. 0 / absent = not a capture.
   */
  materialDebt?: number;
  floor?: number;
  deterministic?: boolean;
  rng?: () => number;
  shouldAbort?: () => boolean;
  onActivity?: () => void;
};

export type V2Decision = {
  uci: string;
  cands: V2Cand[];
  probs: number[];
  /** Indices the gate left playable. */
  kept: number[];
  chosenIndex: number;
  band: 'top' | 'good' | 'loose' | 'bad';
  note: string;
  gate: { floor: number; leak: number; blunderLevel: number; removed: number; missed: number; mate: number };
  /** Candidates whose move would recreate a position from the game so far. */
  repetitions: number[];
};

/** Convert one engine line to the model's convention: mover-POV centipawns, mates at ±(3000 − 10n). */
export function toModelLine(line: ScoredLine, turn: 'w' | 'b', depth: number): V2EngineLine {
  // `depth` is the realised depth the engine reported for this line; the argument is only the request, and a
  // fake engine in a test may not report one.
  const realised = typeof line.depth === 'number' && line.depth > 0 ? line.depth : depth;
  const sign = turn === 'w' ? 1 : -1;
  if (line.whiteMate !== null) {
    const moverMate = line.whiteMate * sign;
    const cp = moverMate > 0
      ? 3000 - Math.min(99, moverMate) * 10
      : -3000 + Math.min(99, Math.abs(moverMate)) * 10;
    return { uci: line.uci, cp, mate: moverMate, depth: realised, pv: line.pv, ...(line.sh ? { sh: line.sh } : {}) };
  }
  return { uci: line.uci, cp: line.whiteCp * sign, depth: realised, pv: line.pv, ...(line.sh ? { sh: line.sh } : {}) };
}

/**
 * Smallest real budget a v2 decision should run on, in milliseconds.
 *
 * A v2 move costs exactly **one ranked pass** — no tactical search, nothing else — so a starved pass does not
 * make the bot faster, it makes it a worse bot: a shallower MultiPV list reorders the candidates the model
 * trusts, and this model is essentially "Stockfish #1 in the player's style" (its held-out agreement and the
 * SF-top-1 baseline are the same number). Reported 2026-12-06: a tournament bot played `Rxf2` at 82 % because a
 * 1000 ms "Thorough" cap handed the rank pass only 600 ms and Stockfish led with `Rxf2` there, while the
 * builder's inspector (2.5 s) led with `Rxc1` on the same position. This floor is the inspector's own pass
 * length, so a floored tournament move searches exactly the pass the report describes.
 *
 * Callers apply it *before* their clock clamps (`remaining·.2`, `remaining − 35`) and divide it by Simulation
 * speed, so a real time scramble and a deliberately fast event still win.
 */
export const V2_MIN_BUDGET_MS = 2500;
/** Floor for the depth-4 discovery scan: enough for 24 lines at depth 4, and no more. */
const SCAN_FLOOR_MS = 120;
/** Floor for the batched `searchmoves` call that prices the discovered extras. */
const PRICING_FLOOR_MS = 200;

/**
 * Wrap the live engine so it speaks the model's units, and keep a running budget.
 *
 * The **main ranked pass takes everything that is left** (it is the policy; any share it does not spend is depth
 * the bot never gets), while the discovery scan and the off-list pricing run on small fixed floors. That is a
 * deliberate ~0.3 s overshoot of the budget, and the move note reports the budget it was given so the cost is
 * visible rather than implied.
 */
export function createPlayAnalyser(engine: V2Engine, budgetMs: number, onActivity?: () => void, shouldAbort?: () => boolean) {
  let remaining = Math.max(150, budgetMs);
  return {
    async analyse(
      fen: string,
      options: { depth: number; multipv: number; searchmoves?: string[]; trajDepths?: number[]; wantPv?: boolean },
    ): Promise<V2EngineLine[]> {
      if (shouldAbort?.()) throw new Error('Search cancelled.');
      onActivity?.();
      const started = performance.now();
      const isMain = !!options.trajDepths?.length;
      const isPricing = !!options.searchmoves?.length;
      const slice = isMain
        ? Math.max(120, remaining)
        : isPricing ? PRICING_FLOOR_MS : SCAN_FLOOR_MS;
      const result = await engine.searchScored(fen, options.depth, options.multipv, slice, {
        wantPv: options.wantPv ?? true,
        ...(options.trajDepths?.length ? { trajDepths: options.trajDepths } : {}),
        // The discovery batch must reach the engine, or the extras the pool just found cannot be priced and
        // the bot falls back to the 10 MultiPV lines the model was *not* fitted on.
        ...(options.searchmoves?.length ? { searchmoves: options.searchmoves } : {}),
      });
      if (shouldAbort?.()) throw new Error('Search cancelled.');
      remaining = Math.max(0, remaining - (performance.now() - started));
      const turn = fen.split(' ')[1] === 'b' ? 'b' : 'w';
      return result.lines.map((line) => toModelLine(line, turn, options.depth));
    },
  };
}

/** Win%-loss band of the chosen move, for the move note and the review panel. */
function bandOf(loss: number): V2Decision['band'] {
  if (loss < 5) return 'top';
  if (loss < 10) return 'good';
  if (loss < 20) return 'loose';
  return 'bad';
}

/** The gate sliders as they arrive from a profile or the builder (0-100 where noted). */
export type GateSliderInput = {
  floor?: number;
  leakPercent?: number;
  blunderLevelPercent?: number;
  /** 0-100 win%: the material deficit a bad move must be worth to become a material error (0 = off). */
  materialFloorPercent?: number;
  /** 0-100: chance a material error is blocked, by the ply at which the deficit first appears. */
  materialGate4?: number;
  materialGate8?: number;
  materialGate12?: number;
};

/**
 * Resolve the gate a bot will actually play with: an explicit slider wins, the model's frozen calibration
 * fills the rest. The two flags say whether the blindness data has to be priced at all — end-of-PV motifs
 * are needed either as features or to know which refutation the player fails to see — and whether the
 * material profiles have to be walked from the PVs.
 */
export function gateConfigFor(
  model: V2Model, input: GateSliderInput,
): { config: GateConfig; needBlindness: boolean; needB: boolean; needMaterial: boolean } {
  const materialFloor = Math.min(100, Math.max(0, input.materialFloorPercent ?? 0));
  const band = (value: number | undefined, fallback: number) =>
    Math.min(1, Math.max(0, (value ?? fallback) / 100));
  // One set of bands, two axes: a material error *and* a mate are blocked on the chance of the band where the
  // trouble first shows. They are read whether or not the material floor is on, because the floor is a win%
  // threshold and the bands are about depth — turning the floor off must not turn mate banding off.
  const bands: Record<MaterialBand, number> = {
    4: band(input.materialGate4, 100), 8: band(input.materialGate8, 80), 12: band(input.materialGate12, 60),
  };
  const config: GateConfig = {
    floor: input.floor ?? model.calibration.floor,
    // Sliders arrive as 0-100; the gate wants 0..1 and 0..2 so a stored profile and a live slider agree.
    leak: Math.min(1, Math.max(0, (input.leakPercent ?? model.calibration.leak * 100) / 100)),
    blunderLevel: Math.min(2, Math.max(0, (input.blunderLevelPercent ?? (model.calibration.blunderLevel ?? 0) * 50) / 50)),
    missMode: model.calibration.missMode ?? 'max',
    mate: { gate: bands },
    // A floor of 0 means "leave material alone": the bands only matter once the floor says what an error is.
    ...(materialFloor > 0 ? { material: { floor: materialFloor, gate: bands } } : {}),
  };
  const needBlindness = config.blunderLevel > 0
    && model.calibration.useMotifMiss !== false && model.missRates.length > 0;
  return { config, needBlindness, needB: model.cfg.motifB === true || needBlindness, needMaterial: !!config.material };
}

/**
 * The blindness data the gate reads, resolved once from the model. Shared with the inspector so a report
 * prices the same miss rates (and the same importance-weighting flag) the live policy uses.
 */
export function missSourceFor(model: V2Model, weighted: number[], needBlindness: boolean): MissSource {
  return {
    missRates: needBlindness ? model.missRates : undefined,
    missGlobal: model.missGlobal,
    useMotifs: model.calibration.useMotifMiss !== false,
    calibrated: model.calibration.missCalibrated === true,
    modelProbs: weighted,
  };
}

export type V2PlanInput = GateSliderInput & {
  fen: string;
  color: 'w' | 'b';
  model: V2Model;
  cands: V2Cand[];
  /** FEN keys (first four fields) of positions that already occurred, for the repetition prior. */
  positions?: string[];
  remainingClockMs?: number;
  /** 0-100 slider: 0 = ignore repetitions, 100 = never repeat. */
  repeatPenaltyPercent?: number;
  /** Centipawns the opponent's last move took from the mover (a capture), or 0/absent for none. */
  materialDebt?: number;
  rng?: () => number;
};

/**
 * Everything between the candidate list and the draw: model probabilities, the repetition prior, the
 * realism gate and the renormalised play weights. `decideV2Move` and the builder's position inspector both
 * call this, so what a report shows is literally what the bot would do.
 */
export type V2Plan = {
  /** Model probabilities before the repetition prior. */
  probs: number[];
  /** Probabilities after the repetition discount — what the gate and the move note read. */
  weighted: number[];
  gate: ReturnType<typeof applyGate>;
  /** Candidate indices whose move recreates an earlier position. */
  repetitions: number[];
  config: GateConfig;
  needBlindness: boolean;
  /** One material profile per candidate, when the material gate is on; `null` where the PV could not be read. */
  material?: (MaterialProfile | null)[];
  /** Play weights: `weighted` renormalised over the gate's kept indices. */
  subset: number[];
  repeatFactor: number;
};

export function planV2Candidates(input: V2PlanInput): V2Plan {
  const model = input.model;
  const layout = layoutOfModel(model);
  const rng = input.rng ?? Math.random;
  const { config, needBlindness } = gateConfigFor(model, input);

  const root = {
    fen: input.fen, color: input.color, prevUci: '', prevHeroUci: '', clock: (input.remainingClockMs ?? 0) / 1000,
  };
  const { probs } = rankCandidates(model, root, input.cands, layout);
  const weighted = probs.slice();

  // Repetition prior: a memoryless model loops whenever the engine keeps offering the same move. The player
  // repeats rarely, so repeating is discounted rather than forbidden.
  const repeatFactor = Math.min(1, Math.max(0, (input.repeatPenaltyPercent ?? 0) / 100));
  const repetitions: number[] = [];
  if (repeatFactor > 0 && input.positions?.length) {
    const seen = new Set(input.positions);
    const board = new Chess(input.fen);
    for (let index = 0; index < input.cands.length; index++) {
      try {
        board.move({ from: input.cands[index].uci.slice(0, 2), to: input.cands[index].uci.slice(2, 4), promotion: input.cands[index].uci[4] });
        const key = board.fen().split(' ').slice(0, 4).join(' ');
        board.undo();
        if (seen.has(key)) {
          weighted[index] *= repeatFactor;
          repetitions.push(index);
        }
      } catch { /* an illegal candidate cannot repeat anything */ }
    }
  }

  const clockSeconds = input.remainingClockMs === undefined ? undefined : input.remainingClockMs / 1000;
  // Material is read from the engine's own PVs, once per decision: the gate then bands its block chance by the
  // ply where the deficit first appears, and the inspector shows the same numbers the bot acted on. The opponent's
  // last capture is a debt the root parity cannot show, so it is re-paid here when the best line wins it back.
  const rawMaterial = config.material
    ? input.cands.map((cand) => materialProfile(input.fen, cand.pv, input.color))
    : undefined;
  const material = rawMaterial ? applyMaterialDebt(rawMaterial, input.materialDebt ?? 0) : undefined;
  const gate = applyGate(input.cands, config, missSourceFor(model, weighted, needBlindness), { clock: clockSeconds }, rng, material);

  return {
    probs, weighted, gate, repetitions, config, needBlindness, repeatFactor,
    ...(material ? { material } : {}),
    subset: normalizeSubset(weighted, gate.kept),
  };
}

export async function decideV2Move(input: V2DecideInput): Promise<V2Decision> {
  const model = input.model;
  const rng = input.rng ?? Math.random;
  const { config: gateConfig, needB } = gateConfigFor(model, input);
  const floor = gateConfig.floor;

  const analyser = createPlayAnalyser(input.engine, input.budgetMs, input.onActivity, input.shouldAbort);
  const { cands } = await analyseCandidates(input.fen, input.color, analyser, {
    depth: model.depth,
    multipv: model.multipv,
    trajDepths: model.cfg.traj ? trajectoryDepthsFor(model.depth) : undefined,
    needB,
    discover: model.discover,
  });
  if (!cands.length) throw new Error('The engine returned no candidate moves.');

  const plan = planV2Candidates({
    fen: input.fen,
    color: input.color,
    model,
    cands,
    positions: input.positions,
    remainingClockMs: input.remainingClockMs,
    floor: input.floor,
    leakPercent: input.leakPercent,
    blunderLevelPercent: input.blunderLevelPercent,
    repeatPenaltyPercent: input.repeatPenaltyPercent,
    materialFloorPercent: input.materialFloorPercent,
    materialGate4: input.materialGate4,
    materialGate8: input.materialGate8,
    materialGate12: input.materialGate12,
    materialDebt: input.materialDebt,
    rng,
  });
  const { weighted, gate, repetitions, subset, repeatFactor } = plan;
  const temperature = input.deterministic ? 0 : temperatureOf(input.randomness);
  const chosenIndex = gate.kept[Math.max(0, sampleIndex(subset, temperature, rng))];

  const sfRank = cands[chosenIndex].rank;
  const rankLabel = sfRank > 0 ? `SF #${sfRank}` : 'outside the SF list';
  const blind = gate.missed.filter((decision) => decision.reason === 'blind').length;
  // Material errors the band actually blocked: the note says so, because "the gate removed it" is not the same
  // answer as "its material bill came due too early for this player to miss".
  const materialGated = gate.removed.filter((decision) => decision.reason === 'material').length;
  // Lines that get mated. Counted apart from the floor: in a lost position the pool is mostly these, they all
  // score the same, and a "rank" among them means nothing — so the note must not hide them inside `gate (−n)`.
  const mateGated = gate.removed.filter((decision) => decision.reason === 'mate').length;
  // The win% floor's own removals, so the note does not count the material or mate ones twice.
  const floorGated = gate.removed.length - materialGated - mateGated;
  const chosenLoss = gate.bad.find((decision) => decision.index === chosenIndex)?.loss ?? 0;
  const band = bandOf(chosenLoss);
  // The search that produced the ranking, not the one that was asked for: two passes that disagree about the
  // best move are usually two different depths, and without this the note could not say so.
  const realisedDepth = Math.max(0, ...cands.map((cand) => cand.depth));
  const note = [
    'model v2',
    `${(weighted[chosenIndex] * 100).toFixed(0)}%`,
    rankLabel,
    // Only when the pool grew beyond the MultiPV list: proof that the discovered extras were actually priced.
    ...(cands.length > model.multipv ? [`${cands.length} cand`] : []),
    ...(realisedDepth > 0 ? [`d${realisedDepth}`] : []),
    `gate ${floor}${floorGated ? ` (−${floorGated}${blind ? `, ${blind} missed` : ''})` : ''}`,
    ...(materialGated > 0 ? [`material −${materialGated}`] : []),
    ...(mateGated > 0 ? [`mate −${mateGated}`] : []),
    ...(repetitions.includes(chosenIndex) ? [`repeat ×${repeatFactor.toFixed(2)}`] : []),
    ...(band !== 'top' ? [`−${chosenLoss.toFixed(0)}% win`] : []),
  ].join(' · ');

  return {
    uci: cands[chosenIndex].uci,
    cands,
    probs: weighted,
    kept: gate.kept,
    chosenIndex,
    band,
    note,
    gate: {
      floor, leak: gateConfig.leak, blunderLevel: gateConfig.blunderLevel,
      removed: gate.removed.length, missed: gate.missed.length, mate: mateGated,
    },
    repetitions,
  };
}
