/**
 * "Why would this bot play that?" — the position inspector behind Bot builder v2.
 *
 * It runs the *same* pipeline as the live policy (one ranked engine pass → model probabilities → repetition
 * prior → realism gate) but stops before the temperature draw and reports every step per candidate: what the
 * model wanted, what the gate took away, which motifs the move carries, and which feature family moved its
 * score. The gate is evaluated with a fixed RNG that never leaks, so a report is reproducible and "gated" is
 * the deterministic verdict; `surviveChance` says how often a below-floor move would be kept anyway.
 *
 * Nothing here invents a number: the weights are `w · x` over the model's own rows, the losses are the one
 * Lichess curve the gate uses, and the play weights are `planV2Candidates`' renormalised survivors.
 */
import { Chess } from 'chess.js';
import { hiddenMotifIndices } from './blindness';
import { lossesFor } from './calibration';
import { buildRows } from './features';
import { layoutOfModel } from './fit';
import { phaseLabel, phaseValue, type Layout } from './layout';
import { gateConfigFor, planV2Candidates } from './play';
import { analyseCandidates, trajectoryDepthsFor, type Analyser } from './pipeline';
import { temperatureOf } from './sampling';
import type { V2Model } from './persisted';
import type { Color, V2Cand } from './types';

/** Feature families in `Layout.group` order (0..6). */
export const FAMILY_NAMES = [
  'Engine evaluation', 'Move type', 'Motifs after the move', 'Motifs at end of PV',
  'Clock context', 'Phase shift', 'Mate progress',
] as const;

export type V2FamilyContribution = { name: string; value: number };

/** One motif pill: a motif the candidate turns on, with the weight that activation carries. */
export type V2MotifPill = {
  id: string;
  label: string;
  /** `w` for this motif, with its phase slope applied at this position's phase. */
  weight: number;
  /** True when the motif only appears at the end of the engine's line — the blindness gate's input. */
  hidden: boolean;
};

export type V2CandidateVerdict = 'within' | 'leak' | 'blind' | 'gated';

export type V2CandidateReport = {
  index: number;
  uci: string;
  san: string;
  /** 1-based MultiPV rank; 0 = analysed separately (off-list). */
  rank: number;
  /** True for a move the pool found outside the MultiPV list and priced with `searchmoves`. */
  discovered: boolean;
  cp: number;
  mate?: number;
  /** Mover-POV evaluation label (`+1.20`, `#3`, `-#2`). */
  evalLabel: string;
  /** Win% cost against the best candidate, from the same Lichess curve the gate uses. */
  loss: number;
  /** The model's own probability, before the repetition prior and the gate. */
  weight: number;
  /** Probability after the repetition discount. */
  discounted: number;
  /** Final play probability: renormalised over the gate's survivors; 0 when gated out. */
  playWeight: number;
  kept: boolean;
  verdict: V2CandidateVerdict;
  /** Chance a below-floor move is kept anyway (leak or blindness); 0 inside the floor. */
  surviveChance: number;
  /** Labels of the motifs that are off after the move but on at the end of the PV. */
  hidden: string[];
  pills: V2MotifPill[];
  /** `w · x` split by feature family; the values sum to `score`. */
  contributions: V2FamilyContribution[];
  /** The score the softmax was taken over. */
  score: number;
  /** One sentence on how this candidate's final weight was arrived at. */
  explain: string;
};

export type V2Inspection = {
  fen: string;
  color: Color;
  /** `middlegame` / `late middlegame` / `endgame`, from the model's own phase axis. */
  phase: string;
  candidates: V2CandidateReport[];
  /** Index into `candidates` of the most likely move (argmax of the play weights). */
  favouriteIndex: number;
  summary: {
    n: number;
    withinFloor: number;
    gated: number;
    leaked: number;
    blind: number;
    floor: number;
    leak: number;
    blunderLevel: number;
    temperature: number;
    repeatDiscount: number;
    repeatCount: number;
    /** Deepest line the engine reported, and how many MultiPV lines it produced. */
    engineDepth: number;
    engineLines: number;
  };
  /** Plain-language account of how the final weights were produced. */
  notes: string[];
};

export type V2InspectInput = {
  fen: string;
  color: Color;
  model: V2Model;
  cands: V2Cand[];
  positions?: string[];
  remainingClockMs?: number;
  randomness?: number;
  floor?: number;
  leakPercent?: number;
  blunderLevelPercent?: number;
  repeatPenaltyPercent?: number;
};

export type V2InspectPositionInput = Omit<V2InspectInput, 'color' | 'cands'> & {
  analyser: Analyser;
  /** Extra live-discovered candidates (the play path uses the model's own value; 0 keeps a report quick). */
  discover?: number;
};

const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
const stripPrefix = (name: string) => name.replace(/^\[(after move|end of PV)\] /, '');

