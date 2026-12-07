import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { seedClassic } from './boot.mjs';

const url = process.env.TEST_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await seedClassic(page);
  // The v1 builder left the sidebar; a v1 bot's library card opens it.
  await page.getByRole('button', { name: 'Bot library', exact: true }).click();
  await page.locator('.bot-card', { hasText: /positionalist/i }).click();
  const positionalist = page.getByRole('button', { name: /positionalist/i });
  await positionalist.click();

  const tacticalDepth = page.getByRole('slider', { name: 'Tactical depth', exact: true });
  const attackAwareness = page.getByRole('slider', { name: 'Attack awareness', exact: true });
  // The ceiling follows the tactical engine: option A searches 11 plies, option B (the default) 12.
  const maxDepth = await tacticalDepth.getAttribute('max');
  await tacticalDepth.press('End');
  await attackAwareness.press('End');
  assert.equal(await tacticalDepth.inputValue(), maxDepth);
  assert.equal(await attackAwareness.inputValue(), '100');

  await page.getByText('Try a puzzle position', { exact: true }).click();
  await page.getByRole('textbox', { name: 'PUZZLE FEN' }).fill('not a valid FEN');
  await page.getByRole('button', { name: 'Calculate', exact: true }).click();
  await page.getByRole('alert').waitFor();
  await page.getByRole('button', { name: 'Use a mate-in-two example' }).click();
  await page.getByRole('button', { name: 'Calculate', exact: true }).click();
  await page.getByText(/Verified mate in 2/).waitFor();
  const output = await page.locator('.puzzle-result').innerText();
  assert.match(output, new RegExp(`of ${maxDepth} plies reached`));
  await page.getByRole('button', { name: 'Save personality' }).click();
  await page.getByText(/saved to your local library/).waitFor();

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Bot library', exact: true }).click();
  await page.locator('.bot-card', { hasText: /positionalist/i }).click();
  await positionalist.click();
  assert.equal(await tacticalDepth.inputValue(), maxDepth);
  assert.equal(await attackAwareness.inputValue(), '100');
  assert.deepEqual(errors, []);
  console.log(`Puzzle UI, validation, and settings persistence passed. ${output.replace(/\n/g, ' | ')}`);
} finally {
  await browser.close();
}