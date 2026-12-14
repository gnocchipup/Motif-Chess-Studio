import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { chromium } from 'playwright';
import { boot, routeBuild, navigate } from './boot.mjs';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1366, height: 868 } });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.setDefaultTimeout(8000);
const button = name => page.getByRole('button', { name, exact: true });
const click = name => button(name).click();
const pgn = page.getByLabel('Game PGN');
try {
  await routeBuild(page);
  await page.goto(process.env.TEST_URL || 'http://127.0.0.1:5173');
  await boot(page);
  await navigate(page, 'Game analysis');
  await pgn.fill('1. e4 e9');
  await click('Load for replay');
  await page.locator('.ga [role=alert]').waitFor();
  await click('Use sample game');
  await page.getByRole('combobox', { name: 'Depth' }).selectOption('8');
  await click('Analyze game');
  await page.getByText(/Review complete/).waitFor({ timeout: 60000 });
  assert.equal(await page.locator('.ga-moves button').count(), 14);
  assert.equal(await page.locator('.ga-moves button:not(.blunder) .move-tag').count(), 0);
  assert.equal(await page.locator('.ga-player span').count(), 2);
  await page.locator('.ga-flags button').first().click();
  await page.locator('.ga-evidence').first().click();
  await page.locator('.ga-board .board-square[aria-selected=true]').waitFor();
  await page.locator('.ga-return').click();
  await page.locator('.ga-evidence').first().click();
  await click('Game Story');
  assert.equal(await page.locator('.ga-return').count(), 0);
  await page.locator('.story-chapter.selected').waitFor();
  await click('Story Graph');
  await page.locator('.story-plot').waitFor();
  assert.equal(await page.locator('.story-evaluation').count(), 0);
  assert.equal(await page.locator('.ga-nav .ga-study').count(), 1);
  await page.waitForFunction(() => {
    const chart = document.querySelector('.ga-board .eval-chart-svg');
    return chart.clientHeight >= 130 && Math.abs(chart.viewBox.baseVal.height * chart.clientWidth / 420 - chart.clientHeight) < 1;
  });
  await click('Expand graph');
  assert.equal(await page.locator('.ga-moves').isVisible(), false);
  await click('Collapse graph');
  await click('Insights');
  for (const [width, height] of [[1081, 800], [1100, 650], [1440, 900], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    const grid = await page.locator('.ga-grid').boundingBox();
    const insights = await page.locator('.ga-insights').boundingBox();
    assert.ok(insights.width >= grid.width * 0.45 - 0.02, 'Insights width at ' + width);
    const fits = await page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollHeight <= innerHeight && root.scrollWidth <= innerWidth &&
        document.querySelector('.ga-board').lastElementChild.getBoundingClientRect().bottom <= innerHeight &&
        [...document.querySelectorAll('.ga-panel')].every(el => el.scrollWidth <= el.clientWidth);
    });
    assert.ok(fits, 'Desktop layout overflow at ' + width);
  }
  await page.screenshot({ path: 'test-artifacts/analysis-review.png', fullPage: true });
  await page.locator('.ga-moves button').nth(4).click();
  await page.locator('.ga-study').click();
  const expected = new Chess();
  expected.loadPgn('1. e4 e5 2. Nf3 Nc6 3. Bc4');
  assert.equal(await page.getByLabel('FEN', { exact: true }).inputValue(), expected.fen());
  await navigate(page, 'Game analysis');
  await page.locator('.ga-moves button').first().waitFor();
  await click('Last position');
  const score = page.locator('.ga-board .chart-readout');
  assert.match(await score.innerText(), /· 0-1/);
  await click('New game');
  await pgn.fill('1. f3 e5 2. g4 Qh4# 0-1');
  await click('Analyze game');
  await page.getByText(/Review complete/).waitFor();
  const loss = page.locator('.ga-moves button').nth(2).locator('.move-tag.loss');
  assert.equal(await loss.innerText(), 'L');
  assert.match(await loss.getAttribute('title'), /mated/);
  await click('New game');
  await page.locator('.ga input[type=file]').setInputFiles({
    name: 'black.pgn', mimeType: 'text/plain',
    buffer: Buffer.from('[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4Q3/4K3 b - - 0 27"]\n\n27... Kd7 28. Qb5+ *'),
  });
  await page.waitForFunction(() => document.querySelector('.ga textarea')?.value.includes('Kd7'));
  await click('Analyze game');
  await page.getByText(/Review complete/).waitFor({ timeout: 30000 });
  await click('First position');
  assert.match(await score.innerText(), /^Start · (\+|#)/);
  await click('Flip board');
  await page.keyboard.press('ArrowRight');
  assert.match(await score.innerText(), /^27\.\.\. Kd7.* · (\+|#)/);
  assert.match(await page.locator('.ga-nav span').innerText(), /^27\.\.\. Kd7/);
  await page.setViewportSize({ width: 360, height: 780 });
  await page.screenshot({ path: 'test-artifacts/analysis-mobile.png', fullPage: true });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await click('Reanalyze');
  await click('Stop');
  await page.getByText('Analysis stopped').waitFor();
  await click('Reanalyze');
  await page.getByText(/Review complete/).waitFor();
  await click('New game');
  await pgn.fill('[SetUp "1"]\n[FEN "4k3/4q3/8/8/8/8/8/4K3 w - - 0 27"]\n\n27. Kd2 Qb4+ *');
  await click('Analyze game');
  await page.getByText(/Review complete/).waitFor();
  await click('First position');
  assert.match(await score.innerText(), /· -/);
  await click('Next move');
  assert.match(await score.innerText(), /· -/);
  await click('Game Story');
  await page.getByText(/needs at least six/).waitFor();
  await click('New game');
  await pgn.fill('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7 11. c4 c6 12. Nc3 Qc7 13. Be3 Bb7 14. Rc1 Rac8 15. a3 Qb8 *');
  await click('Load for replay');
  await click('Game Story');
  await page.getByLabel('Detail', { exact: true }).selectOption('more');
  await page.locator('.story-chapter').nth(1).click({ position: { x: 10, y: 10 } });
  assert.equal(await page.locator('.story-chapter.selected .story-chapter-no').innerText(), '2');
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.locator('.ga-insights').screenshot({ path: 'test-artifacts/story.png' });
  await click('Story Graph');
  assert.equal(await page.locator('.story-evaluation').count(), 0);
  assert.equal(await page.locator('#story-detail').inputValue(), 'more');
  const plot = page.locator('.story-plot');
  await plot.click({ position: { x: 2, y: 10 } });
  assert.equal(await page.locator('.ga-nav span').innerText(), '1. e4');
  await page.keyboard.press('ArrowRight');
  assert.equal(await plot.getAttribute('aria-valuenow'), '2');
  await page.locator('.story-track').first().waitFor();
  await page.locator('.ga-insights').screenshot({ path: 'test-artifacts/story-graph.png' });
  await click('Last position');
  await click('Game Story');
  await page.waitForFunction(() => document.querySelector('.ga-story')?.scrollTop > 0);
  await click('Story Graph');
  await page.waitForFunction(() => document.querySelector('.ga-story')?.scrollTop === 0);
  for (const [width, height] of [[1100, 650], [390, 844], [320, 640]]) {
    await page.setViewportSize({ width, height });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
      [...document.querySelectorAll('.ga-story, .ga-insights')].every(el => el.scrollWidth <= el.clientWidth)), 'Graph overflow at ' + width);
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await click('New game');
  const long = new Chess();
  for (let i = 0; i < 50; i++) for (const move of ['Nf3', 'Nf6', 'Ng1', 'Ng8']) long.move(move);
  await pgn.fill(long.pgn());
  await click('Load for replay');
  await click('Story Graph');
  await click('Last position');
  await plot.waitFor();
  assert.equal(await plot.getAttribute('aria-valuenow'), '200');
  assert.deepEqual(errors, []);
  console.log('Game analysis browser checks passed');
} catch (e) {
  console.log(errors, (await page.locator('body').innerText()).slice(0, 1300));
  throw e;
} finally {
  await browser.close();
}
