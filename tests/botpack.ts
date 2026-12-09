/**
 * The bot pack — the library's own file (*Save all bots* / *Load bots*).
 *
 * What is being pinned: what the file carries and what it must never carry (no player profile, no ids), that every
 * entry goes through `normalizeBot` on the way back in, that the **opening book travels with the bot** (as bytes, and
 * is matched by content on the way back in), that one shared bot file and a whole backup load through the same
 * reader, and the three file-copy answers to a conflict — ignore, replace, duplicate — including the rename that keeps
 * every `mbot_` handle unique.
 */
import assert from 'node:assert/strict';
import {
  BOT_PACK_FORMAT, BOT_PACK_VERSION, applyBotImport, botPack, planBotImport, readBotPackFile, uniqueBookName, uniqueBotName,
} from '../src/lib/botPack';
import { botUsername } from '../src/lib/identity';
import { createBook } from '../src/lib/polyglot';
import { parsePgnCollection } from '../src/lib/pgn';
import { makeLayout } from '../src/lib/modelV2/layout';
import { MOTIF_IDS } from '../src/lib/modelV2/motifBits';
import { sharedBotFile } from '../src/lib/modelV2/share';
import type { V2Model } from '../src/lib/modelV2/persisted';
import { exportWorkspace } from '../src/lib/storage';
import { DEFAULT_RATING } from '../src/lib/arena';
import { DEFAULT_TUNING, DEFAULT_USER, MAX_MATERIAL_PLY, type BookRecord, type BotProfile } from '../src/lib/types';

const NOW = new Date(0).toISOString();
const LAYOUT = makeLayout(MOTIF_IDS);

const BOOK_PGN = `[White "Hero"]
[Black "Rival"]
[Result "1-0"]

1. e4 c5 2. Nf3 d6 *

[White "Rival"]
[Black "Hero"]
[Result "0-1"]

1. d4 d5 2. c4 e6 *`;

const OTHER_PGN = `[White "Other"]
[Black "Rival"]
[Result "1-0"]

1. c4 e5 2. Nc3 Nf6 *`;

/** A real Polyglot book, so the decode, `inspectBook` and the content match all run on real bytes. */
async function makeBook(name: string, pgn = BOOK_PGN): Promise<BookRecord> {
  const { games } = await parsePgnCollection(pgn);
  return createBook(games, name, 8);
}

/** A valid v2 model: `normalizeV2Model` needs the motif order and a weight vector that matches it, and defaults the
 *  rest (the report, the miss counts, the calibration) — so a hand-built model is enough to prove what travels. */
const MODEL = {
  version: 1,
  cfg: { sf: true, traj: false, move: true, motifA: true, motifB: false, ctx: false, phase: false, progress: false },
  motifIds: [...MOTIF_IDS],
  w: new Array<number>(LAYOUT.F).fill(0),
  lam: { sf: 0.5, move: 1, motif: 25, ctx: 2 },
  depth: 12, multipv: 10, discover: 0,
  calibration: { floor: 20, leak: 0.1, typicalLoss: 3 },
} as unknown as V2Model;

function v2Bot(bookId: string | null = 'book-1'): BotProfile {
  return {
    id: 'bot-v2', name: 'Model Bot', description: 'Learned style', createdAt: NOW, updatedAt: NOW,
    source: 'Lichess / hero · model v2', gamesAnalyzed: 40, samplesAnalyzed: 300,
    motifWeights: { development_lead: 1.2 }, motifStats: { development_lead: { observed: 10, baseline: 4 } },
    bookId,
    tuning: { ...DEFAULT_TUNING, policy: 'v2', modelFloor: 15, modelMaterialFloor: 3 },
    rating: 1623, games_played: 27, modelV2: MODEL,
  };
}

/** An older motif-only bot: no model, so it travels on its motifs and its tuning. */
function v1Bot(bookId: string | null = 'book-2'): BotProfile {
  return {
    ...v2Bot(bookId), id: 'bot-v1', name: 'Motif Bot', description: 'A club player',
    rating: 1480, games_played: 5, modelV2: undefined, tuning: { ...DEFAULT_TUNING, pace: 62 },
  };
}

