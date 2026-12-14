import { chromium } from 'playwright';
import { boot, routeBuild } from './boot.mjs';

/**
 * The phone game screen.
 *
 * Once a game starts on a narrow viewport the page header and the whole match panel are gone: the two player
 * lines (name, rating, clock), the board and a horizontal scoresheet are what is left. The newest move is
 * pinned to the right edge of that strip and the earlier ones scroll out to the left.
 *
 * The drag is driven through CDP touch events, not `mouse.down`, because a finger drag is a *pointer* stream:
 * a mouse would take the native HTML5 drag path and prove nothing about touch.
 */

const url = process.env.TEST_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true });
const page = await context.newPage();
await routeBuild(page);
/** A thrown sound or pointer handler would surface here rather than as a silent missing knock. */
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(error.message));

const strip = () => page.evaluate(() => {
  const el = document.querySelector('.mobile-move-strip');
  if (!el) return null;
  return { scrollLeft: el.scrollLeft, clientWidth: el.clientWidth, scrollWidth: el.scrollWidth, overflowX: getComputedStyle(el).overflowX };
});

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

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await boot(page);
  await page.getByRole('button', { name: '3+2' }).click();
  await page.getByRole('button', { name: 'Start game' }).click();
  await page.locator('.mobile-move-strip').waitFor();

  const shell = await page.evaluate(() => ({
    header: document.querySelectorAll('.page-header').length,
    panel: document.querySelectorAll('.match-panel').length,
    charts: document.querySelectorAll('.game-charts').length,
    lines: document.querySelectorAll('.player-line').length,
    strip: document.querySelectorAll('.mobile-move-strip').length,
    clocks: [...document.querySelectorAll('.player-clock')].map((el) => (el.textContent || '').trim()),
    ratings: [...document.querySelectorAll('.player-rating')].map((el) => (el.textContent || '').trim()),
    names: [...document.querySelectorAll('.player-identity strong')].map((el) => (el.textContent || '').trim()),
    soundToggle: document.querySelectorAll('[aria-label="Mute move sound"]').length,
  }));
  console.log('Focus shell:', JSON.stringify(shell));
  if (shell.header) throw new Error('The page header must be hidden while a game is running on a phone');
  if (shell.panel) throw new Error('The match panel must be hidden while a game is running on a phone');
  if (shell.charts) throw new Error('The move-time charts belong to the finished game, not the phone game screen');
  if (shell.lines !== 2) throw new Error(`Both player lines must stay, found ${shell.lines}`);
  if (shell.strip !== 1) throw new Error('The horizontal move strip is missing');
  if (shell.clocks.length !== 2 || shell.clocks.some((text) => !/\d/.test(text))) throw new Error(`Both clocks must be visible: ${shell.clocks.join(' / ')}`);
  if (shell.ratings.length !== 2) throw new Error(`Both ratings must be visible: ${shell.ratings.join(' / ')}`);
  if (shell.names.length !== 2) throw new Error(`Both names must be visible: ${shell.names.join(' / ')}`);
  if (!shell.soundToggle) throw new Error('The move-sound toggle is missing from the board footer');

  // A finger drag: pointer events only, so the native HTML5 drag is never involved.
  const box = async (square) => page.locator(`[data-square="${square}"]`).boundingBox();
  const e2 = await box('e2');
  const e4 = await box('e4');
  const cdp = await context.newCDPSession(page);
  const start = { x: Math.round(e2.x + e2.width / 2), y: Math.round(e2.y + e2.height / 2) };
  const end = { x: Math.round(e4.x + e4.width / 2), y: Math.round(e4.y + e4.height / 2) };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...start, id: 1 }] });
  for (let step = 1; step <= 6; step++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: Math.round(start.x + (end.x - start.x) * step / 6), y: Math.round(start.y + (end.y - start.y) * step / 6), id: 1 }],
    });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForFunction(() => document.querySelectorAll('.strip-move').length >= 1, null, { timeout: 8000 });
  const firstMove = (await page.locator('.strip-move strong').first().textContent())?.trim();
  if (firstMove !== 'e4') throw new Error(`A finger drag from e2 to e4 must play e4, played ${firstMove}`);
  console.log('Finger drag played:', firstMove);

  // Play on until the strip is wider than its box, then prove the newest move stays in view.
  let overflowed = false;
  for (let attempt = 0; attempt < 10 && !overflowed; attempt++) {
    const before = await page.evaluate(() => document.querySelectorAll('.strip-move').length);
    await waitForMyTurn();
    const played = await makeAnyHumanMove();
    if (!played) break;
    await page.waitForFunction((count) => document.querySelectorAll('.strip-move').length > count, before, { timeout: 15000 });
    const state = await strip();
    overflowed = state.scrollWidth > state.clientWidth + 4;
  }
  const geometry = await strip();
  console.log('Strip:', JSON.stringify(geometry), 'overflowed:', overflowed);
  if (!['auto', 'scroll'].includes(geometry.overflowX)) throw new Error(`The strip must scroll horizontally, overflow-x is ${geometry.overflowX}`);
  if (geometry.scrollWidth < geometry.clientWidth) throw new Error('The strip is narrower than its box, which cannot happen');
  if (!overflowed) throw new Error(`The strip never overflowed (${geometry.scrollWidth} vs ${geometry.clientWidth}), so "scroll the earlier moves out" is untested`);
  if (Math.abs(geometry.scrollLeft + geometry.clientWidth - geometry.scrollWidth) > 2) {
    throw new Error(`The newest move must be pinned to the right edge: scrollLeft=${geometry.scrollLeft} + ${geometry.clientWidth} != ${geometry.scrollWidth}`);
  }

  // Every chip sits on the same line, and the newest one is inside the visible box with the oldest pushed out.
  const chips = await page.evaluate(() => [...document.querySelectorAll('.strip-move')].map((el) => {
    const rect = el.getBoundingClientRect();
    return { top: Math.round(rect.top), left: Math.round(rect.left), right: Math.round(rect.right) };
  }));
  if (new Set(chips.map((chip) => chip.top)).size !== 1) throw new Error('The move chips wrapped onto more than one line');
  const stripBox = await page.locator('.mobile-move-strip').boundingBox();
  const newest = chips[chips.length - 1];
  if (newest.right > Math.round(stripBox.x + stripBox.width) + 1 || newest.left < Math.round(stripBox.x) - 1) {
    throw new Error(`The newest move is outside the strip: chip ${newest.left}..${newest.right} vs box ${stripBox.x}..${stripBox.x + stripBox.width}`);
  }
  if (chips[0].left >= Math.round(stripBox.x)) throw new Error('The earliest moves must scroll out to the left once the strip overflows');
  if (pageErrors.length) throw new Error(`Page errors during play: ${pageErrors.join(' | ')}`);

  await page.screenshot({ path: 'test-artifacts/mobile-play-focus.png' });
  console.log(`Mobile game screen ok · ${chips.length} moves in the strip, first ${firstMove}, overflowed ${overflowed}`);
} finally {
  await browser.close();
}
