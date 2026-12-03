import { useEffect, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { ChevronDown, LoaderCircle, Swords, X } from 'lucide-react';
import { runBotTacticalSearch } from '../lib/tactical';
import type { TacticalSearchResult } from '../lib/tactics';
import type { BotProfile } from '../lib/types';

const EXAMPLE = '7k/8/5K2/8/8/2Q5/8/8 w - - 0 1';

export default function PuzzleCheck({ bot }: { bot: BotProfile }) {
  const [fen, setFen] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<TacticalSearchResult | null>(null);
  const run = useRef(0);

  useEffect(() => () => { run.current += 1; }, []);

  async function tryPosition() {
    setError('');
    setResult(null);
    let board: Chess;
    try {
      const fields = fen.trim().split(/\s+/);
      board = new Chess(fields.length === 4 ? `${fields.join(' ')} 0 1` : fields.join(' '));
      const previousKing = board.findPiece({ type: 'k', color: board.turn() === 'w' ? 'b' : 'w' })[0];
      if (board.isAttacked(previousKing, board.turn())) throw new Error('The side that just moved cannot be left in check. Verify whose turn it is.');
      if (board.isGameOver()) throw new Error('This position is already finished. Use the position before the puzzle move.');
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Enter a valid standard-chess FEN.');
      return;
    }

    const attempt = ++run.current;
    setBusy(true);
    try {
      const search = await runBotTacticalSearch(board, [], bot, {
        budgetMs: Math.min(5000, Math.max(100, (bot.tuning.maxThinkSeconds || 12) * 1000)),
        shouldAbort: () => run.current !== attempt,
        deterministic: true,
      });
      if (run.current === attempt) setResult(search);
    } catch {
      if (run.current === attempt) setError('Could not calculate this position. Check the FEN and try again.');
    } finally {
      if (run.current === attempt) setBusy(false);
    }
  }

  return (
    <details className="puzzle-check">
      <summary><Swords size={15} /> Try a puzzle position <ChevronDown size={15} /></summary>
      <p>Paste the FEN with the bot to move. This repeatable check uses your draft's local tactics and motifs, without an opening book or Stockfish hints.</p>
      <form className="puzzle-form" onSubmit={(event) => { event.preventDefault(); void tryPosition(); }}>
        <label className="form-field"><span>PUZZLE FEN</span><input value={fen} placeholder="Paste a FEN" spellCheck={false} disabled={busy} onChange={(event) => { setFen(event.target.value); setResult(null); setError(''); }} /></label>
        {busy ? <button type="button" className="outline-button" onClick={() => { run.current += 1; setBusy(false); }}><X size={15} /> Stop</button>
          : <button type="submit" className="secondary-button" disabled={!fen.trim()}><Swords size={15} /> Calculate</button>}
      </form>
      <button type="button" className="mini-link" disabled={busy} onClick={() => { setFen(EXAMPLE); setError(''); setResult(null); }}>Use a mate-in-two example</button>
      {error && <p className="puzzle-error" role="alert">{error}</p>}
      {busy && <p className="puzzle-status" role="status"><LoaderCircle className="spin" size={14} /> Calculating variations...</p>}
      {result && <div className="puzzle-result" role="status">
        <strong>{result.chosen.san}{result.verifiedMate ? ` / Verified mate in ${Math.ceil(result.chosenVariation.pv.length / 2)}` : ''}</strong>
        <span>Line: {result.chosenVariation.pv.join(' ')}</span>
        <small>{result.completedDepth} of {result.effectiveDepth} plies reached / {result.elapsedMs} ms{result.interrupted ? ' / Search limit reached' : ''}</small>
      </div>}
    </details>
  );
}