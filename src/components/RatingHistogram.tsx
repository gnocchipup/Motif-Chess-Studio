/**
 * Adaptive rating histogram for the Bot library.
 *
 * The bucket width is a divisor of 100 (20 / 25 / 50 / 100), so every multiple of 100 always falls on a bucket
 * boundary and can be labelled — the "main" 100-point ticks are always readable. The width is the smallest that keeps
 * the bar count under `MAX_BARS`, so tight rating spreads get fine buckets (20 / 25 / 50) and wide ones fall back to
 * 100; 100 is the cap.
 */
import type { CSSProperties } from 'react';

const WIDTHS = [20, 25, 50, 100];
const MAX_BARS = 18;

export default function RatingHistogram({ ratings }: { ratings: number[] }) {
  if (!ratings.length) return null;
  const min = Math.min(...ratings);
  const max = Math.max(...ratings);

  let width = 100;
  let low = Math.floor(min / 100) * 100;
  let high = (Math.floor(max / 100) + 1) * 100;
  for (const candidate of WIDTHS) {
    const l = Math.floor(min / candidate) * candidate;
    const h = (Math.floor(max / candidate) + 1) * candidate;
    const count = (h - l) / candidate;
    // Take the finest width that still fits; 100 is the last candidate and always wins as the cap.
    if (count <= MAX_BARS || candidate === 100) { width = candidate; low = l; high = h; break; }
  }

  const count = (high - low) / width;
  const buckets = Array.from({ length: count }, (_, index) => ({ from: low + index * width, n: 0 }));
  for (const rating of ratings) {
    let index = Math.floor((rating - low) / width);
    if (index < 0) index = 0;
    if (index >= count) index = count - 1;
    buckets[index].n += 1;
  }
  const maxN = Math.max(1, ...buckets.map((bucket) => bucket.n));

  const tick: CSSProperties = { position: 'absolute', transform: 'translateX(-50%)', fontSize: 10, whiteSpace: 'nowrap' };
  return (
    <div style={{ background: 'var(--surface)', borderRadius: 'var(--panel-radius)', padding: '10px 12px 6px', marginBottom: 18 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
        <span className="eyebrow">RATING DISTRIBUTION</span>
        <span style={{ fontSize: 11, opacity: 0.6 }}>{ratings.length} bot{ratings.length === 1 ? '' : 's'} · {width}-point buckets</span>
      </div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 1, height: 84 }} role="img" aria-label={`Rating histogram, ${width}-point buckets`}>
        {buckets.map((bucket, index) => (
          <div key={index} title={`${bucket.from}–${bucket.from + width}: ${bucket.n} bot${bucket.n === 1 ? '' : 's'}`} style={{ flex: 1, height: '100%', display: 'flex', alignItems: 'flex-end' }}>
            <div style={{ width: '100%', height: `${(bucket.n / maxN) * 100}%`, minHeight: bucket.n ? 2 : 0, background: 'rgba(140,180,255,0.85)', borderRadius: '2px 2px 0 0' }} />
          </div>
        ))}
      </div>
      <div style={{ position: 'relative', height: 16, marginTop: 3 }}>
        {buckets.map((bucket, index) => {
          const strong = bucket.from % 100 === 0;
          if (!strong && index !== 0) return null;
          return (
            <span key={index} style={{ ...tick, left: `${(index / count) * 100}%`, opacity: strong ? 0.8 : 0.45, transform: index === 0 ? 'translateX(0)' : 'translateX(-50%)' }}>
              {bucket.from}
            </span>
          );
        })}
        <span style={{ ...tick, left: '100%', opacity: 0.45, transform: 'translateX(-100%)' }}>{high}</span>
      </div>
    </div>
  );
}
