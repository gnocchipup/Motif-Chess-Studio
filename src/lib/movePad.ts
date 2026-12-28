import type { Move } from 'chess.js';

export const pieceNames = { p: 'Pawn', n: 'Knight', b: 'Bishop', r: 'Rook', q: 'Queen', k: 'King' };
export const promotions = ['q', 'r', 'b', 'n'] as const;

export function moveChoices(legal: Move[], path: string[]) {
  const [piece, file, rank, origin] = path;
  const matches = legal.filter(m => (!piece || m.piece === piece) &&
    (!file || m.to[0] === file) && (!rank || m.to[1] === rank) && (!origin || m.from === origin));
  const origins = [...new Set(matches.map(m => m.from))];

  function step(title: string, values: readonly string[], key: (m: Move) => string | undefined, showPieces = false) {
    return {
      title, showPieces,
      choices: values.map(value => {
        const candidates = matches.filter(m => key(m) === value);
        // Always ask for both coordinates, even when only one destination is legal.
        const move = path.length >= 2 && candidates.length === 1 ? candidates[0] : undefined;
        return { value, move, disabled: candidates.length === 0 };
      }),
    };
  }
  if (!piece) return step('Choose a piece', Object.keys(pieceNames), m => m.piece, true);
  if (!file) return step('Choose a file', [...'abcdefgh'], m => m.to[0]);
  if (!rank) return step('Choose a rank', [...'12345678'], m => m.to[1]);
  if (origins.length > 1) return step('Move from which square?', origins, m => m.from);
  return step('Promote to', promotions, m => m.promotion, true);
}
