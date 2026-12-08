/**
 * Hidden mass bot builder (Lichess only, v2).
 *
 * A spreadsheet of bots: a DEFAULTS row sets the play-style numbers, filters and book config, and each player row
 * overrides any cell (a blank cell inherits the default). Press Start to fetch, fit and save one bot at a time.
 * Opened from the Bot library (the mass-create icon). The companion Mass edit view retunes existing bots.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Info, Play, Plus, Square as StopIcon, Trash2 } from 'lucide-react';
import { PostGameAnalyzer } from '../lib/gameAnalysis';
import { fitV2Model, layoutOfModel, sampleV2Positions } from '../lib/modelV2/fit';
import { V2_CFG_ALL } from '../lib/modelV2/layout';
import { analysePosition, trajectoryDepthsFor, type Analyser } from '../lib/modelV2/pipeline';
import { toModelLine } from '../lib/modelV2/play';
import type { V2Model } from '../lib/modelV2/persisted';
import type { V2Analyzed } from '../lib/modelV2/types';
import { fetchLichessGames, parsePgnCollection, type SampleSelector } from '../lib/pgn';
import { createBook } from '../lib/polyglot';
import { normalizeBot, saveBook, saveBot } from '../lib/storage';
import { DEFAULT_TUNING, type BookRecord, type BotProfile } from '../lib/types';
import { yieldToUi } from '../lib/yield';
import { Header } from './ui';

const MODEL_DEPTH = 12;
const MODEL_LINES = 10;
const MODEL_DISCOVER = 4;
const SPEED_OPTIONS = ['bullet', 'blitz', 'rapid', 'classical'] as const;

type RatedOpt = 'all' | 'rated' | 'casual';
type Config = {
  rated: RatedOpt; speeds: string; sampleTarget: boolean; bookTarget: boolean;
  bookMinCount: number; bookMaxPly: number;
  randomness: number; modelFloor: number; modelLeak: number; modelBlunderLevel: number; modelRepeatPenalty: number;
  modelMaterialFloor: number; modelMaterialGate4: number; modelMaterialGate8: number; modelMaterialGate12: number;
  modelWinSeen4: number; modelWinSeen8: number; modelWinSeen12: number;
};
type Overrides = Partial<Record<keyof Config, string>>;
type Row = { id: string; name: string; username: string; o: Overrides };
/**
 * A row's progress. While running, `text` is a **fixed** word (Fetching / Analysing / Fitting / Book) and the
 * count lives in the bar, so a changing number can never push the columns around; `progress` is the 0..1
 * fraction, and its absence means "no measurable fraction" (the bar animates instead). Once the row is done or
 * failed, `text` is the result or the error and `detail` carries anything longer for the tooltip.
 */
type Status = { kind: 'idle' | 'running' | 'done' | 'error'; text: string; progress?: number; detail?: string };
type Props = {
  engineReady: boolean;
  notify: (message: string, error?: boolean) => void;
  onBusy?: (busy: boolean) => void;
  onWorkspaceChanged: (bot: BotProfile, book?: BookRecord) => void;
  onClose?: () => void;
};

const DEFAULTS: Config = {
  rated: 'all', speeds: 'blitz rapid', sampleTarget: true, bookTarget: true, bookMinCount: 2, bookMaxPly: 22,
  randomness: 55, modelFloor: 20, modelLeak: 0, modelBlunderLevel: 0, modelRepeatPenalty: 20, modelMaterialFloor: 0,
  modelMaterialGate4: 100, modelMaterialGate8: 80, modelMaterialGate12: 60,
  modelWinSeen4: 100, modelWinSeen8: 95, modelWinSeen12: 90,
};

const NUMERIC: (keyof Config)[] = [
  'bookMinCount', 'bookMaxPly', 'randomness', 'modelFloor', 'modelLeak', 'modelBlunderLevel',
  'modelRepeatPenalty', 'modelMaterialFloor', 'modelMaterialGate4', 'modelMaterialGate8', 'modelMaterialGate12',
  'modelWinSeen4', 'modelWinSeen8', 'modelWinSeen12',
];

