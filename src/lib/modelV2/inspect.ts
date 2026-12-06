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
 * Lichess curve the gate uses, and the play weights are the chance each move is actually played — averaged
 * over the gate's leak/blindness draws and the temperature draw, so every Play-style slider moves them.
 */
import { Chess } from 'chess.js';
import { hiddenMotifIndices } from './blindness';
import { lossesFor, winPercentOf } from './calibration';
import { buildRows } from './features';
import { layoutOfModel } from './fit';
import { applyGate } from './gate';
import { phaseLabel, phaseValue, type Layout } from './layout';
import { applyMaterialDebt, materialError, materialLabel, materialProfile, poolBestDeficit, MATERIAL_BANDS, type MaterialProfile } from './material';
import { conversionOn, drawConversion, gateConfigFor, missSourceFor, planV2Candidates, winLabel } from './play';
import { analyseCandidates, trajectoryDepthsFor, type Analyser } from './pipeline';
import { normalizeSubset, temperatureOf, temperedSubset } from './sampling';
import { motifBitOn, mulberry32, type Color, type V2Cand } from './types';
import type { V2Model } from './persisted';

/** Feature families in `Layout.group` order (0..6). */
export const FAMILY_NAMES = [
  'Engine evaluation', 'Move type', 'Motifs after the move', 'Motifs at end of PV',
  'Clock context', 'Phase shift', 'Mate progress',
] as const;

/**
 * Gate draws the reported play weights average over. The gate is a *draw* (leak, blindness) and so is the
 * sampler, so a single deterministic verdict cannot say what the bot will actually play; averaging a fixed
 * seeded stream gives the chance per move, reproducibly. 512 draws put the sampling noise around 1 win% of
 * the reported number and cost microseconds on a candidate list this size.
 */
export const REPORT_GATE_DRAWS = 512;
/** Fixed seed: two runs on the same FEN and sliders report identical numbers. */
const REPORT_GATE_SEED = 0x5eed_1234;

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

/**
 * The material story of one candidate's line, as the material gate reads it. Always reported (it is useful even
 * with the gate off); the block chance is only filled in when the gate is enabled and the line clears the floor.
 */
export type V2CandidateMaterial = {
  /** Mover-POV parity at the root and at the end of the line, in pawns. */
  root: number;
  end: number;
  /** Plies walked: 4 / 8 / 12 capture points are only as deep as the engine's line. */
  endPly: number;
  /**
   * Material the opponent's last move took from the mover, in pawns, when the deficit is measured from the
   * pre-capture parity (0 otherwise — a FEN cannot record the last move, so a report only knows it if told).
   */
  debt: number;
  /** The parity `deficit` is measured against, in pawns: `root` normally, `root + debt` after a capture. */
  base: number;
  /** How much material the line ends down by, in pawns (0 when it is not worse than its base). */
  deficit: number;
  /** Win% that deficit costs on the Lichess curve. */
  winLoss: number;
  /** Band where the deficit first appears (4 / 8 / 12); null when the line is not worse than the root. */
  band: number | null;
  /** True when the deficit cleared the material floor, so the band decides. */
  error: boolean;
  /** Chance the band blocks it (0..1); null when it is not a material error. */
  gate: number | null;
  /** `root 0.00 · p4 −1.00 · p8 −1.00 · p12 −1.00 · ends −1.00` */
  label: string;
  /**
   * True when the line was too short to read (fewer than two plies), so the material gate could not judge it.
   * Not a verdict either way — see `MaterialProfile.short` and `AnalyzeSettings.minPv`.
   */
  short: boolean;
};

