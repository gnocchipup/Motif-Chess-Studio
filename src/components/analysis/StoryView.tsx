import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Maximize2, Minimize2, Sparkles, Swords } from 'lucide-react';
import {
  STORY_DETAIL_LABELS,
  assembleStory,
  computeFrames,
  storyOptionsFor,
  type StoryChapter,
  type StoryDetail,
  type StoryFrame,
  type StoryTheme,
} from '../../lib/analysis/story';
import type { GameAnalysisReport } from '../../lib/gameAnalysis';
import { storyInput, type StoryGame } from '../../lib/analysis/storyAdapter';
import { yieldToUi } from '../../lib/yield';
import { StoryTimeline } from './StoryTimeline';
import { MOTIF_BASIS } from '../../lib/analysis/motifs';
import './story.css';

interface StoryViewProps {
  game: StoryGame;
  report?: GameAnalysisReport;
  expanded: boolean;
  toggleWidth: () => void;
  /** The current mainline ply, kept in sync with the shared chessboard. */
  selectedPly: number;
  /** Show either the chapter narrative or its interactive timeline. */
  mode: 'story' | 'story-graph';
  /** Navigate the shared chessboard to this mainline ply. */
  onJumpToPly: (ply: number) => void;
}

const REASON_LABEL: Record<StoryChapter['startReason'], string> = {
  opening: 'Opening',
  'new-idea': 'New idea',
  'turning-point': 'Turning point',
};

/** Frames only depend on the game, so switching tabs back and forth does not recompute them. */
const frameCache = new WeakMap<StoryGame, StoryFrame[]>();