function resolveConfig(defaults: Config, o: Overrides): Config {
  const out: Config = { ...defaults };
  const numeric = out as unknown as Record<string, number>;
  for (const key of NUMERIC) {
    const raw = o[key];
    if (raw === undefined || raw.trim() === '') continue;
    const value = Number(raw);
    if (Number.isFinite(value)) numeric[key] = value;
  }
  if (o.rated === 'all' || o.rated === 'rated' || o.rated === 'casual') out.rated = o.rated;
  if (o.speeds !== undefined && o.speeds.trim() !== '') out.speeds = o.speeds;
  if (o.sampleTarget === 'on' || o.sampleTarget === 'off') out.sampleTarget = o.sampleTarget === 'on';
  if (o.bookTarget === 'on' || o.bookTarget === 'off') out.bookTarget = o.bookTarget === 'on';
  return out;
}

const parseSpeeds = (text: string): string[] => {
  const wanted = text.toLowerCase().split(/[\s,]+/).filter(Boolean);
  const picked = SPEED_OPTIONS.filter((speed) => wanted.includes(speed));
  return picked.length ? [...picked] : ['blitz', 'rapid'];
};
const toggleSpeed = (text: string, speed: string, on: boolean): string => {
  const set = new Set(parseSpeeds(text));
  if (on) set.add(speed); else set.delete(speed);
  return SPEED_OPTIONS.filter((option) => set.has(option)).join(' ');
};
const tick = () => yieldToUi();
const newRow = (): Row => ({ id: crypto.randomUUID(), name: '', username: '', o: {} });

const NAME_VOWELS = 'aeiou';
const NAME_CONSONANTS = 'bcdfghjklmnpqrstvwxyz';
const NAME_DIGITS = '0123456789';
const pickChar = (pool: string) => pool[Math.floor(Math.random() * pool.length)];

/** Scramble a handle into a lookalike bot name: vowel→vowel, consonant→consonant, digit→digit, case kept. */
function scrambleName(name: string): string {
  let out = '';
  for (const ch of name) {
    const lower = ch.toLowerCase();
    const upper = ch !== lower;
    if (NAME_VOWELS.includes(lower)) {
      const r = pickChar(NAME_VOWELS);
      out += upper ? r.toUpperCase() : r;
    } else if (NAME_CONSONANTS.includes(lower)) {
      const r = pickChar(NAME_CONSONANTS);
      out += upper ? r.toUpperCase() : r;
    } else if (NAME_DIGITS.includes(ch)) {
      out += pickChar(NAME_DIGITS);
    } else {
      out += ch;
    }
  }
  return out;
}

function blankBot(name: string): BotProfile {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(), name, description: '', createdAt: now, updatedAt: now,
    source: '', gamesAnalyzed: 0, samplesAnalyzed: 0, motifWeights: {}, motifStats: {}, bookId: null,
    tuning: { ...DEFAULT_TUNING, policy: 'v2' }, rating: 1500, games_played: 0,
  };
}

function motifWeightsFrom(model: V2Model): Record<string, number> {
  const layout = layoutOfModel(model);
  const weights: Record<string, number> = {};
  model.motifIds.forEach((id, index) => {
    const after = model.w[layout.offA + index] ?? 0;
    const end = model.w[layout.offB + index] ?? 0;
    weights[id] = Math.max(0, (after + end) / 2);
  });
  return weights;
}

function browserAnalyser(analyzer: PostGameAnalyzer, maxTimeMs = 10000): Analyser {
  return {
    analyse: async (fen, options) => {
      const result = await analyzer.evaluateMultipvFull(fen, options.depth, options.multipv, maxTimeMs, {
        wantPv: options.wantPv,
        ...(options.trajDepths?.length ? { trajDepths: options.trajDepths } : {}),
        ...(options.searchmoves?.length ? { searchmoves: options.searchmoves } : {}),
      });
      const turn = fen.split(' ')[1] === 'b' ? 'b' : 'w';
      return result.lines.map((line) => toModelLine({
        uci: line.uci, rank: 0, whiteCp: line.whiteCp, whiteMate: line.whiteMate,
        pv: line.pv ?? [line.uci], ...(line.sh ? { sh: line.sh } : {}),
      }, turn, options.depth));
    },
  };
}

