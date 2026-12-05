/**
 * The realism gate: what stops a model of "the average move" from being a model of "always the average".
 *
 * A candidate whose win% loss exceeds `floor` is *bad*. Bad candidates are removed unless the player's own
 * fitted sloppiness keeps them: a fixed `leak` probability, or a motif-blindness miss (the refutation was
 * hidden in the PV, and this player does not calculate it). The gate is what turns a distribution over moves
 * into a distribution over *move quality* — the thing the artifact's tournament measured.
 *
 * Two invariants matter and are asserted by tests: the best candidate (loss 0) is never removed, and a
 * live-discovered candidate (a cheap heuristic addition to the pool) can never leak or blind-pass — it is
 * only playable when the engine itself says it is within the floor.
 */
import { hiddenMotifIndices, keepProbability, missRateFor, type MissSource } from './blindness';
import { lossesFor } from './calibration';
import { materialError, type MaterialGateConfig, type MaterialProfile } from './material';
import type { MissMode, V2Calibration, V2Cand } from './types';

export type GateConfig = {
  /** Win% points (0..100). */
  floor: number;
  /** 0..1 chance a below-floor candidate is played anyway. */
  leak: number;
  /** 0..2 multiplier on the fitted miss rates; 0 disables blindness entirely. */
  blunderLevel: number;
  missMode: MissMode;
  /**
   * Material banding, applied alongside the win% floor: a line that ends down material is a *material error*
   * whether or not its win% loss cleared the blunder floor, and its own band then decides whether it is played.
   * An error a human would see at once survives less often than one whose material bill only comes due deep in
   * the line. Absent (or `floor` 0) leaves the gate exactly as it was.
   */
  material?: MaterialGateConfig;
};

export type GateDecision = {
  index: number;
  loss: number;
  reason: 'floor' | 'noticed' | 'leak' | 'blind' | 'material' | 'mate';
  hidden: number[];
  missRate: number;
  survived: boolean;
  /** Set when the material gate was consulted for this candidate. */
  material?: { band: number; deficit: number; winLoss: number; gate: number; leak: number };
  /** Mover-POV plies to being mated on this line, set when the mate tier removed it (`mate −1` = mated in 1). */
  mate?: number;
};

export type GateResult = {
  kept: number[];
  removed: GateDecision[];
  missed: GateDecision[];
  bad: GateDecision[];
};

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** Resolve the gate parameters, preferring explicit options over the model's frozen calibration. */
export function resolveGateConfig(
  options: { floor?: number; leak?: number; blunderLevel?: number; missMode?: MissMode },
  calibration?: V2Calibration,
): GateConfig | null {
  if (options.floor === undefined && options.leak === undefined && options.blunderLevel === undefined && !calibration) return null;
  // Units are the gate's own: floor in win% points, leak in 0..1, blunderLevel in 0..2. The bot converts its
  // 0..100 sliders before calling this, so a stored profile and a live slider can never disagree about them.
  return {
    floor: options.floor ?? calibration?.floor ?? 20,
    leak: clamp01(options.leak ?? calibration?.leak ?? 0),
    blunderLevel: Math.min(2, Math.max(0, options.blunderLevel ?? calibration?.blunderLevel ?? 0)),
    missMode: options.missMode ?? calibration?.missMode ?? 'max',
  };
}

/**
 * Apply the gate to one position's candidate list.
 *
 * `rnd` is called a fixed number of times per bad candidate (one for the leak, one for the miss), so two
 * gate configurations compared on the same seed stay comparable. `material` carries one profile per candidate
 * (from `materialProfile`) and is only read when `cfg.material` is set; the material band replaces the generic
 * leak for that candidate, so a shallow material loss is blocked more often than a deep one.
 *
 * Three tiers, in order: **mate** (a line that gets mated, while anything is not mated — never played, never
 * leaked), **material** (a line that ends down material, banded by where the deficit first shows), and the
 * win% **floor** with its leak/blindness routes.
 */
