/**
 * Turning one position into the candidate list the model scores.
 *
 * The engine gives ranked MultiPV lines; this module decides *which* moves are in the pool (the MultiPV
 * list, optionally a handful of cheaply discovered extras, and always the player's own move while
 * training), prices the off-list moves with a batched `searchmoves` call, and attaches the two BinProp
 * motif snapshots to every candidate.
 *
 * `Analyser` is deliberately tiny so the same code runs against the browser's `PostGameAnalyzer` and
 * against a Node UCI engine in the offline probe: only the plumbing differs, never the feature set.
 */
import { Chess } from 'chess.js';
import { bitsForPv } from './motifBits';
import { TRAJ_DEPTHS, type Color, type V2Analyzed, type V2Cand, type V2EngineLine, type V2HeroPosition } from './types';

export type Analyser = {
  analyse(
    fen: string,
    options: { depth: number; multipv: number; searchmoves?: string[]; trajDepths?: number[]; wantPv?: boolean },
  ): Promise<V2EngineLine[]>;
};

export type AnalyzeSettings = {
  depth: number;
  multipv: number;
  /** Shallow depths to record the "obviousness" trajectory at (off when empty). */
  trajDepths?: number[];
  /** Evaluate motifs at the end of the PV too (`bitsB`). Skipped when the model and the gate never read it. */
  needB?: boolean;
  /**
   * Analyse up to N additional *promising* legal moves that the MultiPV search did not surface. All of
   * them are priced in a single batched `searchmoves` call. 0/undefined = off.
   */
  discover?: number;
};

const DISCOVER_VAL: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const centreDistance = (square: string) =>
  Math.max(Math.abs(square.charCodeAt(0) - 97 - 3.5), Math.abs(square.charCodeAt(1) - 49 - 3.5));

/**
 * Cheap, engine-free shortlist of sensible legal moves that are not already in the candidate list.
 *
 * Used as a top-up when the shallow MultiPV scan does not fill the quota. It deliberately avoids obviously
 * losing captures (QxP, RxB) so the pool is never flooded with moves that only exist to be refuted.
 */
export function promisingExtraMoves(fen: string, exclude: Set<string>, k: number): string[] {
  if (k <= 0) return [];
  const scored: { uci: string; score: number }[] = [];
  try {
    for (const move of new Chess(fen).moves({ verbose: true })) {
      const uci = move.from + move.to + (move.promotion ?? '');
      if (exclude.has(uci)) continue;
      let score = 0;
      if (move.promotion) score += 8 + (DISCOVER_VAL[move.promotion] ?? 0);
      if (move.captured) {
        const gain = (DISCOVER_VAL[move.captured] ?? 0) - (DISCOVER_VAL[move.piece] ?? 0);
        if (gain >= 0) score += 3 + gain; // equal or winning exchanges only
      }
      if (move.flags.includes('k') || move.flags.includes('q')) score += 1.5;
      if ((move.san.includes('+') || move.san.includes('#'))
        && (!move.captured || (DISCOVER_VAL[move.captured] ?? 0) >= (DISCOVER_VAL[move.piece] ?? 0))) {
        score += 1;
      }
      if (!move.captured && move.piece !== 'k') {
        const gain = centreDistance(move.from) - centreDistance(move.to);
        if (gain > 0) score += 0.25 * gain;
      }
      if (score > 0) scored.push({ uci, score });
    }
  } catch {
    return [];
  }
  scored.sort((a, b) => b.score - a.score || (a.uci < b.uci ? -1 : 1));
  return scored.slice(0, k).map((entry) => entry.uci);
}

/** Attach the two motif snapshots (and the SAN the move-type features need) to every candidate. */
function attachMotifs(fen: string, color: Color, cands: V2Cand[], needB: boolean): void {
  for (const cand of cands) {
    const { a, b, san } = bitsForPv(fen, cand.pv.length ? cand.pv : [cand.uci], color);
    cand.bitsA = a;
    if (needB) cand.bitsB = b;
    cand.san = san || cand.san;
  }
}

/** Engine MultiPV + motif evaluation for every candidate move of one position. */
export async function analyseCandidates(
  fen: string,
  color: Color,
  engine: Analyser,
  settings: AnalyzeSettings,
  extraMove?: string,
): Promise<{ cands: V2Cand[]; extra?: V2Cand }> {
  const lines = await engine.analyse(fen, { depth: settings.depth, multipv: settings.multipv, trajDepths: settings.trajDepths });
  const cands: V2Cand[] = lines.map((line, index) => ({ ...line, rank: index + 1 }));
  const inMultiPv = new Set(cands.map((cand) => cand.uci));

  // Phase 2: discover promising legal moves beyond MultiPV with a shallow MultiPV scan (which reuses the
  // hot transposition table), falling back to the static shortlist when the scan does not fill the quota.
  const discovered: string[] = [];
  if (settings.discover && settings.discover > 0) {
    const shallowDepth = Math.min(4, settings.depth);
    const shallowWidth = Math.min(24, settings.multipv + settings.discover + 6);
    const seen = new Set(inMultiPv);
    try {
      const shallowLines = await engine.analyse(fen, { depth: shallowDepth, multipv: shallowWidth, wantPv: false });
      for (const line of shallowLines) {
        if (seen.has(line.uci)) continue;
        seen.add(line.uci);
        discovered.push(line.uci);
        if (discovered.length >= settings.discover) break;
      }
    } catch { /* a shallow scan failure must not lose the position */ }
    if (discovered.length < settings.discover) {
      discovered.push(...promisingExtraMoves(fen, new Set([...inMultiPv, ...discovered]), settings.discover - discovered.length));
    }
  }
  const discoveredSet = new Set(discovered);

  // Every off-list move (the discovered ones plus the player's own move) is priced in ONE batched call, so
  // they are all measured at the same depth as the MultiPV lines.
  const extraList = [...discovered];
  if (extraMove && !inMultiPv.has(extraMove) && !discoveredSet.has(extraMove)) extraList.push(extraMove);

  if (extraList.length) {
    const extraLines = await engine.analyse(fen, {
      depth: settings.depth, multipv: extraList.length, searchmoves: extraList, wantPv: true,
    });
    for (const line of extraLines) {
      if (!extraList.includes(line.uci)) continue;
      cands.push({ ...line, rank: 0, discovered: discoveredSet.has(line.uci) });
    }
  }
  const extra = extraMove ? cands.find((cand) => cand.uci === extraMove) : undefined;
  attachMotifs(fen, color, cands, settings.needB !== false);
  return { cands, extra };
}

export async function analysePosition(
  position: V2HeroPosition,
  engine: Analyser,
  settings: AnalyzeSettings,
): Promise<V2Analyzed> {
  const { cands, extra } = await analyseCandidates(position.fen, position.color, engine, settings, position.uci);
  const heroIdx = cands.findIndex((cand) => cand.uci === position.uci);
  // The player's move is always part of the candidate set while training (rank 0 when off-list), so the
  // objective, the eval-loss features and the blindness fit all see it like any other move.
  return { ...position, cands, heroIdx, heroLine: extra };
}

/** Trajectory depths the builder records: every depth up to the pass depth, capped at the recorded range. */
export function trajectoryDepthsFor(depth: number): number[] {
  return TRAJ_DEPTHS.filter((value) => value < Math.max(2, depth));
}
