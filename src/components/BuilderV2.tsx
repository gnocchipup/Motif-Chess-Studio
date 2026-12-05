/**
 * Bot builder v2 — the BinProp move-model workshop.
 *
 * Deliberately independent of the original builder: its own draft, its own PGN source, its own save button,
 * its own report. What it produces is still a plain `BotProfile`, so the library, Play, tournaments, ratings
 * and backups keep working — the only difference is `tuning.policy === 'v2'` plus a frozen `modelV2`.
 *
 * The pipeline mirrors the modelling reference: sample past the opening book, hold out whole games, fit a
 * conditional logit over engine + move + motif + phase features, pick the motif L2 strength by 3-fold
 * game-grouped CV, then measure the realism gate against the player's own severity table.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowDownToLine, ArrowRight, Download, Library, LoaderCircle, Play, Save, Sparkles, Upload } from 'lucide-react';
import { PostGameAnalyzer } from '../lib/gameAnalysis';
import { botUsername } from '../lib/identity';
import type { SeverityStats } from '../lib/modelV2/calibration';
import { fitV2Model, layoutOfModel, sampleV2Positions } from '../lib/modelV2/fit';
import { V2_CFG_ALL, type V2FeatureConfig } from '../lib/modelV2/layout';
import { analysePosition, trajectoryDepthsFor, type Analyser } from '../lib/modelV2/pipeline';
import { toModelLine } from '../lib/modelV2/play';
import type { V2Model } from '../lib/modelV2/persisted';
import type { V2Analyzed } from '../lib/modelV2/types';
import { downloadFile, fetchChessComGames, fetchLichessGames, parsePgnCollection, sampleSelectorLabel, type SampleMode, type SampleSelector } from '../lib/pgn';
import { createBook } from '../lib/polyglot';
import { normalizeBot, saveBook, saveBot } from '../lib/storage';
import { DEFAULT_TUNING, type BotProfile, type BookRecord, type ParsedGame } from '../lib/types';
import { Header, SectionHeading } from './ui';

/** Search shape the dataset is produced with. Play must use the same one, so it is stored on the model. */
const MODEL_DEPTH = 12;
const MODEL_LINES = 10;
/** Extra candidates beyond the MultiPV list, so a player's off-list move can be learned and played. */
const MODEL_DISCOVER = 4;

const FEATURE_LABELS: { key: keyof V2FeatureConfig; label: string; hint: string }[] = [
  { key: 'traj', label: 'Search trajectory', hint: 'How early the engine liked the move (depths 1–11): obvious vs calculated.' },
  { key: 'move', label: 'Move-type priors', hint: 'capture, check, recapture, piece type, centralisation …' },
  { key: 'motifA', label: 'BinProp motifs · after the move', hint: 'The 30 motifs in the position the move creates.' },
  { key: 'motifB', label: 'BinProp motifs · end of the PV', hint: 'The motifs after the engine’s principal variation plays out.' },
  { key: 'phase', label: 'Phase-dependent preferences', hint: 'A separate weight for middlegame and endgame, interpolated by material.' },
  { key: 'progress', label: 'Mate-progress penalty', hint: 'Prefer the faster forced mate; do not shuffle in a won endgame.' },
];

function blankV2Bot(): BotProfile {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(), name: '', description: '', createdAt: now, updatedAt: now,
    source: '', gamesAnalyzed: 0, samplesAnalyzed: 0, motifWeights: {}, motifStats: {},
    bookId: null, tuning: { ...DEFAULT_TUNING, policy: 'v2' }, rating: 1500, games_played: 0,
  };
}

/**
 * The library chip reads `motifWeights`, so a v2 bot fills it from the model's own motif columns: the
 * average pull of "after the move" and "end of the PV", positive half only. The signed truth (and its phase
 * shift) stays in `modelV2.report`, which is what the builder's report renders.
 */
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

