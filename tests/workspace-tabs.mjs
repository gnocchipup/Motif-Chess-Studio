import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { boot, navigate, routeBuild, seedClassic } from './boot.mjs';

const url = process.env.TEST_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch();
try {
  const context = await browser.newContext();
  // Real, cloneable file handles in the isolated browser's private filesystem.
  await context.addInitScript(() => {
    window.showSaveFilePicker = async () => (await navigator.storage.getDirectory())
      .getFileHandle('backup.json', { create: true });
  });
  async function tab() {
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await routeBuild(page);
    return page;
  }

  const slow = await tab();
  const main = await tab();
  const held = Promise.withResolvers();
  await slow.route('**/defaults/workspace.json', async route => {
    await held.promise;
    await route.fallback();
  });
  await Promise.all([slow.waitForRequest('**/defaults/workspace.json'), slow.goto(url)]);
  await main.goto(url);
  await seedClassic(main);
  const opponents = async page => (await page.locator('#opponent-select option').allTextContents()).sort();
  const restored = await opponents(main);
  assert.equal(restored.length, 3);
  held.resolve();
  await boot(slow);
  assert.deepEqual(await opponents(slow), restored, 'Delayed startup should display the restored library');
  await main.reload();
  await boot(main);
  assert.deepEqual(await opponents(main), restored, 'The restored library must survive reload');

  const button = (page, name) => page.getByRole('button', { name, exact: true });
  await navigate(main, 'Data & storage');
  await navigate(slow, 'Data & storage');
  await button(main, 'New backup file').click();
  await button(slow, 'Unlink').waitFor();

  // Simulate a tab that missed the unlink event. Its scheduled write must still
  // check the persisted target after acquiring the autosave lock.
  const stale = await tab();
  await stale.addInitScript(() => {
    window.BroadcastChannel = class extends BroadcastChannel {
      constructor(name) { super(name === 'motif-backup' ? 'missed-notifications' : name); }
    };
  });
  await stale.goto(url);
  await boot(stale);
  await navigate(stale, 'Data & storage');
  await button(stale, 'Unlink').waitFor();
  async function rename(name) {
    await stale.getByLabel('USERNAME', { exact: true }).fill(name);
    await button(stale, 'Save name').click();
    await stale.getByText('Username set to ' + name + '.', { exact: true }).waitFor();
  }
  await rename('BeforeUnlink');
  await main.waitForFunction(async () => {
    const handle = await (await navigator.storage.getDirectory()).getFileHandle('backup.json');
    return JSON.parse(await (await handle.getFile()).text()).user.username === 'BeforeUnlink';
  }, null, { polling: 200 });
  await button(main, 'Unlink').click();
  await button(slow, 'New backup file').waitFor();
  await button(stale, 'Unlink').waitFor();
  const read = () => main.evaluate(async () => {
    const handle = await (await navigator.storage.getDirectory()).getFileHandle('backup.json');
    return (await handle.getFile()).text();
  });
  const original = await read();
  await rename('AfterUnlink');
  await stale.waitForTimeout(1500); // Allow the 900 ms debounce to fire.
  await stale.evaluate(() => navigator.locks.request('motif-autosave', () => {}));
  assert.ok((await read()) === original, 'A stale tab rewrote the unlinked backup');
  console.log('Delayed initialization, linked autosave and cross-tab unlink passed.');
} finally {
  await browser.close();
}
