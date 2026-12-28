import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { boot, routeBuild } from './boot.mjs';

// Exercise the real local pack without accessing a physical microphone.
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await routeBuild(page);
  const requests = [];
  page.on('request', request => {
    if (request.url().includes('/voice/')) requests.push(request.url());
  });
  page.on('pageerror', console.error);
  await page.addInitScript(() => {
    window.SpeechRecognition = window.webkitSpeechRecognition = undefined;
    navigator.mediaDevices.getUserMedia = async () => {
      window.audio ??= new AudioContext();
      window.input = window.audio.createMediaStreamDestination();
      const stream = window.input.stream;
      window.track = stream.getAudioTracks()[0];
      return stream;
    };
  });
  const button = name => page.getByRole('button', { name });
  async function open() {
    await page.goto(process.env.TEST_URL || 'http://127.0.0.1:5173');
    await boot(page);
    await button('Start game').click();
    await button('Long game').click();
  }
  async function checkCapture(speak = false) {
    await page.getByText('Listening on device').waitFor();
    assert.equal(await page.evaluate(() => window.track.readyState), 'live');
    if (speak) {
      const sample = readFileSync(new URL('../src/assets/herald/phrases/E4.mp3', import.meta.url));
      await page.evaluate(async data => {
        const source = window.audio.createBufferSource();
        source.buffer = await window.audio.decodeAudioData(Uint8Array.from(atob(data), c => c.charCodeAt(0)).buffer);
        source.connect(window.input);
        source.start(window.audio.currentTime + .3);
      }, sample.toString('base64'));
      await button('Play e4').waitFor({ timeout: 10000 });
      assert.equal(await page.evaluate(() => window.track.readyState), 'ended');
    }
    await button('Exit long game mode').click();
    await page.waitForFunction(() => window.track.readyState === 'ended');
  }
  await open();
  await button('Speak a move').click();
  await button('Download Vosk').waitFor();
  assert.deepEqual(requests, []);
  await button('Download Vosk').click();
  await page.getByText(/English is ready|Download failed/).waitFor({ timeout: 190000 });
  assert.equal(await page.locator('.voice-move h2').count(), 1, await page.locator('.voice-move').innerText());
  assert.ok(requests.some(url => url.endsWith('.js')) && requests.some(url => url.endsWith('.tar.gz')));
  await button('Start listening').click();
  await checkCapture(true);
  requests.length = 0;
  await open();
  await page.context().setOffline(true);
  await button('Speak a move').click();
  await checkCapture();
  assert.deepEqual(requests, []);
  console.log('Vosk opt-in download, offline reuse and microphone cleanup passed');
} finally {
  await browser.close();
}
