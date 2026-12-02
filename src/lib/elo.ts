/** Standard Elo with a provisional K for a bot's (or player's) first 20 games. */
export const DEFAULT_RATING = 1500;

export function kFactor(gamesPlayed: number): number {
  return gamesPlayed < 20 ? 40 : 20;
}

export function eloUpdate(
  a: { rating: number; games_played: number },
  b: { rating: number; games_played: number },
  scoreA: number,
): { a: { rating: number; games_played: number }; b: { rating: number; games_played: number } } {
  const expectedA = 1 / (1 + 10 ** ((b.rating - a.rating) / 400));
  const round = (value: number) => Math.round(value * 10) / 10;
  return {
    a: { rating: round(a.rating + kFactor(a.games_played) * (scoreA - expectedA)), games_played: a.games_played + 1 },
    b: { rating: round(b.rating + kFactor(b.games_played) * ((1 - scoreA) - (1 - expectedA))), games_played: b.games_played + 1 },
  };
}
