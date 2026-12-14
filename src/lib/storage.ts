import { openDB, type DBSchema } from 'idb';
import { normalizeV2Model } from './modelV2/persisted';
import { MOTIFS } from './motifs';
import { QUALITY_BANDS } from './playerQuality';
import { inspectBook } from './polyglot';
import { DEFAULT_TUNING, MAX_MATERIAL_PLY, MAX_TACTICAL_DEPTH, type BookRecord, type BotProfile, type BotTuning, type QualityBand, type QualityProfile, type TournamentState, type UserProfile } from './types';
import { normalizeUser, rateFullGame } from './identity';
import { mergeHistory, type History } from './lichessStats';

interface StudioDB extends DBSchema {
  bots: { key: string; value: BotProfile };
  books: { key: string; value: BookRecord };
  meta: { key: string; value: { key: string; value: string } };
  tournaments: { key: string; value: { id: string; data: TournamentState } };
  handles: { key: string; value: { key: string; handle: BackupHandle } };
}

const database = () => openDB<StudioDB>('motif-chess-studio', 3, {
  upgrade(db, oldVersion) {
    if (oldVersion < 1) {
      db.createObjectStore('bots', { keyPath: 'id' });
      db.createObjectStore('books', { keyPath: 'id' });
      db.createObjectStore('meta', { keyPath: 'key' });
    }
    if (oldVersion < 2) db.createObjectStore('tournaments', { keyPath: 'id' });
    if (oldVersion < 3) db.createObjectStore('handles', { keyPath: 'key' });
  },
});

export async function saveTournament(data: TournamentState) {
  const db = await database();
  await db.put('tournaments', { id: 'latest', data });
}
export async function loadTournament(): Promise<TournamentState | null> {
  const db = await database();
  return (await db.get('tournaments', 'latest'))?.data ?? null;
}
export async function clearTournament() {
  const db = await database();
  await db.delete('tournaments', 'latest');
}

/** Autosave target: a File System Access handle, kept in IndexedDB (handles are structured-cloneable). */
const backupChannel = typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined'
  ? new BroadcastChannel('motif-backup') : null;

export function watchBackup(refresh: () => void) {
  backupChannel?.addEventListener('message', refresh);
  return () => backupChannel?.removeEventListener('message', refresh);
}

export async function withBackupLock(task: () => Promise<void>) {
  if (navigator.locks) await navigator.locks.request('motif-autosave', task);
  else await task();
}

export async function saveBackupHandle(handle: BackupHandle) {
  const db = await database();
  await db.put('handles', { key: 'backup', handle });
  backupChannel?.postMessage('changed');
}
export async function loadBackupHandle() {
  const db = await database();
  return (await db.get('handles', 'backup'))?.handle ?? null;
}
export async function clearBackupHandle() {
  const db = await database();
  await db.delete('handles', 'backup');
  backupChannel?.postMessage('changed');
}

const profileChannel = typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined'
  ? new BroadcastChannel('motif-profile') : null;

export function watchProfile(refresh: () => void) {
  profileChannel?.addEventListener('message', refresh);
  return () => profileChannel?.removeEventListener('message', refresh);
}

function readProfile(raw?: string) {
  return normalizeUser(raw ? JSON.parse(raw) : null);
}

// IndexedDB serializes read/write transactions on these stores across tabs.
// Always apply the specific change to the latest profile, never a stale React snapshot.
export async function updateProfile(change: (user: UserProfile) => UserProfile) {
  const db = await database();
  const tx = db.transaction('meta', 'readwrite');
  const user = change(readProfile((await tx.store.get('user'))?.value));
  await Promise.all([tx.store.put({ key: 'user', value: JSON.stringify(user) }), tx.done]);
  profileChannel?.postMessage('changed');
  return user;
}

export function saveHistory(history: History) {
  return updateProfile(user => {
    const all = user.lichessStats ?? [];
    const current = all.find(h => h.account === history.account);
    const merged = mergeHistory(current, history);
    return { ...user, lichessStats: [merged, ...all.filter(h => h.account !== history.account)] };
  });
}

