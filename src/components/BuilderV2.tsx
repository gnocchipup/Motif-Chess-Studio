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
import { Chess } from 'chess.js';
import { ArrowDownToLine, ArrowRight, Check, Copy, Download, Info, Library, LoaderCircle, Play, RotateCcw, Save, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { getEngineBuildPreference } from '../lib/engine';
import { PostGameAnalyzer } from '../lib/gameAnalysis';
import { botUsername } from '../lib/identity';
import type { SeverityStats } from '../lib/modelV2/calibration';
import { fitV2Model, heldOutAgreementRows, layoutOfModel, sampleV2Positions } from '../lib/modelV2/fit';
import type { AgreementRow } from '../lib/modelV2/agreement';
import { inspectV2Position, type V2CandidateReport, type V2Inspection } from '../lib/modelV2/inspect';
import { captureValue, pawnsLabel } from '../lib/modelV2/material';
import { V2_CFG_ALL, type V2FeatureConfig } from '../lib/modelV2/layout';
import { analysePosition, trajectoryDepthsFor, type Analyser } from '../lib/modelV2/pipeline';
import { toModelLine } from '../lib/modelV2/play';
import type { V2Model } from '../lib/modelV2/persisted';
import { readSharedBotFile, sharedBotFile } from '../lib/modelV2/share';
import type { V2Analyzed } from '../lib/modelV2/types';
import { downloadFile, fetchChessComGames, fetchLichessGames, parsePgnCollection, sampleSelectorLabel, type SampleMode, type SampleSelector } from '../lib/pgn';
import { bookOptions, createBook, inspectBook } from '../lib/polyglot';
import { normalizeBot, saveBook, saveBot } from '../lib/storage';
import { DEFAULT_TUNING, NEW_V2_WIN_SEEN, type BotProfile, type BookRecord, type ParsedGame } from '../lib/types';
import { Header, SectionHeading } from './ui';
import ChessBoard from './ChessBoard';

/** Search shape the dataset is produced with. Play must use the same one, so it is stored on the model. */
const MODEL_DEPTH = 12;
const MODEL_LINES = 10;
/** Extra candidates beyond the MultiPV list, so a player's off-list move can be learned and played. */
const MODEL_DISCOVER = 4;
/** Wall-clock cap for one inspector pass. The model's own depth still decides when the search stops. */
const INSPECT_MS = 2500;
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';


const FEATURE_LABELS: { key: keyof V2FeatureConfig; label: string; hint: string }[] = [
  { key: 'traj', label: 'Search trajectory', hint: 'How early the engine liked the move (depths 1–11): obvious vs calculated.' },
  { key: 'move', label: 'Move-type priors', hint: 'capture, check, recapture, piece type, centralisation …' },
  { key: 'motifA', label: 'BinProp motifs · after the move', hint: 'The 36 motifs in the position the move creates.' },
  { key: 'motifB', label: 'BinProp motifs · end of the PV', hint: 'The motifs after the engine’s principal variation plays out.' },
  { key: 'phase', label: 'Phase-dependent preferences', hint: 'A separate weight for middlegame and endgame, interpolated by material.' },
  { key: 'progress', label: 'Mate-progress penalty', hint: 'Prefer the faster forced mate; do not shuffle in a won endgame.' },
];

function blankV2Bot(): BotProfile {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(), name: '', description: '', createdAt: now, updatedAt: now,
    source: '', gamesAnalyzed: 0, samplesAnalyzed: 0, motifWeights: {}, motifStats: {},
    bookId: null,
    // A new bot starts with the win-sight bands on (100 / 95 / 90): it converts a win it sees and misses roughly one
    // in ten that only lands deep. `DEFAULT_TUNING` keeps them at 0 so a profile saved earlier plays as it did.
    tuning: {
      ...DEFAULT_TUNING, policy: 'v2',
      modelWinSeen4: NEW_V2_WIN_SEEN[4], modelWinSeen8: NEW_V2_WIN_SEEN[8], modelWinSeen12: NEW_V2_WIN_SEEN[12],
    },
    rating: 1500, games_played: 0,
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

const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
const signed = (value: number) => `${value >= 0 ? '+' : ''}${value.toFixed(2)}`;

/** One candidate row of the position inspector: weights, pills, gate verdict and score families. */
function InspectRow({ candidate, favourite }: { candidate: V2CandidateReport; favourite: boolean }) {
  const shown = candidate.pills.slice(0, 6);
  const more = candidate.pills.length - shown.length;
  const families = candidate.contributions.filter((entry) => Math.abs(entry.value) >= 0.01);
  // Verdict prefix. A below-floor move that leaks through some of the time is labelled as such, because the row
  // would otherwise say "gated" next to a non-zero play weight. A removal the material band made says so too —
  // with a 30 % fitted floor, "blunder gated" would be the wrong story for a move that is inside the floor.
  const byMaterial = candidate.material?.error === true && !candidate.kept;
  // A mated line is banded by its distance like a material error, and its band can leak — so the row says which.
  const byMate = candidate.mateGated;
  const prefix = candidate.converted
    ? 'CONVERTED'
    : byMate
      ? (candidate.keepChance > 0 ? 'MATE GATED · LEAKS THROUGH' : 'MATE GATED')
      : candidate.verdict === 'gated'
        ? (byMaterial ? (candidate.keepChance > 0 ? 'MATERIAL GATED · LEAKS THROUGH' : 'MATERIAL GATED')
          : candidate.keepChance > 0 ? 'GATED · LEAKS THROUGH' : 'BLUNDER GATED')
        : candidate.verdict === 'leak' ? 'KEPT BY LEAK' : candidate.verdict === 'blind' ? 'BLIND SPOT' : '';
  // The line's material story, shown whenever it ends down material: `mat −1.00 p6 · 80% blocked` is the whole
  // band decision in one chip (ply = where the deficit first appears, % = the band's chance of blocking it).
  // A line the walk could not read says so instead of showing nothing — unread must never look like clean.
  const material = candidate.material;
  const materialChip = material && material.deficit > 0 ? (
    <span
      className={`inspect-material ${material.error ? 'error' : ''}`}
      title={`${material.label}${material.error
        ? ` — material error: the ≤${material.band} band blocks ${pct(material.gate ?? 0)} of these`
        : ' — no material error (the move gives up no more than the material floor), so the band does not apply'}`}
    >
      mat −{material.deficit.toFixed(2)} p{material.band ?? material.endPly}
      {material.error ? ` · ${pct(material.gate ?? 0)} blocked` : ' · under floor'}
    </span>
  ) : material?.short ? (
    <span
      className="inspect-material unknown"
      title={`${material.label} — unread: the engine's line stops before the opponent replied, so the material walk measured nothing. That is not a clean line, and the tier passes no judgement either way.`}
    >
      mat ? · line too short to read
    </span>
  ) : candidate.materialUnread ? (
    <span
      className="inspect-material unknown"
      title="Unread: this move has no readable engine line, so the material walk measured nothing. That is not a clean line."
    >
      mat ? · no line to read
    </span>
  ) : null;
  return (
    <div className={`inspect-row ${candidate.kept ? '' : 'gated'} ${favourite ? 'favourite' : ''}`}>
      <div className="inspect-row-head">
        <strong>{candidate.san}</strong>
        <span className="inspect-eval">{candidate.evalLabel}</span>
        <span className={`inspect-rank ${candidate.played ? 'played' : ''}`}>
          {candidate.rank > 0 ? `SF #${candidate.rank}` : candidate.discovered ? 'discovered' : 'off-list'}
          {candidate.played ? ' · played' : ''}
        </span>
        <span className="inspect-loss">{candidate.loss < 0.05 ? 'best' : `−${candidate.loss.toFixed(1)}% win`}</span>
        {materialChip}
        <span
          className="inspect-weights"
          title={`Model ${pct(candidate.weight)} → chance this move is played ${pct(candidate.playWeight)}${candidate.keepChance < 1 ? ` · the gate keeps it in ${pct(candidate.keepChance)} of draws` : ''}`}
        >
          {pct(candidate.weight)} → <b>{pct(candidate.playWeight)}</b>
        </span>
      </div>
      <p className={`inspect-explain ${candidate.verdict}`}>{prefix ? `${prefix} · ` : ''}{candidate.explain}</p>
      {candidate.pills.length > 0 && (
        <div className="inspect-pills">
          {shown.map((pill) => (
            <span
              key={`${pill.id}-${pill.hidden ? 'end' : 'after'}`}
              className={`inspect-pill ${pill.weight < 0 ? 'negative' : ''} ${pill.hidden ? 'hidden-motif' : ''}`}
              title={`${pill.label}${pill.hidden ? ' — hidden until the end of the engine line' : ' — after the move'} · learned weight ${signed(pill.weight)}`}
            >
              {pill.label} {signed(pill.weight)}{pill.hidden ? ' ·PV' : ''}
            </span>
          ))}
          {more > 0 && <span className="inspect-pill more">+{more} more</span>}
        </div>
      )}
      {families.length > 0 && (
        <div className="inspect-families">
          {families.map((entry) => (
            <span key={entry.name} className={entry.value < 0 ? 'down' : 'up'} title={`w · x for ${entry.name}`}>
              {entry.name} {signed(entry.value)}
            </span>
          ))}
        </div>
      )}
    </div>
  );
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

/**
 * One small vertical band slider: the chance a material error **or a mate** is blocked, keyed by how early the
 * trouble first appears. Vertical because the three of them are one axis (depth), read left to right.
 */
function BandSlider({ label, value, onChange, aria }: {
  label: string; value: number; onChange: (value: number) => void; aria?: string;
}) {
  return (
    <div className="band-slider">
      <span className="band-value">{value}%</span>
      <input
        type="range" min={0} max={100} value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        aria-label={aria ?? `Block chance for a material error or a mate first seen by ${label}`}
      />
      <span className="band-label">{label}</span>
    </div>
  );
}

/** The pieces the picker offers: a king can never be captured, so it is not a debt. */
const CAPTURE_PIECES = ['p', 'n', 'b', 'r', 'q'] as const;
type CapturePiece = (typeof CAPTURE_PIECES)[number];
const PIECE_NAME: Record<CapturePiece, string> = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen' };

/**
 * "What did the opponent's last move take?" — the one thing a FEN cannot say, and the material gate needs it: the
 * root parity is measured *after* their move, so a piece they have just captured is already gone and a line that
 * never wins it back reads as level. The icons are the **mover's own** pieces for exactly that reason.
 *
 * Picking only stages the value (no engine pass on a click), so the caption says when the report below predates the
 * pick — otherwise a click would look like it did nothing.
 */
function CapturedPicker({ color, value, staged, onChange }: {
  color: 'w' | 'b';
  value: string;
  staged: boolean;
  onChange: (piece: string) => void;
}) {
  const debt = captureValue(value);
  return (
    <div className="capture-picker">
      <div className="capture-picker-head">
        <span className="eyebrow">OPPONENT'S LAST MOVE</span>
        <span className="capture-debt">{debt > 0 ? `debt ${pawnsLabel(debt)}` : 'not a capture'}</span>
      </div>
      <div className="capture-options" role="group" aria-label="The opponent's last move was a capture of">
        <button
          type="button"
          className={`capture-option none ${value === '' ? 'active' : ''}`}
          aria-pressed={value === ''}
          aria-label="Just captured: nothing"
          title="The opponent's last move was not a capture (or it is unknown)"
          onClick={() => onChange('')}
        ><X size={12} /></button>
        {CAPTURE_PIECES.map((piece) => (
          <button
            key={piece}
            type="button"
            className={`capture-option ${value === piece ? 'active' : ''}`}
            aria-pressed={value === piece}
            aria-label={`Just captured: ${PIECE_NAME[piece]}`}
            title={`The opponent's last move captured our ${PIECE_NAME[piece]} — every line is then measured from the parity before that capture, so a move that never wins it back is a material error`}
            onClick={() => onChange(value === piece ? '' : piece)}
          >
            <img src={`${import.meta.env.BASE_URL}pieces/${color}${piece.toUpperCase()}.svg`} alt="" />
          </button>
        ))}
      </div>
      <p className={`field-caption capture-note ${staged ? 'stale' : ''}`}>
        {staged
          ? 'Picked — press Inspect to price it. The report below was run without it.'
          : debt > 0
            ? `The gate measures every line from the parity before that capture, and only when the engine's best line wins the material back.`
            : 'A FEN cannot record the last move. If the opponent just captured, pick the piece — otherwise every line is measured from the root.'}
      </p>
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
  /** A book was created or imported here, outside of a bot save. */
  onBookSaved?: (book: BookRecord) => void;
  /** Opened from the library: this bot's model, gate and identity are loaded into the workshop. */
  openBot?: BotProfile | null;
  onPlay: (botId: string) => void;
  /** Delete a saved bot from the library and storage (App confirms, removes and navigates away). */
  onDeleteBot?: (botId: string) => void;
  onOpenLibrary: () => void;
};

export default function BuilderV2({ bots, books, engineReady, notify, onBusy, onWorkspaceChanged, onBookSaved, openBot, onPlay, onDeleteBot, onOpenLibrary }: Props) {
  const [draft, setDraft] = useState<BotProfile>(() => openBot ? structuredClone(openBot) : blankV2Bot());
  const [rawPgn, setRawPgn] = useState('');
  const [sourceLabel, setSourceLabel] = useState('');
  const [parsedGames, setParsedGames] = useState<ParsedGame[] | null>(null);
  const [targetPlayer, setTargetPlayer] = useState('');
  const [sampleMode, setSampleMode] = useState<SampleMode>('player');
  const [sampleCount, setSampleCount] = useState(80);
  const [skipMoves, setSkipMoves] = useState(12);
  const [cfg, setCfg] = useState<V2FeatureConfig>(openBot?.modelV2?.cfg ?? V2_CFG_ALL);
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
  // Matches the save-time auto-book at the default SKIP MOVES of 12 (2 × 12 − 2), so a hand-generated book
  // and the automatic one cover the same window rather than leaving one Black ply to the model.
  const [maxBookPly, setMaxBookPly] = useState(22);
  const [targetOnly, setTargetOnly] = useState(true);
  // Polyglot `-min-game`: keep a book move only if the sampled population played it at least this many times.
  const [minBookCount, setMinBookCount] = useState(1);
  const [bookBusy, setBookBusy] = useState(false);
  const [inspectFen, setInspectFen] = useState(START_FEN);
  const [inspectCapture, setInspectCapture] = useState('');
  /** The capture debt the report on screen was actually built with — so a new pick can be shown as "not priced yet". */
  const [inspectDebtUsed, setInspectDebtUsed] = useState(0);
  /**
   * The move a game actually played here, as typed (SAN or UCI). A FEN cannot carry it, and the pool is a top-N
   * slice of the engine's ranking — in a lost position every move scores within noise, so the played move can sit
   * outside the list entirely — so pinning it is the only way a report can explain it.
   */
  const [inspectPlayed, setInspectPlayed] = useState('');
  /** The played move (UCI) the report on screen was built with, so a new pin can be shown as "not priced yet". */
  const [inspectPlayedUsed, setInspectPlayedUsed] = useState('');
  const [inspectFlip, setInspectFlip] = useState(false);
  const [inspectBusy, setInspectBusy] = useState(false);
  const [inspection, setInspection] = useState<V2Inspection | null>(null);
  const [fenCopied, setFenCopied] = useState(false);
  /**
   * Held-out positions with the player's move, the model's pick and whether that move is inside the model's
   * 75 % set. Re-derived from the samples this build analysed (never persisted on the bot), so the table and
   * the report above it are the same measurement.
   */
  const [heldOut, setHeldOut] = useState<AgreementRow[]>([]);
  const cancelRef = useRef(false);

  /** The saved profile this workshop was opened on, if any — kept for the source caption only. */
  const openedFrom = openBot ? `${openBot.source || 'Saved profile'} · ${openBot.samplesAnalyzed} positions` : '';
  const model = draft.modelV2;
  /**
   * The gate values the bot will actually play with: an explicit slider wins, the model's frozen calibration
   * fills the rest — exactly the rule `gateConfigFor` applies at play time. Defaulting the *display* to 0/20
   * would label a fitted 50 % leak as 0 % and make the inspector look like it ignored the slider.
   */
  const calibration = model?.calibration;
  const floorValue = draft.tuning.modelFloor ?? Math.round(calibration?.floor ?? 20);
  const leakValue = draft.tuning.modelLeak ?? Math.round((calibration?.leak ?? 0) * 100);
  const blindnessValue = draft.tuning.modelBlunderLevel ?? Math.round((calibration?.blunderLevel ?? 0) * 50);
  // The material gate: floor 0 means off, and the bands are the documented 100 / 80 / 60 defaults.
  const materialFloorValue = draft.tuning.modelMaterialFloor ?? 0;
  const materialGate4 = draft.tuning.modelMaterialGate4 ?? 100;
  const materialGate8 = draft.tuning.modelMaterialGate8 ?? 80;
  const materialGate12 = draft.tuning.modelMaterialGate12 ?? 60;
  // Win-sight bands: 0 is "off" and is what a profile saved before the fields existed carries.
  const winSeen4 = draft.tuning.modelWinSeen4 ?? 0;
  const winSeen8 = draft.tuning.modelWinSeen8 ?? 0;
  const winSeen12 = draft.tuning.modelWinSeen12 ?? 0;
  const selector: SampleSelector = sampleMode === 'player'
    ? { mode: 'player', name: targetPlayer.trim() }
    : { mode: sampleMode };
  /** A FEN is only worth drawing when chess.js can read it. */
  const inspectBoard = (() => {
    try { return new Chess(inspectFen); } catch { return null; }
  })();

  useEffect(() => () => { cancelRef.current = true; }, []);

  function update(updates: Partial<BotProfile>) {
    setDraft((current) => ({ ...current, ...updates }));
  }

  /** "New model bot" starts from scratch: the draft, the loaded PGN, the report and the inspector all reset. */
  function resetWorkshop() {
    setDraft(blankV2Bot());
    setRawPgn('');
    setParsedGames(null);
    setSourceLabel('');
    setTargetPlayer('');
    setProgress(0);
    setStage('');
    setInspection(null);
    setInspectFen(START_FEN);
    setInspectCapture('');
    setInspectDebtUsed(0);
    setInspectPlayed('');
    setInspectPlayedUsed('');
    setHeldOut([]);
  }

  /**
   * The typed played move as UCI, resolved on a throwaway board (SAN such as `Nf4`, or long algebraic such as
   * `e2f4`). `undefined` means "not pinned", `null` means it cannot be read or is not legal here.
   */
  function playedUci(text: string): string | undefined | null {
    const trimmed = text.trim();
    if (!trimmed) return undefined;
    if (!inspectBoard) return null;
    try {
      const probe = new Chess(inspectBoard.fen());
      const move = probe.move(trimmed);
      if (move) return `${move.from}${move.to}${move.promotion ?? ''}`;
    } catch { /* fall through to the long-algebraic form */ }
    const long = trimmed.toLowerCase().replace(/[^a-h1-8qrbn]/g, '');
    if (long.length >= 4) {
      try {
        const probe = new Chess(inspectBoard.fen());
        const move = probe.move({ from: long.slice(0, 2), to: long.slice(2, 4), promotion: long[4] });
        if (move) return `${move.from}${move.to}${move.promotion ?? ''}`;
      } catch { /* not legal either */ }
    }
    return null;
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
        ? await fetchLichessGames(handle.trim(), rated, speeds, limit, {
            // The button keeps one short label; the count rides the stage line under it.
            onProgress: (games) => setStage(`Lichess — ${games} games`),
            onWait: (_attempt, waitMs) => setStage(`Lichess asked us to wait ${Math.round(waitMs / 1000)}s`),
          })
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
      setHeldOut(heldOutAgreementRows(analysed, fitted));
      const counted = available > samples.length ? `${samples.length} of ${available}` : `${samples.length}`;
      notify(`Model v2 fitted on ${counted} positions from ${matchingGames} games. Save the bot to keep it.`);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'The build failed.', true);
    } finally {
      analyzer?.dispose();
      markBusy('');
    }
  }
  /** Resolve the games a book is built from: the parsed collection, or a fresh parse of the loaded PGN. */
  async function bookGames(): Promise<ParsedGame[]> {
    const games = parsedGames ?? (await parsePgnCollection(rawPgn)).games;
    setParsedGames(games);
    return games;
  }

  /**
   * The explicit opening-book builder, the same technique as the v1 builder: only the sampled moves — so the
   * book covers exactly the opening the model never sees — up to a chosen ply.
   */
  async function generateBook() {
    if (!rawPgn.trim()) return notify('Load a PGN collection first: the book is built from those games.', true);
    if (targetOnly && sampleMode === 'player' && !targetPlayer.trim()) return notify('Enter the target player, or turn off Target only.', true);
    setBookBusy(true);
    try {
      const games = await bookGames();
      const name = `${draft.name.trim() || sampleSelectorLabel(selector)} · opening`;
      const book = createBook(games, name, Math.max(1, Math.min(80, maxBookPly)), targetOnly ? selector : null, minBookCount);
      await saveBook(book);
      onBookSaved?.(book);
      setDraft((current) => ({ ...current, bookId: book.id }));
      notify(`${book.name} created and attached (${book.entryCount} moves${minBookCount > 1 ? ` · each played ≥ ${minBookCount}×` : ''}). Save the bot to keep the link.`);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not generate the book.', true);
    } finally { setBookBusy(false); }
  }

  /** Import a Polyglot .bin and attach it, without a detour through the Books screen. */
  async function importBookFiles(files: FileList | null) {
    if (!files?.length) return;
    try {
      const imported: BookRecord[] = [];
      for (const file of Array.from(files)) {
        if (!file.name.toLowerCase().endsWith('.bin')) throw new Error('Select a Polyglot .bin file.');
        const data = await file.arrayBuffer();
        const book: BookRecord = {
          id: crypto.randomUUID(), name: file.name.replace(/\.bin$/i, ''), data, ...inspectBook(data),
          source: 'Uploaded .bin', createdAt: new Date().toISOString(),
        };
        await saveBook(book);
        imported.push(book);
      }
      imported.forEach((book) => onBookSaved?.(book));
      setDraft((current) => ({ ...current, bookId: imported[0].id }));
      notify(`${imported.length} Polyglot book${imported.length === 1 ? '' : 's'} added and attached.`);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not import that book.', true);
    }
  }

  function copyInspectFen() {
    const fen = inspectBoard?.fen() ?? inspectFen;
    navigator.clipboard?.writeText(fen).then(() => {
      setFenCopied(true);
      window.setTimeout(() => setFenCopied(false), 1600);
    }, () => notify('Could not copy the FEN.', true));
  }

  /**
   * One ranked pass through the pipeline the bot actually plays, reported step by step: the model's weights,
   * the repetition discount, the gate's verdict and the feature families behind each score.
   */
  async function inspectNow() {
    if (!model) return notify('Build the model first, then inspect a position.', true);
    if (!engineReady) return notify('Start Stockfish first: the inspection needs its ranked lines.', true);
    if (!inspectBoard) return notify('That FEN is not a legal position.', true);
    if (inspectBoard.isGameOver()) return notify('That position is already over — there is no move to weigh.', true);
    // Pinned before any search starts: an unreadable or illegal pin must not cost a pass.
    const played = playedUci(inspectPlayed);
    if (played === null) return notify('That move is not legal in this position.', true);
    setInspectBusy(true);
    const analyzer = new PostGameAnalyzer();
    // What the opponent's last move took, if the board's picker says it was a capture. Read once, and remembered, so
    // the picker can tell the user when the report on screen no longer includes it.
    const materialDebt = captureValue(inspectCapture);
    try {
      const fen = inspectBoard.fen();
      const result = await inspectV2Position({
        fen,
        model,
        analyser: browserAnalyser(analyzer, INSPECT_MS),
        randomness: draft.tuning.randomness,
        floor: floorValue,
        leakPercent: leakValue,
        blunderLevelPercent: blindnessValue,
        repeatPenaltyPercent: draft.tuning.modelRepeatPenalty,
        materialFloorPercent: materialFloorValue,
        materialGate4,
        materialGate8,
        materialGate12,
        winSeen4,
        winSeen8,
        winSeen12,
        // Without it a line that fails to win the piece back reads as level from a root that already excludes it.
        materialDebt,
        // The move the game played is priced whether or not this pass ranks it (a pool is a top-N slice, and in a
        // lost position which N comes back is partly order) — without it the report cannot explain the move at all.
        ...(played ? { playedMove: played } : {}),
        // The same extra candidates the bot asks its engine for at play time, so the report is the pool the
        // bot really sees (10 MultiPV lines + up to `model.discover` discovered ones).
        discover: model.discover,
        // Named in the report: Lite and Full disagree about the best move in sharp positions, so a report is
        // only comparable with a game move decided on the same build.
        engineBuild: getEngineBuildPreference(),
      });
      setInspection(result);
      setInspectFen(fen);
      setInspectDebtUsed(materialDebt);
      setInspectPlayedUsed(played ?? '');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not inspect that position.', true);
    } finally {
      analyzer.dispose();
      setInspectBusy(false);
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
        // A workshop that holds a model must save it *as the policy*: a profile can carry a valid model with the
        // flag missing, and then its card and inspector would say "model v2" while it played the old pipeline.
        tuning: { ...draft.tuning, ...(draft.modelV2 ? { policy: 'v2' as const } : {}) },
        ...(asNew ? { rating: 1500, games_played: 0 } : {}),
      };
      // The opening book covers the moves the model never saw, so the two cannot overlap or leave a gap.
      let book: BookRecord | undefined;
      if (!bot.bookId && parsedGames?.length) {
        try {
          // Same population as the model: a book of everyone's moves would play lines this bot never learned.
          // The model samples from full move `skip`, i.e. ply 2×skip−2 is its last unsampled ply — a Black
          // hero's move 11 sits on ply 22, so a `−3` book left that one decision with neither a book move
          // nor a fitted position behind it.
          const bookPly = Math.max(2, Math.min(80, skipMoves * 2 - 2));
          const created = createBook(parsedGames, `${bot.name || 'Opening'} · opening`, bookPly, selector);
          await saveBook(created);
          book = created;
          bot = { ...bot, bookId: created.id };
        } catch { /* no book is better than a broken one: the model still plays */ }
      }
      const normalized = normalizeBot(bot);
      await saveBot(normalized);
      setDraft(normalized);
      onWorkspaceChanged(normalized, book);
      // A v2 bot with no book has no repertoire at all: the model never learned the first `skipMoves` moves, so
      // the book is the whole difference between "my opening" and "Stockfish's top choice". Silence here was
      // exactly how a saved bot came to answer 1. e4 with the engine's ...e5 instead of the player's ...c5.
      notify(normalized.bookId
        ? `Saved ${botUsername(normalized)}.`
        : `Saved ${botUsername(normalized)}. No opening book: every move comes from the model, which never learned the first ${skipMoves} moves.`);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not save this bot.', true);
    } finally { markBusy(''); }
  }

  const report = model?.report;
  const attachedBook = books.find((book) => book.id === draft.bookId);
  /**
   * A book records the population it was built from in `source`: `PGN / <player>`, `PGN / All players`,
   * `PGN collection` (Target only off) or `Uploaded .bin`. A book of everyone's moves plays everyone's
   * moves, which reads exactly like "my repertoire was ignored" — so say it before the game, not after.
   */
  const mixedBook = attachedBook && /(All players|collection)/i.test(attachedBook.source) ? attachedBook.source : '';
  /**
   * What the attached book would play in the inspected position. A book move is played instantly and
   * never scored by the model, so when this is non-empty the report below is not what decides the
   * move — which is also the fastest way to check that a book holds the target's own repertoire.
   */
  const bookHere = (() => {
    if (!attachedBook || !inspectBoard) return [];
    try { return bookOptions(attachedBook, inspectBoard.fen(), inspectBoard.moves({ verbose: true })); }
    catch { return []; }
  })();
  const bookHereWeight = bookHere.reduce((sum, choice) => sum + choice.weight, 0);
  const topWeight = Math.max(0.01, ...(report?.topMotifs ?? []).map((entry) => Math.abs(entry.weight)));
  /**
   * The distribution view of the agreement numbers. `undefined` on a report saved before 2026-12-07 — the
   * block is additive, so an older bot still renders its four original cells.
   */
  const agreement = report?.agreement;
  const ladder = agreement?.coverage ?? [];
  const pointAt = (mass: number) => ladder.find((point) => Math.abs(point.mass - mass) < 1e-9);
  const cover75 = pointAt(0.75);

  /**
   * Export the *bot*, not just its weights: the model's own fields stay at the top level (so a probe or an older build
   * still reads a valid `V2Model`) and one `bot` block carries the identity and the gate — the win floor, leak,
   * blindness, the material floor and its three bands, the win-sight bands and the move randomness. A model file alone
   * played with *someone else's* defaults, which is what made a shared bot behave differently from the builder.
   */
  function exportBot() {
    if (!draft.modelV2) return;
    const slug = (draft.name || 'model').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    const file = sharedBotFile(draft.modelV2, { name: draft.name, description: draft.description, tuning: draft.tuning });
    downloadFile(JSON.stringify(file, null, 2), `${slug}-bot-v2.json`, 'application/json');
    notify('Exported the bot: model plus the play style sliders that decide its moves.');
  }

  /**
   * Import a shared bot (or a bare model file). The gate is merged over the current draft and `normalizeBot` clamps it,
   * so the bot that lands in play is exactly the one in the file; a bare model keeps the sliders on screen and says so.
   */
  async function importBotFile(files: FileList | null) {
    if (!files?.length) return;
    try {
      const text = await files[0].text();
      const parsed = readSharedBotFile(JSON.parse(text));
      setDraft((current) => normalizeBot({
        ...current,
        modelV2: parsed.model,
        ...(parsed.bot?.name ? { name: parsed.bot.name } : {}),
        ...(parsed.bot?.description ? { description: parsed.bot.description } : {}),
        tuning: { ...current.tuning, ...(parsed.bot?.tuning ?? {}), policy: 'v2' },
      }));
      notify(parsed.bot
        ? `Imported ${parsed.bot.name || 'the shared bot'}: model and play style. Save it to add it to your library.`
        : 'Imported a model-only file: it carries no play style, so the sliders on screen still stand.');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not import that file.', true);
    }
  }

  return (
    <div className="view-content builder-view">
      <Header
        eyebrow="06 / MOVE MODEL · V2"
        title={<>Build how a player <em>chooses</em>.</>}
        description="A learned distribution over Stockfish's own ranked moves, gated to the player's real error rate. Nothing here is shared with the original builder."
        action={<button type="button" className="outline-button" onClick={resetWorkshop}><Sparkles size={16} /> New model bot</button>}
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
                <label className="form-field"><span>GAMES</span><input type="number" min="1" max="5000" value={limit} onChange={(event) => setLimit(Number(event.target.value))} /></label>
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
            <p className="field-caption wrap">The first {skipMoves} moves are the opening book's job, so they are never sampled — a book move is not a decision. That trimmed window is a <strong>training</strong> window only: the book itself is always generated from <strong>ply 1</strong>. A quarter of the games is held out and never trained on, so the agreement below is honest.</p>
            {openedFrom && <p className="field-caption">Opened from your library: {openedFrom}. The frozen model, its motif order and its gate are loaded as saved — add a PGN above only if you want to rebuild it.</p>}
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
                {agreement && ladder.length > 0 && (
                  <>
                    <div className="calib-stats">
                      <div><strong>{Math.round((cover75?.share ?? 0) * 100)}%</strong><span>Played move inside the 75 % set</span></div>
                      <div><strong>{(cover75?.setSize ?? 0).toFixed(1)}</strong><span>Moves that set holds</span></div>
                      <div><strong>{Math.round(agreement.inPool * 100)}%</strong><span>Played move in the pool at all (ceiling)</span></div>
                      <div><strong>{agreement.played === undefined ? '—' : `${Math.round(agreement.played * 100)}%`}</strong><span>Bot as played (gate + draw)</span></div>
                    </div>
                    <p className="calib-meta">
                      Coverage by weight: {ladder.map((point) => `${Math.round(point.mass * 100)}% → ${Math.round(point.share * 100)}% (${point.setSize.toFixed(1)} moves)`).join(' · ')}.
                      The played move sits {agreement.meanHeroRank.toFixed(1)} down the weight list on average, holding {Math.round(agreement.meanHeroProb * 100)}% of the model's probability.
                    </p>
                    <p className="calib-meta">
                      “Picks the player’s move” is the strict test — the top weight has to be the move itself, and with several near-equal moves that is close to a coin flip. The set figures are the same question asked honestly: take moves from the top of the weight list until they carry 50 / 75 / 90 % of the model’s probability, and ask whether the played move is in that group. A model that ranks like its player keeps the played move inside the group even when it prefers another move.
                    </p>
                  </>
                )}
              </div>

              {heldOut.length > 0 && (
                <div className="sf-fit-card">
                  <div className="motif-results-header"><span>HELD-OUT DRAW</span><span>{heldOut.length} positions the model never trained on · click a row to load it into the inspector</span></div>
                  <div style={{ maxHeight: 360, overflow: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                      <thead>
                        <tr style={{ opacity: 0.6 }}>
                          {['Move', 'Player played', 'Model picks', 'In the 75 % set'].map((head) => (
                            <th key={head} style={{ textAlign: 'left', fontWeight: 500, padding: '2px 4px' }}>{head}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {heldOut.slice(0, 200).map((row) => {
                          const same = row.bestSan === row.san;
                          return (
                            <tr
                              key={row.id}
                              onClick={() => { setInspectFen(row.fen); setInspectPlayed(row.uci); }}
                              style={{ cursor: 'pointer', borderTop: '1px solid rgba(255,255,255,0.06)', background: same ? 'rgba(52,211,153,0.08)' : undefined }}
                            >
                              <td style={{ padding: '2px 4px', opacity: 0.65 }}>{row.moveNo}{row.color === 'w' ? '.' : '…'}</td>
                              <td style={{ padding: '2px 4px' }}>{row.san}{row.rank === 0 ? ' · off-list' : ''}</td>
                              <td style={{ padding: '2px 4px' }}>{row.bestSan} {same ? '✓' : '✗'}</td>
                              <td style={{ padding: '2px 4px', color: row.covered75 ? '#6ee7b7' : undefined }}>{row.covered75 ? '✓' : '✗'}{row.rank > 0 ? ` rank ${row.rank}` : ''}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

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
            <SectionHeading number="06" title="Opening book" detail="Book moves are played instantly and never scored by the model, so the book must cover exactly the opening the model never learned." />
            <div className="book-select-row">
              <label className="form-field">
                <span>ATTACHED POLYGLOT BOOK</span>
                <select value={draft.bookId || ''} onChange={(event) => update({ bookId: event.target.value || null })}>
                  <option value="">No book / model from move one</option>
                  {books.map((book) => <option value={book.id} key={book.id}>{book.name}</option>)}
                </select>
              </label>
              <label className="outline-button compact upload-book">
                <Upload size={15} /> Upload .bin
                <input type="file" accept=".bin" hidden onChange={(event) => { void importBookFiles(event.target.files); event.target.value = ''; }} />
              </label>
            </div>
            <div className="generate-row">
              <div>
                <strong>Make a book from these PGNs</strong>
                <span>Only the sampled moves{sampleMode === 'player' ? ` (${targetPlayer.trim() || 'one player'})` : ` (${sampleSelectorLabel(selector)})`}, or every move in the collection.</span>
              </div>
              <div className="generate-options">
                <label className="mini-field">MAX PLY <input type="number" min="1" max="80" value={maxBookPly} onChange={(event) => setMaxBookPly(Number(event.target.value))} /></label>
                <label className="mini-field" title="Keep a book move only if the sampled players played it at least this many times from the same position (Polyglot's -min-game). 1 keeps every move; 2+ drops one-off novelties.">MIN TIMES PLAYED <input type="number" min="1" max="99" value={minBookCount} onChange={(event) => setMinBookCount(Math.max(1, Math.min(99, Number(event.target.value) || 1)))} /></label>
                <label className="checkbox-field"><input type="checkbox" checked={targetOnly} onChange={(event) => setTargetOnly(event.target.checked)} /> Target only</label>
                <button className="text-action" type="button" onClick={generateBook} disabled={!rawPgn || bookBusy || !!busy}>
                  {bookBusy ? <LoaderCircle className="spin" size={15} /> : null} Generate .bin <ArrowRight size={15} />
                </button>
              </div>
            </div>
            {attachedBook && <p className="attached-note"><Check size={15} /> Attached: {attachedBook.name} · {attachedBook.entryCount.toLocaleString()} moves · built from {attachedBook.source}</p>}
            {mixedBook && (
              <p className="attached-note warn">
                <Info size={15} />
                <span>That book was built from <strong>{mixedBook}</strong>, so the opponents' moves are in it too: it plays the collection's opening, not one player's. Regenerate it with <strong>Target only</strong> ticked.</span>
              </p>
            )}
            <p className="field-caption wrap">
              A book always starts at <strong>ply 1</strong> — SKIP MOVES never trims its beginning, it only decides where the book ends and the model takes over. The model decides from move {skipMoves}, so saving without a book builds one from ply 1 to ply {Math.max(2, Math.min(80, skipMoves * 2 - 2))} out of the same sampled population: no overlap, no gap.
              {' '}<strong>MIN TIMES PLAYED</strong> applies the polyglot <em>-min-game</em> filter here: a move the sampled players made fewer than that many times from a position is dropped, so a one-off novelty stays out. The automatic save-time book ignores it and keeps every sampled move, so it never leaves a hole before the model takes over.
            </p>
          </section>

          <section className="builder-section">
            <SectionHeading number="07" title="Play style" detail="How the model is drawn from, and how far it may stray. The gate values above are measured; these sliders override them, and the inspector below reports the chance each move is played, so a change here is visible there." />
            <div className="slider-grid">
              <Slider
                label="Move randomness" value={draft.tuning.randomness ?? 55}
                display={`T ${(0.5 + 1.5 * ((draft.tuning.randomness ?? 55) / 100)).toFixed(2)}`}
                hint="Temperature over the learned probabilities. 0 always plays the model's most likely move; 100 flattens it."
                onChange={(value) => updateTuning({ randomness: value })}
              />
              <Slider
                label="Blunder floor" value={floorValue}
                display={`${Math.round(floorValue)}% win`}
                hint="Moves that give up more than this are removed. Lower = more of the player's real mistakes survive."
                onChange={(value) => updateTuning({ modelFloor: value })}
              />
              <Slider
                label="Leak through the floor" value={leakValue}
                display={`${Math.round(leakValue)}%`}
                hint="How often a below-floor move is played anyway, because a win% model cannot see everything a human misses."
                onChange={(value) => updateTuning({ modelLeak: value })}
              />
              <Slider
                label="Motif blindness" value={blindnessValue}
                display={`${(blindnessValue / 50).toFixed(2)}×`}
                hint="How often the bot misses a refutation that only appears at the end of the engine's line. 0 never misses it."
                onChange={(value) => updateTuning({ modelBlunderLevel: value })}
              />
              <Slider
                label="Repetition penalty" value={draft.tuning.modelRepeatPenalty ?? 20}
                display={`×${((100 - (draft.tuning.modelRepeatPenalty ?? 20)) / 100).toFixed(2)}`}
                hint="Discount applied to a move that recreates an earlier position. The player repeats rarely; a memoryless model would shuffle."
                onChange={(value) => updateTuning({ modelRepeatPenalty: value })}
              />
              <Slider
                label="Material error floor" value={materialFloorValue}
                display={materialFloorValue === 0 ? 'off' : `${materialFloorValue}% win`}
                hint="A move that gives up at least this much win% AND whose engine line ends down material is a material error; the bands below decide how often it is blocked. Same units as the blunder floor. 0 leaves material alone."
                onChange={(value) => updateTuning({ modelMaterialFloor: value })}
              />
            </div>
            <div className="material-bands">
              <div className="material-bands-head">
                <strong>Error bands</strong>
                <span>chance a material error or a mate is blocked</span>
              </div>
              <div className="band-row">
                <BandSlider label="PLY 4" value={materialGate4} onChange={(value) => updateTuning({ modelMaterialGate4: value })} />
                <BandSlider label="PLY 8" value={materialGate8} onChange={(value) => updateTuning({ modelMaterialGate8: value })} />
                <BandSlider label="PLY 12" value={materialGate12} onChange={(value) => updateTuning({ modelMaterialGate12: value })} />
              </div>
              <p className="field-caption wrap">
                Where the trouble first shows in the engine's line decides the band: on or before ply 4 the player sees it, so it is blocked {materialGate4}% of the time; something that only comes due by ply 8 is blocked {materialGate8}%, and by ply 12 {materialGate12}% — the rest is played, because a human misses what is far away.
                {' '}These bands govern both a material error (where the deficit first appears) and a mate, by its distance — mated in 1–2 moves is ply ≤ 4, in 3–4 is ≤ 8, in 5 or more is ≤ 12 — and neither needs the material floor above: a mate is banded either way. A line that dips and gives the material back before its end is not a material error, and when a line is both mated and a material error the stricter band decides.
              </p>
            </div>
            <div className="material-bands win-bands">
              <div className="material-bands-head">
                <strong>Win bands (attacking)</strong>
                <span>chance a win is seen — a seen win is played outright</span>
              </div>
              <div className="band-row">
                <BandSlider
                  label="PLY 4" value={winSeen4}
                  aria="Chance the player sees a win first visible by PLY 4"
                  onChange={(value) => updateTuning({ modelWinSeen4: value })}
                />
                <BandSlider
                  label="PLY 8" value={winSeen8}
                  aria="Chance the player sees a win first visible by PLY 8"
                  onChange={(value) => updateTuning({ modelWinSeen8: value })}
                />
                <BandSlider
                  label="PLY 12" value={winSeen12}
                  aria="Chance the player sees a win first visible by PLY 12"
                  onChange={(value) => updateTuning({ modelWinSeen12: value })}
                />
              </div>
              <p className="field-caption wrap">
                The mirror of the error bands: a line that ends a pawn (or more) up — held to the end, not a gain given back — or that mates is a <em>win</em>, and the ply at which it first shows is how hard it is to spot. When the player sees it, that winning move is played outright (<strong>100 %</strong>, whatever the weights, the leak or the temperature say); when they miss it, nothing changes and the usual distribution stands. The bands are read from the ply at which the <em>best</em> winning line's gain first appears: 1–2 plies is PLY 4, 3–4 is PLY 8, 5 or more is PLY 12. Attack is easier than defence, so these sit above the error bands — a player finds the tactic far more often than they spot the refutation. <strong>0 %</strong> never forces, which is what every bot saved before this control plays.
              </p>
            </div>
          </section>

          <section className="builder-section last-section">
            <SectionHeading number="08" title="Inspect a position" detail={`Paste a FEN and watch this model decide. Same pipeline the bot plays: one ranked Stockfish pass${model?.discover ? `, up to ${model.discover} discovered extras` : ''}, the learned weights and the realism gate — reported candidate by candidate. A full report takes a few seconds.`} />
            <div className="inspect-form">
              <label className="form-field inspect-fen">
                <span>FEN</span>
                <input value={inspectFen} onChange={(event) => setInspectFen(event.target.value)} spellCheck={false} placeholder="rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1" />
              </label>
              <button type="button" className="secondary-button analyze-button" onClick={inspectNow} disabled={inspectBusy || !model || !engineReady || !!busy}>
                {inspectBusy ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={17} />}{inspectBusy ? 'Inspecting' : 'Inspect'}
              </button>
              <button type="button" className="small-action" onClick={copyInspectFen}><Copy size={15} /><span>{fenCopied ? 'Copied' : 'Copy FEN'}</span></button>
              <button type="button" className="small-action" onClick={() => setInspectFen(START_FEN)}><RotateCcw size={15} /><span>Start</span></button>
            </div>
            {!inspectBoard && <p className="field-caption">That FEN cannot be read yet — paste a complete position.</p>}
            {!model && <p className="field-caption">The inspector uses this workshop's model: build one above, or open a v2 bot from the library.</p>}
            {!engineReady && <p className="field-caption">Stockfish is not ready: the inspector needs its ranked lines.</p>}
            {bookHere.length > 0 && (
              <p className="inspect-book">
                <Info size={13} />
                <span>
                  <strong>Opening book plays here</strong> ({attachedBook?.name}): {bookHere
                    .slice()
                    .sort((a, b) => b.weight - a.weight)
                    .map((choice) => `${choice.move.san} ×${choice.weight}${bookHere.length > 1 ? ` (${pct(choice.weight / bookHereWeight)})` : ''}`)
                    .join(' · ')}. The book decides this move — the model below only plays once the book runs out.
                </span>
              </p>
            )}
            <div className="inspect-grid">
              <div className="inspect-board">
                <div className="inspect-board-head">
                  <span className="eyebrow">{inspectBoard ? `${inspectBoard.turn() === 'w' ? 'WHITE' : 'BLACK'} TO MOVE` : 'NO POSITION'} · {inspection ? inspection.phase : 'uninspected'}</span>
                  <button type="button" className="board-tool" onClick={() => setInspectFlip((value) => !value)}><RotateCcw size={14} /> Flip</button>
                </div>
                {inspectBoard
                  ? <ChessBoard position={inspectBoard} humanColor="w" orientation={inspectFlip ? 'b' : 'w'} canMove={false} onMove={() => {}} />
                  : <div className="inspect-board-empty">Paste a FEN to draw it.</div>}
                {inspection && (() => {
                  const favourite = inspection.candidates[inspection.favouriteIndex];
                  return favourite ? (
                    <p className="field-caption">
                      Most likely here: <strong>{favourite.san}</strong>, played {pct(favourite.playWeight)} of the time
                      {inspection.summary.repeatCount ? ` · ${inspection.summary.repeatCount} repetition${inspection.summary.repeatCount === 1 ? '' : 's'} discounted` : ''}.
                    </p>
                  ) : null;
                })()}
                {/* The one thing a pasted FEN cannot say. Under the board, because it is about what just happened on it. */}
                {inspectBoard && (
                  <CapturedPicker
                    color={inspectBoard.turn()}
                    value={inspectCapture}
                    staged={inspection !== null && captureValue(inspectCapture) !== inspectDebtUsed}
                    onChange={setInspectCapture}
                  />
                )}
                {/* The other thing a FEN cannot say: which move the game played. Pinned so the report can price it
                    even when this pass does not rank it — a pool is a top-N slice of the engine's own order. */}
                {inspectBoard && (
                  <div className="capture-picker">
                    <div className="capture-picker-head">
                      <span className="eyebrow">MOVE ACTUALLY PLAYED</span>
                      <span className="capture-debt">
                        {inspectPlayed.trim() === '' ? 'not pinned' : playedUci(inspectPlayed) ?? 'not legal here'}
                      </span>
                    </div>
                    <input
                      className="capture-input"
                      value={inspectPlayed}
                      onChange={(event) => setInspectPlayed(event.target.value)}
                      spellCheck={false}
                      placeholder="e.g. Nf4 or e2f4"
                      aria-label="The move the game actually played in this position, in SAN or UCI"
                    />
                    <p className={`field-caption capture-note ${inspection && inspectPlayed.trim() !== '' && playedUci(inspectPlayed) !== inspectPlayedUsed ? 'stale' : ''}`}>
                      {inspection && inspectPlayedUsed && playedUci(inspectPlayed) === inspectPlayedUsed
                        ? 'Priced in the report below — its row reads “played”, whatever rank this pass gave it.'
                        : inspection && inspectPlayed.trim() !== '' && playedUci(inspectPlayed) !== inspectPlayedUsed
                          ? 'Pinned — press Inspect to price it. The report below was built without it.'
                          : 'A pasted FEN carries no game move. Pin the move that was played and press Inspect: it is priced even when this pass does not rank it.'}
                    </p>
                  </div>
                )}
              </div>
              <div className="inspect-report">
                {!inspection || !model ? (
                  <p className="side-empty">Run an inspection to see the model's weights, the gate's verdicts and the motifs behind them.</p>
                ) : (
                  <>
                    <div className="calib-stats inspect-stats">
                      <div><strong>{inspection.summary.n}</strong><span>Candidates</span></div>
                      <div><strong>{inspection.summary.baseWin.toFixed(1)}%</strong><span>Best line win (the base)</span></div>
                      <div><strong>{inspection.summary.withinFloor}</strong><span>Inside {inspection.summary.floor}% floor</span></div>
                      <div><strong>{inspection.summary.blunderGated}</strong><span>Blunder gated</span></div>
                      {inspection.summary.materialFloor > 0 && (
                        <div><strong>{inspection.summary.materialErrors}</strong><span>Material errors{inspection.summary.materialGated ? ` (${inspection.summary.materialGated} blocked)` : ''}</span></div>
                      )}
                      {inspection.summary.materialUnread > 0 && (
                        <div><strong>{inspection.summary.materialUnread}</strong><span>Lines too short to read</span></div>
                      )}
                      {inspection.summary.mateGated > 0 && (
                        <div><strong>{inspection.summary.mateGated}</strong><span>Mated lines{inspection.summary.mateBlocked ? ` (${inspection.summary.mateBlocked} blocked)` : ''}</span></div>
                      )}
                      {inspection.summary.conversions > 0 && (
                        <div><strong>{inspection.summary.conversions}</strong><span>Win converted</span></div>
                      )}
                      <div><strong>T {inspection.summary.temperature.toFixed(2)}</strong><span>Temperature</span></div>
                    </div>
                    <p className="inspect-favourite">
                      Play chance (d{inspection.summary.engineDepth} × {inspection.summary.engineLines} lines, {inspection.summary.draws} gate draws
                      {inspection.summary.leaked ? `, ${inspection.summary.leaked} below-floor move${inspection.summary.leaked === 1 ? '' : 's'} can leak in` : ''}): {inspection.candidates
                        .filter((candidate) => candidate.playWeight > 0)
                        .slice()
                        .sort((a, b) => b.playWeight - a.playWeight)
                        .map((candidate) => `${candidate.san} ${pct(candidate.playWeight)}`)
                        .join(' · ') || 'empty'}
                    </p>
                    <div className="inspect-rows">
                      {inspection.candidates.map((candidate) => (
                        <InspectRow key={candidate.uci} candidate={candidate} favourite={candidate.index === inspection.favouriteIndex} />
                      ))}
                    </div>
                    <div className="inspect-summary">
                      {inspection.notes.map((note) => <p key={note}><Info size={13} />{note}</p>)}
                    </div>
                  </>
                )}
              </div>
            </div>
          </section>
        </div>
        <aside className="builder-side">
          <div className="side-title"><span className="eyebrow">MODEL V2</span><span>{model ? 'FROZEN' : 'NOT BUILT'}</span></div>
          {model ? (
            <div className="builder-aside-note">
              <h3>{Math.round(model.report.holdoutAgreement * 100)}% honest agreement</h3>
              <p>
                {model.report.agreement?.coverage.length
                  ? `${Math.round((model.report.agreement.coverage.find((point) => Math.abs(point.mass - 0.75) < 1e-9)?.share ?? 0) * 100)}% of the moves it was tested on sit inside its 75% weight set. `
                  : ''}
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
          {model && draft.tuning.policy !== 'v2' && (
            <p className="side-empty">This profile carries a model but its policy flag is missing, so it would play the original pipeline. Saving it from here sets the flag.</p>
          )}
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
            <button type="button" className="outline-button" onClick={exportBot} disabled={!model}><Download size={16} /> Share bot (.json)</button>
            <label className="outline-button" title="Import a shared bot file: the model plus the play style sliders. A model-only file still loads.">
              <Upload size={16} /> Import bot
              <input
                type="file"
                accept=".json,application/json"
                hidden
                onChange={(event) => { void importBotFile(event.target.files); event.target.value = ''; }}
              />
            </label>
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
          {/* A saved bot can be removed from here: the v1 builder footer never shows for a v2 bot, so without
              this there was no way to delete one. Shown only once the draft is actually on a saved record. */}
          {onDeleteBot && bots.some((bot) => bot.id === draft.id) && (
            <button type="button" className="delete-link" onClick={() => onDeleteBot(draft.id)} disabled={!!busy}>
              <Trash2 size={15} /> Delete bot
            </button>
          )}
        </aside>
      </div>
    </div>
  );
}