async function main() {
  const book = await makeBook('Magnus book');
  const other = await makeBook('Magnus book', OTHER_PGN);

  // ---- what the file carries, and what it deliberately does not ------------------------------------------
  const pack = botPack([v1Bot(book.id), v2Bot(book.id), v2Bot(null)], [book], NOW);
  assert.equal(pack.format, BOT_PACK_FORMAT);
  assert.equal(pack.version, BOT_PACK_VERSION);
  assert.equal(pack.exportedAt, NOW);
  assert.equal(pack.bots.length, 3);
  assert.equal(pack.bots[1].rating, 1623, 'the Elo it settled at travels');
  assert.equal(pack.bots[1].games_played, 27);
  assert.equal(pack.bots[0].tuning.pace, 62, 'and the play style of an older bot');

  const first = pack.bots[0] as unknown as Record<string, unknown>;
  const second = pack.bots[1] as unknown as Record<string, unknown>;
  for (const key of ['id', 'bookId', 'createdAt', 'updatedAt']) {
    assert.equal(second[key], undefined, `a pack carries no ${key}: it means nothing outside this browser`);
  }
  assert.ok(second.modelV2, 'a v2 bot brings its model');
  assert.equal(first.modelV2, undefined, 'a motif bot brings none');

  const file = JSON.parse(JSON.stringify(pack));
  assert.equal(file.user, undefined, 'no player profile');
  assert.equal(file.bots.length, 3);

  // ---- the book travels, once, and the bot points at it --------------------------------------------------
  assert.equal(file.books.length, 1, 'two bots sharing one repertoire ship one copy of it');
  assert.equal(file.books[0].name, 'Magnus book');
  assert.equal(typeof file.books[0].data, 'string', 'the .bin is base64 text in the JSON');
  assert.equal(file.bots[0].book, book.id, 'a bot links the book by its key inside the file');
  assert.equal(file.bots[1].book, book.id);
  assert.equal(file.bots[2].book, undefined, 'a bot with no book links nothing');
  assert.equal((pack.bots[2] as unknown as Record<string, unknown>).bookId, undefined);

  // ---- reading it back ----------------------------------------------------------------------------------
  const read = readBotPackFile(file);
  assert.equal(read.source, 'pack');
  assert.equal(read.entries.length, 3);
  assert.equal(read.warnings.length, 0);
  assert.equal(read.books.length, 1);
  assert.equal(read.books[0].data.byteLength, book.data.byteLength, 'the .bin comes back byte for byte');
  assert.deepEqual(new Uint8Array(read.books[0].data), new Uint8Array(book.data));
  assert.equal(read.books[0].entryCount, book.entryCount, 'the counts are re-measured, not trusted');
  assert.equal(read.books[0].positionCount, book.positionCount);
  assert.equal(read.entries[1].name, 'Model Bot');
  assert.equal(read.entries[1].rating, 1623);
  assert.equal(read.entries[1].tuning.policy, 'v2');
  assert.equal(read.entries[1].tuning.modelFloor, 15, 'the gate travels with the model');
  assert.equal(read.entries[1].tuning.modelMaterialFloor, 3);
  assert.equal(read.entries[1].modelV2?.w.length, LAYOUT.F);
  assert.equal(read.entries[0].tuning.policy, undefined, 'a motif bot stays on the motif policy');
  assert.equal(read.entries[1].book, book.id, 'and so does the book link');



  // ---- loading into an empty library: bot *and* book arrive ---------------------------------------------
  let made = 0;
  const fresh = applyBotImport({ items: planBotImport(read.entries, [], read.books), bots: [], books: read.books, now: NOW, newId: () => `made-${++made}` });
  assert.equal(fresh.library.length, 3);
  assert.equal(new Set(fresh.library.map((bot) => bot.id)).size, 3, 'three records, three ids');
  assert.equal(fresh.library[1].rating, 1623, 'the bot arrives at the Elo it settled at');
  assert.equal(fresh.library[1].games_played, 27);
  assert.equal(fresh.library[1].createdAt, NOW);
  assert.equal(fresh.books.length, 1, 'the book is saved once for the two bots that open with it');
  assert.equal(fresh.books[0].name, 'Magnus book');
  assert.deepEqual(new Uint8Array(fresh.books[0].data), new Uint8Array(book.data));
  assert.equal(fresh.library[0].bookId, fresh.books[0].id, 'a motif bot keeps its repertoire');
  assert.equal(fresh.library[1].bookId, fresh.books[0].id, 'and a v2 bot keeps its own');
  assert.equal(fresh.library[2].bookId, null, 'a bot that had no book arrives with none');
  assert.equal(fresh.attached, 2);
  assert.equal(fresh.added, 3);
  assert.equal(fresh.ignored, 0);
  assert.equal(fresh.written.length, 3, 'only the new records are written');

  // Reading the same file again must not save the book twice: the bytes are already here.
  const again = applyBotImport({
    items: planBotImport(read.entries.slice(1), [], read.books),
    bots: [], books: read.books, existingBooks: fresh.books, now: NOW, newId: () => crypto.randomUUID(),
  });
  assert.equal(again.books.length, 0, 'the same .bin is reused, not stored twice');
  assert.equal(again.library[0].bookId, fresh.books[0].id);

  // A *different* book with the same name is a second repertoire, renamed rather than shadowing the first.
  const incomingOther = [{ ...read.books[0], key: 'k2', data: other.data }];
  const second2 = applyBotImport({
    items: planBotImport([{ ...read.entries[1], name: 'Copy Bot', book: 'k2' }], [], incomingOther),
    bots: [], books: incomingOther, existingBooks: fresh.books, now: NOW, newId: () => 'other-id',
  });
  assert.equal(second2.books.length, 1);
  assert.equal(second2.books[0].name, 'Magnus book (2)', 'a same-named but different book gets its own name');
  assert.equal(second2.library[0].bookId, second2.books[0].id);

  // ---- the three file-copy answers ----------------------------------------------------------------------
  // `mine` is the same personality already in the library: a local id, a local book and a rating of its own.
  const mine: BotProfile = { ...v1Bot('book-here'), id: 'mine', rating: 1711, games_played: 99, createdAt: '2026-01-01T00:00:00.000Z' };
  const plan = planBotImport(read.entries, [mine], read.books);
  assert.equal(plan.length, 3);
  assert.equal(plan[0].conflict?.id, 'mine', 'the same mbot_ handle is the same bot');
  assert.equal(plan[0].choice, 'ignore', 'doing nothing must never overwrite');
  assert.equal(plan[0].book, 'Magnus book', 'and the dialog can say which book the arrival carries');
  assert.equal(plan[2].conflict, undefined);
  assert.equal(plan[2].choice, 'add');
  assert.equal(plan[2].book, undefined);

  let seq = 0;
  const mk = () => `id-${++seq}`;
  const ignored = applyBotImport({ items: plan, bots: [mine], books: read.books, now: NOW, newId: mk });
  assert.equal(ignored.library.length, 3, 'ignore adds the two new bots and leaves the saved one alone');
  assert.equal(ignored.library[0].rating, 1711);
  assert.equal(ignored.library[0].bookId, 'book-here', 'the saved bot keeps the book it already had');
  assert.equal(ignored.ignored, 1);
  assert.equal(ignored.added, 2);
  assert.equal(ignored.books.length, 1, 'only the book an accepted bot needs is saved');

  const choose = (at: number, choice: 'replace' | 'duplicate') => plan.map((item, index) => (index === at ? { ...item, choice } : item));
  const replaced = applyBotImport({ items: choose(0, 'replace'), bots: [mine], books: read.books, now: NOW, newId: mk });
  assert.equal(replaced.library.length, 3, 'replace overwrites the record instead of adding one');
  const replacedBot = replaced.library[0];
  assert.equal(replacedBot.id, 'mine', 'the record keeps its place in the library');
  assert.equal(replacedBot.createdAt, '2026-01-01T00:00:00.000Z', 'and when it was made');
  assert.equal(replacedBot.updatedAt, NOW);
  assert.equal(replacedBot.rating, 1480, 'everything the file does carry is overwritten — including the Elo');
  assert.equal(replacedBot.games_played, 5);
  assert.equal(replaced.books.length, 1, 'the book the file carried is saved');
  assert.equal(replacedBot.bookId, replaced.books[0].id, 'and the replaced bot opens with it, not with the old one');
  assert.notEqual(replacedBot.bookId, 'book-here');
  assert.equal(replaced.replaced, 1);
  assert.equal(replaced.written.length, 3);

  // A file that carries no book for a bot (a v1 pack, or a bot saved without one) must not detach the local book.
  const savedModelBot: BotProfile = { ...v2Bot('book-here'), id: 'saved-model' };
  const noBookEntries = read.entries.map((entry) => ({ ...entry, book: undefined }));
  const keepsBook = applyBotImport({
    items: planBotImport(noBookEntries, [savedModelBot]).map((item) => (item.conflict ? { ...item, choice: 'replace' as const } : item)),
    bots: [savedModelBot], now: NOW, newId: mk,
  });
  assert.equal(keepsBook.library.find((bot) => bot.id === 'saved-model')?.bookId, 'book-here', 'a file with no book leaves the attached one alone');
  assert.equal(keepsBook.books.length, 0);

  const duplicated = applyBotImport({ items: choose(0, 'duplicate'), bots: [mine], books: read.books, now: NOW, newId: mk });
  assert.equal(duplicated.library.length, 4, 'duplicate keeps both');
  const copy = duplicated.library.find((bot) => bot.name === 'Motif Bot (2)')!;
  assert.ok(copy, 'the copy is renamed, not merged');
  assert.notEqual(botUsername(copy), botUsername(mine), 'so no two bots share one handle');
  assert.equal(copy.rating, 1480);
  assert.equal(duplicated.books.length, 1);
  assert.equal(copy.bookId, duplicated.books[0].id, 'the copy opens with the book it brought');
  assert.equal(duplicated.duplicated, 1);
  assert.equal(duplicated.library[0].bookId, 'book-here', 'and the saved bot is untouched');
  assert.equal(duplicated.library[0].name, 'Motif Bot');

  // Two bots in one file with the same name: the second is renamed rather than overwriting the first — and since both
  // are "new", nothing is asked, so the rename has to happen on its own.
  const twin = read.entries[1];
  const both = applyBotImport({ items: planBotImport([twin, twin], []), bots: [], now: NOW });
  assert.deepEqual(both.library.map((bot) => bot.name), ['Model Bot', 'Model Bot (2)']);
  assert.notEqual(both.library[0].id, both.library[1].id, 'two records, not one written twice');

  // ---- handles, not names -------------------------------------------------------------------------------
  assert.equal(uniqueBotName('Fresh Bot', new Set()), 'Fresh Bot');
  // `botUsername` cuts its slug at 20 characters, so two long names can look different and still be one handle.
  const long = 'a'.repeat(30);
  const renamed = uniqueBotName(long, new Set([botUsername({ name: long })]));
  assert.notEqual(botUsername({ name: renamed }), botUsername({ name: long }), 'the rename has to land inside the handle window');
  assert.ok(renamed.length <= 50);


  // ---- one shared bot file, and a bare model ------------------------------------------------------------
  const shared = sharedBotFile(MODEL, { name: 'Shared Bot', description: 'Borrowed', tuning: { ...DEFAULT_TUNING, randomness: 70, modelFloor: 15 } });
  const single = readBotPackFile(JSON.parse(JSON.stringify(shared)));
  assert.equal(single.source, 'bot', 'the Share bot file loads through the same reader');
  assert.equal(single.entries.length, 1);
  assert.equal(single.entries[0].name, 'Shared Bot');
  assert.equal(single.entries[0].tuning.randomness, 70);
  assert.equal(single.entries[0].tuning.modelFloor, 15);
  assert.equal(single.entries[0].rating, DEFAULT_RATING, 'a shared bot file carries no Elo');
  assert.equal(single.books.length, 0, 'nor a book: that format never carried one');
  assert.equal(single.entries[0].book, undefined);

  const bare = readBotPackFile(JSON.parse(JSON.stringify(MODEL)));
  assert.equal(bare.source, 'bot');
  assert.equal(bare.entries[0].name, 'Imported model bot', 'a bare model has no identity, so it is named after itself');
  assert.equal(bare.entries[0].tuning.policy, 'v2');
  assert.ok(bare.entries[0].modelV2);

  // ---- a whole backup can be raided for its bots, books included -----------------------------------------
  const backup = readBotPackFile(JSON.parse(exportWorkspace([v1Bot(book.id), v2Bot(book.id)], [book], DEFAULT_USER)));
  assert.equal(backup.source, 'backup');
  assert.equal(backup.entries.length, 2);
  assert.equal(backup.entries[1].rating, 1623);
  assert.equal((backup.entries[1] as unknown as Record<string, unknown>).bookId, undefined);
  assert.equal(backup.books.length, 1, 'the book inside the backup comes along');
  assert.equal(backup.entries[1].book, backup.books[0].key, 'and the local bookId became the book link');
  const raided = applyBotImport({ items: planBotImport(backup.entries, [], backup.books), bots: [], books: backup.books, now: NOW, newId: () => 'raided-book' });
  assert.equal(raided.library[1].bookId, 'raided-book', 'so a bot loaded out of a backup still opens with its repertoire');

  // ---- a file this build cannot read says so, in a sentence a toast can show -----------------------------
  assert.throws(() => readBotPackFile(null), /not a bot file/);
  assert.throws(() => readBotPackFile({ format: BOT_PACK_FORMAT, version: 2, bots: [] }), /holds no bots/);
  assert.throws(() => readBotPackFile({ format: BOT_PACK_FORMAT, version: 99, bots: [v1Bot()] }), /newer build/);
  assert.throws(() => readBotPackFile({ format: BOT_PACK_FORMAT, version: 2, bots: [{ name: '   ' }] }), /has no name/);
  assert.throws(
    () => readBotPackFile({ format: BOT_PACK_FORMAT, version: 2, bots: [{ name: 'Broken', modelV2: { version: 2 } }] }),
    /carries a model this build cannot read/,
    'a half-read model is refused, never downgraded to the motif policy',
  );
  assert.throws(() => readBotPackFile({ hello: 'world' }), /not a Motif Chess Studio v2 model/);

  // ---- a book that will not decode costs the book, not the bot — and it is said out loud -----------------
  const broken = readBotPackFile({
    format: BOT_PACK_FORMAT, version: 2,
    bots: [read.entries[1]],
    books: [{ key: book.id, name: 'Broken book', data: 'AAAA' }],
  });
  assert.equal(broken.books.length, 0, 'three bytes are not a Polyglot book');
  assert.equal(broken.warnings.length, 2, 'the book is named, and so is the bot left standing without it');
  assert.match(broken.warnings[0], /Broken book could not be read/);
  assert.match(broken.warnings[1], /does not hold/);
  const survived = applyBotImport({ items: planBotImport(broken.entries, []), bots: [], books: broken.books, now: NOW });
  assert.equal(survived.library.length, 1, 'the bot still arrives');
  assert.equal(survived.library[0].bookId, null, 'without a repertoire, which is what the warning says');

  // ...and a bot pointing at a book the file does not hold is named too.
  const orphan = readBotPackFile({ format: BOT_PACK_FORMAT, version: 2, bots: [read.entries[1]], books: [] });
  assert.equal(orphan.warnings.length, 1);
  assert.match(orphan.warnings[0], /does not hold/);


  // ---- a hand-edited file is clamped by the same gate a saved profile goes through -----------------------
  const edited = readBotPackFile({
    format: BOT_PACK_FORMAT, version: 2,
    bots: [{
      ...read.entries[1],
      tuning: { ...read.entries[1].tuning, modelFloor: 250, tacticalDepth: 99, tacticalEngine: 'Z' },
      rating: 'high', games_played: -3, junk: 'ignored',
    }],
  }).entries[0];
  assert.equal(edited.tuning.modelFloor, 100, 'the win floor clamps to its 0-100 range');
  assert.equal(edited.tuning.tacticalDepth, MAX_MATERIAL_PLY, 'and the gate depth follows the material ceiling');
  assert.equal(edited.tuning.tacticalEngine, DEFAULT_TUNING.tacticalEngine, 'an engine that does not exist keeps the default');
  assert.equal(edited.rating, DEFAULT_RATING, 'a rating that is not a number falls back');
  assert.equal(edited.games_played, 0);
  assert.equal((edited as unknown as Record<string, unknown>).junk, undefined, 'a key no profile declares is dropped');
  assert.equal(edited.tuning.policy, 'v2', 'a bot that brought a model is a v2 bot');

  // A bot with no model is a motif bot, whatever the file claims: `normalizeBot` deletes the v2 sliders.
  const claimed = readBotPackFile({
    format: BOT_PACK_FORMAT, version: 2,
    bots: [{ ...read.entries[0], tuning: { ...read.entries[0].tuning, policy: 'v2', modelFloor: 40 } }],
  }).entries[0];
  assert.equal(claimed.tuning.policy, undefined);
  assert.equal(claimed.tuning.modelFloor, undefined);

  console.log(`Bot pack tests passed: ${pack.bots.length} bots + ${file.books.length} book exported without ids, ${read.entries.length} read back with the book, ignore / replace / duplicate, one shared bot file and a backup.`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

  assert.equal(uniqueBookName('Magnus book', new Set(['magnus book'])), 'Magnus book (2)');
