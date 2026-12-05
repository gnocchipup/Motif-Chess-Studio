import { useEffect, useMemo, useState } from 'react';
import { Chess } from 'chess.js';
import { ChevronLeft, ChevronRight, Copy, Download, Pause, Play, RotateCcw } from 'lucide-react';
import ChessBoard from './ChessBoard';
import { downloadFile, formatClock } from '../lib/pgn';
import type { PlayedGame } from '../lib/types';

type Props = { games: PlayedGame[]; showRound?: boolean; emptyText: string };

export default function ReviewPanel({ games, showRound, emptyText }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [ply, setPly] = useState(0);
  const [auto, setAuto] = useState(false);
  const [flip, setFlip] = useState(false);
  const [copiedError, setCopiedError] = useState(false);
  const [fenCopied, setFenCopied] = useState(false);
  const game = games.find((item) => item.id === selectedId) ?? games[0] ?? null;
  const gameId = game?.id;
  const length = game?.moves.length ?? 0;

  useEffect(() => { setPly(length); setAuto(false); }, [gameId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!auto) return;
    if (ply >= length) { setAuto(false); return; }
    const timer = window.setTimeout(() => setPly((value) => Math.min(length, value + 1)), 750);
    return () => window.clearTimeout(timer);
  }, [auto, ply, length]);

  // Keyboard navigation while reviewing a game (tournament and study review share this panel):
  // Arrow keys step a move, Home/End jump to either end, and `f` flips the board. Ignore while typing.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) return;
      if (event.key === 'ArrowLeft') { event.preventDefault(); setAuto(false); setPly((value) => Math.max(0, value - 1)); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); setAuto(false); setPly((value) => Math.min(length, value + 1)); }
      else if (event.key === 'Home') { event.preventDefault(); setAuto(false); setPly(0); }
      else if (event.key === 'End') { event.preventDefault(); setAuto(false); setPly(length); }
      else if (event.key === 'f' || event.key === 'F') { event.preventDefault(); setFlip((value) => !value); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [length]);

  const position = useMemo(() => {
    const board = new Chess(game?.startFen);
    if (game) for (const move of game.moves.slice(0, ply)) board.move({ from: move.from, to: move.to, promotion: move.promotion });
    return board;
  }, [game, ply]);

  if (!game) return <div className="review-empty">{emptyText}</div>;

  const initial = game.control.primary.minutes * 60000;
  const clockFor = (color: 'w' | 'b') => {
    const last = [...game.moves.slice(0, ply)].reverse().find((move) => move.color === color);
    return last ? last.clockMs : initial;
  };
  const topColor = flip ? 'w' : 'b';
  const bottomColor = flip ? 'b' : 'w';
  const [, startTurn, , , , fullMove] = game.startFen.split(' ');
  const offset = startTurn === 'b' ? 1 : 0;
  const base = Number(fullMove) || 1;
  const player = (color: 'w' | 'b') => (
    <div className={`review-player ${position.turn() === color && ply < length ? 'active' : ''}`}>
      <span className={`color-piece ${color === 'w' ? 'white-piece' : 'black-piece'}`} />
      <strong>{color === 'w' ? game.white : game.black}</strong>
      <span className="review-clock">{formatClock(clockFor(color))}</span>
    </div>
  );
  const last = ply > 0 ? game.moves[ply - 1] : undefined;

  // Copy the position on the board, not the game: that is the thing worth pasting into an engine or a bug
  // report when a game looks wrong.
  async function copyFen() {
    const fen = position.fen();
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard API unavailable');
      await navigator.clipboard.writeText(fen);
    } catch {
      const area = document.createElement('textarea');
      area.value = fen; area.style.position = 'fixed'; area.style.opacity = '0';
      document.body.appendChild(area); area.select(); document.execCommand('copy'); area.remove();
    }
    setFenCopied(true);
    window.setTimeout(() => setFenCopied(false), 1600);
  }

  // An adjudicated game keeps the failure on its record, because the toast is transient and reloading the
  // page (the usual way to open DevTools) clears the console.
  async function copyTechnical(item: PlayedGame) {
    const text = [
      `${item.white} vs ${item.black} — round ${item.round} — ${item.termination}`,
      item.technical?.message ?? '',
      item.technical?.stack ?? '',
    ].filter(Boolean).join('\n');
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard API unavailable');
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement('textarea');
      area.value = text; area.style.position = 'fixed'; area.style.opacity = '0';
      document.body.appendChild(area); area.select(); document.execCommand('copy'); area.remove();
    }
    setCopiedError(true);
    window.setTimeout(() => setCopiedError(false), 2000);
  }

  return (
    <div className="review">
      <div className="review-list" role="list" aria-label="Games">
        {games.map((item, index) => (
          <button key={item.id} type="button" className={`review-row ${item.id === game.id ? 'selected' : ''}`} onClick={() => setSelectedId(item.id)}>
            <span className="review-num">{showRound ? `R${item.round}` : index + 1}</span>
            <span className="review-names"><strong>{item.white}</strong><em>vs</em><strong>{item.black}</strong></span>
            <span className="review-result">{item.result}</span>
          </button>
        ))}
      </div>
      <div className="review-viewer">
        <div className="review-board">
          {player(topColor)}
          <ChessBoard position={position} humanColor="w" orientation={flip ? 'b' : 'w'} canMove={false} lastMove={last} onMove={() => {}} />
          {player(bottomColor)}
        </div>
        <div className="review-controls">
          <div className="history-arrows">
            <button type="button" aria-label="First position" onClick={() => { setAuto(false); setPly(0); }} disabled={ply === 0}><ChevronLeft size={15} /><ChevronLeft size={15} /></button>
            <button type="button" aria-label="Previous move" onClick={() => { setAuto(false); setPly(Math.max(0, ply - 1)); }} disabled={ply === 0}><ChevronLeft size={17} /></button>
            <button type="button" aria-label={auto ? 'Pause playback' : 'Play through moves'} onClick={() => { if (ply >= length) setPly(0); setAuto((value) => !value); }}>{auto ? <Pause size={15} /> : <Play size={15} />}</button>
            <button type="button" aria-label="Next move" onClick={() => { setAuto(false); setPly(Math.min(length, ply + 1)); }} disabled={ply >= length}><ChevronRight size={17} /></button>
            <button type="button" aria-label="Last position" onClick={() => { setAuto(false); setPly(length); }} disabled={ply >= length}><ChevronRight size={15} /><ChevronRight size={15} /></button>
          </div>
          <button type="button" className="board-tool" onClick={() => setFlip((value) => !value)} title="Flip board (F)"><RotateCcw size={14} /> Flip</button>
          <button type="button" className="board-tool" onClick={copyFen} title="Copy the position on the board as FEN"><Copy size={13} /> {fenCopied ? 'Copied' : 'Copy FEN'}</button>
          <button type="button" className="export-link" onClick={() => downloadFile(game.pgn, `${game.white}-vs-${game.black}.pgn`.replace(/[^a-zA-Z0-9.-]+/g, '_'), 'application/x-chess-pgn')}><Download size={14} /> PGN</button>
        </div>
        <div className="review-meta"><strong>{game.result}</strong> by {game.termination.toLowerCase()} / {game.moves.length} plies / {game.control.primary.minutes}+{game.control.primary.increment}{game.searchCapMs !== undefined ? ` / ${game.searchCapMs > 0 ? `${game.searchCapMs} ms cap` : 'search follows the clock'}${game.speedScale && game.speedScale > 1 ? ` at ${game.speedScale}×` : ''}` : ''}</div>
        {game.technical && (
          <details className="technical-error">
            <summary>Adjudicated: {game.technical.message}</summary>
            {game.technical.stack && <pre>{game.technical.stack}</pre>}
            <button type="button" className="outline-button compact" onClick={() => void copyTechnical(game)}>
              {copiedError ? 'Copied' : 'Copy details'}
            </button>
          </details>
        )}
        <div className="review-moves" aria-label="Moves">
          {game.moves.length === 0 && <span className="review-none">No moves were played.</span>}
          {game.moves.map((move, index) => (
            <span key={index} className="review-move-wrap">
              {(move.color === 'w' || index === 0) && <span className="mv-num">{base + Math.floor((index + offset) / 2)}{move.color === 'w' ? '.' : '...'}</span>}
              {/* `spent` is the simulated think time that drained the clock; the parentheses are the real search
                  budget the move was granted, which is what decides how deep the engine got. */}
              <button type="button" className={`mv ${ply === index + 1 ? 'selected' : ''}`} title={`Clock ${formatClock(move.clockMs)} / spent ${(move.usedMs / 1000).toFixed(1)}s${move.searchMs !== undefined ? ` (${(move.searchMs / 1000).toFixed(1)}s search)` : ''} / ${move.source}${move.engineBuild ? ` on ${move.engineBuild}` : ''}${move.tacticalNote ? ` · ${move.tacticalNote}` : ''}`} onClick={() => { setAuto(false); setPly(index + 1); }}>{move.san}</button>
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
