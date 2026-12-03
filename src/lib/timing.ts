import type { Color } from 'chess.js';
import type { BotTuning, TimeControl } from './types';

export type Clocks = {
  w: number;
  b: number;
  moves: { w: number; b: number };
  stage: { w: 1 | 2; b: 1 | 2 };
};

export type PositionFeatures = {
  legalCount: number;
  forcingCount: number;
  kingPressure: number;
  tension: number;
  phase: string;
  recaptureAvailable: boolean;
  danger: boolean;
};

export function validateTimeControl(control: TimeControl): string | null {
  for (const stage of [control.primary, ...(control.primary.moves === 'G' ? [] : [control.secondary])]) {
    if (!Number.isFinite(stage.minutes) || stage.minutes < 0.1 || stage.minutes > 600) return 'Base time must be between 0.1 and 600 minutes.';
    if (!Number.isFinite(stage.increment) || stage.increment < 0 || stage.increment > 300) return 'Increment must be between 0 and 300 seconds.';
  }
  if (control.primary.moves !== 'G' && (!Number.isInteger(control.primary.moves) || control.primary.moves < 1 || control.primary.moves > 300)) {
    return 'Stage 1 move count must be 1 to 300, or G.';
  }
  return null;
}

export function initialClocks(control: TimeControl): Clocks {
  const initial = control.primary.minutes * 60000;
  return { w: initial, b: initial, moves: { w: 0, b: 0 }, stage: { w: 1, b: 1 } };
}

export function finishMove(clocks: Clocks, side: Color, control: TimeControl): Clocks {
  const next: Clocks = {
    w: clocks.w, b: clocks.b,
    moves: { ...clocks.moves }, stage: { ...clocks.stage },
  };
  const currentStage = next.stage[side] === 1 ? control.primary : control.secondary;
  next[side] += currentStage.increment * 1000;
  next.moves[side] += 1;
  if (next.stage[side] === 1 && control.primary.moves !== 'G' && next.moves[side] === control.primary.moves) {
    next[side] += control.secondary.minutes * 60000;
    next.stage[side] = 2;
  }
  return next;
}

export function movesUntilControl(clocks: Clocks, side: Color, control: TimeControl): number {
  if (clocks.stage[side] === 1 && control.primary.moves !== 'G') {
    return Math.max(1, control.primary.moves - clocks.moves[side]);
  }
  return 24;
}

function gaussian(): number {
  const u = Math.max(0.0001, Math.random());
  const v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export function thinkTimeMs(features: PositionFeatures, remainingMs: number, movesLeft: number, tuning: BotTuning, ply: number): number {
  const remaining = Math.max(0, remainingMs / 1000);
  let base = ply < 12 && features.phase === 'opening'
    ? 0.55 + Math.min(1.8, ply * 0.14)
    : Math.min(remaining * 0.035, (remaining / Math.max(8, movesLeft)) * 0.75);
  if (features.phase === 'endgame') base *= 0.8;
  if (features.legalCount <= 1) base *= 0.15;
  if (features.recaptureAvailable && features.forcingCount < 2) base *= 0.25;
  if (features.forcingCount >= 4) base *= 1.65;
  else if (features.forcingCount >= 2 && features.legalCount > 28) base *= 1.3;
  if (features.danger) base *= features.kingPressure > 2 ? 2.6 : 2;
  const pace = 0.38 + (tuning.pace / 100) * 1.52;
  const jitter = Math.exp(gaussian() * 0.35);
  let ceiling = tuning.maxThinkSeconds;
  if (remaining < tuning.troubleSeconds) ceiling = Math.min(ceiling, Math.max(0.5, Math.min(2, remaining * 0.075)));
  if (remaining < 5) ceiling = Math.min(ceiling, 0.6);
  ceiling = Math.min(ceiling, Math.max(0.12, remaining * 0.27));
  // A recapture or a low legal-move count trims the search, but never below a budget that can still
  // see a one-move tactic: the fork behind a "free" recapture is exactly the move this used to miss.
  const floor = remaining < Math.max(5, tuning.troubleSeconds || 30) ? 0.12 : 0.7;
  return Math.round(Math.max(Math.min(floor, ceiling), Math.min(ceiling, base * pace * jitter)) * 1000);
}