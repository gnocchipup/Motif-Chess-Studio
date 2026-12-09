/**
 * The **bot pack**: every personality in the library in one JSON file.
 *
 * The single-bot file (`modelV2/share.ts`, the builder's *Share bot*) is about one bot and its play style. This is
 * the library's own file: *Save all bots* writes every bot — v2 models **and** the older motif personalities —
 * with the Elo and the game count it has settled at **and the Polyglot book it opens with**, and without the things
 * that only mean something in the browser it came from: no player profile, no ids, no timestamps.
 *
 * Books travel because a v2 bot without one has no repertoire at all: the model never learned the first `skipMoves`
 * moves, so its first answer is Stockfish's top choice rather than the player's. A shared file that dropped the book
 * shared a bot that opens like an engine (reported 2026-12-07 as "it does not know my opening"). They are base64
 * `.bin` blobs in a `books` array, the same encoding a backup uses, and a bot points at one by `book` — the key
 * *inside the file* — so two bots built from one repertoire ship one copy. On the way in a book is matched by
 * **content**: the same bytes already in the library are reused rather than saved twice, because the bytes are the
 * repertoire and the name is only a label.
 *
 * A backup (`storage.ts`, *Data & storage → Download backup*) replaces the whole library; a pack is loaded *into* it,
 * so it can be shared, merged, and loaded by several people.
 *
 * A pack is read by the same app that wrote it and nothing else, so every entry goes through `normalizeBot` on the
 * way in — the gate a profile read from IndexedDB goes through. Tuning is whitelisted (only the keys `BotTuning`
 * declares, only finite numbers), a model this build cannot validate is **refused** rather than dropped (a bot that
 * is half the one in the file is worse than a bot you were told you cannot load), and the name that comes out is the
 * name `normalizeBot` accepted. A book that cannot be read is the one thing dropped rather than fatal — it is an
 * attachment, not the bot — but `readBotPackFile` says so in `warnings` and the toast repeats it.
 *
 * Loading one merges. The conflict rules are the ones a file manager uses when files land on a folder that already
 * has them — ignore it, replace it, or keep both under a new name — and `applyBotImport` is that whole decision,
 * deliberately outside React so all three cases are testable.
 */
import { DEFAULT_RATING } from './arena';
import { botUsername } from './identity';
import { inspectBook } from './polyglot';
import { normalizeV2Model, type V2Model } from './modelV2/persisted';
import { readSharedBotFile, type SharedBotRead } from './modelV2/share';
import { decodeBookData, encodeBookData, normalizeBot } from './storage';
import { DEFAULT_TUNING, type BookRecord, type BotProfile, type BotTuning, type MotifStat } from './types';

/** Marker inside the file, so something that is *not* a pack is refused instead of half-read. */
export const BOT_PACK_FORMAT = 'motif-chess-studio/bot-pack';
/** 2 — every bot with its rating, game count, play style, model **and** the opening book it points at. 1 had no books. */
export const BOT_PACK_VERSION = 2;

/**
 * One bot as a pack carries it: the saved profile minus its `id`, its timestamps and its `bookId`.
 *
 * Those three are pointers into *this* browser (a book id names a `.bin` in this IndexedDB, the timestamps are local
 * history), so carrying them would only produce dangling links on the other side. `book` replaces the link: it is the
 * **key of a book in the same file**, which is meaningless anywhere else by design.
 */
export type BotPackEntry = Omit<BotProfile, 'id' | 'createdAt' | 'updatedAt' | 'bookId'> & {
  /** The `key` of this bot's opening book in the same file. Absent when the bot has no book. */
  book?: string;
};

/** A Polyglot book inside the file: base64 in JSON, an `ArrayBuffer` once read. */
export type BotPackBook = {
  /** Only a key *inside this file* — bots point at it, so a shared repertoire ships once. */
  key: string;
  name: string;
  source: string;
  createdAt: string;
  entryCount: number;
  positionCount: number;
  /** The `.bin` itself; the same encoding `exportWorkspace` uses for a backup. */
  data: string;
};

export type BotPackFile = {
  format: typeof BOT_PACK_FORMAT;
  version: number;
  exportedAt: string;
  bots: BotPackEntry[];
  /** Absent in a version 1 file, which carried bots only. */
  books?: BotPackBook[];
};

