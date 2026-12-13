import { useEffect, useMemo, useRef, useState } from 'react';
import { usePersistentState } from '../hooks/usePersistentState';
import { Chess, type Color } from 'chess.js';
import { ArrowRight, Copy, Download, LoaderCircle, Play, RotateCcw, Shuffle, Swords, X } from 'lucide-react';
import ChessBoard from './ChessBoard';
import ReviewPanel from './ReviewPanel';
import { SectionHeading, TimeControlEditor } from './ui';
import { downloadFile, parseSinglePgn, timeControlTag } from '../lib/pgn';
import { botUsername } from '../lib/identity';
import { validateTimeControl } from '../lib/timing';
import type { StudyConfig, StudyState } from '../hooks/useRunners';
import type { BotProfile, PlayedGame, PgnMove, TimeControl } from '../lib/types';

export type PracticeOptions = { bot: BotProfile; color: Color; fen?: string; line?: PgnMove[]; studyRandom?: boolean; sessionKey?: string };

type Props = {
  position: ReturnType<typeof useStudyPosition>;
  bots: BotProfile[];
  userRating: number;
  playControl: TimeControl;
  onPractice: (options: PracticeOptions) => void;
  onRandomPractice: (options: { color: Color; fen?: string; line?: PgnMove[]; sessionKey: string }) => void;
  canNextRandomBot: boolean;
  onNextRandomBot: () => void;
  sessionKey: string | null;
  sessionGames: PlayedGame[];
  onSessionKey: (key: string, label: string) => void;
  onAppendSessionGames: (games: PlayedGame[], key: string) => void;
  runner: { state: StudyState; start: (config: StudyConfig) => void; stop: () => void };
  notify: (message: string, error?: boolean) => void;
};

type Loaded =
  | { ok: true; mode: 'pgn' | 'fen'; initialFen?: string; endFen: string; moves: PgnMove[]; toMove: Color; lastMover: Color | null; summary: string }
  | { ok: false; error: string }
  | null;

const EXAMPLE_PGN = `[Event "My Italian repertoire"]
[White "Me"]
[Black "Opponent"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d4 exd4 6. cxd4 Bb4+ 7. Nc3 Nxe4 8. O-O Bxc3 9. d5 *`;
const EXAMPLE_FEN = 'r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 w - - 0 9';
const SPEEDS = [{ label: 'Fast', ms: 200 }, { label: 'Balanced', ms: 450 }, { label: 'Thorough', ms: 1000 }];
const sideLabel = (color: Color) => color === 'w' ? 'White' : 'Black';

function normalizeFen(raw: string): string {
  const fields = raw.trim().replace(/\s+/g, ' ').split(' ');
  return fields.length === 4 ? `${fields.join(' ')} 0 1` : fields.join(' ');
}

export function useStudyPosition() {
  const [mode, setMode] = usePersistentState<'pgn' | 'fen'>('study.mode', 'pgn');
  const [fenText, setFenText] = usePersistentState('study.fen', '');
  const [youSide, setYouSide] = usePersistentState<'auto' | Color>('study.you', 'auto');
  const [sfSide, setSfSide] = usePersistentState<'auto' | Color>('study.sf', 'auto');
  return { mode, setMode, fenText, setFenText, youSide, setYouSide, sfSide, setSfSide };
}

