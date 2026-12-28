import { useEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js';
import { premoveDests, type Premove } from '../lib/premove';

const FILES = 'abcdefgh';
const PIECES: Record<PieceSymbol, string> = {
  p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king',
};
/** How far a finger must travel before a press becomes a drag instead of a tap. */
const FINGER_DRAG_PX = 5;

type Props = {
  position: Chess;
  humanColor: Color;
  orientation: Color;
  canMove: boolean;
  markedSquare?: Square;
  lastMove?: { from: Square; to: Square };
  premove?: Premove | null;
  allowPremove?: boolean;
  onPremove?: (from: Square, to: Square, promotion?: PieceSymbol) => void;
  /** Withdraws a queued premove (a failed attempt: the destination cannot be reached). */
  onCancelPremove?: () => void;
  onInteractionChange?: (active: boolean) => void;
  onMove: (from: Square, to: Square, promotion?: PieceSymbol) => void;
};

/**
 * A finger drag in progress. It lives in a ref rather than in state because a `pointermove` must not
 * re-render 64 squares; only the held-piece ghost and the hovered square are lifted into render state.
 */
type FingerDrag = { from: Square; size: number; startX: number; startY: number; x: number; y: number; active: boolean; over: Square | null };

export default function ChessBoard({ position, humanColor, orientation, canMove, markedSquare, lastMove, premove, allowPremove, onPremove, onCancelPremove, onMove, onInteractionChange }: Props) {
  const [selected, setSelected] = useState<Square | null>(null);
  const [dragFrom, setDragFrom] = useState<Square | null>(null);
  const [promotion, setPromotion] = useState<{ from: Square; to: Square; premove?: boolean } | null>(null);
  const [finger, setFinger] = useState<{ from: Square; size: number } | null>(null);
  const [fingerOver, setFingerOver] = useState<Square | null>(null);
  const boardRef = useRef<HTMLDivElement | null>(null);
  const ghostRef = useRef<HTMLImageElement | null>(null);
  const fingerRef = useRef<FingerDrag | null>(null);
  const swallowClickRef = useRef(false);
  /** `dragend` fires after `drop` too, so the drop has to be remembered to tell the two apart. */
  const droppedRef = useRef(false);
  const fen = position.fen();
  /** Only a board that accepts moves swallows touch scrolling; a reviewed or idle position still scrolls. */
  const interactive = canMove || Boolean(allowPremove);

  useEffect(() => {
    setSelected(null);
    setPromotion(null);
    setFinger(null);
    setFingerOver(null);
    fingerRef.current = null;
  }, [fen]);

  const usingBoard = Boolean(selected || dragFrom || finger || promotion);
  useEffect(() => {
    onInteractionChange?.(usingBoard);
    return () => onInteractionChange?.(false);
  }, [usingBoard, onInteractionChange]);

  /** The square whose destinations are shown: a finger drag previews them before it is released. */
  const anchor = finger?.from ?? selected;

  // During the opponent's turn, premove destinations come from the same position with colors flipped.
  const premovePosition = useMemo(() => {
    if (!allowPremove || canMove) return null;
    try {
      const parts = position.fen().split(' ');
      parts[1] = humanColor;
      parts[3] = '-';
      return new Chess(parts.join(' '));
    } catch {
      return null;
    }
  }, [allowPremove, canMove, position, fen, humanColor]);

  const legal = useMemo(() => (anchor && canMove ? position.moves({ square: anchor, verbose: true }) : []), [anchor, canMove, position, fen]);
  // A premove is queued leniently (see `premoveDests`) and validated when it fires; the dots only show what
  // this piece could be premoved to, which is deliberately wider than its legal moves right now.
  const premoveOffers = useMemo(
    () => (premovePosition && anchor ? premoveDests(premovePosition, anchor, humanColor) : []),
    [premovePosition, anchor, humanColor],
  );

  const destinations = useMemo(
    () => new Set(canMove ? legal.map((move) => move.to) : premoveOffers.map((offer) => offer.to)),
    [canMove, legal, premoveOffers],
  );
  const files = orientation === 'w' ? [...FILES] : [...FILES].reverse();
  const ranks = orientation === 'w' ? [8, 7, 6, 5, 4, 3, 2, 1] : [1, 2, 3, 4, 5, 6, 7, 8];

  /**
   * The moves a square offers right now. A drag has no `selected` square to read them from, so both the
   * click and the drag path ask here — that is what keeps premove dragging identical to premove clicking.
   */
  function movesFor(square: Square): Move[] {
    const board = canMove ? position : premovePosition;
    return board ? board.moves({ square, verbose: true }) : [];
  }

  /** Plays the move, opens the promotion dialog, queues the premove — and says whether it did anything. */
  function attempt(from: Square, to: Square): boolean {
    if (canMove) {
      const moves = movesFor(from).filter((move) => move.to === to);
      if (!moves.length) return false;
      if (moves.some((move) => move.isPromotion())) {
        setPromotion({ from, to });
        return true;
      }
      setSelected(null);
      onMove(from, to);
      return true;
    }
    if (!allowPremove || !onPremove || !premovePosition) return false;
    const offers = from === anchor ? premoveOffers : premoveDests(premovePosition, from, humanColor);
    const moves = offers.filter((offer) => offer.to === to);
    if (!moves.length) return false;
    if (moves.some((move) => move.promotion)) {
      setPromotion({ from, to, premove: true });
      return true;
    }
    setSelected(null);
    onPremove(from, to);
    return true;
  }

  function clickSquare(square: Square) {
    // A completed finger drag is followed by a synthesised click on the square it started from.
    if (swallowClickRef.current) { swallowClickRef.current = false; return; }
    if (promotion) return;
    if (!canMove && !allowPremove) return;
    const occupant = position.get(square);
    if (selected && destinations.has(square)) {
      attempt(selected, square);
      return;
    }
    // Picking one of your own pieces is not an attempt. Trying to send the selected piece somewhere it cannot
    // reach is, and while the opponent is on move that is how a queued premove is withdrawn.
    const pickedOwn = occupant?.color === humanColor;
    const withdraw = !canMove && allowPremove && Boolean(premove) && Boolean(selected) && square !== selected && !pickedOwn;
    if (pickedOwn) {
      setSelected((current) => current === square ? null : square);
    } else {
      setSelected(null);
    }
    if (withdraw) onCancelPremove?.();
  }

  function squareAtPoint(clientX: number, clientY: number): Square | null {
    const cell = document.elementFromPoint(clientX, clientY)?.closest('[data-square]') as HTMLElement | null;
    const name = cell?.dataset.square;
    return name && /^[a-h][1-8]$/.test(name) ? name as Square : null;
  }

  /** The held piece follows the finger. Moved imperatively, so a drag never re-renders the board. */
  function placeGhost(clientX: number, clientY: number) {
    const board = boardRef.current, ghost = ghostRef.current, drag = fingerRef.current;
    if (!board || !ghost || !drag) return;
    const rect = board.getBoundingClientRect();
    ghost.style.transform = `translate3d(${clientX - rect.left - drag.size / 2}px, ${clientY - rect.top - drag.size / 2}px, 0)`;
  }

  useEffect(() => {
    if (finger && fingerRef.current) placeGhost(fingerRef.current.x, fingerRef.current.y);
  }, [finger]);

  function fingerDown(event: ReactPointerEvent<HTMLButtonElement>, square: Square) {
    swallowClickRef.current = false;
    // A mouse already has the native drag below; touch and pen never start one, so they take this path.
    if (event.pointerType === 'mouse' || !interactive) return;
    if (position.get(square)?.color !== humanColor) return;
    const rect = event.currentTarget.getBoundingClientRect();
    fingerRef.current = { from: square, size: rect.width, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, active: false, over: square };
    // Capture keeps the moves — and the release — coming to the board even when the finger leaves it.
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function fingerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = fingerRef.current;
    if (!drag || event.pointerType === 'mouse') return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (!drag.active && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < FINGER_DRAG_PX) return;
    if (!drag.active) {
      drag.active = true;
      setFinger({ from: drag.from, size: drag.size });
    }
    const over = squareAtPoint(event.clientX, event.clientY);
    if (over !== drag.over) { drag.over = over; setFingerOver(over); }
    placeGhost(event.clientX, event.clientY);
  }

  function endFinger(event: ReactPointerEvent<HTMLDivElement>, cancelled = false) {
    const drag = fingerRef.current;
    if (!drag || event.pointerType === 'mouse') return;
    fingerRef.current = null;
    setFinger(null);
    setFingerOver(null);
    // A tap is left to the native click, which selects (or deselects) the piece exactly like a mouse click.
    if (!drag.active) return;
    swallowClickRef.current = true;
    if (cancelled) return;
    const target = squareAtPoint(event.clientX, event.clientY) ?? drag.over;
    const accepted = Boolean(target && target !== drag.from && attempt(drag.from, target));
    // Letting go off the board — or on a square this piece cannot reach — is how a premove is withdrawn.
    if (!accepted && !canMove && allowPremove && premove && target !== drag.from) onCancelPremove?.();
  }

  function dragStart(event: DragEvent<HTMLButtonElement>, square: Square) {
    if ((!canMove && !allowPremove) || position.get(square)?.color !== humanColor) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.setData('text/plain', square);
    event.dataTransfer.effectAllowed = 'move';
    droppedRef.current = false;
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
    setDragFrom(null);
    droppedRef.current = true;
    const from = event.dataTransfer.getData('text/plain') as Square;
    if (!/^[a-h][1-8]$/.test(from)) return;
    const accepted = attempt(from, square);
    if (!accepted && !canMove && allowPremove && premove && square !== from) onCancelPremove?.();
  }

  /** A mouse drag released outside the board never fires `drop` — the other way to withdraw a premove. */
  function dragEnd() {
    setDragFrom(null);
    if (!droppedRef.current && !canMove && allowPremove && premove) onCancelPremove?.();
    droppedRef.current = false;
  }

  const held = finger ? position.get(finger.from) : undefined;

  return (
    <div className="board-frame">
      <div
        ref={boardRef}
        className={`chess-board ${interactive ? 'interactive' : ''}`}
        role="grid"
        aria-label="Chessboard"
        onPointerMove={fingerMove}
        onPointerUp={(event) => endFinger(event)}
        onPointerCancel={(event) => endFinger(event, true)}
      >
        {ranks.flatMap((rank, row) => files.map((file, column) => {
          const square = `${file}${rank}` as Square;
          const occupant = position.get(square);
          const isLight = (FILES.indexOf(file) + rank) % 2 === 0;
          const destination = destinations.has(square);
          const inCheck = position.isCheck() && occupant?.type === 'k' && occupant.color === position.turn();
          return (
            <button
              key={square}
              type="button"
              role="gridcell"
              data-square={square}
              aria-label={`${square}${occupant ? `, ${occupant.color === 'w' ? 'white' : 'black'} ${PIECES[occupant.type]}` : ''}${premove && (premove.from === square || premove.to === square) ? ' premove' : ''}`}
              aria-selected={(markedSquare ?? anchor) === square}
              className={`board-square ${isLight ? 'light' : 'dark'} ${anchor === square ? 'selected' : ''} ${lastMove?.from === square || lastMove?.to === square ? 'last-move' : ''} ${inCheck ? 'king-check' : ''} ${dragFrom === square || finger?.from === square ? 'drag-origin' : ''} ${fingerOver === square ? 'finger-over' : ''} ${premove?.from === square ? 'premove-from' : ''} ${premove?.to === square ? 'premove-to' : ''}`}
              onClick={() => clickSquare(square)}
              onPointerDown={(event) => fingerDown(event, square)}
              draggable={(canMove || Boolean(allowPremove)) && occupant?.color === humanColor}
              onDragStart={(event) => dragStart(event, square)}
              onDragOver={(event) => { if (canMove || allowPremove) event.preventDefault(); }}
              onDrop={(event) => drop(event, square)}
              onDragEnd={dragEnd}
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
        {finger && held && (
          <img
            ref={ghostRef}
            className="finger-piece"
            src={`${import.meta.env.BASE_URL}pieces/${held.color}${held.type.toUpperCase()}.svg`}
            alt=""
            draggable={false}
            style={{ width: finger.size, height: finger.size }}
          />
        )}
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
