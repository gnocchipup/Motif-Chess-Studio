import { useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties } from 'react';
import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity, ArrowDownToLine, ArrowRight, BookOpen, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp,
  CircleHelp, Clock3, Copy, Download, ExternalLink, FileText, Flag, FolderOpen, HardDrive,
  Info, Layers, Library, LoaderCircle, Pause, Play, Plus, RotateCcw, Save, Shuffle, SlidersHorizontal,
  FlaskConical, Sparkles, Square as StopIcon, Swords, Trash2, Trophy, Upload, Volume2, VolumeX, X, Zap,
} from 'lucide-react';
import BuilderV2 from './components/BuilderV2';
import BotImportDialog from './components/BotImportDialog';
import MassBuilder from './components/MassBuilder';
import MassEdit from './components/MassEdit';
import RatingHistogram from './components/RatingHistogram';
import ChessBoard from './components/ChessBoard';
import GameCharts from './components/GameCharts';
import PuzzleCheck from './components/PuzzleCheck';
import { Header, SectionHeading, StageEditor } from './components/ui';
import { ChartNoAxesCombined } from 'lucide-react';
import { LichessStats } from './components/LichessStats';
import { returning } from './lib/lichessAuth';
import StudyLab, { type PracticeOptions } from './components/StudyLab';
import TournamentView from './components/TournamentView';
import { usePersistentState } from './hooks/usePersistentState';
import { useMediaQuery } from './hooks/useMediaQuery';
import { useStudyRunner, useTournamentRunner } from './hooks/useRunners';
import { DEFAULT_RATING, eloUpdate } from './lib/arena';
import { BrowserEngine, setEngineBuildPreference, type EngineBuild } from './lib/engine';
import { ANALYSIS_DEPTH, buildAnnotatedPgn, PostGameAnalyzer, type GameAnalysisReport } from './lib/gameAnalysis';
import { tagLabel } from './lib/blunderNote';
import { decideBotMove, isV2Bot } from './lib/bot';
import { V2_MIN_BUDGET_MS } from './lib/modelV2/play';
import { runCalibration } from './lib/calibrate';
import { pickRandomMatch, pushRecentOpponent } from './lib/matchmaking';
import { getPositionFeatures, MOTIFS, profilePositions } from './lib/motifs';
import { bookMove, createBook, inspectBook } from './lib/polyglot';
import { clockTag, downloadFile, fetchChessComGames, fetchLichessGames, formatClock, parsePgnCollection, samplePlayerPositions, sampleSelectorLabel, STARTER_PGN, timeControlTag, type SampleMode, type SampleSelector } from './lib/pgn';
import { type BackupHandle, clearBackupHandle, defaultWorkspaceFromJson, exportWorkspace, writeBackupHandle, importWorkspace, loadBackupHandle, loadUser, loadWorkspace, markInitialized, removeBook, removeBot, replaceWorkspace, saveBackupHandle, saveBook, saveBot, saveUser, starterBots } from './lib/storage';
import { finishMove, initialClocks, movesUntilControl, thinkTimeMs, validateTimeControl, type Clocks } from './lib/timing';
import { DEFAULT_TIME_CONTROL, DEFAULT_TUNING, DEFAULT_USER, MAX_MATERIAL_PLY, MAX_TACTICAL_DEPTH, type BookRecord, type BotProfile, type MoveRecord, type ParsedGame, type PgnMove, type TimeControl, type StudySession, type UserProfile, type View } from './lib/types';
import { findPremoveMove, type Premove } from './lib/premove';
import { playMoveSound, unlockMoveSound } from './lib/sound';
import type { PendingHumanGame } from './hooks/useRunners';
import { botUsername, rateFullGame, validUsername } from './lib/identity';
import { applyBotImport, botPack, planBotImport, readBotPackFile, type BotImportBook, type BotImportItem } from './lib/botPack';
import { buildSfFitSamples, fitSfSliders } from './lib/sfFit';
import { QUALITY_BAND_LABEL, QUALITY_BANDS, summarizeQuality } from './lib/playerQuality';
import { collectQualitySamples, QUALITY_DEPTH, QUALITY_LINES } from './lib/qualityAssess';
import { PUZZLES, PUZZLE_SOURCE, runPuzzleSuite } from './lib/puzzleSuite';
import { branchWidthAtPly, breadthAnchorPlies, breadthAtPly, rootWidthFromBreadth, type BreadthKey } from './lib/tactics';
import { materialRootWidth, materialWidthAtPly } from './lib/materialGate';

type GameState = 'setup' | 'playing' | 'paused' | 'finished';

type AutosaveState = { status: 'off' | 'on' | 'needs-permission' | 'error'; name: string; savedAt: string };

const THEME_LABEL: Record<string, string> = {
  mateIn1: 'Mate in 1', mateIn2: 'Mate in 2', fork: 'Forks', pin: 'Pins', skewer: 'Skewers',
  discoveredAttack: 'Discovered attacks', backRankMate: 'Back-rank mates',
};

/** What each sampling choice takes from the collection; shown next to the target selector. */
const SAMPLE_MODE_NOTE: Record<SampleMode, string> = {
  player: '',
  all: 'Every move by both players, so one profile mixes the whole collection.',
  winner: 'Only the moves of the side that won each game. Draws and unfinished games are skipped.',
  loser: 'Only the moves of the side that lost each game. Draws and unfinished games are skipped.',
};

/** Plain-language subject for the calibration copy: "the target player", "the winner", ... */
const SAMPLE_MODE_SUBJECT: Record<SampleMode, string> = {
  player: 'the target player',
  all: 'any player',
  winner: 'the winner',
  loser: 'the loser',
};

type Notice = { message: string; error?: boolean };
type PickerWindow = Window & { showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle> };

/**
 * Where the play screen stops being a two-column desk and becomes a phone. It matches the `max-width: 870px`
 * single-column breakpoint in `index.css`, so the JS layout switch and the CSS stack switch at the same width.
 */
const COMPACT_PLAY_QUERY = '(max-width: 870px)';

const NAV: { id: View; label: string; icon: typeof Swords; /** In the list but not shown in the sidebar (still routable, e.g. a v1 bot opened from the library). */ hidden?: boolean }[] = [
  { id: 'play', label: 'Play a game', icon: Swords },
  { id: 'study', label: 'PGN / FEN study', icon: FlaskConical },
  { id: 'tournament', label: 'Tournament', icon: Trophy },
  { id: 'library', label: 'Bot library', icon: Library },
  // The original (v1) builder is hidden while we move to v2. It is NOT removed — the view, the routing and
  // every v1 bot still work, and a v1 bot opened from the library still lands here. Restore by deleting
  // `hidden: true`.
  { id: 'builder', label: 'Bot builder', icon: SlidersHorizontal, hidden: true },
  { id: 'builder2', label: 'Bot builder v2', icon: Sparkles },
  { id: 'books', label: 'Opening books', icon: BookOpen },
  { id: 'lichess', label: 'Lichess Stats', icon: ChartNoAxesCombined },
  { id: 'storage', label: 'Data & storage', icon: HardDrive },
];

const TIME_PRESETS: { label: string; control: TimeControl }[] = [
  { label: '3+2', control: { primary: { minutes: 3, increment: 2, moves: 'G' }, secondary: { minutes: 3, increment: 2, moves: 'G' } } },
  { label: '5+3', control: { primary: { minutes: 5, increment: 3, moves: 'G' }, secondary: { minutes: 3, increment: 2, moves: 'G' } } },
  { label: '10+0', control: { primary: { minutes: 10, increment: 0, moves: 'G' }, secondary: { minutes: 5, increment: 0, moves: 'G' } } },
  { label: '40/10+5', control: DEFAULT_TIME_CONTROL },
  { label: '40/90+30', control: { primary: { minutes: 90, increment: 30, moves: 40 }, secondary: { minutes: 30, increment: 30, moves: 'G' } } },
];

function isSamePreset(a: TimeControl, b: TimeControl): boolean {
  if (a.primary.minutes !== b.primary.minutes || a.primary.increment !== b.primary.increment || a.primary.moves !== b.primary.moves) return false;
  return a.primary.moves === 'G' || (a.secondary.minutes === b.secondary.minutes && a.secondary.increment === b.secondary.increment);
}

/** The shipped library: 16 fitted v2 personalities and their Polyglot books (`public/defaults/workspace.json`). */
const DEFAULT_WORKSPACE_URL = `${import.meta.env.BASE_URL}defaults/workspace.json`;

