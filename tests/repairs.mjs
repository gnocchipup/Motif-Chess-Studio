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
  const second = await openPage(context);
  await second.getByRole('button', { name: 'Data & storage' }).click();
  await second.getByLabel('USERNAME').fill('changedElsewhere');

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
  await second.getByRole('button', {name: 'Save name'}).click();
  await second.getByText(/Username set to/).waitFor();
  await second.reload();
  await boot(second);
  await second.getByRole('button', { name: 'Data & storage' }).click();
  assert.equal(await second.getByLabel('USERNAME').inputValue(), 'changedElsewhere');
  assert.equal(await second.locator('.profile-rating strong').last().textContent(), '1');
  await second.close();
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

  // Force a synchronous put failure after the existing library has been cleared in the transaction.
  await click('Data & storage');
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (this.name === 'meta' && value.key === 'user') throw new Error('fixture restore failed');
      return put.call(this, value, ...args);
    };
  });
  await page.locator('input[accept=".json,application/json"]').setInputFiles({
    name: 'empty.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
      format: 'motif-chess-studio', version: 2, bots: [], books: [], user: {username: 'replacement'},
    })),
  });
  await page.getByText('fixture restore failed').waitFor();
  await page.reload();
  await boot(page);
  assert.ok(await page.locator('#opponent-select option').count() > 0);
  await click('Data & storage');
  assert.equal(await page.getByLabel('USERNAME').inputValue(), 'changedElsewhere');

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
