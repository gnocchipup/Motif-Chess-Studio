import type { Move, Square } from 'chess.js';
import type { Insight, ReviewLine } from '../../lib/analysis/review';
import type { MotifScore } from '../../lib/analysis/types';
import { describeMaterialLoss } from '../../lib/analysis/punishment';

export type Preview = { line: ReviewLine; step: number; square?: Square; title: string };
export function prefix(move: Move) {
  return move.before.split(' ')[5] + (move.color === 'w' ? '.' : '...');
}

export default function Insights({ data, preview, show, reply }: {
  data: Insight; preview?: Preview; show: (value: Preview) => void; reply?: Move;
}) {
  function lineView(line: ReviewLine, title: string, scores: MotifScore[]) {
    return <section className="ga-plan">
      <h4>{title}</h4>
      <div className="ga-line">{line.moves.map((m, i) =>
        <button key={i} aria-pressed={preview?.line === line && preview.step === i}
          onClick={() => show({ line, step: i, title })}>
          {(!i || m.color === 'w') && prefix(m)} {m.san}
        </button>)}</div>
      {line === data.played && <>
        {line.moves[1] && <p>{!reply ? 'The game ended before this reply.' :
          reply.lan === line.uci[1] ? 'The opponent found the top reply.' :
          'The opponent played ' + reply.san + '. Stockfish prefers ' + line.san[1] + '.'}</p>}
        {data.loss && <p>{describeMaterialLoss(data.loss)}</p>}
      </>}
      {scores.map(m => <button className="ga-evidence" key={m.id}
        onClick={() => show({ line, title, step: m.evidence.ply - 1, square: m.evidence.square })}>
        <strong>{m.label}</strong><span>{m.evidence.move} · {m.evidence.square}</span>
        <small>{m.description}</small>
        <small className="ga-contrast">{data.replyMotifs.includes(m) ? 'Key idea in the reply' :
          line === data.best ? m.negSupport ? 'Stronger in the best line' : 'Absent from the played line' :
          m.posSupport ? 'More exposed in the played line' : 'Avoided in the best line'}</small>
      </button>)}
    </section>;
  }

  return <>
    {lineView(data.best, 'What you missed', [...data.motifs, ...data.emergentMotifs])}
    {lineView(data.played, 'How the move can be punished', [...data.punishmentMotifs, ...data.replyMotifs])}
    {!data.motifs.length && !data.emergentMotifs.length && !data.punishmentMotifs.length && !data.replyMotifs.length &&
      <p>No distinct motif stood out in these lines with the selected filter.</p>}
  </>;
}