function Slider({ label, value, display, hint, onChange }: { label: string; value: number; display: string; hint: string; onChange: (value: number) => void }) {
  return (
    <div className="slider-control">
      <div className="slider-title"><label>{label}</label><span>{display}</span></div>
      <input
        type="range" min={0} max={100} value={value}
        style={{ '--range-progress': `${value}%` } as CSSProperties}
        onChange={(event) => onChange(Number(event.target.value))}
        aria-label={label}
      />
      <p>{hint}</p>
    </div>
  );
}

/** One learned-weight bar, using the same markup as the builder's motif list. */
function WeightBar({ label, value, max }: { label: string; value: number; max: number }) {
  const width = Math.max(2, Math.min(100, (Math.abs(value) / Math.max(0.01, max)) * 100));
  return (
    <div className="motif-row">
      <div className="motif-row-top">
        <span>{label}</span>
        <b className={value < 0 ? 'negative' : ''}>{value > 0 ? '+' : ''}{value.toFixed(2)}</b>
      </div>
      <div className="motif-track"><span className={value < 0 ? 'negative' : ''} style={{ width: `${width}%` }} /></div>
    </div>
  );
}

type Props = {
  bots: BotProfile[];
  books: BookRecord[];
  engineReady: boolean;
  notify: (message: string, error?: boolean) => void;
  /** Tells the app a long build is running, so it can lock the engine build switch. */
  onBusy?: (busy: boolean) => void;
  /** Called after a save so the app's library and book list stay in sync. */
  onWorkspaceChanged: (bot: BotProfile, book?: BookRecord) => void;
  onPlay: (botId: string) => void;
  onOpenLibrary: () => void;
};

