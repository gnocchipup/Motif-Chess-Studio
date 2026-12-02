import { Chess, type Move } from 'chess.js';
import { Board, ensureZobristLoaded, NULL_MOVE_WORD, unpackMove } from 'gigachess/core';
import { hangingValues, MOTIFS, moveSalience } from './motifs';
import { attackPotential, MATERIAL, tacticalStatic } from './tacticalGeometry';
import { DEFAULT_TUNING, MAX_TACTICAL_DEPTH, type BotProfile } from './types';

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
  pv: string[];
  replyTree: { replySan: string; score: number; line: string[] }[];
  safety: { safe: boolean; hangingLoss: number; allowsMate: boolean; refutationSwing: number; refutedBy?: string; reason?: string };
};

export type TacticalSearchOptions = {
  budgetMs?: number;
  remainingClockMs?: number;
  previousMove?: Move | null;
  legalMoves?: Move[];
  ranks?: Map<string, number>;
  shouldAbort?: () => boolean;
  deterministic?: boolean;
};

export type TacticalSearchResult = {
  chosen: Move;
  chosenVariation: TacticalVariation;
  variations: TacticalVariation[];
  nodesSearched: number;
  quiescenceNodes: number;
  effectiveDepth: number;
  completedDepth: number;
  candidateBreadth: number;
  budgetMs: number;
  elapsedMs: number;
  interrupted: boolean;
  safetyTriggered: boolean;
  verifiedMate: boolean;
  summaryNote: string;
};

type RankedMove = { word: number; to: number; noisy: boolean; check: boolean; priority: number };
type Line = { score: number; path: number[]; proven: boolean; replies?: Line[] };
type Root = { variation: TacticalVariation; word: number; priority: number; selected: boolean; mateThreat: boolean; line?: Line };

const BREADTH_POINTS: [number, keyof BotProfile['tuning']][] = [
  [1, 'breadthEarly'], [16, 'breadthMidEarly'], [31, 'breadthMidLate'], [46, 'breadthLate'],
];

/** Candidate breadth (0-100) for a game stage: piecewise-linear curve early -> mid-early -> mid-late -> late. */
export function breadthAtMove(tuning: BotProfile['tuning'], fullmove: number): number {
  const valueAt = (key: keyof BotProfile['tuning']) => {
    const v = tuning[key];
    return clamp(typeof v === 'number' && Number.isFinite(v) ? v : DEFAULT_TUNING.tacticalBreadth, 0, 100);
  };
  const points = BREADTH_POINTS.map(([move, key]) => [move, valueAt(key)] as const);
  if (fullmove <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    if (fullmove <= points[i][0]) {
      const [m0, v0] = points[i - 1];
      const [m1, v1] = points[i];
      return v0 + ((v1 - v0) * (fullmove - m0)) / (m1 - m0);
    }
  }
  return points[points.length - 1][1];
}

