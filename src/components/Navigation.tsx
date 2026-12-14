import { useEffect, useRef, useState } from 'react';
import { BookOpen, Bot, ChartNoAxesCombined, Database, GraduationCap, HardDrive, Library,
  NotebookPen, Puzzle, ScanSearch, SlidersHorizontal, Swords, Trophy } from 'lucide-react';
import type { View } from '../lib/types';

const NAV: { group?: string; icon?: typeof Swords; items: { id: View; label: string; icon: typeof Swords }[] }[] = [
  { items: [{ id: 'play', label: 'Play a game', icon: Swords }] },
  { group: 'Train', icon: GraduationCap, items: [
    { id: 'tactics', label: 'Tactics', icon: Puzzle },
    { id: 'analysis', label: 'Game analysis', icon: ScanSearch },
    { id: 'positions', label: 'Position Motif DB', icon: Database },
    { id: 'study', label: 'PGN / FEN study', icon: NotebookPen },
  ] },
  { group: 'Bots', icon: Bot, items: [
    { id: 'tournament', label: 'Tournament', icon: Trophy },
    { id: 'library', label: 'Bot library', icon: Library },
    { id: 'builder2', label: 'Bot builder v2', icon: SlidersHorizontal },
    { id: 'books', label: 'Opening books', icon: BookOpen },
  ] },
  { items: [{ id: 'lichess', label: 'Lichess Stats', icon: ChartNoAxesCombined }] },
  { items: [{ id: 'storage', label: 'Data & storage', icon: HardDrive }] },
];

export default function Navigation({ view, navigate }: { view: View; navigate: (id: View) => void }) {
  const root = useRef<HTMLElement>(null);
  const handle = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(() => window.innerWidth >= 940);
  const [group, setGroup] = useState<string>();
  const [engaged, setEngaged] = useState(false);

  function dismiss() {
    setGroup(undefined);
    setVisible(false);
    setEngaged(false);
  }

  useEffect(() => {
    if (!visible) return;
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) dismiss();
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        if (root.current?.contains(document.activeElement)) handle.current?.focus();
        dismiss();
      }
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    const timer = !engaged && !group ? window.setTimeout(dismiss, 2600) : undefined;
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [visible, engaged, group]);

  function select(id: View) {
    if (root.current?.querySelector(':focus-visible')) handle.current?.focus();
    dismiss();
    navigate(id);
  }

  return <nav ref={root} aria-label="Main navigation" className={visible ? 'dock expanded' : 'dock'}
    onPointerMove={event => {
      if (event.pointerType === 'mouse') {
        setEngaged(true);
        setVisible(true);
      }
    }}
    onPointerLeave={event => {
      if (event.pointerType === 'mouse' && !root.current?.querySelector(':focus-visible')) {
        setGroup(undefined);
        setEngaged(false);
      }
    }}
    onBlur={event => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) dismiss();
    }}>
    <button type="button" className="dock-handle" ref={handle} aria-label="Menu" aria-expanded={visible}
      aria-controls="navigation" onClick={event => { setVisible(true); setEngaged(event.detail === 0); }} />
    <div className="dock-icons" id="navigation" inert={!visible}>
      {NAV.map(({ group: name, items, icon }) => {
        const first = items[0];
        const Icon = icon ?? first.icon;
        const label = name ?? first.label;
        const active = items.some(item => item.id === view) ||
          (name === 'Bots' && ['builder', 'mass', 'massedit'].includes(view));
        return <div className="dock-entry" key={label}
          onPointerEnter={event => { if (event.pointerType === 'mouse') setGroup(name); }}>
          <button type="button" className={active ? 'dock-icon active' : 'dock-icon'}
            aria-label={label} aria-expanded={name ? group === name : undefined}
            aria-current={!name && active ? 'page' : undefined}
            onFocus={event => {
              if (event.target.matches(':focus-visible')) {
                setEngaged(true);
                if (group !== name) setGroup(undefined);
              }
            }}
            onClick={event => {
              if (!name) select(first.id);
              else setGroup(group === name && (event.detail === 0 || !matchMedia('(hover: hover)').matches) ? undefined : name);
            }}>
            <Icon size={21} strokeWidth={1.75} />
          </button>
          {name && group === name && <div className="dock-panel" role="group" aria-label={name}>
            <div className="dock-list">
              <strong>{name}</strong>
              {items.map(({ id, label, icon: ItemIcon }) =>
                <button type="button" key={id} aria-current={view === id ? 'page' : undefined}
                  onClick={() => select(id)}><ItemIcon size={17} />{label}</button>)}
            </div>
          </div>}
        </div>;
      })}
    </div>
  </nav>;
}
