import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const url = process.env.TEST_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('dialog', (dialog) => dialog.accept());

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.getByRole('option', { name: /positionalist/i }).waitFor({ state: 'attached' });
  await page.getByRole('button', { name: 'Start game', exact: true }).click();

  // 1. e4 e5 (book), then 2. b3 leaves the book so the bot calculates a little longer.
  await page.getByRole('gridcell', { name: /^e2, white pawn/ }).click();
  await page.getByRole('gridcell', { name: 'e4', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.move-cell').length >= 2, null, { timeout: 20000 });
  await page.getByRole('gridcell', { name: /^b2, white pawn/ }).click();
  await page.getByRole('gridcell', { name: 'b3', exact: true }).click();

  // Premove b3-b4 while the bot is thinking.
  await page.getByRole('gridcell', { name: /^b3, white pawn/ }).click();
  await page.getByRole('gridcell', { name: 'b4', exact: true }).click();
  await page.locator('.board-square.premove-to').waitFor({ timeout: 5000 });

  // The bot replies, then the premove fires with no further clicks.
  await page.waitForFunction(
    () => [...document.querySelectorAll('.move-cell strong')].some((el) => el.textContent === 'b4'),
    null,
    { timeout: 30000 },
  );
  assert.equal(await page.locator('.board-square.premove-to').count(), 0, 'premove highlight cleared after execution');
  console.log('Premove passed: b3-b4 queued during bot think and played automatically.');
  assert.deepEqual(errors, [], errors.join('\n'));
} finally {
  await browser.close();
}
