import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { BotImportChoice, BotImportItem } from '../lib/botPack';
import { botUsername } from '../lib/identity';

/**
 * The conflict dialog for **Load bots** — the one a file manager shows when several files land in a folder that
 * already has them.
 *
 * It only appears when there is at least one conflict: a file whose bots are all new is added straight away, because
 * a dialog that can only say "yes" is a dialog in the way. Each conflict offers the three file-copy answers — *Ignore*,
 * *Replace*, *Duplicate* (a new name, `Name (2)`) — and the tick box spreads the answer you just gave to every other
 * conflict, exactly like **Do this for all items**.
 *
 * It owns no storage: `onApply` hands the decided items back to `App`, which writes them through `saveBot`.
 */

type Props = {
  /** The file, already read and lined up against the library by `planBotImport`. */
  items: BotImportItem[];
  /** Only used for the sentence at the top ("3 bots in motifs.json"). */
  fileName: string;
  onCancel: () => void;
  onApply: (items: BotImportItem[]) => void;
};

const CHOICES: { value: Exclude<BotImportChoice, 'add'>; label: string; hint: string }[] = [
  { value: 'ignore', label: 'Ignore', hint: 'Keep the bot already in your library and skip this one.' },
  { value: 'replace', label: 'Replace', hint: 'Overwrite the saved bot with this one. Its place and opening book stay.' },
  { value: 'duplicate', label: 'Duplicate', hint: 'Keep both: this one arrives with a new name.' },
];

export default function BotImportDialog({ items, fileName, onCancel, onApply }: Props) {
  const [plan, setPlan] = useState(items);
  const [applyAll, setApplyAll] = useState(false);
  const conflicts = plan.filter((item) => item.conflict).length;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  /**
   * One answer, and — when the tick box is on — the same answer for every other conflict. That is the whole
   * behaviour of the file-copy dialog: you answer once, then say "do that again".
   */
  function choose(index: number, choice: BotImportChoice) {
    setPlan((current) => current.map((item, at) => {
      if (!item.conflict) return item;
      return applyAll || at === index ? { ...item, choice } : item;
    }));
  }

  const adding = plan.filter((item) => item.choice !== 'ignore').length;

  return (
    <div
      className="import-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Load bots"
      onClick={(event) => { if (event.target === event.currentTarget) onCancel(); }}
    >
      <div className="import-dialog">
        <div className="import-head">
          <div>
            <span className="eyebrow">LOAD BOTS</span>
            <h2>{plan.length} {plan.length === 1 ? 'personality' : 'personalities'} in <strong>{fileName}</strong></h2>
          </div>
          <button type="button" className="board-tool" onClick={onCancel} aria-label="Cancel loading bots"><X size={16} /></button>
        </div>
        <p>
          {conflicts
            ? `${conflicts === 1 ? '1 bot is' : `${conflicts} bots are`} already in your library under the same mbot_ handle. Choose what to do with each one.`
            : 'Nothing in this file is in your library yet.'}
        </p>
        <div className="import-rows">
          {plan.map((item, index) => (
            <div className="import-row" key={`${item.entry.name}-${index}`}>
              <span className={`bot-monogram tone-${index % 3}`}>{item.entry.name.charAt(0) || '?'}</span>
              <div className="import-row-id">
                <strong>{item.entry.name}</strong>
                <small>
                  {botUsername(item.entry)} · Elo {Math.round(item.entry.rating)} · {item.entry.games_played} {item.entry.games_played === 1 ? 'game' : 'games'} · {item.entry.modelV2 ? 'model v2' : 'motifs'}
                  {item.book && <> · book <strong className="import-book">{item.book}</strong></>}
                </small>
                {item.conflict && (
                  <p className="import-row-note">
                    Your library has <strong>{item.conflict.name}</strong> — Elo {Math.round(item.conflict.rating)}, {item.conflict.games_played} {item.conflict.games_played === 1 ? 'game' : 'games'}
                    {item.conflict.bookId ? ', with an opening book' : ''}.
                  </p>
                )}
              </div>
              {item.conflict ? (
                <div className="segmented import-choice" role="group" aria-label={`What to do with ${item.entry.name}`}>
                  {CHOICES.map(({ value, label, hint }) => (
                    <button
                      key={value}
                      type="button"
                      title={hint}
                      className={item.choice === value ? 'active' : ''}
                      aria-pressed={item.choice === value}
                      onClick={() => choose(index, value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              ) : <span className="import-new">NEW</span>}
            </div>
          ))}
        </div>
        {conflicts > 1 && (
          <label className="checkbox-field">
            <input type="checkbox" checked={applyAll} onChange={(event) => setApplyAll(event.target.checked)} />
            Do this for all {conflicts} conflicts
          </label>
        )}
        <div className="import-actions">
          <button type="button" className="outline-button compact" onClick={onCancel}>Cancel</button>
          <button type="button" className="primary-button" onClick={() => onApply(plan)} disabled={!adding}>
            {adding === 1 ? 'Add 1 bot' : `Add ${adding} bots`}
          </button>
        </div>
      </div>
    </div>
  );
}