const th: CSSProperties = { textAlign: 'left', padding: '5px 6px', fontWeight: 500, whiteSpace: 'nowrap', borderBottom: '1px solid rgba(255,255,255,0.14)' };
const td: CSSProperties = { padding: '3px 5px', verticalAlign: 'middle' };
const cell: CSSProperties = { width: 46, padding: '2px 4px', background: 'rgba(0,0,0,0.22)', color: 'inherit', border: '1px solid rgba(255,255,255,0.16)', borderRadius: 4 };
const bandWrap: CSSProperties = { display: 'inline-flex', gap: 2 };

export default function MassBuilder({ engineReady, notify, onBusy, onWorkspaceChanged, onClose }: Props) {
  const [defaults, setDefaults] = useState<Config>(DEFAULTS);
  const [rows, setRows] = useState<Row[]>(() => Array.from({ length: 6 }, () => newRow()));
  const [statuses, setStatuses] = useState<Record<string, Status>>({});
  const [running, setRunning] = useState(false);
  const [positions, setPositions] = useState(50);
  const [skipMoves, setSkipMoves] = useState(12);
  const [gamesLimit, setGamesLimit] = useState(120);
  const [saved, setSaved] = useState(0);
  const runRef = useRef(false);
  /** The download in flight, so Stop aborts the stream instead of waiting for the last game. */
  const abortRef = useRef<AbortController | null>(null);
  const [backgroundTab, setBackgroundTab] = useState(() => typeof document !== 'undefined' && document.visibilityState === 'hidden');

  useEffect(() => {
    const watch = () => setBackgroundTab(document.visibilityState === 'hidden');
    watch();
    document.addEventListener('visibilitychange', watch);
    return () => document.removeEventListener('visibilitychange', watch);
  }, []);

  const setStatus = (id: string, kind: Status['kind'], text: string, progress?: number, detail?: string) => setStatuses((cur) => ({
    ...cur,
    [id]: { kind, text, ...(progress === undefined ? {} : { progress }), ...(detail ? { detail } : {}) },
  }));
  const patchDefault = (patch: Partial<Config>) => setDefaults((cur) => ({ ...cur, ...patch }));
  const patchRow = (id: string, patch: Partial<Row>) => setRows((cur) => cur.map((row) => row.id === id ? { ...row, ...patch } : row));
  const patchOverride = (id: string, key: keyof Config, value: string) => setRows((cur) => cur.map((row) => row.id === id ? { ...row, o: { ...row.o, [key]: value } } : row));
  const addRow = () => setRows((cur) => (cur.length >= 20 ? cur : [...cur, newRow()]));
  const removeRow = (id: string) => setRows((cur) => cur.filter((row) => row.id !== id));

  const numDefault = (key: keyof Config) => (
    <input type="number" style={cell} value={defaults[key] as number} onChange={(event) => patchDefault({ [key]: Number(event.target.value) } as Partial<Config>)} />
  );
  const numOverride = (row: Row, key: keyof Config) => (
    <input type="number" style={cell} value={row.o[key] ?? ''} placeholder={String(defaults[key])} onChange={(event) => patchOverride(row.id, key, event.target.value)} />
  );
  const bands = (which: 'mat' | 'win', row?: Row) => {
    const keys: (keyof Config)[] = which === 'mat'
      ? ['modelMaterialGate4', 'modelMaterialGate8', 'modelMaterialGate12']
      : ['modelWinSeen4', 'modelWinSeen8', 'modelWinSeen12'];
    return <span style={bandWrap}>{keys.map((key) => <span key={key}>{row ? numOverride(row, key) : numDefault(key)}</span>)}</span>;
  };

  async function start() {
    const targets = rows.filter((row) => row.username.trim());
    if (!targets.length) return notify('Add at least one Lichess username.', true);
    if (!engineReady) return notify('Start Stockfish first: the model is fitted on its ranked lines.', true);
    runRef.current = true; setRunning(true); onBusy?.(true); setSaved(0);
    const analyzer = new PostGameAnalyzer();
    const analyser = browserAnalyser(analyzer);
    try {
      for (const row of targets) {
        if (!runRef.current) break;
        const cfg = resolveConfig(defaults, row.o);
        const handle = row.username.trim();
        const name = row.name.trim() || scrambleName(handle);
        try {
          setStatus(row.id, 'running', 'Fetching');
          // Lichess streams about 25 games a second, so a big pull reports its progress instead of freezing.
          const abort = new AbortController();
          abortRef.current = abort;
          const text = await fetchLichessGames(handle, cfg.rated, parseSpeeds(cfg.speeds), gamesLimit, {
            signal: abort.signal,
            // The bar counts games against the number asked for; the label never changes width.
            onProgress: (games) => setStatus(row.id, 'running', 'Fetching', games / Math.max(1, gamesLimit), `${games} of ${gamesLimit} games`),
            onWait: (attempt, waitMs) => setStatus(row.id, 'running', 'Rate limit', undefined, `Lichess asked us to wait ${Math.round(waitMs / 1000)}s (retry ${attempt})`),
          });
          abortRef.current = null;
          if (!runRef.current) throw new Error('Stopped.');
          const { games } = await parsePgnCollection(text);
          const selector: SampleSelector = cfg.sampleTarget ? { mode: 'player', name: handle } : { mode: 'all' };
          const { samples, matchingGames } = sampleV2Positions(games, selector, { count: positions, skipMoves, seed: 7 });
          if (!samples.length) throw new Error('No matching positions: check the username or lower SKIP MOVES.');
          const analysed: V2Analyzed[] = [];
          for (let index = 0; index < samples.length; index++) {
            if (!runRef.current) throw new Error('Stopped.');
            setStatus(row.id, 'running', 'Analysing', (index + 1) / samples.length, `position ${index + 1} of ${samples.length}`);
            analysed.push(await analysePosition(samples[index], analyser, {
              depth: MODEL_DEPTH, multipv: MODEL_LINES, trajDepths: trajectoryDepthsFor(MODEL_DEPTH), needB: true, discover: MODEL_DISCOVER,
            }));
            await tick();
          }
          setStatus(row.id, 'running', 'Fitting');
          const fitted = await fitV2Model(analysed, {
            cfg: V2_CFG_ALL, depth: MODEL_DEPTH, multipv: MODEL_LINES, discover: MODEL_DISCOVER, skipMoves, tuneMotifLambda: true, randomness: cfg.randomness,
          });
          setStatus(row.id, 'running', 'Book');
          let book: BookRecord | undefined;
          try {
            book = createBook(games, `${name} · opening`, cfg.bookMaxPly, cfg.bookTarget ? selector : null, cfg.bookMinCount);
            await saveBook(book);
          } catch { book = undefined; }
          const bot = normalizeBot({
            ...blankBot(name), modelV2: fitted, gamesAnalyzed: matchingGames, samplesAnalyzed: analysed.length,
            source: `Lichess / ${handle} · model v2`, motifWeights: motifWeightsFrom(fitted),
            description: `BinProp model v2 · ${(fitted.report.holdoutAgreement * 100).toFixed(0)}% held-out agreement`,
            bookId: book?.id ?? null,
            tuning: {
              ...DEFAULT_TUNING, policy: 'v2', randomness: cfg.randomness, modelFloor: cfg.modelFloor, modelLeak: cfg.modelLeak,
              modelBlunderLevel: cfg.modelBlunderLevel, modelRepeatPenalty: cfg.modelRepeatPenalty,
              modelMaterialFloor: cfg.modelMaterialFloor, modelMaterialGate4: cfg.modelMaterialGate4, modelMaterialGate8: cfg.modelMaterialGate8, modelMaterialGate12: cfg.modelMaterialGate12,
              modelWinSeen4: cfg.modelWinSeen4, modelWinSeen8: cfg.modelWinSeen8, modelWinSeen12: cfg.modelWinSeen12,
            },
          });
          await saveBot(bot);
          onWorkspaceChanged(bot, book);
          setSaved((count) => count + 1);
          setStatus(row.id, 'done', `${(fitted.report.holdoutAgreement * 100).toFixed(0)}% ✓`);
        } catch (error) {
          setStatus(row.id, 'error', error instanceof Error ? error.message : 'Failed');
        }
      }
    } finally {
      analyzer.dispose(); runRef.current = false; abortRef.current = null; setRunning(false); onBusy?.(false);
    }
  }
  function stop() { runRef.current = false; abortRef.current?.abort(); }

  return (
    <div className="view-content" style={{ padding: 20, maxWidth: 1820, margin: '0 auto' }}>
      <Header
        eyebrow="MASS BUILDER · HIDDEN"
        title={<>Build a <em>batch</em> of v2 bots.</>}
        description="Lichess only. One row per bot; leave a cell blank to inherit the DEFAULTS row. Start builds them one at a time."
        action={onClose ? <button type="button" className="small-action" onClick={onClose}><span>Library</span></button> : undefined}
      />
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end', margin: '10px 0 14px' }}>
        <label className="mini-field">POSITIONS/BOT <input type="number" min={10} max={400} value={positions} onChange={(event) => setPositions(Math.max(10, Math.min(400, Number(event.target.value) || 50)))} /></label>
        <label className="mini-field">SKIP MOVES <input type="number" min={0} max={30} value={skipMoves} onChange={(event) => setSkipMoves(Math.max(0, Math.min(30, Number(event.target.value) || 0)))} /></label>
        <label className="mini-field">GAMES TO FETCH <input type="number" min={1} max={1000} value={gamesLimit} onChange={(event) => setGamesLimit(Math.max(1, Math.min(1000, Number(event.target.value) || 120)))} /></label>
        {running
          ? <button type="button" className="secondary-button" onClick={stop}><StopIcon size={16} /> Stop</button>
          : <button type="button" className="primary-button" onClick={() => void start()} disabled={!engineReady}><Play size={16} /> Start</button>}
        <button type="button" className="small-action" onClick={addRow} disabled={running || rows.length >= 20}><Plus size={15} /><span>Add row</span></button>
        <span style={{ marginLeft: 'auto', fontSize: 12, opacity: 0.7 }}>{saved} saved · {rows.filter((row) => row.username.trim()).length} to build</span>
      </div>
      {backgroundTab && (
        <p className="mass-note" role="status">
          <Info size={13} /> This tab is in the background. The browser slows timers down here (and may freeze the page), so the gap between downloads and the engine's own time limits stretch — and nothing is redrawn until you come back. The run itself keeps going.
        </p>
      )}
      {!engineReady && <p className="field-caption">Start Stockfish first.</p>}
      <div style={{ overflowX: 'auto', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 8 }}>
        <table style={{ borderCollapse: 'collapse', fontSize: 12, minWidth: 1560 }}>
          <thead>
            <tr style={{ background: 'rgba(255,255,255,0.04)' }}>
              {['#', 'BOT NAME', 'LICHESS', 'RATED', 'SPEEDS', 'SAMPLE', 'BOOK', 'MIN', 'PLY', 'TEMP', 'FLOOR', 'LEAK', 'BLIND', 'REP', 'MATFLR', 'ERR 4/8/12', 'WIN 4/8/12', 'STATUS', ''].map((head, index) => <th key={head + index} style={th}>{head}</th>)}
            </tr>
          </thead>
          <tbody>
            <tr style={{ background: 'rgba(120,180,255,0.07)' }}>
              <td style={td}>D</td>
              <td style={td} colSpan={2}><em>Defaults — a blank cell in a player row inherits these</em></td>
              <td style={td}><select value={defaults.rated} onChange={(event) => patchDefault({ rated: event.target.value as RatedOpt })}><option value="all">all</option><option value="rated">rated</option><option value="casual">casual</option></select></td>
              <td style={td}>{SPEED_OPTIONS.map((speed) => <label key={speed} style={{ marginRight: 5, whiteSpace: 'nowrap' }}><input type="checkbox" checked={parseSpeeds(defaults.speeds).includes(speed)} onChange={(event) => patchDefault({ speeds: toggleSpeed(defaults.speeds, speed, event.target.checked) })} />{speed[0].toUpperCase()}</label>)}</td>
              <td style={td}><input type="checkbox" checked={defaults.sampleTarget} onChange={(event) => patchDefault({ sampleTarget: event.target.checked })} /></td>
              <td style={td}><input type="checkbox" checked={defaults.bookTarget} onChange={(event) => patchDefault({ bookTarget: event.target.checked })} /></td>
              <td style={td}>{numDefault('bookMinCount')}</td>
              <td style={td}>{numDefault('bookMaxPly')}</td>
              <td style={td}>{numDefault('randomness')}</td>
              <td style={td}>{numDefault('modelFloor')}</td>
              <td style={td}>{numDefault('modelLeak')}</td>
              <td style={td}>{numDefault('modelBlunderLevel')}</td>
              <td style={td}>{numDefault('modelRepeatPenalty')}</td>
              <td style={td}>{numDefault('modelMaterialFloor')}</td>
              <td style={td}>{bands('mat')}</td>
              <td style={td}>{bands('win')}</td>
              <td style={td} colSpan={2} />
            </tr>
            {rows.map((row, index) => {
              const status = statuses[row.id] ?? { kind: 'idle' as const, text: '' };
              const color = status.kind === 'error' ? '#f87171' : status.kind === 'done' ? '#6ee7b7' : undefined;
              return (
                <tr key={row.id}>
                  <td style={td}>{index + 1}</td>
                  <td style={td}><input style={{ ...cell, width: 120 }} value={row.name} onChange={(event) => patchRow(row.id, { name: event.target.value })} placeholder="auto from handle" /></td>
                  <td style={td}><input style={{ ...cell, width: 120 }} value={row.username} onChange={(event) => patchRow(row.id, { username: event.target.value })} placeholder="lichess handle" /></td>
                  <td style={td}><select value={row.o.rated ?? ''} onChange={(event) => patchOverride(row.id, 'rated', event.target.value)}><option value="">default</option><option value="all">all</option><option value="rated">rated</option><option value="casual">casual</option></select></td>
                  <td style={td}><input style={{ ...cell, width: 92 }} value={row.o.speeds ?? ''} onChange={(event) => patchOverride(row.id, 'speeds', event.target.value)} placeholder={defaults.speeds} /></td>
                  <td style={td}><select value={row.o.sampleTarget ?? ''} onChange={(event) => patchOverride(row.id, 'sampleTarget', event.target.value)}><option value="">default</option><option value="on">on</option><option value="off">off</option></select></td>
                  <td style={td}><select value={row.o.bookTarget ?? ''} onChange={(event) => patchOverride(row.id, 'bookTarget', event.target.value)}><option value="">default</option><option value="on">on</option><option value="off">off</option></select></td>
                  <td style={td}>{numOverride(row, 'bookMinCount')}</td>
                  <td style={td}>{numOverride(row, 'bookMaxPly')}</td>
                  <td style={td}>{numOverride(row, 'randomness')}</td>
                  <td style={td}>{numOverride(row, 'modelFloor')}</td>
                  <td style={td}>{numOverride(row, 'modelLeak')}</td>
                  <td style={td}>{numOverride(row, 'modelBlunderLevel')}</td>
                  <td style={td}>{numOverride(row, 'modelRepeatPenalty')}</td>
                  <td style={td}>{numOverride(row, 'modelMaterialFloor')}</td>
                  <td style={td}>{bands('mat', row)}</td>
                  <td style={td}>{bands('win', row)}</td>
                  <td style={{ ...td, color, whiteSpace: 'nowrap', width: 178 }} title={status.detail ?? status.text}>
                    {status.kind === 'running' ? (
                      <span className="row-progress">
                        <span className="row-progress-label">{status.text}</span>
                        <span className={`row-progress-track${status.progress === undefined ? ' indeterminate' : ''}`}>
                          <span style={status.progress === undefined ? undefined : { width: `${Math.round(Math.min(1, Math.max(0, status.progress)) * 100)}%` }} />
                        </span>
                      </span>
                    ) : (
                      <span className="row-status-text">{status.text}</span>
                    )}
                  </td>
                  <td style={td}><button type="button" className="text-action" onClick={() => removeRow(row.id)} disabled={running}><Trash2 size={13} /></button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="field-caption" style={{ marginTop: 10 }}><Info size={13} /> Each bot: fetch Lichess → sample after SKIP MOVES → analyse with Stockfish d{MODEL_DEPTH} → fit → save (a target-only book when BOOK is on). Built sequentially; a failed row shows its error and the batch continues.</p>
    </div>
  );


}