export function StoryView({ game, report, selectedPly, mode, onJumpToPly, expanded, toggleWidth }: StoryViewProps) {
  const [detail, setDetail] = useState<StoryDetail>('balanced');
  const [computed, setComputed] = useState<{ game: StoryGame; frames: StoryFrame[] }>();
  const [failed, setFailed] = useState<StoryGame>();
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const analysis = useMemo(() => storyInput(game, report?.moves), [game, report]);
  const frames = computed?.game === game ? computed.frames : frameCache.get(game);
  const tooShort = game.moves.length < 6;

  useEffect(() => {
    if (tooShort || frameCache.has(game)) return;
    let cancelled = false;
    async function scan() {
      const input = storyInput(game);
      const result: StoryFrame[] = [];
      for (let i = 0; i < input.moves.length; i += 6) {
        await yieldToUi();
        if (cancelled) return;
        result.push(...computeFrames(input, undefined, i, Math.min(i + 6, input.moves.length)));
      }
      frameCache.set(game, result);
      setComputed({ game, frames: result });
    }
    scan().catch(() => { if (!cancelled) setFailed(game); });
    return () => { cancelled = true; };
  }, [game, tooShort]);

  const story = useMemo(() => frames && assembleStory(analysis, frames, storyOptionsFor(detail)),
    [analysis, frames, detail]);
  const moveNo = (ply: number) => analysis.moves[ply - 1].moveNumber;
  const selectedChapter = story?.chapters.find(chapter =>
    selectedPly === 0
      ? chapter.index === 1
      : selectedPly >= chapter.startPly && selectedPly <= chapter.endPly
  )?.index ?? null;

  const activeFrame = mode === 'story-graph' && selectedPly > 0 ? frames?.[selectedPly - 1] ?? null : null;
  const activeMotifs = activeFrame
    ? Object.entries(activeFrame.hits)
        .map(([id, hit]) => ({
          id,
          label: MOTIF_BASIS.find(motif => motif.id === id)?.label ?? id,
          ...hit,
        }))
        .sort((a, b) => a.label.localeCompare(b.label))
    : [];

  useEffect(() => {
    if (mode === 'story-graph' && scrollContainerRef.current) scrollContainerRef.current.scrollTop = 0;
  }, [mode]);

  useEffect(() => {
    const box = scrollContainerRef.current;
    if (!box || mode !== 'story') return;
    const chapter = box.querySelector<HTMLElement>('.story-chapter.selected');
    box.scrollTop = chapter && selectedChapter !== 1 ? chapter.offsetTop : 0;
  }, [mode, selectedChapter]);

  if (tooShort) return <p>Game Story needs at least six plies (half-moves).</p>;
  if (failed === game) return <p role="alert">Could not read motifs for this game.</p>;
  if (!story) return <p role="status">Reading motifs…</p>;
  return (
    <div ref={scrollContainerRef} className="ga-story">
      <header>
        <h3>{story.headline}</h3>
        <div className="ga-row">
          <label htmlFor="story-detail">Detail</label>
          <select id="story-detail" value={detail} onChange={e => setDetail(e.target.value as StoryDetail)}>
            {(Object.keys(STORY_DETAIL_LABELS) as StoryDetail[]).map(k => (
              <option key={k} value={k}>
                {STORY_DETAIL_LABELS[k]}
              </option>
            ))}
          </select>
          {mode === 'story-graph' && <button className="story-expand" onClick={toggleWidth}
            aria-label={expanded ? 'Collapse graph' : 'Expand graph'}>
            {expanded ? <Minimize2 size={16}/> : <Maximize2 size={16}/>}
          </button>}
        </div>
        {mode === 'story' && !story.evalSeries && <p>Analyze the game to add turning points and White’s win probability.</p>}
      </header>
      {mode === 'story-graph' ? (
        <section className="story-timeline-panel">
          <StoryTimeline
            story={story} moves={analysis.moves}
            selected={selectedChapter}
            selectedPly={selectedPly}
            onJumpToPly={onJumpToPly}
          />
          <ActiveMotifs
            motifs={activeMotifs}
            side={activeFrame?.side ?? null}
            selectedPly={selectedPly}
          />
        </section>
      ) : (
        <ol className="story-chapters">
          {story.chapters.map(chapter => (
            <li
              key={chapter.index}
              className={`story-chapter ${selectedChapter === chapter.index ? 'selected' : ''}`}
              onClick={() => onJumpToPly(chapter.startPly)}
              title="Click to show this chapter's starting position on the board"
            >
              <ChapterCard moveNo={moveNo} chapter={chapter} onJumpToPly={onJumpToPly} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/* -------------------------------------------------------- active position motifs */

function ActiveMotifs({
  motifs,
  side,
  selectedPly,
}: {
  motifs: Array<{ id: string; label: string; square: string; detail: string; move: string }>;
  side: 'w' | 'b' | null;
  selectedPly: number;
}) {
  return (
    <section className="story-active-motifs" aria-live="polite">
      <div className="story-active-motifs-head">
        <span className="story-caption">ACTIVE MOTIFS</span>
        {side && <span className={`story-active-side ${side === 'w' ? 'white' : 'black'}`}>{side === 'w' ? 'White' : 'Black'}’s move</span>}
      </div>
      {motifs.length > 0 ? (
        <div className="story-active-motif-list">
          {motifs.map(motif => (
            <span
              key={motif.id}
              className={`story-active-motif ${side === 'w' ? 'white' : 'black'}`}
              title={`${motif.detail} · ${motif.square}`}
            >
              {motif.label}
              <small>{motif.square}</small>
            </span>
          ))}
        </div>
      ) : (
        <p className="story-active-motifs-empty">
          {selectedPly === 0 ? 'Starting position · no move motifs yet' : 'No active motifs detected at this position'}
        </p>
      )}
    </section>
  );
}

/* ------------------------------------------------------------ chapter card */

function ThemeChip({ theme, moveNo }: { theme: StoryTheme; moveNo: (ply: number) => number }) {
  const also = theme.members.slice(1).map(m => m.label);
  return (
    <span
      className={`story-chip ${theme.side === 'w' ? 'white' : 'black'}`}
      title={`${theme.side === 'w' ? 'White' : 'Black'} · moves ${moveNo(theme.startPly)}–${moveNo(theme.endPly)}${
        also.length ? ` · also: ${[...new Set(also)].join(', ')}` : ''
      }`}
    >
      <i />
      {theme.label}
    </span>
  );
}

function pct(v: number | null): string {
  return v === null ? '–' : `${Math.round(v)}%`;
}

function ChapterCard({ chapter, onJumpToPly, moveNo }: { moveNo: (ply: number) => number; chapter: StoryChapter; onJumpToPly: (ply: number) => void }) {
  const chips = chapter.themes.slice(0, 5);
  return (
    <>
      <header className="story-chapter-head">
        <span className="story-chapter-no mono">{chapter.index}</span>
        <div className="story-chapter-title">
          <h3>{chapter.title}</h3>
          <span>{chapter.subtitle}</span>
        </div>
        <span className={`story-reason ${chapter.startReason}`}>
          {chapter.startReason === 'turning-point' ? <Swords size={10} /> : <Sparkles size={10} />}
          {REASON_LABEL[chapter.startReason]}
        </span>
      </header>
      <p className="story-blurb">{chapter.blurb}</p>
      {chips.length > 0 && (
        <div className="story-chips">
          {chips.map(t => (
            <ThemeChip moveNo={moveNo} key={t.id} theme={t} />
          ))}
        </div>
      )}
      {chapter.moments.length > 0 && (
        <ul className="story-moments">
          {chapter.moments.map(m => (
            <li key={`${m.ply}-${m.kind}`}>
              <button
                type="button"
                className={`story-moment-btn ${m.kind}`}
                onClick={e => {
                  e.stopPropagation();
                  onJumpToPly(m.ply);
                }}
                title="Open this move in Game Analysis"
              >
                {m.moveLabel}
              </button>
              <span>{m.text}</span>
            </li>
          ))}
        </ul>
      )}
      <footer className="story-chapter-foot">
        {chapter.winStart !== null && chapter.winEnd !== null && (
          <span className="mono">
            White’s Win% {pct(chapter.winStart)} → {pct(chapter.winEnd)}
          </span>
        )}
        <button
          type="button"
          className="story-open"
          onClick={e => {
            e.stopPropagation();
            onJumpToPly(chapter.startPly);
          }}
        >
          Go to move {moveNo(chapter.startPly)} <ChevronRight size={11} />
        </button>
      </footer>
    </>
  );
}