export function computeSearchBudget(board: Chess, bot: BotProfile, legal: Move[], options: TacticalSearchOptions) {
  const depth = clamp(Math.round(numberOr(bot.tuning.tacticalDepth, DEFAULT_TUNING.tacticalDepth)), 1, MAX_TACTICAL_DEPTH);
  const breadth = clamp(breadthAtMove(bot.tuning, board.moveNumber()), 0, 100) / 100;
  const remaining = Math.max(0, numberOr(options.remainingClockMs, 180000));
  const trouble = Math.max(5, numberOr(bot.tuning.troubleSeconds, DEFAULT_TUNING.troubleSeconds)) * 1000;
  const highComplexity = board.isCheck() || legal.filter(isForcingMove).length >= 4;
  const inTimeTrouble = remaining < trouble;
  const effectiveDepth = remaining < 1500 ? 1 : remaining < 4500 ? Math.min(2, depth)
    : inTimeTrouble ? Math.max(1, Math.ceil(depth * .65)) : depth;
  const width = remaining < 4500 ? .62 : inTimeTrouble ? .8 : highComplexity ? 1.12 : 1;
  const available = Math.max(0, Math.min(numberOr(options.budgetMs, 420), 5000, remaining * .22, remaining - 30));
  const budgetMs = Math.floor(remaining < 4500 ? Math.min(available, 110, remaining * .12)
    : available * (inTimeTrouble ? .82 : highComplexity || depth > 5 ? 1 : .9));
  return {
    effectiveDepth,
    budgetMs,
    rootBreadth: Math.min(legal.length, Math.max(2, Math.round((4 + breadth * 10) * width))),
    branchBreadth: Math.max(2, Math.round((2 + breadth * 5) * width)),
    qPlies: remaining < 4500 ? 2 : highComplexity || depth >= 6 ? 4 : 3,
    maxNodes: Math.round((550 + effectiveDepth * effectiveDepth * 245 + breadth * 1700) * width),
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
    attackHint: 0, examinedDepth: 0, pv: [move.san], replyTree: [],
    safety: { safe: false, hangingLoss: 0, allowsMate: false, refutationSwing: 0 },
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
  let interrupted = false;

  const motifPlies = () => (completedDepth >= 3 && !budget.inTimeTrouble ? 3 : 1);

  function result(chosen: TacticalVariation, variations: TacticalVariation[], verifiedMate = false, avoided?: TacticalVariation): TacticalSearchResult {
    const depthText = completedDepth ? `d${completedDepth}+q (cap ${budget.effectiveDepth})` : 'Quick decision';
    const mateText = verifiedMate ? ` / verified mate in ${Math.ceil(chosen.pv.length / 2)}` : '';
    const avoidedText = avoided?.safety.reason ? ` / avoided ${avoided.san}: ${avoided.safety.reason}` : '';
    return {
      chosen: chosen.move, chosenVariation: chosen, variations, nodesSearched, quiescenceNodes,
      effectiveDepth: budget.effectiveDepth, completedDepth, candidateBreadth: budget.rootBreadth,
      budgetMs: budget.budgetMs, elapsedMs: Math.round(performance.now() - started),
      interrupted, safetyTriggered: !!avoided, verifiedMate,
      summaryNote: `${depthText} / motifs ${motifPlies()}-ply / ${nodesSearched + quiescenceNodes} nodes${mateText} / PV: ${chosen.pv.join(' ')}${avoidedText}`,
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
  const undos = Array.from({ length: MAX_TACTICAL_DEPTH + 8 }, () => work.clone());
  const pieces = new Uint8Array(64);
  const before = new Uint8Array(64);
  const rootStatic = tacticalStatic(work, pieces);
  const hints = new Map<string, number>();
  const repetitions = new Map<string, number>();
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

  function pushKey(key: string) { repetitions.set(key, (repetitions.get(key) ?? 0) + 1); }
  function popKey(key: string) {
    const count = repetitions.get(key) ?? 0;
    if (count <= 1) repetitions.delete(key);
    else repetitions.set(key, count - 1);
  }

  function orderMoves(words: Uint16Array, lastTo: number, hint: number | undefined, seeThreats: boolean, withChecks = true): RankedMove[] {
    const mover = work.turn;
    const opponent = mover === 1 ? 0 : 1;
    const enemyKing = work.kingSquare(opponent);
    if (seeThreats) work.readPieces(before);
    const tacticalAwareness = mover === rootColor ? attack : defense;
    const ordered: RankedMove[] = [];
    for (const word of words) {
      const { from, to, promo } = unpackMove(word);
      const role = work.roleAt(from);
      const taken = work.colorAt(to) === opponent ? work.roleAt(to) : role === 0 && work.epSquare === to ? 0 : -1;
      let check = false, mate = false, threat = 0;
      if (withChecks || seeThreats) {
        work.makeMove(word, orderUndo);
        check = work.inCheck();
        mate = check && work.countLegalMoves() === 0;
        if (seeThreats && taken < 0 && !promo && role !== 5) {
          work.readPieces(pieces);
          threat = Math.max(0, attackPotential(pieces, to, enemyKing) - attackPotential(before, from, enemyKing));
        }
        work.unmakeMove(orderUndo);
      }
      const capture = taken >= 0 ? 2.5 + MATERIAL[taken] * 1.2 - (role === 5 ? .05 : MATERIAL[role] * .23) + (lastTo === to ? 1.2 : 0) : 0;
      const center = 7 - Math.abs((to & 7) - 3.5) - Math.abs((to >> 3) - 3.5);
      const priority = (mate ? 90 : 0) + (word === hint ? 25 : 0) + capture + (promo ? 6 + MATERIAL[promo] : 0)
        + (check ? 3.5 + tacticalAwareness * 2.5 : 0) + threat * tacticalAwareness + center * .035;
      ordered.push({ word, to, noisy: taken >= 0 || promo !== 0, check, priority });
    }
    return ordered.sort((a, b) => b.priority - a.priority);
  }

  async function quiesce(alpha: number, beta: number, ply: number, left: number, lastTo: number): Promise<Line> {
    const pause = visit(true);
    if (pause) await pause;
    const legalWords = work.legalMoves();
    const checked = work.inCheck();
    if (!legalWords.length) return { score: checked ? -MATE + ply : 0, path: [], proven: checked };
    const key = keyForNode();
    if (isDraw(key)) return { score: 0, path: [], proven: false };
    const stand = tacticalStatic(work, pieces);
    if (left < 0 || (left === 0 && !checked)) return { score: stand, path: [], proven: false };
    let best: Line = { score: checked ? -Infinity : stand, path: [], proven: false };
    if (!checked) {
      if (stand >= beta) return best;
      alpha = Math.max(alpha, stand);
    }
    const moves = orderMoves(legalWords, lastTo, undefined, false, checked || left === budget.qPlies);
    const selected = checked ? moves : moves.filter((move) => move.noisy || (left === budget.qPlies && move.check)).slice(0, 7);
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
    if (depth === 0) return quiesce(alpha, beta, ply, budget.qPlies, lastTo);
    const pause = visit();
    if (pause) await pause;
    const checked = work.inCheck();
    const legalWords = work.legalMoves();
    if (!legalWords.length) return { score: checked ? -MATE + ply : 0, path: [], proven: checked };
    const key = keyForNode();
    if (isDraw(key)) return { score: 0, path: [], proven: false };
    const ourTurn = work.turn === rootColor;
    const awareness = ourTurn ? attack : defense;
    const ordered = orderMoves(legalWords, lastTo, hints.get(key), depth >= 2 && awareness >= .55 && ply <= 5);
    const width = Math.max(2, budget.branchBreadth + (ourTurn ? 0 : Math.round((defense - .5) * 3)) - (ply >= 5 ? 2 : 0));
    // Check evasions are not pruned. In quieter nodes, lower awareness misses subtle replies first.
    const selected = checked ? ordered : ordered.slice(0, width);
    const replies: Line[] | undefined = ply === 1 ? [] : undefined;
    let best: Line = { score: -Infinity, path: [], proven: false };
    let allMated = true, visited = 0;
    pushKey(key);
    try {
      for (const move of selected) {
        work.makeMove(move.word, undos[ply]);
        let child: Line;
        try { child = await negamax(depth - 1, -beta, -alpha, ply + 1, move.to); }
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
      work.makeMove(word, rootUndo);
      try {
        if (attack > 0) {
          work.readPieces(pieces);
          variation.attackHint = Math.max(0, attackPotential(pieces, to, enemyKing) - attackPotential(before, from, enemyKing));
        }
        if (!forcing && canProbe && performance.now() < started + budget.budgetMs * .18) quietMateThreat = mateThreat();
      } finally { work.unmakeMove(rootUndo); }
      if (!selected && !quietMateThreat && !(attack >= .65 && variation.attackHint >= 1.8)) continue;

      const after = new Chess(move.after);
      variation.motifScore = motifAlignment(after, move, bot);
      variation.salienceScore = moveSalience(board, move, options.previousMove);
      const hanging = hangingValues(after, move.color);
      const gain = move.captured ? MATERIAL['pnbrqk'.indexOf(move.captured)] : 0;
      variation.safety.hangingLoss = Math.max(0, (hanging.length ? Math.max(...hanging) : 0) - gain);
      const rank = options.ranks?.get(variation.uci);
      const rankBonus = (rank === undefined ? 0 : 1.25 / (1 + rank * .19)) * sfW;
      const priority = Number(move.san.endsWith('+')) * (2.7 + attack * 1.5) + Number(!!move.promotion) * 6
        + (move.captured ? 2 + gain * .65 : 0) + attack * (variation.attackHint * 1.7 + Number(quietMateThreat) * 11)
        + variation.salienceScore * .35 + clamp(variation.motifScore, -4, 4) * .55 * motifW + rankBonus - guard * variation.safety.hangingLoss * .45;
      roots.push({ variation, word, priority, selected, mateThreat: quietMateThreat });
    }

    roots.sort((a, b) => b.priority - a.priority);
    let frontier = roots.slice(0, danger ? roots.length : budget.rootBreadth);
    if (!danger) {
      const forcingTail = roots.filter((root) => !frontier.includes(root) && (root.mateThreat || isForcingMove(root.variation.move)));
      frontier = [...frontier, ...forcingTail.slice(0, 3)];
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
        const width = Math.max(3, Math.ceil(budget.rootBreadth * (depth >= 8 ? .42 : .62)));
        frontier = frontier.slice(0, width);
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
    chosen.safety = { safe: true, hangingLoss: 0, allowsMate: false, refutationSwing: 0 };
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
  for (const root of roots) {
    const v = root.variation;
    if (!root.line) continue;
    describeLine(root, root.line);
    if (!examined.includes(root)) continue;
    // 3-ply motif scoring: judge the position after our move, the reply, and our next move.
    // In time trouble (or when search completed <3 plies) keep the instinctive 1-ply motif score.
    if (motifPlies() === 3) {
      const replay = new Chess(board.fen());
      for (const san of v.pv.slice(0, 3)) {
        try { replay.move(san); } catch { break; }
      }
      v.motifScore = MOTIFS.reduce((sum, motif) => sum + (motif.test(replay, rootColor === 1 ? 'w' : 'b') ? (bot.motifWeights[motif.id] || 0) : 0), 0);
    }
    const swing = Math.max(0, best - v.tacticalScore);
    const allowsMate = root.line.proven && root.line.score <= -MATE_BAND;
    const hanging = v.safety.hangingLoss >= 2 && swing >= 1.75 - guard * .9;
    const unsafe = allowsMate || hanging || swing >= materialThreshold;
    const replySan = v.pv[1];
    v.safety = {
      safe: !unsafe, hangingLoss: v.safety.hangingLoss, allowsMate, refutationSwing: swing, refutedBy: replySan,
      reason: allowsMate ? `allows mate${replySan ? ` after ${replySan}` : ''}` : hanging ? `loses material${replySan ? ` after ${replySan}` : ''}`
        : unsafe ? `refuted${replySan ? ` by ${replySan}` : ''}` : undefined,
    };
    const rank = options.ranks?.get(v.uci);
    v.combinedScore = v.motifScore * motifW + v.salienceScore * .38 + v.tacticalScore * (.55 + attack * .64 + guard * .38)
      + (rank === undefined ? 0 : .48 / (1 + rank * .16)) * sfW + clamp(v.attackHint * attack * .09, 0, .62);
  }

  const safe = examined.filter(({ variation }) => variation.safety.safe);
  const bestMaterial = examined.filter(({ variation }) => variation.tacticalScore === best);
  let eligible = safe.length ? safe : bestMaterial;
  // Attack awareness favors a calculated win, not a speculative check or a random sacrifice.
  if (attack >= .52 && best - rootStatic >= 1.8 - attack * 1.1) {
    const winning = eligible.filter(({ variation }) => best - variation.tacticalScore <= 1.15 - attack * .7);
    if (winning.length) eligible = winning;
  }
  eligible.sort((a, b) => b.variation.combinedScore - a.variation.combinedScore);
  const rawFavorite = [...examined].sort((a, b) => (b.variation.motifScore + b.variation.salienceScore * .43)
    - (a.variation.motifScore + a.variation.salienceScore * .43))[0].variation;
  let chosen = eligible[0].variation;
  if (!options.deterministic && eligible.length > 1) {
    const temperature = .08 + styleRandomness * 2.15;
    const weights = eligible.map((root) => Math.exp((root.variation.combinedScore - chosen.combinedScore) / temperature));
    let draw = Math.random() * weights.reduce((sum, weight) => sum + weight, 0);
    chosen = eligible[weights.findIndex((weight) => (draw -= weight) < 0)]?.variation ?? chosen;
  }
  return result(chosen, variations, false, !rawFavorite.safety.safe && chosen !== rawFavorite ? rawFavorite : undefined);
}