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
import { layoutOfModel } from './fit';
import { rankCandidates } from './model';
import { analyseCandidates, trajectoryDepthsFor } from './pipeline';
import { applyGate, type GateConfig } from './gate';
import { normalizeSubset, sampleIndex, temperatureOf } from './sampling';
import type { V2Model } from './persisted';
import type { V2Cand, V2EngineLine } from './types';

/** The slice of `BrowserEngine` the policy needs (so tests can pass a fake). */
export type V2Engine = {
  searchScored(
    fen: string, depth: number, multipv: number, maxTimeMs: number,
    options?: { wantPv?: boolean; trajDepths?: number[] },
  ): Promise<{ best: string | null; lines: ScoredLine[]; complete: boolean }>;
};

export type V2DecideInput = {
  fen: string;
  color: 'w' | 'b';
  model: V2Model;
  engine: V2Engine;
  /** Wall-clock budget for the whole engine pass, in milliseconds. */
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
  gate: { floor: number; leak: number; blunderLevel: number; removed: number; missed: number };
  /** Candidates whose move would recreate a position from the game so far. */
  repetitions: number[];
};

/** Convert one engine line to the model's convention: mover-POV centipawns, mates at ±(3000 − 10n). */
export function toModelLine(line: ScoredLine, turn: 'w' | 'b', depth: number): V2EngineLine {
  const sign = turn === 'w' ? 1 : -1;
  if (line.whiteMate !== null) {
    const moverMate = line.whiteMate * sign;
    const cp = moverMate > 0
      ? 3000 - Math.min(99, moverMate) * 10
      : -3000 + Math.min(99, Math.abs(moverMate)) * 10;
    return { uci: line.uci, cp, mate: moverMate, depth, pv: line.pv, ...(line.sh ? { sh: line.sh } : {}) };
  }
  return { uci: line.uci, cp: line.whiteCp * sign, depth, pv: line.pv, ...(line.sh ? { sh: line.sh } : {}) };
}

/**
 * Wrap the live engine so it speaks the model's units, and keep a running budget: the main pass gets most of
 * the move, the follow-up calls (discovery scan, `searchmoves` batch) share what is left. Every call is
 * floored at a usable minimum so a slow machine degrades to a shallower pass instead of no move.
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
      const share = options.searchmoves?.length ? 0.35 : options.trajDepths?.length ? 0.6 : 0.25;
      const slice = Math.max(120, Math.min(remaining, Math.max(150, budgetMs * share)));
      const result = await engine.searchScored(fen, options.depth, options.multipv, slice, {
        wantPv: options.wantPv ?? true,
        ...(options.trajDepths?.length ? { trajDepths: options.trajDepths } : {}),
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

export async function decideV2Move(input: V2DecideInput): Promise<V2Decision> {
  const model = input.model;
  const layout = layoutOfModel(model);
  const rng = input.rng ?? Math.random;
  const floor = input.floor ?? model.calibration.floor;
  const gateConfig: GateConfig = {
    floor,
    // Sliders arrive as 0-100; the gate wants 0..1 and 0..2 so a stored profile and a live slider agree.
    leak: Math.min(1, Math.max(0, (input.leakPercent ?? model.calibration.leak * 100) / 100)),
    blunderLevel: Math.min(2, Math.max(0, (input.blunderLevelPercent ?? (model.calibration.blunderLevel ?? 0) * 50) / 50)),
    missMode: model.calibration.missMode ?? 'max',
  };
  const needBlindness = gateConfig.blunderLevel > 0
    && model.calibration.useMotifMiss !== false && model.missRates.length > 0;
  // End-of-PV motifs are needed either as features or to know which refutation the player fails to see.
  const needB = model.cfg.motifB === true || needBlindness;

  const analyser = createPlayAnalyser(input.engine, input.budgetMs, input.onActivity, input.shouldAbort);
  const { cands } = await analyseCandidates(input.fen, input.color, analyser, {
    depth: model.depth,
    multipv: model.multipv,
    trajDepths: model.cfg.traj ? trajectoryDepthsFor(model.depth) : undefined,
    needB,
    discover: model.discover,
  });
  if (!cands.length) throw new Error('The engine returned no candidate moves.');

  const root = {
    fen: input.fen, color: input.color, prevUci: '', prevHeroUci: '', clock: (input.remainingClockMs ?? 0) / 1000,
  };
  const { probs } = rankCandidates(model, root, cands, layout);
  const weighted = probs.slice();

  // Repetition prior: a memoryless model loops whenever the engine keeps offering the same move. The player
  // repeats rarely, so repeating is discounted rather than forbidden.
  const repeatFactor = Math.min(1, Math.max(0, (input.repeatPenaltyPercent ?? 0) / 100));
  const repetitions: number[] = [];
  if (repeatFactor > 0 && input.positions?.length) {
    const seen = new Set(input.positions);
    const board = new Chess(input.fen);
    for (let index = 0; index < cands.length; index++) {
      try {
        board.move({ from: cands[index].uci.slice(0, 2), to: cands[index].uci.slice(2, 4), promotion: cands[index].uci[4] });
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
  const gate = applyGate(cands, gateConfig, {
    missRates: needBlindness ? model.missRates : undefined,
    missGlobal: model.missGlobal,
    useMotifs: model.calibration.useMotifMiss !== false,
    calibrated: model.calibration.missCalibrated === true,
    modelProbs: weighted,
  }, { clock: clockSeconds }, rng);

  const subset = normalizeSubset(weighted, gate.kept);
  const temperature = input.deterministic ? 0 : temperatureOf(input.randomness);
  const chosenIndex = gate.kept[Math.max(0, sampleIndex(subset, temperature, rng))];

  const sfRank = cands[chosenIndex].rank;
  const rankLabel = sfRank > 0 ? `SF #${sfRank}` : 'outside the SF list';
  const blind = gate.missed.filter((decision) => decision.reason === 'blind').length;
  const chosenLoss = gate.bad.find((decision) => decision.index === chosenIndex)?.loss ?? 0;
  const band = bandOf(chosenLoss);
  const note = [
    'model v2',
    `${(weighted[chosenIndex] * 100).toFixed(0)}%`,
    rankLabel,
    `gate ${floor}${gate.removed.length ? ` (−${gate.removed.length}${blind ? `, ${blind} missed` : ''})` : ''}`,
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
      removed: gate.removed.length, missed: gate.missed.length,
    },
    repetitions,
  };
}
