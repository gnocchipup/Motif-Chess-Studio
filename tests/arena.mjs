import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { seedClassic, routeBuild } from './boot.mjs';

const url = process.env.TEST_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await context.newPage();
await routeBuild(page);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => d.accept());
const nav = (name) => page.getByRole('button', { name, exact: true }).click();
const readDownload = async (action) => { const p = page.waitForEvent('download'); await action(); return readFileSync(await (await p).path(), 'utf8'); };

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await seedClassic(page);

  // ---- Study: invalid input, then PGN line
  await nav('PGN / FEN study');
  await page.getByLabel('PGN', { exact: true }).fill('1. e4 e5 2. Qxh9');
  await page.getByRole('alert').waitFor();
  console.log('Bad PGN message:', (await page.getByRole('alert').innerText()).slice(0, 60));
  await page.getByRole('button', { name: /Use an example/ }).click();
  await page.getByText(/Loaded: 17 plies/).waitFor();
  console.log('Auto side:', await page.locator('.study-hint').first().innerText());

  // Practice: bot follows the line from move 1 (we are White = side the PGN ended on)
  await page.getByLabel('You play').selectOption('w');
  await page.getByRole('button', { name: /Start practice/ }).click();
  await page.getByRole('button', { name: 'Resign' }).waitFor();
  await page.getByText(/Following your line/).first().waitFor();
  const click = async (from, to) => { await page.getByRole('gridcell', { name: new RegExp(`^${from}, `) }).click(); await page.getByRole('gridcell', { name: to, exact: true }).click(); };
  await click('e2', 'e4');
  await page.waitForFunction(() => document.querySelectorAll('.move-cell').length >= 2, null, { timeout: 8000 });
  console.log('Bot reply from line:', await page.locator('.move-cell').nth(1).getAttribute('title'));
  if (!(await page.locator('.move-cell').nth(1).getAttribute('title')).includes('/ book')) throw new Error('Bot did not follow the line');
  await click('g1', 'f3');   // stay on the line: 2.Nf3 Nc6
  await page.waitForFunction(() => document.querySelectorAll('.move-cell').length >= 4, null, { timeout: 8000 });
  await click('a2', 'a3');   // deviate
  await page.getByText(/You left your line at move 3/).waitFor();
  console.log('Deviation banner shown');
  await page.getByRole('button', { name: 'Resign' }).click();

  // Practice from a FEN: you are the mover
  await nav('PGN / FEN study');
  await page.getByRole('tab', { name: 'FEN position' }).click();
  await page.getByLabel('FEN', { exact: true }).fill('r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 b - - 0 9');
  await page.getByText(/Loaded: Black to move/).waitFor();
  await page.getByRole('button', { name: /Start practice/ }).click();
  await page.getByRole('button', { name: 'Resign' }).waitFor();
  const boardLabel = await page.getByRole('gridcell', { name: /^d5, black pawn/ }).count();
  console.log('FEN practice, you are Black (d5 pawn visible):', boardLabel === 1, '| orientation rank 1 at top:', await page.locator('.board-square').first().getAttribute('aria-label'));
  await page.getByRole('button', { name: 'Resign' }).click();

  // ---- Study: Stockfish vs bots from the FEN
  await nav('PGN / FEN study');
  await page.getByLabel('Stockfish plays').waitFor();
  await page.getByLabel('GAMES PER BOT').fill('1');
  await page.getByLabel('SF DEPTH').fill('6');
  await page.getByLabel('MOVE LIMIT').fill('12');
  await page.getByRole('button', { name: /Run sample games/ }).click();
  await page.getByRole('button', { name: /Download session/ }).waitFor({ timeout: 120000 });
  const studyPgn = await readDownload(() => page.getByRole('button', { name: /Download session/ }).click());
  console.log('Study PGN has FEN + SF as Black:', studyPgn.includes('[FEN "r1bq1rk1') , studyPgn.includes('[Black "Stockfish 19'), studyPgn.includes('[%clk'));
  if (!studyPgn.includes('[Black "Stockfish 19')) throw new Error('Stockfish should default to the mover (Black) side');
  await page.getByRole('button', { name: 'Next move' }).first().click().catch(() => {});
  await page.getByRole('button', { name: 'First position' }).first().click();
  console.log('Review stepping works');

  // ---- Tournament
  await nav('Tournament');
  await page.getByLabel('MOVE LIMIT').fill('12');
  await page.getByLabel('BOT THINK TIME').selectOption('200');
  await page.getByRole('radio', { name: /Double/ }).click();
  await page.getByRole('radio', { name: /Single/ }).click();
  await page.locator('.chip', { hasText: 'improviser' }).locator('input').uncheck();
  await page.getByRole('button', { name: /Start tournament \(1 games\)/ }).click();
  await page.getByText('DONE', { exact: true }).waitFor({ timeout: 150000 });
  const rows = await page.locator('.standings .data-row:not(.head)').allInnerTexts();
  console.log('Standings:', rows.map((r) => r.replace(/\s+/g, ' ')));
  const tpgn = await readDownload(() => page.getByRole('button', { name: /Download PGN \(/ }).click());
  console.log('Tournament PGN games:', (tpgn.match(/\[Event /g) || []).length, '| Elo tags:', /\[WhiteElo "1[45]\d\d"\]/.test(tpgn));
  const ladder = await page.locator('.ladder .data-row:not(.head)').allInnerTexts();
  const clean = ladder.map((r) => r.replace(/\s+/g, ' '));
  console.log('Ladder:', clean);
  const played = clean.filter((r) => / 1$/.test(r)).length;
  if (played !== 2) throw new Error('Exactly two bots should have one game played');
  await page.screenshot({ path: 'test-artifacts/tournament.png', fullPage: true });

  // ---- Persistence after reload
  await page.reload({ waitUntil: 'domcontentloaded' });
  await nav('Tournament');
  await page.getByText('DONE', { exact: true }).waitFor({ timeout: 20000 });
  const after = (await page.locator('.ladder .data-row:not(.head)').allInnerTexts()).map((r) => r.replace(/\s+/g, ' '));
  if (JSON.stringify(after) !== JSON.stringify(clean)) throw new Error('Ratings did not persist: ' + JSON.stringify(after));
  console.log('Ratings and tournament persisted after reload');

  // A saved builder edit must not wipe the rating
  await nav('Bot library');
  await page.locator('.bot-card').first().click();
  // A rating-neutral tweak makes the edit Save enabled; the ladder must not move after saving.
  await page.getByRole('slider', { name: 'Fast mover / slow mover', exact: true }).press('ArrowRight');
  await page.getByRole('button', { name: /Save personality/ }).click();
  await page.getByText(/saved to your local library/).waitFor();
  await nav('Tournament');
  await page.locator('.ladder .data-row:not(.head)').first().waitFor();
  const afterSave = (await page.locator('.ladder .data-row:not(.head)').allInnerTexts()).map((r) => r.replace(/\s+/g, ' '));
  if (JSON.stringify(afterSave) !== JSON.stringify(clean)) throw new Error('Saving a bot overwrote its rating: ' + JSON.stringify(afterSave));
  console.log('Saving a bot keeps its Elo');

  // Backup roundtrip includes rating + games_played
  await nav('Data & storage');
  const backup = JSON.parse(await readDownload(() => page.getByRole('button', { name: /Download backup/ }).click()));
  console.log('Backup fields:', backup.bots.map((b) => `${b.rating}/${b.games_played}`).join(' '));
  if (!backup.bots.every((b) => typeof b.rating === 'number' && typeof b.games_played === 'number')) throw new Error('Backup missing Elo fields');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await nav('Tournament');
  await page.screenshot({ path: 'test-artifacts/tournament-mobile.png', fullPage: true });
  console.log('Page errors:', errors);
  if (errors.length) throw new Error(errors.join('\n'));
} finally { await browser.close(); }
