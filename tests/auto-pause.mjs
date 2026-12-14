import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { boot, routeBuild } from './boot.mjs';

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await routeBuild(page);
  await page.addInitScript(() => {
    window.locks = 0;
    Object.defineProperty(navigator, 'wakeLock', { value: {
      async request(type) {
        if (type !== 'screen') throw new Error('Unexpected lock');
        window.locks++;
        const lock = new EventTarget();
        lock.release = async () => {
          window.locks--;
          lock.released = true;
          lock.dispatchEvent(new Event('release'));
        };
        return lock;
      },
    } });
  });
  const locks = count => page.waitForFunction(n => window.locks === n, count, { timeout: 3000 });
  await page.goto(process.env.TEST_URL || 'http://127.0.0.1:5173');
  await boot(page);
  const setting = page.getByLabel(/Auto-pause when/);
  const awake = page.getByLabel(/Keep screen awake/);
  assert.equal(await awake.isChecked(), false);
  await awake.check();
  assert.equal(await setting.isChecked(), false);
  await setting.check();
  await page.reload();
  await boot(page);
  assert.ok(await setting.isChecked());
  assert.ok(await awake.isChecked());
  await locks(0);
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Start game').click();
  await button('Pause clocks').waitFor();
  await locks(1);
  const visible = hidden => page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await visible(true);
  await button('Resume clocks').waitFor();
  await visible(false);
  await locks(0);
  await button('Resume clocks').click();
  await button('Pause clocks').waitFor();
  await locks(1);
  const clocks = () => page.locator('.player-clock').allTextContents();
  const before = await clocks();
  await page.evaluate(() => {
    const now = Date.now;
    Date.now = () => now() + 3600000;
  });
  await button('Resume clocks').waitFor();
  assert.deepEqual(await clocks(), before);
  await button('Resume clocks').click();
  await button('Pause clocks').click();
  await button('Resume clocks').waitFor();
  await locks(0);
  await page.reload();
  await boot(page);
  await setting.uncheck();
  await button('Start game').click();
  await locks(1);
  await visible(true);
  await locks(0);
  await visible(false);
  await locks(1);
  await button('Pause clocks').click();
  await locks(0);
  console.log('Auto-pause and wake lock checks passed');
} finally {
  await browser.close();
}