let startup: Promise<{ bots: BotProfile[]; books: BookRecord[]; user: UserProfile | null }> | null = null;
function loadOrSeed() {
  if (!startup) startup = (async () => {
    const saved = await loadWorkspace();
    // `initialized` is the only gate: an existing library is never replaced by a later release.
    if (saved.initialized) return { bots: saved.bots, books: saved.books, user: null };
    try {
      const response = await fetch(DEFAULT_WORKSPACE_URL, { cache: 'force-cache' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const { bots, books } = defaultWorkspaceFromJson(await response.text());
      // One transaction writes both stores *and* `initialized`, so a half-seeded library cannot survive a reload.
      await replaceWorkspace(bots, books);
      await saveUser(DEFAULT_USER);
      return { bots, books, user: DEFAULT_USER };
    } catch {
      // Offline, opened from file://, or a bad seed: the classic starter set keeps a first run usable.
      const { games } = await parsePgnCollection(STARTER_PGN);
      const book = createBook(games, 'The Classic Collection', 18);
      const bots = starterBots(book.id);
      await saveBook(book);
      for (const bot of bots) await saveBot(bot);
      await markInitialized();
      return { bots, books: [book], user: null };
    }
  })().catch((error) => { startup = null; throw error; });
  return startup;
}

function blankBot(): BotProfile {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(), name: '', description: '', createdAt: now, updatedAt: now,
    source: 'Custom personality', gamesAnalyzed: 0, samplesAnalyzed: 0,
    motifWeights: Object.fromEntries(MOTIFS.map((motif) => [motif.id, 0])), motifStats: {},
    bookId: null, tuning: { ...DEFAULT_TUNING }, rating: DEFAULT_RATING, games_played: 0,
  };
}

/** Identity of a bot's editable fields (rating/games/timestamp excluded) so "Save" can tell if anything changed. */
function botFingerprint(bot: BotProfile): string {
  return JSON.stringify(bot, (key, value) => (key === 'updatedAt' || key === 'rating' || key === 'games_played') ? undefined : value);
}

function Slider({ label, value, min = 0, max = 100, display, hint, onChange }: { label: string; value: number; min?: number; max?: number; display?: string; hint: string; onChange: (value: number) => void }) {
  return (
    <div className="slider-control">
      <div className="slider-title"><label>{label}</label><span>{display ?? `${value}%`}</span></div>
      <input type="range" min={min} max={max} value={value} style={{ '--range-progress': `${((value - min) / (max - min)) * 100}%` } as CSSProperties} onChange={(event) => onChange(Number(event.target.value))} aria-label={label} />
      <p>{hint}</p>
    </div>
  );
}

/**
 * The four breadth sliders describe the shape of the search tree, not the phase of the chess game.
 * Their anchors are plies 1 / 4 / 8 and the horizon of the configured depth, rescaled to that depth.
 *
 * Option A buys 2..14 replies per move. Option B's material gate treats 100 as "no pruning at all",
 * which is the setting where its verdict is exactly the unmodified material engine's.
 */
function BreadthControls({ tuning, engine, onChange }: { tuning: BotProfile['tuning']; engine: 'A' | 'B'; onChange: (key: keyof BotProfile['tuning'], value: number) => void }) {
  const ceiling = engine === 'B' ? MAX_MATERIAL_PLY : MAX_TACTICAL_DEPTH;
  const depth = Math.max(1, Math.min(ceiling, Math.round(tuning.tacticalDepth ?? DEFAULT_TUNING.tacticalDepth)));
  const anchors = breadthAnchorPlies(depth, ceiling);
  const [root, shallow, deep, horizon] = anchors;
  const ply = (value: number) => Number.isInteger(value) ? `ply ${value}` : `ply ${value.toFixed(1)}`;
  const short = (value: number) => Number.isInteger(value) ? `P${value}` : `P${value.toFixed(1)}`;
  const samples = Array.from({ length: 13 }, (_, index) => breadthAtPly(tuning, 1 + (index / 12) * Math.max(1, depth - 1), depth, ceiling));
  const x = (plyValue: number) => 4 + ((plyValue - 1) / Math.max(1, depth - 1)) * 92;
  const y = (breadth: number) => 27 - (breadth / 100) * 24;
  const read = (key: BreadthKey) => Math.round(tuning[key] ?? 65);
  const replyLabel = (plyValue: number) => {
    if (engine !== 'B') return `${branchWidthAtPly(tuning, plyValue, depth)} replies per move`;
    const width = materialWidthAtPly(tuning, plyValue, depth);
    return Number.isFinite(width) ? `${Math.round(width)} replies per move` : 'no pruning at this ply';
  };
  const rootWidth = materialRootWidth(tuning, depth);
  const rootsEntering = engine === 'B'
    ? (Number.isFinite(rootWidth) ? `${Math.round(rootWidth)} of the legal moves` : 'every legal move')
    : `${rootWidthFromBreadth(read(root.key))} of the legal moves`;
  const noun = engine === 'B' ? 'material gate' : 'search';
  const unpruned = ' At 100 nothing is pruned, so the gate reaches exactly the material engine\'s conclusion — it may just not fit the clock.';
  return (
    <>
      <Slider label={`Breadth at root (${ply(root.ply)})`} value={read(root.key)} hint={`Your depth is ${depth} plies. How many candidate moves enter the ${noun} — currently ${rootsEntering}. A low value prunes hard near the root.${engine === 'B' ? unpruned : ''}`} onChange={(value) => onChange(root.key, value)} />
      <Slider label={`Breadth ${ply(shallow.ply)}`} value={read(shallow.key)} hint={`Branching kept ${ply(shallow.ply)} of the ${depth}-ply ${noun} — currently ${replyLabel(shallow.ply)}. The first half of the tree stays wide when this is high.`} onChange={(value) => onChange(shallow.key, value)} />
      <Slider label={`Breadth ${ply(deep.ply)}`} value={read(deep.key)} hint={`Branching kept ${ply(deep.ply)} — currently ${replyLabel(deep.ply)}. Lower it to tighten the tree as the ${noun} approaches the horizon.`} onChange={(value) => onChange(deep.key, value)} />
      <Slider label={`Breadth at horizon (${ply(horizon.ply)})`} value={read(horizon.key)} hint={`Branching kept at the last ply of the ${depth}-ply ${noun} — currently ${replyLabel(horizon.ply)}.${engine === 'B' ? '' : ' Wide costs depth: the search gives up a ply rather than spread itself too thin.'}`} onChange={(value) => onChange(horizon.key, value)} />
      <div className="breadth-curve">
        <svg viewBox="0 0 100 30" preserveAspectRatio="none" role="img" aria-label={`Branching width at each ply of the ${depth}-ply ${noun}`}>
          <polyline points={samples.map((value, index) => `${4 + (index / (samples.length - 1)) * 92},${y(value)}`).join(' ')} fill="none" stroke="var(--gold)" strokeWidth="1.6" />
          {anchors.map(({ key, ply: anchorPly }) => <circle key={key} cx={x(anchorPly)} cy={y(breadthAtPly(tuning, anchorPly, depth, ceiling))} r="2" fill="var(--gold-light)" />)}
        </svg>
        <span>Root {short(root.ply)} → {short(shallow.ply)} → {short(deep.ply)} → horizon {short(horizon.ply)} · {engine === 'B' ? 'Checks, captures and promotions lead the order' : 'forcing moves kept'}</span>
      </div>
    </>
  );
}

function MotifBars({ bot, expanded, onExpand }: { bot: BotProfile; expanded: boolean; onExpand: () => void }) {
  const sorted = [...MOTIFS].sort((a, b) => Math.abs(bot.motifWeights[b.id] || 0) - Math.abs(bot.motifWeights[a.id] || 0));
  return (
    <div className="motif-results">
      <div className="motif-results-header"><span>BINPROP MOTIF PREFERENCE</span><span>{bot.samplesAnalyzed ? `${bot.samplesAnalyzed} positions` : 'Studio starting profile'}</span></div>
      <div className="motif-grid">{(expanded ? sorted : sorted.slice(0, 6)).map((motif) => {
        const weight = bot.motifWeights[motif.id] || 0;
        const observed = bot.motifStats[motif.id]?.observed;
        return <div className="motif-row" key={motif.id} title={motif.description}><div className="motif-row-top"><span>{motif.label}</span><b className={weight < 0 ? 'negative' : ''}>{weight > 0 ? '+' : ''}{weight.toFixed(2)}</b></div><div className="motif-track"><span className={weight < 0 ? 'negative' : ''} style={{ width: `${Math.max(2, Math.min(100, Math.abs(weight) / 1.8 * 100))}%` }} /></div>{expanded && observed !== undefined && <small>Seen {Math.round(observed * 100)}% / alternatives {Math.round((bot.motifStats[motif.id]?.baseline || 0) * 100)}%</small>}</div>;
      })}</div>
      <button type="button" className="subtle-link" onClick={onExpand}>{expanded ? 'Show fewer motifs' : `View all ${MOTIFS.length} motifs`} <ArrowRight size={14} /></button>
    </div>
  );
}

function PlayerLine({ name, subtitle, clock, active, human, low, rating }: { name: string; subtitle: string; clock: number; active: boolean; human?: boolean; low?: boolean; rating?: number }) {
  return <div className={`player-line ${active ? 'active' : ''}`}><div className={`player-avatar ${human ? 'human' : ''}`}>{human ? <span>{name.charAt(0).toUpperCase()}</span> : <img src={`${import.meta.env.BASE_URL}pieces/wN.svg`} alt="" />}</div><div className="player-identity"><strong>{name}{rating !== undefined && <em className="player-rating">{Math.round(rating)}</em>}</strong><span>{subtitle}</span></div><div className={`player-clock ${active ? 'running' : ''} ${low ? 'low' : ''}`}><Clock3 size={15} strokeWidth={1.8} /><span>{formatClock(clock)}</span></div></div>;
}

export default function App() {
  const [view, setView] = useState<View>(returning ? 'lichess' : 'play');
  /** The phone layout: the play screen drops to one column below 870 px, which is what "in play" means below. */
  const compactPlay = useMediaQuery(COMPACT_PLAY_QUERY);
  const [bots, setBots] = useState<BotProfile[]>([]);
  const [books, setBooks] = useState<BookRecord[]>([]);
  const [selectedBotId, setSelectedBotId] = useState('');
  const [draft, setDraft] = useState<BotProfile | null>(null);
  /** 'create' opens a blank personality; 'edit' loads a saved one and updates it on save. */
  const [builderMode, setBuilderMode] = useState<'create' | 'edit'>('create');
  /** The saved v2 bot the model workshop is editing; '' means a fresh model bot. */
  const [builderV2BotId, setBuilderV2BotId] = useState('');
  const [libraryQuery, setLibraryQuery] = useState('');
  /** A bot file being loaded that has conflicts: the plan the dialog is editing, the file's name, and its books. */
  const [botImport, setBotImport] = useState<{ plan: BotImportItem[]; fileName: string; warnings: string[] } | null>(null);
  /** The decoded books of the file being loaded — held here until the dialog is answered. */
  const pendingBooksRef = useRef<BotImportBook[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [engineStatus, setEngineStatus] = useState<BrowserEngine['status']>('idle');
  const [engineBuild, setEngineBuild] = usePersistentState<EngineBuild>('engine.build', 'lite');

  const [timeControl, setTimeControl] = useState<TimeControl>(DEFAULT_TIME_CONTROL);
  const [setupColor, setSetupColor] = useState<Color>('w');
  const [humanColor, setHumanColor] = useState<Color>('w');
  const [orientation, setOrientation] = useState<Color>('w');
  const [matchBot, setMatchBot] = useState<BotProfile | null>(null);
  const [gameState, setGameState] = useState<GameState>('setup');
  const [gamePly, setGamePly] = useState(0);
  const [moveRecords, setMoveRecords] = useState<MoveRecord[]>([]);
  const [viewPly, setViewPly] = useState<number | null>(null);
  const [displayClocks, setDisplayClocks] = useState<Clocks>(initialClocks(DEFAULT_TIME_CONTROL));
  const [resultText, setResultText] = useState('Set the clock and start a game.');
  const [thinking, setThinking] = useState('');

  const [rawPgn, setRawPgn] = useState('');
  const [sourceLabel, setSourceLabel] = useState('');
  const [parsedGames, setParsedGames] = useState<ParsedGame[] | null>(null);
  const [targetPlayer, setTargetPlayer] = useState('');
  const [sampleMode, setSampleMode] = useState<SampleMode>('player');
  const [sampleCount, setSampleCount] = useState(120);
  const [lichessUsername, setLichessUsername] = useState('');
  const [lichessRated, setLichessRated] = useState<'all' | 'rated' | 'casual'>('all');
  const [lichessSpeeds, setLichessSpeeds] = useState<string[]>(['bullet', 'blitz', 'rapid', 'classical']);
  const [gamesSource, setGamesSource] = useState<'lichess' | 'chesscom'>('lichess');
  const [chesscomUsername, setChesscomUsername] = useState('');
  const [chesscomMonth, setChesscomMonth] = useState(new Date().getMonth() + 1);
  const [chesscomYear, setChesscomYear] = useState(new Date().getFullYear());
  const [lichessLimit, setLichessLimit] = useState(80);
  const [builderBusy, setBuilderBusy] = useState('');
  /** The changing detail (games fetched) while `builderBusy` stays one stable word, so nothing resizes. */
  const [builderNote, setBuilderNote] = useState('');
  const [builderProgress, setBuilderProgress] = useState(0);
  const [showAllMotifs, setShowAllMotifs] = useState(false);
  const [maxBookPly, setMaxBookPly] = useState(24);
  const [targetOnly, setTargetOnly] = useState(true);
  const [calibCount, setCalibCount] = useState(100);
  const [calibBusy, setCalibBusy] = useState(false);
  const [calibProgress, setCalibProgress] = useState(0);
  const [showCalibRows, setShowCalibRows] = useState(false);
  const calibCancelRef = useRef(false);

  /**
   * The sampling choice shared by motif analysis, calibration and target-only book generation. One
   * selector everywhere keeps the measured profile and the tests that judge it on the same population.
   */
  const sampleSelector: SampleSelector = sampleMode === 'player' ? { mode: 'player', name: targetPlayer } : { mode: sampleMode };
  const sampleLabel = sampleSelectorLabel(sampleSelector);
  /** The draft's tactical machinery: `B` is the material gate, `A` is the selective tactical search. */
  const tacticalEngine: 'A' | 'B' = draft?.tuning.tacticalEngine === 'B' ? 'B' : 'A';

  const [creatorPgn, setCreatorPgn] = useState('');
  const [creatorLabel, setCreatorLabel] = useState('');
  const [creatorName, setCreatorName] = useState('My opening book');
  const [creatorTarget, setCreatorTarget] = useState('');
  const [creatorPly, setCreatorPly] = useState(24);
  const [bookBusy, setBookBusy] = useState(false);

  const engineRef = useRef<BrowserEngine | null>(null);
  const gameRef = useRef(new Chess());
  const clocksRef = useRef<Clocks>(initialClocks(DEFAULT_TIME_CONTROL));
  const recordsRef = useRef<MoveRecord[]>([]);
  const booksRef = useRef<BookRecord[]>([]);
  const activeControlRef = useRef<TimeControl>(DEFAULT_TIME_CONTROL);
  const stateRef = useRef<GameState>('setup');
  const lastTickRef = useRef(Date.now());
  const turnStartedRef = useRef(Date.now());
  const pausedAtRef = useRef(0);
  const gameTokenRef = useRef(0);
  const previousPressureRef = useRef({ tension: 0, king: 0 });
  const commitRef = useRef<(from: Square, to: Square, promotion: PieceSymbol | undefined, source: MoveRecord['source'], tacticalNote?: string, searchMs?: number, engineBuild?: 'lite' | 'full') => boolean>(() => false);
  const syncRef = useRef<() => boolean>(() => false);
  const flagRef = useRef<(side: Color) => void>(() => {});
  const botsRef = useRef<BotProfile[]>([]);
  const lineRef = useRef<{ moves: PgnMove[] } | null>(null);
  const moveListRef = useRef<HTMLDivElement | null>(null);
  const mobileMoveStripRef = useRef<HTMLDivElement | null>(null);
  const [lineNote, setLineNote] = useState('');
  const [startFen, setStartFen] = useState<string | undefined>(undefined);
  const [user, setUser] = useState<UserProfile>(DEFAULT_USER);
  const [usernameDraft, setUsernameDraft] = useState(DEFAULT_USER.username);
  const [linkedBackup, setLinkedBackup] = useState<BackupHandle | null>(null);
  const [autosave, setAutosave] = useState<AutosaveState>({ status: 'off', name: '', savedAt: '' });
  const [puzzleBusy, setPuzzleBusy] = useState(false);
  const [puzzleProgress, setPuzzleProgress] = useState(0);
  const puzzleCancelRef = useRef(false);
  const [puzzleUseSf, setPuzzleUseSf] = useState(false);
  const [premove, setPremove] = useState<Premove | null>(null);
  const premoveRef = useRef<Premove | null>(null);
  const [gameKind, setGameKind] = useState<'full' | 'exercise' | 'tournament'>('full');
  const [studySession, setStudySession] = usePersistentState<StudySession | null>('study.session', null);
  const [studyPractice, setStudyPractice] = useState<{ sessionKey?: string; fen?: string; line?: PgnMove[]; color: Color; random: boolean } | null>(null);
  const studyPracticeRef = useRef<typeof studyPractice>(null);
  const [studyRecent, setStudyRecent] = usePersistentState<string[]>('study.recentBots', []);
  const studyRecentRef = useRef<string[]>([]);
  const startFenRef = useRef<string | undefined>(undefined);
  const sessionKeyRef = useRef<string | null>(null);
  const tournamentRef = useRef<{ id: string; round: number; white: string; black: string } | null>(null);
  const userRef = useRef<UserProfile>(DEFAULT_USER);
  const humanColorRef = useRef<Color>('w');
  const matchBotIdRef = useRef<string | null>(null);
  const gameKindRef = useRef<'full' | 'exercise' | 'tournament'>('full');
  const [recentOpponents, setRecentOpponents] = usePersistentState<string[]>('play.recentOpponents', []);
  const recentOpponentsRef = useRef<string[]>([]);
  /** A piece on the board, on every screen size; the footer's speaker toggle is the only way to silence it. */
  const [moveSound, setMoveSound] = usePersistentState('play.moveSound', true);
  const moveSoundRef = useRef(true);
  /**
   * The phone game screen. Once a game is running there is nothing to set up and nothing to read afterwards, so
   * only the two player lines (name, rating, clock), the board and a horizontal scoresheet are kept.
   */
  const mobileFocus = view === 'play' && compactPlay && (gameState === 'playing' || gameState === 'paused');
  /**
   * A finished game on a phone. The board band — two player lines, the board, the footer, the scoresheet and
   * the ←/→ controls — is *fixed* at the top and the report scrolls in the panel underneath it, which is how
   * Lichess reviews a game on a phone: stepping through moves can never scroll the board out from under the
   * finger, and the arrows are always where the thumb is.
   */
  const phoneReview = view === 'play' && compactPlay && gameState === 'finished' && moveRecords.length > 0;
  const [setupCollapsed, setSetupCollapsed] = useState(false);
  const [gameAnalysis, setGameAnalysis] = useState<GameAnalysisReport | null>(null);
  const [pgnCopied, setPgnCopied] = useState(false);
  const analyzerRef = useRef<PostGameAnalyzer | null>(null);
  booksRef.current = books;
  botsRef.current = bots;
  userRef.current = user;
  recentOpponentsRef.current = recentOpponents;
  studyRecentRef.current = studyRecent;
  moveSoundRef.current = moveSound;

  useEffect(() => () => { analyzerRef.current?.dispose(); }, []);

  useEffect(() => { window.scrollTo(0, 0); }, [view]);

  // The setup panel was scrolled to when Start was pressed; with it gone the page must not stay half-scrolled.
  // A game that ends on a phone becomes the review screen from the top, too.
  useEffect(() => { if (mobileFocus || phoneReview) window.scrollTo({ top: 0 }); }, [mobileFocus, phoneReview]);

  useEffect(() => {
    const list = moveListRef.current;
    if (!list) return;
    if (viewPly === null) {
      list.scrollTop = list.scrollHeight;
    } else {
      // `nearest` on both axes: this must never drag the page sideways, only bring the cell into its own pane.
      list.querySelector('.move-cell.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [moveRecords.length, viewPly]);

  // The phone strip holds only what fits: the newest move is pinned to the right edge and the earlier
  // moves scroll out to the left, exactly like a scoresheet sliding under the board.
  useEffect(() => {
    const strip = mobileMoveStripRef.current;
    if (!strip) return;
    if (viewPly === null) {
      strip.scrollLeft = strip.scrollWidth;
    } else {
      strip.querySelector('.strip-move.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [moveRecords.length, viewPly, compactPlay]);

  useEffect(() => {
    if (view !== 'play' || !moveRecords.length) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) return;
      const cur = viewPly ?? moveRecords.length;
      if (event.key === 'ArrowLeft' && cur > 0) { event.preventDefault(); setViewPly(cur - 1); }
      else if (event.key === 'ArrowRight' && cur < moveRecords.length) { event.preventDefault(); setViewPly(cur + 1 >= moveRecords.length ? null : cur + 1); }
      else if (event.key === 'Home') { event.preventDefault(); setViewPly(0); }
      else if (event.key === 'End' && viewPly !== null) { event.preventDefault(); setViewPly(null); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [view, moveRecords.length, viewPly]);

  // `f` flips the Play board at any time, including before the first move — the same shortcut the review uses.
  useEffect(() => {
    if (view !== 'play') return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) return;
      if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        setOrientation((current) => current === 'w' ? 'b' : 'w');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [view]);

  const selectedBot = bots.find((bot) => bot.id === selectedBotId) || bots[0];
  const opponent = matchBot || selectedBot;

  // Bot library: name/handle/description search, and whether the open draft differs from its saved bot.
  const libraryQueryText = libraryQuery.trim().toLowerCase();
  const libraryBots = libraryQueryText
    ? bots.filter((bot) => bot.name.toLowerCase().includes(libraryQueryText) || botUsername(bot).toLowerCase().includes(libraryQueryText) || bot.description.toLowerCase().includes(libraryQueryText))
    : bots;
  const savedDraftBot = draft ? bots.find((bot) => bot.id === draft.id) : undefined;
  /** Library → workshop routing for v2 bots; a stale id (deleted, or restored from a backup) reads as new. */
  const openV2Bot = builderV2BotId ? bots.find((bot) => bot.id === builderV2BotId) ?? null : null;
  const draftDirty = view === 'builder' && draft
    ? (builderMode === 'create' || !savedDraftBot || botFingerprint(draft) !== botFingerprint(savedDraftBot))
    : false;

  function applyRatingResult(whiteId: string, blackId: string, scoreWhite: number) {
    if (whiteId === 'user' || blackId === 'user') {
      const botId = whiteId === 'user' ? blackId : whiteId;
      const bot = botsRef.current.find((item) => item.id === botId);
      if (!bot) return;
      const humanScore = whiteId === 'user' ? scoreWhite : 1 - scoreWhite;
      const rated = rateFullGame(userRef.current, bot, humanScore);
      userRef.current = rated.user;
      setUser(rated.user);
      botsRef.current = botsRef.current.map((item) => (item.id === bot.id ? rated.bot : item));
      setBots(botsRef.current);
      setMatchBot((current) => (current && current.id === bot.id ? rated.bot : current));
      setDraft((current) => (current && current.id === bot.id ? { ...current, rating: rated.bot.rating, games_played: rated.bot.games_played } : current));
      saveUser(rated.user).catch(() => {});
      saveBot(rated.bot).catch(() => {});
      return;
    }
    const list = botsRef.current;
    const white = list.find((bot) => bot.id === whiteId);
    const black = list.find((bot) => bot.id === blackId);
    if (!white || !black) return;
    const update = eloUpdate(white, black, scoreWhite);
    const nextWhite = { ...white, ...update.a };
    const nextBlack = { ...black, ...update.b };
    botsRef.current = list.map((bot) => bot.id === whiteId ? nextWhite : bot.id === blackId ? nextBlack : bot);
    setBots(botsRef.current);
    setDraft((current) => current && (current.id === whiteId ? { ...current, ...update.a } : current.id === blackId ? { ...current, ...update.b } : current));
    saveBot(nextWhite).catch(() => {}); saveBot(nextBlack).catch(() => {});
  }

  async function resetRatings() {
    if (!window.confirm('Reset every bot to 1500 Elo and 0 games played?')) return;
    const reset = botsRef.current.map((bot) => ({ ...bot, rating: DEFAULT_RATING, games_played: 0 }));
    botsRef.current = reset;
    setBots(reset);
    setDraft((current) => current ? { ...current, rating: DEFAULT_RATING, games_played: 0 } : current);
    try { for (const bot of reset) await saveBot(bot); showNotice('All ratings reset to 1500.'); }
    catch { showNotice('Ratings reset, but could not be saved to browser storage.', true); }
  }

  const tournamentRunner = useTournamentRunner({ botsRef, booksRef, userRef, notify: showNotice, applyResult: applyRatingResult });
  const studyRunner = useStudyRunner({ botsRef, booksRef, userRef, notify: showNotice });

  function showNotice(message: string, error = false) { setNotice({ message, error }); }
  const engineBusy = gameState === 'playing' || gameState === 'paused' || puzzleBusy || calibBusy || Boolean(builderBusy)
    || tournamentRunner.tournament?.status === 'running' || tournamentRunner.tournament?.status === 'paused'
    || studyRunner.state.status === 'running' || gameAnalysis?.status === 'running';

  function changeEngineBuild(next: EngineBuild) {
    if (next === engineBuild) return;
    if (engineBusy) {
      showNotice('Finish or stop the active game, tournament, or study run before switching engines.', true);
      return;
    }
    if (next === 'full' && !window.confirm('Stockfish 19 Full uses a roughly 94 MB WASM download from unpkg. It is downloaded only after you choose this option. Continue?')) return;
    setEngineBuildPreference(next);
    setEngineBuild(next);
    showNotice(next === 'full'
      ? 'Switching to Stockfish 19 Full. The large engine is downloading from the CDN.'
      : 'Switched to Stockfish 19 Lite.');
  }
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    let active = true;
    // `html[data-ready]` is the boot signal the browser suites wait on. It is deliberately name-agnostic: the
    // first-run library is data (`public/defaults/workspace.json`), not a fixed set of starter personalities.
    const ready = () => { document.documentElement.dataset.ready = 'true'; };
    loadOrSeed().then((workspace) => {
      if (!active) return;
      setBots(workspace.bots); setBooks(workspace.books);
      // A seeded install resets the player profile, so apply it here instead of trusting the separate loadUser pass.
      if (workspace.user) { userRef.current = workspace.user; setUser(workspace.user); setUsernameDraft(workspace.user.username); }
      setSelectedBotId(workspace.bots[0]?.id || '');
      setDraft(workspace.bots[0] ? structuredClone(workspace.bots[0]) : blankBot());
      setLoading(false);
      ready();
    }).catch(async () => {
      if (!active) return;
      const { games } = await parsePgnCollection(STARTER_PGN);
      const book = createBook(games, 'The Classic Collection', 18);
      const defaults = starterBots(book.id);
      setBooks([book]); setBots(defaults); setSelectedBotId(defaults[0].id); setDraft(structuredClone(defaults[0]));
      setLoading(false);
      ready();
      showNotice('Browser storage is unavailable. This session will work, but profiles will not persist.', true);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    analyzerRef.current?.dispose();
    analyzerRef.current = null;
    const engine = new BrowserEngine(setEngineStatus);
    engineRef.current = engine;
    engine.start().catch((error: unknown) => {
      if (engineBuild === 'full') showNotice(error instanceof Error ? error.message : 'Could not start Stockfish 19 Full.', true);
    });
    return () => { engine.dispose(); if (engineRef.current === engine) engineRef.current = null; };
  }, [engineBuild]);

  function clearPremove() {
    premoveRef.current = null;
    setPremove(null);
  }

  function queuePremove(from: Square, to: Square, promotion?: PieceSymbol) {
    const pm: Premove = { from, to, promotion };
    premoveRef.current = pm;
    setPremove(pm);
  }

  useEffect(() => {
    if (view !== 'play' || gameState !== 'playing' || !premove || viewPly !== null) return;
    if (gameRef.current.turn() !== humanColor) return;
    const pm = premove;
    const found = findPremoveMove(gameRef.current.moves({ verbose: true }), pm);
    if (!found) {
      clearPremove();
      return;
    }
    const timer = window.setTimeout(() => {
      clearPremove();
      commitRef.current(pm.from, pm.to, pm.promotion, 'human');
    }, 30);
    return () => window.clearTimeout(timer);
  }, [view, gameState, premove, gamePly, viewPly, humanColor]);

  function setState(next: GameState) { stateRef.current = next; setGameState(next); }

  useEffect(() => {
    let active = true;
    loadUser().then((saved) => { if (active) { userRef.current = saved; setUser(saved); setUsernameDraft(saved.username); } }).catch(() => {});
    loadBackupHandle().then(async (saved) => {
      if (!active || !saved) return;
      const handle = saved as BackupHandle;
      const granted = (await handle.queryPermission?.({ mode: 'readwrite' })) === 'granted';
      if (active) {
        setLinkedBackup(handle);
        setAutosave({ status: granted ? 'on' : 'needs-permission', name: handle.name, savedAt: '' });
      }
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (loading || !linkedBackup || autosave.status === 'needs-permission') return;
    const timer = window.setTimeout(() => { void autosaveNow(linkedBackup); }, 900);
    return () => window.clearTimeout(timer);
  }, [bots, books, user, linkedBackup, loading]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Elo for full games against a bot. PGN/FEN practice and Stockfish study games are never rated. */
  function rateCompletedGame(result: string) {
    if (gameKindRef.current !== 'full' || recordsRef.current.length < 1 || !matchBotIdRef.current) return;
    const bot = botsRef.current.find((item) => item.id === matchBotIdRef.current);
    if (!bot) return;
    const before = userRef.current.rating;
    const humanScore = result === '1/2-1/2' ? 0.5 : ((result === '1-0') === (humanColorRef.current === 'w') ? 1 : 0);
    const rated = rateFullGame(userRef.current, bot, humanScore);
    userRef.current = rated.user;
    setUser(rated.user);
    botsRef.current = botsRef.current.map((item) => (item.id === bot.id ? rated.bot : item));
    setBots(botsRef.current);
    setMatchBot((current) => (current && current.id === bot.id ? rated.bot : current));
    setDraft((current) => (current && current.id === bot.id ? { ...current, rating: rated.bot.rating, games_played: rated.bot.games_played } : current));
    saveUser(rated.user).catch(() => {});
    saveBot(rated.bot).catch(() => {});
    showNotice(`Rated game: ${rated.user.username} ${Math.round(before)} → ${Math.round(rated.user.rating)}, ${botUsername(bot)} ${Math.round(bot.rating)} → ${Math.round(rated.bot.rating)}.`);
  }

  function buildCurrentPlayedGame(result: string, termination: string) {
    const headers = gameRef.current.getHeaders();
    const kind = gameKindRef.current;
    const botId = matchBotIdRef.current ?? undefined;
    const humanIsWhite = humanColorRef.current === 'w';
    return {
      id: crypto.randomUUID(),
      round: tournamentRef.current?.round ?? 0,
      white: headers.White || (humanIsWhite ? userRef.current.username : botUsername(matchBot ?? { name: 'Bot' })),
      black: headers.Black || (humanIsWhite ? botUsername(matchBot ?? { name: 'Bot' }) : userRef.current.username),
      whiteId: humanIsWhite ? (kind === 'tournament' ? 'user' : undefined) : botId,
      blackId: humanIsWhite ? botId : (kind === 'tournament' ? 'user' : undefined),
      result: result as import('./lib/types').PlayedGame['result'],
      termination,
      startFen: startFenRef.current ?? new Chess().fen(),
      moves: recordsRef.current.map((record) => ({ ...record })),
      pgn: gameRef.current.pgn({ maxWidth: 100 }),
      control: structuredClone(activeControlRef.current),
    };
  }

  function completeCurrentGame(result: string, termination: string) {
    const kind = gameKindRef.current;
    if (kind === 'tournament' && tournamentRef.current) {
      tournamentRunner.completeHumanGame(buildCurrentPlayedGame(result, termination));
    } else if (kind === 'exercise' && sessionKeyRef.current && recordsRef.current.length) {
      appendSessionGames([buildCurrentPlayedGame(result, termination)], sessionKeyRef.current);
    }
  }

  function finishGame(result: string, message: string, termination: string) {
    if (stateRef.current === 'finished') return;
    gameTokenRef.current += 1;
    gameRef.current.setHeader('Result', result);
    gameRef.current.setHeader('Termination', termination);
    setResultText(message); setThinking(''); setState('finished');
    clearPremove();
    rateCompletedGame(result);
    completeCurrentGame(result, termination);
    engineRef.current?.cancel();
  }

  function flag(side: Color) {
    const loser = side === humanColor ? 'You' : (matchBot?.name || 'The bot');
    finishGame(side === 'w' ? '0-1' : '1-0', `${loser} ran out of time.`, 'Time forfeit');
  }
  flagRef.current = flag;

  function syncClock(): boolean {
    if (stateRef.current !== 'playing') return false;
    const now = Date.now();
    const elapsed = Math.max(0, now - lastTickRef.current);
    lastTickRef.current = now;
    if (elapsed === 0) return true;
    const side = gameRef.current.turn();
    const updated = { ...clocksRef.current, [side]: Math.max(0, clocksRef.current[side] - elapsed) };
    clocksRef.current = updated; setDisplayClocks(updated);
    if (updated[side] <= 0) { flagRef.current(side); return false; }
    return true;
  }
  syncRef.current = syncClock;

  useEffect(() => {
    const timer = window.setInterval(() => { syncRef.current(); }, 100);
    return () => window.clearInterval(timer);
  }, []);

  function commitMove(from: Square, to: Square, promotion: PieceSymbol | undefined, source: MoveRecord['source'], tacticalNote?: string, searchMs?: number, engineBuild?: 'lite' | 'full'): boolean {
    if (stateRef.current !== 'playing' || !syncClock()) return false;
    const board = gameRef.current;
    const side = board.turn();
    if ((source === 'human') !== (side === humanColor)) return false;
    if (source === 'human') clearPremove();
    const candidate = board.moves({ verbose: true }).find((move) => move.from === from && move.to === to && (move.promotion || '') === (promotion || ''));
    if (!candidate) return false;
    const usedMs = Math.max(0, Date.now() - turnStartedRef.current);
    board.move({ from, to, ...(promotion ? { promotion } : {}) });
    const updated = finishMove(clocksRef.current, side, activeControlRef.current);
    clocksRef.current = updated; setDisplayClocks(updated);
    board.setComment(`[%clk ${clockTag(updated[side])}] [%emt ${clockTag(usedMs)}]`);
    const record: MoveRecord = {
      color: side, san: candidate.san, from, to, promotion, clockMs: updated[side], usedMs, source, tacticalNote,
      ...(searchMs !== undefined ? { searchMs } : {}),
      ...(engineBuild ? { engineBuild } : {}),
    };
    recordsRef.current = [...recordsRef.current, record];
    setMoveRecords(recordsRef.current); setGamePly(recordsRef.current.length);
    // Every move is heard — human, book and bot alike — because they all land here.
    if (moveSoundRef.current) {
      playMoveSound(candidate.captured || candidate.promotion ? 'capture' : candidate.isKingsideCastle() || candidate.isQueensideCastle() ? 'castle' : 'move');
    }
    lastTickRef.current = Date.now(); turnStartedRef.current = lastTickRef.current;
    if (lineRef.current) {
      const index = recordsRef.current.length - 1;
      const expected = lineRef.current.moves[index];
      if (!expected || expected.from !== from || expected.to !== to || (expected.promotion || '') !== (promotion || '')) {
        lineRef.current = null;
        setLineNote(`You left your line at move ${Math.floor(index / 2) + 1}. The bot now plays freely.`);
      } else if (index + 1 >= lineRef.current.moves.length) {
        lineRef.current = null;
        setLineNote('Your line is complete. The bot plays freely from here.');
      }
    }

    if (side !== humanColor) {
      const enemy = side === 'w' ? 'b' : 'w';
      const king = board.findPiece({ type: 'k', color: side })[0];
      let kingPressure = 0;
      if (king) {
        const file = 'abcdefgh'.indexOf(king[0]), rank = Number(king[1]);
        for (let df = -1; df <= 1; df++) for (let dr = -1; dr <= 1; dr++) {
          const f = file + df, r = rank + dr;
          if (f >= 0 && f < 8 && r >= 1 && r <= 8) kingPressure += board.attackers(`${'abcdefgh'[f]}${r}` as Square, enemy).length;
        }
      }
      const tension = board.board().flat().filter((piece) => piece && piece.color === side && piece.type !== 'k' && board.isAttacked(piece.square, enemy)).length;
      previousPressureRef.current = { tension, king: kingPressure };
    }
    setThinking('');
    if (board.isGameOver()) {
      if (board.isCheckmate()) finishGame(side === 'w' ? '1-0' : '0-1', side === humanColor ? 'Checkmate. You win.' : `${matchBot?.name || 'The bot'} wins by checkmate.`, 'Checkmate');
      else {
        const reason = board.isStalemate() ? 'Stalemate' : board.isThreefoldRepetition() ? 'Threefold repetition' : board.isInsufficientMaterial() ? 'Insufficient material' : 'Draw';
        finishGame('1/2-1/2', `${reason}. The game is drawn.`, reason);
      }
    }
    return true;
  }
  commitRef.current = commitMove;

  useEffect(() => {
    if (gameState !== 'playing' || !matchBot || gameRef.current.turn() === humanColor) return;
    const token = gameTokenRef.current;
    const board = gameRef.current;
    const fen = board.fen();
    const legal = board.moves({ verbose: true });
    if (!legal.length) return;
    let cancelled = false;
    const lineMove = lineRef.current?.moves[recordsRef.current.length];
    const lineLegal = lineMove ? legal.find((move) => move.from === lineMove.from && move.to === lineMove.to && (move.promotion || '') === (lineMove.promotion || '')) : undefined;
    if (lineLegal) {
      setThinking('Following your line');
      const timer = window.setTimeout(() => {
        if (!cancelled && token === gameTokenRef.current && stateRef.current === 'playing' && gameRef.current.fen() === fen) commitRef.current(lineLegal.from, lineLegal.to, lineLegal.promotion, 'book');
      }, 450);
      return () => { cancelled = true; window.clearTimeout(timer); };
    }
    const attached = booksRef.current.find((book) => book.id === matchBot.bookId);
    let opening: Move | null = null;
    try { if (attached) opening = bookMove(attached, fen, legal); } catch { /* Invalid books fall through to search. */ }
    if (opening) {
      setThinking('Following opening book');
      const timer = window.setTimeout(() => {
        if (!cancelled && token === gameTokenRef.current && stateRef.current === 'playing' && gameRef.current.fen() === fen) commitRef.current(opening!.from, opening!.to, opening!.promotion, 'book');
      }, 140);
      return () => { cancelled = true; window.clearTimeout(timer); };
    }
    async function playBotMove() {
      const history = board.history({ verbose: true });
      const previous = history[history.length - 1] || null;
      const previousUsed = recordsRef.current[recordsRef.current.length - 1]?.usedMs || 0;
      const features = getPositionFeatures(board, previous, previousPressureRef.current.tension, previousPressureRef.current.king, previousUsed);
      const remaining = Math.max(0, clocksRef.current[board.turn()] - (Date.now() - lastTickRef.current));
      const targetMs = thinkTimeMs(features, remaining, movesUntilControl(clocksRef.current, board.turn(), activeControlRef.current), matchBot!.tuning, recordsRef.current.length);
      const started = Date.now();
      setThinking('Calculating tactical variations');
      let chosen: Move;
      let tacticalNote: string | undefined;
      let searchMs: number | undefined;
      let engineBuild: 'lite' | 'full' | undefined;
      try {
        // The clock decides how long a move may take, exactly as the tournament runner does; the single
        // ceiling is LONG_SEARCH_MS in tactics.ts. A deep bot used to be hard-capped at 5 s *here*, which
        // is why a 15+10 game searched like a 3+2 one no matter what the search budget said. Shallow bots
        // keep their short cap — they are meant to be fallible and fast.
        const clockBudget = Math.min(targetMs * .86, remaining * .2, remaining - 35);
        const capped = matchBot!.tuning.tacticalDepth >= 6 || isV2Bot(matchBot!) ? clockBudget : Math.min(2800, clockBudget);
        // A v2 move is one ranked pass and nothing else, so it never searches less than the builder's
        // inspector does — a starved pass plays a different move, not a faster one.
        const budget = isV2Bot(matchBot!)
          ? Math.max(0, Math.min(Math.max(capped, V2_MIN_BUDGET_MS), remaining * .2, remaining - 35))
          : Math.max(0, capped);
        const decision = await decideBotMove(board, matchBot!, undefined, engineRef.current, budget, previous, {
          remainingClockMs: remaining,
          shouldAbort: () => cancelled || token !== gameTokenRef.current || stateRef.current !== 'playing',
        });
        if (!decision.engineOk && !cancelled) showNotice('Engine unavailable. Playing via selective tactical search and motifs.', true);
        chosen = decision.move;
        searchMs = decision.searchMs;
        engineBuild = decision.engineBuild;
        tacticalNote = [
          decision.tactical?.summaryNote ?? decision.model?.note,
          decision.fallback ? `model v2 fell back: ${decision.fallback}` : '',
        ].filter(Boolean).join(' · ') || undefined;
      } catch { return; }
      if (cancelled || token !== gameTokenRef.current || stateRef.current !== 'playing' || board.fen() !== fen) return;
      setThinking('Choosing a plan');
      const wait = Math.max(0, Math.min(targetMs - (Date.now() - started), clocksRef.current[board.turn()] - 250));
      if (wait > 0) await new Promise((resolve) => window.setTimeout(resolve, wait));
      if (!cancelled && token === gameTokenRef.current && stateRef.current === 'playing' && board.fen() === fen) commitRef.current(chosen.from, chosen.to, chosen.promotion, 'motif', tacticalNote, searchMs, engineBuild);
    }
    playBotMove();
    return () => { cancelled = true; };
  }, [gamePly, gameState, matchBot, humanColor]);

  const currentPly = viewPly ?? moveRecords.length;
  const viewedPosition = useMemo(() => {
    if (viewPly === null) return gameRef.current;
    const replay = new Chess(startFen);
    for (const move of moveRecords.slice(0, viewPly)) replay.move({ from: move.from, to: move.to, promotion: move.promotion });
    return replay;
  }, [gamePly, moveRecords, viewPly, startFen]);
  const viewedClocks = useMemo(() => {
    if (viewPly === null) return displayClocks;
    const replay = initialClocks(activeControlRef.current);
    for (const record of moveRecords.slice(0, viewPly)) {
      replay[record.color] = record.clockMs;
      replay.moves[record.color] += 1;
      if (activeControlRef.current.primary.moves !== 'G' && replay.moves[record.color] >= activeControlRef.current.primary.moves) replay.stage[record.color] = 2;
    }
    return replay;
  }, [displayClocks, moveRecords, viewPly]);

  function handleSessionKey(key: string, label: string) {
    setStudySession((previous) => (previous?.key === key ? previous : { key, label, games: [], updatedAt: new Date().toISOString() }));
  }

  function appendSessionGames(games: import('./lib/types').PlayedGame[], key: string) {
    if (!games.length) return;
    setStudySession((previous) => {
      if (!previous || previous.key !== key) return previous;
      const ids = new Set(previous.games.map((game) => game.id));
      const fresh = games.filter((game) => !ids.has(game.id));
      if (!fresh.length) return previous;
      return { ...previous, games: [...previous.games, ...fresh].slice(-300), updatedAt: new Date().toISOString() };
    });
  }

  function pickStudyBot(): BotProfile | null {
    const pairing = pickRandomMatch(botsRef.current, userRef.current.rating, studyRecentRef.current);
    if (!pairing) return null;
    const updated = pushRecentOpponent(studyRecentRef.current, pairing.bot.id);
    studyRecentRef.current = updated;
    setStudyRecent(updated);
    return pairing.bot;
  }

  function startRandomStudyPractice(opts: { color: Color; fen?: string; line?: PgnMove[]; sessionKey: string }) {
    const bot = pickStudyBot();
    if (!bot) return showNotice('Create a bot first.', true);
    const practice = { sessionKey: opts.sessionKey, fen: opts.fen, line: opts.line, color: opts.color, random: true };
    studyPracticeRef.current = practice;
    setStudyPractice(practice);
    startGame({ bot, color: opts.color, fen: opts.fen, line: opts.line, kind: 'exercise', studyRandom: true, sessionKey: opts.sessionKey, skipConfirm: true });
    setView('play');
  }

  function startNextRandomStudyBot() {
    const sp = studyPracticeRef.current;
    if (!sp?.random) return;
    const bot = pickStudyBot();
    if (!bot) return showNotice('Create a bot first.', true);
    startGame({ bot, color: sp.color, fen: sp.fen, line: sp.line, kind: 'exercise', studyRandom: true, sessionKey: sp.sessionKey, skipConfirm: true });
    setView('play');
  }

  function playTournamentGame(pending: PendingHumanGame) {
    const botId = pending.pairing.white === 'user' ? pending.pairing.black : pending.pairing.white;
    const bot = botsRef.current.find((item) => item.id === botId);
    if (!bot) return showNotice('Your tournament opponent is no longer in the library.', true);
    const color: Color = pending.pairing.white === 'user' ? 'w' : 'b';
    tournamentRef.current = { id: pending.tournamentId, round: pending.pairing.round, white: pending.pairing.white, black: pending.pairing.black };
    startGame({ bot, color, kind: 'tournament', control: pending.control, tournament: tournamentRef.current, skipConfirm: true });
    setView('play');
  }

  type StartGameOptions = PracticeOptions & {
    kind?: 'full' | 'exercise' | 'tournament';
    randomMatch?: boolean;
    skipConfirm?: boolean;
    control?: TimeControl;
    tournament?: { id: string; round: number; white: string; black: string };
    studyRandom?: boolean;
    sessionKey?: string;
  };

  function startGame(options?: StartGameOptions) {
    const bot = options?.bot ?? selectedBot;
    const color = options?.color ?? setupColor;
    const isExercise = options?.kind === 'exercise';
    const control = options?.control ?? timeControl;
    if (!bot) return showNotice('Create or select a bot first.', true);
    const invalid = validateTimeControl(timeControl);
    if (invalid) return showNotice(invalid, true);
    if (!options?.skipConfirm && (gameState === 'playing' || gameState === 'paused') && !window.confirm('Start a new game? Export this game as PGN first if you want to keep it.')) return;
    analyzerRef.current?.stop();
    setGameAnalysis(null);
    setPgnCopied(false);
    engineRef.current?.cancel();
    engineRef.current?.start().catch(() => {});
    gameTokenRef.current += 1;
    const chess = new Chess(options?.fen);
    chess.setHeader('Event', isExercise ? 'Motif Studio practice' : options?.randomMatch ? 'Motif Studio random match' : 'Motif Studio match');
    chess.setHeader('Site', 'Local browser');
    chess.setHeader('Date', new Date().toISOString().slice(0, 10).replace(/-/g, '.'));
    chess.setHeader('White', color === 'w' ? userRef.current.username : botUsername(bot));
    chess.setHeader('Black', color === 'b' ? userRef.current.username : botUsername(bot));
    chess.setHeader('WhiteElo', String(Math.round(color === 'w' ? userRef.current.rating : bot.rating)));
    chess.setHeader('BlackElo', String(Math.round(color === 'b' ? userRef.current.rating : bot.rating)));
    chess.setHeader('Result', '*');
    chess.setHeader('TimeControl', timeControlTag(control));
    chess.setHeader('Stage1', `${control.primary.minutes}m +${control.primary.increment}s / ${control.primary.moves}`);
    if (control.primary.moves !== 'G') chess.setHeader('Stage2', `${control.secondary.minutes}m +${control.secondary.increment}s / G`);
    humanColorRef.current = color;
    matchBotIdRef.current = bot.id;
    gameKindRef.current = options?.kind ?? 'full';
    setGameKind(gameKindRef.current);
    startFenRef.current = chess.fen();
    sessionKeyRef.current = options?.sessionKey ?? null;
    tournamentRef.current = options?.tournament ?? null;
    clearPremove();
    if (!isExercise) {
      const updatedRecent = pushRecentOpponent(recentOpponentsRef.current, bot.id);
      recentOpponentsRef.current = updatedRecent;
      setRecentOpponents(updatedRecent);
    }
    gameRef.current = chess;
    activeControlRef.current = structuredClone(control);
    clocksRef.current = initialClocks(control); setDisplayClocks(clocksRef.current);
    recordsRef.current = []; setMoveRecords([]); setGamePly(0); setViewPly(null);
    setStartFen(options?.fen ? chess.fen() : undefined);
    lineRef.current = options?.line?.length ? { moves: options.line } : null;
    setLineNote(options?.line?.length ? 'Following your line. The bot plays its side while you stay on it.' : '');
    setMatchBot(structuredClone(bot)); setHumanColor(color); setOrientation(color);
    setSetupCollapsed(true);
    previousPressureRef.current = { tension: 0, king: 0 };
    lastTickRef.current = Date.now(); turnStartedRef.current = lastTickRef.current;
    setResultText('Game in progress.'); setThinking(''); setState('playing');
    // A gesture unlocks audio for the whole session: a bot that moves first is heard, not just the player.
    unlockMoveSound();
    if (options?.randomMatch) {
      showNotice(`Random match: You (${color === 'w' ? 'White' : 'Black'}) vs ${botUsername(bot)} (${Math.round(bot.rating)}) · rated.`);
    } else {
      showNotice(`New game against ${botUsername(bot)}${isExercise ? ' (practice, not rated)' : ' (rated)'}.`);
    }
  }

  function startRandomMatch() {
    if (!botsRef.current.length) return showNotice('Create or select a bot first.', true);
    const invalid = validateTimeControl(timeControl);
    if (invalid) return showNotice(invalid, true);
    if ((gameState === 'playing' || gameState === 'paused') && !window.confirm('Start a new random match? Export this game as PGN first if you want to keep it.')) return;
    const pairing = pickRandomMatch(botsRef.current, userRef.current.rating, recentOpponentsRef.current);
    if (!pairing) return showNotice('Create a bot first.', true);
    setSelectedBotId(pairing.bot.id);
    setSetupColor(pairing.color);
    startGame({ bot: pairing.bot, color: pairing.color, kind: 'full', randomMatch: true, skipConfirm: true });
  }

  function startPractice(options: PracticeOptions) {
    if (gameState === 'playing' || gameState === 'paused') {
      if (!window.confirm('A game is in progress. Replace it with this practice game?')) return;
    }
    const practice = { sessionKey: options.sessionKey, fen: options.fen, line: options.line, color: options.color, random: Boolean(options.studyRandom) };
    studyPracticeRef.current = practice;
    setStudyPractice(practice);
    startGame({ ...options, kind: 'exercise', skipConfirm: true });
    setView('play');
  }

  async function runPostGameAnalysis() {
    if (gameState !== 'finished' || !moveRecords.length) {
      return showNotice('Finish a game with moves before running Stockfish analysis.', true);
    }
    analyzerRef.current ??= new PostGameAnalyzer();
    await analyzerRef.current.analyzeGame(
      startFen,
      moveRecords,
      (report) => setGameAnalysis(report),
      { targetDepth: ANALYSIS_DEPTH },
    );
  }

  function stopPostGameAnalysis() {
    analyzerRef.current?.stop();
    setGameAnalysis((current) => (current && current.status === 'running' ? { ...current, status: 'stopped' } : current));
  }

  function togglePause() {
    if (gameState === 'playing') {
      syncClock();
      if (stateRef.current !== 'playing') return;
      gameTokenRef.current += 1; engineRef.current?.cancel();
      pausedAtRef.current = Date.now(); setThinking(''); clearPremove(); setState('paused');
    } else if (gameState === 'paused') {
      const now = Date.now();
      turnStartedRef.current += now - pausedAtRef.current;
      lastTickRef.current = now; gameTokenRef.current += 1; setState('playing');
    }
  }

  function currentPgnString(): string {
    if (gameAnalysis && gameAnalysis.moves.length > 0) {
      return buildAnnotatedPgn(gameRef.current.getHeaders(), startFen, moveRecords, gameAnalysis);
    }
    return gameRef.current.pgn({ maxWidth: 100 });
  }

  function exportPgn() {
    if (!moveRecords.length && gameState !== 'finished') return showNotice('Play a move before exporting PGN.', true);
    downloadFile(currentPgnString(), `motif-game-${new Date().toISOString().slice(0, 10)}.pgn`, 'application/x-chess-pgn');
    showNotice('Game PGN downloaded with clock and elapsed-time annotations.');
  }

  async function copyPgn() {
    if (!moveRecords.length && gameState !== 'finished') return showNotice('Play a move before copying PGN.', true);
    const pgn = currentPgnString();
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(pgn);
      } else {
        throw new Error('Clipboard API unavailable');
      }
    } catch {
      const area = document.createElement('textarea');
      area.value = pgn;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    setPgnCopied(true);
    window.setTimeout(() => setPgnCopied(false), 2000);
    showNotice('PGN copied to clipboard.');
  }

  function selectDraft(bot: BotProfile) { setDraft(structuredClone(bot)); setSelectedBotId(bot.id); setBuilderMode('edit'); setShowAllMotifs(false); }
  /** The Bot builder opened without a library selection always starts a fresh personality. */
  function startNewBot() { setDraft(blankBot()); setBuilderMode('create'); setShowAllMotifs(false); setView('builder'); }
  /** The v2 workshop opened from the nav starts a fresh model bot; a saved one is loaded by `openBotInBuilder`. */
  function startNewModelBot() { setBuilderV2BotId(''); setView('builder2'); }
  /**
   * A library card opens the workshop that can actually edit that bot: a bot with a frozen v2 model belongs in
   * Bot builder v2 (its weights and gate are not editable in the v1 builder), everything else in v1. The `key`
   * on the component makes a different bot remount into a fresh draft.
   */
  function openBotInBuilder(bot: BotProfile) {
    if (isV2Bot(bot)) { setBuilderV2BotId(bot.id); setView('builder2'); return; }
    selectDraft(bot);
    setView('builder');
  }
  function updateDraft(updates: Partial<BotProfile>) { setDraft((current) => current ? { ...current, ...updates } : current); }
  function updateTuning(key: keyof BotProfile['tuning'], value: number) { setDraft((current) => current ? { ...current, tuning: { ...current.tuning, [key]: value } } : current); }
  /**
   * Switching the tactical engine re-clamps the depth too: option B may search 12 plies, option A stops
   * at 11. Doing it here keeps the slider, the draft and the saved profile in agreement.
   */
  function setTacticalEngine(engine: 'A' | 'B') {
    setDraft((current) => current ? {
      ...current,
      tuning: {
        ...current.tuning,
        tacticalEngine: engine,
        tacticalDepth: Math.max(1, Math.min(engine === 'B' ? MAX_MATERIAL_PLY : MAX_TACTICAL_DEPTH, current.tuning.tacticalDepth)),
      },
    } : current);
  }

  async function saveDraft() {
    if (!draft) return;
    if (!draft.name.trim()) return showNotice('Give this personality a name before saving.', true);
    const current = botsRef.current.find((bot) => bot.id === draft.id);
    // Editing a saved bot: only persist when something actually changed, so a stray Save cannot bump
    // the profile (or its rating/games) for no reason. A brand-new bot has no `current` and always saves.
    if (builderMode === 'edit' && current && botFingerprint(current) === botFingerprint(draft)) {
      showNotice('No changes to save.');
      return;
    }
    const saved = { ...draft, name: draft.name.trim(), updatedAt: new Date().toISOString(), rating: current?.rating ?? draft.rating, games_played: current?.games_played ?? draft.games_played };
    try {
      await saveBot(saved);
      setBots((current) => [...current.filter((bot) => bot.id !== saved.id), saved]);
      setSelectedBotId(saved.id); setDraft(structuredClone(saved));
      setBuilderMode('edit');
      showNotice(`${saved.name} saved to your local library.`);
    } catch { showNotice('Could not save to browser storage. Check available space or permissions.', true); }
  }

  /** Save the current draft as a separate bot, leaving the original untouched (no accidental overwrite). */
  async function saveAsNewBot() {
    if (!draft) return;
    if (!draft.name.trim()) return showNotice('Give this personality a name before saving.', true);
    const now = new Date().toISOString();
    const copy = { ...structuredClone(draft), id: crypto.randomUUID(), name: `${draft.name.trim()} copy`, createdAt: now, updatedAt: now, rating: DEFAULT_RATING, games_played: 0 };
    try {
      await saveBot(copy);
      setBots((current) => [...current, copy]);
      setSelectedBotId(copy.id); setDraft(structuredClone(copy));
      setBuilderMode('edit');
      showNotice(`${copy.name} saved as a new bot.`);
    } catch { showNotice('Could not save to browser storage. Check available space or permissions.', true); }
  }

  async function deleteDraft() {
    if (!draft || !bots.some((bot) => bot.id === draft.id)) return;
    if (!window.confirm(`Delete ${draft.name}? This cannot be undone unless you have a backup.`)) return;
    try {
      await removeBot(draft.id);
      const remaining = bots.filter((bot) => bot.id !== draft.id);
      setBots(remaining); setSelectedBotId(remaining[0]?.id || '');
      if (remaining[0]) { setDraft(structuredClone(remaining[0])); setBuilderMode('edit'); }
      else { setDraft(blankBot()); setBuilderMode('create'); }
      showNotice('Personality removed.');
    } catch { showNotice('Could not delete this bot.', true); }
  }

  /** Delete a saved v2 bot from the library, then return there (a v2 bot never renders the v1 delete footer). */
  async function deleteV2Bot(botId: string) {
    const target = bots.find((bot) => bot.id === botId);
    if (!target) return;
    if (!window.confirm(`Delete ${target.name || 'this bot'}? This cannot be undone unless you have a backup.`)) return;
    try {
      await removeBot(botId);
      setBots((current) => current.filter((bot) => bot.id !== botId));
      setBuilderV2BotId('');
      setView('library');
      showNotice('Model bot removed.');
    } catch { showNotice('Could not delete this bot.', true); }
  }

  /**
   * *Save all bots*: the library's own file — every bot with its Elo, its play style, its frozen model and the Polyglot
   * book it opens with. A v2 bot without its book has no repertoire at all (the model never learned the first moves),
   * so the book is what makes a loaded bot open the way it does at home. What it still leaves out is the player profile,
   * which is what separates it from **Data & storage → Download backup** (that one replaces a library; this one merges
   * into one).
   */
  function saveAllBots() {
    if (!bots.length) return showNotice('There are no bots to save yet.', true);
    const file = botPack(bots, books);
    downloadFile(JSON.stringify(file, null, 2), `motif-bots-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
    const packed = file.books?.length ?? 0;
    showNotice(`Saved all ${bots.length} bots with their ratings and play styles${packed ? `, and ${packed} opening book${packed === 1 ? '' : 's'}` : ''}. No player profile.`);
  }

  /**
   * *Load bots*: a pack, a whole backup, or one shared bot file — anything `readBotPackFile` understands, books
   * included. Conflicts open the file-copy dialog; a file of entirely new bots is simply added.
   */
  async function loadBotsFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const read = readBotPackFile(JSON.parse(await file.text()));
      pendingBooksRef.current = read.books;
      const plan = planBotImport(read.entries, botsRef.current, read.books);
      if (!plan.some((item) => item.conflict)) { await finishBotImport(plan, read.warnings); return; }
      setBotImport({ plan, fileName: file.name, warnings: read.warnings });
    } catch (error) {
      showNotice(error instanceof Error ? error.message : 'That file could not be read as bots.', true);
    }
  }

  /** Write the decided bots (and any books they open with) and say what happened, in the words the dialog used. */
  async function finishBotImport(items: BotImportItem[], warnings: string[] = []) {
    const result = applyBotImport({
      items,
      bots: botsRef.current,
      books: pendingBooksRef.current,
      existingBooks: booksRef.current,
    });
    const parts = [
      result.added ? `${result.added} added` : '',
      result.replaced ? `${result.replaced} replaced` : '',
      result.duplicated ? `${result.duplicated} kept as a copy` : '',
      result.ignored ? `${result.ignored} skipped` : '',
      result.books.length ? `${result.books.length} opening book${result.books.length === 1 ? '' : 's'}` : '',
    ].filter(Boolean);
    const caveat = warnings.length ? ` ${warnings[0]}${warnings.length > 1 ? ` (+${warnings.length - 1} more)` : ''}` : '';
    if (!result.written.length) {
      pendingBooksRef.current = [];
      setBotImport(null);
      showNotice(`Nothing loaded: ${parts.join(' · ') || 'that file had no bots'}.${caveat}`);
      return;
    }
    try {
      for (const book of result.books) await saveBook(book);
      for (const bot of result.written) await saveBot(bot);
      if (result.books.length) setBooks((current) => [...current, ...result.books]);
      setBots(result.library);
      pendingBooksRef.current = [];
      setBotImport(null);
      showNotice(`Bots loaded — ${parts.join(' · ')}.${caveat}`);
    } catch {
      showNotice('Could not save the loaded bots. Check available space or permissions.', true);
    }
  }

  async function uploadPgn(event: ChangeEvent<HTMLInputElement>, creator = false) {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;
    const text = (await Promise.all(files.map((file) => file.text()))).join('\n\n');
    if (creator) { setCreatorPgn(text); setCreatorLabel(files.length === 1 ? files[0].name : `${files.length} files selected`); }
    else { setRawPgn(text); setParsedGames(null); setSourceLabel(files.length === 1 ? files[0].name : `${files.length} PGN files`); }
    showNotice(`${files.length} PGN ${files.length === 1 ? 'file' : 'files'} ready.`);
  }

  async function downloadLichess() {
    if (!lichessSpeeds.length) return showNotice('Pick at least one speed.', true);
    // The button label stays one short word; the count climbs on the note line so nothing resizes.
    setBuilderBusy('Downloading games');
    setBuilderNote('Lichess — connecting…');
    try {
      const text = await fetchLichessGames(lichessUsername, lichessRated, lichessSpeeds, lichessLimit, {
        onProgress: (games) => setBuilderNote(`Lichess — ${games} games`),
      });
      setRawPgn(text); setParsedGames(null);
      setSourceLabel(`Lichess / ${lichessUsername.trim()}`);
      setTargetPlayer(lichessUsername.trim());
      showNotice('Games downloaded. Choose a sample size and analyze.');
    } catch (error) { showNotice(error instanceof Error ? error.message : 'Could not reach Lichess from this browser.', true); }
    finally { setBuilderBusy(''); setBuilderNote(''); }
  }

  async function downloadChessCom() {
    if (!lichessSpeeds.length) return showNotice('Pick at least one speed.', true);
    setBuilderBusy('Downloading games');
    setBuilderNote('Chess.com — fetching the month…');
    try {
      const text = await fetchChessComGames(chesscomUsername, chesscomYear, chesscomMonth, lichessRated, lichessSpeeds);
      setRawPgn(text); setParsedGames(null);
      setSourceLabel(`Chess.com / ${chesscomUsername.trim()} ${chesscomYear}-${String(chesscomMonth).padStart(2, '0')}`);
      setTargetPlayer(chesscomUsername.trim());
      showNotice('Games downloaded. Choose a sample size and analyze.');
    } catch (error) { showNotice(error instanceof Error ? error.message : 'Could not reach Chess.com from this browser.', true); }
    finally { setBuilderBusy(''); setBuilderNote(''); }
  }

  async function analyzePgn() {
    if (!rawPgn) return showNotice('Upload PGN games or download a Lichess collection first.', true);
    if (sampleMode === 'player' && !targetPlayer.trim()) return showNotice('Enter the exact player name from the PGN headers.', true);
    setBuilderBusy('Parsing PGNs'); setBuilderProgress(0);
    try {
      const parsed = parsedGames ? { games: parsedGames, skipped: 0 } : await parsePgnCollection(rawPgn, (done, total) => setBuilderProgress(Math.round(done / total * 35)));
      setParsedGames(parsed.games);
      const { samples, matchingGames, available } = samplePlayerPositions(parsed.games, sampleSelector, Math.max(1, Math.min(1000, sampleCount)));
      setBuilderBusy('Profiling positions');
      const profile = await profilePositions(samples, (done) => setBuilderProgress(35 + Math.round(done / samples.length * 65)));
      // Only a non-default population is worth recording: a named player is already the assumed case.
      const scope = sampleMode === 'player' ? '' : ` (${sampleLabel.toLowerCase()})`;
      setDraft((current) => current ? { ...current, motifWeights: profile.weights, motifStats: profile.stats, gamesAnalyzed: matchingGames, samplesAnalyzed: samples.length, source: `${sourceLabel || 'PGN upload'}${scope}` } : current);
      const engine = engineRef.current;
      if (engine && stateRef.current !== 'playing') {
        setBuilderBusy('Measuring Stockfish win% bands'); setBuilderProgress(70);
        // One scored MultiPV sweep feeds both reports: the move-quality bands and the Stockfish fit.
        const analyzer = new PostGameAnalyzer();
        try {
          const qualitySamples = await collectQualitySamples(
            samples, analyzer,
            (done, total) => setBuilderProgress(70 + Math.round(done / Math.max(1, total) * 28)),
            () => false,
          );
          const quality = summarizeQuality(qualitySamples, { depth: QUALITY_DEPTH, lines: QUALITY_LINES });
          const fit = fitSfSliders(buildSfFitSamples(qualitySamples, profile.weights));
          if (quality.positions > 0) {
            setDraft((current) => current ? {
              ...current,
              quality,
              tuning: fit ? { ...current.tuning, ...fit.params } : current.tuning,
              sfFit: fit ? { ranAt: new Date().toISOString(), depth: QUALITY_DEPTH, ...fit.report } : current.sfFit,
            } : current);
          }
        } catch {
          // Assessment is optional: the motif profile still saves if the engine cannot run.
        } finally {
          analyzer.dispose();
          setBuilderProgress(100);
        }
      }
      const gameNoun = sampleMode === 'player' || sampleMode === 'all' ? 'games' : 'decisive games';
      showNotice(`Profiled ${samples.length} of ${available} positions from ${matchingGames} ${gameNoun}${scope}${parsed.skipped ? ` (${parsed.skipped} skipped)` : ''}. Save the bot to keep it.`);
    } catch (error) { showNotice(error instanceof Error ? error.message : 'Could not analyze those games.', true); }
    finally { setBuilderBusy(''); }
  }

  async function runCalibrationTest() {
    if (!draft) return;
    if (!rawPgn) return showNotice('Load the PGN games first: calibration replays the sampled positions.', true);
    if (sampleMode === 'player' && !targetPlayer.trim()) return showNotice('Enter the target player name first.', true);
    if (gameState === 'playing') return showNotice('Pause or finish the current game first; the engine is busy.', true);
    const engine = engineRef.current;
    if (!engine) return showNotice('Stockfish is not available.', true);
    setCalibBusy(true); setCalibProgress(0); calibCancelRef.current = false;
    try {
      await engine.start();
      const games = parsedGames || (await parsePgnCollection(rawPgn)).games;
      setParsedGames(games);
      const { samples } = samplePlayerPositions(games, sampleSelector, Math.max(10, Math.min(500, calibCount)));
      const book = books.find((item) => item.id === draft.bookId);
      analyzerRef.current ??= new PostGameAnalyzer();
      const report = await runCalibration(samples, draft, book, engine, setCalibProgress, () => calibCancelRef.current, analyzerRef.current);
      setDraft((current) => current ? { ...current, calibration: report } : current);
      showNotice(`Calibration finished on ${report.positions} positions. Save the bot to keep the report.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : 'Calibration failed.', true);
    } finally { setCalibBusy(false); }
  }

  async function runPuzzleNow() {
    if (!draft) return;
    if (stateRef.current === 'playing') return showNotice('Finish or pause the current game first; the engine is busy.', true);
    setPuzzleBusy(true); setPuzzleProgress(0); puzzleCancelRef.current = false;
    try {
      // Bot-only by default: Stockfish ranks would otherwise do most of the work and measure the engine.
      const engine = puzzleUseSf ? engineRef.current : null;
      if (engine) { try { await engine.start(); } catch { /* run without Stockfish ranks */ } }
      const report = await runPuzzleSuite(draft, engine && engine.status === 'ready' ? engine : null, (done) => setPuzzleProgress(done), () => puzzleCancelRef.current);
      if (report) {
        setDraft((current) => (current ? { ...current, puzzleSuite: report } : current));
        showNotice(`Puzzle suite: ${report.solved} of ${report.total} solved. Save the bot to keep the result.`);
      }
    } catch (error) {
      showNotice(error instanceof Error ? error.message : 'The puzzle suite could not run.', true);
    } finally { setPuzzleBusy(false); }
  }

  async function applyUserFromWorkspace(incoming: UserProfile | null) {
    if (!incoming) return;
    userRef.current = incoming;
    setUser(incoming);
    setUsernameDraft(incoming.username);
    await saveUser(incoming);
  }

  function saveUsername() {
    const problem = validUsername(usernameDraft);
    if (problem) return showNotice(problem, true);
    const next = { ...userRef.current, username: usernameDraft.trim() };
    userRef.current = next;
    setUser(next);
    saveUser(next).catch(() => {});
    showNotice(`Username set to ${next.username}.`);
  }

  async function autosaveNow(handle: BackupHandle) {
    try {
      const wrote = await writeBackupHandle(handle, exportWorkspace(botsRef.current, booksRef.current, userRef.current));
      setAutosave({ status: wrote ? 'on' : 'needs-permission', name: handle.name, savedAt: wrote ? new Date().toISOString() : '' });
    } catch {
      setAutosave((current) => ({ ...current, status: 'error' }));
    }
  }

  async function allowAutosave() {
    if (!linkedBackup) return;
    if ((await linkedBackup.requestPermission?.({ mode: 'readwrite' })) !== 'granted') return showNotice('Autosave still needs permission to write the file.', true);
    setAutosave({ status: 'on', name: linkedBackup.name, savedAt: '' });
    await autosaveNow(linkedBackup);
  }

  async function linkBackupFile(kind: 'new' | 'existing') {
    const picker = window as unknown as {
      showSaveFilePicker?: (options: unknown) => Promise<BackupHandle>;
      showOpenFilePicker?: (options: unknown) => Promise<BackupHandle[]>;
    };
    const types = [{ description: 'Motif Studio backup', accept: { 'application/json': ['.json'] } }];
    try {
      let handle: BackupHandle;
      if (kind === 'new') {
        if (!picker.showSaveFilePicker) return showNotice('Autosave needs Chrome or Edge on a secure page. Use Download backup instead.', true);
        handle = await picker.showSaveFilePicker({ suggestedName: 'motif-studio-backup.json', types });
        if ((await handle.requestPermission?.({ mode: 'readwrite' })) !== 'granted') return showNotice('Permission to write that file was not granted.', true);
        if (!(await writeBackupHandle(handle, exportWorkspace(botsRef.current, booksRef.current, userRef.current)))) return showNotice('The file could not be written.', true);
      } else {
        if (!picker.showOpenFilePicker) return showNotice('Autosave needs Chrome or Edge on a secure page.', true);
        [handle] = await picker.showOpenFilePicker({ types, multiple: false });
        if ((await handle.requestPermission?.({ mode: 'readwrite' })) !== 'granted') return showNotice('Permission to write that file was not granted.', true);
        const file = await handle.getFile!();
        const workspace = importWorkspace(await file.text());
        if (!window.confirm(`Replace the library with ${workspace.bots.length} bots and ${workspace.books.length} books from ${file.name}, and autosave to it from now on?`)) return;
        await replaceWorkspace(workspace.bots, workspace.books);
        await applyUserFromWorkspace(workspace.user);
        botsRef.current = workspace.bots;
        booksRef.current = workspace.books;
        setBots(workspace.bots);
        setBooks(workspace.books);
        setSelectedBotId(workspace.bots[0]?.id || '');
        setDraft(workspace.bots[0] ? structuredClone(workspace.bots[0]) : blankBot());
      }
      await saveBackupHandle(handle);
      setLinkedBackup(handle);
      setAutosave({ status: 'on', name: handle.name, savedAt: new Date().toISOString() });
      showNotice(`Autosave is on: every bot and rating change is written to ${handle.name}.`);
    } catch (error) {
      if ((error as Error).name !== 'AbortError') showNotice(error instanceof Error ? error.message : 'Could not link the backup file.', true);
    }
  }

  async function unlinkBackup() {
    await clearBackupHandle();
    setLinkedBackup(null);
    setAutosave({ status: 'off', name: '', savedAt: '' });
    showNotice('Autosave is off. The browser library is still saved.');
  }

  async function importBinFiles(files: FileList | null, attach: boolean) {
    if (!files?.length) return;
    try {
      const imported: BookRecord[] = [];
      for (const file of Array.from(files)) {
        if (!file.name.toLowerCase().endsWith('.bin')) throw new Error('Select a Polyglot .bin file.');
        const data = await file.arrayBuffer();
        const details = inspectBook(data);
        const book: BookRecord = { id: crypto.randomUUID(), name: file.name.replace(/\.bin$/i, ''), data, ...details, source: 'Uploaded .bin', createdAt: new Date().toISOString() };
        await saveBook(book); imported.push(book);
      }
      setBooks((current) => [...current, ...imported]);
      if (attach && imported[0]) updateDraft({ bookId: imported[0].id });
      showNotice(`${imported.length} Polyglot ${imported.length === 1 ? 'book' : 'books'} added to your library.`);
    } catch (error) { showNotice(error instanceof Error ? error.message : 'Could not import book.', true); }
  }

  async function generateDraftBook() {
    if (!rawPgn) return showNotice('Load PGNs first to make a book from them.', true);
    if (targetOnly && sampleMode === 'player' && !targetPlayer.trim()) return showNotice('Enter a target player or turn off Target only.', true);
    setBuilderBusy('Creating Polyglot book');
    try {
      const games = parsedGames || (await parsePgnCollection(rawPgn)).games;
      setParsedGames(games);
      const name = `${sampleLabel || draft?.name || 'Custom'} repertoire`;
      const book = createBook(games, name, Math.max(1, Math.min(80, maxBookPly)), targetOnly ? sampleSelector : null);
      await saveBook(book); setBooks((current) => [...current, book]); updateDraft({ bookId: book.id });
      showNotice(`${name} created and attached. Save the bot to keep the link.`);
    } catch (error) { showNotice(error instanceof Error ? error.message : 'Could not generate book.', true); }
    finally { setBuilderBusy(''); }
  }

  async function generateLibraryBook() {
    if (!creatorPgn) return showNotice('Upload one or more PGNs to make a book.', true);
    setBookBusy(true);
    try {
      const { games } = await parsePgnCollection(creatorPgn);
      const book = createBook(games, creatorName.trim() || 'My opening book', Math.max(1, Math.min(80, creatorPly)), creatorTarget.trim() || null);
      await saveBook(book); setBooks((current) => [...current, book]);
      showNotice(`${book.name} created from ${games.length} games.`);
    } catch (error) { showNotice(error instanceof Error ? error.message : 'Could not generate book.', true); }
    finally { setBookBusy(false); }
  }

  async function openBookFolder() {
    const picker = (window as PickerWindow).showDirectoryPicker;
    if (!picker) return showNotice('Folder access requires Chrome or Edge on HTTPS. Use Upload .bin instead.', true);
    try {
      const folder = await picker();
      const files: File[] = [];
      for await (const handle of (folder as unknown as { values(): AsyncIterable<FileSystemHandle> }).values()) {
        if (handle.kind === 'file' && handle.name.toLowerCase().endsWith('.bin')) files.push(await (handle as FileSystemFileHandle).getFile());
      }
      if (!files.length) return showNotice('There are no .bin books in that folder.', true);
      const imported: BookRecord[] = [];
      for (const file of files) {
        const data = await file.arrayBuffer(); const details = inspectBook(data);
        const book: BookRecord = { id: crypto.randomUUID(), name: file.name.replace(/\.bin$/i, ''), data, ...details, source: `Folder / ${folder.name}`, createdAt: new Date().toISOString() };
        await saveBook(book); imported.push(book);
      }
      setBooks((current) => [...current, ...imported]);
      showNotice(`${imported.length} books copied into your browser library from ${folder.name}.`);
    } catch (error) { if ((error as Error).name !== 'AbortError') showNotice('Folder could not be read or contains an invalid Polyglot book.', true); }
  }

  async function deleteBook(book: BookRecord) {
    const attached = bots.filter((bot) => bot.bookId === book.id);
    if (!window.confirm(`Delete ${book.name}?${attached.length ? ` It will be detached from ${attached.length} bot(s).` : ''}`)) return;
    try {
      await removeBook(book.id);
      const updated = bots.map((bot) => bot.bookId === book.id ? { ...bot, bookId: null } : bot);
      for (const bot of updated.filter((item) => attached.some((old) => old.id === item.id))) await saveBot(bot);
      setBots(updated); setBooks((current) => current.filter((item) => item.id !== book.id));
      setDraft((current) => current?.bookId === book.id ? { ...current, bookId: null } : current);
      showNotice('Book removed from the local library.');
    } catch { showNotice('Could not delete the book.', true); }
  }

  function downloadBackup() {
    downloadFile(exportWorkspace(bots, books, user), `motif-studio-backup-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
    showNotice('Workspace backup downloaded. It includes bots and complete .bin books.');
  }

  async function backupToFolder() {
    const picker = (window as PickerWindow).showDirectoryPicker;
    if (!picker) return showNotice('Folder access requires Chrome or Edge on HTTPS. Download the JSON backup instead.', true);
    try {
      const folder = await picker();
      const handle = await folder.getFileHandle('motif-studio-backup.json', { create: true });
      const writable = await handle.createWritable();
      await writable.write(exportWorkspace(bots, books, user)); await writable.close();
      showNotice(`Backup saved in ${folder.name}/motif-studio-backup.json.`);
    } catch (error) { if ((error as Error).name !== 'AbortError') showNotice('Could not write to that folder.', true); }
  }

  async function loadBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; event.target.value = '';
    if (!file) return;
    try {
      const workspace = importWorkspace(await file.text());
      if (!window.confirm(`Replace the local library with ${workspace.bots.length} bots and ${workspace.books.length} books from this backup?`)) return;
      await replaceWorkspace(workspace.bots, workspace.books);
      await applyUserFromWorkspace(workspace.user);
      analyzerRef.current?.stop();
      setGameAnalysis(null);
      setStudySession(null);
      setSetupCollapsed(false);
      gameTokenRef.current += 1; engineRef.current?.cancel(); setState('setup');
      gameRef.current = new Chess();
      recordsRef.current = []; setMoveRecords([]); setGamePly(0); setViewPly(null);
      clocksRef.current = initialClocks(timeControl); setDisplayClocks(clocksRef.current);
      setMatchBot(null); setThinking(''); setResultText('Set the clock and start a game.');
      setBots(workspace.bots); setBooks(workspace.books);
      setSelectedBotId(workspace.bots[0]?.id || '');
      setDraft(workspace.bots[0] ? structuredClone(workspace.bots[0]) : blankBot());
      showNotice('Workspace restored from backup.');
    } catch (error) { showNotice(error instanceof Error ? error.message : 'Could not load backup.', true); }
  }

  const playedPly = moveRecords.length;
  const lastMove = moveRecords[currentPly - 1];
  const topColor = orientation === 'w' ? 'b' : 'w';
  const topIsHuman = topColor === humanColor;
  const turn = viewedPosition.turn();
  const isHistorical = viewPly !== null;
  const activeControl = gameState === 'setup' ? timeControl : activeControlRef.current;
  const gameActions = (gameState === 'playing' || gameState === 'paused') ? (
    <div className="game-actions">
      <button type="button" onClick={togglePause}>{gameState === 'paused' ? <Play size={14} /> : <Pause size={14} />}{gameState === 'paused' ? 'Resume clocks' : 'Pause clocks'}</button>
      <button type="button" onClick={() => { if (window.confirm('Resign this game?')) finishGame(humanColor === 'w' ? '0-1' : '1-0', 'You resigned.', 'Resignation'); }}><Flag size={13} /> Resign</button>
    </div>
  ) : null;
  /**
   * The phone review's own readout. The arrow controls sit under the board while the scoresheet may have
   * scrolled the move away, so the bar says which ply the board is showing.
   */
  const reviewMoveLabel = currentPly === 0
    ? 'Starting position'
    : `${Math.ceil(currentPly / 2)}${currentPly % 2 === 1 ? '.' : '...'} ${moveRecords[currentPly - 1]?.san ?? ''}`.trim();
  // The mass builder and mass editor are opened from the Bot library now (no keyboard shortcut).

  const bookName = books.find((book) => book.id === draft?.bookId)?.name;

  return (
    <div className={`app-shell ${phoneReview ? 'review-shell' : ''}`}>
      <aside className="sidebar">
        <div className="sidebar-top">
          <button type="button" className="brand" onClick={() => setView('play')} aria-label="Motif Chess Studio home">
            <span className="brand-symbol"><img src={`${import.meta.env.BASE_URL}pieces/wN.svg`} alt="" /></span>
            <span className="brand-wordmark"><strong>MOTIF</strong><small>CHESS STUDIO</small></span>
          </button>
          <div className="sidebar-group-label">WORKSPACE</div>
          <nav className="nav-list" aria-label="Main navigation">
            {NAV.filter((item) => !item.hidden).map(({ id, label, icon: Icon }) => (
              <button type="button" key={id} className={`nav-item ${view === id ? 'active' : ''}`} onClick={() => { if (id === 'builder') startNewBot(); else if (id === 'builder2') startNewModelBot(); else setView(id); }} aria-label={label} aria-current={view === id ? 'page' : undefined}>
                <Icon size={18} strokeWidth={1.8} /><span>{label}</span>{view === id && <span className="nav-indicator" />}
              </button>
            ))}
          </nav>
        </div>
        <div className="sidebar-bottom">
          <div className="status-block">
            <div className="engine-line">
              <span className={`engine-dot ${engineStatus}`} />
              <div>
                <strong>Stockfish 19 {engineBuild === 'full' ? 'Full' : 'Lite'}</strong>
                <small>{engineStatus === 'ready' ? 'WASM engine ready' : engineStatus === 'loading' ? (engineBuild === 'full' ? 'Downloading full engine…' : 'Starting local engine…') : engineStatus === 'error' ? 'Engine unavailable' : (engineBuild === 'full' ? 'CDN engine selected' : 'Local engine')}</small>
              </div>
            </div>
            <button type="button" className="local-first-pill" onClick={() => setView('storage')} title="All bots, books, and games stay in your browser">
              <span className="local-dot" />
              <span>LOCAL-FIRST</span>
              <CircleHelp size={13} />
            </button>
          </div>
          <p>Made for the love of the game.<br />Kept entirely on your device.</p>
          <span className="sidebar-version">MOTIF STUDIO / V1.0</span>
        </div>
      </aside>

      <div className={`main-shell view-${view} ${mobileFocus ? 'focus-play-shell' : ''} ${phoneReview ? 'review-play-shell' : ''}`}>
        <main className="content">
          <AnimatePresence mode="wait">
            {view === 'play' && (
              <motion.div key="play" className={`view-content play-view ${mobileFocus ? 'focus-play' : ''} ${phoneReview ? 'review-play' : ''}`} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3 }}>
                {!mobileFocus && !phoneReview && <Header eyebrow="01 / THE BOARD" title={<>A game with <em>character.</em></>} description="Play a personality, not just an engine. Every move has a point of view." action={<button className="header-link" type="button" onClick={() => setView('builder')}>Make your own bot <ArrowRight size={16} /></button>} />}
                <div className={`play-grid ${phoneReview ? 'review-grid' : ''}`}>
                  <section className="board-area" aria-label="Live chess game">
                    <PlayerLine
                      name={topIsHuman ? user.username : opponent ? botUsername(opponent) : 'Choose an opponent'}
                      rating={topIsHuman ? user.rating : opponent?.rating}
                      subtitle={topIsHuman ? 'Playing from the other side' : gameState === 'playing' && thinking ? thinking : `Playing ${topColor === 'w' ? 'white' : 'black'}`}
                      clock={viewedClocks[topColor]}
                      active={gameState === 'playing' && !isHistorical && turn === topColor}
                      human={topIsHuman}
                      low={viewedClocks[topColor] < 30000}
                    />
                    <motion.div className="board-motion" initial={{ opacity: 0, scale: 0.985 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.48, ease: 'easeOut' }}>
                      <ChessBoard position={viewedPosition} humanColor={humanColor} orientation={orientation} canMove={gameState === 'playing' && !isHistorical && turn === humanColor} lastMove={lastMove} premove={premove} allowPremove={gameState === 'playing' && !isHistorical && turn !== humanColor} onPremove={queuePremove} onCancelPremove={clearPremove} onMove={(from, to, promotion) => commitMove(from, to, promotion, 'human')} />
                    </motion.div>
                    <PlayerLine
                      name={topIsHuman ? (opponent ? botUsername(opponent) : 'Choose an opponent') : user.username}
                      rating={topIsHuman ? opponent?.rating : user.rating}
                      subtitle={topIsHuman ? `Playing ${orientation === 'w' ? 'white' : 'black'}` : gameState === 'playing' && turn === humanColor && !isHistorical ? 'Your move' : `Playing ${humanColor === 'w' ? 'white' : 'black'}`}
                      clock={viewedClocks[orientation]}
                      active={gameState === 'playing' && !isHistorical && turn === orientation}
                      human={!topIsHuman}
                      low={viewedClocks[orientation] < 30000}
                    />
                    {lineNote && <div className="line-banner" role="status"><Info size={14} /> {lineNote}</div>}
                    <div className="board-footer">
                      <div className="live-state"><span className={`live-dot ${gameState === 'playing' ? 'on' : ''}`} />{isHistorical ? `VIEWING PLY ${currentPly} OF ${playedPly}` : gameState === 'finished' ? resultText : gameState === 'paused' ? 'CLOCKS PAUSED' : gameState === 'setup' ? 'READY TO PLAY' : thinking || (turn === humanColor ? 'YOUR MOVE' : 'OPPONENT TO MOVE')}</div>
                      {isHistorical && <button type="button" className="return-live" onClick={() => setViewPly(null)}>Return to live <ArrowRight size={14} /></button>}
                      <button type="button" className="board-tool" onClick={() => setMoveSound((current) => !current)} title={moveSound ? 'Move sound on' : 'Move sound muted'} aria-label={moveSound ? 'Mute move sound' : 'Unmute move sound'} aria-pressed={moveSound}>{moveSound ? <Volume2 size={14} /> : <VolumeX size={14} />}</button>
                      <button type="button" className="board-tool" onClick={() => setOrientation((current) => current === 'w' ? 'b' : 'w')} title="Flip board"><RotateCcw size={14} /> Flip board</button>
                    </div>
                    {(mobileFocus || phoneReview) && (
                      <div className="mobile-play-bar">
                        <div className="mobile-move-strip" ref={mobileMoveStripRef} aria-label="Move history">
                          {!moveRecords.length ? <span className="mobile-move-empty">Your moves appear here.</span> : moveRecords.map((record, index) => {
                            const ply = index + 1;
                            return (
                              <button
                                key={ply}
                                type="button"
                                className={`strip-move ${currentPly === ply ? 'selected' : ''}`}
                                onClick={() => setViewPly(ply === moveRecords.length ? null : ply)}
                                title={`Clock ${formatClock(record.clockMs)} / spent ${(record.usedMs / 1000).toFixed(1)}s`}
                                aria-label={`Move ${Math.floor(index / 2) + 1} ${index % 2 === 0 ? 'white' : 'black'} ${record.san}${currentPly === ply ? ', viewing' : ''}`}
                              >
                                {index % 2 === 0 && <span className="strip-number">{index / 2 + 1}.</span>}
                                <strong>{record.san}</strong>
                              </button>
                            );
                          })}
                        </div>
                        {/* Finished game on a phone: the arrows live at the lower right, under the board, so a game
                            can be replayed without the scoresheet — and without ever scrolling the board away. */}
                        {phoneReview && (
                          <div className="mobile-review-bar">
                            <span className="review-ply" aria-live="polite">{reviewMoveLabel}</span>
                            <div className="history-arrows" role="group" aria-label="Step through the game">
                              <button type="button" aria-label="Jump to the first position" title="First position" onClick={() => setViewPly(0)} disabled={currentPly === 0}><ChevronLeft size={15} /><ChevronLeft size={15} /></button>
                              <button type="button" aria-label="Step back one move" title="Previous move" onClick={() => setViewPly(Math.max(0, currentPly - 1))} disabled={currentPly === 0}><ChevronLeft size={18} /></button>
                              <button type="button" aria-label="Step forward one move" title="Next move" onClick={() => setViewPly(currentPly + 1 >= playedPly ? null : currentPly + 1)} disabled={currentPly >= playedPly}><ChevronRight size={18} /></button>
                              <button type="button" aria-label="Jump to the latest position" title="Latest position" onClick={() => setViewPly(null)} disabled={!isHistorical}><ChevronRight size={15} /><ChevronRight size={15} /></button>
                            </div>
                          </div>
                        )}
                        {mobileFocus && gameActions}
                      </div>
                    )}
                  </section>

                  {!mobileFocus && (
                  <aside className="match-panel">
                    <div className="match-panel-top">
                      <div className="match-panel-title-wrap">
                        <span className="eyebrow">YOUR MATCH · {bots.length} {bots.length === 1 ? 'BOT' : 'BOTS'} IN POOL</span>
                        <h2>{setupCollapsed && opponent ? `vs ${botUsername(opponent)}` : 'Game setup'}</h2>
                      </div>
                      <div className="match-panel-right">
                        <span className="match-status">{gameState === 'playing' ? 'IN PLAY' : gameState === 'paused' ? 'PAUSED' : gameState === 'finished' ? 'FINISHED' : 'NEW GAME'}</span>
                        <button
                          type="button"
                          className="setup-collapse-btn"
                          aria-expanded={!setupCollapsed}
                          onClick={() => setSetupCollapsed((v) => !v)}
                        >
                          {setupCollapsed ? <>Setup <ChevronDown size={13} /></> : <>Hide <ChevronUp size={13} /></>}
                        </button>
                      </div>
                    </div>

                    {!setupCollapsed && (
                      <div className="setup-drawer">
                        <div className="setup-top-grid">
                          <div className="opponent-group">
                            <div className="field-header"><label htmlFor="opponent-select">OPPONENT</label><button type="button" onClick={() => setView('builder')}>Edit bots <ArrowRight size={12} /></button></div>
                            <div className="select-wrap"><select id="opponent-select" value={selectedBotId} onChange={(event) => setSelectedBotId(event.target.value)} disabled={loading || !bots.length}>{bots.length ? bots.map((bot) => <option key={bot.id} value={bot.id}>{botUsername(bot)} ({Math.round(bot.rating)})</option>) : <option value="">No bots saved</option>}</select></div>
                          </div>
                          <div className="color-group">
                            <div className="field-header"><label>PLAY AS</label></div>
                            <div className="color-switch"><button type="button" className={setupColor === 'w' ? 'active' : ''} onClick={() => setSetupColor('w')}><span className="color-piece white-piece" /> White</button><button type="button" className={setupColor === 'b' ? 'active' : ''} onClick={() => setSetupColor('b')}><span className="color-piece black-piece" /> Black</button></div>
                          </div>
                        </div>
                        <p className="field-caption">{selectedBot?.description || 'Build a personality to get started.'}</p>

                        <div className="time-heading">
                          <span>TIME CONTROL</span>
                          <div className="time-presets" role="group" aria-label="Time control presets">
                            {TIME_PRESETS.map((preset) => (
                              <button
                                key={preset.label}
                                type="button"
                                className={`preset-pill ${isSamePreset(timeControl, preset.control) ? 'active' : ''}`}
                                onClick={() => setTimeControl(structuredClone(preset.control))}
                                title={`Apply ${preset.label} preset`}
                              >
                                {preset.label}
                              </button>
                            ))}
                          </div>
                        </div>
                        <StageEditor stage={timeControl.primary} onChange={(primary) => setTimeControl((current) => ({ ...current, primary }))} />
                        {timeControl.primary.moves === 'G' ? <div className="no-second-stage"><Info size={14} /> Stage 1 is G. No second stage will be used.</div> : <StageEditor stage={timeControl.secondary} secondary onChange={(secondary) => setTimeControl((current) => ({ ...current, secondary }))} />}

                        <div className="setup-actions-row">
                          <button
                            type="button"
                            className="primary-button random-match-button"
                            onClick={startRandomMatch}
                            disabled={loading || !bots.length}
                            title="Assign random color & pair with closest-rated bot avoiding recent opponents"
                          >
                            <Shuffle size={14} /> {gameState === 'finished' ? 'Next Random Opponent' : 'Random Match'}
                          </button>
                          <button
                            type="button"
                            className="secondary-button start-button"
                            onClick={() => startGame()}
                            disabled={loading || !selectedBot}
                          >
                            <Play size={14} fill="currentColor" /> {gameState === 'setup' ? 'Start game' : 'Start new game'}
                          </button>
                        </div>
                        {gameState === 'setup' && <p className="setup-footnote">Random Match pairs near your Elo ({Math.round(user.rating)}) with random color.</p>}
                      </div>
                    )}

                    {gameActions}

                    {gameState === 'finished' && setupCollapsed && (
                      gameKind === 'tournament' ? (
                        <div className="postgame-match-bar single">
                          <button type="button" className="primary-button next-random-button" onClick={() => setView('tournament')}>
                            <Trophy size={14} /> Back to tournament
                          </button>
                        </div>
                      ) : gameKind === 'exercise' ? (
                        <div className="postgame-match-bar">
                          {studyPractice?.random && (
                            <button type="button" className="primary-button next-random-button" onClick={startNextRandomStudyBot} title="Start the next study game against a new random bot">
                              <Shuffle size={14} /> Next random bot
                            </button>
                          )}
                          <button type="button" className="outline-button compact rematch-button" onClick={() => setView('study')}>
                            Back to study
                          </button>
                        </div>
                      ) : (
                        <div className="postgame-match-bar">
                          <button
                            type="button"
                            className="primary-button next-random-button"
                            onClick={startRandomMatch}
                            disabled={loading || !bots.length}
                            title="Assign random color & pair with closest-rated bot avoiding recent opponents"
                          >
                            <Shuffle size={14} /> Next Random Opponent
                          </button>
                          <button
                            type="button"
                            className="outline-button compact rematch-button"
                            onClick={() => startGame()}
                            disabled={loading || !selectedBot}
                          >
                            <Play size={13} fill="currentColor" /> Start new game
                          </button>
                        </div>
                      )
                    )}

                    {gameState === 'finished' && playedPly > 0 && (
                      <div className="postgame-analysis-box">
                        {!gameAnalysis ? (
                          <div className="analysis-trigger-row">
                            <button type="button" className="secondary-button analyze-game-btn" onClick={runPostGameAnalysis}>
                              <Activity size={14} /> Analyze Game (SF19 · d20)
                            </button>
                            <span className="analysis-trigger-note">Accuracy, ACPL &amp; win% swings</span>
                          </div>
                        ) : (
                          <>
                            {gameAnalysis.status === 'running' && (
                              <div className="analysis-progress-wrap">
                                <div className="analysis-progress-top">
                                  <span><LoaderCircle size={12} className="spin" /> Analyzing {gameAnalysis.completedPlies}/{gameAnalysis.totalPlies} · SF19 d{gameAnalysis.targetDepth}</span>
                                  <button type="button" className="mini-stop-btn" onClick={stopPostGameAnalysis}><StopIcon size={11} /> Stop</button>
                                </div>
                                <div className="progress-track"><span style={{ width: `${Math.round((gameAnalysis.completedPlies / Math.max(1, gameAnalysis.totalPlies)) * 100)}%` }} /></div>
                              </div>
                            )}

                            {gameAnalysis.moves.length > 0 && (
                              <div className="analysis-summary-grid">
                                {(['w', 'b'] as const).map((side) => {
                                  const stats = gameAnalysis.summary[side];
                                  const label = side === humanColor ? user.username : opponent ? botUsername(opponent) : side === 'w' ? 'White' : 'Black';
                                  return (
                                    <div key={side} className="analysis-side-card">
                                      <div className="analysis-side-head">
                                        <span className={`color-piece ${side === 'w' ? 'white-piece' : 'black-piece'}`} />
                                        <strong>{label}</strong>
                                        <b>{stats.accuracy.toFixed(1)}%</b>
                                      </div>
                                      <div className="analysis-side-metrics">
                                        <span>{stats.acpl} ACPL</span>
                                        <span className="err-counts">
                                          <i className="inacc">{stats.inaccuracies}?!</i>
                                          <i className="mist">{stats.mistakes}?</i>
                                          <i className="blund">{stats.blunders}??</i>
                                          {stats.missedWins > 0 && <i className="miss">{stats.missedWins}M</i>}
                                          {stats.materialLosses > 0 && <i className="loss">{stats.materialLosses}L</i>}
                                        </span>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {(gameAnalysis.status === 'stopped' || gameAnalysis.status === 'error') && (
                              <div className="analysis-stopped-row">
                                <span>{gameAnalysis.status === 'error' ? (gameAnalysis.error || 'Analysis stopped.') : `Stopped at ply ${gameAnalysis.completedPlies}/${gameAnalysis.totalPlies}.`}</span>
                                <button type="button" className="mini-link" onClick={runPostGameAnalysis}>Re-run SF19 · d20</button>
                              </div>
                            )}

                            {(() => {
                              const mv = currentPly >= 1 ? gameAnalysis.moves[currentPly - 1] : undefined;
                              if (!mv) return null;
                              const moveNum = `${Math.ceil(currentPly / 2)}${currentPly % 2 === 1 ? '.' : '...'}`;
                              // The M/L reading the blunder note carries: why this `??` was a `??`. The pills are the
                              // tag, the note after the drop is the measurement behind it.
                              const note = mv.blunder;
                              return (
                                <div className={`ply-inspector ${mv.classification}`}>
                                  <span className="ply-insp-move">{moveNum} {mv.playedSan}{mv.glyph}</span>
                                  <span className={`ply-insp-badge ${mv.classification}`}>{mv.classification}</span>
                                  {note?.tags.map((tag) => (
                                    <span key={tag} className={`ply-insp-tag ${tag === 'L' ? 'loss' : 'miss'}`} title={note.text}>{tag}</span>
                                  ))}
                                  <span className="ply-insp-eval">{mv.evalAfterLabel}</span>
                                  {mv.winDrop >= 1 && <span className="ply-insp-drop">-{mv.winDrop.toFixed(1)}%</span>}
                                  {note && (
                                    <span className="ply-insp-note">{note.tags.map((tag) => tagLabel(note, tag)).join(' · ')}</span>
                                  )}
                                  {mv.bestSan && mv.bestSan !== mv.playedSan && mv.classification !== 'best' && (
                                    <span className="ply-insp-best">Best: <strong>{mv.bestSan}</strong></span>
                                  )}
                                </div>
                              );
                            })()}
                          </>
                        )}
                      </div>
                    )}

                    {playedPly > 0 && (setupCollapsed || gameState === 'finished') && (
                      <GameCharts
                        moveRecords={moveRecords}
                        analysis={gameAnalysis}
                        currentPly={currentPly}
                        onSelectPly={(ply) => setViewPly(ply >= moveRecords.length ? null : ply)}
                      />
                    )}

                    <div className="panel-divider" />
                    <div className="moves-heading"><div><span className="eyebrow">GAME RECORD</span><h2>Moves & clocks</h2></div><span>{playedPly ? `${Math.ceil(playedPly / 2)} MOVES` : 'NO MOVES'}</span></div>
                    <div className="move-list" ref={moveListRef} aria-label="Move history">
                      {!moveRecords.length ? <div className="move-empty"><FileText size={20} strokeWidth={1.2} /><span>Your moves will appear here.<br />So will every second spent.</span></div> : (
                        Array.from({ length: Math.ceil(moveRecords.length / 2) }, (_, index) => (
                          <div className="move-pair" key={index}>
                            <span className="move-number">{index + 1}.</span>
                            {[moveRecords[index * 2], moveRecords[index * 2 + 1]].map((record, sideIndex) => {
                              if (!record) return <span key={sideIndex} className="move-placeholder" />;
                              const ply = index * 2 + sideIndex + 1;
                              const mv = gameAnalysis?.moves[ply - 1];
                              const evalNote = mv ? ` / eval ${mv.evalAfterLabel}${mv.bestSan && mv.bestSan !== mv.playedSan ? ` (best ${mv.bestSan})` : ''}` : '';
                              return (
                                <button
                                  key={sideIndex}
                                  type="button"
                                  className={`move-cell ${currentPly === ply ? 'selected' : ''}`}
                                  onClick={() => setViewPly(ply === moveRecords.length ? null : ply)}
                                  title={`Clock ${formatClock(record.clockMs)} / spent ${(record.usedMs / 1000).toFixed(1)}s${record.searchMs !== undefined ? ` (${(record.searchMs / 1000).toFixed(1)}s search)` : ''} / ${record.source}${record.engineBuild ? ` on ${record.engineBuild}` : ''}${record.tacticalNote ? ` / ${record.tacticalNote}` : ''}${evalNote}`}
                                >
                                  <span className="move-san-wrap">
                                    <strong>{record.san}</strong>
                                    {mv?.glyph && <em className={`move-glyph ${mv.classification}`}>{mv.glyph}</em>}
                                    {mv && mv.blunder && mv.blunder.tags.map((tag) => (
                                      <em
                                        key={tag}
                                        className={`move-tag ${tag === 'L' ? 'loss' : 'miss'}`}
                                        title={mv.blunder!.text}
                                      >{tag}</em>
                                    ))}
                                  </span>
                                  <small>{mv ? mv.evalAfterLabel : formatClock(record.clockMs)}</small>
                                </button>
                              );
                            })}
                          </div>
                        ))
                      )}
                    </div>
                    <div className="history-controls">
                      <div className="history-arrows">
                        <button type="button" aria-label="First position" title="First position (Home)" onClick={() => setViewPly(0)} disabled={!playedPly}><ChevronLeft size={15} /><ChevronLeft size={15} /></button>
                        <button type="button" aria-label="Previous position" title="Previous move (←)" onClick={() => setViewPly(Math.max(0, currentPly - 1))} disabled={!playedPly || currentPly === 0}><ChevronLeft size={17} /></button>
                        <button type="button" aria-label="Next position" title="Next move (→)" onClick={() => setViewPly(currentPly + 1 >= playedPly ? null : currentPly + 1)} disabled={!playedPly || currentPly === playedPly}><ChevronRight size={17} /></button>
                        <button type="button" aria-label="Latest position" title="Live position (End)" onClick={() => setViewPly(null)} disabled={!playedPly || !isHistorical}><ChevronRight size={15} /><ChevronRight size={15} /></button>
                      </div>
                      <span className="stage-summary">{activeControl.primary.moves === 'G' ? 'GAME / 1 STAGE' : viewedClocks.stage[turn] === 2 ? 'STAGE 2 / G' : `STAGE 1 · ${Math.max(0, Number(activeControl.primary.moves) - viewedClocks.moves[turn])} TO CTL`}</span>
                      <div className="pgn-actions">
                        <button type="button" className="export-link" aria-label="Copy PGN" onClick={copyPgn}>
                          {pgnCopied ? <Check size={13} /> : <Copy size={13} />} {pgnCopied ? 'Copied' : 'Copy'}
                        </button>
                        <button type="button" className="export-link" onClick={exportPgn}><Download size={14} /> PGN</button>
                      </div>
                    </div>
                  </aside>
                  )}
                </div>
              </motion.div>
            )}

            {view === 'study' && (
              <motion.div key="study" className="view-content study-view" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3 }}>
                <Header eyebrow="02 / STUDY LAB" title={<>Study a line, <em>then test it.</em></>} description="Practice your opening against a bot, or let Stockfish 19 play your side against any of your bots from the same position." />
                <StudyLab bots={bots} userRating={user.rating} playControl={timeControl} onPractice={startPractice} onRandomPractice={startRandomStudyPractice} canNextRandomBot={Boolean(studyPractice?.random && studyPractice.sessionKey && studyPractice.sessionKey === (studySession?.key ?? null))} onNextRandomBot={startNextRandomStudyBot} sessionKey={studySession?.key ?? null} sessionGames={studySession?.games ?? []} onSessionKey={handleSessionKey} onAppendSessionGames={appendSessionGames} runner={studyRunner} notify={showNotice} />
              </motion.div>
            )}

            {view === 'tournament' && (
              <motion.div key="tournament" className="view-content study-view" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3 }}>
                <Header eyebrow="03 / THE ARENA" title={<>Let the bots <em>settle it.</em></>} description="Round-robin tournaments between your bots, with live standings, game review and Elo ratings that persist." />
                <TournamentView bots={bots} user={user} tournament={tournamentRunner.tournament} pendingHuman={tournamentRunner.pendingHuman} runner={tournamentRunner} onPlayHumanGame={playTournamentGame} onResetRatings={resetRatings} notify={showNotice} />
              </motion.div>
            )}

            {view === 'library' && (
              <motion.div key="library" className="view-content library-view" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3 }}>
                <Header eyebrow="04 / BOT LIBRARY" title={<>Your stable of <em>players.</em></>} description="Every personality you have built lives here. Open one to edit it, or start a fresh profile from scratch." action={<button type="button" className="primary-button" onClick={startNewBot}><Plus size={16} /> New bot</button>} />
                <div className="bot-library-toolbar">
                  <label className="form-field bot-library-search"><span>SEARCH</span><input value={libraryQuery} onChange={(event) => setLibraryQuery(event.target.value)} placeholder="Search by name, handle or style" /></label>
                  <div className="bot-library-tools">
                    <span className="bot-library-count">{bots.length} {bots.length === 1 ? 'BOT' : 'BOTS'}</span>
                    <button type="button" className="board-tool" title="Mass create bots (Lichess)" aria-label="Mass create bots" onClick={() => setView('mass')}><Layers size={16} /></button>
                    <button type="button" className="board-tool" title="Mass edit bot play style" aria-label="Mass edit bots" onClick={() => setView('massedit')}><SlidersHorizontal size={16} /></button>
                    {/* The library's own file: every bot with its rating and the book it opens with (no player profile). */}
                    <button type="button" className="board-tool" title="Save every bot as one .json: ratings, play styles, models and the opening book each one plays. Your player profile is not included." aria-label="Save all bots" onClick={saveAllBots}><Download size={16} /> Save all</button>
                    {/* One button for all three files a bot can arrive in: a pack, a backup, or a shared bot. */}
                    <label className="board-tool" title="Load bots from a saved pack, a shared bot file or a backup — opening books included. Bots you already have can be ignored, replaced or kept as a copy.">
                      <Upload size={16} /> Load
                      <input type="file" accept=".json,application/json" hidden onChange={(event) => { void loadBotsFile(event); }} />
                    </label>
                  </div>
                </div>
                <RatingHistogram ratings={bots.map((bot) => bot.rating)} />
                <div className="bot-card-grid">
                  {libraryBots.map((bot, index) => (
                    <button type="button" className="bot-card" key={bot.id} onClick={() => openBotInBuilder(bot)} title={`Edit ${bot.name || 'this bot'} in ${isV2Bot(bot) ? 'Bot builder v2' : 'the bot builder'}`}>
                      <div className="bot-card-head">
                        <span className={`bot-monogram tone-${index % 3}`}>{bot.name.charAt(0) || '?'}</span>
                        <div className="bot-card-id"><strong>{bot.name || 'Untitled bot'}</strong><small>{botUsername(bot)}</small></div>
                        <ChevronRight size={18} />
                      </div>
                      <p className="bot-card-desc">{bot.description || 'No description yet.'}</p>
                      <div className="bot-card-stats"><span>Elo {Math.round(bot.rating)}</span><span>{bot.games_played} {bot.games_played === 1 ? 'game' : 'games'}</span>{isV2Bot(bot) && <span className="measured">model v2</span>}{bot.quality && <span className="measured">measured</span>}</div>
                    </button>
                  ))}
                  {!libraryBots.length && (
                    <div className="empty-library bot-library-empty"><Library size={35} strokeWidth={1.2} /><h3>{bots.length ? 'No matches' : 'No bots yet'}</h3><p>{bots.length ? 'Try a different search.' : 'Build your first personality and it will appear here.'}</p></div>
                  )}
                </div>
                {/* Only a file with a conflict opens this: everything else is added straight away. */}
                {botImport && (
                  <BotImportDialog
                    items={botImport.plan}
                    fileName={botImport.fileName}
                    onCancel={() => setBotImport(null)}
                    onApply={(items) => { void finishBotImport(items, botImport.warnings); }}
                  />
                )}
              </motion.div>
            )}

            {view === 'builder2' && (
              <motion.div key="builder2" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3 }}>
                <BuilderV2
                  key={`v2-${openV2Bot?.id ?? 'new'}`}
                  bots={bots}
                  books={books}
                  openBot={openV2Bot}
                  engineReady={engineStatus === 'ready'}
                  notify={showNotice}
                  onBusy={(busy) => setBuilderBusy(busy ? 'Model v2' : '')}
                  onWorkspaceChanged={(bot, book) => {
                    setBots((current) => [...current.filter((item) => item.id !== bot.id), bot]);
                    if (book) setBooks((current) => [...current.filter((item) => item.id !== book.id), book]);
                    setSelectedBotId(bot.id);
                  }}
                  onBookSaved={(book) => setBooks((current) => [...current.filter((item) => item.id !== book.id), book])}
                  onPlay={(botId) => { setSelectedBotId(botId); setView('play'); }}
                  onDeleteBot={(botId) => { void deleteV2Bot(botId); }}
                  onOpenLibrary={() => setView('library')}
                />
              </motion.div>
            )}
            {view === 'mass' && (
              <motion.div key="mass" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3 }}>
                <MassBuilder
                  engineReady={engineStatus === 'ready'}
                  notify={showNotice}
                  onBusy={(busy) => setBuilderBusy(busy ? 'Mass builder' : '')}
                  onClose={() => setView('library')}
                  onWorkspaceChanged={(bot, book) => {
                    setBots((current) => [...current.filter((item) => item.id !== bot.id), bot]);
                    if (book) setBooks((current) => [...current.filter((item) => item.id !== book.id), book]);
                    setSelectedBotId(bot.id);
                  }}
                />
              </motion.div>
            )}

            {view === 'massedit' && (
              <motion.div key="massedit" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3 }}>
                <MassEdit
                  bots={bots}
                  notify={showNotice}
                  onBusy={(busy) => setBuilderBusy(busy ? 'Mass edit' : '')}
                  onClose={() => setView('library')}
                  onChanged={(bot) => {
                    setBots((current) => [...current.filter((item) => item.id !== bot.id), bot]);
                    setSelectedBotId(bot.id);
                  }}
                />
              </motion.div>
            )}

            {view === 'builder' && (
              <motion.div key="builder" className="view-content builder-view" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3 }}>
                <Header eyebrow={builderMode === 'edit' ? '05 / PERSONALITY LAB · EDITING' : '05 / PERSONALITY LAB · NEW'} title={builderMode === 'edit' ? <>Editing <em>{draft?.name || 'this bot'}.</em></> : <>Build a player, <em>not a preset.</em></>} description="Give your bot a playing history, an opening repertoire, and its own sense of time." action={<button type="button" className="outline-button" onClick={startNewBot}><Plus size={16} /> New personality</button>} />
                <div className="builder-grid">
                  <div className="builder-main">
                    <section className="builder-section identity-section">
                      <SectionHeading number="01" title="The personality" detail="A name and a few words to make this player yours." />
                      <div className="two-fields"><label className="form-field"><span>BOT NAME</span><input value={draft?.name || ''} onChange={(event) => updateDraft({ name: event.target.value })} placeholder="e.g. The Sunday Gambiteer" maxLength={50} /></label><label className="form-field"><span>SHORT DESCRIPTION</span><input value={draft?.description || ''} onChange={(event) => updateDraft({ description: event.target.value })} placeholder="How does this bot play?" maxLength={110} /></label></div>
                      <p className="field-caption handle-line">Bot username: <strong>{botUsername({ name: draft?.name || 'new bot' })}</strong> · the mbot_ prefix keeps it separate from the real player it was modelled on.</p>
                    </section>
                    <section className="builder-section">
                      <SectionHeading number="02" title="Learn from games" detail="Sample one player, every player, or only the winners or losers, and measure published binary motifs against legal alternatives." />
                      <div className="source-box"><div className="source-box-icon"><Upload size={21} strokeWidth={1.6} /></div><div><strong>{sourceLabel || 'Add a PGN collection'}</strong><span>One or more .pgn files, standard chess games</span></div><label className="outline-button compact">Browse files<input type="file" accept=".pgn,.txt" multiple hidden onChange={(event) => uploadPgn(event)} /></label></div>
                      <div className="or-divider"><span>OR FETCH PUBLIC GAMES</span></div>
                      <div className="segmented games-source-toggle" role="tablist" aria-label="Games source">
                        <button type="button" role="tab" aria-selected={gamesSource === 'lichess'} className={gamesSource === 'lichess' ? 'active' : ''} onClick={() => setGamesSource('lichess')}>Lichess</button>
                        <button type="button" role="tab" aria-selected={gamesSource === 'chesscom'} className={gamesSource === 'chesscom' ? 'active' : ''} onClick={() => setGamesSource('chesscom')}>Chess.com</button>
                      </div>
                      {gamesSource === 'lichess' ? (
                        <>
                        <div className="lichess-row">
                          <label className="form-field lichess-name"><span>LICHESS USERNAME</span><input value={lichessUsername} onChange={(event) => setLichessUsername(event.target.value)} placeholder="username" /></label>
                          <label className="form-field"><span>GAMES</span><input type="number" min="1" max="300" value={lichessLimit} onChange={(event) => setLichessLimit(Number(event.target.value))} /></label>
                          <label className="form-field"><span>TYPE</span><select value={lichessRated} onChange={(event) => setLichessRated(event.target.value as 'all' | 'rated' | 'casual')}><option value="all">All</option><option value="rated">Rated</option><option value="casual">Casual</option></select></label>
                          <div className="form-field speed-field"><span>SPEEDS</span><div className="speed-check-row">{(['bullet', 'blitz', 'rapid', 'classical'] as const).map((speed) => (
                          <label key={speed} className="checkbox-field speed-check">
                            <input type="checkbox" checked={lichessSpeeds.includes(speed)} onChange={(event) => setLichessSpeeds((current) => event.target.checked ? [...current, speed] : current.filter((item) => item !== speed))} />
                            {speed.charAt(0).toUpperCase() + speed.slice(1)}
                          </label>
                        ))}</div></div>
                          <button type="button" className="small-action" onClick={downloadLichess} disabled={!!builderBusy}>{builderBusy.startsWith('Downloading') ? <LoaderCircle className="spin" size={16} /> : <ArrowDownToLine size={17} />}<span>Fetch</span></button>
                        </div>
                        <p className="field-caption">Lichess streams about 25 games a second, so 300 games takes roughly 12 s — the count climbs while you wait.</p>
                        </>
                      ) : (
                        <div className="lichess-row chesscom-row">
                          <label className="form-field lichess-name"><span>CHESS.COM USERNAME</span><input value={chesscomUsername} onChange={(event) => setChesscomUsername(event.target.value)} placeholder="chess.com username" /></label>
                          <label className="form-field"><span>MONTH</span><input type="number" min="1" max="12" value={chesscomMonth} onChange={(event) => setChesscomMonth(Number(event.target.value))} /></label>
                          <label className="form-field"><span>YEAR</span><input type="number" min="2000" max="2100" value={chesscomYear} onChange={(event) => setChesscomYear(Number(event.target.value))} /></label>
                          <label className="form-field"><span>TYPE</span><select value={lichessRated} onChange={(event) => setLichessRated(event.target.value as 'all' | 'rated' | 'casual')}><option value="all">All</option><option value="rated">Rated</option><option value="casual">Casual</option></select></label>
                          <div className="form-field speed-field"><span>SPEEDS</span><div className="speed-check-row">{(['bullet', 'blitz', 'rapid', 'classical'] as const).map((speed) => (
                          <label key={speed} className="checkbox-field speed-check">
                            <input type="checkbox" checked={lichessSpeeds.includes(speed)} onChange={(event) => setLichessSpeeds((current) => event.target.checked ? [...current, speed] : current.filter((item) => item !== speed))} />
                            {speed.charAt(0).toUpperCase() + speed.slice(1)}
                          </label>
                        ))}</div></div>
                          <button type="button" className="small-action" onClick={downloadChessCom} disabled={!!builderBusy}>{builderBusy.startsWith('Downloading') ? <LoaderCircle className="spin" size={16} /> : <ArrowDownToLine size={17} />}<span>Fetch</span></button>
                        </div>
                      )}
                      <div className="analyze-row sample-row">
                        <label className="form-field sample-mode-field"><span>SAMPLE FROM</span><select value={sampleMode} onChange={(event) => setSampleMode(event.target.value as SampleMode)}><option value="player">One player</option><option value="all">All players</option><option value="winner">Winners</option><option value="loser">Losers</option></select></label>
                        {sampleMode === 'player'
                          ? <label className="form-field sample-name-field"><span>TARGET PLAYER IN PGN</span><input value={targetPlayer} onChange={(event) => setTargetPlayer(event.target.value)} placeholder="Exact White / Black header name" /></label>
                          : <p className="sample-mode-note">{SAMPLE_MODE_NOTE[sampleMode]}</p>}
                        <label className="form-field sample-field"><span>RANDOM SAMPLES (X)</span><input type="number" min="1" max="1000" value={sampleCount} onChange={(event) => setSampleCount(Number(event.target.value))} /></label>
                        <button type="button" className="secondary-button analyze-button" onClick={analyzePgn} disabled={!!builderBusy || !rawPgn}>{builderBusy ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={17} />}{builderBusy || 'Analyze motifs'}</button>
                      </div>
                      {builderBusy && <div className="progress-track"><span style={{ width: `${builderProgress}%` }} /></div>}
                      {builderBusy && <p className="field-caption builder-note">{builderNote || builderBusy}</p>}
                      {draft && (draft.samplesAnalyzed > 0 || bots.some((bot) => bot.id === draft.id)) && <MotifBars bot={draft} expanded={showAllMotifs} onExpand={() => setShowAllMotifs((value) => !value)} />}
                      {draft?.quality && (
                        <div className="sf-fit-card">
                          <div className="motif-results-header"><span>MOVE QUALITY (LICHESS WIN%)</span><span>{draft.quality.positions} positions · SF depth {draft.quality.depth}</span></div>
                          <div className="calib-stats">
                            {QUALITY_BANDS.map((band) => (
                              <div key={band}>
                                <strong>{Math.round(draft.quality!.shares[band] * 100)}%</strong>
                                <span>{QUALITY_BAND_LABEL[band]}</span>
                              </div>
                            ))}
                          </div>
                          <p className="calib-meta">Average {draft.quality.meanLoss.toFixed(1)}% win given up per move · {Math.round(draft.quality.exactTop * 100)}% matched Stockfish's first choice · {Math.round(draft.quality.outsideLines * 100)}% fell outside its top {draft.quality.lines}. Endgame mix {QUALITY_BANDS.map((band) => Math.round(draft.quality!.byPhase.endgame[band] * 100)).join(' / ')}. The bot draws from this mix instead of following Stockfish rank for rank.</p>
                        </div>
                      )}
                      {draft?.sfFit && (
                        <div className="sf-fit-card">
                          <div className="motif-results-header"><span>STOCKFISH FIT</span><span>{draft.sfFit.positions} positions · depth {draft.sfFit.depth}</span></div>
                          <div className="calib-stats">
                            <div><strong>{Math.round(draft.sfFit.top1 * 100)}%</strong><span>Player = SF #1</span></div>
                            <div><strong>{Math.round(draft.sfFit.top3 * 100)}%</strong><span>Within SF top 3</span></div>
                            <div><strong>{Math.round(draft.sfFit.outsideTop * 100)}%</strong><span>Outside the list</span></div>
                            <div><strong>{draft.sfFit.avgRank.toFixed(1)}</strong><span>Avg SF rank</span></div>
                          </div>
                          <p className="calib-meta">Best fit set Motif vs SF to {100 - draft.sfFit.sfPreference} / {draft.sfFit.sfPreference}, SF filter to {draft.sfFit.candidateFilter}% and motif randomness to {draft.sfFit.randomness}%. Move the sliders to override.</p>
                        </div>
                      )}
                    </section>
                    <section className="builder-section">
                      <SectionHeading number="03" title="Opening repertoire" detail="Book moves are played immediately. Outside the book, the bot thinks for itself." />
                      <div className="book-select-row"><label className="form-field"><span>ATTACHED POLYGLOT BOOK</span><select value={draft?.bookId || ''} onChange={(event) => updateDraft({ bookId: event.target.value || null })}><option value="">No book / search from move one</option>{books.map((book) => <option value={book.id} key={book.id}>{book.name}</option>)}</select></label><label className="outline-button compact upload-book"><Upload size={15} /> Upload .bin<input type="file" accept=".bin" hidden onChange={(event) => { void importBinFiles(event.target.files, true); event.target.value = ''; }} /></label></div>
                      <div className="generate-row"><div><strong>Make a book from these PGNs</strong><span>Only the sampled moves{sampleLabel ? ` (${sampleLabel})` : ''}, or every move in the collection.</span></div><div className="generate-options"><label className="mini-field">MAX PLY <input type="number" min="1" max="80" value={maxBookPly} onChange={(event) => setMaxBookPly(Number(event.target.value))} /></label><label className="checkbox-field"><input type="checkbox" checked={targetOnly} onChange={(event) => setTargetOnly(event.target.checked)} /> Target only</label><button className="text-action" type="button" onClick={generateDraftBook} disabled={!rawPgn || !!builderBusy}>Generate .bin <ArrowRight size={15} /></button></div></div>
                      {bookName && <p className="attached-note"><Check size={15} /> Attached: {bookName}</p>}
                    </section>
                    <section className="builder-section tuning-section">
                      <SectionHeading number="04" title="Tune the instincts & tactics" detail="Learned motifs shape style. Local tactical search checks combinations before the bot commits." />
                      {draft && (
                        <>
                          <div className="slider-grid">
                            <Slider label="Fast mover / slow mover" value={draft.tuning.pace} display={`${draft.tuning.pace}%`} hint="Left: quick decisions. Right: more time at the board." onChange={(value) => updateTuning('pace', value)} />
                            <Slider label="Stockfish depth" value={draft.tuning.depth} min={4} max={16} display={`Depth ${draft.tuning.depth}`} hint="Search depth for initial candidate-pool ordering." onChange={(value) => updateTuning('depth', value)} />
                            <Slider label="Candidate filter" value={draft.tuning.candidateFilter} max={90} hint="Percent of lower-ranked candidates removed before motif scoring." onChange={(value) => updateTuning('candidateFilter', value)} />
                            <Slider label="Motif vs Stockfish" value={draft.tuning.sfPreference} display={`Motif ${100 - draft.tuning.sfPreference} · SF ${draft.tuning.sfPreference}`} hint="0 trusts learned motifs; 100 trusts Stockfish's ranking. Your PGN games set this from how closely you matched Stockfish." onChange={(value) => updateTuning('sfPreference', value)} />
                            <Slider label="Motif randomness" value={draft.tuning.randomness} hint="How freely the bot samples among tactically sound motif choices." onChange={(value) => updateTuning('randomness', value)} />
                            <Slider label="Quality fidelity" value={draft.tuning.qualityFidelity} display={`${draft.tuning.qualityFidelity}%`} hint="How strictly the bot copies the player's measured mix of best, loose and bad moves. 0 keeps only their best moves; 100 reproduces the measured mix. Needs analyzed games." onChange={(value) => updateTuning('qualityFidelity', value)} />
                            <Slider label="Play better than them" value={draft.tuning.qualityShift} display={`${draft.tuning.qualityShift}%`} hint="Tilts the measured mix toward their best moves. 50 is neutral; higher keeps their style but makes fewer errors." onChange={(value) => updateTuning('qualityShift', value)} />
                            <Slider label="Blunder realism" value={draft.tuning.blunderFidelity} display={`${draft.tuning.blunderFidelity}%`} hint="How often a real slip worse than -15% win is allowed. Near-misses are far likelier than collapses, and a short clock makes them more likely. 0 never blunders." onChange={(value) => updateTuning('blunderFidelity', value)} />
                          </div>
                          <h3 className="eyebrow tactical-label">TACTICAL ENGINE</h3>
                          <div className="segmented tactical-engine-toggle" role="tablist" aria-label="Tactical engine">
                            <button type="button" role="tab" aria-selected={tacticalEngine === 'A'} className={tacticalEngine === 'A' ? 'active' : ''} onClick={() => setTacticalEngine('A')}>A · Selective search</button>
                            <button type="button" role="tab" aria-selected={tacticalEngine === 'B'} className={tacticalEngine === 'B' ? 'active' : ''} onClick={() => setTacticalEngine('B')}>B · Material gate</button>
                          </div>
                          <p className="tactical-note">{tacticalEngine === 'B'
                            ? `B scores every candidate move with a fast material-only search and discards the ones that lose material inside ${draft.tuning.tacticalDepth} plies. It is the strict nonsense filter: checks, captures and promotions lead its move order, and the Stockfish first choice is never gated, so a real sacrifice survives.`
                            : 'A runs the selective tactical search: quiescence, opponent replies, verified mate proof and endgame terms. It sees positional refutations the material gate cannot, and every profile saved before the switch keeps it.'}</p>
                          <p className="tactical-note">The breadth curve shapes the {tacticalEngine === 'B' ? 'gate' : 'search tree'}, not the game phase: the four values set how many candidate moves survive at the root, mid-search and the horizon of the configured depth (1-{tacticalEngine === 'B' ? MAX_MATERIAL_PLY : MAX_TACTICAL_DEPTH} plies). {tacticalEngine === 'B' ? 'At 100 nothing is pruned, which is the setting where the gate matches the material engine exactly.' : 'Checks, forced evasions, promotions and material-winning captures always survive this pruning.'}</p>
                          <div className="slider-grid">
                            <Slider label="Tactical depth" value={draft.tuning.tacticalDepth} min={1} max={tacticalEngine === 'B' ? MAX_MATERIAL_PLY : MAX_TACTICAL_DEPTH} display={`Up to ${draft.tuning.tacticalDepth} plies`} hint={tacticalEngine === 'B' ? 'How many plies the material gate sees. A slow clock (15+10) can reach 12; fast controls stop earlier and the move note says how far it actually got.' : 'Depth ceiling before quiescence. Available time and branching decide how far the bot actually gets.'} onChange={(value) => updateTuning('tacticalDepth', value)} />
                            <Slider label="Attack awareness" value={draft.tuning.attackAwareness} hint={tacticalEngine === 'B' ? 'How hard the bot punishes material mistakes. At 70%+ it refuses a move that leaves a decisive material win on the board; below that it only leans toward the win. The Stockfish first choice is exempt.' : 'Look harder for forks, king attacks, and quiet mating threats. Clear calculated gains can take priority over style.'} onChange={(value) => updateTuning('attackAwareness', value)} />
                            <BreadthControls tuning={draft.tuning} engine={tacticalEngine} onChange={updateTuning} />
                            <Slider label="Defensive awareness" value={draft.tuning.defensiveAwareness ?? 68} display={`${draft.tuning.defensiveAwareness ?? 68}%`} hint={tacticalEngine === 'B' ? 'How much material the bot will hand over. 100 refuses even a pawn; lower values let it hang a piece the way its player would. The gate discards moves that lose more than this.' : 'How reliably the bot spots opponent threats, counter-punches, and quiet defensive resources.'} onChange={(value) => updateTuning('defensiveAwareness', value)} />
                            <Slider label="Blunder guard" value={draft.tuning.blunderGuard} display={`${draft.tuning.blunderGuard}%`} hint="Pre-commit safety gate against hanging pieces, mate threats, and tactical refutations." onChange={(value) => updateTuning('blunderGuard', value)} />
                          </div>
                          <div className="timing-options"><div><strong>Time management</strong><span>Calculation depth, breadth, and budget adapt to remaining clock and tactical tension.</span></div><label className="mini-field">MAX THINK <input type="number" min="1" max="3600" value={draft.tuning.maxThinkSeconds} onChange={(event) => updateTuning('maxThinkSeconds', Math.max(1, Math.min(3600, Number(event.target.value))))} /> SEC</label><label className="mini-field">TROUBLE BELOW <input type="number" min="5" max="120" value={draft.tuning.troubleSeconds} onChange={(event) => updateTuning('troubleSeconds', Math.max(5, Number(event.target.value)))} /> SEC</label></div>
                          <div className="puzzle-suite">
                            <div className="puzzle-suite-head">
                              <div><span className="eyebrow">PUZZLE SUITE</span><p>{PUZZLES.length} verified puzzles from the Lichess puzzle database, rated {Math.min(...PUZZLES.map((p) => p.rating))}-{Math.max(...PUZZLES.map((p) => p.rating))}. Each runs the bot's real move pipeline; solved means its first move matched the solution. Source: {PUZZLE_SOURCE}</p></div>
                              {puzzleBusy
                                ? <button type="button" className="outline-button" onClick={() => { puzzleCancelRef.current = true; }}><X size={15} /> Stop ({puzzleProgress}/{PUZZLES.length})</button>
                                : <div className="puzzle-actions"><label className="checkbox-field"><input type="checkbox" checked={puzzleUseSf} onChange={(event) => setPuzzleUseSf(event.target.checked)} /> Include Stockfish ranks</label><button type="button" className="secondary-button" onClick={runPuzzleNow} disabled={!!builderBusy || !draft}><Swords size={15} /> Run suite</button></div>}
                            </div>
                            {puzzleBusy && <div className="progress-track"><span style={{ width: `${Math.round(puzzleProgress / PUZZLES.length * 100)}%` }} /></div>}
                            {draft?.puzzleSuite && (
                              <div className="puzzle-results">
                                <div className="calib-stats">
                                  <div><strong>{draft.puzzleSuite.solved}/{draft.puzzleSuite.total}</strong><span>Solved</span></div>
                                  <div><strong>{Math.round(draft.puzzleSuite.solved / Math.max(1, draft.puzzleSuite.total) * 100)}%</strong><span>Success rate</span></div>
                                </div>
                                <div className="theme-stats">
                                  {Object.entries(draft.puzzleSuite.byTheme).map(([theme, result]) => (
                                    <div key={theme}><strong>{result.solved}/{result.total}</strong><span>{THEME_LABEL[theme] ?? theme}</span></div>
                                  ))}
                                </div>
                                <p className="calib-meta">Last run {new Date(draft.puzzleSuite.ranAt).toLocaleString()} · {draft.puzzleSuite.engineUsed ? 'with Stockfish ranks (engine-assisted)' : 'bot only, no Stockfish'} · up to {draft.puzzleSuite.millisPerPuzzle / 1000}s per puzzle</p>
                              </div>
                            )}
                          </div>
                          <PuzzleCheck bot={draft} key={draft.id} />
                        </>
                      )}
                    </section>
                    <section className="builder-section calibration-section">
                      <SectionHeading number="05" title="Test against the player" detail={`Replay random positions where ${SAMPLE_MODE_SUBJECT[sampleMode]} moved: their move vs Stockfish 19 depth 12 vs this bot.`} />
                      <div className="analyze-row"><label className="form-field sample-field"><span>TEST POSITIONS</span><input type="number" min="10" max="500" value={calibCount} onChange={(event) => setCalibCount(Number(event.target.value))} /></label><div className="calib-note">Uses the current sliders, motif profile and book, including unsaved changes. Takes about 1 to 3 seconds per position.</div>{calibBusy ? <button type="button" className="outline-button" onClick={() => { calibCancelRef.current = true; }}><X size={16} /> Stop ({calibProgress})</button> : <button type="button" className="secondary-button analyze-button" onClick={runCalibrationTest} disabled={!rawPgn || !!builderBusy}><Swords size={17} /> Run test</button>}</div>
                      {calibBusy && <div className="progress-track"><span style={{ width: `${Math.round(calibProgress / Math.max(1, calibCount) * 100)}%` }} /></div>}
                      {draft?.calibration && (
                        <div className="calib-report">
                          <div className="calib-stats">
                            {[
                              ['Bot = player', draft.calibration.botMatchesHuman],
                              ['SF d12 = player', draft.calibration.sfMatchesHuman],
                              ['Bot = SF d12', draft.calibration.botMatchesSf],
                              ['Player hangs', draft.calibration.humanHangRate],
                              ['Bot hangs', draft.calibration.botHangRate],
                            ].map(([label, value]) => <div key={label as string}><strong>{Math.round((value as number) * 100)}%</strong><span>{label}</span></div>)}
                          </div>
                          {draft.calibration.playerBands && draft.calibration.botBands && (
                            <div className="band-compare">
                              <div className="motif-results-header"><span>MOVE QUALITY MATCH</span><span>distance {Math.round((draft.calibration.bandDistance ?? 0) * 100)}%</span></div>
                              <p className="calib-meta">Player</p>
                              <div className="calib-stats">
                                {QUALITY_BANDS.map((band) => (
                                  <div key={band}><strong>{Math.round(draft.calibration!.playerBands![band] * 100)}%</strong><span>{QUALITY_BAND_LABEL[band]}</span></div>
                                ))}
                              </div>
                              <p className="calib-meta">Bot</p>
                              <div className="calib-stats">
                                {QUALITY_BANDS.map((band) => (
                                  <div key={band}><strong>{Math.round(draft.calibration!.botBands![band] * 100)}%</strong><span>{QUALITY_BAND_LABEL[band]}</span></div>
                                ))}
                              </div>
                            </div>
                          )}
                          <ul className="calib-suggestions">{draft.calibration.suggestions.map((tip) => <li key={tip}><Info size={14} />{tip}</li>)}</ul>
                          <div className="calib-meta">{draft.calibration.positions} positions / {draft.calibration.bookMoves} answered from book / {new Date(draft.calibration.ranAt).toLocaleString()}</div>
                          <button type="button" className="subtle-link" onClick={() => setShowCalibRows((value) => !value)}>{showCalibRows ? 'Hide positions' : 'Show each position'} <ArrowRight size={14} /></button>
                          {showCalibRows && <div className="calib-table"><div className="calib-row head"><span>#</span><span>Player</span><span>SF d12</span><span>Bot</span></div>{draft.calibration.rows.map((row, index) => <a key={index} className="calib-row" href={`https://lichess.org/analysis/standard/${row.fen.replace(/ /g, '_')}`} target="_blank" rel="noreferrer" title="Open position in Lichess analysis"><span>{index + 1}</span><span className={row.humanHang ? 'hang' : ''}>{row.human}</span><span className={row.sf === row.human ? 'match' : ''}>{row.sf}</span><span className={`${row.bot === row.human ? 'match' : ''} ${row.botHang ? 'hang' : ''}`}>{row.bot}{row.source === 'book' ? ' (book)' : ''}</span></a>)}</div>}
                        </div>
                      )}
                    </section>
                    <div className="builder-footer"><button type="button" className="primary-button" onClick={saveDraft} disabled={builderMode === 'edit' && !draftDirty}><Save size={16} /> Save personality <ArrowRight size={17} /></button>{builderMode === 'edit' && <button type="button" className="outline-button compact" onClick={saveAsNewBot}><Copy size={15} /> Save as new bot</button>}{draft && bots.some((bot) => bot.id === draft.id) && <button type="button" className="delete-link" onClick={deleteDraft}><Trash2 size={15} /> Delete bot</button>}<span>{builderMode === 'edit' && !draftDirty ? 'No changes yet — the saved profile is up to date.' : 'Stored locally in this browser.'}</span></div>
                  </div>
                  <aside className="builder-side"><div className="side-title"><span className="eyebrow">QUICK SWITCH</span><span>{bots.length} BOTS</span></div><div className="saved-bots">{bots.map((bot, index) => <button type="button" className={`saved-bot ${draft?.id === bot.id ? 'selected' : ''}`} key={bot.id} onClick={() => selectDraft(bot)}><span className={`bot-monogram tone-${index % 3}`}>{bot.name.charAt(0)}</span><span><strong>{botUsername(bot)}</strong><small>{`Elo ${Math.round(bot.rating)} / ${bot.games_played} games`}</small></span><ChevronRight size={16} /></button>)}{!bots.length && <p className="side-empty">No saved bots yet. Make your first personality.</p>}</div><button type="button" className="side-link-button" onClick={() => setView('library')}><Library size={15} /> Open bot library <ArrowRight size={15} /></button><div className="side-separator" /><div className="builder-aside-note"><Sparkles size={19} /><h3>How a bot thinks</h3><p>Opening book first. Next, a selective tactical search layer calculates forcing variations, opponent replies, and quiescence while checking for hanging pieces and refutations. Learned BinProp motifs and salience decide among the tactically sound moves.</p><a href="https://github.com/oripress/BinProp" target="_blank" rel="noreferrer">About the original BinProp research <ExternalLink size={13} /></a></div><button type="button" className="side-play-link" onClick={() => { if (draft && bots.some((bot) => bot.id === draft.id)) setSelectedBotId(draft.id); setView('play'); }}>Play this bot <ArrowRight size={16} /></button></aside>
                </div>
              </motion.div>
            )}

            {view === 'books' && (
              <motion.div key="books" className="view-content library-view" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3 }}>
                <Header eyebrow="06 / OPENING LIBRARY" title={<>The opening is <em>yours.</em></>} description="Import a Polyglot repertoire or turn a PGN collection into one, entirely in your browser." action={<div className="header-actions"><label className="outline-button"><Upload size={16} /> Upload .bin<input type="file" accept=".bin" multiple hidden onChange={(event) => { void importBinFiles(event.target.files, false); event.target.value = ''; }} /></label><button type="button" className="outline-button" onClick={openBookFolder}><FolderOpen size={16} /> Open folder</button></div>} />
                <div className="library-layout"><div className="library-main"><div className="list-header"><span>BOOK LIBRARY</span><span>{books.length} {books.length === 1 ? 'BOOK' : 'BOOKS'}</span></div><div className="book-list">{books.map((book, index) => <div className="book-row" key={book.id}><div className="book-art"><BookOpen size={24} strokeWidth={1.25} /><span>0{index + 1}</span></div><div className="book-details"><strong>{book.name}</strong><span>{book.source} <i /> {book.positionCount.toLocaleString()} positions <i /> {book.entryCount.toLocaleString()} moves</span><small>{new Date(book.createdAt).toLocaleDateString()} / {(book.data.byteLength / 1024).toFixed(1)} KB</small></div><div className="book-actions"><button type="button" title="Download Polyglot book" aria-label={`Download ${book.name}`} onClick={() => downloadFile(book.data, `${book.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.bin`, 'application/octet-stream')}><Download size={18} /></button><button type="button" title="Delete book" aria-label={`Delete ${book.name}`} onClick={() => deleteBook(book)}><Trash2 size={17} /></button></div></div>)}{!books.length && <div className="empty-library"><BookOpen size={35} strokeWidth={1.2} /><h3>No books in the library</h3><p>Upload a Polyglot .bin or make one below from a PGN collection.</p></div>}</div><div className="library-explainer"><Info size={17} /><p>Books are copied into this browser's IndexedDB. A folder import is not a live link. Export a workspace backup to keep your books and bots together.</p></div></div><aside className="book-creator"><span className="eyebrow">IN-BROWSER BOOK MAKER</span><h2>From games<br /><em>to repertoire.</em></h2><p>Convert the first moves of your PGN collection into a real, weighted Polyglot .bin file.</p><label className="source-box creator-upload"><FileText size={20} /><span><strong>{creatorLabel || 'Choose PGN files'}</strong><small>Multiple games supported</small></span><Upload size={16} /><input type="file" accept=".pgn,.txt" multiple hidden onChange={(event) => uploadPgn(event, true)} /></label><label className="form-field"><span>BOOK NAME</span><input value={creatorName} onChange={(event) => setCreatorName(event.target.value)} placeholder="My opening book" /></label><label className="form-field"><span>ONLY THIS PLAYER (OPTIONAL)</span><input value={creatorTarget} onChange={(event) => setCreatorTarget(event.target.value)} placeholder="Exact PGN player name" /></label><label className="form-field"><span>MAXIMUM PLY</span><input type="number" min="1" max="80" value={creatorPly} onChange={(event) => setCreatorPly(Number(event.target.value))} /></label><button type="button" className="primary-button" disabled={!creatorPgn || bookBusy} onClick={generateLibraryBook}>{bookBusy ? <LoaderCircle size={16} className="spin" /> : <Plus size={17} />} {bookBusy ? 'Building book...' : 'Create Polyglot book'} <ArrowRight size={17} /></button><div className="creator-footnote">Entries are weighted by how often each move appears. You can download the resulting .bin and attach it to any bot.</div></aside></div>
              </motion.div>
            )}

            {view === 'lichess' && (
              <LichessStats key="lichess" histories={user.lichessStats ?? []} save={async history => {
                const current = userRef.current;
                const next = { ...current, lichessStats: [history, ...(current.lichessStats ?? []).filter(h => h.account !== history.account)] };
                userRef.current = next;
                setUser(next);
                await saveUser(next);
              }} />
            )}

            {view === 'storage' && (
              <motion.div key="storage" className="view-content storage-view" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3 }}>
                <Header eyebrow="07 / YOUR DATA" title={<>Keep your <em>workspace.</em></>} description="Your profiles and books live in this browser. Export the saved workspace or link a backup file for autosave." />
                <div className="storage-grid">
                  <section className="storage-main">
                    <div className="storage-feature">
                      <div className="storage-title-row">
                        <span className="storage-icon"><HardDrive size={22} strokeWidth={1.5} /></span>
                        <div>
                          <span className="eyebrow">LOCAL DATA</span>
                          <h2>Local by design.</h2>
                        </div>
                      </div>
                      <p>Bot profiles and ratings, your player profile, opening books, and the latest tournament snapshot are stored in IndexedDB. Small interface preferences and your active study session use localStorage. There is no account or cloud sync; clearing this site's browser data or using private browsing can erase these records.</p>
                      <div className="storage-facts">
                        <span><strong>{bots.length}</strong> personalities</span>
                        <span><strong>{books.length}</strong> opening books</span>
                        <span><strong>{Math.floor(bots.reduce((sum, bot) => sum + bot.games_played, 0) / 2)}</strong> rated games</span>
                      </div>
                    </div>
                    <section className="engine-settings-card">
                      <div className="profile-head">
                        <span className="eyebrow">CHESS ENGINE</span>
                        <span className={`engine-choice-status ${engineStatus}`}>{engineStatus === 'ready' ? 'READY' : engineStatus === 'loading' ? 'LOADING' : engineStatus === 'error' ? 'UNAVAILABLE' : 'NOT STARTED'}</span>
                      </div>
                      <div className="engine-choice-grid" role="group" aria-label="Stockfish engine strength">
                        <button type="button" className={`engine-choice ${engineBuild === 'lite' ? 'selected' : ''}`} aria-pressed={engineBuild === 'lite'} disabled={engineBusy} onClick={() => changeEngineBuild('lite')}>
                          <span className="engine-choice-icon"><Zap size={17} /></span>
                          <span className="engine-choice-copy"><strong>Stockfish 19 Lite</strong><small>~1.7 MB · bundled · fast startup</small></span>
                          {engineBuild === 'lite' && <Check size={15} className="engine-choice-check" />}
                        </button>
                        <button type="button" className={`engine-choice ${engineBuild === 'full' ? 'selected' : ''}`} aria-pressed={engineBuild === 'full'} disabled={engineBusy} onClick={() => changeEngineBuild('full')}>
                          <span className="engine-choice-icon"><Activity size={17} /></span>
                          <span className="engine-choice-copy"><strong>Stockfish 19 Full</strong><small>~94 MB · CDN · single-threaded</small></span>
                          {engineBuild === 'full' && <Check size={15} className="engine-choice-check" />}
                        </button>
                      </div>
                      <p className="engine-settings-note">Lite stays the default and needs no external engine download. Full uses the larger neural network and is fetched from a version-pinned unpkg URL only after you select it. It runs single-threaded, so it does not need special GitHub Pages response headers. Switching engines restarts the current engine worker. Each Full worker loads its own large network, including the separate post-game analysis worker. Keep Parallel Games low on memory-limited devices.</p>
                      <p className="engine-settings-note build-stamp">Build <strong>{__BUILD_ID__}</strong> — quote this when reporting a problem. It is printed in the browser console on every load.</p>
                    </section>
                    <div className="storage-cards">
                    <section className="profile-card">
                      <div className="profile-head"><span className="eyebrow">YOUR PROFILE</span><span className="profile-note">Changes only after full games against bots. PGN/FEN practice, study games and puzzles are never rated.</span></div>
                      <div className="profile-row">
                        <label className="form-field"><span>USERNAME</span><input value={usernameDraft} maxLength={20} onChange={(event) => setUsernameDraft(event.target.value)} /></label>
                        <button type="button" className="outline-button compact" onClick={saveUsername} disabled={usernameDraft.trim() === user.username}>Save name</button>
                        <div className="profile-rating"><strong>{Math.round(user.rating)}</strong><span>rating</span></div>
                        <div className="profile-rating"><strong>{user.games_played}</strong><span>rated games</span></div>
                      </div>
                    </section>
                    <section className="autosave-card">
                      <div className="profile-head">
                        <span className="eyebrow">AUTOSAVE</span>
                        <span className={`autosave-pill ${autosave.status}`}>{autosave.status === 'on' ? 'ON' : autosave.status === 'needs-permission' ? 'PERMISSION NEEDED' : autosave.status === 'error' ? 'ERROR' : 'OFF'}</span>
                      </div>
                      <p>{linkedBackup
                        ? <>Every bot and rating change is written to <strong>{linkedBackup.name}</strong>{autosave.savedAt && autosave.status === 'on' ? ` · last saved ${new Date(autosave.savedAt).toLocaleTimeString()}` : ''}.</>
                        : 'Link a backup file and every bot and rating change is saved to it automatically. Chrome or Edge only.'}</p>
                      <div className="storage-buttons">
                        {!linkedBackup && <>
                          <button type="button" className="outline-button compact" onClick={() => linkBackupFile('new')}>New backup file</button>
                          <button type="button" className="outline-button compact" onClick={() => linkBackupFile('existing')}>Use existing backup</button>
                        </>}
                        {linkedBackup && autosave.status === 'needs-permission' && <button type="button" className="secondary-button compact" onClick={allowAutosave}>Allow autosave</button>}
                        {linkedBackup && <button type="button" className="delete-link" onClick={unlinkBackup}>Unlink</button>}
                      </div>
                    </section>
                    </div>
                    <div className="storage-actions">
                      <div>
                        <span className="eyebrow">BACKUP & RESTORE</span>
                        <h2>Make it yours to keep.</h2>
                        <p>Export your player profile, bot profiles and ratings, plus complete .bin books. Importing replaces those local records. The latest tournament snapshot and the active study session are not part of this backup.</p>
                      </div>
                      <div className="storage-buttons">
                        <button type="button" className="primary-button" onClick={downloadBackup}><Download size={16} /> Download backup <ArrowRight size={16} /></button>
                        <label className="outline-button"><Upload size={15} /> Load backup JSON<input type="file" accept=".json,application/json" hidden onChange={loadBackup} /></label>
                        <button type="button" className="outline-button" onClick={backupToFolder}><FolderOpen size={15} /> Save to folder</button>
                      </div>
                    </div>
                  </section>
                  <aside className="storage-side">
                    <span className="eyebrow">HOW IT WORKS</span>
                    <div className="storage-step"><span>01</span><div><strong>Runs on this device</strong><p>Chess rules, clocks, bot decisions and study logic run in your browser. Stockfish 19 Lite is bundled; the optional Full single-threaded WASM is fetched from unpkg only when selected (~94 MB).</p></div></div>
                    <div className="storage-step"><span>02</span><div><strong>What is saved, and where</strong><p>Bot profiles and ratings, your profile, books and the latest tournament snapshot live in IndexedDB. Small interface preferences and the active study session use localStorage. They belong to this browser and site origin.</p></div></div>
                    <div className="storage-step"><span>03</span><div><strong>Train and build books locally</strong><p>PGN profiling uses {MOTIFS.length} browser-ported predicates from the published BinProp motif libraries, not their Python/LLM discovery pipeline. Imported .bin files and generated Polyglot books are copied into IndexedDB.</p></div></div>
                    <div className="storage-step"><span>04</span><div><strong>When the app connects out</strong><p>Fetching games explicitly contacts the public Lichess or Chess.com game APIs. Choosing Stockfish Full contacts unpkg for its engine files. The app does not upload your PGNs or bot profiles; opening a Lichess analysis link does send that position's FEN in the URL to Lichess.</p></div></div>
                    <div className="storage-step"><span>05</span><div><strong>Backups have a defined scope</strong><p>The JSON backup contains your profile, bot profiles, ratings and complete opening books. It does not include the latest tournament snapshot, the active study session or interface preferences; one-off play games are not kept as a permanent archive. Clearing site data can erase browser-only records.</p></div></div>
                    <div className="storage-credit"><a href="https://github.com/nmrugg/stockfish.js" target="_blank" rel="noreferrer">Stockfish.js / GPLv3 <ExternalLink size={12} /></a><a href="https://github.com/oripress/BinProp" target="_blank" rel="noreferrer">BinProp / MIT <ExternalLink size={12} /></a><a href="https://github.com/lichess-org/lila" target="_blank" rel="noreferrer">Lichess piece set <ExternalLink size={12} /></a></div>
                  </aside>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </main>
        <footer className="site-footer"><span>MOTIF CHESS STUDIO</span><span>Thoughtfully played. Locally made.</span></footer>
      </div>
      <AnimatePresence>{notice && <motion.div className={`toast ${notice.error ? 'error' : ''}`} role="status" initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 12 }} transition={{ duration: 0.2 }}><span>{notice.error ? <Info size={18} /> : <Check size={18} />}</span><p>{notice.message}</p><button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message"><X size={16} /></button></motion.div>}</AnimatePresence>
    </div>
  );
}
