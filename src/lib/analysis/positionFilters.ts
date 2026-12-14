import type { ExerciseFilter, ExerciseSort, PieceCountFilter, PieceKey } from './exercises';
import type { MotifScore } from './types';

export const PIECE_KEYS: PieceKey[] = ['queens', 'rooks', 'bishops', 'knights', 'pawns'];

export function emptyPieceCounts(): PieceCountFilter {
  const out = {} as PieceCountFilter;
  for (const k of PIECE_KEYS) out[k] = { mover: { min: null, max: null }, opp: { min: null, max: null } };
  return out;
}

export const SORT_LABELS: Record<ExerciseSort, string> = {
  best: 'Best match',
  winDrop: 'Biggest Win% drop',
  swing: 'Biggest eval swing',
  evalHigh: 'Highest eval first',
  evalLow: 'Lowest eval first',
  recent: 'Newest added',
  random: 'Random',
};

/** Count ticks offered in the filter bar. The first (highest) tick also matches anything above it. */
export const MAIN_MOTIF_COUNT_TICKS = [3, 2, 1] as const;
export const EMERGENT_MOTIF_COUNT_TICKS = [2, 1, 0] as const;

export const DEFAULT_EXERCISE_FILTER: ExerciseFilter = {
  minEval: null,
  maxEval: null,
  minMaterialDiff: null,
  maxMaterialDiff: null,
  mover: 'any',
  pieceCounts: emptyPieceCounts(),
  classification: 'any',
  selectedMotifs: [],
  motifMatchMode: 'all',
  mainMotifCounts: [],
  emergentMotifCounts: [],
  searchQuery: '',
  sort: 'best',
  shuffleSeed: 1,
};

/**
 * Construct an `ExerciseFilter` from a mistake/blunder position in Game Analysis ("Find Similar"):
 * pre-fills similar mover eval, material parity window (±2 points), required primary motifs,
 * and optional emergent motifs that boost matching positions without excluding primary-only matches.
 */
export function buildFindSimilarFilter(params: {
  evalPawns: number;
  materialDiff: number;
  motifs: MotifScore[];
  emergentMotifs?: MotifScore[];
}): ExerciseFilter {
  const minEval = Math.max(-1.0, Math.floor((params.evalPawns - 1.0) * 2) / 2);
  return {
    ...DEFAULT_EXERCISE_FILTER,
    minEval: Number(minEval.toFixed(1)),
    maxEval: null,
    minMaterialDiff: params.materialDiff - 2,
    maxMaterialDiff: params.materialDiff + 2,
    selectedMotifs: [
      ...params.motifs.map(m => ({ id: m.id, label: m.label, active: true, role: 'primary' as const })),
      ...(params.emergentMotifs ?? []).map(m => ({ id: m.id, label: m.label, active: true, role: 'emergent' as const })),
    ],
    motifMatchMode: 'all',
  };
}

export const PAGE_SIZE = 12;
