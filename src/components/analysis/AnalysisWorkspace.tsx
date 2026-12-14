import { useEffect, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { ArrowDownUp, ChevronFirst, ChevronLast, ChevronLeft, ChevronRight, NotebookPen, ScanSearch, Upload } from 'lucide-react';
import ChessBoard from '../ChessBoard';
import BlunderTags from '../BlunderTags';
import GameCharts from '../GameCharts';
import { flagged } from '../../lib/analysis/review';
import type { BasisFilter } from '../../lib/analysis/types';
import Insights, { prefix, type Preview } from './Insights';
import type { Review } from './useReview';
import './analysis.css';
import { StoryView } from './StoryView';

type Props = { saving: boolean; onPositions: (action: 'save'|'all'|'similar') => void; review: Review; busy: boolean; onStudy: (fen: string) => void; lastGame?: () => string };
const sample = '[White "White"]\n[Black "Black"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Nd4 4. Nxe5 Qg5 5. Nxf7 Qxg2 6. Rf1 Qxe4+ 7. Be2 Nf3# 0-1';

function Controls({ review, busy, analyze }: Props & { analyze: () => void }) {
  const { settings, configure, running, stop, error, report } = review;
  return <>
    <div className="ga-controls">
      {review.game && <button className="outline-button" onClick={() => review.load()}>New game</button>}
      <label>Depth<select disabled={running} value={settings.depth}
        onChange={e => configure({ ...settings, depth: Number(e.target.value) })}>
        {[8, 12, 14, 16, 18, 20].map(n => <option key={n}>{n}</option>)}
      </select></label>
      <label>Line length<select disabled={running} value={settings.pvLength}
        onChange={e => configure({ ...settings, pvLength: Number(e.target.value) })}>
        {[4, 8, 12, 16].map(n => <option key={n} value={n}>{n} plies</option>)}
      </select></label>
      <label>Motifs<select disabled={running} value={settings.basis}
        onChange={e => configure({ ...settings, basis: e.target.value as BasisFilter })}>
        <option value="all">All</option><option value="tactical">Tactical</option><option value="positional">Positional</option>
      </select></label>
      {running ? <button className="outline-button" onClick={stop}>Stop</button> :
        <button className="primary-button" onClick={analyze} disabled={busy}>
          <ScanSearch size={16} />{report ? 'Reanalyze' : 'Analyze game'}
        </button>}
    </div>
    {busy && <p>Finish the active game or engine task to analyze. Replay is still available.</p>}
    {error && <p role="alert">{error}</p>}
  </>;
}

function ImportGame(props: Props) {
  const [raw, setRaw] = useState('');
  const { load, setError } = props.review;
  const input = useRef<HTMLInputElement>(null);
  function update(value: string) { setRaw(value); setError(''); }
  return <section className="ga ga-import">
    <div className="ga-row"><h2>Import a game</h2>
      <button className="outline-button compact" onClick={() => input.current?.click()}><Upload size={15}/> Upload PGN</button>
      <input ref={input} hidden type="file" accept=".pgn,.txt" onChange={async e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) try { update(await file.text()); } catch { setError('Could not read this file.'); }
      }}/>
    </div>
    <p>Replay one game or use Stockfish to find turning points and compare the ideas behind each line.</p>
    <textarea aria-label="Game PGN" spellCheck={false} placeholder="Paste a PGN here…" value={raw} onChange={e => update(e.target.value)} />
    <div className="ga-links">
      <button onClick={() => update(sample)}>Use sample game</button>
      {props.lastGame && <button onClick={() => load(props.lastGame!())}>Open last game</button>}
      <button className="outline-button compact" onClick={() => load(raw)}>Load for replay</button>
    </div>
    <Controls {...props} analyze={() => load(raw, true)} />
  </section>;
}

