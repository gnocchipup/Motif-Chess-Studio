// The experimental on-device API is missing from TypeScript's DOM definitions.
interface LocalRecognizer {
  processLocally: boolean;
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: () => void;
  onresult: (event: { results: SpeechRecognitionResultList }) => void;
  onerror: (event: { error: string }) => void;
  onend: () => void;
  start(): void;
  abort(): void;
}

type Options = { langs: string[]; processLocally: true };
interface SpeechAPI {
  new(): LocalRecognizer;
  available(options: Options): Promise<string>;
  install?(options: Options): Promise<boolean>;
}

const options: Options = { langs: ['en-US'], processLocally: true };

function localAPI() {
  const host = window as Window & { SpeechRecognition?: SpeechAPI; webkitSpeechRecognition?: SpeechAPI };
  return [host.SpeechRecognition, host.webkitSpeechRecognition].find(api =>
    api && 'processLocally' in api.prototype && typeof api.available === 'function');
}

export async function installEnglish() {
  return await localAPI()?.install?.(options) ?? false;
}

export type SpeechResult =
  | { kind: 'transcript'; text: string }
  | { kind: 'install' }
  | { kind: 'fallback' }
  | { kind: 'error'; message: string };

export function listenForMove(onStart: () => void, onFinish: (result: SpeechResult) => void) {
  let stopped = false;
  let recognizer: LocalRecognizer | undefined;
  let timer: number | undefined;

  function stop() {
    if (stopped) return;
    stopped = true;
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', checkVisibility);
    window.removeEventListener('pagehide', cancel);
    window.removeEventListener('blur', cancel);
    recognizer?.abort();
  }
  function finish(result: SpeechResult) {
    if (stopped) return;
    stop();
    onFinish(result);
  }
  function fail(message: string) { finish({ kind: 'error', message }); }
  function cancel() { fail('Listening stopped. Tap Retry when ready.'); }
  function checkVisibility() { if (document.hidden) cancel(); }

  async function start() {
    const api = localAPI();
    if (!window.isSecureContext) return fail('Voice moves need HTTPS or localhost.');
    if (!api) return finish({ kind: 'fallback' });
    const status = await api.available(options).catch(() => 'unavailable');
    if (stopped) return;
    if (status === 'downloadable' && api.install) return finish({ kind: 'install' });
    if (status === 'downloading') return fail('English speech pack downloading. Retry when it finishes.');
    if (status !== 'available') return finish({ kind: 'fallback' });
    if (document.hidden || !document.hasFocus()) return cancel();

    recognizer = new api();
    recognizer.processLocally = true;
    if (recognizer.processLocally !== true) return finish({ kind: 'fallback' });
    recognizer.lang = options.langs[0];
    recognizer.continuous = false;
    recognizer.interimResults = false;
    recognizer.onstart = () => {
      if (stopped) return;
      // A browser permission prompt may take focus before capture starts.
      if (!document.hasFocus() || document.hidden) return cancel();
      window.addEventListener('blur', cancel);
      onStart();
    };
    recognizer.onresult = event => {
      const result = event.results[0];
      if (result?.isFinal && result[0]) finish({ kind: 'transcript', text: result[0].transcript });
    };
    recognizer.onerror = event => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        fail('Microphone access denied. Check your browser permissions.');
      } else if (event.error === 'no-speech') {
        fail('No speech detected. Try again.');
      } else fail('Could not recognize a move offline. Try again.');
    };
    recognizer.onend = () => fail('No move heard. Try again.');
    timer = window.setTimeout(() => fail('Listening timed out after 30 seconds.'), 30000);
    recognizer.start();
  }

  document.addEventListener('visibilitychange', checkVisibility);
  window.addEventListener('pagehide', cancel);
  if (document.hidden) cancel();
  else void start().catch(() => fail('Could not start offline speech recognition.'));
  return stop;
}
