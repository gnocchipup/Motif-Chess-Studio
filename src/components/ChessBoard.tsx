import { useEffect, useMemo, useState, type DragEvent } from 'react';
import { Chess, type Color, type PieceSymbol, type Square } from 'chess.js';

const FILES = 'abcdefgh';
const PIECES: Record<PieceSymbol, string> = {
  p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king',
};

type Props = {
  position: Chess;
  humanColor: Color;
  orientation: Color;
  canMove: boolean;
  lastMove?: { from: Square; to: Square };
  premove?: { from: Square; to: Square } | null;
  allowPremove?: boolean;
  onPremove?: (from: Square, to: Square, promotion?: PieceSymbol) => void;
  onMove: (from: Square, to: Square, promotion?: PieceSymbol) => void;
};

export default function ChessBoard({ position, humanColor, orientation, canMove, lastMove, premove, allowPremove, onPremove, onMove }: Props) {
  const [selected, setSelected] = useState<Square | null>(null);
  const [dragFrom, setDragFrom] = useState<Square | null>(null);
  const [promotion, setPromotion] = useState<{ from: Square; to: Square; premove?: boolean } | null>(null);
  const fen = position.fen();

  useEffect(() => {
    setSelected(null);
    setPromotion(null);
  }, [fen]);

  const legal = useMemo(() => selected && canMove ? position.moves({ square: selected, verbose: true }) : [], [selected, canMove, position, fen]);

  // During the opponent's turn, premove destinations come from the same position with colors flipped.
  const premoveLegal = useMemo(() => {
    if (!allowPremove || canMove || !selected) return [];
    try {
      const parts = position.fen().split(' ');
      parts[1] = humanColor;
      parts[3] = '-';
      return new Chess(parts.join(' ')).moves({ square: selected, verbose: true });
    } catch {
      return [];
    }
  }, [allowPremove, canMove, selected, position, fen, humanColor]);

  const effectiveLegal = canMove ? legal : premoveLegal;
  const files = orientation === 'w' ? [...FILES] : [...FILES].reverse();
  const ranks = orientation === 'w' ? [8, 7, 6, 5, 4, 3, 2, 1] : [1, 2, 3, 4, 5, 6, 7, 8];

  function attempt(from: Square, to: Square) {
    if (canMove) {
      const moves = position.moves({ square: from, verbose: true }).filter((move) => move.to === to);
      if (!moves.length) return;
      if (moves.some((move) => move.isPromotion())) {
        setPromotion({ from, to });
        return;
      }
      setSelected(null);
      onMove(from, to);
      return;
    }
    if (!allowPremove || !onPremove) return;
    const moves = premoveLegal.filter((move) => move.from === from && move.to === to);
    if (!moves.length) return;
    if (moves.some((move) => move.isPromotion())) {
      setPromotion({ from, to, premove: true });
      return;
    }
    setSelected(null);
    onPremove(from, to);
  }

  function clickSquare(square: Square) {
    if (promotion) return;
    if (!canMove && !allowPremove) return;
    const occupant = position.get(square);
    if (selected && effectiveLegal.some((move) => move.to === square)) {
      attempt(selected, square);
      return;
    }
    if (occupant?.color === humanColor) {
      setSelected((current) => current === square ? null : square);
    } else {
      setSelected(null);
    }
  }

  function dragStart(event: DragEvent<HTMLButtonElement>, square: Square) {
    if ((!canMove && !allowPremove) || position.get(square)?.color !== humanColor) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.setData('text/plain', square);
    event.dataTransfer.effectAllowed = 'move';
    // Drag only the piece image, not the whole square button.
    const img = event.currentTarget.querySelector('img');
    if (img) {
      const size = img.getBoundingClientRect().width;
      const ghost = img.cloneNode() as HTMLImageElement;
      ghost.style.cssText = `position:fixed;top:-1000px;left:-1000px;width:${size}px;height:${size}px;pointer-events:none;`;
      document.body.appendChild(ghost);
      event.dataTransfer.setDragImage(ghost, size / 2, size / 2);
      window.setTimeout(() => ghost.remove(), 0);
    }
    setDragFrom(square);
    setSelected(square);
  }

  function drop(event: DragEvent<HTMLButtonElement>, square: Square) {
    event.preventDefault();
    const from = event.dataTransfer.getData('text/plain') as Square;
    if (/^[a-h][1-8]$/.test(from)) attempt(from, square);
  }

  return (
    <div className="board-frame">
      <div className="chess-board" role="grid" aria-label="Chessboard">
        {ranks.flatMap((rank, row) => files.map((file, column) => {
          const square = `${file}${rank}` as Square;
          const occupant = position.get(square);
          const isLight = (FILES.indexOf(file) + rank) % 2 === 0;
          const destination = effectiveLegal.some((move) => move.to === square);
          const inCheck = position.isCheck() && occupant?.type === 'k' && occupant.color === position.turn();
          return (
            <button
              key={square}
              type="button"
              role="gridcell"
              aria-label={`${square}${occupant ? `, ${occupant.color === 'w' ? 'white' : 'black'} ${PIECES[occupant.type]}` : ''}${premove && (premove.from === square || premove.to === square) ? ' premove' : ''}`}
              aria-selected={selected === square}
              className={`board-square ${isLight ? 'light' : 'dark'} ${selected === square ? 'selected' : ''} ${lastMove?.from === square || lastMove?.to === square ? 'last-move' : ''} ${inCheck ? 'king-check' : ''} ${dragFrom === square ? 'drag-origin' : ''} ${premove?.from === square ? 'premove-from' : ''} ${premove?.to === square ? 'premove-to' : ''}`}
              onClick={() => clickSquare(square)}
              draggable={(canMove || Boolean(allowPremove)) && occupant?.color === humanColor}
              onDragStart={(event) => dragStart(event, square)}
              onDragOver={(event) => { if (canMove || allowPremove) event.preventDefault(); }}
              onDrop={(event) => { setDragFrom(null); drop(event, square); }}
              onDragEnd={() => setDragFrom(null)}
            >
              {column === 0 && <span className="square-rank">{rank}</span>}
              {row === 7 && <span className="square-file">{file}</span>}
              {destination && <span className={occupant ? 'legal-capture' : 'legal-dot'} />}
              {occupant && (
                <img
                  key={`${square}-${occupant.color}-${occupant.type}`}
                  className="chess-piece"
                  src={`${import.meta.env.BASE_URL}pieces/${occupant.color}${occupant.type.toUpperCase()}.svg`}
                  alt=""
                  draggable={false}
                />
              )}
            </button>
          );
        }))}
        {promotion && (
          <div className="promotion-overlay" role="dialog" aria-label="Choose promotion piece">
            <div className="promotion-dialog">
              <span className="eyebrow">PAWN PROMOTION</span>
              <p>Choose your piece</p>
              <div className="promotion-options">
                {(['q', 'r', 'b', 'n'] as PieceSymbol[]).map((piece) => (
                  <button key={piece} type="button" aria-label={`Promote to ${PIECES[piece]}`} onClick={() => {
                    if (promotion.premove) onPremove?.(promotion.from, promotion.to, piece);
                    else onMove(promotion.from, promotion.to, piece);
                    setPromotion(null);
                    setSelected(null);
                  }}>
                    <img src={`${import.meta.env.BASE_URL}pieces/${humanColor}${piece.toUpperCase()}.svg`} alt="" />
                  </button>
                ))}
              </div>
              <button className="text-button" type="button" onClick={() => setPromotion(null)}>Cancel</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}