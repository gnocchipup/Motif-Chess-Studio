/**
 * The conditional-logit move model: sparse features, L2-regularised maximum likelihood, and the honest
 * evaluation helpers around it.
 *
 * The maths is the published BinProp v2 model, unchanged: a candidate's score is `w · x`, the probability
 * of a move is a softmax over the position's candidates, and the weights are fitted by bounded L-BFGS with
 * per-group L2 strengths (motif weights are shrunk hardest). Keeping the objective identical is what makes
 * the artifact's measured numbers reproducible here.
 */
import { buildDataset, buildRows, type Dataset, type RootCtx } from './features';
import { withHeroLine } from './normalize';
import { N_SF_BASE, type Layout, type V2FeatureConfig } from './layout';
import { TRAJ_DEPTHS, type V2Analyzed, type V2Calibration, type V2Cand } from './types';

/** Subset of a dataset (by sample index), re-packed: used by every holdout and CV split. */
export function takeSamples(dataset: Dataset, indices: number[]): Dataset {
  const sampleStart = new Uint32Array(indices.length + 1);
  const heroIdx = new Int32Array(indices.length);
  const gameHash = new Uint32Array(indices.length);
  const rowPtr: number[] = [0];
  const cols: number[] = [];
  const vals: number[] = [];
  indices.forEach((sampleIndex, position) => {
    const first = dataset.sampleStart[sampleIndex];
    const last = dataset.sampleStart[sampleIndex + 1];
    for (let row = first; row < last; row++) {
      for (let entry = dataset.rowPtr[row]; entry < dataset.rowPtr[row + 1]; entry++) {
        cols.push(dataset.colIdx[entry]);
        vals.push(dataset.vals[entry]);
      }
      rowPtr.push(cols.length);
    }
    sampleStart[position + 1] = rowPtr.length - 1;
    heroIdx[position] = dataset.heroIdx[sampleIndex];
    gameHash[position] = dataset.gameHash[sampleIndex];
  });
  return {
    nS: indices.length,
    F: dataset.F,
    sampleStart,
    heroIdx,
    rowPtr: Uint32Array.from(rowPtr),
    colIdx: Uint16Array.from(cols),
    vals: Float32Array.from(vals),
    gameHash,
  };
}

export type Lambdas = {
  sf: number;
  move: number;
  motif: number;
  ctx: number;
  /** Extra L2 strength on the phase slopes (× the source group's own lambda). */
  phase?: number;
  /** L2 strength of the mate-progress column (default: the move-type lambda). */
  progress?: number;
};

export const DEFAULT_LAM: Lambdas = { sf: 0.5, move: 1, motif: 25, ctx: 2 };
export const DEFAULT_PHASE_LAMBDA = 4;

export function lambdaVector(layout: Layout, lam: Lambdas): Float64Array {
  const vector = new Float64Array(layout.F);
  const base = (group: number) => (group === 0 ? lam.sf : group === 1 ? lam.move : group === 4 ? lam.ctx : lam.motif);
  const phase = lam.phase ?? DEFAULT_PHASE_LAMBDA;
  for (let index = 0; index < layout.F; index++) {
    const group = layout.group[index];
    vector[index] = group === 5
      ? phase * base(layout.group[index - layout.baseF])
      : group === 6
        ? (lam.progress ?? lam.move)
        : base(group);
  }
  return vector;
}

function scoresRow(dataset: Dataset, row: number, weight: Float64Array): number {
  let score = 0;
  // `weight` may be shorter than F for legacy models (no phase slopes): missing columns count as 0.
  for (let entry = dataset.rowPtr[row]; entry < dataset.rowPtr[row + 1]; entry++) {
    score += dataset.vals[entry] * (weight[dataset.colIdx[entry]] ?? 0);
  }
  return score;
}

