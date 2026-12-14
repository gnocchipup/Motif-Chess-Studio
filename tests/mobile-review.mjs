import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { boot, routeBuild } from './boot.mjs';

/**
 * The phone game review.
 *
 * Lichess' shape: the board band — two player lines, the board, the footer, the scoresheet and the ←/→
 * arrows — is fixed at the top, and the report (analysis, charts, move list, PGN actions) scrolls in the
 * panel underneath. The point of the test is the invariant that shape exists for: **stepping through a
 * finished game can never move the board**, whichever control is used — the arrows under the board, a chip
 * in the scoresheet, a move cell, or a bar in the move-time chart.
 *
 * The move-time chart also carries the remaining-clock overlay, so that is measured here too: two
 * `.remaining-line` polylines, White above the axis and Black below it.
 */

mkdirSync('test-artifacts', { recursive: true });
const url = process.env.TEST_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
const page = await context.newPage();
await routeBuild(page);
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(error.message));
page.on('dialog', (dialog) => dialog.accept());

/** Play one legal move for the human by picking a piece that has destinations, then the first one. */
async function makeAnyHumanMove() {
  const mine = await page.evaluate(() => [...document.querySelectorAll('.board-square')]
    .filter((el) => el.querySelector('img[src*="/w"]'))
    .map((el) => el.dataset.square));
  for (const square of mine) {
    try {
      await page.locator(`[data-square="${square}"]`).click({ timeout: 3000 });
    } catch {
      continue;
    }
    const target = await page.evaluate(() => document.querySelector('.legal-dot, .legal-capture')?.closest('[data-square]')?.dataset.square ?? null);
    if (!target) continue;
    await page.locator(`[data-square="${target}"]`).click({ timeout: 3000 });
    const promotion = page.locator('.promotion-overlay');
    if (await promotion.count()) await promotion.locator('button').first().click();
    return square + target;
  }
  return null;
}

/** The board only takes a real move on the player's turn; premoves would race the bot. */
const waitForMyTurn = () => page.waitForFunction(
  () => (document.querySelector('.live-state')?.textContent || '').includes('YOUR MOVE'),
  null,
  { timeout: 20000 },
);

const boardBox = () => page.locator('.chess-board').boundingBox();
const pageScroll = () => page.evaluate(() => ({
  documentTop: document.documentElement.scrollTop,
  windowY: window.scrollY,
  scrollHeight: document.documentElement.scrollHeight,
  innerHeight: window.innerHeight,
}));

