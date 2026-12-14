/**
 * Game Story: turns a whole game into chapters.
 *
 * 1. Frames   - BinProp motifs are evaluated after every ply, from the viewpoint of the side that just
 *               moved (so both colors get their own motif profile).
 * 2. Threads  - a motif that stays active across several of a side's consecutive moves is a thread
 *               (short gaps are tolerated so flickering motifs do not shatter a thread).
 * 3. Themes   - threads of the same side that overlap in time and describe the same squares/family are
 *               merged, because many BinProp properties describe one and the same event.
 * 4. Chapters - the game is cut where the set of live themes changes the most (a new idea emerging
 *               while old ones fade), and straight after big evaluation swings.
 *
 * Everything here is deterministic; no engine or LLM is needed to build the structure. Eval data from
 * the analysis, when present, only adds drama (turning points) and the evaluation arc of each chapter.
 */
import { MOTIF_BASIS, trajectory } from './motifs';
import type { Color, Family } from './types';
import type { StoryInput, StoryMove } from './storyAdapter';

/* ------------------------------------------------------------------ types */

export interface StoryOptions {
  /** Plies simulated from each frame so look-ahead predicates have a trajectory. Only state 0 is sampled. */
  window: number;
  /** How many of a side's own moves a thread may skip and still count as continuous. */
  gapTolerance: number;
  /** Active samples (own moves) a thread needs before it is part of the story. */
  minSamples: number;
  /** Minimum time overlap (IoU of ply spans) for two threads of one side to merge into a theme. */
  mergeOverlap: number;
  /** Plies on each side of a candidate boundary that are compared when measuring novelty. */
  noveltySpan: number;
  /** Minimum novelty (0-1) for a boundary caused by themes changing. */
  novelty: number;
  /** A chapter never ends sooner than this many plies after it starts. */
  minChapterPlies: number;
  /** A move losing at least this much Win% forces a boundary right after it. */
  swingBoundary: number;
  /** Aim for roughly one chapter per this many plies (the budget of chapters grows with the game). */
  pliesPerChapter: number;
  /** Hard cap on the number of chapters. */
  maxChapters: number;
}

export type StoryDetail = 'fewer' | 'balanced' | 'more';

export const STORY_DETAIL_LABELS: Record<StoryDetail, string> = {
  fewer: 'Fewer, longer chapters',
  balanced: 'Balanced',
  more: 'More, shorter chapters',
};

export const DEFAULT_STORY_OPTIONS: StoryOptions = {
  window: 3,
  gapTolerance: 1,
  minSamples: 3,
  mergeOverlap: 0.4,
  noveltySpan: 6,
  novelty: 0.3,
  minChapterPlies: 8,
  swingBoundary: 20,
  pliesPerChapter: 14,
  maxChapters: 10,
};

export function storyOptionsFor(detail: StoryDetail): StoryOptions {
  switch (detail) {
    case 'fewer':
      return { ...DEFAULT_STORY_OPTIONS, novelty: 0.4, minChapterPlies: 10, swingBoundary: 25, pliesPerChapter: 24, maxChapters: 6 };
    case 'more':
      return {
        ...DEFAULT_STORY_OPTIONS,
        novelty: 0.2,
        minChapterPlies: 6,
        swingBoundary: 15,
        pliesPerChapter: 9,
        maxChapters: 14,
        minSamples: 2,
      };
    default:
      return DEFAULT_STORY_OPTIONS;
  }
}

/** One motif seen in one frame. */
export interface FrameHit {
  square: string;
  detail: string;
  move: string;
}

/** Motifs active right after one ply, from the viewpoint of the side that played it. */
export interface StoryFrame {
  ply: number;
  side: Color;
  hits: Record<string, FrameHit>;
}

export interface StoryThread {
  id: string;
  side: Color;
  motifId: string;
  label: string;
  family: Family;
  startPly: number;
  endPly: number;
  /** Plies (of the owner's own moves) at which the motif was active. */
  plies: number[];
  squares: string[];
  firstDetail: string;
  firstSquare: string;
  firstMove: string;
}

export interface StoryTheme {
  id: string;
  side: Color;
  label: string;
  family: Family;
  detail: string;
  square: string;
  startPly: number;
  endPly: number;
  /** Distinct plies the theme is alive at (union over members). */
  plies: number[];
  weight: number;
  members: StoryThread[];
  /** Move (SAN) with which the theme first appears. */
  firstMove: string;
}