export function applyGate(
  cands: V2Cand[],
  cfg: GateConfig,
  miss: MissSource,
  ctx: { clock?: number },
  rnd: () => number,
  material?: (MaterialProfile | null)[],
): GateResult {
  if (!cands.length) return { kept: [], removed: [], missed: [], bad: [] };
  const losses = lossesFor(cands);
  const nClose = losses.filter((loss) => loss <= 10).length;
  const bestCp = cands[0]?.cp ?? 0;
  const nMotifs = miss.missRates?.length ?? 0;
  /**
   * The mate tier. The legacy path has always excluded "a move that allows mate while any alternative exists";
   * the v2 pool did not, and in a lost position that turns the pool into noise: Stockfish gives every
   * "mated in 1" line the *same* score, so its order among them is tie-break luck, not judgement. Measured
   * 2026-12-06 on `2kr1r2/Bpp5/2p2n1p/P3p3/4P3/2R2pP1/1PP1q2P/2Q2RK1 w - - 0 23`: **29 of the 34 legal moves
   * are `#-1`**, `Rxc6` ranks 33/34 at depth 10 and 11/34 at depth 12 in a cold engine, and a warm one (a game
   * reuses a worker) put it 7th — which is how the bot played it as "SF #7" while the inspector could not
   * reproduce the rank. `mate` is mover-POV, so a negative value is the ply at which *we* are mated.
   */
  const matePly = cands.map((candidate) => {
    const mate = candidate.mate;
    return typeof mate === 'number' && mate < 0 ? -mate : 0;
  });
  // Nothing to prefer a mate-free line over if every line gets mated: then the tier stands down.
  const mateFree = matePly.some((ply) => ply === 0);
  const kept: number[] = [];
  const removed: GateDecision[] = [];
  const missed: GateDecision[] = [];
  const bad: GateDecision[] = [];
  for (let index = 0; index < cands.length; index++) {
    // A mated line is never played while a line that is not mated exists — and it is not a mistake the player's
    // sloppiness may reproduce either, because every mated line scores the same and the engine's rank for it is
    // arbitrary. This is the same rule the legacy path applies to `allowsMate`.
    if (mateFree && matePly[index] > 0) {
      const decision: GateDecision = {
        index, loss: losses[index], reason: 'mate', hidden: [], missRate: 0, survived: false, mate: matePly[index],
      };
      bad.push(decision);
      removed.push(decision);
      continue;
    }
    // The material gate is its own dimension: it does not wait for the win% floor, because a line that ends
    // two pawns down is a material error even when the engine thinks the position was already lost anyway.
    // No candidate needs exempting from it: every loss here is measured against `cands[0]`, so the engine's own
    // first line has loss 0 and can never clear a positive floor — a sound sacrifice it rates best always
    // survives, which is also what guarantees the bot still has a move.
    const banded = materialError(material?.[index], cfg.material, losses[index]);
    const materialApplies = banded !== null;
    if (losses[index] <= cfg.floor && !materialApplies) {
      kept.push(index);
      continue;
    }
    const hidden = nMotifs ? hiddenMotifIndices(cands[index], nMotifs) : [];
    const base = missRateFor(hidden, miss, cfg.missMode);
    const effective = keepProbability(
      base, miss.modelProbs?.[index] ?? 0, { clock: ctx.clock, nClose, bestCp }, cfg.blunderLevel, miss.calibrated === true,
    );
    // Fixed number of uniforms per candidate that enters the gate, so gate configurations are comparable on
    // one seed. For a material error the band *is* the leak — and the only route: a material bill that shows
    // up at ply 4 is not a calculation miss, so motif blindness cannot rescue it.
    const leakDraw = rnd();
    const missDraw = rnd();
    const leakChance = materialApplies ? banded.leak : cfg.leak;
    let survived = false;
    let reason: GateDecision['reason'] = cfg.blunderLevel > 0 ? 'noticed' : 'floor';
    const discovered = cands[index].discovered === true;
    if (discovered) reason = 'floor';
    if (materialApplies) reason = 'material';
    if (!discovered && leakChance > 0 && leakDraw < leakChance) {
      survived = true;
      reason = 'leak';
    } else if (!discovered && !materialApplies && effective > 0 && missDraw < effective) {
      survived = true;
      reason = 'blind';
    }
    const decision: GateDecision = {
      index, loss: losses[index], reason, hidden, missRate: materialApplies ? 0 : effective, survived,
      ...(banded ? { material: banded } : {}),
    };
    bad.push(decision);
    if (survived) {
      kept.push(index);
      missed.push(decision);
    } else {
      removed.push(decision);
    }
  }
  // Invariant: the best move always survives — the bot must always have something to play.
  if (!kept.length) {
    let best = 0;
    for (let index = 1; index < cands.length; index++) if (losses[index] < losses[best]) best = index;
    kept.push(best);
  }
  kept.sort((a, b) => a - b);
  return { kept, removed, missed, bad };
}