export default function AnalysisWorkspace(props: Props) {
  const { review } = props;
  const { game, ply, report, insights, select, phase, running } = review;
  const [pane, setPane] = useState<'Insights' | 'Game Story' | 'Story Graph'>('Insights');
  const [expanded, expand] = useState(false);
  const [flip, setFlip] = useState(false);
  const [preview, show] = useState<Preview>();
  const list = useRef<HTMLDivElement>(null);
  const board = useRef<HTMLElement>(null);
  const moves = game?.moves ?? [];
  const last = moves.length;
  function go(index: number) {
    show(undefined);
    select(Math.max(0, Math.min(last, index)));
  }
  function revealBoard() {
    if (window.matchMedia('(max-width: 1040px)').matches) board.current?.scrollIntoView({ block: 'start' });
  }
  function step(dir: number) {
    if (!preview) return go(ply + dir);
    const index = preview.step + dir;
    if (index < 0) return show(undefined);
    if (index < preview.line.moves.length) show({ ...preview, step: index, square: undefined });
  }
  useEffect(() => { show(undefined); setPane('Insights'); expand(false); }, [game]);
  useEffect(() => {
    if (!game) return;
    function key(e: KeyboardEvent) {
      if (e.altKey || e.ctrlKey || e.metaKey || (e.target instanceof HTMLElement && e.target.matches('input,textarea,select'))) return;
      switch (e.key) {
        case 'ArrowLeft': step(-1); break;
        case 'ArrowRight': step(1); break;
        case 'Home': go(0); break;
        case 'End': go(last); break;
        case 'Escape': show(undefined); break;
        case 'f': setFlip(v => !v); break;
        default: return;
      }
      e.preventDefault();
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  useEffect(() => {
    const box = list.current;
    const item = box?.querySelector<HTMLElement>('[aria-current="step"]');
    if (!box) return;
    if (!item) box.scrollTop = 0;
    else if (item.offsetTop < box.scrollTop || item.offsetTop + item.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = item.offsetTop - box.clientHeight / 2;
  }, [ply, expanded]);

  if (!game) return <ImportGame {...props} />;
  const current = moves[ply - 1];
  const shown = preview ? preview.line.moves[preview.step] : current;
  const fen = shown?.after ?? game.start;
  const grade = report?.moves[ply - 1];
  const flags = report?.moves.filter(flagged) ?? [];
  const count = Object.keys(insights).length;
  const evaluation = report?.positions[ply];
  const progress = phase === 'scan' ? (report?.completedPlies ?? 0) / last : count / Math.max(1, flags.length);
  function player(color: 'w' | 'b') {
    const side = color === 'w' ? 'White' : 'Black';
    const name = game?.headers[side];
    const stats = report?.summary[color];
    return <div className="ga-player"><i className={color}/><strong>{name && name !== '?' ? name : side}</strong>
      {!!stats?.movesAnalyzed && <span>{stats.accuracy.toFixed(1)}% accuracy</span>}
    </div>;
  }
  return <div className={expanded ? 'ga ga-grid ga-wide' : 'ga ga-grid'}>
    <section ref={board} className="ga-board">
      {player(flip ? 'w' : 'b')}
      <ChessBoard position={new Chess(fen)} lastMove={shown} markedSquare={preview?.square}
        orientation={flip ? 'b' : 'w'} humanColor="w" canMove={false} onMove={() => {}} />
      {player(flip ? 'b' : 'w')}
      <div className="ga-nav">
        <button aria-label="First position" onClick={() => go(0)}><ChevronFirst/></button>
        <button aria-label="Previous move" onClick={() => step(-1)}><ChevronLeft/></button>
        <span>{shown ? prefix(shown) + ' ' + shown.san : 'Start'}</span>
        <button aria-label="Next move" onClick={() => step(1)}><ChevronRight/></button>
        <button aria-label="Last position" onClick={() => go(last)}><ChevronLast/></button>
        <button className="ga-study" aria-label="Open in PGN / FEN study" onClick={() => props.onStudy(fen)}
          title={`Open in PGN / FEN study · ${fen.split(' ')[1] === 'w' ? 'White' : 'Black'} to move`}>
          <NotebookPen/>
        </button>
        <button aria-label="Flip board" onClick={() => setFlip(!flip)}><ArrowDownUp/></button>
      </div>
      {preview ? <button className="ga-return" onClick={() => show(undefined)}>← Back to game · {preview.title}</button> :
        <div className="ga-row"><span>White’s perspective</span><strong>{evaluation?.evalLabel ?? '—'}</strong></div>}
      {report && report.positions.length > 1 && <GameCharts fitEvaluation analysis={report} currentPly={ply}
        prefix={index => index ? prefix(moves[index - 1]) : 'Start'} onSelectPly={go}/>}
    </section>
    <section className="ga-panel">
      <div className="ga-row"><h2>{game.headers.Event && game.headers.Event !== '?' ? game.headers.Event : 'Game review'} <small>{game.headers.Result}</small></h2></div>
      <Controls {...props} analyze={() => { show(undefined); void review.run(game); }}/>
      {count > 0 && !running && <div className="ga-line">
        <button disabled={props.saving} onClick={() => props.onPositions('all')}>Save qualifying positions to DB</button>
      </div>}
      {phase !== 'idle' && <div role="status" className="ga-status">
        {phase === 'scan' ? '1 / 2 · Evaluating ' + (report?.completedPlies ?? 0) + ' of ' + last + ' plies' :
          phase === 'explain' ? '2 / 2 · Explaining ' + count + ' of ' + flags.length + ' flagged moves' :
          phase === 'stopped' ? 'Analysis stopped' : 'Review complete · ' + flags.length + ' flagged moves'}
        {running && <progress max={1} value={progress}/>}
      </div>}
      <div className="ga-row"><h3>Notation</h3><span>{ply} / {last} plies</span></div>
      <div ref={list} className="ga-moves">
        {moves.map((m, i) => {
          const score = report?.moves[i];
          return <button key={i} style={{ gridColumn: m.color === 'w' ? 1 : 2 }}
            className={score?.classification} aria-current={ply === i + 1 ? 'step' : undefined}
            onClick={() => { go(i + 1); revealBoard(); }}>
            <small>{prefix(m)}</small>
            <b>{m.san}{score?.glyph}<BlunderTags note={score?.blunder} /></b>
            <span>{score?.evalAfterLabel}</span>
          </button>;
        })}
      </div>
    </section>
    <section className="ga-panel ga-insights">
      <div className="ga-tabs" role="group" aria-label="Review view">
        {(['Insights', 'Game Story', 'Story Graph'] as const).map(name =>
          <button key={name} aria-pressed={pane === name} onClick={() => {
            show(undefined);
            setPane(name);
            expand(false);
          }}>{name}</button>)}
      </div>
      {pane !== 'Insights' ? <StoryView game={game} report={report} selectedPly={ply}
        mode={pane === 'Game Story' ? 'story' : 'story-graph'} onJumpToPly={go}
        expanded={expanded} toggleWidth={() => expand(!expanded)} /> : <>
      {!!flags.length && <div className="ga-flags">{flags.map(m =>
        <button key={m.ply} className={m.classification} aria-pressed={ply === m.ply} onClick={() => go(m.ply)}>
          {prefix(moves[m.ply - 1])} {m.playedSan}{m.glyph}
        </button>)}</div>}
      <div key={ply} className="ga-details">
      <div className="ga-row"><h3>Insights</h3>{grade && <strong className={grade.classification}>{prefix(current)} {current.san} · {grade.classification}</strong>}</div>
      {grade ? <>
        <p>White’s evaluation <b>{grade.evalBeforeLabel} → {grade.evalAfterLabel}</b> · Best {grade.bestSan}</p>
        {insights[ply] && <div className="ga-line">
          <button disabled={props.saving} onClick={() => props.onPositions('save')}>Save position</button>
          <button disabled={props.saving || running} onClick={() => props.onPositions('similar')}>Find similar</button>
        </div>}
        {insights[ply] ? <Insights data={insights[ply]} preview={preview}
          show={value => { show(value); revealBoard(); }} reply={moves[ply]} /> :
          flagged(grade) && <p>{running ? 'Comparing candidate lines…' : 'Run analysis again to complete the comparison.'}</p>}
      </> : <p>{!report ? 'Analyze the game to see evaluations and missed motifs.' : !ply ? 'Select a move to inspect its evaluation.' : 'This move has not been evaluated yet.'}</p>}
      </div>
      </>}
    </section>
  </div>;
}
