import type { Chess, Move } from 'chess.js';
import { runMaterialGate } from './materialGate';
import { runSelectiveTacticalSearch, type TacticalSearchOptions, type TacticalSearchResult } from './tactics';
import type { BotProfile } from './types';

/**
 * One entry point for the bot's tactical layer, so the play loop, the FEN check, calibration and the
 * puzzle suite all run whatever the profile is tuned to.
 *
 * - `A` — the selective tactical search (`tactics.ts`): quiescence, verified mate proof, endgame terms.
 * - `B` — the material gate (`materialGate.ts`): a material-only search that discards the moves that
 *   lose material, then hands the survivors to the same band sampler.
 */
export type TacticalEngine = 'A' | 'B';

export function tacticalEngineOf(bot: BotProfile): TacticalEngine {
  return bot?.tuning?.tacticalEngine === 'B' ? 'B' : 'A';
}

export async function runBotTacticalSearch(
  board: Chess,
  candidates: Move[],
  bot: BotProfile,
  options: TacticalSearchOptions = {},
): Promise<TacticalSearchResult> {
  return tacticalEngineOf(bot) === 'B'
    ? runMaterialGate(board, candidates, bot, options)
    : runSelectiveTacticalSearch(board, candidates, bot, options);
}