export async function recordHumanGame(botId: string, score: number) {
  const db = await database();
  const tx = db.transaction(['meta', 'bots'], 'readwrite');
  const meta = tx.objectStore('meta');
  const bots = tx.objectStore('bots');
  const user = readProfile((await meta.get('user'))?.value);
  const bot = await bots.get(botId);
  if (!bot) throw new Error('This opponent is no longer in the library.');
  const rated = rateFullGame(user, normalizeBot(bot), score);
  await Promise.all([bots.put(rated.bot), meta.put({ key: 'user', value: JSON.stringify(rated.user) }), tx.done]);
  profileChannel?.postMessage('changed');
  return { ...rated, before: user.rating, opponentBefore: bot.rating };
}
export async function loadUser(): Promise<UserProfile> {
  const db = await database();
  const raw = (await db.get('meta', 'user'))?.value;
  return readProfile(raw);
}

// `-?` keeps optional tuning fields out of the union: their `?` modifier would otherwise leak `undefined`
// into the key type the quality/breadth clamps iterate over.
type NumericTuningKey = { [K in keyof BotTuning]-?: BotTuning[K] extends number ? K : never }[keyof BotTuning];

export function normalizeBot(bot: BotProfile): BotProfile {
  const tuning = { ...DEFAULT_TUNING, ...bot.tuning };
  // A profile saved before the tactical-engine switch existed keeps option A: loading an old bot must
  // never silently change how it plays. New bots (built from DEFAULT_TUNING) start on B.
  const savedEngine = (bot.tuning as Partial<BotTuning> | undefined)?.tacticalEngine;
  tuning.tacticalEngine = savedEngine === 'B' ? 'B' : 'A';
  tuning.sfPreference = Number.isFinite(tuning.sfPreference) ? Math.min(100, Math.max(0, tuning.sfPreference)) : DEFAULT_TUNING.sfPreference;
  tuning.attackAwareness = Number.isFinite(tuning.attackAwareness) ? Math.min(100, Math.max(0, tuning.attackAwareness)) : DEFAULT_TUNING.attackAwareness;
  // Option B's gate searches one ply deeper than option A by design, so the clamp follows the engine.
  const depthCeiling = tuning.tacticalEngine === 'B' ? MAX_MATERIAL_PLY : MAX_TACTICAL_DEPTH;
  tuning.tacticalDepth = Number.isFinite(tuning.tacticalDepth) ? Math.min(depthCeiling, Math.max(1, Math.round(tuning.tacticalDepth))) : DEFAULT_TUNING.tacticalDepth;
  // MAX THINK is a pacing cap, not a search budget; 20 minutes is the default ("let the clock decide").
  tuning.maxThinkSeconds = Number.isFinite(tuning.maxThinkSeconds) ? Math.min(3600, Math.max(1, tuning.maxThinkSeconds)) : DEFAULT_TUNING.maxThinkSeconds;
  const qualityKeys: NumericTuningKey[] = ['qualityFidelity', 'qualityShift', 'blunderFidelity'];
  for (const key of qualityKeys) {
    const value = tuning[key];
    tuning[key] = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : DEFAULT_TUNING[key];
  }
  const curve: NumericTuningKey[] = ['breadthEarly', 'breadthMidEarly', 'breadthMidLate', 'breadthLate'];
  // One flat breadth (the pre-curve setting) becomes a flat search-ply curve; it no longer varies by game phase.
  const legacyBreadth = Number.isFinite(tuning.tacticalBreadth) ? Math.min(100, Math.max(0, tuning.tacticalBreadth)) : DEFAULT_TUNING.tacticalBreadth;
  for (const key of curve) {
    const value = tuning[key];
    tuning[key] = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : legacyBreadth;
  }
  tuning.tacticalBreadth = Math.round(curve.reduce((sum, key) => sum + tuning[key], 0) / curve.length);
  const quality = normalizeQuality(bot.quality);
  // A v2 bot is only its frozen model, so the flag and a *validated* model must both be present; anything
  // else keeps the legacy policy rather than pretending to have a model.
  const modelV2 = normalizeV2Model(bot.modelV2);
  const clamp100 = (value: number | undefined, fallback = 0) =>
    Number.isFinite(value as number) ? Math.min(100, Math.max(0, value as number)) : fallback;
  if (bot.tuning?.policy === 'v2' && modelV2) {
    tuning.policy = 'v2';
    // An unset slider takes the measured value, so a freshly loaded model plays its own gate.
    tuning.modelFloor = clamp100(tuning.modelFloor, modelV2.calibration.floor);
    tuning.modelLeak = clamp100(tuning.modelLeak, modelV2.calibration.leak * 100);
    tuning.modelBlunderLevel = clamp100(tuning.modelBlunderLevel, (modelV2.calibration.blunderLevel ?? 0) * 50);
    tuning.modelRepeatPenalty = clamp100(tuning.modelRepeatPenalty, 20);
    // The material gate has no measured value to fall back on: a profile saved before it existed keeps it off,
    // and its bands take the documented defaults rather than 0 (which would silently disable the gate).
    tuning.modelMaterialFloor = clamp100(tuning.modelMaterialFloor, 0);
    tuning.modelMaterialGate4 = clamp100(tuning.modelMaterialGate4, DEFAULT_TUNING.modelMaterialGate4);
    tuning.modelMaterialGate8 = clamp100(tuning.modelMaterialGate8, DEFAULT_TUNING.modelMaterialGate8);
    tuning.modelMaterialGate12 = clamp100(tuning.modelMaterialGate12, DEFAULT_TUNING.modelMaterialGate12);
    // Win conversion is a policy change, not a bug fix, so its default is OFF (0 % seen): a profile saved before
    // these fields existed plays exactly as it did. A *new* bot fills them from `NEW_V2_WIN_SEEN` (100 / 95 / 90).
    tuning.modelWinSeen4 = clamp100(tuning.modelWinSeen4, 0);
    tuning.modelWinSeen8 = clamp100(tuning.modelWinSeen8, 0);
    tuning.modelWinSeen12 = clamp100(tuning.modelWinSeen12, 0);
  } else {
    delete tuning.policy;
    delete tuning.modelFloor;
    delete tuning.modelLeak;
    delete tuning.modelBlunderLevel;
    delete tuning.modelRepeatPenalty;
    delete tuning.modelMaterialFloor;
    delete tuning.modelMaterialGate4;
    delete tuning.modelMaterialGate8;
    delete tuning.modelMaterialGate12;
    delete tuning.modelWinSeen4;
    delete tuning.modelWinSeen8;
    delete tuning.modelWinSeen12;
  }
  return { ...bot, rating: bot.rating ?? 1500, games_played: bot.games_played ?? 0, tuning, quality, modelV2 };
}

