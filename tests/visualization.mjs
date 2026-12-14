import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { boot, routeBuild, navigate } from './boot.mjs';

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ hasTouch: true });
  page.setDefaultTimeout(5000);
  await routeBuild(page);
  let fixture = {
    game: { pgn: '1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6' },
    puzzle: { id: 'test1', initialPly: 5, rating: 1500, themes: ['mateIn1'], solution: ['h5f7'] },
  };
  await page.route('https://lichess.org/api/puzzle/next**', route => route.fulfill({ json: fixture }));
  const button = name => page.getByRole('button', { name, exact: true });
  const panel = page.locator('.visualization');
  const check = async text => panel.getByText(text, { exact: true }).first().waitFor();
  const load = async () => {
    await button('New puzzle').click();
    await check('White to play');
  };
  async function open() {
    await page.goto(process.env.TEST_URL || 'http://127.0.0.1:5173');
    await boot(page);
    await navigate(page, 'Tactics');
    await panel.waitFor();
  }
  await page.goto(process.env.TEST_URL || 'http://127.0.0.1:5173');
  await boot(page);
  for (const width of [360, 870, 871, 1440, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const board = page.locator('.view-play .board-frame');
    await board.waitFor();
    const play = await board.boundingBox();
    await navigate(page, 'Tactics');
    await panel.waitFor();
    const tactics = await panel.locator('.board-frame').boundingBox();
    assert.deepEqual(tactics, play, `Board bounds at ${width}px`);
    if (width > 870) {
      const setup = await panel.locator('.viz-settings').boundingBox();
      const sheet = await panel.locator('.viz-sheet').boundingBox();
      assert.ok(setup.x + setup.width < tactics.x && sheet.x > tactics.x + tactics.width);
    }
    await navigate(page, 'Play a game');
    await panel.waitFor({ state: 'detached' });
    await board.waitFor();
  }
  await navigate(page, 'Tactics');
  await load();
  await check('3. Qh5');
  assert.equal(await panel.getByText(/mateIn1/).count(), 0);
  const queen = page.locator('[data-square=h5]');
  const flip = button('Flip board');
  const chip = page.locator('.viz-chip');
  const center = async square => {
    const box = await square.boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  async function checkChip(point) {
    const actual = await center(chip);
    assert.ok(Math.hypot(actual.x - point.x, actual.y - point.y) < 2);
    assert.equal(await chip.evaluate(el => getComputedStyle(el).pointerEvents), 'none');
  }
  assert.equal(await flip.getAttribute('aria-pressed'), 'false');
  await flip.click();
  assert.match(await flip.innerText(), /Flipped · Black at bottom/);
  assert.equal(await flip.getAttribute('aria-pressed'), 'true');
  const origin = await center(queen);
  const middle = await center(page.locator('[data-square=e4]'));
  await page.mouse.move(origin.x, origin.y);
  await page.mouse.down();
  await checkChip(origin);
  await page.mouse.move(middle.x, middle.y);
  await checkChip(middle);
  await page.mouse.move(origin.x, origin.y);
  await page.mouse.up();
  assert.ok(await chip.isHidden());
  assert.equal(await queen.getAttribute('aria-selected'), 'false');
  await page.keyboard.press('f');
  assert.equal(await flip.getAttribute('aria-pressed'), 'false');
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
  assert.equal(await flip.innerText(), 'Black at bottom');
  await check('1… e5');
  const touch = await page.context().newCDPSession(page);
  const dispatch = (type, ...touchPoints) => touch.send('Input.dispatchTouchEvent', { type, touchPoints });
  const knight = page.locator('[data-square=b8]');
  const target = await center(page.locator('[data-square=c6]'));
  await dispatch('touchStart', await center(knight));
  await dispatch('touchMove', target);
  await checkChip(target);
  assert.match(await knight.getAttribute('aria-label'), /black knight/);
  await dispatch('touchEnd');
  assert.ok(await chip.isHidden());
  await check('3. Bc4');
  await check('1500');
  await input.fill('Nf6');
  await input.press('Enter');
  await check('1520');
  await page.setViewportSize({ width: 360, height: 800 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.offsetWidth), 0);
  console.log('Visualization and per-depth persistence passed');
} finally {
  await browser.close();
}