export interface StoryMoment {
  ply: number;
  moveLabel: string;
  kind: 'turning-point' | 'emergence';
  text: string;
}

export interface StoryChapter {
  index: number;
  startPly: number;
  endPly: number;
  title: string;
  subtitle: string;
  blurb: string;
  /** Themes alive in the chapter, most prominent first. */
  themes: StoryTheme[];
  /** Themes that first appear inside this chapter. */
  emerged: StoryTheme[];
  moments: StoryMoment[];
  /** White-perspective Win% at the chapter start/end, when the game was evaluated. */
  winStart: number | null;
  winEnd: number | null;
  /** Why this chapter begins where it does. */
  startReason: 'opening' | 'new-idea' | 'turning-point';
}

export interface Story {
  headline: string;
  plyCount: number;
  chapters: StoryChapter[];
  themes: StoryTheme[];
  /** White-perspective Win% after each ply (null when the game has no engine evaluation). */
  evalSeries: Array<{ ply: number; white: number }> | null;
  options: StoryOptions;
}

/* ------------------------------------------------------------- frames */

const MOTIF_META = new Map(MOTIF_BASIS.map(p => [p.id, p]));

/** Evaluate every motif right after every ply of the game. */
export function computeFrames(analysis: StoryInput, options: StoryOptions = DEFAULT_STORY_OPTIONS, start = 0, end = analysis.moves.length): StoryFrame[] {
  const moves = analysis.moves;
  const frames: StoryFrame[] = [];
  for (let i = start; i < Math.min(end, moves.length); i++) {
    const move = moves[i];
    const line = moves.slice(i, i + options.window).map(m => m.uci);
    const traj = trajectory(move.before, line, line.length);
    const state = traj.states[0];
    const hits: Record<string, FrameHit> = {};
    if (state) {
      for (const predicate of MOTIF_BASIS) {
        const activation = predicate.test(traj, state);
        if (activation.active && activation.evidence) {
          hits[predicate.id] = {
            square: activation.evidence.square,
            detail: activation.evidence.detail,
            move: move.san,
          };
        }
      }
    }
    frames.push({ ply: move.ply, side: move.color, hits });
  }
  return frames;
}

/* ------------------------------------------------------------ threads */

export function buildThreads(frames: readonly StoryFrame[], options: StoryOptions = DEFAULT_STORY_OPTIONS): StoryThread[] {
  const threads: StoryThread[] = [];
  for (const side of ['w', 'b'] as Color[]) {
    const own = frames.filter(f => f.side === side);
    const ids = new Set<string>();
    for (const f of own) for (const id of Object.keys(f.hits)) ids.add(id);

    for (const motifId of ids) {
      const meta = MOTIF_META.get(motifId);
      if (!meta) continue;
      // Segment the side's own-move samples where the motif is active.
      let segment: number[] = [];
      const flush = () => {
        if (segment.length >= options.minSamples) {
          const hitFrames = segment.map(k => own[k]);
          const squares = [...new Set(hitFrames.map(f => f.hits[motifId].square))];
          const first = hitFrames[0];
          threads.push({
            id: `${side}:${motifId}:${first.ply}`,
            side,
            motifId,
            label: meta.label,
            family: meta.family,
            startPly: first.ply,
            endPly: hitFrames[hitFrames.length - 1].ply,
            plies: hitFrames.map(f => f.ply),
            squares,
            firstDetail: first.hits[motifId].detail,
            firstSquare: first.hits[motifId].square,
            firstMove: first.hits[motifId].move,
          });
        }
        segment = [];
      };
      for (let k = 0; k < own.length; k++) {
        if (!own[k].hits[motifId]) continue;
        const prev = segment[segment.length - 1];
        if (prev !== undefined && k - prev - 1 > options.gapTolerance) flush();
        segment.push(k);
      }
      flush();
    }
  }
  return threads.sort((a, b) => a.startPly - b.startPly || b.plies.length - a.plies.length || a.id.localeCompare(b.id));
}

/* ------------------------------------------------------------- themes */

function spanIou(a: { startPly: number; endPly: number }, b: { startPly: number; endPly: number }): number {
  const inter = Math.min(a.endPly, b.endPly) - Math.max(a.startPly, b.startPly);
  if (inter < 0) return 0;
  const union = Math.max(a.endPly, b.endPly) - Math.min(a.startPly, b.startPly);
  return union === 0 ? 1 : (inter + 1) / (union + 1);
}