/**
 * Every numeric slider a bot can carry. `DEFAULT_TUNING` covers the original ones; the v2 gate fields that have no
 * documented default (`modelFloor`, `modelLeak`, …) are named here, and `policy` is never read from a file at all —
 * a bot is a v2 bot when it brought a model, and nothing else.
 */
const TUNING_KEYS = [
  ...Object.keys(DEFAULT_TUNING),
  'modelFloor', 'modelLeak', 'modelBlunderLevel', 'modelRepeatPenalty',
] as const;

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** A count from a hand-edited file: a finite, non-negative whole number, or 0. */
const count = (value: unknown): number => (isNumber(value) && value > 0 ? Math.round(value) : 0);

const numberMap = (input: unknown): Record<string, number> => {
  if (!input || typeof input !== 'object') return {};
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (isNumber(value)) out[key] = value;
  }
  return out;
};

const statMap = (input: unknown): Record<string, MotifStat> => {
  if (!input || typeof input !== 'object') return {};
  const out: Record<string, MotifStat> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    const stat = value as { observed?: unknown; baseline?: unknown } | null;
    if (stat && typeof stat === 'object' && isNumber(stat.observed) && isNumber(stat.baseline)) {
      out[key] = { observed: stat.observed, baseline: stat.baseline };
    }
  }
  return out;
};

/**
 * The tuning a file asks for, read through a whitelist: a key `BotTuning` does not declare is ignored, so a
 * hand-edited file cannot smuggle a field into a profile. Ranges are not this function's business — `normalizeBot`
 * clamps every one of them, in the one place that also does it for a profile read from IndexedDB.
 */
function tuningFrom(input: unknown): BotTuning {
  const source = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const tuning: BotTuning = { ...DEFAULT_TUNING };
  const writable = tuning as unknown as Record<string, number>;
  for (const key of TUNING_KEYS) {
    if (key === 'tacticalEngine') continue;
    const value = source[key];
    if (isNumber(value)) writable[key] = value;
  }
  // Option A / B is a choice, not a measurement. Anything else keeps the default.
  if (source.tacticalEngine === 'A' || source.tacticalEngine === 'B') tuning.tacticalEngine = source.tacticalEngine;
  return tuning;
}

/** The bot as a pack carries it — named field by field, so a future profile field is never exported by accident. */
export function botPackEntry(bot: BotProfile, book?: string): BotPackEntry {
  return {
    name: bot.name,
    description: bot.description,
    source: bot.source,
    gamesAnalyzed: bot.gamesAnalyzed,
    samplesAnalyzed: bot.samplesAnalyzed,
    motifWeights: { ...bot.motifWeights },
    motifStats: { ...bot.motifStats },
    tuning: { ...bot.tuning },
    rating: bot.rating,
    games_played: bot.games_played,
    ...(book ? { book } : {}),
    ...(bot.calibration ? { calibration: bot.calibration } : {}),
    ...(bot.sfFit ? { sfFit: bot.sfFit } : {}),
    ...(bot.puzzleSuite ? { puzzleSuite: bot.puzzleSuite } : {}),
    ...(bot.quality ? { quality: bot.quality } : {}),
    ...(bot.modelV2 ? { modelV2: bot.modelV2 } : {}),
  };
}

/**
 * The file *Save all bots* writes: every bot, in library order, and the books they open with.
 *
 * `books` is the library's book list (the caller passes what it already holds in memory); a bot whose `bookId` does
 * not resolve simply ships without one, which is exactly what it plays with here.
 */
export function botPack(bots: BotProfile[], books: BookRecord[] = [], exportedAt = new Date().toISOString()): BotPackFile {
  const byId = new Map(books.map((book) => [book.id, book]));
  const packed: BotPackBook[] = [];
  const keys = new Set<string>();
  const entries = bots.map((bot) => {
    const book = bot.bookId ? byId.get(bot.bookId) : undefined;
    if (!book) return botPackEntry(bot);
    // The book's own id is unique in the store, so it is a good enough key *inside this file* — and two bots built
    // from the same repertoire then share one copy instead of shipping it twice.
    if (!keys.has(book.id)) {
      keys.add(book.id);
      packed.push({
        key: book.id, name: book.name, source: book.source, createdAt: book.createdAt,
        entryCount: book.entryCount, positionCount: book.positionCount, data: encodeBookData(book.data),
      });
    }
    return botPackEntry(bot, book.id);
  });
  return { format: BOT_PACK_FORMAT, version: BOT_PACK_VERSION, exportedAt, bots: entries, books: packed };
}

