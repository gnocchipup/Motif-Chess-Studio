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
    options: { depth: number; multipv: number; searchmoves?: string[]; trajDepths?: number[]; wantPv?: boolean; reprice?: boolean },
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
  /**
   * Shortest PV (in plies) a candidate may keep before it is re-priced in that same batched call.
   *
   * The material walk reads the PV and nothing else, so a stub line — one move, or a `bestmove`-only answer
   * from the ~200 ms pricing floor — has no material story to tell and reads as *clean* rather than *unread*.
   * That is how a move the inspector gates at ply 4 (`31.Nc6`, 2026-12-06) was played in a game: the pricing
   * call answered with a one-move line, `materialProfile` saw no deficit, and the move leaked through the floor.
   * Set this whenever the gate or the win conversion needs a profile; the v2 policy and the inspector pass the
   * shallowest material band, because below four plies the deficit cannot be placed in any band.
   */
  minPv?: number;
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
  // they are all measured at the same depth as the MultiPV lines. Any line too short for the material walk
  // rides along in that same call: re-pricing it is the only way a stub PV becomes a readable line, and the
  // gate must never mistake "we could not read this" for "this is clean".
  const extraList = [...discovered];
  if (extraMove && !inMultiPv.has(extraMove) && !discoveredSet.has(extraMove)) extraList.push(extraMove);
  const minPv = settings.minPv ?? 0;
  const shortList = minPv > 0
    ? cands.filter((cand) => (cand.pv?.length ?? 0) < minPv && !extraList.includes(cand.uci)).map((cand) => cand.uci)
    : [];
  const batch = [...extraList, ...shortList];

  if (batch.length) {
    /**
     * Adopt a priced line. Only the **PV** is taken from it: the ranked pass owns the score and the rank, because
     * every floor and every loss in the gate is measured against that ranking, and a cheap top-up must not rewrite it.
     * A uci that is not in the batch that was asked for is ignored, and an existing candidate is extended rather than
     * pushed again.
     */
    const adopt = (lines: V2EngineLine[], asked: string[]) => {
      for (const line of lines) {
        if (!asked.includes(line.uci)) continue;
        const existing = cands.find((cand) => cand.uci === line.uci);
        if (existing) {
          if ((line.pv?.length ?? 0) > (existing.pv?.length ?? 0)) existing.pv = line.pv;
          continue;
        }
        cands.push({ ...line, rank: 0, discovered: discoveredSet.has(line.uci) });
      }
    };
    adopt(await engine.analyse(fen, {
      depth: settings.depth, multipv: batch.length, searchmoves: batch, wantPv: true,
    }), batch);
    /**
     * A line the batched call still could not read gets one **dedicated** re-price at a longer floor.
     *
     * Both readers of the PV are blind to a one-move stub: the material walk cannot place a deficit in a band, and the
     * win-sight tier used to read a ply-1 capture as a proven win. That is exactly how `33...Rxb2` was *forced* in a
     * game whose inspector gates it 100 % (2026-12-06): the off-list pricing batch answered `b3b2` alone, the walk read
     * "gain 100, gainPly 1", and the conversion tier played it outright. Narrow (stragglers only) and one extra call,
     * so a healthy pool pays nothing; if it is still short the candidate keeps `short` and the report says unread.
     */
    if (minPv > 0) {
      const stillShort = cands
        .filter((cand) => batch.includes(cand.uci) && (cand.pv?.length ?? 0) < minPv)
        .map((cand) => cand.uci);
      if (stillShort.length) {
        adopt(await engine.analyse(fen, {
          depth: settings.depth, multipv: stillShort.length, searchmoves: stillShort, wantPv: true, reprice: true,
        }), stillShort);
      }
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
