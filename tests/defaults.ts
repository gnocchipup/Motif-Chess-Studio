// The shipped first-run library (`public/defaults/workspace.json`).
//
// It has to survive the same validation a user backup takes, keep every fitted v2 model and every measured Elo,
// keep its Polyglot books attached *and playable*, and store the default player profile — a fresh install must
// never inherit the exporter's rating.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Chess } from 'chess.js';
import { bookOptions } from '../src/lib/polyglot';
import { defaultWorkspaceFromJson, exportWorkspace, importWorkspace } from '../src/lib/storage';
import { DEFAULT_USER } from '../src/lib/types';

const raw = readFileSync('public/defaults/workspace.json', 'utf8');
const { bots, books } = defaultWorkspaceFromJson(raw);
const botNames = bots.map((bot) => bot.name).join(', ');

// ---- shape
assert.ok(bots.length >= 2, 'the seed ships more than one personality');
assert.equal(bots.length, new Set(bots.map((bot) => bot.id)).size, 'bot ids are unique');
assert.equal(books.length, new Set(books.map((book) => book.id)).size, 'book ids are unique');

const bookIds = new Set(books.map((book) => book.id));
for (const bot of bots) {
  assert.ok(bot.name.trim(), 'every bot is named');
  assert.ok(Number.isFinite(bot.rating) && bot.rating > 0, `${bot.name} has no Elo`);
  assert.ok(Number.isFinite(bot.games_played) && bot.games_played >= 0, `${bot.name} has no game count`);
  if (bot.bookId) assert.ok(bookIds.has(bot.bookId), `${bot.name} lost its book link`);
  // `normalizeBot` drops a v2 flag that has no valid model, so this also proves the weights validated.
  if (bot.tuning.policy === 'v2') assert.ok(bot.modelV2, `${bot.name} claims policy v2 but has no model`);
}
for (const book of books) {
  assert.ok(book.data.byteLength > 0 && book.data.byteLength % 16 === 0, `${book.name} is not a Polyglot book`);
  assert.ok(book.entryCount > 0 && book.positionCount > 0, `${book.name} has no entries`);
}

// ---- the ladder is the point of the seed: bots arrive settled, not at 1500 apiece
assert.ok(bots.some((bot) => Math.round(bot.rating) !== 1500), 'the seed carries the measured ladder');
assert.ok(bots.some((bot) => bot.games_played > 0), 'the seed carries played games');
const v2 = bots.filter((bot) => bot.tuning.policy === 'v2' && bot.modelV2);
assert.ok(v2.length > 0, 'the seed ships at least one fitted v2 model');

// ---- the shipped file stores the default profile, so loading it by hand cannot import someone's rating
const reloaded = importWorkspace(raw);
assert.deepEqual(reloaded.user, DEFAULT_USER, 'the seed stores the default (player 1500 / 0) profile');

// ---- the books answer real opening moves (a .bin that no bot can use is not a repertoire)
const start = new Chess();
const startMoves = start.moves({ verbose: true });
start.move('e4');
const afterE4 = start.moves({ verbose: true });
const playable = bots.filter((bot) => {
  const book = books.find((item) => item.id === bot.bookId);
  if (!book) return false;
  return bookOptions(book, 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', startMoves).length > 0
    || bookOptions(book, start.fen(), afterE4).length > 0;
});
assert.ok(playable.length > 0, 'at least one seeded book answers the opening position');

// ---- export/import keeps the ladder, the links and the models (the backup round-trip promise)
const again = importWorkspace(exportWorkspace(bots, books, DEFAULT_USER));
assert.equal(again.bots.length, bots.length, 'bot count survives the round trip');
assert.equal(again.books.length, books.length, 'book count survives the round trip');
for (const bot of bots) {
  const twin = again.bots.find((item) => item.id === bot.id);
  assert.ok(twin, `${bot.name} disappeared in the round trip`);
  assert.equal(twin.rating, bot.rating, `${bot.name} lost its Elo`);
  assert.equal(twin.games_played, bot.games_played);
  assert.equal(twin.bookId, bot.bookId);
  assert.equal(twin.tuning.policy, bot.tuning.policy);
  assert.equal(Boolean(twin.modelV2), Boolean(bot.modelV2), `${bot.name} lost its model`);
}
for (const book of books) {
  const twin = again.books.find((item) => item.id === book.id);
  assert.ok(twin && twin.data.byteLength === book.data.byteLength, `${book.name} did not survive the round trip`);
}

// ---- a seed that would ship a bookless bot is rejected instead of silently degrading it
const broken = JSON.parse(raw);
broken.bots[0].bookId = 'no-such-book';
assert.throws(() => defaultWorkspaceFromJson(JSON.stringify(broken)), /has no book for/, 'a dangling book link is rejected');

const totalKb = Math.round(books.reduce((sum, book) => sum + book.data.byteLength, 0) / 1024);
console.log(`defaults: ${bots.length} bots (${v2.length} fitted v2), ${books.length} books (${totalKb} KB), ${playable.length} book(s) answer 1.e4; ladder ${bots.map((bot) => `${bot.name} ${Math.round(bot.rating)}`).join(', ')}`);
console.log(`defaults: ${botNames}`);