/** Merge threads that describe the same event (same side, overlapping in time, same squares or near-identical span). */
export function clusterThemes(threads: readonly StoryThread[], options: StoryOptions = DEFAULT_STORY_OPTIONS): StoryTheme[] {
  const ranked = [...threads].sort(
    (a, b) => b.plies.length - a.plies.length || a.startPly - b.startPly || a.id.localeCompare(b.id)
  );
  const groups: StoryThread[][] = [];
  for (const thread of ranked) {
    const home = groups.find(group => {
      const lead = group[0];
      if (lead.side !== thread.side) return false;
      const iou = spanIou(lead, thread);
      const sharesSquare = thread.squares.some(s => lead.squares.includes(s));
      // Same squares and clearly overlapping in time: one event described twice. Same family alone is only
      // enough when the two threads are almost the same stretch of the game.
      if (sharesSquare) return iou >= options.mergeOverlap;
      return lead.family === thread.family && iou >= 0.75;
    });
    if (home) home.push(thread);
    else groups.push([thread]);
  }

  const themes: StoryTheme[] = groups.map((members, i) => {
    const lead = members[0];
    const plies = [...new Set(members.flatMap(m => m.plies))].sort((a, b) => a - b);
    const first = [...members].sort((a, b) => a.startPly - b.startPly)[0];
    return {
      id: `t${i}`,
      side: lead.side,
      label: lead.label,
      family: lead.family,
      detail: lead.firstDetail,
      square: lead.firstSquare,
      startPly: Math.min(...members.map(m => m.startPly)),
      endPly: Math.max(...members.map(m => m.endPly)),
      plies,
      weight: plies.length,
      members,
      firstMove: first.firstMove,
    };
  });
  themes.sort((a, b) => a.startPly - b.startPly || b.weight - a.weight || a.label.localeCompare(b.label));
  themes.forEach((t, i) => (t.id = `t${i}`));
  return themes;
}

/* ------------------------------------------------------------ chapters */

function liveThemes(themes: readonly StoryTheme[], from: number, to: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of themes) {
    // Square-root weights: a long-lived theme matters more than a short one, but does not drown out new ideas.
    if (t.endPly >= from && t.startPly <= to) out.set(t.id, Math.sqrt(t.weight));
  }
  return out;
}

/** 0 = the same ideas are alive on both sides of the boundary, 1 = a completely different set. */
export function noveltyAt(themes: readonly StoryTheme[], boundaryPly: number, span: number, plyCount: number): number {
  // Themes alive in the plies just before / just after the cut. A theme crossing the cut counts as continuity.
  const before = liveThemes(themes, Math.max(1, boundaryPly - span), boundaryPly - 1);
  const after = liveThemes(themes, boundaryPly, Math.min(plyCount, boundaryPly + span - 1));
  let common = 0;
  let total = 0;
  const ids = new Set([...before.keys(), ...after.keys()]);
  for (const id of ids) {
    const w = before.get(id) ?? after.get(id) ?? 0;
    total += w;
    if (before.has(id) && after.has(id)) common += w;
  }
  return total === 0 ? 0 : 1 - common / total;
}

interface BoundaryCandidate {
  /** The first ply of the new chapter. */
  ply: number;
  score: number;
  reason: 'new-idea' | 'turning-point';
}

