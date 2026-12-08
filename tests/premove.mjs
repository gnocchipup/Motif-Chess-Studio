import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { boot } from './boot.mjs';

const url = process.env.TEST_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('dialog', (dialog) => dialog.accept());

const square = (name) => page.locator(`[data-square="${name}"]`);
const moveSans = () => page.evaluate(() => [...document.querySelectorAll('.move-cell strong')].map((el) => (el.textContent || '').trim()));
const waitForMoves = (count) => page.waitForFunction((n) => document.querySelectorAll('.move-cell').length >= n, count, { timeout: 30000 });
const waitForSan = (san) => page.waitForFunction((name) => [...document.querySelectorAll('.move-cell strong')].some((el) => (el.textContent || '').trim() === name), san, { timeout: 30000 });
const premoveTo = () => page.evaluate(() => [...document.querySelectorAll('.board-square.premove-to')].map((el) => el.getAttribute('data-square')));

/** One real move, so the bot starts thinking and the premove window opens. */
async function play(from, to) {
  await square(from).click();
  await square(to).click();
}

async function startGame() {
  const setup = page.getByRole('button', { name: 'Setup', exact: true });
  if (await setup.count()) await setup.click();
  await page.getByRole('button', { name: /^Start (new )?game$/ }).click();
  await page.waitForFunction(() => document.querySelectorAll('.move-cell').length === 0, null, { timeout: 10000 });
}

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await boot(page);
  await page.getByRole('button', { name: 'Start game', exact: true }).click();

  // 1. e4 e5 (book), then 2. b3 leaves the book so the bot calculates a little longer.
  await page.getByRole('gridcell', { name: /^e2, white pawn/ }).click();
  await page.getByRole('gridcell', { name: 'e4', exact: true }).click();
  await waitForMoves(2);
  await page.getByRole('gridcell', { name: /^b2, white pawn/ }).click();
  await page.getByRole('gridcell', { name: 'b3', exact: true }).click();

  // Premove b3-b4 while the bot is thinking.
  await page.getByRole('gridcell', { name: /^b3, white pawn/ }).click();
  await page.getByRole('gridcell', { name: 'b4', exact: true }).click();
  await page.locator('.board-square.premove-to').waitFor({ timeout: 5000 });

  // The bot replies, then the premove fires with no further clicks.
  await waitForSan('b4');
  assert.ok((await moveSans()).includes('b4'), 'the queued premove was played');
  assert.equal(await page.locator('.board-square.premove-to').count(), 0, 'premove highlight cleared after execution');
  console.log('Premove passed: b3-b4 queued during bot think and played automatically.');

  // 2. A second premove supersedes the first: b4 is withdrawn the moment a3 is queued.
  await startGame();
  await play('e2', 'e4');
  await waitForMoves(2);
  await play('b2', 'b3');
  await waitForMoves(3);
  await play('b3', 'b4');
  assert.deepEqual(await premoveTo(), ['b4'], 'the first premove is queued');
  await play('a2', 'a3');
  assert.deepEqual(await premoveTo(), ['a3'], 'the second premove replaces the first');
  await waitForSan('a3');
  const superseded = await moveSans();
  assert.ok(superseded.includes('a3'), 'the second premove was played');
  assert.ok(!superseded.includes('b4'), 'the superseded premove was not played');
  console.log('Premove supersede passed: b3-b4 replaced by a2-a3, only a3 played.');

  // 3. An attempt that lands nowhere withdraws the premove — pick the pawn, aim at a square it cannot reach.
  await startGame();
  await play('e2', 'e4');
  await waitForMoves(2);
  await play('b2', 'b3');
  await waitForMoves(3);
  await play('b3', 'b4');
  assert.deepEqual(await premoveTo(), ['b4'], 'the premove to withdraw is queued');
  await square('b3').click();
  await square('h3').click();
  await page.waitForFunction(() => document.querySelectorAll('.board-square.premove-to').length === 0, null, { timeout: 5000 });
  // The bot's reply is ply 4; a premove that had survived would make it 5 shortly after.
  await waitForMoves(4);
  await page.waitForTimeout(750);
  assert.ok(!(await moveSans()).includes('b4'), 'the withdrawn premove was not played');
  console.log('Premove withdraw passed: picking a piece and aiming nowhere clears the queued premove.');

  assert.deepEqual(errors, [], errors.join('\n'));
} finally {
  await browser.close();
}
