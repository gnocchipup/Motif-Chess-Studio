import { useEffect, useRef, useState } from 'react';
import { buildFindSimilarFilter, DEFAULT_EXERCISE_FILTER } from '../../lib/analysis/positionFilters';
import { PositionClient } from '../../lib/analysis/positionClient';
import { DEFAULT_MINER_OPTIONS, fromReview, harvest } from '../../lib/analysis/pgnMiner';
import type { ExerciseFilter } from '../../lib/analysis/exercises';
import { PostGameAnalyzer } from '../../lib/gameAnalysis';
import type { Review } from './useReview';

export function usePositions(active: 'positions' | 'storage' | null) {
  const [db] = useState(() => new PositionClient());
  const [ready, setReady] = useState(false);
  const [summary, setSummary] = useState({ total: 0, choices: [] as { id: string; label: string }[] });
  const [filter, setFilter] = useState(DEFAULT_EXERCISE_FILTER);
  const [index, select] = useState(0);
  const [status, report] = useState('');
  const [busy, setBusy] = useState(false);
  const [options, configure] = useState(DEFAULT_MINER_OPTIONS);
  const [raw, setRaw] = useState('');
  const [mining, setMining] = useState(false);
  const init = useRef<Promise<void> | null>(null);
  const job = useRef<AbortController | null>(null);

  function open() {
    return init.current ??= db.call('init').then(async () => {
      setSummary(await db.call('summary'));
      setReady(true);
    }).catch(e => {
      init.current = null;
      throw e;
    });
  }
  useEffect(() => {
    if (active) void open().catch(e => report(String(e)));
    return () => job.current?.abort();
  }, [active]);

  useEffect(() => () => db.close(), [db]);

  function change(next: ExerciseFilter) {
    setFilter(next);
    select(0);
  }

  async function update(task: () => Promise<string>) {
    if (busy) return;
    setBusy(true);
    try {
      await open();
      const message = await task();
      report(message);
      return message;
    } catch (e) {
      if (job.current?.signal.aborted && String(e).match(/abort|cancel/i)) {
        report('Stopped. Completed positions are saved.');
      } else {
        report(String(e));
        throw e;
      }
    } finally {
      try { setSummary(await db.call('summary')); }
      catch (error) { report(String(error)); }
      setBusy(false);
    }
  }

  async function mine() {
    const controller = new AbortController();
    const engine = new PostGameAnalyzer();
    job.current = controller;
    setMining(true);
    controller.signal.addEventListener('abort', () => engine.dispose());
    try {
      await update(async () => {
        const stats = await harvest(raw, options, engine, keys => db.call('getExistingFenKeys', keys), controller.signal,
          rows => db.call('appendExercises', rows), report);
        if (stats.added) change({ ...DEFAULT_EXERCISE_FILTER, sort: 'recent' });
        return [stats.added + ' added', stats.duplicates + ' repeats', stats.rejected + ' unconfirmed',
          stats.invalid + ' invalid games', stats.missing + ' skipped plies without scores'].join(' · ');
      });
    } catch { /* update displays the error */ }
    finally {
      if (!controller.signal.aborted) engine.dispose();
      job.current = null;
      setMining(false);
    }
  }

  async function reviewAction(review: Review, action: 'save' | 'all' | 'similar') {
    const { game, insights, report: scan, usedSettings, ply } = review;
    if (!game || !scan) return;
    const rows = fromReview(game, scan, insights, usedSettings, action === 'all' ? undefined : ply);
    if (!rows.length) throw new Error('No qualifying positions with a distinct best move.');
    if (action === 'similar') {
      change(buildFindSimilarFilter(rows[0]));
      report('Matching primary motifs. Later motifs improve the ranking.');
      return;
    }
    return update(async () => {
      const result = await db.call('appendExercises', rows);
      return result.added + ' saved to Position Motif DB · ' + result.skippedDuplicates + ' duplicates';
    });
  }

  return { db, ready, summary, filter, change, index, select, status, report, busy, update,
    options, configure, raw, setRaw, mining, mine, stop: () => job.current?.abort(), reviewAction };
}

export type Positions = ReturnType<typeof usePositions>;