/** Mover-POV evaluation label: centipawns, or mate distance when the engine proved one. */
export function evalLabelOf(cand: Pick<V2Cand, 'cp' | 'mate'>): string {
  if (cand.mate !== undefined && cand.mate !== null && cand.mate !== 0) {
    return cand.mate > 0 ? `#${cand.mate}` : `-#${Math.abs(cand.mate)}`;
  }
  const pawns = cand.cp / 100;
  if (Math.abs(pawns) < 0.005) return '0.00';
  return `${pawns > 0 ? '+' : ''}${pawns.toFixed(2)}`;
}

/** Every motif the move turns on, plus the hidden ones, priced with the model's weights at this phase. */
function pillsFor(model: V2Model, layout: Layout, cand: V2Cand, phase: number): V2MotifPill[] {
  const pills: V2MotifPill[] = [];
  const weightAt = (column: number) => (model.w[column] ?? 0) + phase * (model.w[layout.baseF + column] ?? 0);
  for (let motif = 0; motif < layout.nMotifs; motif++) {
    if (cand.bitsA === undefined || ((cand.bitsA >>> motif) & 1) === 0) continue;
    pills.push({
      id: layout.motifIds[motif],
      label: stripPrefix(layout.names[layout.offA + motif]),
      weight: weightAt(layout.offA + motif),
      hidden: false,
    });
  }
  for (const motif of hiddenMotifIndices(cand, layout.nMotifs)) {
    pills.push({
      id: layout.motifIds[motif],
      label: stripPrefix(layout.names[layout.offB + motif]),
      weight: weightAt(layout.offB + motif),
      hidden: true,
    });
  }
  return pills.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));
}

/** `w · x` per feature family for every candidate, using the exact rows the model scores. */
function contributionsOf(model: V2Model, layout: Layout, input: V2InspectInput) {
  const rows = buildRows(
    { fen: input.fen, color: input.color, prevUci: '', prevHeroUci: '', clock: (input.remainingClockMs ?? 0) / 1000 },
    input.cands, layout, model.cfg,
  );
  const out: { score: number; contributions: V2FamilyContribution[] }[] = [];
  for (let row = 0; row < input.cands.length; row++) {
    const byFamily = new Array<number>(FAMILY_NAMES.length).fill(0);
    let score = 0;
    for (let entry = rows.ptr[row]; entry < rows.ptr[row + 1]; entry++) {
      const column = rows.cols[entry];
      const value = rows.vals[entry] * (model.w[column] ?? 0);
      score += value;
      byFamily[layout.group[column] ?? 0] += value;
    }
    out.push({
      score,
      contributions: FAMILY_NAMES.map((name, index) => ({ name, value: byFamily[index] })),
    });
  }
  return out;
}

/**
 * Inspect one position that has already been analysed. Pure and synchronous, so the builder's report and the
 * tests run the identical code.
 */