/** Mean negative log-likelihood + L2 penalty, with its gradient written into `gradient`. */
function objective(dataset: Dataset, weight: Float64Array, lam: Float64Array, gradient: Float64Array): number {
  gradient.fill(0);
  let loss = 0;
  let count = 0;
  const scores: number[] = [];
  for (let sample = 0; sample < dataset.nS; sample++) {
    const hero = dataset.heroIdx[sample];
    if (hero < 0) continue;
    const first = dataset.sampleStart[sample];
    const last = dataset.sampleStart[sample + 1];
    scores.length = last - first;
    let max = -Infinity;
    for (let row = first; row < last; row++) {
      const score = scoresRow(dataset, row, weight);
      scores[row - first] = score;
      if (score > max) max = score;
    }
    let sum = 0;
    for (let index = 0; index < scores.length; index++) {
      scores[index] = Math.exp(scores[index] - max);
      sum += scores[index];
    }
    loss += Math.log(sum) - Math.log(scores[hero]);
    for (let row = first; row < last; row++) {
      const coefficient = scores[row - first] / sum - (row - first === hero ? 1 : 0);
      for (let entry = dataset.rowPtr[row]; entry < dataset.rowPtr[row + 1]; entry++) {
        gradient[dataset.colIdx[entry]] += coefficient * dataset.vals[entry];
      }
    }
    count += 1;
  }
  count = Math.max(1, count);
  let regularisation = 0;
  for (let column = 0; column < weight.length; column++) {
    regularisation += 0.5 * lam[column] * weight[column] * weight[column];
    gradient[column] = (gradient[column] + lam[column] * weight[column]) / count;
  }
  return (loss + regularisation) / count;
}

const dot = (a: Float64Array, b: Float64Array) => {
  let sum = 0;
  for (let index = 0; index < a.length; index++) sum += a[index] * b[index];
  return sum;
};

export type Bounds = {
  lb: Float64Array;
  ub: Float64Array;
};

/**
 * Bounded L-BFGS with projected gradients.
 *
 * The box matters as much as the optimiser: the SF-loss, mate-progress and out-of-MultiPV columns are
 * pinned by `modelBounds`, and coordinates sitting on a bound must not receive a step that leaves the box.
 * Curvature pairs are zeroed on pinned coordinates so the quasi-Newton memory stays on the free subspace.
 */
export function lbfgs(
  f: (w: Float64Array, g: Float64Array) => number,
  w0: Float64Array,
  maxIter = 120,
  m = 8,
  bounds?: Bounds,
): Float64Array {
  const n = w0.length;
  const lb = bounds?.lb;
  const ub = bounds?.ub;
  const clamp = (x: number, k: number) => {
    let v = x;
    if (lb && v < lb[k]) v = lb[k];
    if (ub && v > ub[k]) v = ub[k];
    return v;
  };
  let w = Float64Array.from(w0);
  if (lb || ub) for (let k = 0; k < n; k++) w[k] = clamp(w[k], k);
  let g = new Float64Array(n);
  let fx = f(w, g);
  const S: Float64Array[] = [];
  const Y: Float64Array[] = [];
  const rho: number[] = [];
  const pg = new Float64Array(n);
  const wn = new Float64Array(n);
  const gnw = new Float64Array(n);
  for (let it = 0; it < maxIter; it++) {
    for (let k = 0; k < n; k++) {
      // The projected gradient is zero where a coordinate is pinned and the step would leave the box.
      const atLo = lb !== undefined && w[k] <= lb[k] && g[k] > 0;
      const atHi = ub !== undefined && w[k] >= ub[k] && g[k] < 0;
      pg[k] = atLo || atHi ? 0 : g[k];
    }
    const gn0 = Math.sqrt(dot(pg, pg));
    if (gn0 < 1e-7) break;
    const q = Float64Array.from(pg);
    const alpha = new Array<number>(S.length);
    for (let i = S.length - 1; i >= 0; i--) {
      alpha[i] = rho[i] * dot(S[i], q);
      for (let k = 0; k < n; k++) q[k] -= alpha[i] * Y[i][k];
    }
    const gamma = S.length
      ? dot(S[S.length - 1], Y[S.length - 1]) / dot(Y[S.length - 1], Y[S.length - 1])
      : 1 / Math.max(1, gn0);
    for (let k = 0; k < n; k++) q[k] *= gamma;
    for (let i = 0; i < S.length; i++) {
      const beta = rho[i] * dot(Y[i], q);
      for (let k = 0; k < n; k++) q[k] += S[i][k] * (alpha[i] - beta);
    }
    let d = q.map((x) => -x);
    if (lb || ub) {
      for (let k = 0; k < n; k++) {
        if ((lb && w[k] <= lb[k] && d[k] < 0) || (ub && w[k] >= ub[k] && d[k] > 0)) d[k] = 0;
      }
    }
    let gd = dot(pg, d);
    if (!(gd < 0)) {
      d = pg.map((x) => -x);
      gd = -dot(pg, pg);
      S.length = 0;
      Y.length = 0;
      rho.length = 0;
    }
    const tryLineSearch = (dir: Float64Array) => {
      let t = 1;
      for (let ls = 0; ls < 30; ls++) {
        let gStep = 0;
        for (let k = 0; k < n; k++) {
          wn[k] = clamp(w[k] + t * dir[k], k);
          gStep += g[k] * (wn[k] - w[k]);
        }
        const fn = f(wn, gnw);
        if (gStep < 0 && fn <= fx + 1e-4 * gStep) return { ok: true, fn };
        t *= 0.5;
      }
      return { ok: false, fn: fx };
    };
    let ls = tryLineSearch(d);
    if (!ls.ok && S.length > 0) {
      // L-BFGS curvature can fight active box bounds; retry once along projected steepest descent.
      S.length = 0;
      Y.length = 0;
      rho.length = 0;
      ls = tryLineSearch(pg.map((x) => -x));
    }
    if (!ls.ok) break;
    const s = new Float64Array(n);
    const y = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      s[k] = wn[k] - w[k];
      // Zero y on a pinned coordinate so the curvature pair stays strictly on the free subspace.
      y[k] = s[k] === 0 ? 0 : gnw[k] - g[k];
    }
    const sy = dot(s, y);
    if (sy > 1e-12) {
      S.push(s);
      Y.push(y);
      rho.push(1 / sy);
      if (S.length > m) {
        S.shift();
        Y.shift();
        rho.shift();
      }
    }
    const improvement = fx - ls.fn;
    w = Float64Array.from(wn);
    g = Float64Array.from(gnw);
    fx = ls.fn;
    if (improvement < 1e-10 * Math.max(1, Math.abs(fx))) break;
  }
  return w;
}