export type V2CandidateReport = {
  index: number;
  uci: string;
  san: string;
  /** 1-based MultiPV rank; 0 = analysed separately (off-list). */
  rank: number;
  /** True for a move the pool found outside the MultiPV list and priced with `searchmoves`. */
  discovered: boolean;
  /**
   * True for the move the game actually played, when the caller pinned it (`V2InspectInput.playedMove`). Its
   * rank is 0 when this pass did not list it — that is the whole point of pinning it.
   */
  played?: boolean;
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
  /**
   * Chance this move is actually played: averaged over `REPORT_GATE_DRAWS` seeded gate draws (leak and
   * blindness) and the temperature draw, so it sums to 1 across the whole list. A move that is gated every
   * time is 0; one that leaks through a fraction of the time keeps that fraction.
   */
  playWeight: number;
  /** Fraction of the gate draws that kept this move — 1 for a move inside the floor. */
  keepChance: number;
  /** The gate's modal verdict, from one canonical draw: the row is "gated" when that draw removed it. */
  kept: boolean;
  verdict: V2CandidateVerdict;
  /** Chance a below-floor move is kept by one draw (leak or blindness); 0 inside the floor. */
  surviveChance: number;
  /**
   * True when the mate tier applied to this line: it gets mated while another move does not, so its place in the
   * pool is decided by its band, exactly like a material error.
   */
  mateGated: boolean;
  /** Moves to that mate, mover POV (`5` = mated in 5), when `mateGated`. */
  mateIn?: number;
  /** The same distance in plies (`2·mateIn − 1`), which is the axis the bands live on. */
  matePly?: number;
  /** The band the mate fell in: 4 / 8 / 12. */
  mateBand?: number;
  /**
   * True when this is the candidate a **seen win converts**: the win-sight band decides whether the move is played
   * outright (100 %, no weights and no temperature) or left to the ordinary policy.
   */
  converted: boolean;
  /** Ply at which this line's win first shows, when `converted`. */
  winPly?: number;
  /** The win-sight band that ply falls in (4 / 8 / 12), when `converted`. */
  winBand?: number;
  /** Chance the player sees a win this deep (0..1), when `converted`. */
  seenChance?: number;
  /** Share of the report's draws in which a seen win forced this move. */
  forcedShare?: number;
  /** Labels of the motifs that are off after the move but on at the end of the PV. */
  hidden: string[];
  pills: V2MotifPill[];
  /** The line's material story (from the engine's own PV), and the material gate's reading of it. */
  material?: V2CandidateMaterial;
  /**
   * True when the line was too short for the material walk (see `V2CandidateMaterial.short`), so the material
   * tier left it alone. The row says so instead of reading as clean.
   */
  materialShort?: boolean;
  /** True when the candidate had no readable line at all (an empty or unparsable PV), so nothing was measured. */
  materialUnread?: boolean;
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
    /** Every candidate the gate removed, whatever the reason. */
    gated: number;
    /** Removals from the win% floor itself (material and mated lines are counted separately). */
    blunderGated: number;
    /** Lines the mate tier removed: they get mated while another move does not. */
    mateGated: number;
    /** How many of those its band actually blocked this time (the rest leaked through, by design). */
    mateBlocked: number;
    /** Rows a seen win can force outright (0 or 1 in practice: the best winning line). */
    conversions: number;
    leaked: number;
    blind: number;
    floor: number;
    leak: number;
    blunderLevel: number;
    /** Material gate: the win% floor (0 when it is off) and how many candidates it treated as material errors. */
    materialFloor: number;
    materialErrors: number;
    materialGated: number;
    /** Rows the material walk could not read (a stub or empty PV), so the tier passed no judgement on them. */
    materialUnread: number;
    /** Win% of the best line (mover POV) — the base every floor and every loss is measured against. */
    baseWin: number;
    temperature: number;
    /** Gate draws the play weights average over. */
    draws: number;
    repeatDiscount: number;
    repeatCount: number;
    /** Deepest line the engine reported, and how many MultiPV lines it produced. */
    engineDepth: number;
    engineLines: number;
    /** Which Stockfish build produced this report (`lite` bundled / `full` CDN). */
    engineBuild?: 'lite' | 'full';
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
  /** 0-100 win%: what a material deficit must be worth to count as a material error (0 = off). */
  materialFloorPercent?: number;
  /** 0-100: chance a material error is blocked, by the band where the deficit first appears. */
  materialGate4?: number;
  materialGate8?: number;
  materialGate12?: number;
  /** 0-100: chance this player sees a win that only becomes visible by ply N (0 = never force). */
  winSeen4?: number;
  winSeen8?: number;
  winSeen12?: number;
  /**
   * Centipawns the opponent's last move took from the mover, when it was a capture. A FEN cannot record the last
   * move, so paste-from-game inspections only know this when it is stated (`captureValue(piece)`).
   */
  materialDebt?: number;
  /**
   * The move a game actually played here (UCI), when the report is meant to explain it.
   *
   * The pool is a top-N slice of one ranked pass, and in a lost position every move scores within noise of every
   * other, so which N the pass returns is partly order rather than judgement (reported 2026-12-06: `29...Ra8` on
   * `4nk2/rp3pr1/4qp1Q/…` was SF #3, #10 and outside the top 10 in three cold passes of the same position). A
   * played move can therefore be absent from the list altogether, and then the report says nothing about it.
   * Given this, `inspectV2Position` prices it as an extra candidate (`analyseCandidates`' hero move), so the row
   * exists whether or not this pass ranks it — and the note says where it would have been.
   */
  playedMove?: string;
  /** Which Stockfish answered, so the report can say what it is comparable with. */
  engineBuild?: 'lite' | 'full';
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
    if (!motifBitOn(cand.bitsA, motif)) continue;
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
    materialFloorPercent: input.materialFloorPercent,
    materialGate4: input.materialGate4,
    materialGate8: input.materialGate8,
    materialGate12: input.materialGate12,
    winSeen4: input.winSeen4,
    winSeen8: input.winSeen8,
    winSeen12: input.winSeen12,
    materialDebt: input.materialDebt,
    rng: () => 1,
  });
  const losses = lossesFor(input.cands);
  // Every floor and every `−x% win` in this report is relative to this number: the win% of the engine's own
  // first line. It is stated in the notes so a reader never has to guess what the floors are percentages *of*.
  const baseWin = winPercentOf(input.cands[0]?.cp ?? 0);
  const analysed = contributionsOf(model, layout, input);
  const zPhase = phaseValue(input.fen);
  const bad = new Map(plan.gate.bad.map((decision) => [decision.index, decision]));
  const deterministicKept = new Set(plan.gate.kept);

  /**
   * Chance each move is played. Two draws decide it — the gate (leak, blindness) and the sampler (temperature)
   * — and a single deterministic gate verdict hides both: it would show every below-floor move at 0 % even
   * when the leak slider says one in four of them survives. Average the whole pipeline over a seeded stream so
   * the reported number is the probability, and moving any Play-style slider on the form moves it.
   */
  const miss = missSourceFor(model, plan.weighted, plan.needBlindness);
  const clockSeconds = input.remainingClockMs === undefined ? undefined : input.remainingClockMs / 1000;
  // The plan already walked the PVs when the material gate is on; with it off the report still shows the
  // material story, because "this line ends a pawn down" is worth seeing whether or not it gates anything.
  // The same capture debt the bot was given is applied on both paths, so a report cannot describe a reference
  // parity the live decision never used.
  const profiles: (MaterialProfile | null)[] = applyMaterialDebt(
    plan.material ?? input.cands.map((cand) => materialProfile(input.fen, cand.pv, input.color)),
    input.materialDebt ?? 0,
  );
  const gateRnd = mulberry32(REPORT_GATE_SEED);
  // The same material reference the live gate uses: the best material outcome in this pool (see `poolBestDeficit`).
  const bestDeficit = poolBestDeficit(profiles);
  const played = new Array<number>(input.cands.length).fill(0);
  const keptDraws = new Array<number>(input.cands.length).fill(0);
  const convertedDraws = new Array<number>(input.cands.length).fill(0);
  for (let draw = 0; draw < REPORT_GATE_DRAWS; draw++) {
    const gate = applyGate(input.cands, plan.config, miss, { clock: clockSeconds }, gateRnd, profiles);
    // The win draw comes after the gate's, in the same order the live decision consumes the stream. A seen win
    // takes the whole weight — 100 % — so this average reports `seen + (1 − seen) × normal` for that move.
    const conversion = plan.winTarget ? drawConversion(plan.winTarget, plan.convert.seen, gateRnd) : null;
    if (conversion?.seen) {
      played[conversion.index] += 1;
      keptDraws[conversion.index] += 1;
      convertedDraws[conversion.index] += 1;
      continue;
    }
    const shares = temperedSubset(normalizeSubset(plan.weighted, gate.kept), temperature);
    gate.kept.forEach((index, position) => {
      played[index] += shares[position];
      keptDraws[index] += 1;
    });
  }

  const candidates: V2CandidateReport[] = input.cands.map((cand, index) => {
    const decision = bad.get(index);
    // A banded line's only route back into play is its band's leak (mate or material), so that is its survive
    // chance — the blunder floor's leak and blindness are not consulted for it.
    const surviveChance = decision
      ? decision.bandLeak !== undefined
        ? decision.bandLeak
        : 1 - (1 - plan.config.leak) * (1 - Math.min(1, decision.missRate))
      : 0;
    const pills = pillsFor(model, layout, cand, zPhase);
    const hidden = pills.filter((pill) => pill.hidden).map((pill) => pill.label);
    const kept = deterministicKept.has(index);
    const playWeight = played[index] / REPORT_GATE_DRAWS;
    const keepChance = keptDraws[index] / REPORT_GATE_DRAWS;
    const verdict: V2CandidateVerdict = !kept ? 'gated' : !decision ? 'within' : decision.reason === 'leak' ? 'leak' : 'blind';
    const discounted = plan.weighted[index] ?? 0;
    const weight = plan.probs[index] ?? 0;
    const repeat = plan.repetitions.includes(index) ? ` → repeat ×${plan.repeatFactor.toFixed(2)} = ${pct(discounted)}` : '';
    const hiddenNote = hidden.length && surviveChance > 0
      ? ` Hidden: ${hidden.join(', ')} — this player misses it ${pct(surviveChance)} of the time.`
      : '';
    const playedText = playWeight > 0 ? `played ${pct(playWeight)} of the time` : 'never played';
    const profile = profiles[index];
    const reading = materialError(profile, plan.config.material, losses[index], bestDeficit);
    const insideFloor = losses[index] <= plan.config.floor;
    const material: V2CandidateMaterial | undefined = profile ? {
      root: profile.root / 100,
      end: profile.end / 100,
      endPly: profile.endPly,
      debt: profile.debt / 100,
      base: profile.base / 100,
      deficit: profile.deficit / 100,
      winLoss: profile.winLoss,
      band: profile.band,
      error: !!reading,
      gate: reading ? reading.gate : null,
      label: materialLabel(profile),
      short: profile.short,
    } : undefined;
    const materialNote = reading && profile
      ? ` · Material: the line ends ${(profile.deficit / 100).toFixed(2)} down and first goes below ${profile.debt > 0 ? 'the pre-capture parity' : 'the root'} at ply ${profile.band} → the ≤${reading.band} band blocks ${pct(reading.gate)} of these.`
      : profile?.short
        ? ` · Material: the engine's line is only ${profile.endPly} ply long, so the material walk cannot read it — that is unread, not clean, and the tier passes no judgement.`
        : !profile
          ? ' · Material: this move has no readable line, so the material walk measured nothing (unread, not clean).'
          : '';
    // A mated line is banded by its distance, like a material error, and the reason has to be said in full: in a
    // lost position ~29 moves can share one mate score, so the rank beside this row is whatever order the engine
    // happened to return.
    const mateIn = decision?.mate ?? 0;
    const mateBand = decision?.mateBand ?? null;
    const matePly = mateIn > 0 ? 2 * mateIn - 1 : 0;
    // The mate's own band chance, and whether the material band was the stricter of the two.
    const mateBlock = mateBand ? plan.config.mate?.gate[mateBand] ?? 1 : 0;
    const materialBound = mateIn > 0 && decision?.reason === 'material' && reading;
    // The win this row would convert: the target's band chance, and the share of draws it was forced outright.
    const target = plan.winTarget && plan.winTarget.index === index ? plan.winTarget : null;
    const seenChance = target ? plan.convert.seen[target.band] ?? 0 : 0;
    const forcedShare = convertedDraws[index] / REPORT_GATE_DRAWS;
    const gateText = target && seenChance > 0
      ? `wins ${winLabel(target)} by ply ${target.ply} (band ≤${target.band}, seen ${pct(seenChance)} of these) → played ${pct(playWeight)} of the time, ${pct(forcedShare)} of it forced outright by a seen win (no weights, no temperature)`
      : mateIn > 0
        ? `gets mated in ${mateIn} (ply ${matePly} → the ≤${mateBand} band blocks ${pct(mateBlock)}${materialBound ? `, and its material band is stricter: ≤${reading!.band} blocks ${pct(reading!.gate)}` : ''}) and another move does not → ${playedText} (mated lines all score the same, so this row's rank is tie-break order, not judgement)`
        : kept
          ? `inside the ${plan.config.floor}% win floor → ${playedText} at T ${temperature.toFixed(2)}`
          : insideFloor
            ? (keepChance > 0
              ? `inside the ${plan.config.floor}% win floor, but its material band gates it in ${pct(1 - keepChance)} of draws → ${playedText}`
              : `inside the ${plan.config.floor}% win floor, but its material band blocks it every time → never played`)
            : `gives up ${losses[index].toFixed(1)}% win, past the ${plan.config.floor}% floor → gated${keepChance > 0 ? `, but kept in ${pct(keepChance)} of draws → ${playedText}` : ' → never played'}`;
    const explain = `Model ${pct(weight)}${repeat} · ${gateText}${hiddenNote}${materialNote}`;
    return {
      index,
      uci: cand.uci,
      san: cand.san ?? cand.uci,
      rank: cand.rank,
      discovered: cand.discovered === true,
      ...(input.playedMove && cand.uci === input.playedMove ? { played: true } : {}),
      cp: cand.cp,
      ...(cand.mate !== undefined ? { mate: cand.mate } : {}),
      evalLabel: evalLabelOf(cand),
      loss: losses[index],
      weight,
      discounted,
      playWeight,
      keepChance,
      kept,
      verdict,
      surviveChance,
      mateGated: mateIn > 0,
      ...(mateIn > 0 ? { mateIn, matePly, ...(mateBand ? { mateBand } : {}) } : {}),
      converted: !!target && seenChance > 0,
      ...(target && seenChance > 0
        ? { winPly: target.ply, winBand: target.band, seenChance, forcedShare }
        : {}),
      hidden,
      pills,
      ...(material ? { material } : {}),
      ...(profile?.short ? { materialShort: true } : {}),
      ...(profile ? {} : { materialUnread: true }),
      score: analysed[index].score,
      contributions: analysed[index].contributions,
      explain,
    };
  });

  let favouriteIndex = 0;
  candidates.forEach((candidate, index) => {
    if (candidate.playWeight > candidates[favouriteIndex].playWeight) favouriteIndex = index;
  });

  const withinFloor = candidates.filter((candidate) => candidate.loss <= plan.config.floor).length;
  // Below-floor moves that still reach the board some of the time, and how many of those owe it to blindness.
  const leaking = candidates.filter((candidate) => !candidate.kept && candidate.keepChance > 0);
  const leaked = leaking.length;
  const blind = leaking.filter((candidate) => (bad.get(candidate.index)?.missRate ?? 0) > 0).length;
  const gated = candidates.length - plan.gate.kept.length;
  const materialErrors = candidates.filter((candidate) => candidate.material?.error).length;
  const materialGated = candidates.filter((candidate) => candidate.material?.error && !candidate.kept).length;
  // Lines the material walk could not read: a stub or empty PV is *unread*, and the report must not let that
  // pass for "clean" — that is exactly how `31.Nc6` was gated here and played in the game.
  const materialUnread = candidates.filter((candidate) => candidate.materialShort || candidate.materialUnread).length;
  // Mated lines the tier banded, and how many of those its band actually blocked (the rest leaked, by design).
  const mateGated = candidates.filter((candidate) => candidate.mateGated).length;
  const mateBlocked = candidates.filter((candidate) => candidate.mateGated && !candidate.kept).length;
  const conversions = candidates.filter((candidate) => candidate.converted).length;
  const blunderGated = plan.gate.removed.filter((decision) => decision.reason !== 'material' && decision.reason !== 'mate').length;
  // A capture debt the gate actually used: the root parity is below the pre-capture one only when the best line
  // won the material back, so this is exactly the case a reader would otherwise misread as "level at the root".
  const bestProfile = profiles[0] ?? null;
  const debtUsed = bestProfile && bestProfile.debt > 0 ? bestProfile : null;
  const engineLines = input.cands.filter((cand) => cand.rank > 0).length;
  const engineDepth = Math.max(0, ...input.cands.map((cand) => cand.depth));
  const extras = input.cands.length - engineLines;
  // The win-sight bands are a *selection* rule, not a gate: say so, and say which win (or that there was none).
  const seenBands = `seen ${pct(plan.convert.seen[4])} / ${pct(plan.convert.seen[8])} / ${pct(plan.convert.seen[12])} at ply 4 / 8 / 12`;
  const winNote = plan.winTarget
    ? `A win is on the table: ${candidates[plan.winTarget.index]?.san ?? input.cands[plan.winTarget.index]?.uci} wins ${winLabel(plan.winTarget)} by ply ${plan.winTarget.ply} (band ≤${plan.winTarget.band}). The win-sight bands are ${seenBands}, and a seen win is played outright — 100 %, whatever the weights, the leak or the temperature say. A missed one leaves the ordinary policy untouched: nothing is removed, the pool and the loss base are unchanged.`
    : conversionOn(plan.convert)
      ? `The win-sight bands are ${seenBands}: a line that ends a pawn up (held to the end) or mates is forced when it is seen. No line here wins material that way, so nothing is forced on this move.`
      : '';
  // The move a game actually played, when the caller pinned it: its row is the point of the pin, so the note says
  // whether this pass even ranked it and what the gate did with it.
  const playedRow = input.playedMove ? candidates.find((candidate) => candidate.uci === input.playedMove) : undefined;


  const notes = [
    `Analysed at depth ${engineDepth} × ${engineLines} engine lines${extras > 0 ? ` + ${extras} discovered` : ''} on Stockfish 19 ${input.engineBuild ?? 'unknown build'}. Book moves never reach the model, and this report has no game history, so the repetition prior is off — a move the game discounted for repeating is not discounted here.`,
    `${candidates.length} candidate move${candidates.length === 1 ? '' : 's'}: ${withinFloor} inside the ${plan.config.floor}% win floor, ${gated} gated out${materialGated > 0 ? ` (${materialGated} by the material band)` : ''}${mateGated > 0 ? ` (${mateGated} mated, ${mateBlocked} blocked by the mate band)` : ''}${leaked > 0 ? `, ${leaked} still reachable through leak or blindness` : ''}.`,
    `Every loss here is measured against the best line, whose win% is ${baseWin.toFixed(1)} — so a ${plan.config.floor}% floor gates anything under ${(baseWin - plan.config.floor).toFixed(1)}% win${plan.config.material ? `, and the ${plan.config.material.floor}% material floor only reaches moves worse than ${(baseWin - plan.config.material.floor).toFixed(1)}% that also end down material` : ''}. The gate removes what gives up more than the floor, unless the player's own sloppiness keeps it: leak ${pct(plan.config.leak)}, motif blindness ${plan.config.blunderLevel.toFixed(2)}× ${plan.needBlindness ? `(fitted miss rates, global ${pct(model.missGlobal)})` : '(off — the slider is 0, or this model has no miss rates in use)'}.`,
    `This is a reference pass at depth ${engineDepth} from a fixed ~2.5 s search. A game move can search less — a Tournament "Fast/Balanced/Thorough" cap or a short clock gives the ranked pass fewer milliseconds — and the engine's ranking changes with it, so a move the bot actually played may sit outside this list altogether (measured: 16...Kd7 was rank 16 at depth 12 and rank 9 at depth 8). The move note states the depth it actually reached (d…) and the review tooltip states the seconds and the build it bought.`,
    ...(input.playedMove
      ? [playedRow
        ? `The move actually played, **${playedRow.san}**, is priced here on purpose: ${playedRow.rank > 0 ? `this pass ranks it SF #${playedRow.rank}` : 'this pass does not rank it at all, so it was analysed with searchmoves'}. The model gives it ${pct(playedRow.weight)} and it is played ${pct(playedRow.playWeight)} of the time, giving up ${playedRow.loss.toFixed(1)}% win${playedRow.kept ? ', and the gate keeps it' : playedRow.keepChance > 0 ? `, and the gate blocks it in ${pct(1 - playedRow.keepChance)} of draws` : ', and the gate blocks it every time'}. A pool is a top-N slice of one ranked pass: where every move scores within noise of every other, which N it returns is partly order rather than judgement, so a game's pool and this one never have to agree move for move.`
        : `The move actually played (${input.playedMove}) is not in this report: the engine returned no line for it even under searchmoves, so nothing could be priced.`]
      : []),

    'The **Lite** and **Full** Stockfish builds are not the same engine: on a sharp position they can disagree about the best move by pawns (measured 2026-12-06 on a 3-rook position — Full ranked Rxf2 first, Lite ranked Rxc1 first by 3.3), so compare a move note only with a report from the build the review tooltip names.',
    `The number after the arrow is the chance this move is actually played, so every Play-style slider moves it: it averages ${REPORT_GATE_DRAWS} seeded gate draws (Blunder floor, Leak, Motif blindness) with the temperature draw (Move randomness). The gated/kept verdict on each row is the modal one, from a single draw.`,
    ...(plan.repetitions.length
      ? [`${plan.repetitions.length} move${plan.repetitions.length === 1 ? '' : 's'} recreate an earlier position → ×${plan.repeatFactor.toFixed(2)} before the gate.`]
      : []),
    plan.config.material
      ? `Material banding is on (floor ${plan.config.material.floor}% win): a move is a material error when it clears that floor **either** by its own win% loss **or** by the material it gives up over the best line in this pool (the best material outcome here ends ${(bestDeficit / 100).toFixed(2)} down) — ${materialErrors} here — and each one is blocked on the chance of the band where the deficit first appears: ${pct(plan.config.material.gate[4])} at ply ≤ 4, ${pct(plan.config.material.gate[8])} at ≤ 8, ${pct(plan.config.material.gate[12])} at ≤ 12${materialGated ? ` (${materialGated} blocked)` : ''}. The material arm of that test reads the deficit, not the engine's ranking, so it cannot flip between two passes over the same position; the win% arm is the engine's own judgement. It does not wait for the blunder floor, the band is the only way such a move is played (blindness cannot rescue it), and the best line can never be one of these (its own loss is 0, so no floor reaches it). A line that dips and gives the material back before its end is not a material error.`
      : 'Material banding is off (Material error floor 0): every candidate is judged on win% alone.',
    ...(materialUnread > 0
      ? [`${materialUnread} line${materialUnread === 1 ? ' is' : 's are'} too short or unreadable for the material walk (the PV stopped before the opponent replied), so the material tier passed no judgement on ${materialUnread === 1 ? 'it' : 'them'}. Unread is not clean: the row says which, and the live policy re-prices such a line in its pricing batch (to ${MATERIAL_BANDS[0]} plies) before the gate ever reads it — that is the difference between this report and a game.`]
      : []),
    ...(debtUsed
      ? [`The opponent's last move was a capture worth ${(debtUsed.debt / 100).toFixed(2)}, which a root parity of ${(debtUsed.root / 100).toFixed(2)} already excludes. The engine's best line wins it back by the end of its variation, so every deficit above is measured from the pre-capture parity ${(debtUsed.base / 100).toFixed(2)} instead: a move that does not win the material back is a material error. When even the best line cannot, the material is treated as gone and the reference stays at the root.`]
      : []),
    ...(mateGated > 0
      ? [`${mateGated} of these lines get mated and every one of them scores the same, so the engine's order among them is tie-break noise: two runs can return a different move at the same rank, and a game's move note may quote an SF #n this report cannot reproduce (measured 2026-12-06: on 2kr1r2/Bpp5/2p2n1p/P3p3/4P3/2R2pP1/1PP1q2P/2Q2RK1 w - - 0 23, 29 of 34 legal moves are mated in 1, and Rxc6 ranked 11/34 cold at depth 12 but 33/34 at depth 10). A mated line is banded by its distance — mated in 1–2 moves is ply ≤ 4, in 3–4 is ≤ 8, in 5 or more is ≤ 12 — and that band's chance is its only route into play, whether or not the material floor is on: ${pct(plan.config.mate?.gate[4] ?? 1)} / ${pct(plan.config.mate?.gate[8] ?? 1)} / ${pct(plan.config.mate?.gate[12] ?? 1)} blocked here. When a line is both mated and a material error, the stricter band decides.`]
      : []),
    ...(winNote ? [winNote] : []),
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
      blunderGated,
      mateGated,
      mateBlocked,
      conversions,
      leaked,
      blind,
      floor: plan.config.floor,
      leak: plan.config.leak,
      blunderLevel: plan.config.blunderLevel,
      materialFloor: plan.config.material?.floor ?? 0,
      materialErrors,
      materialGated,
      materialUnread,
      baseWin,
      temperature,
      draws: REPORT_GATE_DRAWS,
      repeatDiscount: plan.repeatFactor,
      repeatCount: plan.repetitions.length,
      engineDepth,
      engineLines,
      ...(input.engineBuild ? { engineBuild: input.engineBuild } : {}),
    },
    notes,
  };
}

/** Positions are analysed with the model's own search shape, then handed to `inspectCandidates`. */
export async function inspectV2Position(input: V2InspectPositionInput): Promise<V2Inspection> {
  const board = new Chess(input.fen);
  if (board.isGameOver()) throw new Error('This position is already over — there is no move to weigh.');
  const color = board.turn();
  const { needB, needMaterial } = gateConfigFor(input.model, input);
  const { cands } = await analyseCandidates(input.fen, color, input.analyser, {
    depth: input.model.depth,
    multipv: input.model.multipv,
    trajDepths: input.model.cfg.traj ? trajectoryDepthsFor(input.model.depth) : undefined,
    needB,
    discover: input.discover ?? 0,
    // Same contract as the live policy: a stub line is re-priced before the material walk reads it, so the
    // report and the game cannot disagree about whether a move ends down material.
    ...(needMaterial ? { minPv: MATERIAL_BANDS[0] } : {}),
  // The played move is always in the pool when the caller pinned it, even if this pass does not rank it.
  }, input.playedMove);
  if (!cands.length) throw new Error('The engine returned no candidate moves.');
  return inspectCandidates({ ...input, color, cands });
}