export default function StudyLab({ position, bots, userRating, playControl, onPractice, onRandomPractice, canNextRandomBot, onNextRandomBot, sessionKey, sessionGames, onSessionKey, onAppendSessionGames, runner, notify }: Props) {
  const { mode, setMode, fenText, setFenText, youSide, setYouSide, sfSide, setSfSide } = position;
  const [pgnText, setPgnText] = usePersistentState('study.pgn', '');
  const [lineMode, setLineMode] = usePersistentState<'line' | 'end'>('study.lineMode', 'line');
  const [practiceBotId, setPracticeBotId] = usePersistentState('study.practiceBot', '');
  const [sfBotIds, setSfBotIds] = usePersistentState<string[] | null>('study.sfBots', null);
  const [gamesPerBot, setGamesPerBot] = usePersistentState('study.games', 2);
  const [sfDepth, setSfDepth] = usePersistentState('study.depth', 10);
  const [speed, setSpeed] = usePersistentState('study.speed', 450);
  const [parallel, setParallel] = usePersistentState('study.parallel', 2);
  const [maxMoves, setMaxMoves] = usePersistentState('study.maxMoves', 80);
  const [control, setControl] = usePersistentState<TimeControl>('study.control', {
    primary: { minutes: 5, increment: 3, moves: 'G' }, secondary: { minutes: 3, increment: 2, moves: 'G' },
  });
  const [previewFlip, setPreviewFlip] = useState(false);

  const loaded = useMemo<Loaded>(() => {
    const raw = (mode === 'pgn' ? pgnText : fenText).trim();
    if (!raw) return null;
    try {
      if (mode === 'fen') {
        const board = new Chess(normalizeFen(raw));
        if (board.isGameOver()) return { ok: false, error: 'That position is already finished (checkmate or draw). Enter a live position.' };
        return { ok: true, mode, endFen: board.fen(), moves: [], toMove: board.turn(), lastMover: null, summary: `${sideLabel(board.turn())} to move` };
      }
      const game = parseSinglePgn(raw);
      const board = new Chess(game.initialFen);
      for (const move of game.moves) board.move({ from: move.from, to: move.to, promotion: move.promotion });
      if (board.isGameOver()) return { ok: false, error: 'The PGN ends in a finished game. Use a line that stops in a playable position.' };
      const lastMover = game.moves[game.moves.length - 1].color;
      return { ok: true, mode, initialFen: game.initialFen, endFen: board.fen(), moves: game.moves, toMove: board.turn(), lastMover, summary: `${game.moves.length} plies / ${sideLabel(board.turn())} to move` };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message.split('\n')[0] : 'Could not read this input.' };
    }
  }, [mode, pgnText, fenText]);

  const auto: Color = loaded?.ok ? (loaded.mode === 'pgn' ? loaded.lastMover ?? loaded.toMove : loaded.toMove) : 'w';
  const you: Color = youSide === 'auto' ? auto : youSide;
  const sf: Color = sfSide === 'auto' ? auto : sfSide;
  const autoText = loaded?.ok
    ? loaded.mode === 'pgn' ? `Auto = the side the PGN ended on (${sideLabel(auto)})` : `Auto = the side to move (${sideLabel(auto)})`
    : 'Auto picks the side once a position is loaded';
  const practiceBot = bots.find((bot) => bot.id === practiceBotId) ?? bots[0];
  const sfIds = (sfBotIds ?? (bots[0] ? [bots[0].id] : [])).filter((id) => bots.some((bot) => bot.id === id));
  const { state } = runner;
  const busy = state.status === 'running';
  const runSessionRef = useRef<string | null>(null);

  const localSessionKey = useMemo(() => {
    if (!loaded?.ok) return null;
    const raw = mode === 'pgn' ? pgnText.trim() : fenText.trim();
    const seed = `${mode}|${raw}|${loaded.endFen}`;
    let h = 5381;
    for (let i = 0; i < seed.length; i++) h = ((h << 5) + h + seed.charCodeAt(i)) >>> 0;
    return `study-${h.toString(16)}`;
  }, [loaded, mode, pgnText, fenText]);

  useEffect(() => {
    if (localSessionKey && loaded?.ok && localSessionKey !== sessionKey) {
      onSessionKey(localSessionKey, `${mode === 'pgn' ? 'PGN' : 'FEN'} · ${loaded.summary}`);
    }
  }, [localSessionKey, loaded, mode, sessionKey, onSessionKey]);

  useEffect(() => {
    if (runSessionRef.current && runSessionRef.current === localSessionKey) {
      onAppendSessionGames(state.games, runSessionRef.current);
    }
  }, [state.games, localSessionKey, onAppendSessionGames]);
  const previewBoard = useMemo(() => loaded?.ok ? new Chess(loaded.endFen) : null, [loaded]);

  const perBot = useMemo(() => {
    const rows = new Map<string, { name: string; sfWins: number; draws: number; sfLosses: number }>();
    for (const game of sessionGames.filter((item) => item.white.startsWith('Stockfish 19') || item.black.startsWith('Stockfish 19'))) {
      const botId = game.whiteId ?? game.blackId;
      if (!botId) continue;
      const row = rows.get(botId) ?? { name: game.whiteId ? game.white : game.black, sfWins: 0, draws: 0, sfLosses: 0 };
      const sfIsWhite = !game.whiteId;
      if (game.result === '1/2-1/2') row.draws += 1;
      else if ((game.result === '1-0') === sfIsWhite) row.sfWins += 1;
      else row.sfLosses += 1;
      rows.set(botId, row);
    }
    return [...rows.values()];
  }, [sessionGames]);

  function practice() {
    if (!loaded?.ok || !practiceBot || !localSessionKey) return;
    const followLine = loaded.mode === 'pgn' && lineMode === 'line';
    const fen = followLine ? loaded.initialFen : loaded.endFen;
    const line = followLine ? loaded.moves : undefined;
    if (practiceBotId === '__random__') {
      onRandomPractice({ color: you, fen, line, sessionKey: localSessionKey });
      return;
    }
    onPractice({ bot: practiceBot, color: you, fen, line, sessionKey: localSessionKey });
  }

  function downloadSession() {
    if (!sessionGames.length) return;
    downloadFile(
      sessionGames.map((game) => game.pgn).join('\n\n'),
      `study-session-${new Date().toISOString().slice(0, 10)}.pgn`,
      'application/x-chess-pgn',
    );
  }

  function runSamples() {
    if (!loaded?.ok) return;
    const invalid = validateTimeControl(control);
    if (invalid) return notify(invalid, true);
    const chosen = bots.filter((bot) => sfIds.includes(bot.id));
    if (!chosen.length) return notify('Pick at least one bot to play against Stockfish.', true);
    runSessionRef.current = localSessionKey;
    runner.start({
      fen: loaded.endFen, bots: chosen, gamesPerBot: Math.max(1, Math.min(10, gamesPerBot)), sfSide: sf,
      sfDepth, control, searchCapMs: speed, maxMoves: Math.max(10, Math.min(300, maxMoves)), concurrency: parallel,
    });
  }

  const toggleBot = (id: string) => setSfBotIds((current) => {
    const list = current ?? sfIds;
    return list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
  });

  return (
    <div className="study-grid">
      <div className="study-main">
        <section className="builder-section identity-section">
          <SectionHeading number="01" title="Load a position" detail="Paste a PGN line or a FEN. The preview shows exactly where games will start." />
          <div className="segmented" role="tablist" aria-label="Input type">
            <button type="button" role="tab" aria-selected={mode === 'pgn'} className={mode === 'pgn' ? 'active' : ''} onClick={() => setMode('pgn')}>PGN line</button>
            <button type="button" role="tab" aria-selected={mode === 'fen'} className={mode === 'fen' ? 'active' : ''} onClick={() => setMode('fen')}>FEN position</button>
          </div>
          {mode === 'pgn' ? (
            <textarea className="study-text" aria-label="PGN" value={pgnText} onChange={(event) => setPgnText(event.target.value)} placeholder="Paste a PGN, e.g. 1. e4 e5 2. Nf3 Nc6 ..." spellCheck={false} rows={6} />
          ) : (
            <textarea className="study-text fen" aria-label="FEN" value={fenText} onChange={(event) => setFenText(event.target.value)} placeholder="Paste a FEN, e.g. rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1" spellCheck={false} rows={2} />
          )}
          <div className="study-status">
            {loaded === null && <span className="muted">Nothing loaded yet.</span>}
            {loaded?.ok && <span className="ok">Loaded: {loaded.summary}</span>}
            {loaded && !loaded.ok && <span className="bad" role="alert">{loaded.error}</span>}
            {sessionGames.length > 0 && loaded?.ok && <span className="ok">Session saved: {sessionGames.length} {sessionGames.length === 1 ? 'game' : 'games'}</span>}
            <div className="inline-links">
              {(mode === 'pgn' ? pgnText : fenText).trim() && (
                <button type="button" className="mini-link" onClick={() => mode === 'pgn' ? setPgnText('') : setFenText('')}>Clear</button>
              )}
              <button type="button" className="text-action" onClick={() => mode === 'pgn' ? setPgnText(EXAMPLE_PGN) : setFenText(EXAMPLE_FEN)}>Use an example <ArrowRight size={14} /></button>
            </div>
          </div>
        </section>

        <section className="builder-section">
          <SectionHeading number="02" title="Practice against a bot" detail={mode === 'pgn' ? 'The bot follows your line from move 1, or you can start from where the PGN ends.' : 'You play the side to move from this position against the bot.'} />
          <div className="two-fields">
            <label className="form-field"><span>OPPONENT</span><select aria-label="Opponent" value={practiceBotId || (practiceBot?.id ?? '')} onChange={(event) => setPracticeBotId(event.target.value)}><option value="__random__">Random bot (closest rating)</option>{bots.map((bot) => <option key={bot.id} value={bot.id}>{botUsername(bot)} ({Math.round(bot.rating)})</option>)}</select></label>
            <label className="form-field"><span>YOU PLAY</span><select aria-label="You play" value={youSide} onChange={(event) => setYouSide(event.target.value as 'auto' | Color)}><option value="auto">Auto ({sideLabel(auto)})</option><option value="w">White</option><option value="b">Black</option></select></label>
          </div>
          <p className="study-hint">{autoText}.</p>
          {mode === 'pgn' && (
            <div className="segmented wide" role="radiogroup" aria-label="Practice start">
              <button type="button" role="radio" aria-checked={lineMode === 'line'} className={lineMode === 'line' ? 'active' : ''} onClick={() => setLineMode('line')}>Follow my line from move 1</button>
              <button type="button" role="radio" aria-checked={lineMode === 'end'} className={lineMode === 'end' ? 'active' : ''} onClick={() => setLineMode('end')}>Start from the end position</button>
            </div>
          )}
          {mode === 'pgn' && lineMode === 'line' && <p className="study-hint">The bot plays its side of your line while you stay on it. If you deviate, or the line ends, it switches to its normal book and engine play.</p>}
          {practiceBotId === '__random__' && <p className="study-hint">Random bot is weighted toward your Elo ({Math.round(userRating)}) and avoids recent study opponents. Study games are never rated.</p>}
          <div className="study-action-row">
            <button type="button" className="primary-button" onClick={practice} disabled={!loaded?.ok || !practiceBot}><Play size={16} fill="currentColor" /> Start practice <ArrowRight size={17} /></button>
            {canNextRandomBot && <button type="button" className="outline-button" onClick={onNextRandomBot}><Shuffle size={14} /> Next random bot</button>}
            <span className="study-hint">Clock: {timeControlTag(playControl)} (set on the Play tab)</span>
          </div>
        </section>

        <section className="builder-section">
          <SectionHeading number="03" title="Stockfish 19 vs your bots" detail="Sample games from the loaded position. Stockfish takes your side; the selected bots answer." />
          <div className="chip-header">
            <div className="chip-label">BOTS TO TEST ({sfIds.length})</div>
            {bots.length > 1 && (
              <div className="inline-links">
                <button type="button" className="mini-link" disabled={busy || sfIds.length === bots.length} onClick={() => setSfBotIds(bots.map((bot) => bot.id))}>Select all</button>
                <button type="button" className="mini-link" disabled={busy || sfIds.length === 0} onClick={() => setSfBotIds([])}>Clear</button>
              </div>
            )}
          </div>
          <div className="bot-chips">
            {bots.map((bot) => (
              <label key={bot.id} className={`chip ${sfIds.includes(bot.id) ? 'on' : ''}`}>
                <input type="checkbox" checked={sfIds.includes(bot.id)} onChange={() => toggleBot(bot.id)} disabled={busy} /> {botUsername(bot)} <small>{Math.round(bot.rating)}</small>
              </label>
            ))}
          </div>
          <div className="study-options">
            <label className="form-field"><span>STOCKFISH PLAYS</span><select aria-label="Stockfish plays" value={sfSide} onChange={(event) => setSfSide(event.target.value as 'auto' | Color)} disabled={busy}><option value="auto">Auto ({sideLabel(auto)})</option><option value="w">White</option><option value="b">Black</option></select></label>
            <label className="form-field"><span>GAMES PER BOT</span><input type="number" min="1" max="10" value={gamesPerBot} onChange={(event) => setGamesPerBot(Number(event.target.value))} disabled={busy} /></label>
            <label className="form-field"><span>SF DEPTH</span><input type="number" min="1" max="20" value={sfDepth} onChange={(event) => setSfDepth(Number(event.target.value))} disabled={busy} /></label>
            <label className="form-field"><span>MOVE LIMIT</span><input type="number" min="10" max="300" value={maxMoves} onChange={(event) => setMaxMoves(Number(event.target.value))} disabled={busy} /></label>
            <label className="form-field"><span>SEARCH TIME / MOVE</span><select value={speed} onChange={(event) => setSpeed(Number(event.target.value))} disabled={busy}>{SPEEDS.map((item) => <option key={item.ms} value={item.ms}>{item.label} ({item.ms} ms)</option>)}</select></label>
            <label className="form-field"><span>PARALLEL GAMES</span><select value={parallel} onChange={(event) => setParallel(Number(event.target.value))} disabled={busy}>{[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
          </div>
          <div className="time-box"><div className="time-heading"><span>SIMULATED TIME CONTROL</span><span>{timeControlTag(control)}</span></div><TimeControlEditor control={control} onChange={setControl} /></div>
          <div className="study-action-row">
            {busy ? (
              <button type="button" className="outline-button" onClick={runner.stop}><X size={16} /> Stop</button>
            ) : (
              <button type="button" className="secondary-button analyze-button" onClick={runSamples} disabled={!loaded?.ok}><Swords size={17} /> Run sample games</button>
            )}
            {busy && <span className="study-hint"><LoaderCircle size={14} className="spin" /> Game {Math.min(state.total, state.games.length + 1)} of {state.total}</span>}
            {sessionGames.length > 0 && <button type="button" className="export-link" onClick={downloadSession}><Download size={15} /> Download session (.pgn) ({sessionGames.length} {sessionGames.length === 1 ? 'game' : 'games'})</button>}
          </div>
          {state.status !== 'idle' && <div className="progress-track"><span style={{ width: `${Math.round(state.games.length / Math.max(1, state.total) * 100)}%` }} /></div>}
          {perBot.length > 0 && (
            <div className="study-summary">
              {perBot.map((row) => <div key={row.name}><strong>{row.name}</strong><span>Stockfish +{row.sfWins} / ={row.draws} / -{row.sfLosses}</span></div>)}
            </div>
          )}
          <div className="study-review"><ReviewPanel games={sessionGames} emptyText="Games from this loaded position will accumulate here — practice games and Stockfish samples alike. Download them together as one session PGN." /></div>
        </section>
      </div>

      <aside className="study-side">
        <div className="side-title"><span className="eyebrow">POSITION PREVIEW</span>{loaded?.ok && <span>{sideLabel(loaded.toMove).toUpperCase()} TO MOVE</span>}</div>
        <div className="study-preview">
          {previewBoard
            ? <ChessBoard position={previewBoard} humanColor={you} orientation={previewFlip ? (you === 'w' ? 'b' : 'w') : you} canMove={false} onMove={() => {}} />
            : <div className="preview-empty">Load a PGN or FEN to preview the start position.</div>}
        </div>
        {loaded?.ok && (
          <>
            <div className="preview-tools">
              <button type="button" className="board-tool" onClick={() => setPreviewFlip((v) => !v)}><RotateCcw size={14} /> Flip</button>
              <button type="button" className="board-tool" onClick={() => { navigator.clipboard?.writeText(loaded.endFen).then(() => notify('Position FEN copied.'), () => notify('Could not copy FEN.', true)); }}><Copy size={13} /> Copy FEN</button>
            </div>
            <p className="study-hint">You (and Stockfish by default) play <strong>{sideLabel(you)}</strong>. {sideLabel(loaded.toMove)} is to move.</p>
          </>
        )}
      </aside>
    </div>
  );
}
