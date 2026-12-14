import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { boot, routeBuild, navigate } from './boot.mjs';
import { createHash } from 'node:crypto';

const browser = await chromium.launch();
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await routeBuild(page);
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
  const reports = [];
  const windows = [];
  let challenge;
  let expired = false;
  let revocations = 0;
  page.on('pageerror', err => console.error(err));
  await page.route('https://lichess.org/**', async route => {
    const req = route.request();
    const { pathname, searchParams } = new URL(req.url());
    if (pathname === '/oauth') {
      assert.equal(searchParams.get('scope'), 'puzzle:read puzzle:write');
      challenge = searchParams.get('code_challenge');
      const callback = new URL(searchParams.get('redirect_uri'));
      callback.searchParams.set('state', searchParams.get('state'));
      callback.searchParams.set('code', 'test-code');
      return route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(callback.href)})</script>` });
    }
    if (pathname === '/api/token' && req.method() === 'DELETE') {
      assert.equal(req.headers().authorization, 'Bearer fixture');
      revocations++;
      return route.fulfill({ json: { ok: true } });
    }
    if (pathname === '/api/token') {
      const body = new URLSearchParams(req.postData());
      assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'), challenge);
      return route.fulfill({ json: { access_token: 'fixture' } });
    }
    assert.equal(req.headers().authorization, 'Bearer fixture');
    if (pathname === '/api/account') return route.fulfill({ json: { id: 'alice' } });
    if (pathname === '/api/puzzle/next') {
      assert.equal(searchParams.get('difficulty'), 'normal');
      return route.fulfill({ json: {
        game: { pgn: '1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6' },
        puzzle: { id: 'test1', initialPly: 5, rating: 1500, themes: ['mateIn1'], solution: ['h5f7'] },
      } });
    }
    if (pathname === '/api/puzzle/batch/mix') {
      assert.equal(req.method(), 'POST');
      assert.equal(searchParams.get('nb'), '0');
      reports.push(req.postDataJSON());
      return route.fulfill({ json: { rounds: [] } });
    }
    assert.equal(pathname, '/api/games/user/alice');
    if (expired) return route.fulfill({ status: 401 });
    const speed = searchParams.get('perfType');
    requests.push(speed);
    windows.push(searchParams.get('since'));
    return route.fulfill({ body: JSON.stringify({
      id: (speed + '00000000').slice(0, 8), speed, rated: true, variant: 'standard',
      createdAt: 1700000000000 + ['blitz', 'rapid', 'classical'].indexOf(speed) * 86400000,
      players: { white: { user: { id: 'alice' } }, black: {} },
      moves: 'f3 e5 g4 Qh4#', analysis: speed === 'rapid' ? [{}, {}, { judgment: { name: 'Blunder' } }] :
        speed === 'classical' ? [{}, {}, {}, {}] : undefined,
    }) + '\n' });
  });
  await page.goto(process.env.TEST_URL || 'http://127.0.0.1:5173');
  await boot(page);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await navigate(page, 'Lichess Stats');
  page.once('dialog', dialog => dialog.accept());
  const remember = page.getByLabel('Remember this device');
  assert.equal(await remember.isChecked(), false);
  await click('Connect Lichess');
  await page.getByText('@alice', { exact: true }).waitFor();
  const key = 'motif.lichess.session';
  const saved = () => page.evaluate(key => [!!sessionStorage.getItem(key), !!localStorage.getItem(key)], key);
  assert.deepEqual(await saved(), [true, false]);
  await remember.check();
  assert.deepEqual(await saved(), [false, true]);
  await remember.uncheck();
  assert.deepEqual(await saved(), [true, false]);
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
  assert.deepEqual(await metrics(), ['3 / 3', '0.67', '0.00', '0.67']);
  await click('Quarterly');
  await page.getByText('Q4 2023').waitFor();
  assert.deepEqual(await page.locator('.ls-bars b').allTextContents(), ['0.00', '0.67']);
  await click('1M');
  assert.equal((await metrics())[0], '0 / 0');
  await click('ALL');
  await click('Daily');
  assert.equal(await page.locator('.ls-volume circle').count(), 3);
  await page.setViewportSize({ width: 320, height: 780 });
  const inspect = page.getByLabel('Inspect period');
  await inspect.waitFor({ state: 'attached' });
  await inspect.press('Home');
  assert.equal(await inspect.inputValue(), '0');
  assert.ok(await page.locator('.ls-days').evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.setViewportSize({ width: 1280, height: 800 });
  const searches = await page.evaluate(() => window.searches);
  assert.ok(searches.length >= 6 && searches.every(s => s === 'go depth 20'));
  await click('Pull games');
  await page.getByText('No new games found.').waitFor();
  assert.deepEqual(await page.evaluate(() => window.searches), searches);
  assert.deepEqual(windows, [null, null, null, null, '1700000000000', '1700086400000', '1700172800000']);
  await page.reload();
  await boot(page);
  await navigate(page, 'Lichess Stats');
  await page.getByText('3 / 3', { exact: true }).waitFor();
  await page.getByLabel('Casual').uncheck();
  await click('Pull games');
  await page.getByText('No new games found.').waitFor();
  assert.deepEqual(windows.slice(-3), [null, null, null]);
  await page.getByLabel('Time control', { exact: true }).selectOption('rapid');
  assert.deepEqual(await metrics(), ['1 / 1', '1.00', '0.00', '1.00']);
  for (const width of [1440, 1024, 768, 375, 320]) {
    await page.setViewportSize({ width, height: 780 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.offsetWidth), 0, 'Overflow at ' + width);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  page.setDefaultTimeout(8000);
  await navigate(page, 'Tactics');
  await page.getByText('@alice · Unrated on Lichess').waitFor();
  const move = async value => {
    await page.getByLabel('Your move').fill(value);
    await click('Check');
  };
  await click('New puzzle');
  await move('Qxf7#');
  await page.getByText('Unrated result sent to Lichess.').waitFor();
  await click('New puzzle');
  await move('Qh4');
  assert.equal(reports.length, 1);
  await move('Qxf7#');
  await page.getByText('Unrated result sent to Lichess.').waitFor();
  await click('New puzzle');
  await click('Hint');
  await click('Reveal solution');
  await page.getByText(/Reveals stay local/).waitFor();
  assert.deepEqual(reports, [true, false].map(win => ({ solutions: [{ id: 'test1', win, rated: false }] })));
  await page.evaluate(() => sessionStorage.setItem('motif.lichess.session', JSON.stringify({ id: 'alice', token: 'fixture' })));
  await page.reload();
  await boot(page);
  await navigate(page, 'Tactics');
  await page.getByText(/disconnect and reconnect/).waitFor();
  assert.ok(await page.getByRole('button', { name: 'New puzzle' }).isDisabled());
  await navigate(page, 'Lichess Stats');
  await click('Disconnect');
  await page.waitForFunction(key => !sessionStorage.getItem(key), key);
  const connectRemembered = async () => {
    await remember.check();
    page.once('dialog', dialog => dialog.accept());
    await click('Connect Lichess');
    await page.getByText('@alice', { exact: true }).waitFor();
    assert.deepEqual(await saved(), [false, true]);
    assert.equal(await remember.isChecked(), true);
  };
  await connectRemembered();
  const other = await context.newPage();
  await routeBuild(other);
  await other.goto(process.env.TEST_URL || 'http://127.0.0.1:5173');
  await boot(other);
  await navigate(other, 'Lichess Stats');
  await other.getByText('@alice', { exact: true }).waitFor({ timeout: 5000 });
  await click('Disconnect');
  await other.getByRole('button', { name: 'Connect Lichess' }).waitFor({ timeout: 5000 });
  assert.deepEqual(await saved(), [false, false]);
  assert.equal(revocations, 2);
  await other.close();
  await connectRemembered();
  expired = true;
  await click('Pull games');
  await page.getByText('Session expired. Reconnect to Lichess.').waitFor();
  assert.deepEqual(await saved(), [false, false]);
  assert.equal(await remember.isChecked(), false);
  console.log('Lichess browser checks passed');
} finally {
  await browser.close();
}
