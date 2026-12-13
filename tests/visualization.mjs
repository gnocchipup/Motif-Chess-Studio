import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { boot, routeBuild } from './boot.mjs';

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await routeBuild(page);
  let fixture = {
    game: { pgn: '1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6' },
    puzzle: { id: 'test1', initialPly: 5, rating: 1500, themes: ['mateIn1'], solution: ['h5f7'] },
  };
  await page.route('https://lichess.org/api/puzzle/next**', route => route.fulfill({ json: fixture }));
  const button = name => page.getByRole('button', { name, exact: true });
  const panel = page.locator('.viz-panel');
  const check = async text => panel.getByText(text, { exact: true }).first().waitFor();
  const load = async () => {
    await button('New puzzle').click();
    await check('White to play');
  };
  async function open() {
    await page.goto(process.env.TEST_URL || 'http://127.0.0.1:5173');
    await boot(page);
    await button('Tactics').click();
    await panel.waitFor();
  }
  await open();
  await load();
  await check('3. Qh5');
  assert.equal(await panel.getByText(/mateIn1/).count(), 0);
  const queen = page.locator('[data-square=h5]');
  assert.equal(await queen.getAttribute('aria-label'), 'h5');
  await queen.click();
  await page.locator('[data-square=f7]').click();
  await check('1520');
  assert.equal(await queen.getAttribute('aria-label'), 'h5');
  await page.getByLabel('Plies back', { exact: true }).fill('0');
  await load();
  assert.match(await queen.getAttribute('aria-label'), /white queen/);
  const input = page.getByLabel('Your move');
  for (const move of ['Qa5', 'Qh4', 'Qxf7#']) {
    await input.fill(move);
    await input.press('Enter');
  }
  await check('Line completed in practice.');
  await check('1480');
  await open();
  await check('1480');
  await page.getByLabel('Plies back', { exact: true }).fill('4');
  await check('1520');
  await load();
  await button('Hint').click();
  await button('Reveal solution').click();
  await check('Solution revealed. Recorded as a loss.');
  await button('Reset session').click();
  await check('0 solved · 0 failed');
  await check('1499');
  fixture = {
    game: { pgn: '1. e4 e5 2. Nf3' },
    puzzle: { id: 'test2', initialPly: 2, rating: 1500, themes: [], solution: ['b8c6', 'f1c4', 'g8f6'] },
  };
  await page.getByLabel('Plies back', { exact: true }).fill('2');
  await button('New puzzle').click();
  await check('Black to play');
  await check('1… e5');
  await page.locator('[data-square=b8]').dragTo(page.locator('[data-square=c6]'));
  await check('3. Bc4');
  await check('1500');
  await input.fill('Nf6');
  await input.press('Enter');
  await check('1520');
  await page.setViewportSize({ width: 360, height: 800 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
  console.log('Visualization and per-depth persistence passed');
} finally {
  await browser.close();
}