export default function BuilderV2({ bots, books, engineReady, notify, onBusy, onWorkspaceChanged, onPlay, onOpenLibrary }: Props) {
  const [draft, setDraft] = useState<BotProfile>(blankV2Bot);
  const [rawPgn, setRawPgn] = useState('');
  const [sourceLabel, setSourceLabel] = useState('');
  const [parsedGames, setParsedGames] = useState<ParsedGame[] | null>(null);
  const [targetPlayer, setTargetPlayer] = useState('');
  const [sampleMode, setSampleMode] = useState<SampleMode>('player');
  const [sampleCount, setSampleCount] = useState(80);
  const [skipMoves, setSkipMoves] = useState(12);
  const [cfg, setCfg] = useState<V2FeatureConfig>(V2_CFG_ALL);
  const [tuneMotif, setTuneMotif] = useState(true);
  const [gamesSource, setGamesSource] = useState<'lichess' | 'chesscom'>('lichess');
  const [handle, setHandle] = useState('');
  const [rated, setRated] = useState<'all' | 'rated' | 'casual'>('all');
  const [speeds, setSpeeds] = useState<string[]>(['blitz', 'rapid']);
  const [limit, setLimit] = useState(120);
  const [month, setMonth] = useState(new Date().getMonth() + 1);
  const [year, setYear] = useState(new Date().getFullYear());
  const [busy, setBusy] = useState('');
  const [stage, setStage] = useState('');
  const [progress, setProgress] = useState(0);
  const cancelRef = useRef(false);

  const model = draft.modelV2;
  const selector: SampleSelector = sampleMode === 'player'
    ? { mode: 'player', name: targetPlayer.trim() }
    : { mode: sampleMode };

  useEffect(() => () => { cancelRef.current = true; }, []);

  function update(updates: Partial<BotProfile>) {
    setDraft((current) => ({ ...current, ...updates }));
  }

  /** Busy text plus the app-level flag that locks the engine switch while a build runs. */
  function markBusy(value: string) {
    setBusy(value);
    onBusy?.(value !== '');
  }

  function updateTuning(updates: Partial<BotProfile['tuning']>) {
    setDraft((current) => ({ ...current, tuning: { ...current.tuning, ...updates } }));
  }

  async function browseFile(files: FileList | null) {
    if (!files?.length) return;
    const texts: string[] = [];
    for (const file of Array.from(files)) texts.push(await file.text());
    setRawPgn(texts.join('\n\n'));
    setParsedGames(null);
    setSourceLabel(files.length > 1 ? `${files.length} PGN files` : files[0].name);
    notify('PGN loaded. Set the sample and build the model.');
  }

  async function downloadGames() {
    if (!handle.trim()) return notify('Enter a username first.', true);
    markBusy('Downloading games');
    try {
      const text = gamesSource === 'lichess'
        ? await fetchLichessGames(handle.trim(), rated, speeds, limit)
        : await fetchChessComGames(handle.trim(), year, month, rated, speeds);
      setRawPgn(text);
      setParsedGames(null);
      setSourceLabel(`${gamesSource === 'lichess' ? 'Lichess' : 'Chess.com'} / ${handle.trim()}`);
      if (!targetPlayer.trim()) setTargetPlayer(handle.trim());
      notify('Games downloaded. Build the model when you are ready.');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not download games.', true);
    } finally { markBusy(''); }
  }

  /** The browser adapter: `PostGameAnalyzer`, converted into the model's mover-POV convention. */
  function browserAnalyser(analyzer: PostGameAnalyzer): Analyser {
    return {
      analyse: async (fen, options) => {
        const result = await analyzer.evaluateMultipvFull(fen, options.depth, options.multipv, 10000, {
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

  async function buildModel() {
    if (!rawPgn.trim()) return notify('Upload a PGN collection or download games first.', true);
    if (sampleMode === 'player' && !targetPlayer.trim()) return notify('Enter the exact player name from the PGN headers.', true);
    if (!engineReady) return notify('Start Stockfish first: the model is fitted on its ranked lines.', true);
    cancelRef.current = false;
    markBusy('Parsing PGNs'); setProgress(0); setStage('');
    let analyzer: PostGameAnalyzer | null = null;
    try {
      const parsed = parsedGames ? { games: parsedGames } : await parsePgnCollection(rawPgn, (done, total) => setProgress(Math.round((done / total) * 12)));
      setParsedGames(parsed.games);
      const { samples, matchingGames, available } = sampleV2Positions(parsed.games, selector, { count: sampleCount, skipMoves, seed: 7 });
      if (!samples.length) {
        throw new Error(`No positions after move ${skipMoves} for ${sampleSelectorLabel(selector)}. Lower the skip, or check the player name.`);
      }

      analyzer = new PostGameAnalyzer();
      const analyser = browserAnalyser(analyzer);
      const analysed: V2Analyzed[] = [];
      for (let index = 0; index < samples.length; index++) {
        if (cancelRef.current) throw new Error('Build cancelled.');
        markBusy('Measuring positions');
        setProgress(12 + Math.round((index / samples.length) * 62));
        setStage(`position ${index + 1} of ${samples.length}`);
        analysed.push(await analysePosition(samples[index], analyser, {
          depth: MODEL_DEPTH,
          multipv: MODEL_LINES,
          trajDepths: cfg.traj ? trajectoryDepthsFor(MODEL_DEPTH) : undefined,
          needB: cfg.motifB,
          discover: MODEL_DISCOVER,
        }));
        // Let the frame paint: this loop runs on the player's UI thread.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      markBusy('Fitting the model'); setProgress(76); setStage('3-fold cross-validation');
      const fitted = await fitV2Model(analysed, {
        cfg,
        depth: MODEL_DEPTH,
        multipv: MODEL_LINES,
        discover: MODEL_DISCOVER,
        skipMoves,
        tuneMotifLambda: tuneMotif,
        randomness: draft.tuning.randomness,
        onProgress: (label, done, total) => {
          setStage(label);
          setProgress(76 + Math.round((done / Math.max(1, total)) * 20));
        },
      });

      setDraft((current) => ({
        ...current,
        modelV2: fitted,
        gamesAnalyzed: matchingGames,
        samplesAnalyzed: analysed.length,
        source: `${sourceLabel || 'PGN upload'} · model v2`,
        motifWeights: motifWeightsFrom(fitted),
        description: current.description || `BinProp model v2 · ${(fitted.report.holdoutAgreement * 100).toFixed(0)}% held-out agreement`,
        tuning: {
          ...current.tuning,
          policy: 'v2',
          modelFloor: Math.round(fitted.calibration.floor),
          modelLeak: Math.round(fitted.calibration.leak * 100),
          modelBlunderLevel: Math.round((fitted.calibration.blunderLevel ?? 0) * 50),
          modelRepeatPenalty: current.tuning.modelRepeatPenalty ?? 20,
        },
      }));
      setProgress(100); setStage('');
      const counted = available > samples.length ? `${samples.length} of ${available}` : `${samples.length}`;
      notify(`Model v2 fitted on ${counted} positions from ${matchingGames} games. Save the bot to keep it.`);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'The build failed.', true);
    } finally {
      analyzer?.dispose();
      markBusy('');
    }
  }

  async function save(asNew: boolean) {
    if (!draft.modelV2) return notify('Build the model first.', true);
    if (!draft.name.trim()) return notify('Give the bot a name first.', true);
    markBusy('Saving');
    try {
      let bot: BotProfile = {
        ...draft,
        name: draft.name.trim(),
        id: asNew ? crypto.randomUUID() : draft.id,
        createdAt: asNew ? new Date().toISOString() : draft.createdAt,
        updatedAt: new Date().toISOString(),
        ...(asNew ? { rating: 1500, games_played: 0 } : {}),
      };
      // The opening book covers the moves the model never saw, so the two cannot overlap or leave a gap.
      let book: BookRecord | undefined;
      if (!bot.bookId && parsedGames?.length) {
        try {
          const bookPly = Math.max(2, skipMoves * 2 - 3);
          const created = createBook(parsedGames, `${bot.name || 'Opening'} · opening`, bookPly, sampleMode === 'player' ? null : selector);
          await saveBook(created);
          book = created;
          bot = { ...bot, bookId: created.id };
        } catch { /* no book is better than a broken one: the model still plays */ }
      }
      const normalized = normalizeBot(bot);
      await saveBot(normalized);
      setDraft(normalized);
      onWorkspaceChanged(normalized, book);
      notify(`Saved ${botUsername(normalized)}.`);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not save this bot.', true);
    } finally { markBusy(''); }
  }

  const report = model?.report;
  const attachedBook = books.find((book) => book.id === draft.bookId);
  const topWeight = Math.max(0.01, ...(report?.topMotifs ?? []).map((entry) => Math.abs(entry.weight)));

  function downloadModel() {
    if (!draft.modelV2) return;
    const slug = (draft.name || 'model').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    downloadFile(JSON.stringify(draft.modelV2, null, 2), `${slug}-model-v2.json`, 'application/json');
  }

  return (
    <div className="view-content builder-view">
      <Header
        eyebrow="06 / MOVE MODEL · V2"
        title={<>Build how a player <em>chooses</em>.</>}
        description="A learned distribution over Stockfish's own ranked moves, gated to the player's real error rate. Nothing here is shared with the original builder."
        action={<button type="button" className="outline-button" onClick={() => setDraft(blankV2Bot())}><Sparkles size={16} /> New model bot</button>}
      />
      <div className="builder-grid">
        <div className="builder-main">
          <section className="builder-section identity-section">
            <SectionHeading number="01" title="The personality" detail="Still a personality: the model decides how it plays, this decides how it is introduced." />
            <div className="two-fields">
              <label className="form-field"><span>BOT NAME</span><input value={draft.name} onChange={(event) => update({ name: event.target.value })} placeholder="e.g. The Sunday Gambiteer" maxLength={50} /></label>
              <label className="form-field"><span>SHORT DESCRIPTION</span><input value={draft.description} onChange={(event) => update({ description: event.target.value })} placeholder="How does this bot play?" maxLength={110} /></label>
            </div>
            <p className="field-caption handle-line">Bot username: <strong>{botUsername({ name: draft.name || 'new model bot' })}</strong> · the mbot_ prefix keeps it separate from the real player it was modelled on.</p>
          </section>

          <section className="builder-section">
            <SectionHeading number="02" title="Learn from games" detail="Sample the player's decisions after the opening book; whole games are held out of training." />
            <div className="source-box">
              <div className="source-box-icon"><Upload size={21} strokeWidth={1.6} /></div>
              <div><strong>{sourceLabel || 'Add a PGN collection'}</strong><span>One or more .pgn files, standard chess games</span></div>
              <label className="outline-button compact">Browse files<input type="file" accept=".pgn,.txt" multiple hidden onChange={(event) => void browseFile(event.target.files)} /></label>
            </div>
            <div className="or-divider"><span>OR FETCH PUBLIC GAMES</span></div>
            <div className="segmented games-source-toggle" role="tablist" aria-label="Games source">
              <button type="button" role="tab" aria-selected={gamesSource === 'lichess'} className={gamesSource === 'lichess' ? 'active' : ''} onClick={() => setGamesSource('lichess')}>Lichess</button>
              <button type="button" role="tab" aria-selected={gamesSource === 'chesscom'} className={gamesSource === 'chesscom' ? 'active' : ''} onClick={() => setGamesSource('chesscom')}>Chess.com</button>
            </div>
            <div className={gamesSource === 'chesscom' ? 'lichess-row chesscom-row' : 'lichess-row'}>
              <label className="form-field lichess-name"><span>USERNAME</span><input value={handle} onChange={(event) => setHandle(event.target.value)} placeholder="username" /></label>
              {gamesSource === 'chesscom' ? (
                <>
                  <label className="form-field"><span>MONTH</span><input type="number" min="1" max="12" value={month} onChange={(event) => setMonth(Number(event.target.value))} /></label>
                  <label className="form-field"><span>YEAR</span><input type="number" min="2000" max="2100" value={year} onChange={(event) => setYear(Number(event.target.value))} /></label>
                </>
              ) : (
                <label className="form-field"><span>GAMES</span><input type="number" min="1" max="300" value={limit} onChange={(event) => setLimit(Number(event.target.value))} /></label>
              )}
              <label className="form-field"><span>TYPE</span><select value={rated} onChange={(event) => setRated(event.target.value as 'all' | 'rated' | 'casual')}><option value="all">All</option><option value="rated">Rated</option><option value="casual">Casual</option></select></label>
              <div className="form-field speed-field"><span>SPEEDS</span><div className="speed-check-row">
                {(gamesSource === 'lichess' ? ['bullet', 'blitz', 'rapid', 'classical'] as const : ['bullet', 'blitz', 'rapid', 'daily'] as const).map((speed) => (
                  <label key={speed} className="checkbox-field speed-check">
                    <input type="checkbox" checked={speeds.includes(speed)} onChange={(event) => setSpeeds((current) => event.target.checked ? [...current, speed] : current.filter((item) => item !== speed))} />
                    {speed.charAt(0).toUpperCase() + speed.slice(1)}
                  </label>
                ))}
              </div></div>
              <button type="button" className="small-action" onClick={downloadGames} disabled={!!busy}>{busy === 'Downloading games' ? <LoaderCircle className="spin" size={16} /> : <ArrowDownToLine size={17} />}<span>Fetch</span></button>
            </div>
            <div className="analyze-row sample-row">
              <label className="form-field sample-mode-field"><span>SAMPLE FROM</span><select value={sampleMode} onChange={(event) => setSampleMode(event.target.value as SampleMode)}><option value="player">One player</option><option value="all">All players</option><option value="winner">Winners</option><option value="loser">Losers</option></select></label>
              {sampleMode === 'player'
                ? <label className="form-field sample-name-field"><span>TARGET PLAYER IN PGN</span><input value={targetPlayer} onChange={(event) => setTargetPlayer(event.target.value)} placeholder="Exact White / Black header name" /></label>
                : <p className="sample-mode-note">{sampleMode === 'all' ? 'Every move by either side is sampled.' : sampleMode === 'winner' ? 'Only the winning side’s moves; draws contribute nothing.' : 'Only the losing side’s moves; draws contribute nothing.'}</p>}
              <label className="form-field sample-field"><span>POSITIONS</span><input type="number" min="10" max="400" value={sampleCount} onChange={(event) => setSampleCount(Number(event.target.value))} /></label>
              <label className="form-field sample-field"><span>SKIP MOVES</span><input type="number" min="0" max="30" value={skipMoves} onChange={(event) => setSkipMoves(Number(event.target.value))} /></label>
            </div>
            <p className="field-caption">The first {skipMoves} moves are the opening book's job, so they are never sampled — a book move is not a decision. A quarter of the games is held out and never trained on, so the agreement below is honest.</p>
          </section>

          <section className="builder-section">
            <SectionHeading number="03" title="Preferences to learn" detail="What the model is allowed to be picky about. The engine's own evaluation is always a feature." />
            <div style={{ display: 'grid', gap: 10 }}>
              <label className="checkbox-field" style={{ alignItems: 'flex-start', gap: 8 }}>
                <input type="checkbox" checked disabled readOnly />
                <span>Engine evaluation<span style={{ display: 'block', opacity: 0.65 }}>rank, eval loss, win-probability loss, sharpness — always on</span></span>
              </label>
              {FEATURE_LABELS.map(({ key, label, hint }) => (
                <label key={key} className="checkbox-field" style={{ alignItems: 'flex-start', gap: 8 }}>
                  <input type="checkbox" checked={!!cfg[key]} disabled={!!busy} onChange={(event) => setCfg({ ...cfg, [key]: event.target.checked })} />
                  <span>{label}<span style={{ display: 'block', opacity: 0.65 }}>{hint}</span></span>
                </label>
              ))}
              <label className="checkbox-field" style={{ alignItems: 'flex-start', gap: 8 }}>
                <input type="checkbox" checked={tuneMotif} disabled={!!busy} onChange={(event) => setTuneMotif(event.target.checked)} />
                <span>Tune motif λ by 3-fold CV<span style={{ display: 'block', opacity: 0.65 }}>slower: picks how hard to shrink motif weights, by game-grouped cross-validation</span></span>
              </label>
            </div>
          </section>

          <section className="builder-section">
            <SectionHeading number="04" title="Build the model" detail={`Stockfish depth ${MODEL_DEPTH} · top ${MODEL_LINES} lines · ${MODEL_DISCOVER} discovered extras · about a second per position.`} />
            <div className="analyze-row">
              <button type="button" className="secondary-button analyze-button" onClick={buildModel} disabled={!!busy || !rawPgn}>
                {busy ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={17} />}{busy || (model ? 'Rebuild the model' : 'Build model v2')}
              </button>
              {busy && <button type="button" className="small-action" onClick={() => { cancelRef.current = true; }}><span>Stop</span></button>}
            </div>
            {(busy || progress > 0) && <div className="progress-track"><span style={{ width: `${progress}%` }} /></div>}
            {busy && <p className="field-caption">{stage || busy}</p>}
            {!engineReady && <p className="field-caption">Stockfish is not ready yet: the model is fitted on its ranked lines, so the engine must be available.</p>}
          </section>

          {report && model && (
            <section className="builder-section">
              <SectionHeading number="05" title="What the model learned" detail="Measured on games it never trained on. If the honest number is not better than Stockfish's own first move, the model has not earned its place." />
              <div className="sf-fit-card">
                <div className="motif-results-header"><span>HELD-OUT AGREEMENT</span><span>{report.evaluationSet === 'holdout' ? `${report.positionsHoldout} positions from ${report.gamesHoldout} unseen games` : `${report.positionsTrain} positions (too few games to hold out)`}</span></div>
                <div className="calib-stats">
                  <div><strong>{Math.round(report.holdoutAgreement * 100)}%</strong><span>Model picks the player's move</span></div>
                  <div><strong>{Math.round(report.sfTop1Agreement * 100)}%</strong><span>Always SF #1</span></div>
                  <div><strong>{report.holdoutNll.toFixed(3)}</strong><span>Log-loss (lower is better)</span></div>
                  <div><strong>{report.cvBest === null ? '—' : report.cvBest.toFixed(3)}</strong><span>3-fold CV log-loss</span></div>
                </div>
                <p className="calib-meta">
                  Trained on {report.positionsTrain} positions from {report.gamesTrain} games, skipping the first {report.skipMoves} moves.
                  {report.holdoutAgreement > report.sfTop1Agreement
                    ? ' The model beats copying Stockfish, which is the point.'
                    : ' It does not beat copying Stockfish yet: add games, or sample more positions.'}
                </p>
                {report.cvFolds.length > 0 && (
                  <p className="calib-meta">Motif λ by 3-fold CV: {report.cvFolds.map((fold) => `${fold.lam} → ${fold.nll.toFixed(3)}`).join(' · ')} · chose <b>{model.lam.motif}</b>.</p>
                )}
              </div>

              <div className="sf-fit-card">
                <div className="motif-results-header"><span>REALISM GATE</span><span>{report.gateBeatsUngated ? 'matches the player at least as well as no gate' : 'does NOT beat the ungated model'}</span></div>
                <div className="calib-stats">
                  <div><strong>{model.calibration.floor}%</strong><span>Blunder floor (win%)</span></div>
                  <div><strong>{Math.round(model.calibration.leak * 100)}%</strong><span>Leak through the floor</span></div>
                  <div><strong>{(model.calibration.blunderLevel ?? 0).toFixed(2)}×</strong><span>Fitted blind spots</span></div>
                  <div><strong>{model.calibration.typicalLoss.toFixed(1)}%</strong><span>Player's average loss</span></div>
                </div>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, marginTop: 6 }}>
                  <thead>
                    <tr style={{ opacity: 0.6 }}>
                      {['', '> 5%', '> 10%', '> 20%', 'mean', 'p95'].map((head) => (
                        <th key={head} style={{ textAlign: 'right', fontWeight: 500, padding: '2px 4px' }}>{head}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {([['Player', report.severityHero], ['Bot (no gate)', report.severityBotUngated], ['Bot (gated)', report.severityBotGated]] as [string, SeverityStats][]).map(([label, stats]) => (
                      <tr key={label}>
                        <td style={{ padding: '2px 4px' }}>{label}</td>
                        {[5, 10, 20].map((threshold) => (
                          <td key={threshold} style={{ textAlign: 'right', padding: '2px 4px' }}>{Math.round((stats.over[threshold] ?? 0) * 100)}%</td>
                        ))}
                        <td style={{ textAlign: 'right', padding: '2px 4px' }}>{stats.mean.toFixed(2)}</td>
                        <td style={{ textAlign: 'right', padding: '2px 4px' }}>{stats.p95.toFixed(1)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="calib-meta">A move that gives up more than the floor is removed unless the player's own fitted sloppiness keeps it. The gate is chosen by matching this table, not by hand.</p>
              </div>

              <div className="sf-fit-card">
                <div className="motif-results-header"><span>LEARNED PREFERENCES</span><span>positive = the player likes it, holding the engine's opinion fixed</span></div>
                {report.topMotifs.length > 0
                  ? <div className="motif-grid">{report.topMotifs.map((entry) => (
                    <WeightBar key={entry.id} label={entry.label} value={entry.weight} max={topWeight} />
                  ))}</div>
                  : <p className="calib-meta">No motif weight survived the shrinkage: this player's choices are explained by the engine and the move types alone.</p>}
                {report.learned.length > 0 && (
                  <p className="calib-meta">Weight by family: {report.learned.map((entry) => `${entry.name} ${entry.weight.toFixed(1)}`).join(' · ')}.</p>
                )}
              </div>
            </section>
          )}

          <section className="builder-section">
            <SectionHeading number="06" title="Play style" detail="How the model is drawn from, and how far it may stray. The gate values above are measured; these sliders override them." />
            <div className="slider-grid">
              <Slider
                label="Move randomness" value={draft.tuning.randomness ?? 55}
                display={`T ${(0.5 + 1.5 * ((draft.tuning.randomness ?? 55) / 100)).toFixed(2)}`}
                hint="Temperature over the learned probabilities. 0 always plays the model's most likely move; 100 flattens it."
                onChange={(value) => updateTuning({ randomness: value })}
              />
              <Slider
                label="Blunder floor" value={draft.tuning.modelFloor ?? 20}
                display={`${Math.round(draft.tuning.modelFloor ?? 20)}% win`}
                hint="Moves that give up more than this are removed. Lower = more of the player's real mistakes survive."
                onChange={(value) => updateTuning({ modelFloor: value })}
              />
              <Slider
                label="Leak through the floor" value={draft.tuning.modelLeak ?? 0}
                display={`${Math.round(draft.tuning.modelLeak ?? 0)}%`}
                hint="How often a below-floor move is played anyway, because a win% model cannot see everything a human misses."
                onChange={(value) => updateTuning({ modelLeak: value })}
              />
              <Slider
                label="Motif blindness" value={draft.tuning.modelBlunderLevel ?? 0}
                display={`${((draft.tuning.modelBlunderLevel ?? 0) / 50).toFixed(2)}×`}
                hint="How often the bot misses a refutation that only appears at the end of the engine's line. 0 never misses it."
                onChange={(value) => updateTuning({ modelBlunderLevel: value })}
              />
              <Slider
                label="Repetition penalty" value={draft.tuning.modelRepeatPenalty ?? 20}
                display={`×${((100 - (draft.tuning.modelRepeatPenalty ?? 20)) / 100).toFixed(2)}`}
                hint="Discount applied to a move that recreates an earlier position. The player repeats rarely; a memoryless model would shuffle."
                onChange={(value) => updateTuning({ modelRepeatPenalty: value })}
              />
            </div>
            <p className="field-caption">
              Opening book: {attachedBook ? `${attachedBook.name} (${attachedBook.entryCount} moves)` : `none yet — saving builds one to ply ${Math.max(2, skipMoves * 2 - 3)}, exactly the moves the model never saw`}.
              Book moves are played instantly and never scored by the model.
            </p>
          </section>
        </div>
        <aside className="builder-side">
          <div className="side-title"><span className="eyebrow">MODEL V2</span><span>{model ? 'FROZEN' : 'NOT BUILT'}</span></div>
          {model ? (
            <div className="builder-aside-note">
              <h3>{Math.round(model.report.holdoutAgreement * 100)}% honest agreement</h3>
              <p>
                {[
                  model.cfg.motifA ? 'motifs after the move' : '',
                  model.cfg.motifB ? 'motifs at the end of the PV' : '',
                  model.cfg.phase ? 'phase slopes' : '',
                  model.cfg.traj ? 'search trajectory' : '',
                ].filter(Boolean).join(' · ') || 'engine evaluation only'}
                {' '}· Stockfish d{model.depth} × {model.multipv} lines
              </p>
            </div>
          ) : <p className="side-empty">No model yet. Load games and build one.</p>}
          <div className="side-separator" />
          <div className="builder-aside-note">
            <Sparkles size={19} />
            <h3>How this bot thinks</h3>
            <p>Stockfish ranks the candidate moves; the learned weights say which of them this player would pick; the realism gate removes the ones that give up too much. There is no tactical search — reproducing the player's choices is the goal, and their mistakes are part of it.</p>
          </div>
          <button type="button" className="side-link-button" onClick={onOpenLibrary}><Library size={15} /> Open bot library <ArrowRight size={15} /></button>
          <div className="side-separator" />
          <div style={{ display: 'grid', gap: 8 }}>
            <button type="button" className="secondary-button" onClick={() => void save(false)} disabled={!!busy || !model}><Save size={16} /> Save bot</button>
            <button type="button" className="outline-button" onClick={() => void save(true)} disabled={!!busy || !model}><Save size={16} /> Save as new bot</button>
            <button type="button" className="outline-button" onClick={downloadModel} disabled={!model}><Download size={16} /> Download model</button>
          </div>
          <button
            type="button"
            className="side-play-link"
            onClick={() => {
              if (!model) return notify('Build the model first.', true);
              if (!bots.some((bot) => bot.id === draft.id)) return notify('Save the bot first, then play it.', true);
              onPlay(draft.id);
            }}
          >
            <Play size={16} /> Play this bot
          </button>
        </aside>
      </div>
    </div>
  );
}

