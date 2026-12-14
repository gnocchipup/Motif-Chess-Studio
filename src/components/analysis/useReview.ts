import { useEffect, useRef, useState } from 'react';
import { PostGameAnalyzer, type GameAnalysisReport } from '../../lib/gameAnalysis';
import { explainGame, flagged, readGame, type Insight } from '../../lib/analysis/review';
import { DEFAULT_SETTINGS } from '../../lib/analysis/types';

type Game = ReturnType<typeof readGame>;
type Job = { engine: PostGameAnalyzer; controller: AbortController };

function cancel(job: Job | null) {
  job?.controller.abort();
  job?.engine.dispose();
}

export function useReview(active: boolean) {
  const [settings, configure] = useState(DEFAULT_SETTINGS);
  const [usedSettings, setUsedSettings] = useState(DEFAULT_SETTINGS);
  const [game, setGame] = useState<Game>();
  const [ply, select] = useState(0);
  const [report, setReport] = useState<GameAnalysisReport>();
  const [insights, setInsights] = useState<Record<number, Insight>>({});
  const [phase, setPhase] = useState<'idle' | 'scan' | 'explain' | 'done' | 'stopped'>('idle');
  const [error, setError] = useState('');
  const job = useRef<Job | null>(null);
  const running = phase === 'scan' || phase === 'explain';

  function stop() {
    cancel(job.current);
    job.current = null;
    setPhase('stopped');
  }

  useEffect(() => {
    if (!active && job.current) stop();
  }, [active]);
  useEffect(() => () => cancel(job.current), []);

  function load(pgn?: string, analyze = false) {
    try {
      const next = pgn === undefined ? undefined : readGame(pgn);
      stop();
      setGame(next);
      setPhase('idle');
      setError('');
      select(0);
      setReport(undefined);
      setInsights({});
      if (next && analyze) void run(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Invalid PGN.');
    }
  }

  async function run(source: Game) {
    if (job.current) return;
    const engine = new PostGameAnalyzer();
    const controller = new AbortController();
    const { signal } = controller;
    job.current = { engine, controller };
    setInsights({});
    setError('');
    setUsedSettings(settings);
    setPhase('scan');
    try {
      const scan = await engine.analyzeGame(source.start, source.moves, update => {
        if (!signal.aborted) setReport(update);
      }, { targetDepth: settings.depth });
      signal.throwIfAborted();
      if (scan.status !== 'done') throw new Error(scan.error || 'Scan interrupted.');
      setPhase('explain');
      const first = scan.moves.find(flagged);
      if (first) select(current => current || first.ply);
      await explainGame(engine, scan, settings, signal, (index, insight) =>
        setInsights(current => ({ ...current, [index]: insight })));
      if (!signal.aborted) setPhase('done');
    } catch (e) {
      if (!signal.aborted) {
        setError(e instanceof Error ? e.message : 'Analysis failed.');
        setPhase('stopped');
      }
    } finally {
      if (!signal.aborted) {
        engine.dispose();
        job.current = null;
      }
    }
  }
  return { usedSettings, settings, configure, game, ply, select, report, insights, phase, running, error, setError, load, run, stop };
}

export type Review = ReturnType<typeof useReview>;
