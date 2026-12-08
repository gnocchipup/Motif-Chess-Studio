import { Chess } from 'chess.js';
import type { BrowserEngine } from './engine';
import { MOTIFS, rolloutToThreePly, type SamplePosition } from './motifs';
import type { QualitySample } from './playerQuality';
import type { SfFitReport } from './types';
import { yieldToUi } from './yield';

/**
 * Compares the player's real moves with Stockfish's ranked replies (rank order only, never scores).
 * Each sampled position keeps Stockfish's top lines, the learned motif value of each, and the player's move.
 */
export type SfFitSample = { fen: string; played: string; lines: string[]; motif: number[] };

export type SfFitParams = { sfPreference: number; candidateFilter: number; randomness: number };

export const SF_PREFERENCE_GRID = [0, 20, 40, 60, 80, 100];
export const FILTER_GRID = [0, 20, 40, 60, 80];
export const RANDOMNESS_GRID = [10, 25, 40, 60, 80];
export const FIT_LINES = 8;
export const FIT_DEPTH = 10;

const uciOf = (move: { from: string; to: string; promotion?: string }) => `${move.from}${move.to}${move.promotion || ''}`;

function motifValue(board: Chess, color: 'w' | 'b', weights: Record<string, number>): number {
  let total = 0;
  for (const motif of MOTIFS) {
    const weight = weights[motif.id];
    if (weight && motif.test(board, color)) total += weight;
  }
  return total;
}

function motifAfter(fen: string, uci: string, weights: Record<string, number>): number {
  const root = new Chess(fen);
  const color = root.turn();
  const board = rolloutToThreePly(fen, { from: uci.slice(0, 2) as SamplePosition['move']['from'], to: uci.slice(2, 4) as SamplePosition['move']['to'], promotion: uci[4] as SamplePosition['move']['promotion'] });
  return motifValue(board, color, weights);
}

export async function collectSfFitSamples(
  samples: SamplePosition[], weights: Record<string, number>, engine: BrowserEngine,
  onProgress: (done: number) => void, cancelled: () => boolean,
): Promise<SfFitSample[]> {
  const out: SfFitSample[] = [];
  for (let index = 0; index < samples.length; index++) {
    if (cancelled()) break;
    const sample = samples[index];
    const played = uciOf(sample.move);
    let lines: string[] = [];
    try {
      lines = (await engine.search(sample.fen, FIT_DEPTH, FIT_LINES, 420)).slice(0, FIT_LINES);
    } catch {
      if (cancelled()) break;
    }
    if (lines.length) {
      out.push({ fen: sample.fen, played, lines, motif: lines.map((uci) => motifAfter(sample.fen, uci, weights)) });
    }
    onProgress(index + 1);
    await yieldToUi();
  }
  return out;
}

/**
 * Builds the Stockfish-fit samples from the scored assessment pass, so profiling runs one Stockfish
 * MultiPV sweep instead of two. Rank order and per-line motif values are all the fit needs.
 */
export function buildSfFitSamples(quality: QualitySample[], weights: Record<string, number>): SfFitSample[] {
  return quality.map((sample) => ({
    fen: sample.fen,
    played: sample.played,
    lines: sample.lines.map((line) => line.uci),
    motif: sample.lines.map((line) => motifAfter(sample.fen, line.uci, weights)),
  }));
}

/**
 * Log-likelihood of the player's move under a bot with these three sliders, using the same
 * motif-plus-rank scoring and softmax temperature as the live bot. A move the candidate filter
 * removes can never be chosen by the bot, so it gets only a small floor probability.
 */
export function logLikelihood(sample: SfFitSample, p: SfFitParams): number {
  const L = sample.lines.length;
  const share = p.sfPreference / 100;
  const motifW = 0.4 + (1 - share) * 1.2;
  const sfW = 0.3 + share * 1.4;
  const kept = Math.max(1, L - Math.floor((L * p.candidateFilter) / 100));
  const temperature = 0.08 + (p.randomness / 100) * 2.15;
  const pool = sample.lines.slice(0, kept);
  const scores = pool.map((_, rank) => motifW * sample.motif[rank] + sfW * (1 - rank / L) * 1.2);
  const best = Math.max(...scores);
  const denominator = scores.reduce((sum, score) => sum + Math.exp((score - best) / temperature), 0);
  const index = pool.indexOf(sample.played);
  const probability = index >= 0 ? Math.exp((scores[index] - best) / temperature) / denominator : 0;
  return Math.log(Math.max(probability, 0.005));
}

export function fitSfSliders(samples: SfFitSample[]): { params: SfFitParams; report: Omit<SfFitReport, 'ranAt' | 'depth'> } | null {
  if (!samples.length) return null;
  let best: { params: SfFitParams; mean: number } | null = null;
  for (const sfPreference of SF_PREFERENCE_GRID) for (const candidateFilter of FILTER_GRID) for (const randomness of RANDOMNESS_GRID) {
    const params = { sfPreference, candidateFilter, randomness };
    const mean = samples.reduce((sum, sample) => sum + logLikelihood(sample, params), 0) / samples.length;
    if (!best || mean > best.mean) best = { params, mean };
  }
  const ranks = samples.map((sample) => sample.lines.indexOf(sample.played));
  const count = samples.length;
  return {
    params: best!.params,
    report: {
      positions: count,
      top1: ranks.filter((r) => r === 0).length / count,
      top3: ranks.filter((r) => r >= 0 && r < 3).length / count,
      outsideTop: ranks.filter((r) => r < 0).length / count,
      // A move outside the list is charged the full list length, whatever that length was.
      avgRank: ranks.reduce((sum, r, index) => sum + (r < 0 ? samples[index].lines.length : r), 0) / count,
      meanLogLik: best!.mean,
      sfPreference: best!.params.sfPreference,
      candidateFilter: best!.params.candidateFilter,
      randomness: best!.params.randomness,
    },
  };
}
