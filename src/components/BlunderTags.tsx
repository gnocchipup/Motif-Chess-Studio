import type { BlunderNote } from '../lib/blunderNote';

export default function BlunderTags({ note }: { note?: BlunderNote }) {
  return note?.tags.map(tag => (
    <em key={tag} className={`move-tag ${tag === 'L' ? 'loss' : 'miss'}`} title={note.text}>
      {tag}
    </em>
  ));
}
