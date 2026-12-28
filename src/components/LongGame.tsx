import { useEffect, useRef, useState } from 'react';
import { Grid2X2, Mic, Moon, X, Volume2, VolumeX, Pencil } from 'lucide-react';
import type { Chess, Color } from 'chess.js';
import type { MoveRecord } from '../lib/types';
import ChessBoard from './ChessBoard';
import { MovePad, type MoveEntryProps } from './MovePad';
import { VoiceMove } from './VoiceMove';
import { formatClock } from '../lib/pgn';
import './long-game.css';

type Props = {
  position: Chess;
  humanColor: Color;
  onMove: MoveEntryProps['onMove'];
  mobile: boolean;
  awake: boolean;
  volume: number;
  onVolume: (value: number) => void;
  player: string;
  bot: string;
  last?: MoveRecord;
  yourMs: number;
  botMs: number;
  sound: boolean;
  announcer: React.ComponentProps<typeof VoiceMove>['announcer'];
  onSound: () => void;
  onExit: () => void;
};

function open(dialog: HTMLDialogElement | null) { dialog?.showModal(); }

function useIdleControls(enteringMove: boolean) {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (enteringMove) return;
    let timer: number;
    function reveal() {
      setIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), 5000);
    }
    reveal();
    window.addEventListener('pointermove', reveal, true);
    window.addEventListener('pointerdown', reveal);
    window.addEventListener('keydown', reveal, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', reveal, true);
      window.removeEventListener('pointerdown', reveal);
      window.removeEventListener('keydown', reveal, true);
    };
  }, [enteringMove]);
  return idle && !enteringMove;
}

export function LongGame({
  mobile, player, bot, last, yourMs, botMs, sound, onSound, onExit, announcer,
  position, humanColor, onMove, awake, volume, onVolume,
}: Props) {
  const yourTurn = position.turn() === humanColor;
  const previous = useRef(last);
  const [view, setView] = useState<'clock' | 'board' | 'pad' | 'voice'>('clock');
  const [usingBoard, setUsingBoard] = useState(false);
  const idle = useIdleControls(view === 'pad' || view === 'voice' || usingBoard);
  const wakeTap = useRef(false);
  useEffect(() => {
    if (previous.current === last) return;
    previous.current = last;
    setView(last && last.color !== humanColor ? 'board' : 'clock');
  }, [last, humanColor]);
  useEffect(() => {
    if (view !== 'board' || usingBoard) return;
    const timer = window.setTimeout(() => setView('clock'), 30000);
    return () => window.clearTimeout(timer);
  }, [view, last, usingBoard]);

  function clock(opponent: boolean) {
    const active = opponent !== yourTurn;
    const ms = opponent ? botMs : yourMs;
    return <div className="long-face" data-active={active}>
      <div className="long-portrait" aria-hidden="true">
        {opponent ? <img src={import.meta.env.BASE_URL + 'pieces/wN.svg'} alt="" /> : player.charAt(0).toUpperCase()}
      </div>
      <div>
        <div className="long-name"><b>{opponent ? bot : player}</b>
          {active && <span>{opponent ? 'Thinking' : 'Your move'}</span>}
        </div>
        <strong data-low={ms < 20000}>{formatClock(ms)}</strong>
      </div>
    </div>;
  }

  const voice = sound && volume > 0 && announcer.ready;
  return <dialog ref={open} className="long-game" data-idle={idle} aria-label="Long game mode" onCancel={onExit}
    onPointerDownCapture={event => {
      const target = event.target instanceof Element ? event.target : null;
      const shortcut = mobile && target?.closest('footer button:enabled');
      wakeTap.current = idle && !shortcut && !target?.closest('.long-board');
    }}
    onClickCapture={event => {
      // Touch browsers can retarget the click to a button revealed during the tap.
      if (wakeTap.current && event.detail > 0) event.stopPropagation();
      wakeTap.current = false;
    }}>
    <header inert={idle}>
      <div><Moon size={16} /> Long game <small data-awake={awake}>{awake ? 'Screen awake' : 'Screen may sleep'}</small></div>
      <button onClick={onSound} aria-label={sound ? 'Mute sounds' : 'Enable sounds'}>
        {sound ? <Volume2 size={18} /> : <VolumeX size={18} />}
      </button>
      <button onClick={onExit} aria-label="Exit long game mode"><X size={20} /> Exit</button>
    </header>
    <main data-view={view}>
      <div className="long-clocks">
        {clock(true)}
        <div className="long-divider"><span aria-live="polite">{last ? (last.color === humanColor ? 'You' : bot) + ' · ' + last.san : 'Opening position'}</span></div>
        {clock(false)}
      </div>
      {view === 'board' && <div className="long-board">
        <ChessBoard position={position} orientation={humanColor} humanColor={humanColor} canMove={yourTurn}
          onInteractionChange={setUsingBoard} lastMove={last} onMove={onMove} />
      </div>}
      {view === 'pad' && yourTurn && <MovePad fen={position.fen()} playerColor={humanColor} onMove={onMove} onDone={() => setView('clock')} />}
      {view === 'voice' && yourTurn && <VoiceMove fen={position.fen()} onMove={onMove}
        announcer={announcer} volume={voice ? volume : 0} onDone={() => setView('clock')} />}
    </main>
    <footer inert={idle && !mobile}>
      <label>{voice ? 'The Herald · AI voice' : 'Move voice off'}
        <input type="range" aria-label="Move voice volume" min="0" max="100" value={volume}
          disabled={!sound || !announcer.ready} onChange={event => onVolume(Number(event.target.value))} />
      </label>
      <div>
        <button onClick={() => setView(view === 'board' ? 'clock' : 'board')}>
          <Grid2X2 size={17} /> {view === 'board' ? 'Hide board' : 'Board'}
        </button>
        <button disabled={!yourTurn} aria-label={view === 'voice' ? 'Cancel voice move' : 'Speak a move'}
          aria-pressed={view === 'voice'} onClick={() => setView(view === 'voice' ? 'clock' : 'voice')}>
          {view === 'voice' ? <X size={20} /> : <Mic size={19} />}
        </button>
        <button disabled={!yourTurn} onClick={() => setView(view === 'pad' ? 'clock' : 'pad')}>
          {view === 'pad' ? <X size={17} /> : <Pencil size={16} />}
          {view === 'pad' ? 'Cancel' : 'Enter move'}
        </button>
      </div>
    </footer>
  </dialog>;
}
