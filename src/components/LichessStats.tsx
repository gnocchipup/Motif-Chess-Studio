import { useEffect, useRef, useState } from 'react';
import { Download, Link2 } from 'lucide-react';
import { Header } from './ui';
import { PostGameAnalyzer } from '../lib/gameAnalysis';
import { connect, watchConnection, forget, isRemembered, setRemembered, request, type Connection } from '../lib/lichessAuth';
import { exportPath, processGame, speeds, windowKey, type History, type Result } from '../lib/lichessStats';
import './lichess.css';

function Trends({ games }: { games: Result[] }) {
  const [filter, setFilter] = useState('all');
  const scroll = useRef<HTMLDivElement>(null);
  const selected = games.filter(g => filter === 'all' || g.speed === filter);
  const analyzed = selected.filter(g => g.analyzed).sort((a, b) => a.date - b.date);
  const days = new Map<string, { M: number; L: number; count: number }>();
  let M = 0, L = 0, other = 0, total = 0, peak = 1;
  for (const g of analyzed) {
    const key = new Date(g.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    const day = days.get(key) ?? { M: 0, L: 0, count: 0 };
    day.M += g.M;
    day.L += g.L;
    day.count++;
    days.set(key, day);
    peak = Math.max(peak, day.M, day.L);
    M += g.M;
    L += g.L;
    other += g.other;
    total += g.blunders;
  }
  useEffect(() => {
    if (scroll.current) scroll.current.scrollLeft = scroll.current.scrollWidth;
  }, [filter, days.size]);
  return <section className="ls-panel">
    <div className="ls-row">
      <h2>Blunders by day</h2>
      <select aria-label="Time control" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="all">All time controls</option>
        {speeds.map(s => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
      </select>
    </div>
    <div className="ls-metrics">
      <span><strong>{analyzed.length} / {selected.length}</strong>Games analyzed</span>
      <span><strong>{total}</strong>Blunders (??)</span>
      <span className="ls-M"><strong>{M}</strong>M · Missed win</span>
      <span className="ls-L"><strong>{L}</strong>L · Material loss or mate</span>
    </div>
    {days.size ? <div className="ls-scroll" ref={scroll} tabIndex={0} aria-label="Daily blunders, oldest to newest">
      <div className="ls-days">{[...days].map(([date, d]) =>
        <div className="ls-day" key={date}>
          <div className="ls-bars">{(['M', 'L'] as const).map(tag =>
            <span key={tag} className={'ls-' + tag} style={{ height: (100 * d[tag] / peak) + '%' }}>
              <b aria-label={tag + ' ' + d[tag]}>{d[tag]}</b>
            </span>)}</div>
          <span>{date}</span><small>{d.count} {d.count === 1 ? 'game' : 'games'}</small>
        </div>)}</div>
    </div> : <div className="ls-empty">{selected.length ? 'No Lichess computer analysis found for these games.' : 'Pull games to see your daily blunder history.'}</div>}
    <p>Only analyzed games count toward daily totals. A blunder can have both tags. {other} had neither within the 12-ply check.</p>
  </section>;
}

export function LichessStats({ histories, save, busyElsewhere }: {
  histories: History[]; save: (h: History) => Promise<void>; busyElsewhere: boolean;
}) {
  const [auth, setAuth] = useState<Connection | null>(null);
  const [remember, setRemember] = useState(false);
  const [account, setAccount] = useState('');
  const [rated, setRated] = useState(true);
  const [casual, setCasual] = useState(true);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(true);
  const job = useRef<AbortController | null>(null);
  useEffect(() => {
    const unsubscribe = watchConnection(value => {
      job.current?.abort();
      if (value instanceof Error) setStatus(value.message);
      else {
        setAuth(value);
        setRemember(!!value && isRemembered(value));
        if (value) setAccount(value.id);
      }
      setBusy(false);
    });
    return () => { unsubscribe(); job.current?.abort(); };
  }, []);

  const current = auth?.id || account || histories[0]?.account;
  const history = histories.find(h => h.account === current);
  const games = history?.games ?? [];
  function failed(error: unknown) {
    const message = error instanceof Error ? error.message : 'Could not complete the request.';
    if (message.includes('Session expired')) { setAuth(null); setRemember(false); }
    setStatus(message);
  }

  async function pull({ id, token }: Connection) {
    setBusy(true);
    const controller = new AbortController();
    job.current = controller;
    const { signal } = controller;
    const engine = new PostGameAnalyzer();
    signal.addEventListener('abort', () => engine.dispose());
    const known = new Map(games.map(g => [g.id, g]));
    let changed = 0;
    try {
      for (const speed of speeds) {
        setStatus('Fetching ' + speed + ' games…');
        const key = windowKey(speed, rated, casual);
        const since = history?.since?.[key] ?? 0;
        let newest = since;
        const response = await request(exportPath(id, speed, rated, casual, since), {
          signal, headers: { Authorization: 'Bearer ' + token, Accept: 'application/x-ndjson' },
        });
        const rows = (await response.text()).split('\n').filter(line => line.trim());
        for (const [i, row] of rows.entries()) {
          signal.throwIfAborted();
          const label = 'Checking ' + speed + ' · ' + (i + 1) + ' of ' + rows.length;
          setStatus(label);
          const game = JSON.parse(row);
          const result = await processGame(game, id, known, engine, signal,
            (done, total) => setStatus(label + ' · Local depth 20 review · ' + done + '/' + total + ' plies'));
          signal.throwIfAborted();
          if (result) {
            await save({ account: id, games: [result] });
            changed++;
          }
          const completed = known.get(game.id);
          if (completed) newest = Math.max(newest, completed.date);
        }
        // Newest-first exports must finish before advancing, or a stopped pull skips older games.
        signal.throwIfAborted();
        if (newest > since) await save({ account: id, games: [], since: { [key]: newest } });
      }
      setStatus(changed ? 'Done. Added ' + changed + (changed === 1 ? ' game.' : ' games.') : 'No new games found.');
    } catch (error) {
      if (signal.aborted) setStatus('Stopped. Completed games kept.');
      else failed(error);
    } finally {
      engine.dispose();
      job.current = null;
      setBusy(false);
    }
  }

  return <div className="view-content ls-view">
    <Header title="Lichess Stats"
      description="Track your own Lichess blunders across blitz, rapid and classical games." />
    <section className="ls-panel">
      <div className="ls-row">
        <h2>{auth ? '@' + auth.id : 'Lichess account'}</h2>
        <div className="ls-connection">
          <label><input type="checkbox" checked={remember} disabled={busy} onChange={event => {
            const checked = event.target.checked;
            try {
              if (auth) setRemembered(auth, checked);
              setRemember(checked);
              setStatus('');
            } catch {
              setStatus('Could not change storage preferences. Check your browser settings.');
            }
          }} /> Remember this device</label>
          {auth ? <button className="outline-button" disabled={busy} onClick={async () => {
            forget(auth.token);
            setRemember(false);
            setAuth(null);
            setStatus('Disconnected. Saved history stays in this workspace.');
            await request('/api/token', { method: 'DELETE', headers: { Authorization: 'Bearer ' + auth.token } })
              .catch(() => setStatus('Disconnected locally. Revoke access in Lichess settings.'));
          }}>Disconnect</button> :
            <button className="primary-button" disabled={busy} onClick={() => {
              const warning = busyElsewhere ? 'A game or task is in progress and will be interrupted. ' : '';
              if (window.confirm(warning + 'Connecting to Lichess leaves this page and discards unsaved work. Motif will request puzzle access to load your puzzles and submit unrated results. Continue?')) {
                void connect(remember).catch(failed);
              }
            }}><Link2 size={16}/>Connect Lichess</button>}
        </div>
      </div>
      {remember && <p>This browser will keep your Lichess connection across visits. Use this only on a private device.</p>}
      <p>Pull up to 100 games per time control. Saved games are skipped. Games without Lichess analysis get a local Stockfish review at depth 20. This can take hours. Keep this screen open or stop and resume later.</p>
      <div className="ls-row">
        <label><input type="checkbox" checked={rated} disabled={busy} onChange={e => setRated(e.target.checked)}/> Rated</label>
        <label><input type="checkbox" checked={casual} disabled={busy} onChange={e => setCasual(e.target.checked)}/> Casual</label>
        {busy && job.current ? <button className="outline-button" onClick={() => job.current?.abort()}>Stop</button> :
          <button className="primary-button" disabled={!auth || busy || (!rated && !casual)} onClick={() => auth && void pull(auth)}><Download size={16}/>Pull games</button>}
      </div>
      <p role="status">{status}</p>
    </section>
    {!auth && current && <label>Saved history <select aria-label="Saved account" value={current} onChange={e => setAccount(e.target.value)}>
      {histories.map(h => <option key={h.account} value={h.account}>@{h.account}</option>)}
    </select></label>}
    <Trends games={games}/>
  </div>;
}
