import { moveLabel, type Story } from '../../lib/analysis/story';
import type { StoryMove } from '../../lib/analysis/storyAdapter';

type Props = {
  story: Story;
  moves: StoryMove[];
  selected: number | null;
  selectedPly: number;
  onJumpToPly: (ply: number) => void;
};

export function StoryTimeline({ story, moves, selected, selectedPly, onJumpToPly }: Props) {
  const n = moves.length;
  const lanes = [...story.themes]
    .sort((a, b) => b.weight - a.weight || a.startPly - b.startPly)
    .slice(0, 14)
    .sort((a, b) => a.startPly - b.startPly || b.weight - a.weight);
  const x = (ply: number) => 100 * (ply - 0.5) / n;
  const span = (start: number, end: number) => ({
    left: 100 * (start - 1) / n + '%', width: 100 * (end - start + 1) / n + '%',
  });
  const current = moves[selectedPly - 1];
  const step = Math.max(1, Math.ceil(n / 10));
  const ticks = moves.filter(m => m.color === 'w' && m.moveNumber % step === 0 && x(m.ply) > 5 && x(m.ply) < 95);

  return <>
    <div className="story-key">
      <span className="white">White</span><span className="black">Black</span>
      <strong>{current ? moveLabel(current) : 'Start'}</strong>
    </div>
    <div className="story-plot" role="slider" tabIndex={0} aria-label="Game timeline"
      aria-valuemin={0} aria-valuemax={n} aria-valuenow={selectedPly}
      aria-valuetext={current ? moveLabel(current) : 'Start'}
      onKeyDown={e => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          onJumpToPly(selectedPly + (e.key === 'ArrowUp' ? 1 : -1));
        }
      }}
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        onJumpToPly(1 + Math.floor(n * (event.clientX - rect.left) / rect.width));
      }}>
      {story.chapters.map(c => <div key={c.index} style={span(c.startPly, c.endPly)}
        className={c.index === selected ? 'story-band selected' : 'story-band'} title={c.title}>
        {c.index}
      </div>)}
      {lanes.map(t => <div className="story-track" key={t.id}
        title={t.label + ' · ' + moveLabel(moves[t.startPly - 1]) + ' – ' + moveLabel(moves[t.endPly - 1])}>
        <span className={t.side === 'w' ? 'white' : 'black'}>{t.label}</span>
        <i className={t.side === 'w' ? 'white' : 'black'} style={span(t.startPly, t.endPly)}/>
      </div>)}
      {!lanes.length && <p>No lasting themes at this detail level.</p>}
      <div className="story-axis">{ticks.map(m =>
        <span key={m.ply} style={{ left: x(m.ply) + '%' }}>{m.moveNumber}</span>)}</div>
      <div className="story-cursor" style={{ left: selectedPly ? x(selectedPly) + '%' : 0 }}/>
    </div>
    <p>Select a point on the timeline or use the arrow keys to step through the game.</p>
  </>;
}
