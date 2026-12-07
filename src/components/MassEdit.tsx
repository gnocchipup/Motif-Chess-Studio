/**
 * Mass edit — bulk-tune the play style of existing bots (opened from the Bot library).
 *
 * One row per saved bot, prefilled with its current tuning. The DEFAULTS row can push one set of values to every
 * row ("Apply defaults to all"); "Save changes" writes each edited row back to its bot record. Only the play-style
 * numbers are touched — model, book, name and rating are kept.
 */
import { useEffect, useState, type CSSProperties } from 'react';
import { ArrowLeft, Save, Wand2 } from 'lucide-react';
import { normalizeBot, saveBot } from '../lib/storage';
import type { BotProfile } from '../lib/types';
import { Header } from './ui';

type Props = {
  bots: BotProfile[];
  notify: (message: string, error?: boolean) => void;
  onBusy?: (busy: boolean) => void;
  onChanged: (bot: BotProfile) => void;
  onClose?: () => void;
};

type TKey = 'randomness' | 'modelFloor' | 'modelLeak' | 'modelBlunderLevel' | 'modelRepeatPenalty' | 'modelMaterialFloor' | 'modelMaterialGate4' | 'modelMaterialGate8' | 'modelMaterialGate12' | 'modelWinSeen4' | 'modelWinSeen8' | 'modelWinSeen12';

const SIMPLE: { key: TKey; label: string }[] = [
  { key: 'randomness', label: 'TEMP' }, { key: 'modelFloor', label: 'FLOOR' }, { key: 'modelLeak', label: 'LEAK' },
  { key: 'modelBlunderLevel', label: 'BLIND' }, { key: 'modelRepeatPenalty', label: 'REP' }, { key: 'modelMaterialFloor', label: 'MATFLR' },
];
const ERR: TKey[] = ['modelMaterialGate4', 'modelMaterialGate8', 'modelMaterialGate12'];
const WIN: TKey[] = ['modelWinSeen4', 'modelWinSeen8', 'modelWinSeen12'];
const ALL: TKey[] = [...SIMPLE.map((entry) => entry.key), ...ERR, ...WIN];
const TUNE_DEFAULTS: Record<TKey, number> = {
  randomness: 55, modelFloor: 20, modelLeak: 0, modelBlunderLevel: 0, modelRepeatPenalty: 20, modelMaterialFloor: 0,
  modelMaterialGate4: 100, modelMaterialGate8: 80, modelMaterialGate12: 60, modelWinSeen4: 100, modelWinSeen8: 95, modelWinSeen12: 90,
};
type Row = Record<TKey, number>;

function valuesOf(bot: BotProfile): Row {
  const tuning = bot.tuning as unknown as Record<string, unknown>;
  const out = {} as Row;
  for (const key of ALL) { const value = tuning[key]; out[key] = typeof value === 'number' ? value : TUNE_DEFAULTS[key]; }
  return out;
}

const th: CSSProperties = { textAlign: 'left', padding: '5px 6px', fontWeight: 500, whiteSpace: 'nowrap', borderBottom: '1px solid rgba(255,255,255,0.14)' };
const td: CSSProperties = { padding: '3px 5px', verticalAlign: 'middle' };
const cell: CSSProperties = { width: 46, padding: '2px 4px', background: 'rgba(0,0,0,0.22)', color: 'inherit', border: '1px solid rgba(255,255,255,0.16)', borderRadius: 4 };
const bandWrap: CSSProperties = { display: 'inline-flex', gap: 2 };