/** Every control is clicked, then the board must be in exactly the same place and the page must not have scrolled. */
async function boardMustNotMove(action, what) {
  const before = await boardBox();
  const scrollBefore = await pageScroll();
  await action();
  const after = await boardBox();
  const scrollAfter = await pageScroll();
  assert.ok(before && after, `${what}: the board is not on the page`);
  assert.ok(Math.abs(before.x - after.x) < 0.5 && Math.abs(before.y - after.y) < 0.5,
    `${what} moved the board: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
  assert.equal(scrollAfter.documentTop, scrollBefore.documentTop, `${what} scrolled the page`);
  assert.equal(scrollAfter.windowY, scrollBefore.windowY, `${what} scrolled the window`);
  return after;
}


try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await boot(page);
  await page.getByRole('button', { name: '3+2' }).click();
  await page.getByRole('button', { name: 'Start game' }).click();
  await page.locator('.mobile-move-strip').waitFor();

  // Three plies, so there is something to step back through.
  for (let plies = 0; plies < 3; plies++) {
    const before = await page.evaluate(() => document.querySelectorAll('.strip-move').length);
    await waitForMyTurn();
    if (!await makeAnyHumanMove()) break;
    await page.waitForFunction((count) => document.querySelectorAll('.strip-move').length > count, before, { timeout: 15000 });
  }
  const totalPlies = await page.evaluate(() => document.querySelectorAll('.strip-move').length);
  assert.ok(totalPlies >= 2, `the game needs at least two plies to review, played ${totalPlies}`);

  // Resign: the finished game is what becomes the phone review.
  await page.getByRole('button', { name: 'Resign' }).click();
  await page.locator('.mobile-review-bar').waitFor({ timeout: 15000 });

  const shell = await page.evaluate(() => ({
    header: document.querySelectorAll('.page-header').length,
    strip: document.querySelectorAll('.mobile-move-strip').length,
    reviewBar: document.querySelectorAll('.mobile-review-bar').length,
    arrows: document.querySelectorAll('.mobile-review-bar .history-arrows button').length,
    panel: document.querySelectorAll('.match-panel').length,
    charts: document.querySelectorAll('.game-charts').length,
    ply: (document.querySelector('.review-ply')?.textContent || '').trim(),
  }));
  console.log('Review shell:', JSON.stringify(shell));
  assert.equal(shell.header, 0, 'the page header is not part of the phone review');
  assert.equal(shell.strip, 1, 'the scoresheet strip stays under the board');
  assert.equal(shell.reviewBar, 1, 'the review bar (the step controls) is missing');
  assert.equal(shell.arrows, 4, `expected four arrows, found ${shell.arrows}`);
  assert.equal(shell.panel, 1, 'the report panel must still be there');
  assert.ok(shell.charts >= 1, 'the charts belong to the review');
  assert.ok(shell.ply.length > 0, 'the review bar must name the ply on the board');

  // The page itself cannot scroll: the panel below the board is the only scroll container.
  const fit = await pageScroll();
  console.log('Page fit:', JSON.stringify(fit));
  assert.ok(fit.scrollHeight <= fit.innerHeight + 1, `the review page must not scroll: ${fit.scrollHeight} > ${fit.innerHeight}`);
  assert.equal(fit.windowY, 0, 'the review starts at the top of the page');

  // The arrows sit at the lower right, under the board.
  const board = await boardBox();
  const frame = await page.locator('.board-frame').boundingBox();
  const arrows = await page.locator('.mobile-review-bar .history-arrows').boundingBox();
  console.log('Board band:', JSON.stringify({ board, frame, arrows }));
  assert.ok(arrows.x + arrows.width <= frame.x + frame.width + 1, "the arrows must not pass the board's right edge");
  assert.ok(arrows.x + arrows.width >= frame.x + frame.width - 24, `the arrows belong at the lower right, not at x=${arrows.x}`);
  assert.ok(arrows.y > board.y + board.height, 'the arrows belong under the board');


  // Stepping with the arrows: the board does not move, and the plies step back one at a time.
  const latestLabel = await page.locator('.review-ply').innerText();
  await boardMustNotMove(() => page.getByRole('button', { name: 'Step back one move' }).click(), 'stepping back');
  await page.getByText(/VIEWING PLY/).waitFor();
  const firstBack = await page.locator('.review-ply').innerText();
  assert.notEqual(firstBack, latestLabel, 'stepping back must change the ply the review names');
  await boardMustNotMove(() => page.getByRole('button', { name: 'Jump to the first position' }).click(), 'jumping to the start');
  assert.match(await page.locator('.review-ply').innerText(), /Starting position/i);
  await boardMustNotMove(() => page.getByRole('button', { name: 'Step forward one move' }).click(), 'stepping forward');
  await boardMustNotMove(() => page.getByRole('button', { name: 'Jump to the latest position' }).click(), 'returning to the latest position');
  await page.waitForFunction(() => !/VIEWING PLY/.test(document.querySelector('.live-state')?.textContent || ''), null, { timeout: 5000 });

  // A chip in the scoresheet is the same step, with the same promise.
  await boardMustNotMove(() => page.locator('.strip-move').first().click(), 'tapping the first scoresheet chip');
  await page.getByText(/VIEWING PLY 1 OF/).waitFor();

  // The report pane is the scroller, and scrolling it leaves the board where it is.
  const pane = await page.evaluate(() => {
    const panel = document.querySelector('.match-panel');
    return { scrollHeight: panel.scrollHeight, clientHeight: panel.clientHeight, overflowY: getComputedStyle(panel).overflowY };
  });
  console.log('Report pane:', JSON.stringify(pane));
  assert.equal(pane.overflowY, 'auto', `the report pane must own the scroll, overflow-y is ${pane.overflowY}`);
  assert.ok(pane.scrollHeight > pane.clientHeight, 'the report pane has nothing to scroll, which cannot be right');
  // A pane squeezed to a strip means the board band (or the nav) is eating the phone screen.
  assert.ok(pane.clientHeight >= 150, `the report pane needs real room, got ${pane.clientHeight}px`);
  await boardMustNotMove(async () => {
    await page.evaluate(() => { document.querySelector('.match-panel').scrollTop = 120; });
    await page.waitForTimeout(120);
  }, 'scrolling the report');

  // The move-time chart: bars are time spent, the two lines are the clock each side had left.
  assert.ok(await page.locator('.game-charts').evaluate(el => el.clientHeight >= el.querySelector('svg').clientHeight && el.clientHeight > 0),
    'The scrollable report must leave room for the move-time chart');
  await boardMustNotMove(async () => {
    await page.locator('.times-chart-svg .time-bar').first().click();
    await page.getByText(/VIEWING PLY 1 OF/).waitFor();
  }, 'clicking a move-time bar');
  const lines = await page.evaluate(() => [...document.querySelectorAll('.times-chart-svg .remaining-line')].map((el) => {
    const points = (el.getAttribute('points') || '').trim().split(/\s+/).map((pair) => pair.split(',').map(Number));
    return { color: el.dataset.color, count: points.length, ys: points.map((point) => point[1]) };
  }));
  console.log('Remaining-time lines:', JSON.stringify(lines));
  assert.equal(lines.length, 2, `expected a remaining-clock line per side, found ${lines.length}`);
  // The start, that side's own moves, and the value it keeps to the end of the chart.
  assert.ok(lines.every((line) => line.count >= 3), `each line needs the start, its moves and the end: ${JSON.stringify(lines)}`);
  const white = lines.find((line) => line.color === 'w');
  const black = lines.find((line) => line.color === 'b');
  // Mirrored inside its own half of the chart: White's clock reads above the axis (y = 42), Black's below it.
  assert.ok(white.ys.every((y) => y < 42), `White's remaining clock belongs above the axis: ${JSON.stringify(white)}`);
  assert.ok(black.ys.every((y) => y > 42), `Black's remaining clock belongs below the axis: ${JSON.stringify(black)}`);
  // Both open with (nearly) the whole clock, so the first point sits at the far edge of its own half.
  assert.ok(white.ys[0] < 12, `White's line must start at full clock: ${JSON.stringify(white)}`);
  assert.ok(black.ys[0] > 72, `Black's line must start at full clock: ${JSON.stringify(black)}`);
  // The readout carries the remaining time as well as what the move spent.
  assert.match(await page.locator('.chart-readout').innerText(), /·\s*[\d:.]+\s*left$/i, 'the readout must name the time left');

  await page.screenshot({ path: 'test-artifacts/mobile-review.png' });
  const scrollEnd = await pageScroll();
  assert.equal(scrollEnd.windowY, 0, 'nothing in the review may scroll the page');
  assert.deepEqual(pageErrors, [], pageErrors.join(' | '));
  console.log(`Mobile review ok · ${totalPlies} plies, arrows under the board, page never scrolled, ${lines.length} remaining-time lines`);
} finally {
  await browser.close();
}