/** Out-of-MultiPV penalty used when a dataset has no negative rank-0 moves to learn it from. */
export const LEGACY_OUTMPV_PENALTY = -0.8;

export function trainLogit(dataset: Dataset, lam: Float64Array, maxIter = 120, w0?: Float64Array, bounds?: Bounds): Float64Array {
  const start = w0 ? Float64Array.from(w0) : new Float64Array(dataset.F);
  return lbfgs((weight, gradient) => objective(dataset, weight, lam, gradient), start, maxIter, 8, bounds);
}

export function predictSample(dataset: Dataset, sample: number, weight: Float64Array): { best: number; probs: number[] } {
  const first = dataset.sampleStart[sample];
  const last = dataset.sampleStart[sample + 1];
  const scores: number[] = [];
  let max = -Infinity;
  let best = 0;
  for (let row = first; row < last; row++) {
    const score = scoresRow(dataset, row, weight);
    scores.push(score);
    if (score > max) {
      max = score;
      best = row - first;
    }
  }
  let sum = 0;
  const probs = scores.map((score) => {
    const value = Math.exp(score - max);
    sum += value;
    return value;
  });
  return { best, probs: probs.map((value) => value / sum) };
}

export type EvalResult = {
  n: number;
  hits: number;
  acc: number;
  /** Mean NLL over the samples where the player's move is in the candidate list. */
  nll: number;
  preds: Int32Array;
};

export function evaluateModel(dataset: Dataset, weight: Float64Array): EvalResult {
  const preds = new Int32Array(dataset.nS);
  let hits = 0;
  let nll = 0;
  let counted = 0;
  for (let sample = 0; sample < dataset.nS; sample++) {
    const { best, probs } = predictSample(dataset, sample, weight);
    preds[sample] = best;
    if (best === dataset.heroIdx[sample]) hits += 1;
    if (dataset.heroIdx[sample] >= 0) {
      nll -= Math.log(Math.max(1e-12, probs[dataset.heroIdx[sample]]));
      counted += 1;
    }
  }
  return { n: dataset.nS, hits, acc: dataset.nS ? hits / dataset.nS : 0, nll: counted ? nll / counted : 0, preds };
}

export type Model = {
  version: 1;
  cfg: V2FeatureConfig;
  w: number[];
  lam: Lambdas;
  nTrain: number;
  names: string[];
  // --- calibration / blindness fields (absent on a freshly fitted, not-yet-calibrated model) ---
  calibration?: V2Calibration;
  /** Per-motif P(the player plays a bad candidate carrying this hidden motif), shrunk to `missGlobal`. */
  missRates?: number[];
  /** Global P(the player plays a bad candidate | one is available), the fallback for unseen motifs. */
  missGlobal?: number;
  /** [trials, hits] per motif behind `missRates`, for the report. */
  missCounts?: [number, number][];
};