/**
 * A measured quality profile outlives the code that produced it, so it is validated on load: bands must
 * be finite and non-negative, and the shares are re-normalized rather than trusted.
 */
export function normalizeQuality(input: QualityProfile | undefined): QualityProfile | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const numbers = (source: unknown): Record<QualityBand, number> | null => {
    if (!source || typeof source !== 'object') return null;
    const out = {} as Record<QualityBand, number>;
    for (const band of QUALITY_BANDS) {
      const value = (source as Record<string, unknown>)[band];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
      out[band] = value;
    }
    return out;
  };
  const shares = numbers(input.shares);
  const counts = numbers(input.counts) ?? { top: 0, within5: 0, within10: 0, within15: 0, blunder: 0 };
  if (!shares) return undefined;
  const total = QUALITY_BANDS.reduce((sum, band) => sum + shares[band], 0);
  if (!(total > 0)) return undefined;
  for (const band of QUALITY_BANDS) shares[band] /= total;
  const rankLoss = Array.isArray(input.rankLoss)
    ? input.rankLoss.filter((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0).slice(0, 24)
    : [];
  const phases = { opening: shares, middlegame: shares, endgame: shares } as QualityProfile['byPhase'];
  for (const phase of ['opening', 'middlegame', 'endgame'] as const) {
    const parsed = numbers(input.byPhase?.[phase]);
    if (parsed) {
      const phaseTotal = QUALITY_BANDS.reduce((sum, band) => sum + parsed[band], 0);
      if (phaseTotal > 0) { for (const band of QUALITY_BANDS) parsed[band] /= phaseTotal; phases[phase] = parsed; }
    }
  }
  return {
    ranAt: typeof input.ranAt === 'string' ? input.ranAt : new Date(0).toISOString(),
    depth: Number.isFinite(input.depth) ? input.depth : 0,
    lines: Number.isFinite(input.lines) ? input.lines : 0,
    positions: Number.isFinite(input.positions) ? Math.max(0, input.positions) : 0,
    counts,
    shares,
    meanLoss: Number.isFinite(input.meanLoss) ? Math.max(0, input.meanLoss) : 0,
    exactTop: Number.isFinite(input.exactTop) ? Math.min(1, Math.max(0, input.exactTop)) : 0,
    outsideLines: Number.isFinite(input.outsideLines) ? Math.min(1, Math.max(0, input.outsideLines)) : 0,
    rankLoss,
    outsideLoss: Number.isFinite(input.outsideLoss) ? Math.max(0, input.outsideLoss) : 25,
    byPhase: phases,
  };
}


