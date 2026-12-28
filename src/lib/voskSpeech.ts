import type { Model, KaldiRecognizer } from 'vosk-browser/dist/vosk';
import type { SpeechResult } from './localSpeech';
import { audioContext } from './sound';
import captureCode from './voiceCapture.js?raw';

const runtime = new URL('voice/vosk-0.0.8.js', document.baseURI).href;
const modelUrl = new URL('voice/vosk-model-small-en-us-0.15.tar.gz', document.baseURI).href;
const installedKey = 'motif_vosk_en_015';
let loading: Promise<Model> | undefined;
let releaseTimer: number | undefined;
let workletContext: AudioContext | undefined;

export function hasVosk() {
  try { return !!loading || localStorage.getItem(installedKey) === modelUrl; }
  catch { return !!loading; }
}

async function loadRuntime() {
  const host = window as Window & { Vosk?: { Model: typeof Model } };
  if (host.Vosk) return host.Vosk;
  // Keep the standalone engine out of the initial chess app download.
  const cache = await caches.open('motif-voice');
  let response = await cache.match(runtime);
  if (!response) {
    response = await fetch(runtime, { integrity: 'sha256-KVBFFVJul09MsFPPCIEcTeX7KnQAfApalX21DqqNXQw=' });
    if (!response.ok) throw Error('Voice runtime unavailable');
    await cache.put(runtime, response.clone());
  }
  const script = document.createElement('script');
  script.src = URL.createObjectURL(await response.blob());
  try {
    await new Promise<void>((resolve, reject) => {
      script.onload = () => resolve();
      script.onerror = reject;
      document.head.append(script);
    });
  } finally {
    script.remove();
    URL.revokeObjectURL(script.src);
  }
  return host.Vosk!;
}

async function loadModel() {
  const api = await loadRuntime();
  // Vosk extracts and persists this versioned model in IndexedDB.
  return new Promise<Model>((resolve, reject) => {
    const model = new api.Model(modelUrl, -1);
    const timeout = window.setTimeout(fail, 180000);
    let settled = false;
    function fail() {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      model.terminate();
      reject(Error('Could not load the English model'));
    }
    model.on('error', fail);
    model.on('load', () => {
      clearTimeout(timeout);
      if (!model.ready) return fail();
      settled = true;
      resolve(model);
    });
  });
}

// Reuse the worker across nearby turns, then return its memory to the browser.
function releaseLater() {
  clearTimeout(releaseTimer);
  releaseTimer = window.setTimeout(() => {
    void loading?.then(model => model.terminate(), () => {});
    loading = undefined;
  }, 90000);
}

export async function prepareVosk() {
  clearTimeout(releaseTimer);
  loading ??= loadModel();
  try {
    const model = await loading;
    try { localStorage.setItem(installedKey, modelUrl); } catch { /* session only */ }
    releaseLater();
    return model;
  } catch (error) {
    loading = undefined;
    throw error;
  }
}

const grammar = JSON.stringify([
  'pawn knight bishop rook queen king', 'a b c d e f g h', 'one two three four five six seven eight',
  'alpha bravo charlie delta echo fox trot golf hotel', 'takes captures from to promote',
  'castle king side', 'castle queen side', '[unk]',
]);

const decisionGrammar = JSON.stringify(['go', 'confirm', 'back', 'no', 'stop', 'do not', "don't", '[unk]']);

export function listenWithVosk(onStart: () => void, onFinish: (result: SpeechResult) => void, decision = false) {
  let stopped = false;
  let timer: number | undefined;
  let stream: MediaStream | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let capture: AudioWorkletNode | undefined;
  let recognizer: KaldiRecognizer | undefined;

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    window.removeEventListener('blur', cancel);
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', cancel);
    stream?.getTracks().forEach(track => track.stop());
    source?.disconnect();
    capture?.port.close();
    capture?.disconnect();
    recognizer?.remove();
    if (recognizer) releaseLater();
  }
  function finish(result: SpeechResult) {
    if (stopped) return;
    stop();
    onFinish(result);
  }
  function fail(message: string) { finish({ kind: 'error', message }); }
  function cancel() { fail('Listening stopped. Tap Retry when ready.'); }
  function visibility() { if (document.hidden) cancel(); }

  async function start() {
    // Let React dispose a probe mount before requesting any resources.
    await Promise.resolve();
    if (stopped) return;
    const ctx = audioContext();
    if (!ctx?.audioWorklet || !navigator.mediaDevices?.getUserMedia) {
      return fail('This browser cannot capture microphone audio locally.');
    }
    const model = await prepareVosk();
    if (stopped) return;
    if (workletContext !== ctx) {
      const url = URL.createObjectURL(new Blob([captureCode], { type: 'text/javascript' }));
      try { await ctx.audioWorklet.addModule(url); }
      finally { URL.revokeObjectURL(url); }
      workletContext = ctx;
    }
    if (stopped) return;
    if (document.hidden || !document.hasFocus()) return cancel();
    timer = window.setTimeout(() => fail('Listening timed out after 30 seconds.'), 30000);
    const input = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
    if (stopped) {
      input.getTracks().forEach(track => track.stop());
      return;
    }
    stream = input;
    if (document.hidden || !document.hasFocus()) return cancel();
    window.addEventListener('blur', cancel);
    input.getAudioTracks()[0].onended = cancel;
    source = ctx.createMediaStreamSource(input);
    capture = new AudioWorkletNode(ctx, 'motif-voice', { numberOfOutputs: 0 });
    capture.onprocessorerror = () => fail('Audio capture interrupted. Try again.');
    recognizer = new model.KaldiRecognizer(ctx.sampleRate, decision ? decisionGrammar : grammar);
    recognizer.on('error', () => fail('Could not recognize speech. Try again.'));
    recognizer.on('result', message => {
      if (message.event !== 'result' || !message.result.text.trim()) return;
      finish({ kind: 'transcript', text: message.result.text });
    });
    capture.port.onmessage = event => {
      if (!stopped) recognizer?.acceptWaveformFloat(event.data, ctx.sampleRate);
    };
    source.connect(capture);
    onStart();
  }

  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', cancel);
  void start().catch(error => fail(error?.name === 'NotAllowedError'
    ? 'Allow microphone access in your browser, then retry.'
    : 'Could not start Vosk. Check the offline download and microphone.'));
  return stop;
}
