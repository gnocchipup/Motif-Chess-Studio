import { useRef, type ReactNode } from 'react';
import { Info } from 'lucide-react';
import type { Stage, TimeControl } from '../lib/types';

export function Header({ eyebrow, title, description, action }: { eyebrow: string; title: ReactNode; description: string; action?: ReactNode }) {
  return (
    <div className="page-header">
      <div><div className="eyebrow page-eyebrow">{eyebrow}</div><h1>{title}</h1><p>{description}</p></div>
      {action && <div className="page-header-action">{action}</div>}
    </div>
  );
}

export function SectionHeading({ number, title, detail }: { number: string; title: string; detail?: string }) {
  return <div className="section-heading"><span className="section-number">{number}</span><div><h2>{title}</h2>{detail && <p>{detail}</p>}</div></div>;
}

export function StageEditor({ stage, secondary, onChange }: { stage: Stage; secondary?: boolean; onChange: (stage: Stage) => void }) {
  const previousMoveCount = useRef(typeof stage.moves === 'number' ? stage.moves : 40);
  if (typeof stage.moves === 'number') previousMoveCount.current = stage.moves;
  return (
    <div className="stage-editor">
      <div className="stage-heading">
        <span><strong>{secondary ? '02' : '01'}</strong> {secondary ? 'SECONDARY' : 'PRIMARY'}</span>
        {secondary ? <span className="stage-note">After stage one</span> : <div className="stage-mode" aria-label="Stage one move count mode"><button type="button" className={stage.moves !== 'G' ? 'active' : ''} onClick={() => onChange({ ...stage, moves: previousMoveCount.current })}>N moves</button><button type="button" className={stage.moves === 'G' ? 'active' : ''} onClick={() => onChange({ ...stage, moves: 'G' })}>Game (G)</button></div>}
      </div>
      <div className="stage-fields">
        <label><span>BASE <small>MIN</small></span><input type="number" min="0.1" max="600" step="0.5" value={stage.minutes} onChange={(event) => onChange({ ...stage, minutes: Number(event.target.value) })} /></label>
        <label><span>INCREMENT <small>SEC</small></span><input type="number" min="0" max="300" step="1" value={stage.increment} onChange={(event) => onChange({ ...stage, increment: Number(event.target.value) })} /></label>
        <label><span>MOVES</span>{secondary || stage.moves === 'G' ? <span className="readonly-field">G</span> : <input type="number" min="1" max="300" step="1" value={stage.moves} onChange={(event) => onChange({ ...stage, moves: Number(event.target.value) })} />}</label>
      </div>
    </div>
  );
}

export function TimeControlEditor({ control, onChange }: { control: TimeControl; onChange: (control: TimeControl) => void }) {
  return (
    <>
      <StageEditor stage={control.primary} onChange={(primary) => onChange({ ...control, primary })} />
      {control.primary.moves === 'G'
        ? <div className="no-second-stage"><Info size={15} /> Stage 1 is G. No second stage will be used.</div>
        : <StageEditor stage={control.secondary} secondary onChange={(secondary) => onChange({ ...control, secondary })} />}
    </>
  );
}
