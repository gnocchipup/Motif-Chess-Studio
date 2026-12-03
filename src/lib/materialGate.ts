import { Chess, type Move } from 'chess.js';
import { Board } from 'gigachess/core';
import { MaterialEngine, MATERIAL_MATE, type MaterialScore } from './materialEngine';
import { hangingValues, MOTIFS, moveSalience } from './motifs';
import { phaseOf, QUALITY_BAND_LABEL, timePressureOf } from './playerQuality';
import { chooseBandCandidate, forcingComplexity, type BandCandidate } from './selection';
import { MATERIAL, tacticalStatic } from './tacticalGeometry';
import {
  breadthAtPly, branchWidthForBreadth, isForcingMove, measuredLossLookup,
  quiescenceWidthForBreadth, rootWidthForBreadth,
  type TacticalSearchOptions, type TacticalSearchResult, type TacticalVariation,
} from './tactics';
import { DEFAULT_TUNING, MAX_MATERIAL_PLY, type BotProfile } from './types';

/**
 * Option B: the material gate.
 *
 * Instead of running the selective tactical search (option A), the bot asks the material-only engine
 * from Chess-Analysis-Lite one question per candidate move: *"after this move, with best play to N
 * plies, what does material look like?"* That number is compared with the material parity of the
 * position the bot is standing in, so the gate can say "this move loses 3 pawns" without needing any
 * positional understanding.
 *
 * The two awareness sliders act on that parity, asymmetrically:
 * - **Defensive awareness** bounds how much material the bot will hand over:
 *   `loss > 0.5 + (1 - defense) · 4` pawns is discarded. A careless bot (low defense) will hang a piece;
 *   a careful one (100) refuses even a pawn.
 * - **Attack awareness** makes the bot take what is offered. At `attack >= 70` a move that ignores a
 *   decisive material win (`best material >= parity + 1.5` and `missed > 1.5 + (1 - attack) · 2`) is
 *   discarded too. Below 70 it is only a preference, so a material-engine hallucination can never
 *   throw away a good positional move.
 *
 * **The Stockfish first choice is never gated** (nor a mate in one): a legitimate sacrifice can look
 * materially losing for several plies, and the engine pass already knows it is the best move.
 *
 * The breadth sliders keep their meaning *and their placement*: they cap how many children each ply
 * keeps, and how many candidate moves enter the gate. `100` means "no pruning at all", which is what
 * makes an all-high, 12-ply gate reach exactly the unmodified material engine's conclusion.
 */

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const numberOr = (value: number | undefined, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const fraction = (value: number | undefined, fallback: number) => clamp(numberOr(value, fallback), 0, 100) / 100;
const uciOf = (move: Pick<Move, 'from' | 'to' | 'promotion'>) => `${move.from}${move.to}${move.promotion || ''}`;

/** Mate is written as a pawn score far outside any real material swing, for ranking only. */
const MATE_PAWNS = 100;

/** Position identity without clocks — the unit a repetition is judged in. */
const positionKey = (fen: string) => fen.trim().split(/\s+/).slice(0, 4).join(' ');

/**
 * Option A penalises shuffling three ways (`REPEAT_PENALTY`, a `backtracks` priority loss and draw
 * contempt). The material engine has no repetition, 50-move or insufficient-material detection at all,
 * so option B has to guard itself. Returns a penalty in rank pawns.
 *
 * `materialAhead` is the searched material after the move from the mover's side: a repetition only hurts
 * when the bot is winning. A bot that is behind is happy to repeat.
 */
export function repetitionPenalty(seenCount: number, undoLastMove: boolean, materialAhead: number): number {
  if (seenCount >= 2) return materialAhead >= 1 ? Math.max(3, materialAhead) : 0;
  if (seenCount >= 1) return 1.2;
  return undoLastMove ? 0.5 : 0;
}

export type MaterialGateBudget = {
  /** Plies the gate is allowed to see, including the bot's own move. */
  ply: number;
  budgetMs: number;
  highComplexity: boolean;
  inTimeTrouble: boolean;
};

/** The configured gate depth (1..12). Option A keeps its own 1..11 ceiling. */
export function materialPlyOf(tuning: BotProfile['tuning']): number {
  return clamp(Math.round(numberOr(tuning?.tacticalDepth, DEFAULT_TUNING.tacticalDepth)), 1, MAX_MATERIAL_PLY);
}

/**
 * Option B's ceiling is the **configured ply**, not a wall-clock constant.
 *
 * The caller already hands the gate a pacing slice — `think time × .86` in live play, the same rule in
 * tournaments — so a long clock buys depth and a short one does not. This number is only a net against
 * a pathological position: 12 plies of material search should never need two minutes, and if it does the
 * position is not worth the player's clock. Option A keeps its own `LONG_SEARCH_MS` cap.
 */
export const GATE_SAFETY_MS = 120_000;

/**
 * The clock decides, exactly as it does for option A: `remaining·0.22` and `remaining − 30` bound it,
 * and the hard cut under 4.5 s is unchanged. What changed for B is that there is no 12 s constant in
 * the way — a slow game lets the gate finish the plies it was asked for.
 */
export function computeMaterialGateBudget(
  board: Chess, bot: BotProfile, legal: Move[], options: TacticalSearchOptions,
): MaterialGateBudget {
  const ply = materialPlyOf(bot.tuning);
  const remaining = Math.max(0, numberOr(options.remainingClockMs, 180000));
  const trouble = Math.max(5, numberOr(bot.tuning.troubleSeconds, DEFAULT_TUNING.troubleSeconds)) * 1000;
  const highComplexity = board.isCheck() || legal.filter(isForcingMove).length >= 4;
  const inTimeTrouble = remaining < trouble;
  const available = Math.max(0, Math.min(
    numberOr(options.budgetMs, 420),
    remaining * .22,
    remaining - 30,
    GATE_SAFETY_MS,
  ));
  const budgetMs = Math.floor(remaining < 4500
    ? Math.min(available, 110, remaining * .12)
    : available * (inTimeTrouble ? .82 : highComplexity ? 1.08 : 1));
  return { ply, budgetMs: Math.max(0, budgetMs), highComplexity, inTimeTrouble };
}

/** Breadth at a ply of the whole line (1 = the bot's move), on the gate's own 1..12 skeleton. */
export function materialBreadthAt(tuning: BotProfile['tuning'], ply: number, depth: number): number {
  return breadthAtPly(tuning, ply, depth, MAX_MATERIAL_PLY);
}

/** Candidate moves the gate scores. `Infinity` at breadth 100: every legal move enters. */
export function materialRootWidth(tuning: BotProfile['tuning'], depth: number): number {
  const breadth = materialBreadthAt(tuning, 1, depth);
  return breadth >= 100 ? Infinity : rootWidthForBreadth(breadth);
}

/** Children kept at a ply of the whole line. `Infinity` at breadth 100 (no pruning beyond the engine's). */
export function materialWidthAtPly(tuning: BotProfile['tuning'], ply: number, depth: number): number {
  const breadth = materialBreadthAt(tuning, ply, depth);
  return breadth >= 100 ? Infinity : branchWidthForBreadth(breadth);
}

/** Captures kept in quiescence at the horizon. `Infinity` at breadth 100. */
export function materialQuiescenceWidth(tuning: BotProfile['tuning'], depth: number): number {
  const breadth = materialBreadthAt(tuning, depth, depth);
  return breadth >= 100 ? Infinity : quiescenceWidthForBreadth(breadth);
}

/** Mean interior reply count of the gate, for the move note. `Infinity` when nothing is pruned. */
export function meanMaterialWidth(tuning: BotProfile['tuning'], depth: number): number {
  let total = 0, count = 0;
  for (let ply = 2; ply <= depth; ply++) {
    const width = materialWidthAtPly(tuning, ply, depth);
    if (!Number.isFinite(width)) continue;
    total += width;
    count += 1;
  }
  return count ? total / count : Infinity;
}

type GateEntry = {
  uci: string;
  san: string;
  word: number;
  move: Move;
  /** Material after this move with best play to `depth`, mover POV, in pawns (mate = ±100). */
  score: number;
  /** Plies completed *after* the bot's move (so the line is `depth + 1` plies long). */
  depth: number;
  pvUci: string[];
  /** +1 = the bot mates, -1 = the bot is mated, 0 = no mate inside the searched depth. */
  mate: 1 | -1 | 0;
};

/** Reused scratch for the static evaluation (single-threaded, one gate at a time). */
const staticScratch = new Uint8Array(64);

function freshVariation(move: Move): TacticalVariation {
  return {
    move, uci: uciOf(move), san: move.san, tacticalScore: 0, motifScore: 0, salienceScore: 0, combinedScore: 0,
    attackHint: 0, examinedDepth: 0, examined: false, pv: [move.san], replyTree: [],
    safety: { safe: false, hangingLoss: 0, allowsMate: false, materialLoss: 0, refutationSwing: 0 },
  };
}

/** Static material + activity after a move: the only gradient a material-only score has in quiet endgames. */
function staticAfterOf(fen: string): number | undefined {
  try { return tacticalStatic(Board.fromFen(fen), staticScratch); } catch { return undefined; }
}

function staticOf(fen: string): number {
  return staticAfterOf(fen) ?? 0;
}

/** Replay a UCI line on chess.js to get SAN (and to stop at the first move that will not replay). */
function sanLine(fen: string, ucis: string[]): string[] {
  const replay = new Chess(fen);
  const line: string[] = [];
  for (const uci of ucis) {
    try {
      const move = replay.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.length > 4 ? uci[4] : undefined });
      line.push(move.san);
    } catch { break; }
  }
  return line;
}

