// The shipped first-run library in a browser: a brand-new origin (`newContext()` = fresh IndexedDB) must come up
// with the fitted personalities, their measured Elo, their books, a fresh `player` profile — and keep exactly one
// copy of each after a reload.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { routeBuild } from './boot.mjs';

const url = process.env.TEST_URL || 'http://127.0.0.1:5173';
const seed = JSON.parse(readFileSync('public/defaults/workspace.json', 'utf8'));
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
await routeBuild(page);
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('dialog', (dialog) => dialog.accept());
const nav = (name) => page.getByRole('button', { name, exact: true }).click();

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.locator('html[data-ready="true"]').waitFor();

  // ---- Data & storage reports the seeded library and a brand-new player profile
  await nav('Data & storage');
  await page.locator('.storage-facts').waitFor();
  const facts = await page.locator('.storage-facts span').allInnerTexts();
  assert.match(facts[0], new RegExp(`\\b${seed.bots.length}\\b`), `personality count: ${facts[0]}`);
  assert.match(facts[1], new RegExp(`\\b${seed.books.length}\\b`), `book count: ${facts[1]}`);
  assert.equal(await page.getByLabel('USERNAME', { exact: true }).inputValue(), 'player', 'the seeded profile is not the exporter');
  const ratings = await page.locator('.profile-rating strong').allInnerTexts();
  assert.equal(ratings[0].trim(), '1500', `player rating reset: ${ratings[0]}`);
  assert.equal(ratings[1].trim(), '0', `player games reset: ${ratings[1]}`);
  console.log('Data & storage:', facts.join(' / '), '| player', ratings.join(' / '));

  // ---- Play offers exactly the seeded bots (and nothing from the classic starter set)
  await nav('Play a game');
  await page.locator('#opponent-select option').first().waitFor({ state: 'attached' });
  const options = await page.locator('#opponent-select option').allTextContents();
  assert.equal(options.length, seed.bots.length, `opponent list: ${options.join(' | ')}`);
  assert.ok(options.every((text) => text.startsWith('mbot_')), 'every bot keeps its mbot_ handle');

  // ---- the ladder is the seeded one: the arena shows the measured ratings, highest first
  await nav('Tournament');
  await page.locator('.ladder .data-row:not(.head)').first().waitFor();
  const ladder = (await page.locator('.ladder .data-row:not(.head)').allInnerTexts()).map((row) => row.replace(/\s+/g, ' '));
  assert.equal(ladder.length, seed.bots.length, 'the ladder covers the whole seeded pool');
  const topRating = seed.bots.reduce((best, bot) => Math.max(best, bot.rating), 0);
  assert.ok(ladder[0].includes(String(Math.round(topRating))), `top of the ladder keeps its Elo: ${ladder[0]}`);
  console.log('Ladder head:', ladder.slice(0, 3).join(' || '));

  // ---- the seeded ladder survives an export unchanged
  await nav('Data & storage');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download backup', exact: true }).click();
  const backup = JSON.parse(readFileSync(await (await downloadPromise).path(), 'utf8'));
  assert.equal(backup.bots.length, seed.bots.length);
  const seeded = new Map(seed.bots.map((bot) => [bot.id, bot.rating]));
  for (const bot of backup.bots) assert.equal(bot.rating, seeded.get(bot.id), `${bot.name} exported a different Elo`);
  assert.deepEqual(backup.user, { username: 'player', rating: 1500, games_played: 0 }, 'the export starts from the default profile');
  console.log('Backup keeps the seeded Elo for all', backup.bots.length, 'bots');

  // ---- the library lists the personalities and the books they arrived with
  await nav('Bot library');
  await page.locator('.bot-card').first().waitFor();
  assert.equal(await page.locator('.bot-card').count(), seed.bots.length, 'every seeded bot has a library card');
  await nav('Opening books');
  await page.locator('.book-row').first().waitFor();
  assert.equal(await page.locator('.book-row').count(), seed.books.length, 'every seeded book is in the library');

  // ---- a seeded bot really plays: start a game and get a noted reply
  await nav('Play a game');
  await page.getByRole('button', { name: 'Start game', exact: true }).click();
  await page.getByRole('gridcell', { name: /^e2, white pawn/ }).click();
  await page.getByRole('gridcell', { name: 'e4', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.move-cell').length >= 2, null, { timeout: 30000 });
  const reply = await page.locator('.move-cell').nth(1).getAttribute('title');
  console.log('Seeded bot replied:', reply);
  assert.match(reply ?? '', /\b(book|model|motif)\b/, `the seeded bot must move with a note, got ${reply}`);
  await page.getByRole('button', { name: 'Resign', exact: true }).click();
  await page.getByText('You resigned.').first().waitFor();

  // ---- reload keeps one copy of the library (the `initialized` gate, not a second seed)
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('html[data-ready="true"]').waitFor();
  await nav('Data & storage');
  await page.locator('.storage-facts').waitFor();
  const after = await page.locator('.storage-facts span').allInnerTexts();
  assert.match(after[0], new RegExp(`\\b${seed.bots.length}\\b`), `no duplicate bots after reload: ${after[0]}`);
  assert.match(after[1], new RegExp(`\\b${seed.books.length}\\b`), `no duplicate books after reload: ${after[1]}`);
  assert.equal(await page.getByLabel('USERNAME', { exact: true }).inputValue(), 'player');

  assert.deepEqual(errors, [], errors.join('\n'));
  console.log('Seeded first-run library passed:', seed.bots.length, 'bots /', seed.books.length, 'books');
} finally {
  await browser.close();
}