export function inspectCandidates(input: V2InspectInput): V2Inspection {
  const model = input.model;
  const layout = layoutOfModel(model);
  const temperature = temperatureOf(input.randomness);
  // A fixed RNG that can never leak: `1 < leak` is false for every leak < 1, and `1 < keepProbability` for
  // every fitted rate, so the gate reports its deterministic verdict.
  const plan = planV2Candidates({
    fen: input.fen,
    color: input.color,
    model,
    cands: input.cands,
    positions: input.positions,
    remainingClockMs: input.remainingClockMs,
    floor: input.floor,
    leakPercent: input.leakPercent,
    blunderLevelPercent: input.blunderLevelPercent,
    repeatPenaltyPercent: input.repeatPenaltyPercent,
    rng: () => 1,
  });
  const losses = lossesFor(input.cands);
  const analysed = contributionsOf(model, layout, input);
  const zPhase = phaseValue(input.fen);
  const bad = new Map(plan.gate.bad.map((decision) => [decision.index, decision]));
  const playIndex = new Map<number, number>();
  plan.gate.kept.forEach((candidate, position) => playIndex.set(candidate, plan.subset[position] ?? 0));

  const candidates: V2CandidateReport[] = input.cands.map((cand, index) => {
    const decision = bad.get(index);
    const surviveChance = decision ? 1 - (1 - plan.config.leak) * (1 - Math.min(1, decision.missRate)) : 0;
    const pills = pillsFor(model, layout, cand, zPhase);
    const hidden = pills.filter((pill) => pill.hidden).map((pill) => pill.label);
    const kept = playIndex.has(index);
    const playWeight = playIndex.get(index) ?? 0;
    const verdict: V2CandidateVerdict = !kept ? 'gated' : !decision ? 'within' : decision.reason === 'leak' ? 'leak' : 'blind';
    const discounted = plan.weighted[index] ?? 0;
    const weight = plan.probs[index] ?? 0;
    const repeat = plan.repetitions.includes(index) ? ` → repeat ×${plan.repeatFactor.toFixed(2)} = ${pct(discounted)}` : '';
    const hiddenNote = hidden.length && surviveChance > 0
      ? ` Hidden: ${hidden.join(', ')} — this player misses it ${pct(surviveChance)} of the time.`
      : '';
    const explain = kept
      ? `Model ${pct(weight)}${repeat} · inside the ${plan.config.floor}% win floor → ${pct(playWeight)} of the play pool${hiddenNote}`
      : `Model ${pct(weight)}${repeat} · gives up ${losses[index].toFixed(1)}% win, past the ${plan.config.floor}% floor → gated${surviveChance > 0 ? ` (${pct(surviveChance)} chance it slips through)` : ''}${hiddenNote}`;
    return {
      index,
      uci: cand.uci,
      san: cand.san ?? cand.uci,
      rank: cand.rank,
      discovered: cand.discovered === true,
      cp: cand.cp,
      ...(cand.mate !== undefined ? { mate: cand.mate } : {}),
      evalLabel: evalLabelOf(cand),
      loss: losses[index],
      weight,
      discounted,
      playWeight,
      kept,
      verdict,
      surviveChance,
      hidden,
      pills,
      score: analysed[index].score,
      contributions: analysed[index].contributions,
      explain,
    };
  });

  let favouriteIndex = 0;
  candidates.forEach((candidate, index) => {
    if (candidate.playWeight > candidates[favouriteIndex].playWeight) favouriteIndex = index;
  });

  const withinFloor = candidates.filter((candidate) => candidate.verdict !== 'gated').length;
  const leaked = candidates.filter((candidate) => candidate.verdict === 'leak').length;
  const blind = candidates.filter((candidate) => candidate.verdict === 'blind').length;
  const gated = candidates.length - plan.gate.kept.length;
  const engineLines = input.cands.filter((cand) => cand.rank > 0).length;
  const engineDepth = Math.max(0, ...input.cands.map((cand) => cand.depth));
  const extras = input.cands.length - engineLines;
  const notes = [
    `Analysed at depth ${engineDepth} × ${engineLines} engine lines${extras > 0 ? ` + ${extras} discovered` : ''}. Book moves never reach the model, and this report has no game history, so the repetition prior is off — a move the game discounted for repeating is not discounted here.`,
    `${candidates.length} candidate move${candidates.length === 1 ? '' : 's'}: ${withinFloor} inside the ${plan.config.floor}% win floor, ${gated} gated out.`,
    `The gate removes anything that gives up more than ${plan.config.floor}% win, unless the player's own sloppiness keeps it: leak ${pct(plan.config.leak)}, motif blindness ${plan.config.blunderLevel.toFixed(2)}× ${plan.needBlindness ? `(fitted miss rates, global ${pct(model.missGlobal)})` : '(off — no blindness data)'}.`,
    ...(plan.repetitions.length
      ? [`${plan.repetitions.length} move${plan.repetitions.length === 1 ? '' : 's'} recreate an earlier position → ×${plan.repeatFactor.toFixed(2)} before the gate.`]
      : []),
    `Survivors are renormalised into the play pool, then drawn at temperature T ${temperature.toFixed(2)} (randomness ${Math.round(input.randomness ?? 55)}). Lower T sharpens toward the model's favourite; higher T flattens it.`,
    'Score families are w · x over this position\'s own features: the number next to each family is how much that family moved the candidate up (+) or down (−).',
  ];

  return {
    fen: input.fen,
    color: input.color,
    phase: phaseLabel(input.fen),
    candidates,
    favouriteIndex,
    summary: {
      n: candidates.length,
      withinFloor,
      gated,
      leaked,
      blind,
      floor: plan.config.floor,
      leak: plan.config.leak,
      blunderLevel: plan.config.blunderLevel,
      temperature,
      repeatDiscount: plan.repeatFactor,
      repeatCount: plan.repetitions.length,
      engineDepth,
      engineLines,
    },
    notes,
  };
}

/** Positions are analysed with the model's own search shape, then handed to `inspectCandidates`. */
export async function inspectV2Position(input: V2InspectPositionInput): Promise<V2Inspection> {
  const board = new Chess(input.fen);
  if (board.isGameOver()) throw new Error('This position is already over — there is no move to weigh.');
  const color = board.turn();
  const { needB } = gateConfigFor(input.model, input);
  const { cands } = await analyseCandidates(input.fen, color, input.analyser, {
    depth: input.model.depth,
    multipv: input.model.multipv,
    trajDepths: input.model.cfg.traj ? trajectoryDepthsFor(input.model.depth) : undefined,
    needB,
    discover: input.discover ?? 0,
  });
  if (!cands.length) throw new Error('The engine returned no candidate moves.');
  return inspectCandidates({ ...input, color, cands });
}
