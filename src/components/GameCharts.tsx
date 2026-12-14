import { useCallback, useEffect, useState, type MouseEvent } from 'react';
import type { GameAnalysisReport, MoveClassification } from '../lib/gameAnalysis';
import { formatClock } from '../lib/pgn';
import type { MoveRecord } from '../lib/types';

type ChartTab = 'eval' | 'times';

type Props = {
  fitChart?: boolean;
  showEmpty?: boolean;
  moveRecords?: MoveRecord[];
  prefix?: (ply: number) => string;
  analysis: GameAnalysisReport | null;
  currentPly: number;
  onSelectPly: (ply: number) => void;
};

const W = 420;
const PAD_X = 10;
const PAD_Y = 6;

const ERROR_COLOR: Record<MoveClassification, string> = {
  best: '#a9c891',
  good: '#b9c8b5',
  inaccuracy: '#6ec1d6',
  mistake: '#e6b455',
  blunder: '#e26d5c',
};

function defaultPrefix(ply: number): string {
  if (ply <= 0) return 'Start';
  const num = Math.ceil(ply / 2);
  return ply % 2 === 1 ? `${num}.` : `${num}...`;
}

export default function GameCharts({ fitChart, showEmpty, moveRecords = [], prefix: movePrefix = defaultPrefix, analysis, currentPly, onSelectPly }: Props) {
  const hasEval = Boolean(analysis && analysis.positions.length > 1);
  const [tab, setTab] = useState<ChartTab>(hasEval ? 'eval' : 'times');
  const [hoverPly, setHoverPly] = useState<number | null>(null);

  // Automatically switch to Advantage chart when post-game analysis begins populating.
  useEffect(() => {
    if (analysis && analysis.positions.length > 1) {
      setTab('eval');
    } else if (!analysis) {
      setTab('times');
    }
  }, [Boolean(analysis && analysis.positions.length > 1)]); // eslint-disable-line react-hooks/exhaustive-deps

  // Match the SVG to the review panel so markers stay round and clicks use the full width.
  const [viewHeight, setViewHeight] = useState(84);
  const measureChart = useCallback((node: SVGSVGElement | null) => {
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) setViewHeight(W * height / width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const H = fitChart ? viewHeight : 84;
  const MID_Y = H / 2;

  const totalPlies = moveRecords.length || analysis?.totalPlies || 0;
  if (!showEmpty && totalPlies === 0) return null;

  const inspectPly = hoverPly ?? currentPly;
  const innerW = W - PAD_X * 2;
  const innerH = H - PAD_Y * 2;

  const xForEvalPly = (ply: number) =>
    PAD_X + (totalPlies <= 0 ? 0 : (ply / totalPlies) * innerW);

  const yForWin = (winWhite: number) =>
    PAD_Y + ((100 - Math.max(0, Math.min(100, winWhite))) / 100) * innerH;

  const plyFromSvgEvent = (event: MouseEvent<SVGSVGElement>, allowZero: boolean): number => {
    const rect = event.currentTarget.getBoundingClientRect();
    const relX = ((event.clientX - rect.left) / Math.max(1, rect.width)) * W;
    const clampedX = Math.max(PAD_X, Math.min(W - PAD_X, relX));
    if (allowZero) {
      return Math.round(((clampedX - PAD_X) / innerW) * totalPlies);
    }
    if (totalPlies === 1) return 1;
    const idx = Math.floor(((clampedX - PAD_X) / innerW) * totalPlies);
    return Math.max(1, Math.min(totalPlies, idx + 1));
  };

  // Readout text in chart header
  let readout = '';
  if (tab === 'eval' && analysis && analysis.positions.length > 0) {
    const pos = analysis.positions[Math.min(inspectPly, analysis.positions.length - 1)];
    const mv = inspectPly >= 1 ? analysis.moves[inspectPly - 1] : undefined;
    if (inspectPly > 0 && !mv) {
      readout = 'Awaiting evaluation';
    } else if (inspectPly === 0 || !mv) {
      readout = `Start · ${pos?.evalLabel ?? '0.00'}`;
    } else {
      const bestNote =
        mv.classification !== 'best' && mv.classification !== 'good' && mv.bestSan && mv.bestSan !== mv.playedSan
          ? ` · Best ${mv.bestSan}`
          : '';
      readout = `${movePrefix(inspectPly)} ${mv.playedSan}${mv.glyph} · ${mv.evalAfterLabel}${bestNote}`;
    }
  } else if (inspectPly >= 1 && moveRecords[inspectPly - 1]) {
    const rec = moveRecords[inspectPly - 1];
    readout = `${movePrefix(inspectPly)} ${rec.san} · ${(rec.usedMs / 1000).toFixed(1)}s · ${formatClock(rec.clockMs)} left`;
  } else {
    readout = `${totalPlies} ${totalPlies === 1 ? 'ply' : 'plies'}`;
  }

  // Build Advantage SVG geometry
  const evalPositions = analysis?.positions ?? [];
  const evalPoints = evalPositions.map((p) => ({
    ply: p.ply,
    x: xForEvalPly(p.ply),
    y: yForWin(p.winWhite),
    move: p.ply >= 1 ? analysis?.moves[p.ply - 1] : undefined,
  }));

  const polylineStr = evalPoints.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
  const areaStr = evalPoints.length > 1
    ? `${evalPoints[0].x.toFixed(1)},${MID_Y} ${polylineStr} ${evalPoints[evalPoints.length - 1].x.toFixed(1)},${MID_Y}`
    : '';

  // Build Move Times SVG geometry
  const maxSec = Math.max(2, ...moveRecords.map((m) => m.usedMs / 1000));
  const slotW = innerW / Math.max(1, totalPlies);
  const barW = Math.max(2, Math.min(14, slotW * 0.74));

  /**
   * Time remaining, overlaid on the same bars (this is what Lichess' move-times chart does too). Each side's
   * clock is mirrored inside its own half of the chart — White drains from the top down, Black from the bottom
   * up — so a bar is what a move *spent* and a line is what it *left*. Both lines share one scale, taken from
   * the largest clock seen; the first move's own clock plus its think time is the closest read on the starting
   * time a `MoveRecord` can give on its own.
   */
  const startMs = moveRecords[0] ? moveRecords[0].clockMs + moveRecords[0].usedMs : 0;
  const maxRemaining = Math.max(startMs, ...moveRecords.map((m) => m.clockMs), 1);
  const bandH = innerH / 2 - 3;
  const remainingY = (color: 'w' | 'b', ms: number) => {
    const share = Math.max(0, Math.min(1, ms / maxRemaining));
    return color === 'w' ? MID_Y - 2 - share * bandH : MID_Y + 2 + share * bandH;
  };
  const remainingLines = (['w', 'b'] as const).map((color) => {
    const own = moveRecords.flatMap((rec, idx) => (rec.color === color ? [{ ply: idx + 1, ms: rec.clockMs }] : []));
    const lastMs = own.length ? own[own.length - 1].ms : startMs;
    const points: [number, number][] = [
      [PAD_X, remainingY(color, startMs)],
      ...own.map(({ ply, ms }): [number, number] => [PAD_X + (ply - 0.5) * slotW, remainingY(color, ms)]),
      // The clock keeps its value after that side's last move, so the line runs to the edge of the chart.
      [W - PAD_X, remainingY(color, lastMs)],
    ];
    return {
      color,
      label: color === 'w' ? 'White' : 'Black',
      lastMs,
      points: points.map((point) => `${point[0].toFixed(1)},${point[1].toFixed(1)}`).join(' '),
    };
  });

  return (
    <div className="game-charts" aria-label="Evaluation and move time charts">
      <div className="chart-tabs-bar">
        <div className="chart-tabs" role="tablist" aria-label="Chart mode">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'eval'}
            className={`chart-tab ${tab === 'eval' ? 'active' : ''}`}
            onClick={() => setTab('eval')}
          >
            Advantage
          </button>
          {(showEmpty || moveRecords.length > 0) && <button
            type="button"
            role="tab"
            aria-selected={tab === 'times'}
            className={`chart-tab ${tab === 'times' ? 'active' : ''}`}
            onClick={() => setTab('times')}
          >
            Move Times
          </button>}
        </div>
        <span className="chart-readout" title={readout}>{totalPlies ? readout : ''}</span>
      </div>

      {tab === 'eval' ? (
        hasEval ? (
          <svg
            ref={fitChart ? measureChart : undefined}
            className="chart-svg eval-chart-svg"
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            aria-label="Advantage evaluation chart"
            onMouseMove={(e) => setHoverPly(plyFromSvgEvent(e, true))}
            onMouseLeave={() => setHoverPly(null)}
            onClick={(e) => onSelectPly(plyFromSvgEvent(e, true))}
          >
            <defs>
              <clipPath id="white-adv-clip">
                <rect x="0" y="0" width={W} height={MID_Y} />
              </clipPath>
              <clipPath id="black-adv-clip">
                <rect x="0" y={MID_Y} width={W} height={MID_Y} />
              </clipPath>
            </defs>

            {/* Background bands */}
            <rect x={PAD_X} y={PAD_Y} width={innerW} height={innerH / 2} fill="rgba(238, 234, 221, 0.05)" />
            <rect x={PAD_X} y={MID_Y} width={innerW} height={innerH / 2} fill="rgba(10, 16, 12, 0.35)" />

            {/* White & Black advantage area fills */}
            {areaStr && (
              <>
                <polygon points={areaStr} fill="rgba(238, 234, 221, 0.38)" clipPath="url(#white-adv-clip)" />
                <polygon points={areaStr} fill="rgba(116, 148, 122, 0.36)" clipPath="url(#black-adv-clip)" />
              </>
            )}

            {/* Equal 0.00 midline */}
            <line
              x1={PAD_X}
              y1={MID_Y}
              x2={W - PAD_X}
              y2={MID_Y}
              stroke="#4d6151"
              strokeWidth="1"
              strokeDasharray="3 3"
            />

            {/* Evaluation curve */}
            {evalPoints.length > 1 && (
              <polyline
                fill="none"
                stroke="#efeadd"
                strokeWidth="1.65"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={polylineStr}
              />
            )}

            {/* Active ply cursor */}
            {currentPly <= evalPoints.length - 1 && (
              <line
                x1={xForEvalPly(currentPly)}
                y1={PAD_Y}
                x2={xForEvalPly(currentPly)}
                y2={H - PAD_Y}
                stroke="#d0ae7c"
                strokeWidth="1.2"
              />
            )}

            {/* Hover ply guide */}
            {hoverPly !== null && hoverPly !== currentPly && hoverPly <= evalPositions.length - 1 && (
              <line
                x1={xForEvalPly(hoverPly)}
                y1={PAD_Y}
                x2={xForEvalPly(hoverPly)}
                y2={H - PAD_Y}
                stroke="rgba(232, 201, 149, 0.45)"
                strokeWidth="1"
              />
            )}

            {/* Error markers (Inaccuracy / Mistake / Blunder) */}
            {evalPoints.map((pt) => {
              const cls = pt.move?.classification;
              if (!cls || cls === 'best' || cls === 'good') return null;
              const radius = cls === 'blunder' ? 3.8 : cls === 'mistake' ? 3.3 : 2.9;
              return (
                <circle
                  key={pt.ply}
                  className={`eval-error-dot ${cls}`}
                  data-ply={pt.ply}
                  cx={pt.x}
                  cy={pt.y}
                  r={radius}
                  fill={ERROR_COLOR[cls]}
                  stroke="#131d16"
                  strokeWidth="1"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectPly(pt.ply);
                  }}
                >
                  <title>{`${movePrefix(pt.ply)} ${pt.move?.playedSan}${pt.move?.glyph} (${pt.move?.evalAfterLabel}, -${pt.move?.winDrop.toFixed(1)}% win)${pt.move?.blunder ? ` · ${pt.move.blunder.text}` : ''}`}</title>
                </circle>
              );
            })}

            {/* Active point indicator */}
            {evalPoints[currentPly] && (
              <circle
                cx={evalPoints[currentPly].x}
                cy={evalPoints[currentPly].y}
                r="3.6"
                fill="#172318"
                stroke="#e8c995"
                strokeWidth="1.8"
              />
            )}
          </svg>
        ) : (
          <div className="chart-placeholder">
            <span>Evaluation stays hidden during live play. Run <strong>Analyze Game (SF19 · d20)</strong> once the game finishes.</span>
          </div>
        )
      ) : !totalPlies ? (
        <div className="chart-placeholder">Move times will appear after the first move.</div>
      ) : (
        <svg
          ref={fitChart ? measureChart : undefined}
          className="chart-svg times-chart-svg"
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label="Move times chart with time remaining"
          onMouseMove={(e) => setHoverPly(plyFromSvgEvent(e, false))}
          onMouseLeave={() => setHoverPly(null)}
          onClick={(e) => onSelectPly(plyFromSvgEvent(e, false))}
        >
          <rect x={PAD_X} y={PAD_Y} width={innerW} height={innerH / 2} fill="rgba(238, 234, 221, 0.04)" />
          <rect x={PAD_X} y={MID_Y} width={innerW} height={innerH / 2} fill="rgba(10, 16, 12, 0.3)" />
          <line x1={PAD_X} y1={MID_Y} x2={W - PAD_X} y2={MID_Y} stroke="#445648" strokeWidth="1" />

          {moveRecords.map((rec, idx) => {
            const ply = idx + 1;
            const sec = rec.usedMs / 1000;
            const halfH = innerH / 2 - 2;
            const barH = Math.max(2.2, Math.min(halfH, (sec / maxSec) * halfH));
            const cx = PAD_X + (idx + 0.5) * slotW;
            const x = cx - barW / 2;
            const y = rec.color === 'w' ? MID_Y - barH : MID_Y;
            const isCurrent = ply === currentPly;
            const isHovered = ply === hoverPly;
            const fill = isCurrent
              ? '#e8c995'
              : rec.color === 'w'
                ? isHovered ? '#ffffff' : '#e6e2d2'
                : isHovered ? '#a9c7ac' : '#7f9a82';

            return (
              <rect
                key={ply}
                className="time-bar"
                data-ply={ply}
                x={x}
                y={y}
                width={barW}
                height={barH}
                fill={fill}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectPly(ply);
                }}
              >
                <title>{`${movePrefix(ply)} ${rec.san} · ${sec.toFixed(1)}s · ${formatClock(rec.clockMs)} left`}</title>
              </rect>
            );
          })}

          {/* Time remaining: the line over the bars, mirrored per side (White above the axis, Black below). */}
          {remainingLines.map((line) => (
            <polyline
              key={line.color}
              className={`remaining-line ${line.color === 'w' ? 'white' : 'black'}`}
              data-color={line.color}
              points={line.points}
              fill="none"
              stroke={line.color === 'w' ? '#9fd8e8' : '#5f9fb8'}
              strokeWidth="1.5"
              strokeLinejoin="round"
              strokeLinecap="round"
            >
              <title>{`Time left — ${line.label}: ${formatClock(line.lastMs)}`}</title>
            </polyline>
          ))}
        </svg>
      )}
    </div>
  );
}
