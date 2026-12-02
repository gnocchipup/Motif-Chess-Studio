import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright';

mkdirSync('test-artifacts', { recursive: true });
const url = process.env.TEST_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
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

  await page.getByRole('button', { name: 'PGN / FEN study', exact: true }).click();
  await page.getByRole('button', { name: /Use an example/ }).click();
  await page.getByText(/Loaded: 17 plies/).waitFor();
  await page.locator('.two-fields select').first().selectOption('__random__');
  await page.getByRole('button', { name: /Start practice/ }).click();
  await page.getByRole('button', { name: 'Resign' }).waitFor();
  const firstOpponent = (await page.locator('.match-panel-title-wrap h2').innerText()).trim();
  await playOneMove();
  await page.getByRole('button', { name: 'Resign', exact: true }).click();

  // Post-game study bar offers the next random bot without returning to the lab.
  await page.getByRole('button', { name: 'Next random bot', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Next random bot', exact: true }).click();
  await page.getByRole('button', { name: 'Resign' }).waitFor();
  const secondOpponent = (await page.locator('.match-panel-title-wrap h2').innerText()).trim();
  assert.notEqual(secondOpponent, firstOpponent, 'next random bot differs');
  await playOneMove();
  await page.getByRole('button', { name: 'Resign', exact: true }).click();
  await page.getByRole('button', { name: 'Back to study' }).click();

  await page.getByRole('button', { name: /Download session/ }).waitFor();
  const sessionText = await page.getByRole('button', { name: /Download session/ }).innerText();
  assert.match(sessionText, /2 games/);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: /Download session/ }).click();
  const pgn = readFileSync(await (await downloadPromise).path(), 'utf8');
  assert.equal((pgn.match(/\[Event /g) || []).length, 2, 'one session file holds both practice games');
  assert.ok(pgn.includes('Motif Studio practice'));
  console.log(`Study session passed: ${firstOpponent} -> ${secondOpponent}, 2 games in one download.`);
  assert.deepEqual(errors, [], errors.join('\n'));
} finally {
  await browser.close();
}
