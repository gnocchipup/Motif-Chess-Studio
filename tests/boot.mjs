/** Serve a built copy directly in Playwright when no local HTTP server is available. */
export async function routeBuild(page) {
  if (!process.env.TEST_BUILD) return;
  const origin = new URL(process.env.TEST_URL || 'http://127.0.0.1:5173').origin;
  await page.route(origin + '/**', route => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: process.env.TEST_BUILD + (path === '/' ? '/index.html' : path) });
  });
}

/**
 * Boot helpers shared by the browser suites.
 *
 * `data-ready` is set on <html> once the app has loaded its library, so a suite never has to guess a bot name to
 * know the app is up. That matters because the first-run library is *data* (`public/defaults/workspace.json`) and
 * changes independently of the code: the shipped personalities are fitted models, not hard-coded starters.
 */
export async function boot(page) {
  await page.locator('html[data-ready="true"]').waitFor();
}

/**
 * Load the committed three-bot fixture (the classic v1 personalities and their book) and return to Play.
 *
 * Most suites assert v1 behaviour — `· motif` move notes, the v1 builder, a three-bot ladder, a two-bot
 * tournament — so they run against this known, fast library instead of whatever the app ships to real users.
 * It is an ordinary backup file loaded through **Data & storage → Load backup JSON**, the same path a user takes.
 */
export async function seedClassic(page, file = 'tests/fixtures/classic-backup.json') {
  await boot(page);
  // Load backup JSON confirms with window.confirm; a suite that has no dialog handler would otherwise cancel it.
  const accept = (dialog) => dialog.accept().catch(() => {});
  page.once('dialog', accept);
  try {
    await navigate(page, 'Data & storage');
    await page.locator('input[accept=".json,application/json"]').setInputFiles(file);
    await page.getByText('Workspace restored from backup.').waitFor();
  } finally {
    page.off('dialog', accept);
  }
  await navigate(page, 'Play a game');
  // Return only once the restored library is rendered, so a suite can read the opponent list immediately.
  await page.locator('#opponent-select option').first().waitFor({ state: 'attached' });
}

export async function navigate(page, name) {
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const button = label => nav.getByRole('button', { name: label, exact: true });
  const touch = await page.evaluate(() => navigator.maxTouchPoints > 0);
  const activate = target => touch ? target.tap() : target.click();
  if (await button('Menu').getAttribute('aria-expanded') === 'false') {
    if (touch) await button('Menu').tap();
    else await nav.hover({ position: { x: 130, y: 2 } });
  }
  const group = ['Tactics', 'Game analysis', 'Position Motif DB', 'PGN / FEN study'].includes(name) ? 'Train'
    : ['Tournament', 'Bot library', 'Bot builder v2', 'Opening books'].includes(name) ? 'Bots' : null;
  if (group) {
    if (touch) await button(group).tap();
    else await button(group).hover();
  }
  await activate(button(name));
}
