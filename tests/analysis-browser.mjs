import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { boot, routeBuild } from './boot.mjs';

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
  await click('Game analysis');
  await pgn.fill('1. e4 e9');
  await click('Load for replay');
  await page.locator('.ga [role=alert]').waitFor();
  await click('Use sample game');
  await page.getByRole('combobox', { name: 'Depth' }).selectOption('8');
  await click('Analyze game');
  await page.getByText(/Review complete/).waitFor({ timeout: 60000 });
  assert.equal(await page.locator('.ga-moves button').count(), 14);
  assert.equal(await page.locator('.ga-player span').count(), 2);
  await page.locator('.ga-flags button').first().click();
  await page.locator('.ga-evidence').first().click();
  await page.locator('.ga-board .board-square[aria-selected=true]').waitFor();
  await page.locator('.ga-return').click();
  await page.screenshot({ path: 'test-artifacts/analysis-review.png', fullPage: true });
  await click('Last position');
  assert.equal(await page.locator('.ga-board .ga-row strong').innerText(), '0-1');
  await click('New game');
  await page.locator('.ga input[type=file]').setInputFiles({
    name: 'black.pgn', mimeType: 'text/plain',
    buffer: Buffer.from('[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4Q3/4K3 b - - 0 27"]\n\n27... Kd7 28. Qb5+ *'),
  });
  await page.waitForFunction(() => document.querySelector('.ga textarea')?.value.includes('Kd7'));
  await click('Analyze game');
  await page.getByText(/Review complete/).waitFor({ timeout: 30000 });
  await click('First position');
  const score = page.locator('.ga-board .ga-row strong');
  assert.match(await score.innerText(), /^(\+|#)/);
  await click('Flip board');
  await page.keyboard.press('ArrowRight');
  assert.match(await score.innerText(), /^(\+|#)/);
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
  assert.match(await score.innerText(), /^-/);
  await click('Next move');
  assert.match(await score.innerText(), /^-/);
  assert.deepEqual(errors, []);
  console.log('Game analysis browser checks passed');
} catch (e) {
  console.log(errors, (await page.locator('body').innerText()).slice(0, 1300));
  throw e;
} finally {
  await browser.close();
}
