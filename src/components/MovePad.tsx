import { useMemo, useState } from 'react';
import { Chess, type Move, type PieceSymbol, type Color, type Square } from 'chess.js';
import { moveChoices, pieceNames, promotions } from '../lib/movePad';
import { ChevronLeft } from 'lucide-react';

export type MoveEntryProps = {
  fen: string;
  onMove: (from: Square, to: Square, promotion?: PieceSymbol) => boolean;
  onDone: () => void;
};

type Props = MoveEntryProps & { playerColor: Color };

export function MovePad({ fen, playerColor, onMove, onDone }: Props) {
  const legal = useMemo(() => new Chess(fen).moves({ verbose: true }), [fen]);
  const [path, setPath] = useState<string[]>([]);
  const [error, setError] = useState(false);
  const [piece, file, rank, origin] = path;
  const { title, choices, showPieces } = moveChoices(legal, path);

  function choose(value: string, move?: Move) {
    setError(false);
    if (!move) {
      setPath([...path, value]);
      return;
    }
    const promotion = promotions.find(p => p === move.promotion);
    if (onMove(move.from, move.to, promotion)) onDone();
    else { setPath([]); setError(true); }
  }

  return <section className="move-pad">
    <p>{piece ? [pieceNames[piece as PieceSymbol], file && file + (rank || '…'), origin].filter(Boolean).join(' · ') : 'Your move'}</p>
    <h2 aria-live="polite">{error ? 'Move unavailable. Try again.' : title}</h2>
    <div style={{ gridTemplateColumns: 'repeat(' + (choices.length === 6 ? 3 : Math.min(4, choices.length)) + ', 1fr)' }}>
      {choices.map(({ value, move, disabled }) => {
        const symbol = value as PieceSymbol;
        return <button key={value} disabled={disabled} onClick={() => choose(value, move)}
          aria-label={showPieces ? pieceNames[symbol] : value}>
          {showPieces ? <img src={import.meta.env.BASE_URL + "pieces/" + playerColor + symbol.toUpperCase() + ".svg"} alt="" width={36} height={36} /> : value}
        </button>;
      })}
    </div>
    <button disabled={!path.length} onClick={() => setPath(path.slice(0, -1))}><ChevronLeft size={16} /> Back</button>
  </section>;
}
