import { chromium } from 'playwright';
import { mkdirSync, readFileSync } from 'node:fs';
import { seedClassic } from './boot.mjs';

mkdirSync('test-artifacts', { recursive: true });
const browser = await chromium.launch({ headless: true });
const url = process.env.TEST_URL || 'http://127.0.0.1:5173';
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, acceptDownloads: true });
const errors = [];
page.on('dialog', (dialog) => dialog.accept());
page.on('pageerror', (error) => errors.push(error.message));

try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await seedClassic(page);
  await page.screenshot({ path: 'test-artifacts/play-desktop.png', fullPage: true });
  await page.screenshot({ path: 'test-artifacts/play-viewport.png' });
  console.log('Initial bots:', await page.locator('#opponent-select option').allTextContents());
  console.log('Engine:', await page.locator('.engine-line small').textContent());

  await page.getByRole('button', { name: 'Start game' }).click();
  await page.getByRole('gridcell', { name: /^e2, white pawn/ }).click();
  await page.getByRole('gridcell', { name: 'e4' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.move-cell').length >= 2, null, { timeout: 10000 });
  console.log('First moves:', await page.locator('.move-cell strong').allTextContents());
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'PGN', exact: true }).click();
  const download = await downloadPromise;
  const pgn = readFileSync(await download.path(), 'utf8');
  if (!pgn.includes('[%clk') || !pgn.includes('[%emt')) throw new Error('PGN lacks clock or elapsed annotations.');
  console.log('PGN annotations:', pgn.includes('[%clk'), pgn.includes('[%emt'));

  await page.getByRole('gridcell', { name: /^a2, white pawn/ }).click();
  await page.getByRole('gridcell', { name: 'a3' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.move-cell').length >= 4, null, { timeout: 25000 });
  console.log('Out-of-book move:', await page.locator('.move-cell').nth(3).getAttribute('title'));
  if (!(await page.locator('.move-cell').nth(3).getAttribute('title'))?.includes('/ motif')) throw new Error('Bot did not run the motif-selection loop.');

  await page.getByRole('button', { name: 'Resign' }).click();
  await page.getByText('You resigned.').first().waitFor();
  // The v1 builder left the sidebar; the library's "New bot" opens it in create mode.
  await page.getByRole('button', { name: 'Bot library', exact: true }).click();
  await page.getByRole('button', { name: 'New bot', exact: true }).click();
  await page.waitForTimeout(550);
  await page.screenshot({ path: 'test-artifacts/builder-desktop.png', fullPage: true });
  await page.getByPlaceholder('e.g. The Sunday Gambiteer').fill('The Archive');
  await page.locator('.source-box input[type=file]').first().setInputFiles('tests/fixtures/sample.pgn');
  await page.getByPlaceholder('Exact White / Black header name').fill('Archive');
  await page.getByLabel('RANDOM SAMPLES (X)').fill('6');
  await page.getByRole('button', { name: 'Analyze motifs' }).click();
  await page.getByText('6 positions', { exact: true }).waitFor({ timeout: 20000 });
  await page.getByLabel('TEST POSITIONS').fill('8');
  await page.getByRole('button', { name: 'Run test' }).click();
  await page.locator('.calib-report').waitFor({ timeout: 90000 });
  console.log('Calibration:', (await page.locator('.calib-report .calib-stats').first().innerText()).replace(/\n/g, ' '));
  console.log('Advice:', await page.locator('.calib-suggestions li').first().innerText());
  await page.getByRole('button', { name: 'Generate .bin' }).click();
  await page.getByText('Attached: Archive repertoire').waitFor({ timeout: 20000 });
  await page.getByRole('button', { name: 'Save personality' }).click();
  await page.getByText(/the_archive/i).first().waitFor();
  console.log('Builder profile:', await page.locator('.motif-results .motif-results-header').innerText());
  await page.getByRole('button', { name: 'Opening books' }).click();
  await page.waitForTimeout(550);
  await page.getByText('Archive repertoire', { exact: true }).waitFor();
  await page.screenshot({ path: 'test-artifacts/books-desktop.png', fullPage: true });
  await page.getByRole('button', { name: 'Data & storage' }).click();
  await page.waitForTimeout(550);
  await page.screenshot({ path: 'test-artifacts/storage-desktop.png', fullPage: true });
  const backupDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download backup' }).click();
  const backup = JSON.parse(readFileSync(await (await backupDownloadPromise).path(), 'utf8'));
  if (backup.bots.length !== 4 || backup.books.length !== 2 || typeof backup.books[0].data !== 'string') throw new Error('Workspace backup is incomplete.');
  console.log('Backup:', backup.bots.length, 'bots /', backup.books.length, 'books');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.locator('.nav-item').first().click();
  await page.waitForTimeout(550);
  await page.screenshot({ path: 'test-artifacts/play-mobile.png', fullPage: true });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('option', { name: /the_archive/i }).waitFor({ state: 'attached' });
  console.log('IndexedDB persistence: The Archive reloaded');

  const blackPage = await browser.newPage({ viewport: { width: 1000, height: 850 } });
  blackPage.on('pageerror', (error) => errors.push(error.message));
  await blackPage.goto(url, { waitUntil: 'domcontentloaded' });
  await seedClassic(blackPage);
  await blackPage.getByRole('button', { name: 'Black', exact: true }).click();
  await blackPage.getByRole('button', { name: 'Start game' }).click();
  await blackPage.waitForFunction(() => document.querySelectorAll('.move-cell').length >= 1, null, { timeout: 10000 });
  if (!(await blackPage.locator('.move-cell').first().getAttribute('title'))?.includes('/ book')) throw new Error('Bot did not open from its Polyglot book.');
  console.log('Bot playing White opened from book');
  await blackPage.close();

  const flagPage = await browser.newPage({ viewport: { width: 1000, height: 850 }, acceptDownloads: true });
  flagPage.on('pageerror', (error) => errors.push(error.message));
  await flagPage.goto(url, { waitUntil: 'domcontentloaded' });
  await seedClassic(flagPage);
  await flagPage.getByRole('button', { name: 'Game (G)' }).click();
  if (await flagPage.locator('.stage-editor').count() !== 1) throw new Error('Stage 2 was not disabled for G.');
  await flagPage.locator('.stage-editor input').first().fill('0.1');
  await flagPage.locator('.stage-editor input').nth(1).fill('0');
  await flagPage.getByRole('button', { name: 'Start game' }).click();
  await flagPage.getByText('You ran out of time.').waitFor({ timeout: 11000 });
  const flagDownloadPromise = flagPage.waitForEvent('download');
  await flagPage.getByRole('button', { name: 'PGN', exact: true }).click();
  const flagPgn = readFileSync(await (await flagDownloadPromise).path(), 'utf8');
  if (!flagPgn.includes('[Result "0-1"]') || !flagPgn.includes('[Termination "Time forfeit"]')) throw new Error('Flag result is missing from PGN.');
  console.log('Game-in-one-stage clock forfeit verified');
  await flagPage.close();

  console.log('Page errors:', errors);
  if (errors.length) throw new Error(errors.join('\n'));
} finally {
  await browser.close();
}