/** Sum of the learned motif weights that fire on a position, from `color`'s point of view. */
function motifScoreOf(bot: BotProfile, fen: string, color: 'w' | 'b'): number {
  const replay = new Chess(fen);
  return MOTIFS.reduce((sum, motif) => sum + (motif.test(replay, color) ? (bot.motifWeights[motif.id] || 0) : 0), 0);
}

function nonPawnMaterialOf(board: Chess): number {
  let total = 0;
  for (const row of board.board()) {
    for (const piece of row) {
      if (!piece || piece.type === 'p' || piece.type === 'k') continue;
      total += MATERIAL['pnbrqk'.indexOf(piece.type)];
    }
  }
  return total;
}

export async function runMaterialGate(
  board: Chess, candidates: Move[], bot: BotProfile, options: TacticalSearchOptions = {},
): Promise<TacticalSearchResult> {
  const started = performance.now();
  const tuning = bot.tuning ?? DEFAULT_TUNING;
  const legal = options.legalMoves ?? board.moves({ verbose: true });
  if (!legal.length) throw new Error('No legal bot move.');
  const initial = candidates.length ? candidates : legal;
  const fen = board.fen();
  const budget = computeMaterialGateBudget(board, bot, legal, options);
  const deadline = Date.now() + Math.max(1, budget.budgetMs);
  const rootStatic = staticOf(fen);
  const fallback = freshVariation(initial[0]);

  const result = (
    chosen: TacticalVariation,
    variations: TacticalVariation[],
    meta: {
      completedDepth: number; interrupted: boolean; nodes: number; gated: number; examined: number;
      width: number; avoided?: TacticalVariation; verifiedMate?: boolean;
    },
  ): TacticalSearchResult => {
    const widthText = Number.isFinite(meta.width) ? `~${Math.round(meta.width)}` : 'open';
    const depthText = meta.examined
      ? `material d${Math.min(meta.completedDepth, budget.ply)}/${budget.ply} × ${widthText}`
      : 'Quick decision';
    const mateText = meta.verifiedMate ? ' / mate' : '';
    const bandText = chosen.quality && chosen.quality.band !== 'top'
      ? ` / played ${QUALITY_BAND_LABEL[chosen.quality.band]} (−${chosen.quality.loss}% win)` : '';
    const avoidedText = meta.avoided?.safety.reason ? ` / avoided ${meta.avoided.san}: ${meta.avoided.safety.reason}` : '';
    const elapsed = Math.max(1, Math.round(performance.now() - started));
    return {
      chosen: chosen.move, chosenVariation: chosen, variations,
      nodesSearched: meta.nodes, quiescenceNodes: 0,
      effectiveDepth: budget.ply, completedDepth: Math.min(meta.completedDepth, budget.ply),
      candidateBreadth: meta.gated, averageWidth: meta.width,
      budgetMs: budget.budgetMs, elapsedMs: elapsed,
      interrupted: meta.interrupted, safetyTriggered: !!meta.avoided, verifiedMate: !!meta.verifiedMate,
      debug: {
        ttHits: 0, nullCuts: 0, ttStores: 0, ttSize: 0,
        realisedWidth: meta.width, qShare: 0, nodesPerMs: meta.nodes / elapsed,
        gate: { roots: meta.gated, examined: meta.examined },
      },
      summaryNote: `${depthText} / ${meta.nodes} nodes / ${meta.examined} of ${meta.gated} moves gated${mateText}${bandText} / PV: ${chosen.pv.join(' ')}${avoidedText}`,
    };
  };

  // A mate in one is never a style question, and it needs no gate.
  const directMate = legal.find((move) => move.san.endsWith('#'));
  if (directMate) {
    const mate = freshVariation(directMate);
    mate.tacticalScore = MATE_PAWNS;
    mate.examinedDepth = 1;
    mate.examined = true;
    mate.combinedScore = MATE_PAWNS;
    mate.safety = { safe: true, hangingLoss: 0, allowsMate: false, materialLoss: 0, refutationSwing: 0 };
    return result(mate, [mate], { completedDepth: 1, interrupted: false, nodes: 0, gated: 1, examined: 1, width: Infinity, verifiedMate: true });
  }

  let engine: MaterialEngine;
  try {
    engine = new MaterialEngine(fen);
  } catch {
    // A custom FEN chess.js accepts may not satisfy the 0x88 board's validation.
    const ordered = [...initial].sort((a, b) => moveSalience(board, b, options.previousMove) - moveSalience(board, a, options.previousMove));
    const chosen = freshVariation(ordered[0]);
    return result(chosen, [chosen], { completedDepth: 0, interrupted: false, nodes: 0, gated: 0, examined: 0, width: 0 });
  }
  if (options.shouldAbort?.()) throw new Error('Search cancelled.');

  const rootColor = engine.turn; // 1 = White, -1 = Black
  const parity = engine.materialPawns() * rootColor;
  const rootMoves = engine.rootMoves();
  const chessByUci = new Map(legal.map((move) => [uciOf(move), move]));
  const rankOf = (uci: string) => options.ranks?.get(uci);

  // The pipeline's candidate pool is already ordered by the engine's rank; `[]` (the FEN check and the
  // tests) means "every legal move". A stale pool falls back to every legal move rather than to nothing.
  const requested = new Set(initial.map(uciOf));
  const available = rootMoves.filter((root) => chessByUci.has(root.uci));
  const universe = available.filter((root) => requested.has(root.uci));
  const ordered = [...(universe.length ? universe : available)].sort((a, b) => {
    const rankA = rankOf(a.uci) ?? 999, rankB = rankOf(b.uci) ?? 999;
    if (rankA !== rankB) return rankA - rankB;
    const moveA = chessByUci.get(a.uci) as Move, moveB = chessByUci.get(b.uci) as Move;
    const forcing = Number(isForcingMove(moveB)) - Number(isForcingMove(moveA));
    if (forcing !== 0) return forcing;
    return moveSalience(board, moveB, options.previousMove) - moveSalience(board, moveA, options.previousMove);
  });
  if (!ordered.length) return result(fallback, [fallback], { completedDepth: 0, interrupted: false, nodes: 0, gated: 0, examined: 0, width: 0 });

  // Root breadth prunes the *inputs* to the gate. 100 is every legal move (the reference setting).
  const rootWidth = materialRootWidth(tuning, budget.ply);
  let gated = Number.isFinite(rootWidth) ? ordered.slice(0, Math.max(1, Math.round(rootWidth))) : ordered;
  // The Stockfish first choice is never gated, so it must at least be scored even when the root slider
  // is narrow. (`exempt` is empty when no engine pass ran — then nothing is exempt.)
  const exempt = new Set(ordered.filter((root) => rankOf(root.uci) === 0).map((root) => root.uci));
  for (const uci of exempt) {
    if (gated.some((root) => root.uci === uci)) continue;
    const root = ordered.find((candidate) => candidate.uci === uci);
    if (root) gated = [root, ...gated];
  }

  // Shallow screen first (cheap, and it is what catches "loses in 3-4 plies"), then deepen **every**
  // survivor one ply at a time. A per-root "go to the horizon" loop let the first candidate eat the whole
  // clock, so the chosen move could be reported at d4 while the budget burned; a global pass keeps the
  // candidates comparable and always reports a depth the whole cohort actually reached.
  const inner = Math.max(1, budget.ply - 1);
  const screen = Math.min(inner, 3);
  const widthAtPly = (ply: number) => materialWidthAtPly(tuning, Math.min(budget.ply, ply + 1), budget.ply);
  const quiescenceWidth = materialQuiescenceWidth(tuning, budget.ply);
  const searchOptions = (maxDepth: number) => ({
    maxDepth, deadline, shuffle: false, shouldAbort: options.shouldAbort, onActivity: options.onActivity,
    widthAtPly, quiescenceWidthAtPly: () => quiescenceWidth,
  });

  const entries = new Map<string, GateEntry>();
  let nodes = 0, ranOut = false;
  const record = (root: { uci: string; san: string; word: number }, score: MaterialScore) => {
    const mate: 1 | -1 | 0 = Math.abs(score.score) >= MATERIAL_MATE - 200 ? (score.score > 0 ? 1 : -1) : 0;
    const existing = entries.get(root.uci);
    if (existing && existing.depth > score.depth) return;
    entries.set(root.uci, {
      uci: root.uci, san: root.san, word: root.word, move: chessByUci.get(root.uci) as Move,
      score: mate ? mate * MATE_PAWNS : score.score / 100,
      depth: score.depth, pvUci: score.pv.map(MaterialEngine.uci), mate,
    });
  };

  for (const root of gated) {
    if (options.shouldAbort?.()) throw new Error('Search cancelled.');
    if (Date.now() >= deadline) { ranOut = true; break; }
    const score = await engine.scoreRoot(root.word, searchOptions(screen));
    if (!score) continue;
    nodes += score.nodes;
    record(root, score);
  }

  for (let depth = screen + 1; depth <= inner && !ranOut; depth++) {
    // Inside a pass, the most promising material lines go first, so a cut pass loses the least.
    const pass = [...entries.values()].sort((a, b) => b.score - a.score).map((entry) => entry.uci);
    let complete = true;
    for (const uci of pass) {
      if (options.shouldAbort?.()) throw new Error('Search cancelled.');
      if (Date.now() >= deadline) { ranOut = true; complete = false; break; }
      const root = gated.find((candidate) => candidate.uci === uci);
      if (!root) continue;
      const score = await engine.scoreRoot(root.word, searchOptions(depth));
      if (!score) { complete = false; continue; }
      nodes += score.nodes;
      record(root, score);
    }
    if (!complete) break;
  }

  const examined = [...entries.values()];
  if (!examined.length) {
    return result(fallback, [fallback], { completedDepth: 0, interrupted: true, nodes, gated: gated.length, examined: 0, width: 0 });
  }
  const deepest = Math.max(...examined.map((entry) => entry.depth));
  // Only the deepest completed cohort defines "the best material outcome": a one-ply screen has not
  // seen the reply yet, and letting it set the bar would make the attack gate chase phantom wins.
  const cohort = examined.filter((entry) => entry.depth === deepest);
  const bestSearched = Math.max(...cohort.map((entry) => entry.score));
  const interrupted = ranOut || examined.length < gated.length || examined.some((entry) => entry.depth < inner);

  const defense = fraction(tuning.defensiveAwareness, DEFAULT_TUNING.defensiveAwareness);
  const attack = fraction(tuning.attackAwareness, DEFAULT_TUNING.attackAwareness);
  const guard = fraction(tuning.blunderGuard, DEFAULT_TUNING.blunderGuard);
  const sfShare = fraction(tuning.sfPreference, DEFAULT_TUNING.sfPreference);
  const styleRandomness = fraction(tuning.randomness, DEFAULT_TUNING.randomness);
  const motifW = 0.4 + (1 - sfShare) * 1.2;
  const sfW = 0.3 + sfShare * 1.4;
  // Defense: how much material the bot will hand over. Attack: how much of an offered win it demands.
  const lossTolerance = 0.5 + (1 - defense) * 4;
  const attackGate = attack >= 0.7;
  const missThreshold = 1.5 + (1 - attack) * 2;
  const decisiveWin = bestSearched - parity >= 1.5;
  const measuredLoss = measuredLossLookup(options.scores, rootColor === 1 ? 1 : 0);
  const rootColorLetter: 'w' | 'b' = rootColor === 1 ? 'w' : 'b';
  const phase = phaseOf(nonPawnMaterialOf(board), board.moveNumber());
  const complexity = forcingComplexity(legal.filter(isForcingMove).length, legal.length);
  const timePressure = timePressureOf(options.remainingClockMs, tuning);

  type Judged = {
    entry: GateEntry;
    variation: TacticalVariation;
    safe: boolean;
    loss: number;
    gain: number;
    missed: number;
    /** The position this move reaches, without clocks (for the repetition guard). */
    afterKey: string;
    /** Material (pawns, mover POV) plus progress minus repetition: what selection ranks on. */
    rankScore: number;
  };
  const judged: Judged[] = [];
  for (const entry of examined) {
    const variation = freshVariation(entry.move);
    const pv = sanLine(fen, entry.pvUci);
    variation.pv = pv.length ? pv : [entry.san];
    variation.examined = true;
    variation.examinedDepth = Math.min(budget.ply, entry.depth + 1);
    variation.tacticalScore = entry.score;
    variation.materialScore = entry.score;
    variation.attackHint = Math.max(0, entry.score - parity);
    variation.staticAfter = staticAfterOf(entry.move.after);
    variation.salienceScore = moveSalience(board, entry.move, options.previousMove);
    variation.motifScore = motifScoreOf(bot, entry.move.after, rootColorLetter);
    if (variation.pv.length >= 3) {
      // 3-ply motifs, exactly as option A scores them: our move, their reply, our next move.
      const replay = new Chess(fen);
      for (const san of pv.slice(0, 3)) {
        try { replay.move(san); } catch { break; }
      }
      variation.motifScore = motifScoreOf(bot, replay.fen(), rootColorLetter);
    }
    const after = new Chess(entry.move.after);
    const hanging = hangingValues(after, entry.move.color);
    const captured = entry.move.captured ? MATERIAL['pnbrqk'.indexOf(entry.move.captured)] : 0;
    const hangingLoss = Math.max(0, (hanging.length ? Math.max(...hanging) : 0) - captured);
    const gain = Math.max(0, entry.score - parity);
    const loss = Math.max(0, parity - entry.score);
    const missed = Math.max(0, bestSearched - entry.score);
    const isExempt = exempt.has(entry.uci);
    const allowsMate = entry.mate === -1;
    const rejectedDefense = allowsMate || loss > lossTolerance;
    // Attack's hard gate: only at high alertness, only when a decisive win was really on the board, and
    // never for the Stockfish first choice. Below 70% this stays a style preference, so a material-only
    // verdict can never discard a good positional move.
    const rejectedAttack = attackGate && decisiveWin && !isExempt && !allowsMate && entry.mate !== 1 && missed > missThreshold;
    const safe = isExempt || !(rejectedDefense || rejectedAttack);
    variation.exempt = isExempt;
    const replySan = variation.pv[1];
    variation.safety = {
      safe, hangingLoss, allowsMate, materialLoss: safe ? 0 : loss, refutationSwing: loss,
      refutedBy: !safe && replySan ? replySan : undefined,
      reason: safe ? undefined
        : allowsMate ? `allows mate${replySan ? ` after ${replySan}` : ''}`
        : rejectedDefense ? `loses ${loss.toFixed(2)} material${replySan ? ` after ${replySan}` : ''}`
        : `misses ${missed.toFixed(2)} material${replySan ? ` by ${replySan}` : ''}`,
    };
    judged.push({ entry, variation, safe, loss, gain, missed, afterKey: positionKey(entry.move.after), rankScore: entry.score });
  }

  // Rank, never gate, on the plan. `staticAfter` is material + activity + the phase-scaled endgame terms
  // (passers, king centralisation, enemy-king edge distance, mop-up) — the same quantity option A
  // evaluates at its leaves. When material already separates the candidates it only nudges (0.3x); when
  // every move is materially equal — a won endgame — it is the only gradient there is, which is exactly
  // the difference between converting and shuffling.
  const repeatCounts = new Map<string, number>();
  const history = board.history({ verbose: true });
  for (const past of history) {
    const key = positionKey(past.before);
    repeatCounts.set(key, (repeatCounts.get(key) ?? 0) + 1);
  }
  const currentKey = positionKey(fen);
  repeatCounts.set(currentKey, (repeatCounts.get(currentKey) ?? 0) + 1);
  // The position two plies ago: recreating it is undoing the opponent's last move, the classic shuffle.
  const undoKey = history.length ? positionKey(history[history.length - 1].before) : undefined;

  const survivorScores = judged.filter((item) => item.safe).map((item) => item.entry.score);
  const spread = survivorScores.length > 1 ? Math.max(...survivorScores) - Math.min(...survivorScores) : 0;
  const progressWeight = spread <= 1 ? 1 : 0.3;
  for (const item of judged) {
    // `tacticalStatic` scores the position from the *side to move*, and after our move that is the
    // opponent — so our own evaluation after the move is its negation, while `rootStatic` is ours.
    // Getting this backwards would reward giving activity away, which is exactly the circling bug.
    const after = item.variation.staticAfter;
    const progress = after === undefined ? 0 : clamp((-after - rootStatic) * progressWeight, -1.5, 1.5);
    const repeat = repetitionPenalty(repeatCounts.get(item.afterKey) ?? 0, item.afterKey === undoKey, item.entry.score);
    item.rankScore = item.entry.score + progress - repeat;
    item.variation.tacticalScore = item.rankScore;
    const rank = rankOf(item.entry.uci);
    const rankBonus = (rank === undefined ? 0 : 1.25 / (1 + rank * .19)) * sfW;
    item.variation.combinedScore = item.variation.motifScore * motifW + item.variation.salienceScore * .38
      + clamp(item.rankScore, -20, 20) * (.55 + attack * .64 + guard * .38)
      + rankBonus + clamp(item.gain * attack * .09, 0, .62);
  }

  const survivors = judged.filter((item) => item.safe);
  // A mate the gate actually proved outranks any material score (option A does the same with
  // `provenRoot`). Without this the ±20 clamp in `combinedScore` — and the saturating win% curve in the
  // band sampler — let a non-mating move tie with a proven mate.
  const mating = survivors.filter((item) => item.entry.mate === 1);
  // If every move lost material, keep the least-bad one (A's "best material" fallback) so the bot still
  // has something to play instead of throwing.
  const pool = mating.length ? mating
    : survivors.length ? survivors
    : [judged.reduce((a, b) => (b.loss < a.loss ? b : a))];
  const styleOf = (item: Judged) => item.variation.motifScore * motifW + item.variation.salienceScore * .38
    + clamp(item.gain * attack * .09, 0, .62);
  const variations = judged.map((item) => item.variation);

  let chosen: TacticalVariation;
  if (bot.quality) {
    // Measured model, unchanged from option A: draw a band from the player's own mix, then let style
    // pick inside it. The gate has already removed the moves that simply lose material.
    const bandCandidates: BandCandidate[] = pool.map((item) => ({
      uci: item.entry.uci,
      score: item.variation.tacticalScore,
      style: styleOf(item),
      rank: rankOf(item.entry.uci),
      allowsMate: item.variation.safety.allowsMate,
      materialLoss: item.variation.safety.materialLoss,
      sfLoss: measuredLoss(item.entry.uci),
      examined: true,
      exempt: item.variation.exempt,
    }));
    const choice = chooseBandCandidate(bandCandidates, {
      profile: bot.quality, tuning, phase, timePressure, complexity,
      randomness: styleRandomness, deterministic: options.deterministic,
    });
    chosen = pool[choice.index].variation;
    chosen.quality = { band: choice.band, loss: choice.loss };
  } else {
    // Unmeasured bot: the pre-quality path, unchanged — safe moves ranked by style, softmax if random.
    const eligible = [...pool].sort((a, b) => b.variation.combinedScore - a.variation.combinedScore);
    chosen = eligible[0].variation;
    if (!options.deterministic && eligible.length > 1) {
      const temperature = .08 + styleRandomness * 2.15;
      const weights = eligible.map((item) => Math.exp((item.variation.combinedScore - chosen.combinedScore) / temperature));
      let draw = Math.random() * weights.reduce((sum, weight) => sum + weight, 0);
      chosen = eligible[weights.findIndex((weight) => (draw -= weight) < 0)]?.variation ?? chosen;
    }
  }

  const avoided = judged.filter((item) => !item.safe).sort((a, b) => b.loss - a.loss)[0]?.variation;
  const chosenItem = judged.find((item) => item.variation === chosen);
  return result(chosen, variations, {
    completedDepth: Math.max(1, chosenItem?.variation.examinedDepth ?? deepest + 1),
    interrupted, nodes, gated: gated.length, examined: examined.length,
    width: meanMaterialWidth(tuning, budget.ply),
    avoided: avoided && avoided !== chosen ? avoided : undefined,
    verifiedMate: chosenItem?.entry.mate === 1,
  });
}





