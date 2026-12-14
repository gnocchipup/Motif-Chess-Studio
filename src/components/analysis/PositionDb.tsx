import { useEffect, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, NotebookPen } from 'lucide-react';
import { Header } from '../ui';
import ChessBoard from '../ChessBoard';
import type { ExerciseSqliteStore } from '../../lib/analysis/exerciseDb';
import { PAGE_SIZE, DEFAULT_EXERCISE_FILTER, MAIN_MOTIF_COUNT_TICKS, EMERGENT_MOTIF_COUNT_TICKS, PIECE_KEYS, SORT_LABELS } from '../../lib/analysis/positionFilters';
import type { ExerciseFilter, ExerciseRecord, MinerOptions } from '../../lib/analysis/exercises';
import { downloadFile } from '../../lib/pgn';
import type { Positions } from './usePositions';
import './positions.css';

const levels = ['inaccuracy', 'mistake', 'blunder'];
function Miner({ state: s, busy }: { state: Positions; busy: boolean }) {
  const { options: o, configure } = s;
  return <>
    <p>Paste games or choose a PGN file. Lichess eval tags speed up selection. Stockfish checks each candidate before saving.</p>
    <fieldset disabled={s.busy}>
      <input type="file" accept=".pgn,.txt" aria-label="Upload games" onChange={async e => {
        const file = e.target.files?.[0];
        if (file) try { s.setRaw(await file.text()); } catch (error) { s.report(String(error)); }
      }}/>
      <textarea aria-label="Games to harvest" value={s.raw} onChange={e => s.setRaw(e.target.value)} placeholder="Paste one or more games here"/>
      <div className="ga-controls">
        <label>Minimum mover eval<input type="number" step=".25" value={o.minMoverEval} onChange={e => configure({ ...o, minMoverEval: +e.target.value })}/></label>
        <label>Minimum swing<input type="number" min="0" step=".25" value={o.minEvalSwing} onChange={e => configure({ ...o, minEvalSwing: Math.max(0, +e.target.value) })}/></label>
        <label>Minimum error<select value={o.minClassification} onChange={e => configure({ ...o, minClassification: e.target.value as MinerOptions['minClassification'] })}>{levels.map(l => <option key={l}>{l}</option>)}</select></label>
        {(['depth','pvLength'] as const).map(k => <label key={k}>{k === 'depth' ? 'Depth' : 'Line length in plies'}
          <select value={o[k]} onChange={e => configure({ ...o, [k]: +e.target.value })}>
            {(k === 'depth' ? [8,12,14,16,18,20] : [4,8,12,16]).map(n => <option key={n}>{n}</option>)}
          </select></label>)}
      </div>
      <label><input type="checkbox" checked={o.fallbackEngineScan} onChange={e => configure({ ...o, fallbackEngineScan: e.target.checked })}/> Scan missing evaluations with Stockfish (slower)</label>
    </fieldset>
    <p>Leaving this page stops the harvest. Completed positions are kept. Reimporting skips saved positions.</p>
    {s.mining ? <button className="outline-button" onClick={s.stop}>Stop harvest</button> :
      <button className="primary-button" disabled={busy || s.busy || !s.raw.trim()} onClick={s.mine}>Start harvest</button>}
    {busy && <p>Finish the active game or engine job first.</p>}
  </>;
}

export function PositionStorage({ state: s, busy }: { state: Positions; busy: boolean }) {
  const { db, summary: { total }, report } = s;
  return <section className="ga pd pd-storage">
    <h2>Position Motif DB</h2>
    {s.status && <p role="status">{s.status}</p>}
    {s.ready ? <>
      <details className="ga-panel">
        <summary>Harvest PGN</summary>
        <Miner state={s} busy={busy}/>
      </details>
      <details className="ga-panel">
        <summary>Manage database</summary>
        <h3>{total} {total === 1 ? 'position' : 'positions'}</h3>
        <p>Saved in this browser, separately from Studio backups. Export a SQLite copy before clearing browser data.</p>
        <button className="outline-button" disabled={s.busy} onClick={() => {
          void db.call('exportSqliteBytes').then(bytes => downloadFile(bytes.buffer as ArrayBuffer, 'motif-positions.sqlite', 'application/x-sqlite3'))
            .catch(e => report(String(e)));
        }}>Export SQLite</button>
        {['Merge','Replace'].map(action => <p key={action}><label>{action} from SQLite <input type="file" accept=".sqlite,.db,.sqlite3" disabled={s.busy} onChange={e => {
          const file = e.target.files?.[0]; e.target.value = '';
          if (!file || (action === 'Replace' && total && !confirm('Replace all saved positions with this database?'))) return;
          s.report('Reading ' + file.name + '…');
          void s.update(async () => {
            const bytes = await file.arrayBuffer();
            const result = action === 'Merge' ? await db.call('appendSqliteFile', bytes) : await db.call('loadSqliteFile', bytes, file.name);
            s.change(DEFAULT_EXERCISE_FILTER);
            return result.total + (result.total === 1 ? ' position' : ' positions') + ' in database.';
          }).catch(() => {});
        }}/></label></p>)}
      </details>
    </> : !s.status && <p>Opening position database…</p>}
  </section>;
}

