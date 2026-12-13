import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { boot } from './boot.mjs';
import { createHash } from 'node:crypto';

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  if (process.env.TEST_BUILD) {
    await page.route('http://127.0.0.1:5173/**', route => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: process.env.TEST_BUILD + (path === '/' ? '/index.html' : path) });
    });
  }
  page.setDefaultTimeout(180000);
  await page.addInitScript(() => {
    window.searches = [];
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (command, ...args) {
      if (typeof command === 'string' && command.startsWith('go depth')) window.searches.push(command);
      return send.call(this, command, ...args);
    };
  });
  const requests = [];
  const windows = [];
  let challenge;
  page.on('pageerror', err => console.error(err));
  await page.route('https://lichess.org/**', async route => {
    const req = route.request();
    const { pathname, searchParams } = new URL(req.url());
    if (pathname === '/oauth') {
      challenge = searchParams.get('code_challenge');
      const callback = new URL(searchParams.get('redirect_uri'));
      callback.searchParams.set('state', searchParams.get('state'));
      callback.searchParams.set('code', 'test-code');
      return route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(callback.href)})</script>` });
    }
    if (pathname === '/api/token') {
      const body = new URLSearchParams(req.postData());
      assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'), challenge);
      return route.fulfill({ json: { access_token: 'fixture' } });
    }
    assert.equal(req.headers().authorization, 'Bearer fixture');
    if (pathname === '/api/account') return route.fulfill({ json: { id: 'alice' } });
    assert.equal(pathname, '/api/games/user/alice');
    const speed = searchParams.get('perfType');
    requests.push(speed);
    windows.push(searchParams.get('since'));
    return route.fulfill({ body: JSON.stringify({
      id: (speed + '00000000').slice(0, 8), speed, rated: true, variant: 'standard', createdAt: 1700000000000,
      players: { white: { user: { id: 'alice' } }, black: {} },
      moves: 'f3 e5 g4 Qh4#', analysis: speed === 'rapid' ? [{}, {}, { judgment: { name: 'Blunder' } }] :
        speed === 'classical' ? [{}, {}, {}, {}] : undefined,
    }) + '\n' });
  });
  await page.goto(process.env.TEST_URL || 'http://127.0.0.1:5173');
  await boot(page);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await click('Lichess Stats');
  page.once('dialog', dialog => dialog.accept());
  await click('Connect Lichess');
  await page.getByText('@alice', { exact: true }).waitFor();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (this.name === 'meta' && value.key === 'user') {
        IDBObjectStore.prototype.put = put;
        throw new Error('fixture profile write failed');
      }
      return put.call(this, value, ...args);
    };
  });
  await click('Pull games');
  await page.getByText('fixture profile write failed').waitFor();
  assert.equal(await page.locator('.ls-metrics strong').first().textContent(), '0 / 0');
  requests.length = 0;
  await click('Pull games');
  await page.getByText('Done. Added 3 games.').waitFor();
  assert.deepEqual(requests, ['blitz', 'rapid', 'classical']);
  const metrics = () => page.locator('.ls-metrics strong').allTextContents();
  assert.deepEqual(await metrics(), ['3 / 3', '2', '0', '2']);
  const searches = await page.evaluate(() => window.searches);
  assert.ok(searches.length >= 6 && searches.every(s => s === 'go depth 20'));
  await click('Pull games');
  await page.getByText('No new games found.').waitFor();
  assert.deepEqual(await page.evaluate(() => window.searches), searches);
  assert.deepEqual(windows, [null, null, null, null, ...Array(3).fill('1700000000000')]);
  await page.reload();
  await boot(page);
  await click('Lichess Stats');
  await page.getByText('3 / 3', { exact: true }).waitFor();
  await page.getByLabel('Casual').uncheck();
  await click('Pull games');
  await page.getByText('No new games found.').waitFor();
  assert.deepEqual(windows.slice(-3), [null, null, null]);
  await page.getByLabel('Time control', { exact: true }).selectOption('rapid');
  assert.deepEqual(await metrics(), ['1 / 1', '1', '0', '1']);
  for (const width of [1440, 1024, 768, 375, 320]) {
    await page.setViewportSize({ width, height: 780 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
  console.log('Lichess browser checks passed');
} finally {
  await browser.close();
}
