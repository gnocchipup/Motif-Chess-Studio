import { Chess, type Move } from 'chess.js';
import { Board, ensureZobristLoaded, NULL_MOVE_WORD, unpackMove } from 'gigachess/core';
import { hangingValues, MOTIFS, moveSalience } from './motifs';
import { phaseOf, QUALITY_BAND_LABEL, timePressureOf, type Phase } from './playerQuality';
import { blunderReach, chooseBandCandidate, forcingComplexity, type BandCandidate } from './selection';
import { attackPotential, isAttackedBy, MATERIAL, tacticalStatic } from './tacticalGeometry';
import { moverWinPercent } from './winPercent';
import { DEFAULT_TUNING, MAX_TACTICAL_DEPTH, type BotProfile, type QualityBand } from './types';

const MATE = 1000;
const MATE_BAND = MATE - 24;
const LIMIT = Symbol('tactical search limit');
const PROOF_LIMIT = Symbol('mate search limit');
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const numberOr = (value: number | undefined, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const fraction = (value: number | undefined, fallback: number) => clamp(numberOr(value, fallback), 0, 100) / 100;
const uciOf = (move: Move) => `${move.from}${move.to}${move.promotion || ''}`;
export const isForcingMove = (move: Move) => !!move.captured || !!move.promotion || /[+#]$/.test(move.san);

export type TacticalVariation = {
  move: Move;
  uci: string;
  san: string;
  tacticalScore: number;
  motifScore: number;
  salienceScore: number;
  combinedScore: number;
  attackHint: number;
  examinedDepth: number;
  /** Static evaluation after the move, in pawns: the only gradient in quiet endgames. */
  staticAfter?: number;
  /** True when this root actually completed a search; unsearched roots carry no score and no verdict. */
  examined: boolean;
  /** Quality band this move fell into, once the quality mixture has been applied. */
  quality?: { band: QualityBand; loss: number };
  /** Option B: the engine's first choice is exempt from the material gate (a sacrifice is not a blunder). */
  exempt?: boolean;
  /**
   * Option B: the material the gate measured for this move (pawns, mover POV) — the number the
   * defense/attack verdicts are made from. `tacticalScore` can differ: it also carries the plan
   * (static progress) and any repetition penalty that selection ranks on.
   */
  materialScore?: number;
  pv: string[];
  replyTree: { replySan: string; score: number; line: string[] }[];
  safety: {
    safe: boolean; hangingLoss: number; allowsMate: boolean; refutationSwing: number;
    /**
     * Pawns of material a searched reply wins after this move. `hangingLoss` alone is only material
     * *at stake* (a defended pawn counts); this is set when the search also measured the swing, so it
     * is the verdict the quality mixture can trust. 0 means "nothing proven", not "safe".
     */
    materialLoss: number;
    refutedBy?: string; reason?: string;
  };
};

export type TacticalSearchOptions = {
  budgetMs?: number;
  remainingClockMs?: number;
  previousMove?: Move | null;
  legalMoves?: Move[];
  ranks?: Map<string, number>;
  /**
   * White-POV engine scores per move from the MultiPV pass. When present they measure each root's cost
   * directly, instead of inferring it from the rank curve.
   */
  scores?: Map<string, { whiteCp: number; whiteMate: number | null }>;
  shouldAbort?: () => boolean;
  /**
   * Called from the search's node checkpoint while it is alive. A tournament runner's stall watchdog
   * re-arms on it, so a long (but healthy) search is never reported as a game that stopped moving.
   */
  onActivity?: () => void;
  deterministic?: boolean;
};

/** Differences below this are inside the engine's noise floor and are not evidence of a worse move. */
const SF_CP_NOISE = 40;

/**
 * Turn engine scores into "win% this move gives up" lookups, measured against the same Lichess curve the
 * player profile was built with. Mate lines count as a full swing.
 */
export function measuredLossLookup(
  scores: TacticalSearchOptions['scores'],
  rootColor: number,
): (uci: string) => number | undefined {
  if (!scores || scores.size === 0) return () => undefined;
  const turn = rootColor === 1 ? 'w' : 'b';
  const entries = [...scores.entries()].map(([uci, line]) => ({ uci, ...line }));
  const best = entries.reduce((a, b) => (a.whiteCp >= b.whiteCp ? a : b));
  const win = (line: { whiteCp: number; whiteMate: number | null }) => moverWinPercent(turn, line.whiteCp, line.whiteMate);
  const bestWin = win(best);
  const losses = new Map<string, number>();
  for (const entry of entries) {
    const mate = entry.whiteMate !== null || best.whiteMate !== null;
    const withinNoise = !mate && Math.abs(best.whiteCp - entry.whiteCp) < SF_CP_NOISE;
    losses.set(entry.uci, withinNoise ? 0 : Math.max(0, bestWin - win(entry)));
  }
  // Scores that do not discriminate (all equal, or all inside the noise floor) are not a measurement:
  // grading every move as free would silence our own search instead of informing it.
  if (Math.max(...losses.values()) <= 0) return () => undefined;
  return (uci: string) => losses.get(uci);
}

export type TacticalSearchResult = {
  chosen: Move;
  chosenVariation: TacticalVariation;
  variations: TacticalVariation[];
  nodesSearched: number;
  quiescenceNodes: number;
  effectiveDepth: number;
  completedDepth: number;
  candidateBreadth: number;
  /** Mean reply count per interior node: how wide the tree actually was, not just how deep. */
  averageWidth: number;
  budgetMs: number;
  elapsedMs: number;
  interrupted: boolean;
  safetyTriggered: boolean;
  verifiedMate: boolean;
  summaryNote: string;
  /** Search-efficiency telemetry: table hits, null-move cutoffs and table size for this search. */
  debug?: {
    ttHits: number; nullCuts: number; ttStores: number; ttSize: number;
    /** Mean children actually searched per interior node: the realised width, not the configured curve. */
    realisedWidth: number;
    /** Share of the visited nodes that were quiescence nodes — where the budget actually goes. */
    qShare: number;
    /** Measured throughput of this search (nodes per millisecond). */
    nodesPerMs: number;
    /** Option B telemetry: candidate moves fed to the material gate, and how many were scored. */
    gate?: { roots: number; examined: number };
  };
};

type RankedMove = {
  word: number; to: number; noisy: boolean; check: boolean; forcing: boolean; priority: number;
  /** A quiet move that takes an attacked piece out of danger. */
  escaping: boolean;
  /** Advancement (0-7) of a non-capturing pawn push; 0 when the move is not a pawn push. */
  push: number;
};
type Line = { score: number; path: number[]; proven: boolean; replies?: Line[] };
type Root = { variation: TacticalVariation; word: number; priority: number; selected: boolean; mateThreat: boolean; staticAfter: number; line?: Line };

/** 0 = exact score, 1 = lower bound (fail-high), 2 = upper bound (fail-low). */
type TTFlag = 0 | 1 | 2;
type TTEntry = { depth: number; score: number; flag: TTFlag; move: number };

/**
 * The four breadth controls sample the shape of the search tree, not the phase of the game.
 * Their anchors are plies 1, 4, 8 and MAX_TACTICAL_DEPTH on the 1..11 depth skeleton; the curve
 * is rescaled to the depth actually searched, so the last control always describes the horizon.
 */
/**
 * The four numeric breadth controls. The tuning block also holds the tactical-engine choice and other
 * settings, so helpers that interpolate the curve narrow to these keys instead of `keyof BotTuning`.
 */
export type BreadthKey = 'breadthEarly' | 'breadthMidEarly' | 'breadthMidLate' | 'breadthLate';

const BREADTH_ANCHORS: { ply: number; key: BreadthKey }[] = [
  { ply: 1, key: 'breadthEarly' },
  { ply: 4, key: 'breadthMidEarly' },
  { ply: 8, key: 'breadthMidLate' },
  { ply: MAX_TACTICAL_DEPTH, key: 'breadthLate' },
];
/** Candidate counts at 100% breadth. Quiescence keeps the old multiplier; the interior width does not. */
const QUIESCENCE_WIDTH_BASE = 5.8;

/** Transposition table and null-move pruning, borrowed from the material engine in engineComparison.md. */
const TT_LIMIT = 24000;
const NULL_MOVE_MIN_DEPTH = 3;
const NULL_MOVE_REDUCTION = 3;
/** Mate-range scores are never cached and positions near the fifty-move rule are never stored. */
const TT_HALFMOVE_LIMIT = 80;
/**
 * Nodes per millisecond. The node ceiling follows the clock so a generous time budget is actually used;
 * a fixed formula used to stop after ~30k nodes with most of the budget unspent. Measured throughput is
 * 96-170k nodes/s (median ~118k) on the standard positions, so 92 is a deliberate floor: the node ceiling
 * fires slightly before the wall clock and the last, incomplete pass is dropped instead of half-trusted.
 * It is also what keeps short budgets byte-identical — raising it to the measured rate would raise every
 * 2.6 s budget's `maxNodes` too.
 */
const NODES_PER_MS = 92;
/**
 * Node ceiling. Below this budget the ceiling is the planning formula (`budgetMs × NODES_PER_MS` — the
 * shape the width↔depth loop is calibrated against), so short budgets and 200/450/1000 ms event caps are
 * byte-identical to what they were. Above it the **wall clock** is the limiter and the ceiling is only
 * `MAX_SEARCH_NODES`. The fixed formula stopped a long search ~15 % short of its budget (measured:
 * 1,012,000 nodes in 9.3 s of an 11 s budget), which hid every throughput win — a cheaper search simply
 * finished its node quota sooner, at the same depth.
 */
export const NODE_CAP_BUDGET_MS = 3000;
/**
 * A safety net, not a plan. `maxNodes` grows with `budgetMs` (≈92 nodes/ms), so a short budget never
 * comes near this ceiling: 2.6 s asks for ~240-300k, and only a 10 s+ budget can reach 1.2M. It used to
 * be 420k, which capped a long clock at the same breadth/depth as a 4.5 s one and made "15+10" buy
 * nothing over "3+2".
 */
export const MAX_SEARCH_NODES = 1200000;
/**
 * The most wall clock a single search may take, however much time the clock has left. Without it a
 * depth-11 bot on a 15+10 clock was pinned to 5 s per move (two hard caps above the clock: this one and
 * `MAX_SEARCH_NODES`), so it never reached its nominal depth. The clock still wins when it is shorter:
 * `remaining * .22` and `remaining - 30` stay in the same `min`.
 */
export const LONG_SEARCH_MS = 12000;
/**
 * Undo slots for the packed board. A line can nest deeper than the nominal depth: a pawn push onto its
 * 6th/7th rank is extended a ply (twice per pawn), and quiescence adds `qPlies` plus one checked ply. The
 * old `MAX_TACTICAL_DEPTH + 8` pool (19 slots) was reachable in pawn-rich positions, and an out-of-range
 * slot makes gigachess' `makeMove` read `undefined.words` — which is the "Cannot read properties of
 * undefined (reading 'words')" crash that adjudicated a tournament game.
 */
const MAX_SEARCH_PLY = MAX_TACTICAL_DEPTH + 24;
/** Static score used when a line reaches the ply cap: no more searching below this point. */
const PLY_CAP_LINE = (work: Board, pieces: Uint8Array): Line => ({ score: tacticalStatic(work, pieces), path: [], proven: false });
/** Static penalty for a position that has already occurred in this line: stop shuffling, keep progressing. */
const REPEAT_PENALTY = 0.18;

const searchDepth = (depth: number) => clamp(Math.round(numberOr(depth, MAX_TACTICAL_DEPTH)), 1, MAX_TACTICAL_DEPTH);

function breadthSetting(tuning: BotProfile['tuning'], key: BreadthKey): number {
  const value = tuning?.[key];
  return clamp(typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_TUNING[key], 0, 100);
}

/** Ply position of each breadth control inside a search of `depth` plies (ply 1 is the root move list). */
export function breadthAnchorPlies(depth: number, skeleton = MAX_TACTICAL_DEPTH): { key: BreadthKey; ply: number }[] {
  const total = clamp(Math.round(skeleton), 1, 100);
  const plies = clamp(Math.round(numberOr(depth, total)), 1, total);
  const span = Math.max(1, total - 1);
  return BREADTH_ANCHORS.map(({ ply, key }) => ({ key, ply: 1 + ((ply - 1) / span) * (plies - 1) }));
}

/**
 * Candidate breadth (0-100) at a search ply: piecewise-linear between the four controls across the
 * configured depth. Ply 1 is the root; the last control applies at the horizon of that search.
 *
 * `skeleton` is the depth the four anchors were designed for. Option A searches at most
 * `MAX_TACTICAL_DEPTH` plies; option B's material gate searches up to `MAX_MATERIAL_PLY`, so its
 * anchors stretch to that horizon instead of pretending ply 12 is ply 11.
 */
export function breadthAtPly(tuning: BotProfile['tuning'], ply: number, depth: number, skeleton = MAX_TACTICAL_DEPTH): number {
  const anchors = breadthAnchorPlies(depth, skeleton).map(({ ply: anchorPly, key }) => ({ ply: anchorPly, value: breadthSetting(tuning, key) }));
  const first = anchors[0];
  const last = anchors[anchors.length - 1];
  if (last.ply <= first.ply || ply <= first.ply) return first.value;
  for (let index = 1; index < anchors.length; index++) {
    if (ply <= anchors[index].ply) {
      const from = anchors[index - 1], to = anchors[index];
      return from.value + ((to.value - from.value) * (ply - from.ply)) / (to.ply - from.ply);
    }
  }
  return last.value;
}

/** Mean breadth across a search of `depth` plies; it scales the node budget to the tree's shape. */
export function averageBreadth(tuning: BotProfile['tuning'], depth: number): number {
  const plies = searchDepth(depth);
  if (plies === 1) return breadthAtPly(tuning, 1, 1);
  let total = 0;
  for (let ply = 1; ply <= plies; ply++) total += breadthAtPly(tuning, ply, plies);
  return total / plies;
}

/** Branching-width multiplier: 0 -> 0.30 (best child only), 50 -> 1.00 (baseline), 100 -> 1.70 (wide). */
export function breadthWidthMultiplier(breadth: number): number {
  return 0.3 + (clamp(numberOr(breadth, DEFAULT_TUNING.breadthMidLate), 0, 100) / 100) * 1.4;
}

/**
 * Reply count a slider value buys at one node. The old mapping was `4.2 × breadthWidthMultiplier` — 5 at
 * 65 and 7 at 100 — so "100" was still a narrow search; a personality that is meant to calculate widely
 * could not. The range is now 2..14, and 50 (the historical baseline) is 8.
 */
const BRANCH_WIDTH_MIN = 2;
const BRANCH_WIDTH_MAX = 14;
const ROOT_WIDTH_MIN = 4;
const ROOT_WIDTH_MAX = 20;

function widthFromBreadth(breadth: number, min: number, max: number): number {
  return Math.round(min + (clamp(numberOr(breadth, 50), 0, 100) / 100) * (max - min));
}

/**
 * Reply count an interior node keeps at a breadth setting. 2..14, with 50 (the historical baseline)
 * at 8. Option B reuses this mapping but treats 100 as "no cap at all", which is what makes its
 * all-sliders-high search identical to the unmodified material engine.
 */
export function branchWidthForBreadth(breadth: number): number {
  return Math.max(1, widthFromBreadth(breadth, BRANCH_WIDTH_MIN, BRANCH_WIDTH_MAX));
}

/** Root candidates a breadth setting buys (4..20). */
export function rootWidthForBreadth(breadth: number): number {
  return widthFromBreadth(breadth, ROOT_WIDTH_MIN, ROOT_WIDTH_MAX);
}

/** Captures kept in quiescence at a breadth setting (2..10). */
export function quiescenceWidthForBreadth(breadth: number): number {
  return Math.max(2, Math.round(QUIESCENCE_WIDTH_BASE * breadthWidthMultiplier(breadth)));
}

/** Children examined at a node on search ply `ply` (1 = the root move list). */
export function branchWidthAtPly(tuning: BotProfile['tuning'], ply: number, depth: number): number {
  return branchWidthForBreadth(breadthAtPly(tuning, ply, depth));
}

/** Root candidates a breadth slider value buys (the root is scored separately and can be wider). */
export function rootWidthFromBreadth(breadth: number): number {
  return rootWidthForBreadth(breadth);
}

/** Mean reply count across the interior plies of a search, used to keep width and depth in one budget. */
export function averageBranchWidth(tuning: BotProfile['tuning'], depth: number): number {
  const plies = searchDepth(depth);
  if (plies <= 1) return Math.max(1, widthFromBreadth(breadthAtPly(tuning, 1, 1), BRANCH_WIDTH_MIN, BRANCH_WIDTH_MAX));
  let total = 0;
  for (let ply = 2; ply <= plies; ply++) total += branchWidthAtPly(tuning, ply, plies);
  return total / (plies - 1);
}

/**
 * Ordinary breadth pruning: keep the widest-ranked children, never drop a forcing move (a check, a
 * promotion or a capture that wins material), and keep a couple of escapes so a threatened piece always
 * has somewhere to go. Letting the reply set be pure captures-and-checks is what made the search believe
 * Black had to trade queens after 28.Rf4 instead of stepping the queen away.
 */
export function selectBranchChildren<T extends { forcing: boolean; escaping?: boolean }>(ordered: T[], width: number): T[] {
  const keep = Math.max(1, Math.round(numberOr(width, 2)));
  if (ordered.length <= keep) return ordered;
  const head = ordered.slice(0, keep);
  let escapes = 0;
  for (const move of ordered.slice(keep)) {
    if (move.forcing) { head.push(move); continue; }
    if (move.escaping && escapes < 3) { head.push(move); escapes += 1; }
  }
  return head;
}

export function computeSearchBudget(board: Chess, bot: BotProfile, legal: Move[], options: TacticalSearchOptions) {
  const depth = searchDepth(numberOr(bot.tuning.tacticalDepth, DEFAULT_TUNING.tacticalDepth));
  const remaining = Math.max(0, numberOr(options.remainingClockMs, 180000));
  const trouble = Math.max(5, numberOr(bot.tuning.troubleSeconds, DEFAULT_TUNING.troubleSeconds)) * 1000;
  const highComplexity = board.isCheck() || legal.filter(isForcingMove).length >= 4;
  const inTimeTrouble = remaining < trouble;
  let effectiveDepth = remaining < 1500 ? 1 : remaining < 4500 ? Math.min(2, depth)
    : inTimeTrouble ? Math.max(1, Math.ceil(depth * .65)) : depth;
  const width = remaining < 4500 ? .62 : inTimeTrouble ? .8 : highComplexity ? 1.12 : 1;
  const available = Math.max(0, Math.min(numberOr(options.budgetMs, 420), LONG_SEARCH_MS, remaining * .22, remaining - 30));
  const budgetMs = Math.floor(remaining < 4500 ? Math.min(available, 110, remaining * .12)
    : available * (inTimeTrouble ? .82 : highComplexity || depth > 5 ? 1 : .9));
  // Planning model for the width↔depth trade, and (for short budgets) the hard node ceiling. Above
  // NODE_CAP_BUDGET_MS the clock decides and the ceiling is only the MAX_SEARCH_NODES safety net, so a
  // faster search really does buy depth instead of finishing its node quota sooner.
  const planNodes = (depthToSearch: number) => Math.round(clamp(
    budgetMs * NODES_PER_MS * (0.75 + (averageBreadth(bot.tuning, depthToSearch) / 100) * 0.5) * width,
    4000 + depthToSearch * 700,
    MAX_SEARCH_NODES,
  ));
  // Width and depth share one budget: at the node rate this search actually achieves, an alpha-beta tree
  // fits roughly `width^(depth/2)` real nodes. A wide bot at a deep horizon cannot have both, so drop a ply
  // instead of pretending to search eleven of them — the alternative is a tree that is wide on paper and
  // six nodes deep in practice.
  while (effectiveDepth > 3) {
    const cost = Math.pow(averageBranchWidth(bot.tuning, effectiveDepth), Math.ceil(effectiveDepth / 2));
    if (cost <= planNodes(effectiveDepth)) break;
    effectiveDepth -= 1;
  }
  return {
    effectiveDepth,
    budgetMs,
    rootBreadth: Math.min(legal.length, Math.max(2, Math.round(rootWidthFromBreadth(breadthAtPly(bot.tuning, 1, effectiveDepth)) * width))),
    quiescenceWidth: quiescenceWidthForBreadth(breadthAtPly(bot.tuning, effectiveDepth, effectiveDepth)),
    averageWidth: averageBranchWidth(bot.tuning, effectiveDepth),
    qPlies: remaining < 4500 ? 2 : highComplexity || depth >= 6 ? 4 : 3,
    maxNodes: budgetMs <= NODE_CAP_BUDGET_MS ? planNodes(effectiveDepth) : MAX_SEARCH_NODES,
    highComplexity,
    inTimeTrouble,
  };
}

function motifAlignment(board: Chess, move: Move, bot: BotProfile): number {
  let score = 0;
  for (const motif of MOTIFS) {
    const weight = bot.motifWeights[motif.id];
    if (weight && motif.test(board, move.color)) score += weight;
  }
  return score;
}

function freshVariation(move: Move): TacticalVariation {
  return {
    move, uci: uciOf(move), san: move.san, tacticalScore: 0, motifScore: 0, salienceScore: 0, combinedScore: 0,
    attackHint: 0, examinedDepth: 0, examined: false, pv: [move.san], replyTree: [],
    safety: { safe: false, hangingLoss: 0, allowsMate: false, materialLoss: 0, refutationSwing: 0 },
  };
}

/** Native move generation is only used for local calculation; the game board and motifs stay on chess.js. */
export async function runSelectiveTacticalSearch(
  board: Chess, candidates: Move[], bot: BotProfile, options: TacticalSearchOptions = {},
): Promise<TacticalSearchResult> {
  const started = performance.now();
  const legal = options.legalMoves ?? board.moves({ verbose: true });
  if (!legal.length) throw new Error('No legal bot move.');
  const initial = candidates.length ? candidates : legal;
  const budget = computeSearchBudget(board, bot, legal, options);
  const deadline = started + budget.budgetMs;
  const attack = fraction(bot.tuning.attackAwareness, DEFAULT_TUNING.attackAwareness);
  const defense = fraction(bot.tuning.defensiveAwareness, DEFAULT_TUNING.defensiveAwareness);
  const guard = fraction(bot.tuning.blunderGuard, DEFAULT_TUNING.blunderGuard);
  // Motif vs Stockfish preference: 0 leans on learned motifs, 100 leans on Stockfish's ranking (50 = neutral).
  const sfShare = fraction(bot.tuning.sfPreference, DEFAULT_TUNING.sfPreference);
  const motifW = 0.4 + (1 - sfShare) * 1.2;
  const sfW = 0.3 + sfShare * 1.4;
  const styleRandomness = fraction(bot.tuning.randomness, DEFAULT_TUNING.randomness);
  let nodesSearched = 0, quiescenceNodes = 0, completedDepth = 0;
  /** Children actually expanded at interior nodes — the realised width, for telemetry only. */
  let childrenSearched = 0;
  let ttHits = 0, nullCuts = 0, ttStores = 0;
  /** Board facts for the quality mixture, filled once the packed board is ready. */
  let phase: Phase = 'middlegame';
  let complexity = 0;
  /** Per-search transposition table. Mate-range scores are excluded so every proven line keeps its path. */
  const tt = new Map<string, TTEntry>();
  let interrupted = false;

  const motifPlies = () => (completedDepth >= 3 && !budget.inTimeTrouble ? 3 : 1);

  function result(chosen: TacticalVariation, variations: TacticalVariation[], verifiedMate = false, avoided?: TacticalVariation): TacticalSearchResult {
    const depthText = completedDepth ? `d${completedDepth} × ~${Math.round(budget.averageWidth)} (cap ${budget.effectiveDepth})` : 'Quick decision';
    const mateText = verifiedMate ? ` / verified mate in ${Math.ceil(chosen.pv.length / 2)}` : '';
    const avoidedText = avoided?.safety.reason ? ` / avoided ${avoided.san}: ${avoided.safety.reason}` : '';
    // A move chosen outside the best band says so, so a review can tell "the mixture asked for this"
    // apart from "the search could not see anything better".
    const bandText = chosen.quality && chosen.quality.band !== 'top'
      ? ` / played ${QUALITY_BAND_LABEL[chosen.quality.band]} (−${chosen.quality.loss}% win)` : '';
    const elapsed = Math.max(1, Math.round(performance.now() - started));
    const totalNodes = nodesSearched + quiescenceNodes;
    return {
      chosen: chosen.move, chosenVariation: chosen, variations, nodesSearched, quiescenceNodes,
      effectiveDepth: budget.effectiveDepth, completedDepth, candidateBreadth: budget.rootBreadth,
      averageWidth: budget.averageWidth,
      budgetMs: budget.budgetMs, elapsedMs: elapsed,
      interrupted, safetyTriggered: !!avoided, verifiedMate,
      debug: {
        ttHits, nullCuts, ttStores, ttSize: tt.size,
        realisedWidth: nodesSearched ? childrenSearched / nodesSearched : 0,
        qShare: totalNodes ? quiescenceNodes / totalNodes : 0,
        nodesPerMs: totalNodes / elapsed,
      },
      summaryNote: `${depthText} / motifs ${motifPlies()}-ply / ${totalNodes} nodes${mateText}${bandText} / PV: ${chosen.pv.join(' ')}${avoidedText}`,
    };
  }

  const directMate = legal.find((move) => move.san.endsWith('#'));
  if (directMate && !options.shouldAbort?.()) {
    completedDepth = 1;
    const mate = freshVariation(directMate);
    mate.tacticalScore = MATE - 1;
    mate.examinedDepth = 1;
    mate.safety.safe = true;
    return result(mate, [mate], true);
  }

  const fallback = freshVariation(initial[0]);
  if (options.shouldAbort?.() || performance.now() >= deadline) {
    interrupted = true;
    return result(fallback, [fallback]);
  }

  const fen = board.fen();
  let work: Board;
  try {
    await ensureZobristLoaded();
    work = Board.fromFen(fen);
  } catch {
    // A custom FEN accepted by chess.js may not satisfy the packed board's stricter validation.
    const legalFallback = [...initial].sort((a, b) => moveSalience(board, b, options.previousMove) - moveSalience(board, a, options.previousMove));
    const variation = freshVariation(legalFallback[0]);
    return result(variation, [variation]);
  }

  const rootColor = work.turn;
  const rootUndo = work.clone();
  const orderUndo = work.clone();
  const nullUndo = work.clone();
  const repliesUndo = work.clone();
  const undos = Array.from({ length: MAX_SEARCH_PLY }, () => work.clone());
  const pieces = new Uint8Array(64);
  const before = new Uint8Array(64);
  const rootStatic = tacticalStatic(work, pieces);
  const hints = new Map<string, number>();
  const repetitions = new Map<string, number>();
  const nullUndos = Array.from({ length: MAX_SEARCH_PLY }, () => work.clone());
  let lastYield = started;
  let proofDeadline = Infinity;
  let proofNodeLimit = Infinity;
  let proofMode = false;

  function checkTime(now = performance.now()) {
    if (options.shouldAbort?.() || now >= deadline || nodesSearched + quiescenceNodes >= budget.maxNodes) throw LIMIT;
    if (proofMode && (now >= proofDeadline || nodesSearched >= proofNodeLimit)) throw PROOF_LIMIT;
  }

  function checkpoint(): void | Promise<void> {
    const now = performance.now();
    checkTime(now);
    if (now - lastYield < 8) return;
    // One beat per yield (not per node): a runner only needs to know the search is alive, and the
    // interval stays far below any stall limit.
    options.onActivity?.();
    return new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => { lastYield = performance.now(); checkTime(lastYield); });
  }

  function visit(q = false): void | Promise<void> {
    const pause = checkpoint();
    if (q) quiescenceNodes += 1;
    else nodesSearched += 1;
    return pause;
  }

  function keyForNode() { return work.repetitionKeyHex(); }

  function isDraw(key: string) {
    return (repetitions.get(key) ?? 0) >= 2 || work.isFiftyMoveDraw() || work.isInsufficientMaterial();
  }

  /**
   * A draw is not worth exactly nothing. The side that is materially ahead must avoid one, and the
   * side that is behind is content to take it. Without this every shuffle in a won endgame scores the
   * same as progress, which is why the bot used to wander instead of converting.
   */
  function drawScore(): number {
    return -clamp(tacticalStatic(work, pieces) * 0.5, -1.2, 1.2);
  }

  function pushKey(key: string) { repetitions.set(key, (repetitions.get(key) ?? 0) + 1); }
  function popKey(key: string) {
    const count = repetitions.get(key) ?? 0;
    if (count <= 1) repetitions.delete(key);
    else repetitions.set(key, count - 1);
  }

  /** Null-move pruning is unsound in pawn endings, so the side to move needs a non-pawn piece. */
  function hasNonPawnMaterial(color: number): boolean {
    work.readPieces(pieces);
    for (let square = 0; square < 64; square++) {
      const piece = pieces[square];
      if (!piece) continue;
      const role = (piece - 1) % 6;
      if (role === 0 || role === 5) continue;
      if ((piece <= 6 ? 1 : 0) === color) return true;
    }
    return false;
  }

  function orderMoves(words: Uint16Array, lastTo: number, hint: number | undefined, seeThreats: boolean, withChecks = true): RankedMove[] {
    const mover = work.turn;
    const opponent = mover === 1 ? 0 : 1;
    const enemyKing = work.kingSquare(opponent);
    if (seeThreats) work.readPieces(before);
    const tacticalAwareness = mover === rootColor ? attack : defense;
    const ordered: RankedMove[] = [];
    // In an endgame the winning king move is the one that steps in front of its passed pawn to
    // shepherd it toward promotion (the square it will push to next). Centrality ordering ranks that
    // quiet move low, so without this it gets pruned at interior nodes and the search only sees greedy
    // promotions that walk into a draw. Only advanced, passed pawns contribute, so the middlegame is
    // untouched.
    const escortSquares: number[] = [];
    if (phase === 'endgame') {
      work.readPieces(pieces);
      for (let square = 0; square < 64; square++) {
        const piece = pieces[square];
        if (!piece || (piece - 1) % 6 !== 0 || (piece <= 6 ? 1 : 0) !== mover) continue;
        const rank = square >> 3, file = square & 7;
        const advance = mover === 1 ? rank : 7 - rank;
        if (advance < 4) continue;
        const pushRank = mover === 1 ? rank + 1 : rank - 1;
        if (pushRank < 0 || pushRank > 7) continue;
        let passed = true;
        for (let f = Math.max(0, file - 1); f <= Math.min(7, file + 1) && passed; f++) {
          for (let r = pushRank; r >= 0 && r <= 7; r += mover === 1 ? 1 : -1) {
            const other = pieces[f + r * 8];
            if (other && (other <= 6 ? 1 : 0) !== mover && (other - 1) % 6 === 0) { passed = false; break; }
          }
        }
        if (passed) escortSquares.push(file + pushRank * 8);
      }
    }
    const escorts = (square: number) => escortSquares.some((s) =>
      s !== square && Math.abs((square & 7) - (s & 7)) <= 1 && Math.abs((square >> 3) - (s >> 3)) <= 1);
    for (const word of words) {
      const { from, to, promo } = unpackMove(word);
      const role = work.roleAt(from);
      const taken = work.colorAt(to) === opponent ? work.roleAt(to) : role === 0 && work.epSquare === to ? 0 : -1;
      let check = false, mate = false, threat = 0, escapes = false;
      if (withChecks || seeThreats) {
        work.makeMove(word, orderUndo);
        check = work.inCheck();
        mate = check && work.countLegalMoves() === 0;
        if (seeThreats && taken < 0 && !promo && role !== 5) {
          work.readPieces(pieces);
          threat = Math.max(0, attackPotential(pieces, to, enemyKing) - attackPotential(before, from, enemyKing));
          // A piece that is attacked by something no more valuable than itself has to move, and "step it
          // out" is the quiet refutation a narrow reply set drops: after 28.Rf4 the only good answer was
          // 28...Qd5, and every capture and check outranked it, so the search believed Black had to play
          // 28...Qxf4?? and rated the rook move as winning.
          escapes = isAttackedBy(before, from, opponent, MATERIAL[role] - .05)
            && !isAttackedBy(pieces, to, opponent, MATERIAL[role] - .05);
        }
        work.unmakeMove(orderUndo);
      }
      const capture = taken >= 0 ? 2.5 + MATERIAL[taken] * 1.2 - (role === 5 ? .05 : MATERIAL[role] * .23) + (lastTo === to ? 1.2 : 0) : 0;
      const center = 7 - Math.abs((to & 7) - 3.5) - Math.abs((to >> 3) - 3.5);
      // A quiet pawn push onto its 6th or 7th rank is the engine of every pawn endgame. It is neither a
      // capture nor a check, so ordinary breadth pruning used to drop it and the search never reached
      // the promotion it forces — which is exactly why a won K+P ending scored every king move the same.
      const push = role === 0 && taken < 0 && !promo ? (mover === 1 ? to >> 3 : 7 - (to >> 3)) : 0;
      const nearPromotion = push >= 5;
      const supports = role === 5 && escorts(to);
      const priority = (mate ? 90 : 0) + (word === hint ? 25 : 0) + capture + (promo ? 6 + MATERIAL[promo] : 0)
        + (check ? 3.5 + tacticalAwareness * 2.5 : 0) + threat * tacticalAwareness + center * .035
        + (nearPromotion ? 3.4 : 0) + (supports ? 3.6 : 0)
        // The more valuable the attacked piece, the more urgent it is to move it: a queen step beats most
        // quiet alternatives, a pawn shuffle does not.
        + (escapes ? 1.2 + MATERIAL[role] * .45 : 0);
      // Forcing moves survive ordinary breadth pruning: mate, check, promotion, a material-winning
      // capture, a near-promotion pawn push, or the king stepping in front of its passer to escort it.
      const forcing = mate || check || promo !== 0 || (taken >= 0 && MATERIAL[taken] >= MATERIAL[role] - .05) || nearPromotion || supports;
      ordered.push({ word, to, noisy: taken >= 0 || promo !== 0, check, forcing, escaping: escapes, priority, push });
    }
    return ordered.sort((a, b) => b.priority - a.priority);
  }

  async function quiesce(alpha: number, beta: number, ply: number, left: number, lastTo: number): Promise<Line> {
    if (ply >= MAX_SEARCH_PLY - 1) return PLY_CAP_LINE(work, pieces);
    const pause = visit(true);
    if (pause) await pause;
    const legalWords = work.legalMoves();
    const checked = work.inCheck();
    if (!legalWords.length) return { score: checked ? -MATE + ply : 0, path: [], proven: checked };
    const key = keyForNode();
    if (isDraw(key)) return { score: drawScore(), path: [], proven: false };
    // A second visit to the same position is not a draw yet, but a human does not shuffle: lower the
    // static score of a repeated position so a repetition line loses to real progress.
    const repeated = (repetitions.get(key) ?? 0) >= 1;
    const stand = tacticalStatic(work, pieces) - (repeated ? REPEAT_PENALTY : 0);
    if (left < 0 || (left === 0 && !checked)) return { score: stand, path: [], proven: false };
    let best: Line = { score: checked ? -Infinity : stand, path: [], proven: false };
    if (!checked) {
      if (stand >= beta) return best;
      alpha = Math.max(alpha, stand);
    }
    const moves = orderMoves(legalWords, lastTo, undefined, false, checked || left === budget.qPlies);
    // Quiescence keeps its own width, taken from the breadth configured for the horizon of this search.
    const selected = checked ? moves
      : moves.filter((move) => move.noisy || move.push >= 5 || (left === budget.qPlies && move.check)).slice(0, budget.quiescenceWidth);
    let visited = 0, allMated = true;
    const replies: Line[] | undefined = ply === 1 ? [] : undefined;
    pushKey(key);
    try {
      for (const move of selected) {
        work.makeMove(move.word, undos[ply]);
        let child: Line;
        try { child = await quiesce(-beta, -alpha, ply + 1, left - 1, move.to); }
        finally { work.unmakeMove(undos[ply]); }
        const score = -child.score;
        visited += 1;
        allMated &&= child.proven && score <= -MATE_BAND;
        const line: Line = { score, path: [move.word, ...child.path], proven: child.proven && score >= MATE_BAND };
        replies?.push(line);
        if (score > best.score) best = line;
        alpha = Math.max(alpha, score);
        if (alpha >= beta) break;
      }
    } finally { popKey(key); }
    if (checked && allMated && visited === legalWords.length) best.proven = true;
    return { ...best, replies };
  }

  async function negamax(depth: number, alpha: number, beta: number, ply: number, lastTo: number): Promise<Line> {
    if (ply >= MAX_SEARCH_PLY - 1) return PLY_CAP_LINE(work, pieces);
    if (depth === 0) return quiesce(alpha, beta, ply, budget.qPlies, lastTo);
    const pause = visit();
    if (pause) await pause;
    const key = keyForNode();
    if (isDraw(key)) return { score: drawScore(), path: [], proven: false };
    const alphaIn = alpha, betaIn = beta;
    const cached = tt.get(key);
    // Probe before move generation: a hit then skips the whole subtree, not just its search.
    // Ply 1 keeps its reply tree, which a table hit cannot reproduce.
    if (cached && ply > 1 && cached.depth >= depth
      && (cached.flag === 0 || (cached.flag === 1 && cached.score >= beta) || (cached.flag === 2 && cached.score <= alpha))) {
      ttHits += 1;
      return { score: cached.score, path: [], proven: false };
    }
    const checked = work.inCheck();
    const legalWords = work.legalMoves();
    if (!legalWords.length) return { score: checked ? -MATE + ply : 0, path: [], proven: checked };
    const ourTurn = work.turn === rootColor;
    // Null move: hand the opponent a free move at reduced depth. Excluded in check, in pawn endings
    // and close to mate scores; a fail-high is only a lower bound, so the returned score stays < MATE_BAND.
    if (!checked && depth >= NULL_MOVE_MIN_DEPTH && beta < MATE_BAND && ply < budget.effectiveDepth
      && hasNonPawnMaterial(work.turn)) {
      work.makeMove(NULL_MOVE_WORD, nullUndos[ply]);
      let nullScore = -Infinity;
      try {
        nullScore = -(await negamax(Math.max(0, depth - 1 - NULL_MOVE_REDUCTION), -beta, -beta + 1, ply + 1, -1)).score;
      } finally { work.unmakeMove(nullUndos[ply]); }
      if (nullScore >= beta) { nullCuts += 1; return { score: beta, path: [], proven: false }; }
    }
    // Threat analysis at shallow plies drives both the ordering (attack potential) and the escape flag:
    // a piece under attack is the one whose quiet moves matter, and those are the moves breadth pruning
    // drops. It runs regardless of how defensive the bot is tuned, because a missed refutation is not a
    // style choice.
    const analyseThreats = depth >= 2 && ply <= 5;
    const ordered = orderMoves(legalWords, lastTo, hints.get(key) ?? cached?.move, analyseThreats);
    // Breadth at this level of the tree comes from the interpolated curve, not from the game phase.
    // The opponent's plies get a wider floor: the engine's known blind spot is *their* best quiet
    // resource (a defensive king move, a queen stepping away), and a narrower reply set is what turned
    // 28.Rxf6 into "winning" in the gauntlet game.
    const level = ply + 1;
    const width = Math.max(1, branchWidthAtPly(bot.tuning, level, budget.effectiveDepth)
      + (ourTurn ? 0 : Math.round((defense - .5) * 3) + 4));
    // Check evasions are never pruned; otherwise forcing moves survive even when breadth is tight.
    const selected = checked ? ordered : selectBranchChildren(ordered, width);
    childrenSearched += selected.length;
    const replies: Line[] | undefined = ply === 1 ? [] : undefined;
    let best: Line = { score: -Infinity, path: [], proven: false };
    let allMated = true, visited = 0;
    pushKey(key);
    try {
      for (const move of selected) {
        work.makeMove(move.word, undos[ply]);
        let child: Line;
        // Extend a near-promotion pawn push by one ply so the promotion it forces stays inside the horizon.
        try { child = await negamax(depth - 1 + (move.push >= 5 ? 1 : 0), -beta, -alpha, ply + 1, move.to); }
        finally { work.unmakeMove(undos[ply]); }
        const score = -child.score;
        const line: Line = { score, path: [move.word, ...child.path], proven: child.proven && score >= MATE_BAND };
        replies?.push(line);
        visited += 1;
        allMated &&= child.proven && score <= -MATE_BAND;
        if (score > best.score) best = line;
        alpha = Math.max(alpha, score);
        if (alpha >= beta) break;
      }
    } finally { popKey(key); }
    if (allMated && visited === legalWords.length) best.proven = true;
    if (best.path.length && hints.size < 24000) hints.set(key, best.path[0]);
    // Cache bounds only for ordinary scores; a proven line must always come back with its path.
    if (Number.isFinite(best.score) && Math.abs(best.score) < MATE_BAND
      && work.halfmove < TT_HALFMOVE_LIMIT && tt.size < TT_LIMIT) {
      const flag: TTFlag = best.score >= betaIn ? 1 : best.score <= alphaIn ? 2 : 0;
      tt.set(key, { depth, score: best.score, flag, move: best.path[0] ?? 0 });
      ttStores += 1;
    }
    return { ...best, replies };
  }

  // A null reply is only a cue to investigate a quiet mating threat. It is never used as proof.
  function mateThreat(): boolean {
    if (work.inCheck()) return false;
    work.makeMove(NULL_MOVE_WORD, nullUndo);
    try {
      for (const reply of work.legalMoves()) {
        work.makeMove(reply, repliesUndo);
        const mate = work.inCheck() && work.countLegalMoves() === 0;
        work.unmakeMove(repliesUndo);
        if (mate) return true;
      }
      return false;
    } finally { work.unmakeMove(nullUndo); }
  }

  const noMateByDepth = new Map<string, number>();
  async function proveMate(left: number, ply: number, lastTo: number, replies?: Line[]): Promise<number[] | null> {
    if (ply >= MAX_SEARCH_PLY - 1) return null;
    const pause = visit();
    if (pause) await pause;
    const checked = work.inCheck();
    const attacker = work.turn === rootColor;
    const legalWords = work.legalMoves();
    if (!legalWords.length) return checked && !attacker ? [] : null;
    if (left === 0) return null;
    const key = keyForNode();
    if (isDraw(key)) return null;
    const proofKey = `${key}:${work.halfmove}`;
    if ((noMateByDepth.get(proofKey) ?? -1) >= left) return null;
    const hint = hints.get(key);
    const ordered = orderMoves(legalWords, lastTo, hint, false);
    // Search selected attacks, but verify against every legal defense, even against a quiet key.
    const moves = attacker ? ordered.filter((move) => move.check || (attack >= .8 && move.word === hint)) : ordered;
    let longest: number[] = [];
    pushKey(key);
    try {
      for (const move of moves) {
        work.makeMove(move.word, undos[ply]);
        let continuation: number[] | null;
        try { continuation = await proveMate(left - 1, ply + 1, move.to); }
        finally { work.unmakeMove(undos[ply]); }
        if (attacker && continuation) return [move.word, ...continuation];
        if (!attacker && continuation === null) {
          noMateByDepth.set(proofKey, left);
          return null;
        }
        if (continuation) {
          const path = [move.word, ...continuation];
          replies?.push({ path, score: -MATE + ply + path.length, proven: true });
          if (path.length >= longest.length) longest = path;
        }
      }
    } finally { popKey(key); }
    if (!attacker) return longest;
    noMateByDepth.set(proofKey, left);
    return null;
  }

  const initialUcis = new Set(initial.map(uciOf));
  const roots: Root[] = [];
  const rootKey = keyForNode();
  const danger = work.inCheck();
  const enemyKing = work.kingSquare(rootColor === 1 ? 0 : 1);
  const canProbe = attack >= .58 && budget.effectiveDepth >= 3 && budget.budgetMs >= 95;
  let provenRoot: Root | undefined;
  let completed: Root[] = [];
  let partial: Root[] = [];

  function evaluateRoot(root: Root, line: Line, depth: number) {
    root.line = line;
    root.variation.examined = true;
    root.variation.tacticalScore = !line.proven && Math.abs(line.score) >= MATE_BAND
      ? (line.score > 0 ? rootStatic + 1.25 : rootStatic - 3.5) : line.score;
    root.variation.examinedDepth = depth;
  }

  async function searchRoot(root: Root, depth: number): Promise<Line> {
    const to = unpackMove(root.word).to;
    work.makeMove(root.word, rootUndo);
    try {
      const next = await negamax(depth - 1, -Infinity, Infinity, 1, to);
      return { score: -next.score, path: [root.word, ...next.path], proven: next.proven, replies: next.replies };
    } finally { work.unmakeMove(rootUndo); }
  }

  try {
    // Seed repetition counts from the reversible part of the real game, not just the search path.
    if (work.halfmove >= 4) {
      for (const old of board.history({ verbose: true }).slice(-work.halfmove)) {
        checkTime();
        pushKey(Board.fromFen(old.before).repetitionKeyHex());
      }
    }
    pushKey(rootKey);
    work.readPieces(before);
    // Phase and forcing-move density feed the quality mixture; both are cheap board facts.
    let nonPawnMaterial = 0;
    for (const piece of before) {
      if (!piece) continue;
      const role = (piece - 1) % 6;
      if (role !== 0 && role !== 5) nonPawnMaterial += MATERIAL[role];
    }
    phase = phaseOf(nonPawnMaterial, board.moveNumber());
    // A pure pawn ending: no non-pawn material for either side. Checks here are frequently just tempo
    // moves that walk the defender's king toward the corner it can draw from, so their style bonus is
    // suppressed below. The search score still decides; a real tactical check keeps its value.
    const pawnEnding = nonPawnMaterial <= 0.001;
    complexity = forcingComplexity(legal.filter(isForcingMove).length, legal.length);
    const priorityMoves = [...legal].sort((a, b) => Number(isForcingMove(b)) - Number(isForcingMove(a))
      || (options.ranks?.get(uciOf(a)) ?? 100) - (options.ranks?.get(uciOf(b)) ?? 100));
    for (const move of priorityMoves) {
      const pause = checkpoint();
      if (pause) await pause;
      const variation = freshVariation(move);
      const word = work.parseUci(variation.uci);
      if (word === null || !work.isLegal(word)) continue;
      const { from, to } = unpackMove(word);
      const forcing = isForcingMove(move);
      const selected = initialUcis.has(variation.uci) || forcing || danger;
      if (!selected && attack < .58) continue;
      let quietMateThreat = false;
      let staticAfter = rootStatic;
      let backtracks = false;
      work.makeMove(word, rootUndo);
      try {
        work.readPieces(pieces);
        if (attack > 0) {
          variation.attackHint = Math.max(0, attackPotential(pieces, to, enemyKing) - attackPotential(before, from, enemyKing));
        }
        // Static value of the resulting position: used to reserve a search slot for quiet progress.
        staticAfter = tacticalStatic(work, pieces);
        variation.staticAfter = staticAfter;
        // Returning to a position the game has already seen is the definition of running in circles.
        backtracks = (repetitions.get(keyForNode()) ?? 0) >= 1;
        if (!forcing && canProbe && performance.now() < started + budget.budgetMs * .18) quietMateThreat = mateThreat();
      } finally { work.unmakeMove(rootUndo); }
      if (!selected && !quietMateThreat && !(attack >= .65 && variation.attackHint >= 1.8)) continue;

      const after = new Chess(move.after);
      variation.motifScore = motifAlignment(after, move, bot);
      const meaninglessCheck = pawnEnding && move.san.endsWith('+') && !move.captured && !move.promotion;
      variation.salienceScore = moveSalience(board, move, options.previousMove) - (meaninglessCheck ? 1.45 : 0);
      const hanging = hangingValues(after, move.color);
      const gain = move.captured ? MATERIAL['pnbrqk'.indexOf(move.captured)] : 0;
      variation.safety.hangingLoss = Math.max(0, (hanging.length ? Math.max(...hanging) : 0) - gain);
      const rank = options.ranks?.get(variation.uci);
      const rankBonus = (rank === undefined ? 0 : 1.25 / (1 + rank * .19)) * sfW;
      const priority = (meaninglessCheck ? 0 : Number(move.san.endsWith('+')) * (2.7 + attack * 1.5)) + Number(!!move.promotion) * 6
        + (move.captured ? 2 + gain * .65 : 0) + attack * (variation.attackHint * 1.7 + Number(quietMateThreat) * 11)
        + variation.salienceScore * .35 + clamp(variation.motifScore, -4, 4) * .55 * motifW + rankBonus - guard * variation.safety.hangingLoss * .45
        - (backtracks ? 1.1 : 0);
      roots.push({ variation, word, priority, selected, mateThreat: quietMateThreat, staticAfter });
    }

    roots.sort((a, b) => b.priority - a.priority);
    let frontier = roots.slice(0, danger ? roots.length : budget.rootBreadth);
    if (!danger) {
      const forcingTail = roots.filter((root) => !frontier.includes(root) && (root.mateThreat || isForcingMove(root.variation.move)));
      frontier = [...frontier, ...forcingTail.slice(0, 3)];
      // Reserve a slot for quiet progress. Stockfish ranks — and forcing-move bonuses — can push the only
      // improving quiet move (a passed pawn push, a king walk in the endgame) out of the frontier, which is
      // how the bot used to shuttle pieces instead of converting.
      const progress = roots
        .filter((root) => !frontier.includes(root) && !isForcingMove(root.variation.move) && root.staticAfter >= rootStatic - .05)
        .sort((a, b) => b.staticAfter - a.staticAfter)
        .slice(0, 2);
      frontier = [...frontier, ...progress];
    }

    // All candidates in a completed pass have been checked to the same depth.
    for (const root of frontier) {
      const line = await searchRoot(root, 1);
      evaluateRoot(root, line, 1);
      partial.push(root);
      if (line.proven && line.score >= MATE_BAND && line.path.length <= budget.effectiveDepth) { provenRoot = root; break; }
    }
    if (partial.length === frontier.length && frontier.length) { completed = frontier; completedDepth = 1; }

    if (!provenRoot && canProbe && roots.some((root) => root.mateThreat || root.variation.san.endsWith('+'))) {
      proofDeadline = Math.min(deadline, performance.now() + budget.budgetMs * (attack >= .8 ? .55 : .26));
      proofNodeLimit = nodesSearched + budget.maxNodes * (attack >= .8 ? .55 : .3);
      const forcingRoots = roots.filter((root) => root.mateThreat || root.variation.san.endsWith('+'));
      proofMode = true;
      try {
        proof: for (let depth = 3; depth <= budget.effectiveDepth; depth += 2) {
          for (const root of forcingRoots) {
            const pause = checkpoint();
            if (pause) await pause;
            work.makeMove(root.word, rootUndo);
            let continuation: number[] | null;
            const replies: Line[] = [];
            try { continuation = await proveMate(depth - 1, 1, unpackMove(root.word).to, replies); }
            finally { work.unmakeMove(rootUndo); }
            if (continuation) {
              const path = [root.word, ...continuation];
              evaluateRoot(root, { path, score: MATE - path.length, proven: true, replies }, depth);
              provenRoot = root;
              break proof;
            }
          }
        }
      } catch (error) { if (error !== PROOF_LIMIT) throw error; }
      finally { proofMode = false; }
    }

    for (let depth = 2; !provenRoot && frontier.length && depth <= budget.effectiveDepth; depth++) {
      frontier.sort((a, b) => (b.variation.tacticalScore + b.priority * .08) - (a.variation.tacticalScore + a.priority * .08));
      if (depth >= 5 && !danger) {
        // As the re-search approaches the horizon, the root frontier follows the interpolated breadth.
        const horizon = breadthAtPly(bot.tuning, Math.min(depth, budget.effectiveDepth), budget.effectiveDepth);
        const keep = clamp(.3 + (horizon / 100) * .5, .25, 1);
        frontier = frontier.slice(0, Math.max(3, Math.ceil(budget.rootBreadth * keep)));
      }
      const nextPass: { root: Root; line: Line }[] = [];
      for (const root of frontier) {
        const line = await searchRoot(root, depth);
        if (line.proven && line.score >= MATE_BAND) {
          evaluateRoot(root, line, depth);
          provenRoot = root;
          break;
        }
        nextPass.push({ root, line });
      }
      if (!provenRoot) {
        for (const { root, line } of nextPass) evaluateRoot(root, line, depth);
        completed = [...frontier];
        completedDepth = depth;
      }
    }
  } catch (error) {
    if (error !== LIMIT) throw error;
    interrupted = true;
  }

  function toSan(path: number[]): string[] {
    const replay = work.clone();
    return path.map((word) => { const san = replay.toSan(word); replay.playTrusted(word); return san; });
  }

  function describeLine(root: Root, line: Line) {
    root.variation.pv = toSan(line.path);
    root.variation.replyTree = (line.replies ?? []).sort((a, b) => b.score - a.score).slice(0, 3).map((reply) => {
      const pgnLine = toSan([root.word, ...reply.path]);
      return { replySan: pgnLine[1], score: -reply.score, line: pgnLine };
    });
  }

  const variations = roots.map((root) => root.variation);
  if (provenRoot?.line) {
    const chosen = provenRoot.variation;
    completedDepth = Math.max(completedDepth, chosen.examinedDepth);
    describeLine(provenRoot, provenRoot.line);
    chosen.safety = { safe: true, hangingLoss: 0, allowsMate: false, materialLoss: 0, refutationSwing: 0 };
    return result(chosen, variations, true);
  }

  const examined = completed.length ? completed : partial;
  if (!examined.length) {
    const best = roots.filter((root) => root.selected).sort((a, b) => a.variation.safety.hangingLoss - b.variation.safety.hangingLoss || b.priority - a.priority)[0];
    return result(best?.variation ?? fallback, variations.length ? variations : [fallback]);
  }

  completedDepth = Math.max(1, completedDepth);
  const best = Math.max(...examined.map((root) => root.variation.tacticalScore));
  const materialThreshold = 2.55 - guard * 1.15 - defense * .4;
  // The engine's own scores, when the pass ran, say how much each move actually costs. They are the same
  // kind of measurement the player profile was built from, so they grade both paths (measured and legacy).
  const measuredLoss = measuredLossLookup(options.scores, rootColor);
  const reach = blunderReach(bot.tuning.blunderGuard);
  for (const root of roots) {
    const v = root.variation;
    if (!root.line) continue;
    describeLine(root, root.line);
    // Only roots that finished the same pass can be compared, banded or chosen. Roots searched to a
    // different depth still get an honest verdict instead of a stale "unsafe" with no explanation.
    const inPass = examined.includes(root);
    // 3-ply motif scoring: judge the position after our move, the reply, and our next move.
    // In time trouble (or when search completed <3 plies) keep the instinctive 1-ply motif score.
    if (inPass && motifPlies() === 3) {
      const replay = new Chess(board.fen());
      for (const san of v.pv.slice(0, 3)) {
        try { replay.move(san); } catch { break; }
      }
      v.motifScore = MOTIFS.reduce((sum, motif) => sum + (motif.test(replay, rootColor === 1 ? 'w' : 'b') ? (bot.motifWeights[motif.id] || 0) : 0), 0);
    }
    const swing = inPass ? Math.max(0, best - v.tacticalScore) : 0;
    const allowsMate = root.line.proven && root.line.score <= -MATE_BAND;
    const hanging = v.safety.hangingLoss >= 2 && swing >= 1.75 - guard * .9;
    // The mixture may reproduce a loose move, but it must never be able to pick a move this search
    // proved loses a piece. Material *at stake* alone is not proof (a defended pawn attacked by an
    // equal piece counts), so the verdict needs both the exposure and the measured swing.
    const materialLoss = !allowsMate && v.safety.hangingLoss >= 2 && swing >= 1.2 ? Math.max(2, v.safety.hangingLoss) : 0;
    // A move the engine measured as costing more than the blunder guard reaches is not safe, whatever our
    // own (noisier) search thought of it.
    const sfLoss = measuredLoss(v.uci) ?? 0;
    const unsafe = allowsMate || hanging || materialLoss > 0 || swing >= materialThreshold || sfLoss > reach;
    const replySan = v.pv[1];
    v.safety = {
      safe: !unsafe, hangingLoss: v.safety.hangingLoss, allowsMate, materialLoss, refutationSwing: swing, refutedBy: replySan,
      reason: allowsMate ? `allows mate${replySan ? ` after ${replySan}` : ''}`
        : materialLoss > 0 ? `loses material${replySan ? ` after ${replySan}` : ''}`
        : sfLoss > reach && swing < materialThreshold ? `costs ${Math.round(sfLoss)}% win`
        : unsafe ? `refuted${replySan ? ` by ${replySan}` : ''}` : undefined,
    };
    if (!inPass) continue;
    const rank = options.ranks?.get(v.uci);
    const progress = clamp(((v.staticAfter ?? rootStatic) - rootStatic) * 0.8, -0.5, 0.8);
    v.combinedScore = v.motifScore * motifW + v.salienceScore * .38 + v.tacticalScore * (.55 + attack * .64 + guard * .38)
      + (rank === undefined ? 0 : .48 / (1 + rank * .16)) * sfW + clamp(v.attackHint * attack * .09, 0, .62) + progress;
  }

  // Roots the search never reached carry no score and no verdict, so they are never eligible.
  let pool = examined;
  // Attack awareness favors a calculated win over a speculative check — but only as a *preference*: the
  // narrow window used to be a hard filter, and in the gauntlet game it threw away the only good move
  // (28.Qxh5, Stockfish's first choice) because a losing capture scored 0.6 pawns higher in our own,
  // much noisier, search. So the window can now only reorder, never shrink the table below the three
  // best-scoring roots and the engine's first choice. The measured bands still discount a speculative
  // move; they just get to see it.
  if (attack >= .52 && best - rootStatic >= 1.8 - attack * 1.1) {
    const winning = examined.filter(({ variation }) => best - variation.tacticalScore <= 1.15 - attack * .7);
    if (winning.length) {
      const topScored = [...examined].sort((a, b) => b.variation.tacticalScore - a.variation.tacticalScore).slice(0, 3);
      const sfBest = examined.filter(({ variation }) => (options.ranks?.get(variation.uci) ?? Infinity) === 0);
      pool = [...new Set([...winning, ...topScored, ...sfBest])];
    }
  }
  const progressOf = (v: TacticalVariation) =>
    v.staticAfter === undefined ? 0 : clamp((v.staticAfter - rootStatic) * 0.8, -0.5, 0.8);
  const styleOf = (v: TacticalVariation) => v.motifScore * motifW + v.salienceScore * .38
    + clamp(v.attackHint * attack * .09, 0, .62) + progressOf(v);
  const rawFavorite = [...examined].sort((a, b) => (b.variation.motifScore + b.variation.salienceScore * .43)
    - (a.variation.motifScore + a.variation.salienceScore * .43))[0]?.variation;

  let chosen: TacticalVariation;
  if (bot.quality) {
    // Measured model: draw a band from the target player's own mix, then let style pick inside it.
    const candidates: BandCandidate[] = pool.map(({ variation }) => ({
      uci: variation.uci,
      score: variation.tacticalScore,
      style: styleOf(variation),
      rank: options.ranks?.get(variation.uci),
      allowsMate: variation.safety.allowsMate,
      materialLoss: variation.safety.materialLoss,
      sfLoss: measuredLoss(variation.uci),
      examined: variation.examined,
    }));
    const choice = chooseBandCandidate(candidates, {
      profile: bot.quality, tuning: bot.tuning, phase,
      timePressure: timePressureOf(options.remainingClockMs, bot.tuning),
      complexity, randomness: styleRandomness, deterministic: options.deterministic,
    });
    chosen = pool[choice.index].variation;
    chosen.quality = { band: choice.band, loss: choice.loss };
  } else {
    // Unmeasured bot: keep the pre-quality behaviour exactly — safety gate, then style softmax.
    const safe = pool.filter(({ variation }) => variation.safety.safe);
    const bestMaterial = pool.filter(({ variation }) => variation.tacticalScore === best);
    const eligible = safe.length ? safe : bestMaterial;
    eligible.sort((a, b) => b.variation.combinedScore - a.variation.combinedScore);
    chosen = eligible[0].variation;
    if (!options.deterministic && eligible.length > 1) {
      const temperature = .08 + styleRandomness * 2.15;
      const weights = eligible.map((root) => Math.exp((root.variation.combinedScore - chosen.combinedScore) / temperature));
      let draw = Math.random() * weights.reduce((sum, weight) => sum + weight, 0);
      chosen = eligible[weights.findIndex((weight) => (draw -= weight) < 0)]?.variation ?? chosen;
    }
  }
  return result(chosen, variations, false, rawFavorite && !rawFavorite.safety.safe && chosen !== rawFavorite ? rawFavorite : undefined);
}