/**
 * One entry from a file, validated the way a saved profile is.
 *
 * `normalizeBot` is deliberately run here rather than at import time: the conflict dialog has to show the name, the
 * Elo and the policy the bot will actually arrive with, and *that* is what a clamped profile says.
 */
function entryFrom(raw: unknown, index: number): BotPackEntry {
  if (!raw || typeof raw !== 'object') throw new Error(`Bot ${index + 1} in that file is not a bot.`);
  const item = raw as Record<string, unknown>;
  const name = typeof item.name === 'string' ? item.name.trim().slice(0, 50) : '';
  if (!name) throw new Error(`Bot ${index + 1} in that file has no name.`);
  // A v2 bot *is* its model: half-reading one would play a different bot than the file describes, so an unreadable
  // model is refused by name instead of being quietly downgraded to the legacy policy by `normalizeBot`.
  const model: V2Model | undefined = item.modelV2 === undefined || item.modelV2 === null
    ? undefined
    : normalizeV2Model(item.modelV2);
  if (item.modelV2 !== undefined && item.modelV2 !== null && !model) {
    throw new Error(`${name} carries a model this build cannot read (a newer version, or a damaged file). Update the app, then load it.`);
  }
  const tuning = tuningFrom(item.tuning);
  if (model) tuning.policy = 'v2';
  // The book is a key into this same file; `readBotPackFile` checks it resolves to something it could decode.
  const book = typeof item.book === 'string' && item.book ? item.book : undefined;
  const now = new Date().toISOString();
  const object = (value: unknown) => Boolean(value) && typeof value === 'object';
  return {
    ...botPackEntry(normalizeBot({
      id: '', name, createdAt: now, updatedAt: now, bookId: null,
      description: typeof item.description === 'string' ? item.description.trim().slice(0, 110) : '',
      source: typeof item.source === 'string' ? item.source.slice(0, 120) : '',
      gamesAnalyzed: count(item.gamesAnalyzed),
      samplesAnalyzed: count(item.samplesAnalyzed),
      motifWeights: numberMap(item.motifWeights),
      motifStats: statMap(item.motifStats),
      tuning,
      rating: isNumber(item.rating) ? item.rating : DEFAULT_RATING,
      games_played: count(item.games_played),
      ...(model ? { modelV2: model } : {}),
      // The reports are what a library card renders, not what decides a move: `normalizeBot` re-normalizes the quality
      // mix, and a malformed report can only ever show up as odd numbers on a card.
      ...(object(item.calibration) ? { calibration: item.calibration as BotProfile['calibration'] } : {}),
      ...(object(item.sfFit) ? { sfFit: item.sfFit as BotProfile['sfFit'] } : {}),
      ...(object(item.puzzleSuite) ? { puzzleSuite: item.puzzleSuite as BotProfile['puzzleSuite'] } : {}),
      ...(object(item.quality) ? { quality: item.quality as BotProfile['quality'] } : {}),
    })),
    ...(book ? { book } : {}),
  };
}

/** A shared bot file (the builder's *Share bot*, or a bare model from before sharing) as the one bot it carries. */
function entryFromShared(read: SharedBotRead): BotPackEntry {
  const now = new Date().toISOString();
  return botPackEntry(normalizeBot({
    id: '', createdAt: now, updatedAt: now, bookId: null,
    // A bare model export has no identity at all, and the library needs something to put on a card.
    name: read.bot?.name || 'Imported model bot',
    description: read.bot?.description || '',
    source: 'Imported bot file',
    gamesAnalyzed: 0, samplesAnalyzed: 0, motifWeights: {}, motifStats: {},
    tuning: { ...DEFAULT_TUNING, ...(read.bot?.tuning ?? {}), policy: 'v2' },
    rating: DEFAULT_RATING, games_played: 0,
    modelV2: read.model,
  }));
}

function entriesFrom(input: unknown): BotPackEntry[] {
  if (!Array.isArray(input) || !input.length) throw new Error('That file holds no bots.');
  return input.map(entryFrom);
}

/** Which file a load came from — only the toast copy differs. */
export type BotPackSource = 'pack' | 'bot' | 'backup';

/** A book from the file, decoded and checked — ready to become a `BookRecord`. */
export type BotImportBook = Omit<BotPackBook, 'data'> & { data: ArrayBuffer };

