import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { boot } from './boot.mjs';

/**
 * Mass builder: the table routes, and the background-tab note appears only while the page is hidden.
 *
 * The note exists because a hidden tab is throttled (timers clamped to a second, then a minute, and the page may
 * be frozen), which made a run look like it had stopped until the tab was clicked. It is driven by
 * `document.visibilityState`, so the test fakes that property and fires the event.
 */

const url = process.env.TEST_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await boot(page);
  await page.getByRole('button', { name: 'Bot library', exact: true }).click();
  await page.locator('[aria-label="Mass create bots"]').click();
  await page.getByText('MASS BUILDER · HIDDEN').waitFor({ timeout: 10000 });

  const shell = await page.evaluate(() => ({
    note: document.querySelectorAll('.mass-note').length,
    statusHeader: [...document.querySelectorAll('th')].some((el) => (el.textContent || '').trim() === 'STATUS'),
    rows: document.querySelectorAll('tbody tr').length,
    hasPositionsField: [...document.querySelectorAll('label')].some((el) => (el.textContent || '').includes('POSITIONS/BOT')),
  }));
  console.log('Mass builder:', JSON.stringify(shell));
  if (!shell.statusHeader) throw new Error('The status column is missing');
  if (shell.rows < 6) throw new Error(`Expected the six default rows, found ${shell.rows}`);
  if (!shell.hasPositionsField) throw new Error('The POSITIONS/BOT field is missing');
  if (shell.note) throw new Error('The background-tab note must be hidden while the page is visible');

  // Fake a hidden tab: the note explains the throttling instead of leaving the run looking stuck.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.locator('.mass-note').waitFor({ timeout: 5000 });
  const note = (await page.locator('.mass-note').textContent())?.replace(/\s+/g, ' ').trim() ?? '';
  console.log('Background note:', note);
  if (!/background/i.test(note) || !/keeps going/i.test(note)) throw new Error(`Unexpected note copy: ${note}`);
  await page.screenshot({ path: 'test-artifacts/mass-builder-background.png' });

  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForFunction(() => document.querySelectorAll('.mass-note').length === 0, null, { timeout: 5000 });
  console.log('Mass builder passed: table routes, and the background-tab note follows visibility.');
} finally {
  await browser.close();
}
