import type { Color } from 'chess.js';
import type { BotProfile } from './types';

export type RandomPairing = {
  bot: BotProfile;
  color: Color;
  ratingDiff: number;
};

/**
 * Updates the recent-opponents ring buffer (most recent opponent at index 0).
 */
export function pushRecentOpponent(recentIds: string[], botId: string, maxKeep = 12): string[] {
  return [botId, ...recentIds.filter((id) => id !== botId)].slice(0, maxKeep);
}

/**
 * Computes unnormalized selection weights for each bot given the player's current Elo
 * and recent opponent IDs (most recent first).
 *
 * - Strictly excludes `recentIds[0]` (immediate rematch) whenever at least 2 bots exist,
 *   and excludes a sliding cooldown window of recent opponents when the bot pool is larger.
 * - Weights eligible bots smoothly toward those closest in Elo to `userRating`, anchored
 *   to the closest eligible rating distance so pools of any rating spread stay well-behaved.
 */
export function computeMatchmakingWeights(
  bots: Pick<BotProfile, 'id' | 'rating'>[],
  userRating: number,
  recentIds: string[],
): number[] {
  if (bots.length === 0) return [];
  if (bots.length === 1) return [1];

  // Strictly block immediate rematches (idx 0), and block a larger cooldown window as pool grows.
  const hardExcludeCount = Math.min(7, Math.max(1, Math.floor(bots.length * 0.45)));
  const blocked = new Set(recentIds.slice(0, hardExcludeCount));

  // Ensure at least one bot remains eligible even if recentIds contains stale/duplicate entries.
  const hasUnblocked = bots.some((bot) => !blocked.has(bot.id));
  const effectiveBlocked = hasUnblocked ? blocked : new Set(recentIds.slice(0, 1));

  const diffs = bots.map((bot) => Math.abs(bot.rating - userRating));
  const minEligibleDiff = Math.min(
    ...bots.map((bot, i) => (effectiveBlocked.has(bot.id) ? Infinity : diffs[i])),
  );
  const anchor = Number.isFinite(minEligibleDiff) ? minEligibleDiff : Math.min(...diffs);

  return bots.map((bot, index) => {
    if (effectiveBlocked.has(bot.id)) return 0;

    const recentIdx = recentIds.indexOf(bot.id);
    // Soft recency penalty for opponents played a few games ago outside the hard-exclude window.
    const recencyFactor = recentIdx >= 0 ? Math.min(0.85, 0.18 + recentIdx * 0.11) : 1;

    const diff = diffs[index];
    const relDiff = Math.max(0, diff - anchor);
    // Gaussian peak around the closest rating (~145 Elo scale) + gentle Cauchy tail so nearby bots dominate.
    const gaussian = Math.exp(-((relDiff / 145) ** 2));
    const tail = 0.03 / (1 + relDiff / 220);
    const absoluteDecay = 1 / (1 + diff / 600);
    return (gaussian * absoluteDecay + tail) * recencyFactor;
  });
}

/** Weighted bot-only pick (no color), used by Study random mode and arena pairing. */
export function pickRandomBot(
  bots: BotProfile[],
  userRating: number,
  recentOpponentIds: string[] = [],
  rng: () => number = Math.random,
): BotProfile | null {
  if (!bots.length) return null;
  if (bots.length === 1) return bots[0];
  const weights = computeMatchmakingWeights(bots, userRating, recentOpponentIds);
  const total = weights.reduce((sum, w) => sum + w, 0);
  if (total <= 0) {
    const pool = bots.filter((b) => b.id !== recentOpponentIds[0]);
    return (pool.length ? pool : bots)[Math.floor(rng() * (pool.length ? pool.length : bots.length))];
  }
  let draw = rng() * total;
  for (let i = 0; i < bots.length; i++) {
    if (weights[i] <= 0) continue;
    draw -= weights[i];
    if (draw <= 0) return bots[i];
  }
  return bots[bots.length - 1];
}

/**
 * Selects a random color (50/50 White or Black) and a random opponent weighted
 * toward the player's current Elo while avoiding immediate rematches and recent opponents.
 */
export function pickRandomMatch(
  bots: BotProfile[],
  userRating: number,
  recentOpponentIds: string[] = [],
  rng: () => number = Math.random,
): RandomPairing | null {
  if (!bots.length) return null;

  const color: Color = rng() < 0.5 ? 'w' : 'b';
  if (bots.length === 1) {
    return { bot: bots[0], color, ratingDiff: Math.abs(bots[0].rating - userRating) };
  }

  const weights = computeMatchmakingWeights(bots, userRating, recentOpponentIds);
  const total = weights.reduce((sum, w) => sum + w, 0);

  let chosen = bots[0];
  if (total <= 0) {
    const nonImmediate = bots.filter((b) => b.id !== recentOpponentIds[0]);
    const pool = nonImmediate.length ? nonImmediate : bots;
    chosen = pool[Math.floor(rng() * pool.length)];
  } else {
    let draw = rng() * total;
    chosen = bots[bots.length - 1];
    for (let i = 0; i < bots.length; i++) {
      if (weights[i] <= 0) continue;
      draw -= weights[i];
      if (draw <= 0) {
        chosen = bots[i];
        break;
      }
    }
  }

  return {
    bot: chosen,
    color,
    ratingDiff: Math.abs(chosen.rating - userRating),
  };
}
