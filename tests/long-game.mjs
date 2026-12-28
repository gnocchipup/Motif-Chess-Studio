import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { boot, routeBuild } from './boot.mjs';

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  await routeBuild(page);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.locks = 0;
    Object.defineProperty(navigator, 'wakeLock', { value: {
      async request() {
        if (window.denyLock) throw Error('denied');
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
    // Count real rendered speech, excluding the short piece sounds.
    window.phrases = 0;
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.buffer?.duration > .4) {
        window.phrases++;
        window.speaking = true;
        this.addEventListener('ended', () => { window.speaking = false; });
      }
      return start.apply(this, args);
    };
    window.SpeechRecognition = class {
      static async available() { return 'available'; }
      get processLocally() { return this.local; }
      set processLocally(value) { this.local = value; }
      start() {
        if (!this.local) throw Error('Remote recognition');
        window.mic = this;
        this.onstart();
      }
      abort() { window.mic = null; }
    };
  });
  const say = text => page.evaluate(transcript => {
    window.mic.onresult({ results: [{ isFinal: true, 0: { transcript } }] });
  }, text);
  const button = name => page.getByRole('button', { name, exact: true });
  const modal = page.getByRole('dialog', { name: 'Long game mode' });
  const shot = async name => {
    if (process.env.TEST_SHOTS) await page.screenshot({ path: 'test-artifacts/long-' + name + '.png' });
  };
  await page.goto(process.env.TEST_URL || 'http://127.0.0.1:5173');
  await boot(page);
  await button('3+2').click();
  await button('Start game').click();
  await button('Long game').waitFor();
  await shot('start');
  await button('Long game').tap();
  await modal.getByText('Screen awake').waitFor();
  await shot('clock');
  assert.equal(await page.evaluate(() => window.locks), 1);
  await page.locator('.long-game[data-idle=true]').waitFor();
  await page.locator('.long-game footer button').last().tap();
  await button('Pawn').waitFor();
  await shot('pad');
  await button('Pawn').tap();
  await button('e').tap();
  await button('4').tap();
  await modal.getByText('You · e4').waitFor();
  await modal.getByRole('grid').waitFor();
  await page.waitForFunction(() => window.phrases === 1);
  await shot('board');
  await modal.locator('[data-square=g1]').tap();
  assert.equal(await modal.locator('[data-square=g1]').getAttribute('aria-selected'), 'true');
  await button('Speak a move').tap();
  await modal.getByText('Listening on device').waitFor();
  await say('Knight Foxtrot three');
  await button('Play Nf3').waitFor();
  await page.waitForFunction(() => window.phrases === 2);
  assert.equal(await page.evaluate(() => Boolean(window.mic)), false);
  await modal.getByText(/Say “go”/).waitFor();
  assert.equal(await page.evaluate(() => window.speaking), false);
  await shot('voice');
  await say('back');
  await modal.getByText('Listening on device').waitFor();
  await button('Mute sounds').tap();
  await say('Knight Foxtrot three');
  await modal.getByText(/Say “go”/).waitFor();
  await say('confirm');
  await modal.getByText('You · Nf3').waitFor();
  await modal.getByRole('grid').waitFor();
  await page.setViewportSize({ width: 1280, height: 800 });
  await shot('desktop');
  await button('Hide board').click();
  await shot('desktop-clock');
  assert.equal(await page.evaluate(() => window.phrases), 2);
  await button('Speak a move').click();
  await modal.getByText('Listening on device').waitFor();
  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => !window.mic && !window.locks);
  await button('Pause clocks').waitFor();
  await page.evaluate(() => { window.denyLock = true; });
  await button('Long game').click();
  await modal.getByText('Screen may sleep').waitFor();
  await page.evaluate(() => {
    window.denyLock = false;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await modal.getByText('Screen awake').waitFor();
  await page.evaluate(() => {
    const now = Date.now;
    Date.now = () => now() + 3600000;
  });
  await modal.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => !window.locks);

  // Advance a classical game through both sides of the board timeout.
  await page.clock.install();
  await page.reload();
  await boot(page);
  await button('40/90+30').click();
  await page.getByLabel(/Keep screen awake/).check();
  await page.getByLabel(/Auto-pause when/).check();
  await button('Start game').click();
  await button('Long game').click();
  await modal.getByText('Screen awake').waitFor();
  assert.equal(await page.evaluate(() => window.locks), 1);
  await page.setViewportSize({ width: 320, height: 568 });
  await shot('classical');
  await button('Board').tap();
  const square = name => modal.locator('[data-square=' + name + ']');
  await square('e2').tap();
  // Keep ticking frequently enough to avoid auto-pause.
  for (let i = 0; i < 8; i++) await page.clock.fastForward(4000);
  assert.ok(await square('e2').isVisible());
  await square('e2').tap();
  for (let i = 0; i < 8; i++) await page.clock.fastForward(4000);
  await modal.getByRole('grid').waitFor({ state: 'hidden' });
  await page.locator('.long-game footer button').first().tap();
  await square('e2').tap();
  await square('e4').tap();
  await modal.getByText('You · e4').waitFor();
  await button('Exit long game mode').tap();
  assert.equal(await page.evaluate(() => window.locks), 1);
  await button('Long game').tap();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await modal.waitFor({ state: 'hidden' });
  await button('Resume clocks').waitFor();
  await page.waitForFunction(() => !window.locks);
  assert.deepEqual(errors, []);
  console.log('Long game clocks, wake lock, board, keypad, announcements and voice confirmation passed');
} finally {
  await browser.close();
}
