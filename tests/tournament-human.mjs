import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright';

mkdirSync('test-artifacts', { recursive: true });
const url = process.env.TEST_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('dialog', (dialog) => dialog.accept());

async function playOneMove() {
  await page.getByText('YOUR MOVE', { exact: true }).waitFor({ timeout: 30000 });
  const firstSquare = await page.locator('.board-square').first().getAttribute('aria-label');
  const isWhite = firstSquare?.startsWith('a8');
  if (isWhite) {
    await page.getByRole('gridcell', { name: /^e2, white pawn/ }).click();
    await page.getByRole('gridcell', { name: 'e4', exact: true }).click();
  } else {
    await page.getByRole('gridcell', { name: /^e7, black pawn/ }).click();
    await page.getByRole('gridcell', { name: 'e5', exact: true }).click();
  }
  await page.waitForFunction(() => document.querySelectorAll('.move-cell').length >= 2, null, { timeout: 30000 });
}

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.getByRole('option', { name: /positionalist/i }).waitFor({ state: 'attached' });

  // Human joins a single round robin; bot games use their own simulated clock.
  await page.getByRole('button', { name: 'Tournament', exact: true }).click();
  await page.locator('.chip', { hasText: 'improviser' }).locator('input').uncheck();
  await page.locator('.include-human input').check();
  await page.getByLabel('MOVE LIMIT').fill('8');
  await page.getByLabel('BOT THINK TIME').selectOption('200');
  await page.getByRole('button', { name: /Start tournament \(3 games\)/ }).click();
  await page.getByRole('button', { name: /Play your game vs/ }).waitFor({ timeout: 60000 });
  await page.getByRole('button', { name: /Play your game vs/ }).click();
  await page.getByRole('button', { name: 'Resign' }).waitFor();
  await playOneMove();
  await page.getByRole('button', { name: 'Resign', exact: true }).click();

  await page.getByRole('button', { name: 'Back to tournament' }).click();
  await page.getByText(/YOU/).waitFor();
  const statusText = await page.locator('.tourney-status').innerText();
  assert.match(statusText, /[12] of 3 games/, `human game recorded immediately: ${statusText}`);
  // The next round's human game is offered only after the first one finished.
  await page.getByRole('button', { name: /Play your game vs/ }).waitFor({ timeout: 60000 });
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.getByText('STOPPED', { exact: true }).waitFor();
  console.log('Human round robin passed:', statusText.replace(/\s+/g, ' '));

  // Bot Arena: quick recalibration run over the whole pool.
  await page.getByRole('radio', { name: 'Bot Arena', exact: true }).click();
  await page.getByRole('button', { name: 'Select all', exact: true }).click();
  await page.getByLabel('Arena games').selectOption('2');
  await page.getByLabel('MOVE LIMIT').fill('6');
  await page.getByLabel('BOT THINK TIME').selectOption('200');
  await page.getByRole('button', { name: /Start arena \(2 games\)/ }).click();
  await page.getByText('DONE', { exact: true }).waitFor({ timeout: 240000 });
  const rows = await page.locator('.standings .data-row:not(.head)').count();
  assert.equal(rows, 3, 'arena standings cover the whole pool');
  const downloadButton = page.locator('.export-link', { hasText: 'Download PGN' });
  console.log('Arena download buttons:', await downloadButton.count(), 'disabled:', await downloadButton.first().isDisabled().catch(() => 'n/a'));
  const downloadPromise = page.waitForEvent('download', { timeout: 60000 });
  await downloadButton.scrollIntoViewIfNeeded();
  await downloadButton.click({ force: true });
  const pgn = readFileSync(await (await downloadPromise).path(), 'utf8');
  assert.equal((pgn.match(/\[Event /g) || []).length, 2);
  assert.ok(pgn.includes('Bot Arena'));
  console.log('Bot Arena passed: 2 games, 3 entrants, recalibrated ratings.');
  assert.deepEqual(errors, [], errors.join('\n'));
} finally {
  await browser.close();
}
