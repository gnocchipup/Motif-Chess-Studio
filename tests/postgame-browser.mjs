import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { seedClassic, routeBuild, navigate } from './boot.mjs';

mkdirSync('test-artifacts', { recursive: true });
const url = process.env.TEST_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  permissions: ['clipboard-read', 'clipboard-write'],
});
const page = await context.newPage();
await routeBuild(page);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => d.accept());

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await seedClassic(page);
  await page.getByRole('button', { name: 'Random Match', exact: true }).waitFor();
  const board = page.locator('.board-frame');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.board-motion')).transform === 'none');
  const initial = await board.boundingBox();
  const setup = await page.locator('.setup-panel').boundingBox();
  const scoresheet = await page.locator('.scoresheet').boundingBox();
  const graph = await page.locator('.game-charts').boundingBox();
  assert.ok(setup.x + setup.width < initial.x && initial.x + initial.width < scoresheet.x);
  const contentWidth = await page.evaluate(() => document.documentElement.offsetWidth);
  assert.ok(Math.abs(initial.x + initial.width / 2 - contentWidth / 2) < 1);
  assert.ok(graph.y >= initial.y + initial.height && graph.width === initial.width);
  assert.ok(scoresheet.height <= initial.height * .81);
  assert.ok(Math.abs(scoresheet.y + scoresheet.height / 2 - initial.y - initial.height / 2) < 1);
  const clocks = page.locator('.scoresheet .player-clock');
  for (const clock of await clocks.all()) {
    assert.equal((await clock.boundingBox()).x, scoresheet.x);
  }
  const desk = await page.locator('.play-grid').boundingBox();
  assert.ok(Math.abs(initial.height / desk.height - .6) < .01);
  await page.screenshot({ path: 'test-artifacts/play-setup-random.png' });

  // Start a deterministic White game first so we can make a sharp blunder and inspect SF19 d20 markers
  await page.getByRole('button', { name: 'White', exact: true }).click();
  await page.getByRole('button', { name: 'Start game', exact: true }).click();

  assert.equal(await clocks.count(), 2);
  assert.deepEqual(await page.locator('.scoresheet').boundingBox(), scoresheet);
  // Setup should auto-collapse when play begins
  assert.equal(await page.locator('.setup-collapse-btn').getAttribute('aria-expanded'), 'false');

  // Play 1. f3 e5 2. g4?? (or 2 moves against book/bot) so there is a real eval swing
  await page.getByRole('gridcell', { name: /^f2, white pawn/ }).click();
  await page.getByRole('gridcell', { name: 'f3', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.move-cell').length >= 2, null, { timeout: 20000 });

  await page.getByRole('gridcell', { name: /^g2, white pawn/ }).click();
  await page.getByRole('gridcell', { name: 'g4', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.move-cell').length >= 3, null, { timeout: 20000 });

  // Live Move Times SVG chart is already visible while setup is collapsed
  await page.locator('.times-chart-svg .time-bar').first().waitFor();

  // Resign to enter post-game state
  const firstOpponent = (await page.locator('.match-panel-title-wrap h2').innerText()).replace(/^vs\s+/i, '').trim();
  await page.getByRole('button', { name: 'Resign', exact: true }).click();
  await page.getByRole('button', { name: 'Next Random Opponent', exact: true }).waitFor();
  await page.getByRole('button', { name: /Analyze Game \(SF19 · d20\)/ }).waitFor();

  assert.equal(await page.locator('.scoresheet-result strong').textContent(), '0-1');
  // Run SF19 d20 post-game analysis
  await page.getByRole('button', { name: /Analyze Game \(SF19 · d20\)/ }).click();
  await page.waitForFunction(
    () => document.querySelectorAll('.analysis-side-card').length === 2 && !document.querySelector('.analysis-progress-wrap'),
    null,
    { timeout: 120000 },
  );

  // Verify Advantage SVG chart & accuracy summary
  await page.locator('.eval-chart-svg polyline').waitFor();
  const sideCards = await page.locator('.analysis-side-card').allInnerTexts();
  console.log('SF19 d20 summary:', sideCards.map((t) => t.replace(/\s+/g, ' ')));
  assert.equal(sideCards.length, 2);

  // Check zero-scroll fit on post-game analyzed view at 1440x900 and 1366x768
  const fit1440 = await page.evaluate(() => ({ scrollH: document.documentElement.scrollHeight, innerH: window.innerHeight }));
  assert.ok(fit1440.scrollH <= fit1440.innerH, `Post-game 1440x900 overflow: ${fit1440.scrollH} > ${fit1440.innerH}`);
  assert.deepEqual(await board.boundingBox(), initial, 'review must preserve board position and size');
  await page.locator('.toast').waitFor({ state: 'hidden' });
  await page.screenshot({ path: 'test-artifacts/postgame-analyzed-1440.png' });

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.waitForTimeout(200);
  const fit1366 = await page.evaluate(() => ({ scrollH: document.documentElement.scrollHeight, innerH: window.innerHeight }));
  assert.ok(fit1366.scrollH <= fit1366.innerH, `Post-game 1366x768 overflow: ${fit1366.scrollH} > ${fit1366.innerH}`);
  await page.setViewportSize({ width: 1440, height: 900 });

  // Switch to Move Times tab and click bar #1 -> board & scoresheet jump to ply 1
  await page.getByRole('tab', { name: 'Move Times', exact: true }).click();
  // The chart carries the remaining-clock overlay: one line per side, drawn over the spent-time bars.
  assert.equal(await page.locator('.times-chart-svg .remaining-line').count(), 2, 'Move Times must overlay both clocks');
  await page.locator('.times-chart-svg .time-bar').first().click();
  await page.getByText(/VIEWING PLY 1 OF/).waitFor();
  await page.getByRole('tab', { name: 'Advantage', exact: true }).click();

  // Copy PGN to clipboard and verify [%eval, [%clk, and [%emt tags
  await page.getByRole('button', { name: 'Copy PGN' }).click();
  await page.getByText('PGN copied to clipboard.').waitFor();
  const copiedPgn = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(copiedPgn.includes('[%eval ') && copiedPgn.includes('[%clk ') && copiedPgn.includes('[%emt '), 'Clipboard PGN carries eval, clock, and emt');

  const plyCount = await page.locator('.move-cell').count();
  await page.getByRole('button', { name: 'Open in Game analysis' }).click();
  await page.locator('.ga-moves button, .ga [role=alert]').first().waitFor();
  assert.deepEqual(await page.locator('.ga [role=alert]').allTextContents(), []);
  assert.equal(await page.locator('.ga-moves button').count(), plyCount);
  await navigate(page, 'Play a game');

  // Click Next Random Opponent -> pairs against a different bot (no immediate rematch)
  await page.getByRole('button', { name: 'Next Random Opponent', exact: true }).click();
  await page.getByRole('button', { name: 'Resign', exact: true }).waitFor();
  const secondOpponent = (await page.locator('.match-panel-title-wrap h2').innerText()).replace(/^vs\s+/i, '').trim();
  console.log(`Matchmaking rotation: ${firstOpponent} -> ${secondOpponent}`);
  assert.notEqual(secondOpponent, firstOpponent, 'Next Random Opponent avoids immediate rematch');

  assert.deepEqual(errors, [], errors.join('\n'));
  console.log('Post-game SF19 d20 analysis, charts, Copy PGN, and random matchmaking checks passed.');
} finally {
  await browser.close();
}