export type BotPackRead = {
  entries: BotPackEntry[];
  /** Only the books a bot in `entries` points at could have survived decoding. */
  books: BotImportBook[];
  source: BotPackSource;
  /** What was dropped on the way in, one sentence each — a book this build could not read, say. Toast material. */
  warnings: string[];
};

/**
 * Decode the file's books.
 *
 * A book that will not decode — truncated base64, or bytes that are not whole 16-byte Polyglot entries — loses the
 * book and keeps the bot, because a book is an attachment and the bot is the personality. That is the one silent-ish
 * degradation here, so it is recorded in `warnings` and repeated in the toast: the bot will say "no opening book" in
 * its builder and open from move one, which is exactly what the warning is about.
 */
function booksFrom(input: unknown, warnings: string[]): BotImportBook[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) {
    warnings.push('The opening books in that file were not readable.');
    return [];
  }
  const books: BotImportBook[] = [];
  input.forEach((raw, index) => {
    const item = (raw ?? {}) as Record<string, unknown>;
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 80) : `Book ${index + 1}`;
    // `key` is what a pack writes; a backup's books are keyed by their own `id`.
    const key = typeof item.key === 'string' && item.key ? item.key : typeof item.id === 'string' && item.id ? item.id : `book-${index + 1}`;
    try {
      if (typeof item.data !== 'string' || !item.data) throw new Error('no data');
      const data = decodeBookData(item.data);
      const details = inspectBook(data);
      books.push({
        key, name, data,
        source: typeof item.source === 'string' && item.source ? item.source.slice(0, 120) : 'Imported book',
        createdAt: typeof item.createdAt === 'string' && item.createdAt ? item.createdAt : new Date().toISOString(),
        entryCount: details.entryCount,
        positionCount: details.positionCount,
      });
    } catch {
      warnings.push(`${name} could not be read, so a bot that used it arrives without an opening book.`);
    }
  });
  return books;
}

/**
 * Read a bot file, whichever of the three it is.
 *
 * - a **pack** (this module): many bots, ratings and books included;
 * - a **backup** (`motif-chess-studio` v2): its bots *and* their books, so a backup can be raided for personalities
 *   without replacing everything the way **Load backup JSON** does;
 * - a **shared bot file** / bare model (`share.ts`): one bot, with the play style the builder exported, and no book
 *   (that format never carried one).
 *
 * Throws with a sentence that can go straight into a toast.
 */
export function readBotPackFile(input: unknown): BotPackRead {
  const raw = (input && typeof input === 'object' ? input : null) as Record<string, unknown> | null;
  if (!raw) throw new Error('That file is not a bot file.');
  if (raw.format === BOT_PACK_FORMAT) {
    const version = isNumber(raw.version) ? Math.round(raw.version) : 0;
    if (version < 1) throw new Error('That bot pack has no version.');
    if (version > BOT_PACK_VERSION) {
      throw new Error(`That bot pack was written by a newer build (file version ${version}). Update the app, then load it.`);
    }
    const warnings: string[] = [];
    const books = booksFrom(raw.books, warnings);
    const entries = entriesFrom(raw.bots);
    const keys = new Set(books.map((book) => book.key));
    const orphans = entries.filter((entry) => entry.book && !keys.has(entry.book)).length;
    if (orphans) warnings.push(`${orphans === 1 ? '1 bot points' : `${orphans} bots point`} at an opening book this file does not hold.`);
    return { entries, books, source: 'pack', warnings };
  }
  if (raw.format === 'motif-chess-studio' && Array.isArray(raw.bots)) {
    const warnings: string[] = [];
    const books = booksFrom(raw.books, warnings);
    const keys = new Set(books.map((book) => book.key));
    // A backup's bots carry a `bookId`, which is a local id — but *inside a backup* it still names the book beside it,
    // so it becomes the same `book` link a pack uses and the repertoire survives the trip.
    const bots = raw.bots.map((item) => {
      const bookId = (item as { bookId?: unknown } | null)?.bookId;
      return typeof bookId === 'string' && keys.has(bookId) ? { ...(item as Record<string, unknown>), book: bookId } : item;
    });
    return { entries: entriesFrom(bots), books, source: 'backup', warnings };
  }
  return { entries: [entryFromShared(readSharedBotFile(input))], books: [], source: 'bot', warnings: [] };
}

