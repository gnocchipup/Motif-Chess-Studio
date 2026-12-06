/**
 * The shareable v2 bot file: the fitted model **plus** the policy that plays it.
 *
 * The model on its own (`version / cfg / motifIds / w / lam / depth / …`) is the fitted artifact, and for a while the
 * builder's download wrote exactly that. It is *not* a bot: the gate sliders (win floor, leak, motif blindness, the
 * material floor and its three bands, the win-sight bands), the move randomness and the identity all live on
 * `BotProfile.tuning`. So a shared model played differently for whoever loaded it — every one of those fields fell back
 * to a default (the fitted calibration, or 0 = off), which is how a bot that gates a move in its owner's builder played
 * it in someone else's game. Reported twice on 2026-12-06 (`39...Ra8`, `33...Rxb2`) as "the inspector says X, the game
 * played Y", and the second diagnosis ended in exactly this gap: "saving the json" cannot save a setting the json does
 * not hold.
 *
 * The shared file keeps the model at the **top level** (nothing is nested) and adds one `bot` block beside it, so
 * - an older reader — a probe, a script, a previous build — still sees a valid `V2Model`, and
 * - a bot shared today restores the exact policy it was tuned with.
 *
 * The opening book is deliberately **not** included: a Polyglot `.bin` is a separate, much larger artifact, and a bot
 * without one says so in the builder ("No opening book: every move comes from the model").
 */
import { normalizeV2Model, type V2Model } from './persisted';
import { DEFAULT_TUNING, type BotTuning } from '../types';

/** Marker inside `bot`, so a file that is *not* ours is refused rather than half-read. */
export const SHARED_BOT_FORMAT = 'motif-chess-studio/v2-bot';
/** 1 — model + identity + the gate/randomness sliders. */
export const SHARED_BOT_VERSION = 1;

/** The play policy a shared file carries, in the bot's own units (0-100 sliders, like the builder's). */
export type SharedTuning = {
  policy: 'v2';
  randomness: number;
  modelFloor: number;
  modelLeak: number;
  modelBlunderLevel: number;
  modelRepeatPenalty: number;
  modelMaterialFloor: number;
  modelMaterialGate4: number;
  modelMaterialGate8: number;
  modelMaterialGate12: number;
  modelWinSeen4: number;
  modelWinSeen8: number;
  modelWinSeen12: number;
};

/** The keys an import may take from a file. Anything else is ignored, so a hand-edited file cannot inject tuning. */
const SHARED_TUNING_KEYS = [
  'randomness',
  'modelFloor', 'modelLeak', 'modelBlunderLevel', 'modelRepeatPenalty',
  'modelMaterialFloor', 'modelMaterialGate4', 'modelMaterialGate8', 'modelMaterialGate12',
  'modelWinSeen4', 'modelWinSeen8', 'modelWinSeen12',
] as const;

export type SharedBotMeta = {
  format: typeof SHARED_BOT_FORMAT;
  version: number;
  name: string;
  description: string;
  tuning: SharedTuning;
};

export type SharedBotFile = V2Model & { bot: SharedBotMeta };

const clamp100 = (value: number | undefined, fallback: number) =>
  Number.isFinite(value as number) ? Math.min(100, Math.max(0, value as number)) : fallback;

/**
 * The sliders a bot actually plays with, resolved the way `normalizeBot` resolves them: an unset slider takes the
 * model's own measured value (so a model fitted by an older build still exports a coherent policy), and the material
 * tier keeps its documented 0 / 100 / 80 / 60 defaults.
 */
export function sharedTuningOf(tuning: BotTuning, model: V2Model): SharedTuning {
  const calibration = model.calibration;
  return {
    policy: 'v2',
    randomness: clamp100(tuning.randomness, DEFAULT_TUNING.randomness),
    modelFloor: clamp100(tuning.modelFloor, calibration.floor),
    modelLeak: clamp100(tuning.modelLeak, calibration.leak * 100),
    modelBlunderLevel: clamp100(tuning.modelBlunderLevel, (calibration.blunderLevel ?? 0) * 50),
    modelRepeatPenalty: clamp100(tuning.modelRepeatPenalty, 20),
    modelMaterialFloor: clamp100(tuning.modelMaterialFloor, 0),
    // The documented band defaults (0 would silently disable the gate, which is the material floor's job).
    modelMaterialGate4: clamp100(tuning.modelMaterialGate4, 100),
    modelMaterialGate8: clamp100(tuning.modelMaterialGate8, 80),
    modelMaterialGate12: clamp100(tuning.modelMaterialGate12, 60),
    modelWinSeen4: clamp100(tuning.modelWinSeen4, 0),
    modelWinSeen8: clamp100(tuning.modelWinSeen8, 0),
    modelWinSeen12: clamp100(tuning.modelWinSeen12, 0),
  };
}

/** The file the builder writes: the model's own fields untouched, one `bot` block beside them. */
export function sharedBotFile(
  model: V2Model,
  bot: { name: string; description: string; tuning: BotTuning },
): SharedBotFile {
  return {
    ...model,
    bot: {
      format: SHARED_BOT_FORMAT,
      version: SHARED_BOT_VERSION,
      name: bot.name.trim().slice(0, 50),
      description: bot.description.trim().slice(0, 110),
      tuning: sharedTuningOf(bot.tuning, model),
    },
  };
}

export type SharedBotRead = {
  model: V2Model;
  /** Absent for a bare model export (the files this project wrote before sharing existed). */
  bot?: { name?: string; description?: string; version: number; tuning: Partial<Omit<SharedTuning, 'policy'>> };
};

/**
 * Read a shared bot file, or a bare model file.
 *
 * Throws with a sentence that can go straight into a toast: "not a v2 model", "written by a newer version", "not a
 * Motif Chess Studio file". The gate keys are clamped here and again by `normalizeBot` on save, so a hand-edited 250 or
 * a negative leak cannot survive.
 */
export function readSharedBotFile(input: unknown): SharedBotRead {
  const model = normalizeV2Model(input);
  if (!model) throw new Error('That file is not a Motif Chess Studio v2 model.');
  const raw = (input as { bot?: unknown }).bot;
  if (!raw || typeof raw !== 'object') return { model };
  const meta = raw as { format?: unknown; version?: unknown; name?: unknown; description?: unknown; tuning?: unknown };
  if (typeof meta.format === 'string' && meta.format !== SHARED_BOT_FORMAT) {
    throw new Error(`That file says it is "${meta.format}", not a shared v2 bot.`);
  }
  const version = Number.isFinite(meta.version as number) ? Math.max(1, Math.round(meta.version as number)) : 1;
  if (version > SHARED_BOT_VERSION) {
    throw new Error(`That bot was shared by a newer build (file version ${version}). Update the app, then import it.`);
  }
  const source = (meta.tuning && typeof meta.tuning === 'object' ? meta.tuning : {}) as Record<string, unknown>;
  const tuning: Partial<Omit<SharedTuning, 'policy'>> = {};
  for (const key of SHARED_TUNING_KEYS) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value)) tuning[key] = clamp100(value, 0);
  }
  return {
    model,
    bot: {
      ...(typeof meta.name === 'string' && meta.name.trim() ? { name: meta.name.trim().slice(0, 50) } : {}),
      ...(typeof meta.description === 'string' ? { description: meta.description.trim().slice(0, 110) } : {}),
      version,
      tuning,
    },
  };
}