/** Choose chapter starts: forced turning points first, then the strongest novelty peaks, with spacing. */
export function pickBoundaries(
  themes: readonly StoryTheme[],
  moves: readonly StoryMove[],
  options: StoryOptions = DEFAULT_STORY_OPTIONS
): BoundaryCandidate[] {
  const plyCount = moves.length;
  const candidates: BoundaryCandidate[] = [];

  const novelty: number[] = [];
  for (let ply = 1; ply <= plyCount; ply++) novelty[ply] = noveltyAt(themes, ply, options.noveltySpan, plyCount);
  for (let ply = 2; ply <= plyCount; ply++) {
    const n = novelty[ply];
    const isPeak = n >= (novelty[ply - 1] ?? 0) && n > (novelty[ply + 1] ?? 0);
    if (isPeak && n >= options.novelty) candidates.push({ ply, score: n, reason: 'new-idea' });
  }
  for (const m of moves) {
    if (m.grade && m.grade.winDrop >= options.swingBoundary && m.ply + 1 <= plyCount) {
      // Scores above 1 so a real swing always outranks a novelty peak.
      candidates.push({ ply: m.ply + 1, score: 1 + m.grade.winDrop / 100, reason: 'turning-point' });
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.ply - b.ply);
  const chapterBudget = Math.max(2, Math.min(options.maxChapters, Math.round(plyCount / options.pliesPerChapter)));
  const chosen: BoundaryCandidate[] = [];
  for (const c of candidates) {
    if (chosen.length >= chapterBudget - 1) break;
    if (c.ply - 1 < options.minChapterPlies || plyCount - c.ply + 1 < options.minChapterPlies) continue;
    if (chosen.some(o => Math.abs(o.ply - c.ply) < options.minChapterPlies)) continue;
    chosen.push(c);
  }
  return chosen.sort((a, b) => a.ply - b.ply);
}

/* ------------------------------------------------------------ narration */

const SIDE_NAME: Record<Color, string> = { w: 'White', b: 'Black' };
const MARK: Record<string, string> = { blunder: '??', mistake: '?', inaccuracy: '?!' };

export function moveLabel(m: Pick<StoryMove, 'moveNumber' | 'color' | 'san' | 'classification'>): string {
  const n = m.moveNumber;
  return `${n}${m.color === 'w' ? '.' : '...'}${m.san}${MARK[m.classification ?? ''] ?? ''}`;
}

function evidence(detail: string): string {
  // Preserve SAN and proper names at the start of the evidence.
  return detail ? ' (' + detail.replace(/\.$/, '') + ')' : '';
}

function weightInRange(t: StoryTheme, start: number, end: number): number {
  let n = 0;
  for (const p of t.plies) if (p >= start && p <= end) n++;
  return n;
}

function describeEval(start: number | null, end: number | null): string | null {
  if (start === null || end === null) return null;
  const d = end - start;
  const fmt = (v: number) => `${Math.round(v)}%`;
  if (Math.abs(d) < 4) return `The balance barely moves (White’s Win% stays around ${fmt(end)}).`;
  const who = d > 0 ? 'White' : 'Black';
  return `The balance shifts toward ${who}: White’s Win% goes from ${fmt(start)} to ${fmt(end)}.`;
}

function buildChapter(
  index: number,
  startPly: number,
  endPly: number,
  startReason: StoryChapter['startReason'],
  themes: readonly StoryTheme[],
  moves: readonly StoryMove[],
  previousLeadId?: string
): StoryChapter {
  // Ideas that first appear here (a little before the cut counts: the new idea is what caused the cut).
  // The very first plies of the game are just the setting, not an arrival.
  const arrivalFrom = startReason === 'opening' ? 5 : startPly - 1;
  const emerged = themes
    .filter(t => t.startPly >= arrivalFrom && t.startPly <= endPly)
    .sort((a, b) => a.startPly - b.startPly || b.weight - a.weight);
  const emergedIds = new Set(emerged.map(t => t.id));

  // Prominence: time spent in the chapter, doubled for ideas born in it, softened for last chapter's lead.
  const inside = themes
    .map(t => {
      let score = weightInRange(t, startPly, endPly);
      if (emergedIds.has(t.id)) score *= 2;
      if (t.id === previousLeadId) score *= 0.7;
      return { t, score };
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score || a.t.startPly - b.t.startPly || a.t.label.localeCompare(b.t.label));
  const ranked = inside.map(x => x.t);
  const lead = ranked[0];
  const other = lead ? ranked.find(t => t.side !== lead.side) : undefined;

  const slice = moves.filter(m => m.ply >= startPly && m.ply <= endPly);
  const first = slice[0];
  const last = slice[slice.length - 1];
  const winStart = first.grade ? (first.color === 'w' ? first.grade.winBeforeMover : 100 - first.grade.winBeforeMover) : null;
  const winEnd = last.grade?.winWhiteAfter ?? null;
  const moveNo = (ply: number) => moves[ply - 1].moveNumber;

  const moments: StoryMoment[] = [];
  const swings = slice.flatMap(m => m.grade && m.grade.winDrop >= 10 ? [{ ...m, ...m.grade }] : [])
    .sort((a, b) => b.winDrop - a.winDrop).slice(0, 2);
  for (const m of swings) {
    moments.push({
      ply: m.ply,
      moveLabel: moveLabel(m),
      kind: 'turning-point',
      text: `${SIDE_NAME[m.color]} gives up ${m.winDrop.toFixed(0)} percentage points of win probability.${m.bestSan ? ` The best move was ${m.bestSan}.` : ''}`,
    });
  }
  const leadEmerge = emerged.filter(t => t !== lead && t !== other).slice(0, 2);
  for (const t of leadEmerge) {
    const m = moves.find(x => x.ply === t.startPly);
    if (!m) continue;
    moments.push({
      ply: t.startPly,
      moveLabel: moveLabel(m),
      kind: 'emergence',
      text: `${SIDE_NAME[t.side]}: ${t.label.toLowerCase()} appears${evidence(t.detail)}.`,
    });
  }
  moments.sort((a, b) => a.ply - b.ply);
  // One entry per move and kind: two ideas arriving with the same move share a line.
  const merged: StoryMoment[] = [];
  for (const m of moments) {
    const prev = merged[merged.length - 1];
    if (prev && prev.ply === m.ply && prev.kind === m.kind) prev.text += ` ${m.text}`;
    else merged.push({ ...m });
  }

  const range = `Moves ${moveNo(startPly)}–${moveNo(endPly)}`;
  const parts: string[] = [];
  if (lead) {
    const span = `from move ${moveNo(Math.max(lead.startPly, startPly))} to ${moveNo(Math.min(lead.endPly, endPly))}`;
    parts.push(
      `${SIDE_NAME[lead.side]}’s main idea is ${lead.label.toLowerCase()}${evidence(lead.detail)}, alive ${span}.`
    );
  } else {
    parts.push('Neither side commits to a lasting plan here; the game is a quiet exchange of moves.');
  }
  if (other) {
    parts.push(
      `${SIDE_NAME[other.side]} answers with ${other.label.toLowerCase()}${evidence(other.detail)}.`
    );
  }
  const newIdea = leadEmerge[0];
  if (newIdea) {
    parts.push(
      `A new idea arrives at move ${moveNo(newIdea.startPly)}: ${SIDE_NAME[newIdea.side]}’s ${newIdea.label.toLowerCase()}.`
    );
  }
  const evalText = describeEval(winStart, winEnd);
  if (evalText) parts.push(evalText);
  if (swings[0]) parts.push(`Turning point: ${moveLabel(swings[0])}.`);

  const title = lead ? `${SIDE_NAME[lead.side]} · ${lead.label}` : 'Maneuvering';
  const subtitle = other ? `${range} · answered by ${SIDE_NAME[other.side]}’s ${other.label.toLowerCase()}` : range;

  return {
    index,
    startPly,
    endPly,
    title,
    subtitle,
    blurb: parts.join(' '),
    themes: ranked,
    emerged,
    moments: merged,
    winStart,
    winEnd,
    startReason,
  };
}

/* ---------------------------------------------------------------- story */

export function assembleStory(analysis: StoryInput, frames: readonly StoryFrame[], options: StoryOptions): Story {
  const moves = analysis.moves;
  const threads = buildThreads(frames, options);
  const themes = clusterThemes(threads, options);
  const boundaries = pickBoundaries(themes, moves, options);

  const chapters: StoryChapter[] = [];
  let start = 1;
  let reason: StoryChapter['startReason'] = 'opening';
  for (const b of boundaries) {
    chapters.push(
      buildChapter(chapters.length + 1, start, b.ply - 1, reason, themes, moves, chapters[chapters.length - 1]?.themes[0]?.id)
    );
    start = b.ply;
    reason = b.reason;
  }
  if (moves.length) {
    chapters.push(
      buildChapter(chapters.length + 1, start, moves.length, reason, themes, moves, chapters[chapters.length - 1]?.themes[0]?.id)
    );
  }

  const points = moves.flatMap(m => m.grade ? [{ ply: m.ply, white: m.grade.winWhiteAfter }] : []);
  const evalSeries = points.length ? points : null;
  const meta = analysis.meta;
  const headline = `${meta.white} vs ${meta.black}${meta.result ? ` (${meta.result})` : ''}: ${chapters.length} chapter${
    chapters.length === 1 ? '' : 's'
  }, ${themes.length} lasting idea${themes.length === 1 ? '' : 's'}.`;

  return { headline, plyCount: moves.length, chapters, themes, evalSeries, options };
}

export function buildStory(analysis: StoryInput, options: StoryOptions = DEFAULT_STORY_OPTIONS): Story {
  return assembleStory(analysis, computeFrames(analysis, options), options);
}
