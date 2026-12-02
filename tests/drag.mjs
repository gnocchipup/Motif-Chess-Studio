import { chromium } from 'playwright';
const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto('http://127.0.0.1:5173', { waitUntil: 'domcontentloaded' });
await p.getByRole('option', { name: /positionalist/i }).waitFor({ state: 'attached' });
await p.getByRole('button', { name: 'Start game' }).click();
await p.getByRole('gridcell', { name: /^d2, white pawn/ }).dragTo(p.getByRole('gridcell', { name: 'd4' }));
await p.waitForFunction(() => document.querySelectorAll('.move-cell').length >= 1, null, { timeout: 8000 });
console.log('Drag move:', await p.locator('.move-cell strong').first().textContent());
await b.close();
