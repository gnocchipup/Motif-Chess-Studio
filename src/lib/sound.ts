/**
 * The standard move sound is a piece being set down on the board.
 *
 * It is synthesised rather than shipped. The production bundle is a single `index.html`, so an audio file
 * would either inflate it or need a second request, and a knock is two cheap primitives: a band-passed
 * noise burst (the wooden "tock" of the piece) over a fast-decaying low sine (the board taking the weight).
 * A capture is the same knock, darker and heavier; castling is two light knocks in a row.
 *
 * Browsers refuse to start an AudioContext outside a gesture, so the context is created lazily and
 * `unlockMoveSound()` is called from the Start button — otherwise a bot moving first in a game where the
 * player has black would be silent on iOS until the player's first tap.
 */

export type MoveSoundKind = 'move' | 'capture' | 'castle';

let context: AudioContext | null = null;
let noise: AudioBuffer | null = null;

export function audioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!context) {
    try { context = new Ctor(); } catch { return null; }
  }
  if (context.state === 'suspended') void context.resume().catch(() => {});
  return context;
}

/** One shared noise buffer: the transient every knock is cut from. */
function noiseBuffer(ctx: AudioContext): AudioBuffer {
  if (noise) return noise;
  const length = Math.max(1, Math.floor(ctx.sampleRate * 0.2));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
  noise = buffer;
  return buffer;
}

/** One knock: `decay` seconds of noise into a band pass, with a sine thump underneath. */
function knock(ctx: AudioContext, at: number, gain: number, pitch: number, decay: number) {
  // Ramps start and end at 1e-4 because exponential ramps cannot reach (or leave) zero.
  const burst = ctx.createBufferSource();
  burst.buffer = noiseBuffer(ctx);
  const band = ctx.createBiquadFilter();
  band.type = 'bandpass';
  band.frequency.value = 1500 * pitch;
  band.Q.value = 1.1;
  const burstGain = ctx.createGain();
  burstGain.gain.setValueAtTime(0.0001, at);
  burstGain.gain.exponentialRampToValueAtTime(gain, at + 0.004);
  burstGain.gain.exponentialRampToValueAtTime(0.0001, at + decay);
  burst.connect(band).connect(burstGain).connect(ctx.destination);
  burst.start(at);
  burst.stop(at + decay + 0.02);

  const thump = ctx.createOscillator();
  thump.type = 'sine';
  thump.frequency.setValueAtTime(190 * pitch, at);
  thump.frequency.exponentialRampToValueAtTime(90 * pitch, at + decay);
  const thumpGain = ctx.createGain();
  thumpGain.gain.setValueAtTime(0.0001, at);
  thumpGain.gain.exponentialRampToValueAtTime(gain * 0.55, at + 0.006);
  thumpGain.gain.exponentialRampToValueAtTime(0.0001, at + decay);
  thump.connect(thumpGain).connect(ctx.destination);
  thump.start(at);
  thump.stop(at + decay + 0.02);
}

/** Create (or resume) the context inside a gesture, so later moves — including the bot's — are audible. */
export function unlockMoveSound(): void {
  audioContext();
}

export function playMoveSound(kind: MoveSoundKind = 'move', volume = 1): void {
  const level = Math.min(1, Math.max(0, volume));
  if (level <= 0) return;
  const ctx = audioContext();
  if (!ctx) return;
  const at = ctx.currentTime + 0.001;
  if (kind === 'capture') knock(ctx, at, 0.24 * level, 0.86, 0.07);
  else if (kind === 'castle') {
    knock(ctx, at, 0.17 * level, 1.05, 0.045);
    knock(ctx, at + 0.085, 0.17 * level, 0.92, 0.05);
  } else knock(ctx, at, 0.2 * level, 1, 0.055);
}
