import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { boot } from './boot.mjs';

const browser = await chromium.launch();
const url = process.env.TEST_URL || 'http://127.0.0.1:5173';
const errors = [];
async function openPage(context) {
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', e => errors.push(e.message));
  if (process.env.TEST_BUILD) {
    await page.route(url + '/**', route => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: process.env.TEST_BUILD + (path === '/' ? '/index.html' : path) });
    });
  }
  await page.goto(url);
  await boot(page);
  return page;
}

try {
  const context = await browser.newContext();
  const page = await openPage(context);
  const click = name => page.getByRole('button', {name, exact: true}).click();

  // A late bestmove from the stopped worker must not resolve the restarted search.
  await click('White');
  await click('Start game');
  await click('Lichess Stats');
  let warning = '';
  page.once('dialog', dialog => { warning = dialog.message(); return dialog.dismiss(); });
  await click('Connect Lichess');
  assert.match(warning, /in progress/);
  await click('Play a game');
  page.on('dialog', d => d.accept());
  await page.getByRole('gridcell', { name: /^e2, white pawn/ }).click();
  await page.getByRole('gridcell', { name: 'e4', exact: true }).click();
  await click('Resign');
  await page.evaluate(() => {
    window.engines = [];
    window.Worker = class {
      constructor() { window.engines.push(this); }
      reply(data) { this.onmessage({data}); }
      postMessage(command) {
        if (command === 'uci') this.reply('uciok');
        if (command === 'isready') this.reply('readyok');
        if (command.startsWith('go depth')) this.started = true;
      }
      terminate() { this.dead = true; }
    };
  });
  await page.getByRole('button', {name: /Analyze Game/}).click();
  await page.waitForFunction(() => window.engines[0]?.started);
  await click('Stop');
  await page.getByRole('button', {name: /Re-run SF19/}).click();
  await page.waitForFunction(() => window.engines[1]?.started);
  assert.equal(await page.evaluate(() => {
    window.engines[0].reply('bestmove e2e4');
    return window.engines[0].dead;
  }), true);
  await click('Stop');

  // A readable handle store must not enable autosave after a library read fails.
  await page.addInitScript(() => {
    window.handleReads = 0;
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key) {
      if (this.name === 'handles') window.handleReads++;
      return get.call(this, key);
    };
    IDBObjectStore.prototype.getAll = () => { throw new Error('fixture read failure'); };
  });
  await page.reload();
  await boot(page);
  await page.getByText(/Linked autosave is suspended/).waitFor();
  assert.equal(await page.evaluate(() => window.handleReads), 0);
  assert.deepEqual(errors, []);
  console.log('Repair browser checks passed');
} finally { await browser.close(); }