export async function loadWorkspace() {
  const db = await database();
  const tx = db.transaction(['bots', 'books', 'meta']);
  const [bots, books, initialized, profile] = await Promise.all([
    tx.objectStore('bots').getAll(), tx.objectStore('books').getAll(),
    tx.objectStore('meta').get('initialized'), tx.objectStore('meta').get('user'),
  ]);
  return {
    bots: bots.map(normalizeBot), books, initialized: !!initialized, user: readProfile(profile?.value),
  };
}

export async function saveBot(bot: BotProfile) {
  const db = await database();
  await db.put('bots', bot);
}

export async function removeBot(id: string) {
  const db = await database();
  await db.delete('bots', id);
}

export async function saveBook(book: BookRecord) {
  const db = await database();
  await db.put('books', book);
}

export async function removeBook(id: string) {
  const db = await database();
  await db.delete('books', id);
}

export async function replaceWorkspace(bots: BotProfile[], books: BookRecord[], user: UserProfile | null, mode: 'replace' | 'seed' = 'replace') {
  const db = await database();
  const tx = db.transaction(['bots', 'books', 'meta'], 'readwrite');
  try {
    // Another tab can finish setup or restore a backup while defaults download.
    if (mode === 'seed' && await tx.objectStore('meta').get('initialized')) {
      await tx.done;
      return false;
    }
    await Promise.all([tx.objectStore('bots').clear(), tx.objectStore('books').clear()]);
    for (const bot of bots) await tx.objectStore('bots').put(bot);
    for (const book of books) await tx.objectStore('books').put(book);
    if (user) await tx.objectStore('meta').put({ key: 'user', value: JSON.stringify(user) });
    await tx.objectStore('meta').put({ key: 'initialized', value: 'true' });
    await tx.done;
    if (user) profileChannel?.postMessage('changed');
    return true;
  } catch (error) {
    try { tx.abort(); } catch { /* already aborted */ }
    await tx.done.catch(() => {});
    throw error;
  }
}

function base64FromBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunks: string[] = [];
  for (let index = 0; index < bytes.length; index += 16384) {
    chunks.push(String.fromCharCode(...bytes.subarray(index, index + 16384)));
  }
  return btoa(chunks.join(''));
}

/**
 * A Polyglot `.bin` as base64 text, and back. Books are `ArrayBuffer`s, so any file that carries one (a backup, a bot
 * pack) has to encode it; both directions live here so a backup and a pack cannot drift apart in how they do it.
 */
export function encodeBookData(buffer: ArrayBuffer): string {
  return base64FromBuffer(buffer);
}

/** Throws on text that is not base64 — the caller decides whether that loses a book or the whole file. */
export function decodeBookData(text: string): ArrayBuffer {
  const binary = atob(text);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0)).buffer;
}

export function exportWorkspace(bots: BotProfile[], books: BookRecord[], user: UserProfile): string {
  return JSON.stringify({
    format: 'motif-chess-studio', version: 2, exportedAt: new Date().toISOString(),
    user: normalizeUser(user),
    bots,
    books: books.map(({ data, ...book }) => ({ ...book, data: base64FromBuffer(data) })),
  }, null, 2);
}

export function importWorkspace(raw: string): { bots: BotProfile[]; books: BookRecord[]; user: UserProfile | null } {
  const backup = JSON.parse(raw);
  if (backup?.format !== 'motif-chess-studio' || ![1, 2].includes(backup.version) || !Array.isArray(backup.bots) || !Array.isArray(backup.books)) {
    throw new Error('This is not a supported Motif Studio backup.');
  }
  const books: BookRecord[] = backup.books.map((item: Record<string, unknown>) => {
    if (typeof item.data !== 'string' || typeof item.id !== 'string' || typeof item.name !== 'string') throw new Error('Invalid book in backup.');
    const data = decodeBookData(item.data);
    const details = inspectBook(data);
    return { ...item, ...details, data } as BookRecord;
  });
  const bots = (backup.bots as BotProfile[]).map(normalizeBot);
  if (bots.some((bot) => !bot.id || !bot.name || !bot.tuning || !bot.motifWeights)) throw new Error('Invalid bot profile in backup.');
  return { bots, books, user: backup.user ? normalizeUser(backup.user) : null };
}

