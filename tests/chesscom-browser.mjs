import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { seedClassic } from './boot.mjs';

const url = process.env.TEST_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));

const game = (white, black, moves) => `[Event "Test"]\n[White "${white}"]\n[Black "${black}"]\n\n${moves}`;
await page.route('https://api.chess.com/**', async (route) => {
  const requestUrl = route.request().url();
  const headers = { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' };
  if (requestUrl.endsWith('/games/archives')) {
    await route.fulfill({ status: 200, headers, body: JSON.stringify({ archives: ['https://api.chess.com/pub/player/tester/games/2024/03'] }) });
  } else if (requestUrl.endsWith('/games/2024/03')) {
    await route.fulfill({
      status: 200, headers,
      body: JSON.stringify({
        games: [
          { pgn: game('Tester', 'Opp', '1. e4 e5 2. Nf3 Nc6 *'), time_class: 'blitz', rated: true },
          { pgn: game('Tester', 'Opp', '1. d4 d5 2. c4 e6 *'), time_class: 'blitz', rated: true },
          { pgn: game('Opp', 'Tester', '1. e4 c5 2. Nf3 d6 *'), time_class: 'bullet', rated: true },
        ],
      }),
    });
  } else {
    await route.fulfill({ status: 404, headers, body: '{}' });
  }
});

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await seedClassic(page);
  // The v1 builder left the sidebar; a v1 bot's library card opens it (with the chess.com source tabs).
  await page.getByRole('button', { name: 'Bot library', exact: true }).click();
  await page.locator('.bot-card', { hasText: /positionalist/i }).click();
  await page.getByRole('tab', { name: 'Chess.com', exact: true }).click();
  await page.getByPlaceholder('chess.com username').fill('tester');
  await page.getByLabel('MONTH', { exact: true }).fill('3');
  await page.getByLabel('YEAR', { exact: true }).fill('2024');
  await page.getByRole('checkbox', { name: 'Bullet' }).uncheck();
  await page.getByRole('button', { name: 'Fetch', exact: true }).click();
  await page.getByText('Games downloaded. Choose a sample size and analyze.').waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Analyze motifs' }).click();
  await page.getByText('4 positions', { exact: true }).waitFor({ timeout: 120000 });
  console.log('Chess.com month fetch + speed checkboxes passed (bullet excluded).');
  assert.deepEqual(errors, [], errors.join('\n'));
} finally {
  await browser.close();
}
