export const moveLines = {
  movePawn: 'Pawn', knight: 'Knight', bishop: 'Bishop', rook: 'Rook', queen: 'Queen', king: 'King',
  fileA: 'Ay', fileB: 'Bee', fileC: 'See', fileD: 'Dee',
  fileE: 'E.', fileF: 'Eff', fileG: 'Gee', fileH: 'Aitch',
  rank1: 'One', rank2: 'Two', rank3: 'Three', rank4: 'Four',
  rank5: 'Five', rank6: 'Six', rank7: 'Seven', rank8: 'Eight',
  takes: 'Takes', promotes: 'Promotes to', shortCastle: 'Castles kingside.', longCastle: 'Castles queenside.',
};
export type MoveLine = keyof typeof moveLines;
const spokenPieces: Record<string, MoveLine> = {
  N: 'knight', B: 'bishop', Q: 'queen', K: 'king', R: 'rook',
};

// SAN already contains exactly the origin file/rank needed for disambiguation.
export function moveCues(san: string): (MoveLine | 'check' | 'mate')[] {
  const cues: (MoveLine | 'check' | 'mate')[] = [];
  if (san.startsWith('O-O')) {
    cues.push(san.startsWith('O-O-O') ? 'longCastle' : 'shortCastle');
  } else {
    cues.push(spokenPieces[san[0]] ?? 'movePawn');
    for (const token of san) {
      if (/[a-h]/.test(token)) cues.push(`file${token.toUpperCase()}` as MoveLine);
      if (/[1-8]/.test(token)) cues.push(`rank${token}` as MoveLine);
      if (token === 'x') cues.push('takes');
    }
    if (san.includes('=')) cues.push('promotes', spokenPieces[san.split('=')[1][0]]);
  }
  if (san.endsWith('+')) cues.push('check');
  if (san.endsWith('#')) cues.push('check', 'mate');
  return cues;
}