function Filters({ state: s }: { state: Positions }) {
  const { filter: f, summary: { choices } } = s;
  const patch = (change: Partial<ExerciseFilter>) => s.change({ ...f, ...change });
  return <section className="ga-panel">
    <div className="ga-row"><h3>Filters</h3><button onClick={() => s.change(DEFAULT_EXERCISE_FILTER)}>Reset</button></div>
    <input type="search" aria-label="Search games" placeholder="Player, opening or best move" value={f.searchQuery} onChange={e => patch({ searchQuery: e.target.value })}/>
    <div className="pd-fields">
      <label>To move<select value={f.mover} onChange={e => patch({ mover: e.target.value as ExerciseFilter['mover'] })}>
        <option value="any">Either</option><option value="w">White</option><option value="b">Black</option></select></label>
      <label>Error<select value={f.classification} onChange={e => patch({ classification: e.target.value as ExerciseFilter['classification'] })}>
        {['any', ...levels].map(l => <option key={l}>{l}</option>)}</select></label>
      {(['minEval','maxEval','minMaterialDiff','maxMaterialDiff'] as const).map((key,i) =>
        <label key={key}>{['Min eval','Max eval','Min material ±','Max material ±'][i]}
          <input type="number" step={i < 2 ? .25 : 1} value={f[key] ?? ''} onChange={e => patch({ [key]: e.target.value === '' ? null : +e.target.value })}/></label>)}
    </div>
    <details><summary>Piece counts</summary>
      {(['mover','opp'] as const).map(side => <div key={side}><p>{side === 'mover' ? 'Mover' : 'Opponent'} · min / max</p>
        {PIECE_KEYS.map(key => <div className="pd-count" key={key}>{key}
          {(['min','max'] as const).map(bound => <input key={bound} aria-label={[side,key,bound].join(' ')} type="number" min="0"
            value={f.pieceCounts[key][side][bound] ?? ''} onChange={e => patch({ pieceCounts: { ...f.pieceCounts,
              [key]: { ...f.pieceCounts[key], [side]: { ...f.pieceCounts[key][side], [bound]: e.target.value === '' ? null : +e.target.value } } } })}/>)}
        </div>)}</div>)}
    </details>
    <details><summary>Motif counts</summary>
      {(['mainMotifCounts', 'emergentMotifCounts'] as const).map(key => {
        const main = key === 'mainMotifCounts';
        const ticks = main ? MAIN_MOTIF_COUNT_TICKS : EMERGENT_MOTIF_COUNT_TICKS;
        return <div key={key} className="ga-line">{main ? 'Primary' : 'Emergent'}
          {ticks.map(n => <button key={n} aria-pressed={f[key].includes(n)}
            onClick={() => patch({ [key]: f[key].includes(n) ? f[key].filter(v => v !== n) : [...f[key], n] })}>
            {n}{n === ticks[0] && '+'}</button>)}
        </div>;
      })}
    </details>
    <h3>Motifs</h3>
    <select aria-label="Add primary motif" value="" onChange={e => {
      const option = choices.find(m => m.id === e.target.value);
      if (option) patch({ selectedMotifs: [...f.selectedMotifs, { ...option, active: true, role: 'primary' }] });
    }}><option value="">Add primary motif…</option>{choices.filter(m => !f.selectedMotifs.some(x => x.id === m.id && x.role !== 'emergent'))
      .map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</select>
    {f.selectedMotifs.map((m,i) => <label className="pd-choice" key={i}><input type="checkbox" checked={m.active}
      onChange={() => patch({ selectedMotifs: f.selectedMotifs.map(x => x === m ? { ...x, active: !x.active } : x) })}/>
      {m.label}{m.role === 'emergent' && ' (optional)'}</label>)}
    <select aria-label="Match motifs" value={f.motifMatchMode} onChange={e => patch({ motifMatchMode: e.target.value as 'all'|'any' })}>
      <option value="all">Match all primary motifs</option><option value="any">Match any primary motif</option>
    </select>
  </section>;
}

function Position({ row, study, state }: { row: ExerciseRecord; study: (fen: string) => void; state: Positions }) {
  const [shown, reveal] = useState(false);
  const setup = new Chess(row.fen);
  return <>
    <section className="pd-board">
      <div className="ga-row"><h3>{row.mover === 'w' ? 'White' : 'Black'} to move</h3><span>Move {row.moveNumber}</span></div>
      <ChessBoard position={setup} orientation={row.mover} humanColor={row.mover} canMove={false} onMove={() => {}}/>
    </section>
    <aside className="ga-panel pd-details">
      <h3>Solution</h3>
      <div className="ga-line">
        <button className="primary-button" onClick={() => study(row.fen)}><NotebookPen size={15}/> Practice in Study</button>
        <button onClick={() => reveal(!shown)}>{shown ? 'Hide solution' : 'Reveal solution'}</button>
      </div>
      <div>
        {shown && <div>
          <h3>{row.bestPvSan}</h3>
          <p>Played {row.playedMoveSan} · {row.classification} · {row.evalMate ? (row.evalMate > 0 ? '+M' : '−M') + Math.abs(row.evalMate) : row.evalPawns.toFixed(2)} → {row.evalAfterPawns.toFixed(2)} · {row.winDrop.toFixed(1)}% win chance lost</p>
          {([['Primary',row.motifs],['Emergent',row.emergentMotifs],['Punishment',row.punishmentMotifs]] as const).map(([label, motifs]) =>
            motifs?.length ? <div key={label}><strong>{label}</strong>{motifs.map(m => <p key={m.id}><b>{m.label}</b> {m.evidence?.detail}</p>)}</div> : null)}
          {row.materialLoss && <p>Material lost · {{ p: 'pawn', r: 'rook', b: 'bishop', n: 'knight', q: 'queen', k: 'king' }[row.materialLoss.piece]} on {row.materialLoss.square}</p>}
          {row.analysis && <p>Depth {row.analysis.depth} · {row.analysis.pvLength} plies · {row.analysis.basis} motifs</p>}
        </div>}
        <p>{row.white} vs {row.black} · {row.opening || row.event}</p>
        <p><code>{row.fen}</code></p>
      </div>
      <div className="ga-line">
        <button onClick={async () => { try { await navigator.clipboard.writeText(row.fen); state.report('FEN copied.'); } catch { state.report(row.fen); } }}>Copy FEN</button>
        <button onClick={() => downloadFile(setup.pgn(), 'position.pgn', 'application/x-chess-pgn')}>Setup PGN</button>
        <button disabled={state.busy} onClick={() => {
          if (row.id && confirm('Remove this position from the database?')) {
            void state.update(async () => {
              await state.db.call('deleteExercise', row.id!);
              return 'Position removed.';
            }).catch(() => {});
          }
        }}>Remove</button>
      </div>
    </aside>
  </>;
}

export default function PositionDb({ state: s, study }: { state: Positions; study: (fen: string) => void }) {
  const { ready, db, summary, filter, index, select, report } = s;
  const { total } = summary;
  const [page, setPage] = useState<ReturnType<ExerciseSqliteStore['page']>>();
  const [detail, setDetail] = useState<ExerciseRecord>();
  const offset = Math.floor(index / PAGE_SIZE) * PAGE_SIZE;
  useEffect(() => {
    let cancelled = false;
    setPage(undefined);
    if (!ready) return;
    const timer = setTimeout(() => {
      db.call('page', filter, offset).then(result => {
        if (cancelled) return;
        setPage(result);
        select(previous => Math.min(previous, Math.max(0, result.count - 1)));
      }).catch(e => { if (!cancelled) report(String(e)); });
    }, filter.searchQuery ? 180 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [ready, db, summary, filter, offset, report, select]);

  const { rows = [], count = 0, start = 0, hints = [] } = page?.start === offset ? page : {};
  const i = Math.min(index, Math.max(0, count - 1));
  const id = rows[i - start]?.id;
  const selectedGame = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const game = selectedGame.current;
    const list = game?.parentElement;
    if (!game || !list) return;
    const top = game.offsetTop;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (top + game.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = top + game.offsetHeight - list.clientHeight;
    }
  }, [id]);
  useEffect(() => {
    let cancelled = false;
    setDetail(undefined);
    if (id) db.call('getExercise', id).then(result => {
      if (!cancelled) setDetail(result);
    }).catch(e => { if (!cancelled) report(String(e)); });
    return () => { cancelled = true; };
  }, [db, id, summary, report]);
  const row = detail?.id === id ? detail : undefined;
  if (!ready) return <><Header title="Position Motif DB"/><p>{s.status || 'Opening position database…'}</p></>;
  return <div className="ga pd">
    <Header title="Position Motif DB"/>
    {s.status && <p role="status">{s.status}</p>}
    <div className="pd-grid">
      <Filters state={s}/>
      {row && <Position key={row.id} row={row} study={study} state={s}/>}
      <section className="ga-panel pd-results">
        <div className="ga-row"><h3>{page ? count : '…'} {count === 1 ? 'match' : 'matches'}</h3>
          <button disabled={!count} onClick={() => {
            void db.call('exportFens', filter).then(blob => downloadFile(blob, 'positions.fen', 'text/plain')).catch(e => report(String(e)));
          }}>Export .fen</button></div>
        <div className="pd-sort"><select aria-label="Sort positions" value={filter.sort} onChange={e => s.change({ ...filter, sort: e.target.value as ExerciseFilter['sort'] })}>
          {Object.entries(SORT_LABELS).map(([key,label]) => <option key={key} value={key}>{label}</option>)}</select>
        {filter.sort === 'random' && <button onClick={() => s.change({ ...filter, shuffleSeed: filter.shuffleSeed + 1 })}>Shuffle</button>}</div>
        {page && !count && <><p>{total ? 'No matches. Try fewer motifs or wider ranges.' : 'Open Data & storage to harvest PGN games or import a SQLite database.'}</p>
          {hints.map(h => <button key={h.label} onClick={() => s.change({ ...filter, motifMatchMode: h.mode,
            selectedMotifs: filter.selectedMotifs.map(m => ({ ...m, active: m.role === 'emergent' || h.activeIds.includes(m.id) })) })}>{h.label} ({h.count})</button>)}</>}
        {!!count && <div className="ga-row">
          <button aria-label="Previous position" disabled={!i} onClick={() => select(i-1)}><ChevronLeft/></button>
          <span>{i+1} / {count}</span>
          <button aria-label="Next position" disabled={i+1 === count} onClick={() => select(i+1)}><ChevronRight/></button>
        </div>}
        <div className="pd-list">
          {rows.map((r,n) => <button className="pd-game" key={r.id} ref={start+n === i ? selectedGame : null} aria-pressed={start+n === i} onClick={() => select(start+n)}>
            <span title={r.white + ' vs ' + r.black}>{r.white} vs {r.black}</span>
            <small>{r.moveNumber}{r.mover === 'w' ? '.' : '…'} · {r.classification}</small>
          </button>)}
        </div>
        {count > PAGE_SIZE && <form className="pd-pages" key={start} onSubmit={e => {
          e.preventDefault();
          const target = Number(new FormData(e.currentTarget).get('page'));
          select((target - 1) * PAGE_SIZE);
        }}>
          <button type="button" aria-label="Previous page" title="Previous page" disabled={!start} onClick={() => select(start-PAGE_SIZE)}><ChevronsLeft size={18}/></button>
          <label>Page {1 + start / PAGE_SIZE} of {Math.ceil(count / PAGE_SIZE)}
            <input name="page" aria-label="Go to page" type="number" required min={1}
              max={Math.ceil(count / PAGE_SIZE)} defaultValue={1 + start / PAGE_SIZE}/>
          </label>
          <button type="submit">Go</button>
          <button type="button" aria-label="Next page" title="Next page" disabled={start+PAGE_SIZE >= count} onClick={() => select(start+PAGE_SIZE)}><ChevronsRight size={18}/></button>
        </form>}
      </section>
    </div>
  </div>;
}