/**
 * The library a browser starts with (`public/defaults/workspace.json`).
 *
 * The shipped seed is an ordinary version-2 backup, so it can be produced with **Data & storage → Download
 * backup** and is validated by the very same `importWorkspace` path (every tuning field migrated, every v2 model
 * re-validated, every Polyglot book inspected). The player profile stored in the file is deliberately *not*
 * returned: a fresh install always starts on `DEFAULT_USER`, never on the rating of whoever exported the file.
 *
 * A missing book link would ship a personality that silently plays without its repertoire, so it throws instead
 * and the caller falls back to the classic starter set.
 */
export function defaultWorkspaceFromJson(raw: string): { bots: BotProfile[]; books: BookRecord[] } {
  const { bots, books } = importWorkspace(raw);
  if (!bots.length) throw new Error('The default library has no bots.');
  const bookIds = new Set(books.map((book) => book.id));
  const dangling = bots.filter((bot) => bot.bookId && !bookIds.has(bot.bookId));
  if (dangling.length) throw new Error(`The default library has no book for ${dangling[0].name}.`);
  return { bots, books };
}

export function starterBots(bookId: string): BotProfile[] {
  const now = new Date().toISOString();
  const weights = () => Object.fromEntries(MOTIFS.map((motif) => [motif.id, 0]));
  const make = (name: string, description: string, tuned: Partial<BotProfile['tuning']>, favored: Record<string, number>): BotProfile => ({
    id: crypto.randomUUID(), name, description, createdAt: now, updatedAt: now,
    source: 'Studio original', gamesAnalyzed: 0, samplesAnalyzed: 0,
    motifWeights: { ...weights(), ...favored }, motifStats: {}, bookId,
    tuning: { ...DEFAULT_TUNING, ...tuned }, rating: 1500, games_played: 0,
  });
  return [
    make('The Positionalist', 'Quiet pressure. Patient development. Never in a hurry.',
      { pace: 62, depth: 11, candidateFilter: 72, randomness: 22, blunderGuard: 76, tacticalDepth: 3, tacticalBreadth: 74, breadthEarly: 74, breadthMidEarly: 74, breadthMidLate: 72, breadthLate: 68, attackAwareness: 58, sfPreference: 62, defensiveAwareness: 80 },
      { development_lead: 1.1, minor_piece_development: 0.7, stm_castled_with_pawn_shield: 1.1, king_pawn_shield_intact: 0.8, stm_fewer_pawn_islands: 1.1, connected_rooks: 0.9, rook_on_open_file: 0.7 }),
    make('The Attacker', 'Leans into initiative and an exposed king.',
      { pace: 52, depth: 9, candidateFilter: 46, randomness: 52, blunderGuard: 62, tacticalDepth: 4, tacticalBreadth: 78, breadthEarly: 78, breadthMidEarly: 80, breadthMidLate: 72, breadthLate: 55, attackAwareness: 86, sfPreference: 40, defensiveAwareness: 58 },
      { opponent_king_exposure: 1.5, central_advanced_pawn: 1.2, advanced_pawn_chain_advantage: 0.9, knight_on_outpost: 0.8, development_lead: 0.7 }),
    make('The Improviser', 'Offbeat plans, quick hands, surprising turns.',
      { pace: 29, depth: 6, candidateFilter: 12, randomness: 82, maxThinkSeconds: 8, blunderGuard: 46, tacticalDepth: 2, tacticalBreadth: 44, breadthEarly: 44, breadthMidEarly: 42, breadthMidLate: 36, breadthLate: 28, attackAwareness: 42, sfPreference: 25, defensiveAwareness: 46 },
      { knight_on_outpost: 1.2, central_advanced_pawn: 1.1, passed_pawn_protected: 0.8, opponent_king_exposure: 0.7 }),
  ];
}
/** A File System Access handle for the linked backup file (Chromium only). */
export type BackupHandle = {
  name: string;
  isSameEntry: (other: BackupHandle) => Promise<boolean>;
  queryPermission?: (options: { mode: 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (options: { mode: 'readwrite' }) => Promise<PermissionState>;
  getFile?: () => Promise<File>;
  createWritable: () => Promise<{ write: (data: string) => Promise<void>; close: () => Promise<void> }>;
};
export async function writeBackupHandle(handle: BackupHandle, text: string): Promise<boolean> {
  if ((await handle.queryPermission?.({ mode: 'readwrite' })) !== 'granted') return false;
  const writable = await handle.createWritable();
  await writable.write(text);
  await writable.close();
  return true;
}
