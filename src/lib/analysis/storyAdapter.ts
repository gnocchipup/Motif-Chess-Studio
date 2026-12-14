import type { readGame } from './review';
import type { MoveAnalysis } from '../gameAnalysis';

export type StoryGame = ReturnType<typeof readGame>;
type Grade = Pick<MoveAnalysis, 'ply' | 'winBeforeMover' | 'winWhiteAfter' | 'winDrop' | 'classification' | 'bestSan'>;

export function storyInput(game: StoryGame, grades: readonly Grade[] = []) {
  const player = (name: string | undefined, fallback: string) => name && name !== '?' ? name : fallback;
  const { White, Black, Result } = game.headers;
  return {
    meta: { white: player(White, 'White'), black: player(Black, 'Black'), result: Result === '*' ? '' : Result },
    moves: game.moves.map(({ color, san, before, lan }, i) => {
      const ply = i + 1;
      const grade = grades[i]?.ply === ply ? grades[i] : undefined;
      return {
        ply, color, san, before, uci: lan, moveNumber: Number(before.split(' ')[5]),
        classification: grade?.classification, grade,
      };
    }),
  };
}

export type StoryInput = ReturnType<typeof storyInput>;
export type StoryMove = StoryInput['moves'][number];