export default function MassEdit({ bots, notify, onBusy, onChanged, onClose }: Props) {
  const [defaults, setDefaults] = useState<Row>({ ...TUNE_DEFAULTS });
  const [edits, setEdits] = useState<Record<string, Row>>({});

  // Keep one editable row per bot, seeded from its current tuning and preserved across external updates.
  useEffect(() => {
    setEdits((current) => {
      const next: Record<string, Row> = {};
      for (const bot of bots) next[bot.id] = current[bot.id] ?? valuesOf(bot);
      return next;
    });
  }, [bots]);

  const setCell = (id: string, key: TKey, value: number) => setEdits((current) => ({ ...current, [id]: { ...(current[id] ?? TUNE_DEFAULTS), [key]: value } }));
  const applyDefaults = () => setEdits(() => {
    const next: Record<string, Row> = {};
    for (const bot of bots) next[bot.id] = { ...defaults };
    return next;
  });

  async function save() {
    onBusy?.(true);
    let changed = 0;
    try {
      for (const bot of bots) {
        const row = edits[bot.id] ?? valuesOf(bot);
        const tuning = { ...bot.tuning } as unknown as Record<string, number>;
        let dirty = false;
        for (const key of ALL) {
          const value = row[key];
          if (!Number.isFinite(value)) continue;
          if ((bot.tuning as unknown as Record<string, number>)[key] !== value) { tuning[key] = value; dirty = true; }
        }
        if (!dirty) continue;
        const saved = normalizeBot({ ...bot, tuning: tuning as unknown as BotProfile['tuning'] });
        await saveBot(saved);
        onChanged(saved);
        changed += 1;
      }
      notify(changed ? `Updated play style on ${changed} bot${changed === 1 ? '' : 's'}.` : 'No changes to apply.');
    } catch { notify('Could not save the bots.', true); }
    finally { onBusy?.(false); }
  }

  const cellInput = (value: number, onChange: (value: number) => void) => (
    <input type="number" style={cell} value={value} onChange={(event) => onChange(Number(event.target.value))} />
  );

  const [sortDir, setSortDir] = useState<'none' | 'asc' | 'desc'>('none');
  const sortedBots = sortDir === 'none' ? bots : [...bots].sort((a, b) => (sortDir === 'asc' ? a.rating - b.rating : b.rating - a.rating));
  const toggleSort = () => setSortDir((dir) => (dir === 'none' ? 'desc' : dir === 'desc' ? 'asc' : 'none'));

  return (
    <div className="view-content" style={{ padding: 20, maxWidth: 1500, margin: '0 auto' }}>
      <Header
        eyebrow="MASS EDIT · PLAY STYLE"
        title={<>Retune a <em>batch</em> of bots.</>}
        description={`${bots.length} bot${bots.length === 1 ? '' : 's'} — each row starts at its current values and is written back on Save. Only the play-style numbers change.`}
        action={onClose ? <button type="button" className="small-action" onClick={onClose}><ArrowLeft size={15} /> Library</button> : undefined}
      />
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', margin: '10px 0 14px' }}>
        <button type="button" className="secondary-button" onClick={() => void save()} disabled={!bots.length}><Save size={16} /> Save changes</button>
        <button type="button" className="small-action" onClick={applyDefaults} disabled={!bots.length}><Wand2 size={15} /><span>Apply defaults to all</span></button>
        <span style={{ marginLeft: 'auto', fontSize: 12, opacity: 0.7 }}>{bots.length} bot{bots.length === 1 ? '' : 's'}</span>
      </div>
      {!bots.length && <p className="field-caption">No saved bots yet — build some first.</p>}
      <div style={{ overflowX: 'auto', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 8 }}>
        <table style={{ borderCollapse: 'collapse', fontSize: 12, minWidth: 940 }}>
          <thead>
            <tr style={{ background: 'rgba(255,255,255,0.04)' }}>
              <th style={th}>BOT NAME</th>
              <th style={th}>
                <button type="button" onClick={toggleSort} title="Sort by rating" style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', font: 'inherit', padding: 0 }}>
                  RATING {sortDir === 'desc' ? '▼' : sortDir === 'asc' ? '▲' : '↕'}
                </button>
              </th>
              {SIMPLE.map((entry) => <th key={entry.key} style={th}>{entry.label}</th>)}
              <th style={th}>ERR 4/8/12</th>
              <th style={th}>WIN 4/8/12</th>
            </tr>
          </thead>
          <tbody>
            <tr style={{ background: 'rgba(120,180,255,0.07)' }}>
              <td style={td}><em>DEFAULTS</em></td>
              <td style={td} />
              {SIMPLE.map(({ key }) => <td key={key} style={td}>{cellInput(defaults[key], (value) => setDefaults((cur) => ({ ...cur, [key]: value })))}</td>)}
              <td style={td}><span style={bandWrap}>{ERR.map((key) => <span key={key}>{cellInput(defaults[key], (value) => setDefaults((cur) => ({ ...cur, [key]: value })))}</span>)}</span></td>
              <td style={td}><span style={bandWrap}>{WIN.map((key) => <span key={key}>{cellInput(defaults[key], (value) => setDefaults((cur) => ({ ...cur, [key]: value })))}</span>)}</span></td>
            </tr>
            {sortedBots.map((bot) => {
              const row = edits[bot.id] ?? valuesOf(bot);
              return (
                <tr key={bot.id}>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>{bot.name || 'Untitled bot'}</td>
                  <td style={td} title="Elo rating">{Math.round(bot.rating)}</td>
                  {SIMPLE.map(({ key }) => <td key={key} style={td}>{cellInput(row[key], (value) => setCell(bot.id, key, value))}</td>)}
                  <td style={td}><span style={bandWrap}>{ERR.map((key) => <span key={key}>{cellInput(row[key], (value) => setCell(bot.id, key, value))}</span>)}</span></td>
                  <td style={td}><span style={bandWrap}>{WIN.map((key) => <span key={key}>{cellInput(row[key], (value) => setCell(bot.id, key, value))}</span>)}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="field-caption" style={{ marginTop: 10 }}>Each bot keeps its model, opening book, name and rating. "Apply defaults to all" copies the DEFAULTS row into every row; then Save writes the changes.</p>
    </div>
  );
}
