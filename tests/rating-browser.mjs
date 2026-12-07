import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { seedClassic } from './boot.mjs';

const url = process.env.TEST_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('dialog', (dialog) => dialog.accept());
const nav = (name) => page.getByRole('button', { name, exact: true }).click();
const ratingOf = async (text) => Number((await page.locator('.profile-rating strong').first().innerText()).trim());

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await seedClassic(page);

  // Bot usernames always carry the mbot_ prefix.
  await page.locator('#opponent-select option').first().waitFor({ state: 'attached' });
  const options = await page.locator('#opponent-select option').allTextContents();
  assert.ok(options.length > 0, 'the opponent list is populated');
  assert.ok(options.every((text) => text.startsWith('mbot_')), options.join(', '));
  console.log('Bot handles:', options.join(' | '));

  // Profile: set a username and confirm the reserved prefix is rejected.
  await nav('Data & storage');
  await page.getByLabel('USERNAME', { exact: true }).fill('mbot_cheat');
  await page.getByRole('button', { name: 'Save name', exact: true }).click();
  await page.getByText(/cannot start with mbot_/).waitFor();
  await page.getByLabel('USERNAME', { exact: true }).fill('tester');
  await page.getByRole('button', { name: 'Save name', exact: true }).click();
  await page.getByText('Username set to tester.').waitFor();
  const startRating = await ratingOf();
  assert.equal(startRating, 1500);

  // A PGN/FEN practice game is an exercise: it must not change the player's rating.
  await nav('PGN / FEN study');
  await page.getByRole('tab', { name: 'FEN position' }).click();
  await page.getByLabel('FEN', { exact: true }).fill('r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 b - - 0 9');
  await page.getByText(/Loaded: Black to move/).waitFor();
  await page.getByRole('button', { name: /Start practice/ }).click();
  await page.getByRole('button', { name: 'Resign' }).click();
  await nav('Data & storage');
  assert.equal(await ratingOf(), 1500, 'practice must not rate the player');

  // A full Play-tab game is rated: resigning counts as a loss.
  await nav('Play a game');
  if (await page.getByRole('button', { name: 'Start game', exact: true }).count() === 0) {
    await page.locator('.setup-collapse-btn').click();
  }
  await page.getByRole('button', { name: /Start (new )?game/ }).click();
  await page.getByRole('gridcell', { name: /^e2, white pawn/ }).click();
  await page.getByRole('gridcell', { name: 'e4', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.move-cell').length >= 1, null, { timeout: 15000 });
  await page.getByRole('button', { name: 'Resign' }).click();
  await page.getByText(/Rated game: tester/).waitFor();
  await nav('Data & storage');
  const afterLoss = await ratingOf();
  assert.ok(afterLoss < 1500, `resign should lower the player rating, got ${afterLoss}`);
  assert.equal(Number((await page.locator('.profile-rating strong').nth(1).innerText()).trim()), 1, 'one rated game');
  console.log('Rated full game: tester 1500 -> ' + afterLoss + '; practice left the rating unchanged.');

  // Gauntlet: the hero meets each selected opponent, and every involved rating updates.
  await nav('Tournament');
  await page.getByRole('radio', { name: 'Gauntlet', exact: true }).click();
  await page.getByLabel('Hero bot').selectOption({ index: 1 });
  await page.getByLabel('Games per opponent').selectOption('2');
  await page.getByLabel('MOVE LIMIT').fill('12');
  await page.getByLabel('BOT THINK TIME').selectOption('200');
  const heroLabel = await page.getByLabel('Hero bot').inputValue();
  await page.getByRole('button', { name: /Start gauntlet \(4 games\)/ }).click();
  await page.getByText('DONE', { exact: true }).waitFor({ timeout: 240000 });
  const heroRow = page.locator('.standings .data-row.hero-row');
  assert.equal(await heroRow.count(), 1);
  const standings = (await page.locator('.standings .data-row:not(.head)').allInnerTexts()).map((row) => row.replace(/\s+/g, ' '));
  assert.equal(standings.length, 3, 'hero plus two opponents appear in standings');
  console.log('Gauntlet standings:', standings);
  const games = await page.locator('.review-row').count();
  assert.equal(games, 4, 'hero plays 2 games against each of the 2 opponents');
  const ladder = (await page.locator('.ladder .data-row:not(.head)').allInnerTexts()).map((row) => row.replace(/\s+/g, ' '));
  console.log('Ladder after gauntlet:', ladder);
  assert.ok(ladder.some((row) => / 4$/.test(row)), 'the hero has four rated gauntlet games');

  // Puzzle suite runs the bot's pipeline across the bundled puzzles and records the result.
  // The v1 builder left the sidebar; a v1 bot's library card opens it (the quick-switch row then re-selects).
  await nav('Bot library');
  await page.locator('.bot-card', { hasText: /positionalist/i }).click();
  await page.locator('.saved-bot', { hasText: /positionalist/i }).click();
  await page.getByRole('button', { name: 'Run suite', exact: true }).click();
  await page.getByText(/Last run/).waitFor({ timeout: 240000 });
  const solved = await page.locator('.puzzle-results .calib-stats strong').first().innerText();
  console.log('Puzzle suite solved:', solved.trim());
  assert.match(solved, /\d+\/32/);

  // The fit slider exists and sits on the tuning card.
  assert.equal(await page.getByRole('slider', { name: 'Motif vs Stockfish', exact: true }).count(), 1);
  assert.deepEqual(errors, [], errors.join('\n'));
  console.log('Rating, gauntlet, puzzle suite, and profile checks passed. Hero: ' + heroLabel);
} finally {
  await browser.close();
}