export type FitOptions = {
  lam?: Partial<Lambdas>;
  /** Motif lambdas to choose between by game-grouped CV. Two or more values turn tuning on. */
  tuneMotif?: number[];
  folds?: number;
  maxIter?: number;
};

/** Fold assignment by game hash: no fold can ever contain a game that another fold trained on. */
export function foldsOf(dataset: Dataset, k: number): number[][] {
  const folds: number[][] = Array.from({ length: k }, () => []);
  for (let sample = 0; sample < dataset.nS; sample++) folds[dataset.gameHash[sample] % k].push(sample);
  return folds;
}

/**
 * Fit the model, optionally choosing the motif L2 strength by game-grouped k-fold CV.
 *
 * The CV is the reason the builder can say "this shrinkage was measured": training uses the oracle hero
 * line (so off-list moves teach the model) while every validation fold is scored on the *honest* view, which
 * is exactly the information a bot would have.
 */
export function fitModel(
  samples: V2Analyzed[], layout: Layout, cfg: V2FeatureConfig, opt: FitOptions = {},
): { model: Model; lam: Lambdas; cvNll?: number; cvCurve?: { lam: number; nll: number }[] } {
  const dataset = buildDataset(samples, layout, cfg, true);
  const bounds = modelBounds(layout, countNegOutMpv(samples));
  let lam: Lambdas = { ...DEFAULT_LAM, ...opt.lam };
  let cvNll: number | undefined;
  let cvCurve: { lam: number; nll: number }[] | undefined;
  const usesMotif = cfg.motifA || cfg.motifB;
  if (usesMotif && opt.tuneMotif && opt.tuneMotif.length > 1) {
    const honest = buildDataset(samples, layout, cfg, false);
    const k = opt.folds ?? 3;
    const folds = foldsOf(dataset, k);
    let bestValue = Infinity;
    cvCurve = [];
    for (const motifLambdas of opt.tuneMotif) {
      const lamVector = lambdaVector(layout, { ...lam, motif: motifLambdas });
      let total = 0;
      let count = 0;
      for (let fold = 0; fold < k; fold++) {
        const trainIndices = folds.flatMap((indices, index) => (index === fold ? [] : indices));
        const train = takeSamples(dataset, trainIndices);
        const test = takeSamples(honest, folds[fold]);
        const weight = trainLogit(train, lamVector, 60, undefined, bounds);
        const result = evaluateModel(test, weight);
        total += result.nll * test.nS;
        count += test.nS;
      }
      const value = total / Math.max(1, count);
      cvCurve.push({ lam: motifLambdas, nll: value });
      if (value < bestValue) {
        bestValue = value;
        lam = { ...lam, motif: motifLambdas };
      }
    }
    cvNll = bestValue;
  }
  const weight = trainLogit(dataset, lambdaVector(layout, lam), opt.maxIter ?? 150, undefined, bounds);
  return { model: { version: 1, cfg, w: Array.from(weight), lam, nTrain: dataset.nS, names: [] }, lam, cvNll, cvCurve };
}

/** Honest held-out evaluation: excludes oracle-only hero lines that a bot could not see. */
export function evalOnSamples(model: Model, samples: V2Analyzed[], layout: Layout): EvalResult {
  return evaluateModel(buildDataset(samples, layout, model.cfg, false), Float64Array.from(model.w));
}

/** Score candidate moves with a trained model (used by the bot and the builder's check). */
export function rankCandidates(
  model: Pick<Model, 'cfg' | 'w'>, root: RootCtx, cands: V2Cand[], layout: Layout,
): { probs: number[]; best: number } {
  const rows = buildRows(root, cands, layout, model.cfg);
  const weight = model.w;
  const scores: number[] = [];
  for (let row = 0; row < cands.length; row++) {
    let score = 0;
    // A model may be shorter than the current layout (older vocabulary): missing columns contribute 0.
    for (let entry = rows.ptr[row]; entry < rows.ptr[row + 1]; entry++) score += rows.vals[entry] * (weight[rows.cols[entry]] ?? 0);
    scores.push(score);
  }
  const max = Math.max(...scores);
  const exponentials = scores.map((score) => Math.exp(score - max));
  const total = exponentials.reduce((sum, value) => sum + value, 0);
  const probs = exponentials.map((value) => value / total);
  let best = 0;
  probs.forEach((value, index) => {
    if (value > probs[best]) best = index;
  });
  return { probs, best };
}