/**
 * A name whose `mbot_` handle is free.
 *
 * The handle — not the name — is what PGN headers, standings and the Elo ladder key on, and `botUsername` cuts its
 * slug at 20 characters, so two long names can look different and still share one. The base is shortened until the
 * suffix lands inside that window, which is why the loop walks the cut down rather than only appending.
 */
export function uniqueBotName(base: string, taken: Set<string>, limit = 99): string {
  const name = base.trim().slice(0, 50) || 'Imported bot';
  if (!taken.has(botUsername({ name }))) return name;
  for (let index = 2; index <= limit; index += 1) {
    const suffix = ` (${index})`;
    for (let cut = name.length; cut > 0; cut -= 1) {
      const candidate = `${name.slice(0, cut).trimEnd()}${suffix}`;
      if (!taken.has(botUsername({ name: candidate }))) return candidate;
    }
  }
  // 99 cuts of one name all landing on a taken handle needs a hand-built file; a random tag cannot repeat.
  return `${name.slice(0, 40).trimEnd()} ${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * A book name that is free in the library. Books have no handle — a name is only a label in *Opening books* — but two
 * books sharing one would still be confusing in the attach `<select>`, so the same `Name (2)` rule applies.
 */
export function uniqueBookName(base: string, taken: Set<string>, limit = 99): string {
  const name = base.trim().slice(0, 80) || 'Imported book';
  if (!taken.has(name.toLowerCase())) return name;
  for (let index = 2; index <= limit; index += 1) {
    const suffix = ` (${index})`;
    const candidate = `${name.slice(0, 80 - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${name.slice(0, 60).trimEnd()} ${Math.random().toString(36).slice(2, 6)}`;
}

/** Two books are the same repertoire when their bytes are identical: the name is a label, the `.bin` is the book. */
function sameBook(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a.byteLength !== b.byteLength) return false;
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false;
  return true;
}

/**
 * The profile half of an entry. `book` is the file's own link and means nothing on a saved profile, so it is dropped
 * rather than carried into IndexedDB as a stray field.
 */
function profileFrom(entry: BotPackEntry): Omit<BotProfile, 'id' | 'createdAt' | 'updatedAt' | 'bookId'> {
  const profile = { ...entry };
  delete (profile as { book?: string }).book;
  return profile;
}

/**
 * What to do with one bot coming out of a file. `add` is the only option for a bot the library does not already
 * have; the other three are the file-copy answers to one it does.
 */
export type BotImportChoice = 'add' | 'ignore' | 'replace' | 'duplicate';

export type BotImportItem = {
  entry: BotPackEntry;
  /** The saved bot with the same `mbot_` handle, when the library already has one. */
  conflict?: BotProfile;
  /** The name of the opening book this bot arrives with, when the file carries it — shown in the dialog. */
  book?: string;
  choice: BotImportChoice;
};

/**
 * Line the file up against the library, one item per bot, in file order.
 *
 * A conflict is the same `mbot_` handle, because that handle *is* the bot's identity everywhere else in the app — two
 * bots sharing one would be indistinguishable in a PGN header, a standings table or the ladder. A conflict defaults to
 * `ignore`: like a file manager, doing nothing must never mean losing something already saved.
 */
export function planBotImport(entries: BotPackEntry[], existing: BotProfile[], books: BotImportBook[] = []): BotImportItem[] {
  const byHandle = new Map(existing.map((bot) => [botUsername(bot), bot]));
  const byKey = new Map(books.map((book) => [book.key, book]));
  return entries.map((entry) => {
    const conflict = byHandle.get(botUsername(entry));
    const book = entry.book ? byKey.get(entry.book) : undefined;
    return {
      entry,
      ...(conflict ? { conflict } : {}),
      ...(book ? { book: book.name } : {}),
      choice: conflict ? 'ignore' as const : 'add' as const,
    };
  });
}

export type BotImportInput = {
  items: BotImportItem[];
  /** The library as it stands. */
  bots: BotProfile[];
  /** The books the file carried (`readBotPackFile`). */
  books?: BotImportBook[];
  /** The books already saved — matched by content, so loading the same pack twice does not save it twice. */
  existingBooks?: BookRecord[];
  now?: string;
  /** Only a parameter so a test can be deterministic; the app passes `crypto.randomUUID`. */
  newId?: () => string;
};

export type BotImportResult = {
  /** The library after the import: a replaced bot keeps its place, new ones are appended in file order. */
  library: BotProfile[];
  /** Only the records that have to be written — the new bots and the ones that were overwritten. */
  written: BotProfile[];
  /** New `BookRecord`s the accepted bots open with. Save these too, or their `bookId` points at nothing. */
  books: BookRecord[];
  added: number;
  replaced: number;
  duplicated: number;
  ignored: number;
  /** How many written bots arrived with an opening book. */
  attached: number;
};

/**
 * Apply the choices, producing the new library and the records to save.
 *
 * - **ignore** — the saved bot is left exactly as it is, and nothing is written.
 * - **replace** — everything the file carries is written over the saved record, which keeps the three things the file
 *   cannot know: its place in the library (`id`), when it was made, and — when the file has no book for this bot — the
 *   opening book already attached here. When the file *does* carry its book, that one wins, which is the point of
 *   carrying it.
 * - **duplicate** / **add** — a new record with a fresh id and a handle nobody else has (`Name (2)`, `Name (3)`…). The
 *   rating, the game count and the book come from the file: a bot arrives at the Elo it settled at, opening the way it
 *   opens at home.
 *
 * Books are matched by **content**, never by name or id: the same bytes already in the library are reused (so loading
 * your own pack twice attaches the book you already have), and a different book with the same name becomes
 * `Name (2)`. Only books an accepted bot actually opens with are saved — ignoring a bot does not litter the library
 * with its repertoire.
 */
export function applyBotImport({
  items, bots, books = [], existingBooks = [], now = new Date().toISOString(), newId = () => crypto.randomUUID(),
}: BotImportInput): BotImportResult {
  const library = [...bots];
  const written: BotProfile[] = [];
  const created: BookRecord[] = [];
  const local = [...existingBooks];
  const resolved = new Map<string, string>();
  const names = new Set(local.map((book) => book.name.trim().toLowerCase()));
  const taken = new Set(library.map((bot) => botUsername(bot)));
  let added = 0;
  let replaced = 0;
  let duplicated = 0;
  let ignored = 0;
  let attached = 0;

  /** The local id of a book from the file: reused when the bytes are already here, saved once when they are not. */
  const bookIdFor = (key: string | undefined): string | null => {
    if (!key) return null;
    const cached = resolved.get(key);
    if (cached) return cached;
    const incoming = books.find((book) => book.key === key);
    if (!incoming) return null;
    const same = local.find((book) => sameBook(book.data, incoming.data));
    if (same) { resolved.set(key, same.id); return same.id; }
    const record: BookRecord = {
      id: newId(),
      name: uniqueBookName(incoming.name, names),
      source: incoming.source,
      createdAt: incoming.createdAt || now,
      entryCount: incoming.entryCount,
      positionCount: incoming.positionCount,
      data: incoming.data,
    };
    names.add(record.name.trim().toLowerCase());
    local.push(record);
    created.push(record);
    resolved.set(key, record.id);
    return record.id;
  };

  for (const item of items) {
    if (item.choice === 'ignore') { ignored += 1; continue; }
    const bookId = bookIdFor(item.entry.book);
    if (item.choice === 'replace' && item.conflict) {
      const conflict = item.conflict;
      const at = library.findIndex((bot) => bot.id === conflict.id);
      if (at >= 0) {
        const previous = library[at];
        const next = normalizeBot({
          ...profileFrom(item.entry),
          id: previous.id, createdAt: previous.createdAt, updatedAt: now,
          bookId: bookId ?? previous.bookId,
        });
        library[at] = next;
        written.push(next);
        replaced += 1;
        if (bookId) attached += 1;
        continue;
      }
    }
    // A fresh record. A name already in the library is renamed rather than merged, because the file cannot know about
    // the bot sitting here — and silently overwriting it is the one thing an import must never do.
    const name = uniqueBotName(item.entry.name, taken);
    taken.add(botUsername({ name }));
    const next = normalizeBot({ ...profileFrom(item.entry), id: newId(), name, createdAt: now, updatedAt: now, bookId });
    library.push(next);
    written.push(next);
    if (bookId) attached += 1;
    if (item.choice === 'duplicate') duplicated += 1; else added += 1;
  }

  return { library, written, books: created, added, replaced, duplicated, ignored, attached };
}
