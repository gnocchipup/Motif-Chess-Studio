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
import { bandFor, materialError, poolBestDeficit, type MaterialBand, type MaterialGateConfig, type MaterialProfile } from './material';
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
  /**
   * The same three bands applied to **mates**: a line that gets mated is banded by how many plies away the mate
   * is (`2·n − 1` for "mated in n"), so a mate a human would see at once is blocked far more often than one that
   * only lands deep in the line. This is deliberately *not* part of `material` — the material floor is a win%
   * threshold and the bands are a separate axis, so turning the material floor off must not turn mate banding
   * off. Absent means `gate` 1 everywhere: a mated line is never played (the pre-banding behaviour).
   */
  mate?: { gate: Record<MaterialBand, number> };
};

export type GateDecision = {
  index: number;
  loss: number;
  reason: 'floor' | 'noticed' | 'leak' | 'blind' | 'material' | 'mate';
  hidden: number[];
  missRate: number;
  survived: boolean;
  /**
   * The banded chance this candidate had of being played (0..1) when the mate or material tier applied — its
   * *only* route back: neither the leak slider nor motif blindness is consulted for a banded line.
   */
  bandLeak?: number;
  /** Set when the material gate was consulted for this candidate. */
  material?: { band: number; deficit: number; winLoss: number; gate: number; leak: number };
  /** Moves to being mated on this line (mover POV), set whenever the mate tier applied — `5` = mated in 5. */
  mate?: number;
  /** The band the mate distance fell in (4 / 8 / 12), when `mate` is set. */
  mateBand?: MaterialBand;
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
 * Two banded tiers ride alongside the win% floor, on one axis — **how early the trouble shows**: a line that gets
 * **mated** is banded by the mate's distance, a line that ends down **material** by where its deficit first
 * appears, and the strictest reading decides. A banded line has exactly one route back into play, its band's
 * leak; neither the leak slider nor motif blindness is consulted for it. Everything else is the win% **floor**
 * with its leak/blindness routes.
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
  // The material reference: the best material outcome available in this pool. A material error is a move that ends
  // further down than that — a reading that does not depend on which losing move the engine happened to rank first.
  const bestDeficit = cfg.material ? poolBestDeficit(material ?? []) : 0;
  /**
   * The mate tier, banded like the material tier. The legacy path has always excluded "a move that allows mate
   * while any alternative exists", and the v2 pool had no such rule at all — which in a lost position turns the
   * pool into noise, because Stockfish gives every "mated in 1" line the *same* score: its order among them is
   * tie-break luck, not judgement. Measured 2026-12-06 on
   * `2kr1r2/Bpp5/2p2n1p/P3p3/4P3/2R2pP1/1PP1q2P/2Q2RK1 w - - 0 23`: **29 of the 34 legal moves are `#-1`**,
   * `Rxc6` ranks 33/34 at depth 10 and 11/34 at depth 12 in a cold engine, and a warm one (a game reuses a
   * worker) put it 7th — which is how the bot played it as "SF #7" while the inspector could not reproduce the
   * rank.
   *
   * `cand.mate` is mover-POV **moves**, so "mated in n" is `2n − 1` plies from here, which is the axis the
   * material bands already use: 1–2 moves → ply ≤ 4, 3–4 → ≤ 8, 5+ → ≤ 12. The band's block chance is the only
   * route a mated line has back into play, exactly like a material error.
   */
  const mateMoves = cands.map((candidate) => {
    const mate = candidate.mate;
    return typeof mate === 'number' && mate < 0 ? -mate : 0;
  });
  // Nothing to prefer a mate-free line over if every line gets mated: then the tier stands down.
  const mateFree = mateMoves.some((moves) => moves === 0);
  const kept: number[] = [];
  const removed: GateDecision[] = [];
  const missed: GateDecision[] = [];
  const bad: GateDecision[] = [];
  for (let index = 0; index < cands.length; index++) {
    // Both banded tiers, side by side. Mate distance and material deficit are the same axis (how early the
    // trouble shows) and the strictest reading wins: a queen hung at ply 2 inside a mate-in-5 can never leak
    // faster than the ply-4 band allows, because a human would see the queen.
    const mated = mateFree && mateMoves[index] > 0;
    const mateBand: MaterialBand | null = mated ? bandFor(2 * mateMoves[index] - 1) : null;
    // No `cfg.mate` (an old profile, or a unit test that only cares about the floor) means "block every mated
    // line", which is the pre-banding behaviour.
    const mateKeep = mateBand ? 1 - clamp01(cfg.mate?.gate[mateBand] ?? 1) : 1;
    const banded = materialError(material?.[index], cfg.material, losses[index], bestDeficit);
    const materialKeep = banded ? banded.leak : 1;
    const bandedApplies = mated || banded !== null;
    // The binding tier is the one with the smaller keep; material wins a tie, because its band is the more
    // specific story (a named deficit at a named ply).
    const bandKeep = Math.min(mateKeep, materialKeep);
    const bandReason: GateDecision['reason'] = banded && materialKeep <= mateKeep ? 'material' : 'mate';
    if (!bandedApplies && losses[index] <= cfg.floor) {
      kept.push(index);
      continue;
    }
    const hidden = nMotifs ? hiddenMotifIndices(cands[index], nMotifs) : [];
    const base = missRateFor(hidden, miss, cfg.missMode);
    const effective = keepProbability(
      base, miss.modelProbs?.[index] ?? 0, { clock: ctx.clock, nClose, bestCp }, cfg.blunderLevel, miss.calibrated === true,
    );
    // Fixed number of uniforms per candidate that enters the gate, so gate configurations are comparable on
    // one seed. For a banded line the band *is* the leak — and the only route: a mate or a material bill that
    // shows at ply 4 is not a calculation miss, so motif blindness cannot rescue it.
    const leakDraw = rnd();
    const missDraw = rnd();
    const leakChance = bandedApplies ? bandKeep : cfg.leak;
    let survived = false;
    let reason: GateDecision['reason'] = cfg.blunderLevel > 0 ? 'noticed' : 'floor';
    const discovered = cands[index].discovered === true;
    if (discovered) reason = 'floor';
    if (bandedApplies) reason = bandReason;
    if (!discovered && leakChance > 0 && leakDraw < leakChance) {
      survived = true;
      reason = 'leak';
    } else if (!discovered && !bandedApplies && effective > 0 && missDraw < effective) {
      survived = true;
      reason = 'blind';
    }
    const decision: GateDecision = {
      index, loss: losses[index], reason, hidden, missRate: bandedApplies ? 0 : effective, survived,
      ...(bandedApplies ? { bandLeak: bandKeep } : {}),
      ...(banded ? { material: banded } : {}),
      ...(mated ? { mate: mateMoves[index], mateBand: mateBand! } : {}),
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
