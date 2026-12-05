/**
 * The "how obvious was this move?" trajectory, shared by both engine adapters.
 *
 * During one MultiPV search the engine re-lists its top lines at every depth. Recording those lists is
 * free (they are already parsed) and gives each candidate a history: was it already the engine's first
 * choice at depth 3, or did it only appear once the search got deep? A move that is obvious early is a
 * different thing from a move that needs calculation, and players differ exactly there.
 *
 * Encoding (the model's, unchanged): `[rank@d1, loss@d1, rank@d2, loss@d2, …]` with `rank = 0` and
 * `loss = −1` meaning "not listed at that depth".
 */
import { TRAJ_DEPTHS } from './types';

/** depth → multipv rank → the line the engine reported at that rank and depth. */
export type DepthHistory = Map<number, Map<number, { uci: string; cp: number }>>;

export function emptyDepthHistory(): DepthHistory {
  return new Map();
}

/**
 * Record one `info` line's depth/rank/move. Scores must be **mover-POV**, i.e. converted by the adapter
 * before they get here, because the trajectory loss is compared against the model's centipawn losses.
 */
export function recordDepth(history: DepthHistory, depth: number, multipv: number, uci: string, cp: number): void {
  let atDepth = history.get(depth);
  if (!atDepth) history.set(depth, (atDepth = new Map()));
  atDepth.set(multipv, { uci, cp });
}

export function extractShallow(history: DepthHistory, uci: string, depths: readonly number[] = TRAJ_DEPTHS): number[] {
  return depths.flatMap((depth) => {
    const atDepth = history.get(depth);
    let rank = 0;
    let cp = 0;
    let best = 0;
    if (atDepth) {
      best = atDepth.get(1)?.cp ?? 0;
      for (const [multipv, info] of atDepth) {
        if (info.uci === uci) {
          rank = multipv;
          cp = info.cp;
        }
      }
    }
    return [rank, rank ? Math.min(999, Math.max(0, best - cp)) : -1];
  });
}
