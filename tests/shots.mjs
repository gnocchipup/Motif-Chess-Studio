import { chromium } from 'playwright';
const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto('http://127.0.0.1:5173', { waitUntil: 'domcontentloaded' });
await p.getByRole('option', { name: /The Positionalist/ }).waitFor({ state: 'attached' });
await p.getByRole('button', { name: 'PGN / FEN study', exact: true }).click();
await p.getByRole('button', { name: /Use an example/ }).click();
await p.waitForTimeout(700);
await p.screenshot({ path: 'test-artifacts/study.png', fullPage: true });
await b.close();
