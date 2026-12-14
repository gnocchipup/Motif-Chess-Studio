import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { Chess, type Square } from 'chess.js';
import { ArrowRight, ArrowUpDown, Lightbulb } from 'lucide-react';
import { initialScore, preparePuzzle } from '../lib/visualization';
import type { UserProfile } from '../lib/types';
import { watchConnection, hasPuzzleAccess, request as lichessRequest, type Connection } from '../lib/lichessAuth';
import ChessBoard from './ChessBoard';
import './visualization.css';

type Exercise = ReturnType<typeof preparePuzzle>;
type Props = {
  ratings: UserProfile['tacticsRatings'];
  onResult: (depth: number, rating: number, solved: boolean) => void;
};

const start = new Chess();
const depthKey = 'motif.tactics.depth';
const flipKey = 'motif.tactics.flip';

export default function Visualization({ ratings, onResult }: Props) {
  const [setting, setSetting] = useState(() => localStorage.getItem(depthKey) ?? '4');
  const [difficulty, setDifficulty] = useState('normal');
  const [flip, setFlip] = useState(() => localStorage.getItem(flipKey) === 'true');
  const [exercise, setExercise] = useState<Exercise>();
  const [loading, setLoading] = useState(false);
  const [auth, setAuth] = useState<Connection | null>();
  const [reporting, setReporting] = useState(false);
  const [syncMessage, setSyncMessage] = useState('');
  const [message, setMessage] = useState('');
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState('');
  const [alternative, setAlternative] = useState('');
  const [hint, setHint] = useState(false);
  const [session, setSession] = useState<boolean[]>([]);
  const [selected, setSelected] = useState<Square>();
  const [promotion, setPromotion] = useState('');
  const chip = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; from: Square; bounds: DOMRect; moved: boolean } | null>(null);
  const request = useRef<AbortController | null>(null);
  const scored = useRef(false);
  const puzzleAccount = useRef<string | undefined>(undefined);
  const moves = useRef<HTMLDivElement>(null);
  const depth = Number(setting);
  const valid = setting !== '' && Number.isSafeInteger(depth) && depth >= 0;
  const score = ratings?.[depth] ?? initialScore;
  const color = exercise?.color ?? 'w';
  const orientation = flip ? (color === 'w' ? 'b' : 'w') : color;
  const bottom = orientation === 'w' ? 'White' : 'Black';
  const done = !!exercise && index === exercise.line.length;
  const active = !!exercise && !done && !promotion;
  const solved = session.filter(Boolean).length;

  useEffect(() => {
    const unsubscribe = watchConnection(value => {
      if (value instanceof Error) setSyncMessage(value.message);
      setAuth(value instanceof Error ? null : value);
    });
    function shortcut(event: KeyboardEvent) {
      if (event.key === 'Escape') setPromotion('');
      if (event.key.toLowerCase() === 'f' && !event.ctrlKey && !event.altKey && !event.metaKey &&
          !(event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement)) setFlip(v => !v);
    }
    window.addEventListener('keydown', shortcut);
    return () => {
      unsubscribe();
      request.current?.abort();
      window.removeEventListener('keydown', shortcut);
    };
  }, []);
  useEffect(() => {
    cancelDrag();
    localStorage.setItem(flipKey, String(flip));
  }, [flip]);
  useEffect(() => {
    if (moves.current) moves.current.scrollTop = moves.current.scrollHeight;
  }, [exercise, index]);

  function clearPuzzle() {
    setExercise(undefined);
    setIndex(0);
    setAnswer('');
    setAlternative('');
    setSelected(undefined);
    setPromotion('');
    setHint(false);
    setMessage('');
    cancelDrag();
    scored.current = false;
  }

  async function load() {
    clearPuzzle();
    setSyncMessage('');
    setLoading(true);
    const controller = new AbortController();
    request.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 20000);
    try {
      const response = await lichessRequest('/api/puzzle/next?difficulty=' + difficulty, {
        headers: auth ? { Authorization: 'Bearer ' + auth.token } : {},
        signal: controller.signal, cache: 'no-store',
      });
      puzzleAccount.current = auth?.id;
      setExercise(preparePuzzle(await response.json(), depth));
    } catch (error) {
      if (error instanceof Error && error.message.includes('Session expired')) setAuth(null);
      setMessage(error instanceof Error && /^(Lichess|Session expired)/.test(error.message)
        ? error.message : 'Could not load a Lichess puzzle. Check your connection and try again.');
    } finally {
      window.clearTimeout(timeout);
      setLoading(false);
    }
  }

  // Lichess holds the current puzzle until it receives a completed attempt.
  // Keep this separate from local scoring, which also counts errors and reveals.
  async function report(account: Connection, id: string, win: boolean) {
    setReporting(true);
    try {
      await lichessRequest('/api/puzzle/batch/mix?nb=0', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + account.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ solutions: [{ id, win, rated: false }] }),
        signal: AbortSignal.timeout(20000),
      });
      setSyncMessage('Unrated result sent to Lichess.');
    } catch (error) {
      if (error instanceof Error && error.message.includes('Session expired')) setAuth(null);
      setSyncMessage('Lichess sync failed. The puzzle may repeat. ' + (error instanceof Error ? error.message : ''));
    } finally {
      setReporting(false);
    }
  }

  function record(win: boolean) {
    if (!exercise || scored.current) return;
    scored.current = true;
    setSession(previous => [...previous, win]);
    onResult(exercise.depth, exercise.puzzle.rating, win);
  }

  function attempt(value: string) {
    if (!exercise || done || !value.trim()) return;
    setSelected(undefined);
    setPromotion('');
    setAnswer('');
    const expected = exercise.line[index];
    const board = new Chess(expected.before);
    let move;
    try { move = board.move(value.trim()); } catch { /* Illegal attempts also count. */ }
    const last = index === exercise.line.length - 1;
    if (!move || (move.lan !== expected.lan && !(last && board.isCheckmate()))) {
      record(false);
      setMessage(value.trim() + ' was incorrect. Try again for practice.');
      return;
    }
    if (last) setAlternative(move.san);
    const next = Math.min(index + 2, exercise.line.length);
    setIndex(next);
    if (next === exercise.line.length) {
      const win = !scored.current;
      setMessage(win ? 'Solved on the first try!' : 'Line completed in practice.');
      record(true);
      if (auth && auth.id === puzzleAccount.current) void report(auth, exercise.puzzle.id, win);
    } else setMessage('Correct. Find the next move.');
  }

  function choose(from: Square, to: Square) {
    if (!exercise || !active) return;
    if (from === to) {
      setSelected(selected === from ? undefined : from);
      return;
    }
    setSelected(undefined);
    const current = new Chess(exercise.line[index].before);
    if (current.moves({ square: from, verbose: true }).some(m => m.to === to && m.promotion)) {
      setPromotion(from + to);
    } else attempt(from + to);
  }

  function cancelDrag() {
    drag.current = null;
    if (chip.current) chip.current.hidden = true;
  }

  // Move only the translucent marker. The frozen board never needs a frame-by-frame render.
  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const held = drag.current;
    if (!held || held.id !== event.pointerId || !chip.current) return;
    const { clientX: x, clientY: y } = event;
    const { left, right, top, bottom } = held.bounds;
    if (x < left || x >= right || y < top || y >= bottom) held.moved = true;
    chip.current.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`;
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!active || !event.isPrimary || event.button !== 0 || !chip.current || drag.current) return;
    const cell = (event.target as Element).closest<HTMLElement>('[data-square]');
    if (!cell) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const bounds = cell.getBoundingClientRect();
    drag.current = { id: event.pointerId, from: cell.dataset.square as Square, bounds, moved: false };
    chip.current.style.width = bounds.width * 0.75 + 'px';
    pointerMove(event);
    chip.current.hidden = false;
  }

  function pointerUp(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;
    const { from, moved } = drag.current;
    cancelDrag();
    const cell = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-square]');
    if (!cell || !event.currentTarget.contains(cell)) return;
    const to = cell.dataset.square as Square;
    if (moved && from === to) return;
    choose(from === to && selected ? selected : from, to);
  }

  const visible = exercise ? [...exercise.context, ...exercise.line.slice(0, index)] : [];
  return (
    <section className="visualization play-grid" aria-label="Chess visualization">
      <div className="board-area">
        <div className="viz-row viz-toolbar">
          <h2>Visualization</h2>
          <button className="board-tool viz-flip" aria-label="Flip board" aria-pressed={flip}
            title="Flip board (F)" onClick={() => setFlip(!flip)}>
            <ArrowUpDown size={15} /> {flip ? 'Flipped · ' : ''}{bottom} at bottom
          </button>
        </div>
        <div className="viz-board" onPointerDown={pointerDown} onPointerMove={pointerMove}
          onPointerUp={pointerUp} onLostPointerCapture={event => {
            if (drag.current?.id === event.pointerId) cancelDrag();
          }}
          onClick={event => {
            const square = (event.target as HTMLElement).dataset.square as Square;
            if (event.detail === 0 && square && active) choose(selected ?? square, square);
          }}>
          <div ref={chip} className="viz-chip" hidden aria-hidden="true" />
          <ChessBoard position={exercise?.board ?? start} humanColor={color} canMove={false} markedSquare={selected}
            orientation={orientation} onMove={() => {}} />
        </div>
        <div className="viz-row">
          <span>{exercise ? 'Frozen board · ' + exercise.back + (exercise.back === 1 ? ' ply back' : ' plies back') : 'One ply is one move by either side.'}</span>
          {exercise && <a href={'https://lichess.org/training/' + exercise.puzzle.id} target="_blank" rel="noreferrer">Lichess #{exercise.puzzle.id} ↗</a>}
        </div>
      </div>
      <div className="viz-panel">
        <div className="viz-settings">
          <label>Plies back<input type="number" min="0" step="1" value={setting} disabled={loading}
            onChange={event => {
              const value = event.target.value;
              setSetting(value);
              clearPuzzle();
              setSession([]);
              if (value && Number.isSafeInteger(+value) && +value >= 0) localStorage.setItem(depthKey, value);
            }} /></label>
          <label>Difficulty<select value={difficulty} disabled={loading} onChange={event => {
            setDifficulty(event.target.value);
            clearPuzzle();
            setSession([]);
          }}>
            {['easiest', 'easier', 'normal', 'harder', 'hardest'].map(d =>
              <option value={d} key={d}>{d[0].toUpperCase() + d.slice(1)}</option>)}
          </select></label>
          <button className="primary-button" disabled={auth === undefined || !!auth && !hasPuzzleAccess(auth) || reporting || loading || !valid} onClick={load}>
            {loading ? 'Loading…' : 'New puzzle'} <ArrowRight size={15} />
          </button>
        </div>
        {auth && <p>{hasPuzzleAccess(auth) ? '@' + auth.id + ' · Unrated on Lichess' :
          'To use your puzzles, disconnect and reconnect in Lichess Stats to grant puzzle access.'}</p>}
        {(reporting || syncMessage) && <p role="status">{reporting ? 'Sending unrated result…' : syncMessage}</p>}
        <div className="viz-row">
          <span>Your rating · {valid ? depth : '–'} plies back</span>
          <span><strong>{Math.round(score.rating)}</strong> · {score.games_played} rated</span>
        </div>
        <div className="viz-exercise">
          {!exercise ? <>
            <h3>Visualize the position</h3>
            <p>Start a Lichess puzzle and play the listed moves in your head. The board stays still. Tap or drag between squares, or type a move like Nf3.</p>
            <p>Choose 0 to see the starting tactic. Each setting has its own rating. A wrong move or a reveal counts as one loss. You can keep trying.</p>
          </> : <>
            <h3>{done ? 'Completed line' : (color === 'w' ? 'White' : 'Black') + ' to play'}</h3>
            {exercise.back < exercise.depth && <p>Only {exercise.back} plies available. Rated at your selected setting of {exercise.depth}.</p>}
            {!done && <p>{visible.length ? 'Play these moves in your head, then find the best continuation.' : 'Find the best move from the diagram.'}</p>}
          </>}
        </div>
        <div className="viz-row">
          <span>{solved} solved · {session.length - solved} failed</span>
          <button className="board-tool" onClick={() => setSession([])}>Reset session</button>
        </div>
        <div className="viz-strip">{session.slice(-40).map((win, i) => <i key={i} className={win ? 'win' : ''} />)}</div>
        {ratings && <details><summary>Ratings by plies back</summary>
          {Object.entries(ratings).map(([back, entry]) => <div key={back} className="viz-row">
            <span>{back} plies back</span><span>{Math.round(entry.rating)} · {entry.games_played} rated</span>
          </div>)}
        </details>}
      </div>
      <div className="viz-panel viz-sheet">
        <h2>Move list</h2>
        <div className="viz-exercise">
          {!exercise ? <p>Start a puzzle to see the moves here.</p> : <>
            <div className="viz-moves" ref={moves}>
              {visible.map((move, i) => {
                const number = move.before.split(' ')[5];
                const mine = i >= exercise.context.length && move.color === color;
                return <span key={i} style={{ gridColumn: move.color === 'w' ? 1 : 2 }} className={mine ? 'viz-mine' : ''}>
                  {move.color === 'w' ? number + '. ' : i === 0 ? number + '… ' : ''}
                  {alternative && i === visible.length - 1 ? alternative : move.san}
                </span>;
              })}
            </div>
            {promotion ? <div className="viz-row">Promote
              {['q','r','b','n'].map(piece => <button key={piece} className="outline-button compact"
                onClick={() => attempt(promotion + piece)}>{piece.toUpperCase()}</button>)}
              <button onClick={() => setPromotion('')}>Cancel</button>
            </div> : !done && <form onSubmit={event => { event.preventDefault(); attempt(answer); }}>
              <input aria-label="Your move" placeholder={selected ? selected + ' → Tap destination' : 'Your move · SAN or UCI'}
                value={answer} autoComplete="off" autoCapitalize="off" onChange={event => setAnswer(event.target.value)} />
              <button className="outline-button" disabled={!answer.trim()}>Check</button>
            </form>}
            {(hint || done) && <p>Puzzle {exercise.puzzle.rating} · {exercise.puzzle.themes?.join(', ')}</p>}
            {!done && <button className="board-tool" onClick={() => {
              if (!hint) return setHint(true);
              record(false);
              setIndex(exercise.line.length);
              setPromotion('');
              setSelected(undefined);
              setMessage('Solution revealed. Recorded as a loss.');
              if (auth) setSyncMessage('Reveals stay local. Lichess may repeat this puzzle.');
            }}><Lightbulb size={15} />{hint ? 'Reveal solution' : 'Hint'}</button>}
          </>}
          <div role="status">{valid ? message : 'Enter a whole number of plies, starting at 0.'}</div>
        </div>
      </div>
    </section>
  );
}
