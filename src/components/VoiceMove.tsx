import { useEffect, useEffectEvent, useState } from 'react';
import { Chess, type Move } from 'chess.js';
import { Mic } from 'lucide-react';
import { pieceNames, promotions } from '../lib/movePad';
import { spokenDecision, spokenMoves } from '../lib/spokenMove';
import { installEnglish, listenForMove } from '../lib/localSpeech';
import { hasVosk, listenWithVosk, prepareVosk } from '../lib/voskSpeech';
import type { createHeraldPlayer } from '../lib/moveVoice';
import type { MoveEntryProps } from './MovePad';

type Props = MoveEntryProps & {
  announcer: ReturnType<typeof createHeraldPlayer>;
  volume: number;
};

type State =
  | { phase: 'starting' | 'listening' | 'install' | 'vosk' | 'downloading' | 'ready' }
  | { phase: 'error'; message: string }
  | { phase: 'review'; moves: Move[] };

export function VoiceMove({ fen, onMove, announcer, volume, onDone }: Props) {
  const [state, setState] = useState<State>({ phase: 'starting' });
  const [useVosk, setUseVosk] = useState(hasVosk);
  const listening = state.phase === 'starting' || state.phase === 'listening';
  useEffect(() => {
    if (!listening) return;
    announcer.stop();
    const listen = useVosk ? listenWithVosk : listenForMove;
    return listen(() => setState({ phase: 'listening' }), result => {
      if (result.kind === 'fallback') return setState({ phase: 'vosk' });
      if (result.kind === 'install') return setState({ phase: 'install' });
      if (result.kind === 'error') return setState({ phase: 'error', message: result.message });
      const moves = spokenMoves(new Chess(fen).moves({ verbose: true }), result.text);
      if (moves.length) setState({ phase: 'review', moves });
      else setState({ phase: 'error', message: 'No legal move matched. Try saying the full starting and ending squares.' });
    });
  }, [listening, fen, announcer, useVosk]);

  const matches = state.phase === 'review' ? state.moves : [];
  const move = matches.length === 1 ? matches[0] : undefined;
  const [prompt, setPrompt] = useState('');
  const playConfirmed = useEffectEvent((selected: Move) => confirm(selected));
  const readBack = useEffectEvent((san: string) => volume ? announcer.readBack(san, volume) : undefined);
  useEffect(() => {
    if (!move) return;
    let cancelled = false;
    let stopListening: (() => void) | undefined;
    function stop() {
      cancelled = true;
      stopListening?.();
      announcer.stop();
    }
    function interrupt() {
      stop();
      setPrompt('Voice off. Tap Play or Try again.');
    }
    function visibility() { if (document.hidden) interrupt(); }

    async function review(selected: Move) {
      setPrompt('Checking move…');
      await readBack(selected.san);
      if (cancelled) return;
      if (document.hidden || !document.hasFocus()) return interrupt();
      setPrompt('Starting microphone…');
      const listen = useVosk ? listenWithVosk : listenForMove;
      stopListening = listen(() => setPrompt('Say “go” or “confirm” to play, or “back” to retry.'), result => {
        if (cancelled) return;
        const decision = result.kind === 'transcript' && spokenDecision(result.text);
        if (decision === 'play') playConfirmed(selected);
        else if (decision === 'retry') setState({ phase: 'starting' });
        else setPrompt('No confirmation heard. Tap Play or Try again.');
      }, true);
    }

    // Losing focus during readback must also cancel the pending microphone restart.
    window.addEventListener('blur', interrupt);
    window.addEventListener('pagehide', interrupt);
    document.addEventListener('visibilitychange', visibility);
    void review(move).catch(interrupt);
    return () => {
      window.removeEventListener('blur', interrupt);
      window.removeEventListener('pagehide', interrupt);
      document.removeEventListener('visibilitychange', visibility);
      stop();
    };
  }, [move, announcer, useVosk]);

  async function install() {
    setState({ phase: 'downloading' });
    const vosk = state.phase === 'vosk';
    const success = await (vosk ? prepareVosk() : installEnglish()).catch(() => false);
    if (success) setUseVosk(vosk);
    setState(success ? { phase: 'ready' } : { phase: 'error', message: 'Download failed. Check your connection and available storage.' });
  }

  function confirm(selected: Move) {
    if (onMove(selected.from, selected.to, promotions.find(p => p === selected.promotion))) onDone();
    else setState({ phase: 'error', message: 'Move unavailable. Try again.' });
  }

  const origins = [...new Set(matches.map(m => m.from))];
  return <section className="voice-move" aria-live="polite">
    {listening && <>
      <Mic className="voice-mic" data-active={state.phase === 'listening'} size={32} />
      <h2>{state.phase === 'starting' ? 'Starting microphone…' : 'Listening on device'}</h2>
      <p>Say “Echo four” or “Knight Foxtrot three”.</p>
      <small>One move · Up to 30 seconds</small>
    </>}
    {state.phase === 'install' && <>
      <h2>Set up offline voice</h2>
      <p>Download the browser’s English (US) speech pack once. Audio stays on this device.</p>
      <button onClick={install}>Download English</button>
      <button onClick={() => setState({ phase: 'vosk' })}>Use Vosk instead</button>
    </>}
    {state.phase === 'vosk' && <>
      <h2>Offline voice with Vosk</h2>
      <p>Download the English model and engine once. Speech stays on this device. Your clock keeps running.</p>
      <button onClick={install}>Download Vosk · 47 MB</button>
      <small className="block mt-2">
        <a className="underline" href="./voice/LICENSE.txt" target="_blank" rel="noopener">Apache 2.0</a>
        {' · '}
        <a className="underline" href="./voice/NOTICE.txt" target="_blank" rel="noopener">Credits</a>
      </small>
    </>}
    {state.phase === 'downloading' && <p>Downloading English…</p>}
    {state.phase === 'ready' && <>
      <h2>English is ready</h2>
      <button onClick={() => setState({ phase: 'starting' })}>Start listening</button>
    </>}
    {state.phase === 'error' && <>
      <p>{state.message}</p>
      <button onClick={() => setState({ phase: 'starting' })}>Retry</button>
      {!useVosk && window.isSecureContext && <button onClick={() => setState({ phase: 'vosk' })}>Try Vosk</button>}
    </>}
    {move && <>
      <h2>{pieceNames[move.piece]} · {move.from} → {move.to}</h2>
      <p>{prompt}</p>
      <button className="confirm-move" onClick={() => confirm(move)}>Play {move.san}</button>
      <button onClick={() => setState({ phase: 'starting' })}>Try again</button>
    </>}
    {matches.length > 1 && <>
      <h2>{origins.length > 1 ? 'Move to ' + matches[0].to + ' from where?' : 'Promote to'}</h2>
      {origins.length > 1 ? origins.map(from =>
        <button key={from} onClick={() => setState({ phase: 'review', moves: matches.filter(m => m.from === from) })}>{from}</button>
      ) : matches.map(m =>
        <button key={m.san} onClick={() => setState({ phase: 'review', moves: [m] })}>{m.promotion && pieceNames[m.promotion]}</button>
      )}
    </>}
  </section>;
}
