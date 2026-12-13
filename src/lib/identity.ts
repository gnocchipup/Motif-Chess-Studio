import { eloUpdate } from './elo';
import { normalizeStats } from './lichessStats';
import type { BotProfile, UserProfile } from './types';

/** Every bot is shown with an mbot_ handle so it never collides with the people it was modelled on. */
export const BOT_PREFIX = 'mbot_';

export function botUsername(bot: Pick<BotProfile, 'name'>): string {
  const slug = bot.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20);
  return `${BOT_PREFIX}${slug || 'bot'}`;
}

/** Player usernames: 2-20 letters, digits, underscores or hyphens (Lichess-style). */
export function validUsername(name: string): string | null {
  const trimmed = name.trim();
  if (!/^[A-Za-z0-9_-]{2,20}$/.test(trimmed)) return 'Usernames use 2-20 letters, numbers, _ or -.';
  if (trimmed.toLowerCase().startsWith(BOT_PREFIX)) return `Usernames cannot start with ${BOT_PREFIX}; that prefix is reserved for bots.`;
  return null;
}

export function normalizeUser(user: Partial<UserProfile> | undefined | null): UserProfile {
  const lichessStats = normalizeStats(user?.lichessStats);
  const tacticsRatings = Object.fromEntries(Object.entries(user?.tacticsRatings ?? {}).filter(([depth, entry]) =>
    /^(0|[1-9]\d*)$/.test(depth) && Number.isSafeInteger(Number(depth)) &&
    Number.isFinite(entry?.rating) && Number.isSafeInteger(entry.games_played) && entry.games_played >= 0));
  return {
    ...(Object.keys(tacticsRatings).length ? { tacticsRatings } : {}),
    ...(lichessStats?.length ? { lichessStats } : {}),
    username: typeof user?.username === 'string' && !validUsername(user.username) ? user.username.trim() : 'player',
    rating: Number.isFinite(user?.rating) ? Number(user?.rating) : 1500,
    games_played: Number.isFinite(user?.games_played) ? Number(user?.games_played) : 0,
  };
}

/**
 * Elo for a fully played Play-tab game against a bot. Pass the human's score (1, 0.5, 0).
 * Exercises (PGN/FEN study, puzzles) and Stockfish games never call this.
 */
export function rateFullGame(user: UserProfile, bot: BotProfile, humanScore: number) {
  const update = eloUpdate(user, bot, humanScore);
  return {
    user: { ...user, rating: update.a.rating, games_played: update.a.games_played },
    bot: { ...bot, rating: update.b.rating, games_played: update.b.games_played },
  };
}