export function wilson(hits: number, n: number, z = 1.96): [number, number] {
  if (!n) return [0, 0];
  const p = hits / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [(c - m) / d, (c + m) / d];
}

/**
 * Game-grouped k-fold cross-validated agreement. Trains with the oracle hero line and evaluates honestly,
 * so the number is comparable to what the bot will actually face.
 */
export function crossValidate(
  samples: V2Analyzed[], layout: Layout, cfg: V2FeatureConfig, lam: Lambdas, k = 5,
): { acc: number; hits: number; n: number; nll: number; sfAcc: number } {
  const trainSet = buildDataset(samples, layout, cfg, true);
  const testSet = buildDataset(samples, layout, cfg, false);
  const folds = foldsOf(trainSet, k);
  const lamVector = lambdaVector(layout, lam);
  const bounds = modelBounds(layout, countNegOutMpv(samples));
  let hits = 0;
  let n = 0;
  let nll = 0;
  let counted = 0;
  let sfHits = 0;
  for (let fold = 0; fold < k; fold++) {
    const train = takeSamples(trainSet, folds.flatMap((indices, index) => (index === fold ? [] : indices)));
    const test = takeSamples(testSet, folds[fold]);
    const weight = trainLogit(train, lamVector, 100, undefined, bounds);
    const result = evaluateModel(test, weight);
    hits += result.hits;
    n += result.n;
    nll += result.nll * test.nS;
    counted += test.nS;
    for (const sample of folds[fold]) if (testSet.heroIdx[sample] === 0) sfHits += 1;
  }
  return { acc: hits / Math.max(1, n), hits, n, nll: nll / Math.max(1, counted), sfAcc: sfHits / Math.max(1, n) };
}

/**
 * Count negative out-of-MultiPV candidates: `rank === 0` moves the player did *not* play. A dataset built
 * without off-list hero moves has none, and then the out-of-MultiPV weight must be pinned to a prior.
 */
export function countNegOutMpv(samples: V2Analyzed[]): number {
  let negative = 0;
  for (const raw of samples) {
    const sample = withHeroLine(raw);
    for (let index = 0; index < sample.cands.length; index++) {
      if (sample.cands[index].rank === 0 && index !== sample.heroIdx) negative += 1;
    }
  }
  return negative;
}

/**
 * Domain bounds that stop the model from learning nonsense — and from leaking the answer:
 *  - losing more eval / win% / shallow-depth eval, or a slower mate, can never *reward* a move (w ≤ 0);
 *  - falling outside MultiPV 10 can never earn a bonus over rank 6-10 (w ≤ 0);
 *  - with no negative out-of-MultiPV moves to learn from, that weight is fixed to a conservative prior so
 *    an off-list hero line cannot teach the model its own identity.
 * All personality weights (motifs, move types, phase slopes, ranks) stay unconstrained.
 */
export function modelBounds(layout: Layout, negativeOutMpv: number): Bounds {
  const lb = new Float64Array(layout.F).fill(-Infinity);
  const ub = new Float64Array(layout.F).fill(Infinity);
  // sf[5] log eval loss, sf[6] eval loss cp/100, sf[7] win-prob loss
  ub[layout.offSf + 5] = 0;
  ub[layout.offSf + 6] = 0;
  ub[layout.offSf + 7] = 0;
  // Shallow-depth loss columns: a bigger loss at depth d cannot reward a move.
  for (let index = 0; index < TRAJ_DEPTHS.length; index++) ub[layout.offSf + N_SF_BASE + 3 * index + 2] = 0;
  // Mate progress: a slower mate cannot reward a move.
  ub[layout.offProgress] = 0;
  if (negativeOutMpv < 20) {
    lb[layout.offOutMpv] = LEGACY_OUTMPV_PENALTY;
    ub[layout.offOutMpv] = LEGACY_OUTMPV_PENALTY;
  } else {
    ub[layout.offOutMpv] = 0;
  }
  return { lb, ub };
}
