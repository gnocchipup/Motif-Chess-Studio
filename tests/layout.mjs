import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { boot, routeBuild, navigate } from './boot.mjs';

mkdirSync('test-artifacts', { recursive: true });
const url = process.env.TEST_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch({ headless: true });

try {
  for (const [w, h] of [[1440, 900], [1366, 768], [1280, 800], [1920, 1080]]) {
    const page = await browser.newPage({ viewport: { width: w, height: h } });
    await routeBuild(page);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await boot(page);
    await page.waitForTimeout(450);
    const playScroll = await page.evaluate(() => ({
      scrollH: document.documentElement.scrollHeight,
      innerH: window.innerHeight,
      topStrip: document.querySelectorAll('.top-strip').length,
    }));
    console.log(`${w}x${h} Play (setup): scrollHeight=${playScroll.scrollH} innerHeight=${playScroll.innerH} overflow=${playScroll.scrollH - playScroll.innerH}px topStrip=${playScroll.topStrip}`);
    if (w === 1440 && h === 900) await page.screenshot({ path: 'test-artifacts/layout-play-1440x900.png' });
    if (w === 1366 && h === 768) await page.screenshot({ path: 'test-artifacts/layout-play-1366x768.png' });

    await navigate(page, 'Data & storage');
    await page.waitForTimeout(450);
    const storageScroll = await page.evaluate(() => ({
      scrollH: document.documentElement.scrollHeight,
      innerH: window.innerHeight,
    }));
    console.log(`${w}x${h} Storage: scrollHeight=${storageScroll.scrollH} innerHeight=${storageScroll.innerH} overflow=${storageScroll.scrollH - storageScroll.innerH}px`);
    if (w === 1440 && h === 900) await page.screenshot({ path: 'test-artifacts/layout-storage-1440x900.png' });
    if (w === 1366 && h === 768) await page.screenshot({ path: 'test-artifacts/layout-storage-1366x768.png' });

    if (playScroll.scrollH > playScroll.innerH) throw new Error(`Play overflows on ${w}x${h} (${playScroll.scrollH} > ${playScroll.innerH})`);
    if (storageScroll.scrollH > storageScroll.innerH) throw new Error(`Storage overflows on ${w}x${h} (${storageScroll.scrollH} > ${storageScroll.innerH})`);
    await page.close();
  }

  // Also capture active play + study + tournament + books + builder at 1440x900
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await routeBuild(page);
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await boot(page);
  const dock = page.getByRole('navigation', { name: 'Main navigation' });
  const handle = dock.getByRole('button', { name: 'Menu' });
  await page.waitForSelector('.dock:not(.expanded)', { timeout: 5000 });
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.dock-handle'), '::after').opacity === '0',
    null, { timeout: 5000 });
  await dock.hover({ position: { x: 130, y: 2 } });
  await page.waitForSelector('.dock.expanded');
  await page.mouse.move(20, 100);
  await page.keyboard.press('Escape');
  await handle.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Tactics');
  await page.keyboard.press('Escape');
  assert.equal(await handle.getAttribute('aria-expanded'), 'false');
  assert.ok(await handle.evaluate(el => el === document.activeElement));
  const desktopTitle = await page.locator('h1').boundingBox();
  await page.getByRole('button', { name: 'Start game' }).click();
  await page.getByRole('gridcell', { name: /^e2, white pawn/ }).click();
  await page.getByRole('gridcell', { name: 'e4' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.move-cell').length >= 2, null, { timeout: 10000 });
  const inPlayScroll = await page.evaluate(() => ({ scrollH: document.documentElement.scrollHeight, innerH: window.innerHeight }));
  console.log(`1440x900 Play (active game): scrollHeight=${inPlayScroll.scrollH} innerHeight=${inPlayScroll.innerH} overflow=${inPlayScroll.scrollH - inPlayScroll.innerH}px`);
  if (inPlayScroll.scrollH > inPlayScroll.innerH) throw new Error(`Active Play overflows on 1440x900 (${inPlayScroll.scrollH} > ${inPlayScroll.innerH})`);
  await page.screenshot({ path: 'test-artifacts/layout-play-active.png' });

  await navigate(page, 'PGN / FEN study');
  await page.getByRole('button', { name: /Use an example/ }).click();
  await page.waitForTimeout(450);
  await page.screenshot({ path: 'test-artifacts/layout-study.png' });

  await navigate(page, 'Tournament');
  await page.getByRole('heading', { name: 'Tournament', level: 1 }).waitFor();
  const tournamentTitle = await page.locator('h1').boundingBox();
  assert.deepEqual([tournamentTitle.x, tournamentTitle.y], [desktopTitle.x, desktopTitle.y]);
  await page.waitForTimeout(450);
  const tourneyScroll = await page.evaluate(() => ({ scrollH: document.documentElement.scrollHeight, innerH: window.innerHeight }));
  console.log(`1440x900 Tournament (initial): scrollHeight=${tourneyScroll.scrollH} innerHeight=${tourneyScroll.innerH}`);
  await page.screenshot({ path: 'test-artifacts/layout-tournament.png' });

  await navigate(page, 'Opening books');
  await page.waitForTimeout(450);
  const booksScroll = await page.evaluate(() => ({ scrollH: document.documentElement.scrollHeight, innerH: window.innerHeight }));
  console.log(`1440x900 Books: scrollHeight=${booksScroll.scrollH} innerHeight=${booksScroll.innerH}`);
  await page.screenshot({ path: 'test-artifacts/layout-books.png' });

  // Builder: the quality sliders must exist, the tactical-engine switch must be there, and the breadth
  // labels must stay ply-based.
  await navigate(page, 'Bot library');
  await page.getByRole('button', { name: 'New bot', exact: true }).click();
  await page.waitForTimeout(500);
  const builder = await page.evaluate(() => ({
    sliders: [...document.querySelectorAll('.slider-title label')].map((el) => (el.textContent || '').trim()),
    qualityCards: document.querySelectorAll('.sf-fit-card').length,
    engines: [...document.querySelectorAll('.tactical-engine-toggle button')].map((el) => (el.textContent || '').trim()),
  }));
  const required = ['Quality fidelity', 'Play better than them', 'Blunder realism', 'Motif vs Stockfish'];
  for (const label of required) {
    if (!builder.sliders.includes(label)) throw new Error(`Builder is missing the "${label}" slider: ${builder.sliders.join(' | ')}`);
  }
  if (!builder.engines.some((label) => label.startsWith('A')) || !builder.engines.some((label) => label.startsWith('B'))) {
    throw new Error(`Builder is missing the tactical engine switch: ${builder.engines.join(' | ')}`);
  }
  const breadth = builder.sliders.filter((label) => label.startsWith('Breadth'));
  if (!breadth.some((label) => /ply \d/.test(label))) throw new Error(`Breadth labels lost their ply numbers: ${breadth.join(' | ')}`);
  if (/\b(opening|middlegame|endgame|phase)\b/i.test(breadth.join(' '))) throw new Error(`Breadth labels still mention game phases: ${breadth.join(' | ')}`);
  console.log(`1440x900 Builder: ${builder.sliders.length} sliders, quality cards=${builder.qualityCards}, engines=${builder.engines.join('/')}`);
  await page.screenshot({ path: 'test-artifacts/layout-builder.png' });

  // Check the grouped menu with a fresh page, outside the compact live-game layout.
  const phone = await browser.newPage({ hasTouch: true, viewport: { width: 360, height: 800 } });
  await routeBuild(phone);
  await phone.goto(url, { waitUntil: 'domcontentloaded' });
  await boot(phone);
  const navigation = phone.getByRole('navigation');
  const menu = navigation.getByRole('button', { name: 'Menu' });
  await menu.tap();
  await navigation.getByRole('button', { name: 'Train' }).tap();
  assert.deepEqual(await navigation.getByRole('group', { name: 'Train' }).getByRole('button').allTextContents(),
    ['Tactics', 'Game analysis', 'Position Motif DB', 'PGN / FEN study']);
  await navigation.getByRole('button', { name: 'Bots' }).tap();
  assert.deepEqual(await navigation.getByRole('group', { name: 'Bots' }).getByRole('button').allTextContents(),
    ['Tournament', 'Bot library', 'Bot builder v2', 'Opening books']);
  await phone.keyboard.press('Escape');
  assert.equal(await menu.getAttribute('aria-expanded'), 'false');
  const anchors = () => phone.locator('.brand, h1').evaluateAll(nodes => nodes.map(n => {
    const { x, y } = n.getBoundingClientRect();
    return [x, y];
  }));
  const start = await anchors();
  for (const name of ['Tactics', 'Game analysis', 'Position Motif DB', 'PGN / FEN study', 'Tournament',
    'Bot library', 'Bot builder v2', 'Opening books', 'Lichess Stats', 'Data & storage', 'Play a game']) {
    await navigate(phone, name);
    await phone.getByRole('heading', { name, level: 1, exact: true }).waitFor();
    assert.deepEqual(await anchors(), start, name);
    assert.equal(await menu.getAttribute('aria-expanded'), 'false');
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.offsetWidth), 0, name);
  }
  await phone.close();

  for (const [mw, mh] of [[390, 844], [360, 800]]) {
    await page.setViewportSize({ width: mw, height: mh });
    await navigate(page, 'Play a game');
    await page.waitForTimeout(350);
    const mob = await page.evaluate(() => ({ scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth }));
    console.log(`${mw}x${mh} Mobile width: scrollWidth=${mob.scrollW} innerWidth=${mob.innerW}`);
    if (mob.scrollW > mob.innerW) throw new Error(`Horizontal overflow on ${mw}x${mh}: ${mob.scrollW} > ${mob.innerW}`);
  }
  await page.close();
} finally {
  await browser.close();
}
