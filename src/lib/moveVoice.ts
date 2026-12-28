/// <reference types="vite/client" />
import { moveLines, moveCues } from './herald';
import { audioContext } from './sound';
import { hz } from './speech/acoustics';
import type { Id, Unit } from './speech/connected';
import { subtleVariation } from './speech/measured';
import { groupMove, phraseHybrid, prepareGroup, type Group } from './speech/pack';

// Embed the complete pack in the offline build. Partial generation stays silent.
const clips = import.meta.glob<string>('../assets/herald/*.mp3', {
  eager: true, query: '?inline', import: 'default',
});
const phrases = import.meta.glob<string>('../assets/herald/phrases/*.mp3', {
  eager: true, query: '?inline', import: 'default',
});
const available = new Set(Object.keys(phrases).map(path => path.slice(path.lastIndexOf('/')+1,-4)));
const urlFor = (id: string) => clips['../assets/herald/' + id + '.mp3'] ?? phrases['../assets/herald/phrases/' + id + '.mp3'];
const moveVoiceReady = ['check', 'mate', ...Object.keys(moveLines)].every(id => !!urlFor(id));
const decoded = new Map<Id, Promise<AudioBuffer>>();
const units = new Map<string, Promise<Unit>>();
let decoder: OfflineAudioContext | undefined;

function bytes(id: string) {
  return Uint8Array.from(atob(urlFor(id).split(',')[1]), c => c.charCodeAt(0)).buffer;
}

// Decode at the speech analysis rate regardless of the output device.
function loadUnit(group: Group) {
  const id = group.clip;
  const cached = units.get(id);
  if (cached) return cached;
  decoder ??= new OfflineAudioContext(1, 1, hz);
  const pending = decoder.decodeAudioData(bytes(id))
    .then(buffer => prepareGroup(group, buffer.getChannelData(0)))
    .catch(error => { units.delete(id); throw error; });
  units.set(id, pending);
  return pending;
}

export function createHeraldPlayer() {
  const ctx = moveVoiceReady ? audioContext() : null;
  const sources = new Set<AudioBufferSourceNode>();
  let generation = 0;
  function stop() {
    generation++;
    sources.forEach(source => source.stop());
    sources.clear();
  }
  async function move(san: string, volume: number, review: boolean) {
    if (!ctx || volume <= 0) return;
    stop();
    const current = generation;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    const ids: Id[] = moveCues(san);
    const leadIn = review ? .45 : 0;
    let buffer: AudioBuffer;
    try {
      const groups = groupMove(ids, available);
      const phrase = await Promise.all(groups.map(loadUnit));
      if (current !== generation) return;
      const { audio } = phraseHybrid(groups, phrase, 1, 1, 1, subtleVariation());
      buffer = ctx.createBuffer(1, audio.length, hz);
      buffer.getChannelData(0).set(audio);
    } catch {
      // Older browsers can still play the original pack at the device rate.
      if (current === generation) return play(ids, volume, 520, leadIn);
      return;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = volume / 100;
    source.connect(gain).connect(ctx.destination);
    sources.add(source);
    const ended = new Promise<void>(resolve => {
      source.onended = () => { sources.delete(source); resolve(); };
    });
    source.start(ctx.currentTime + leadIn, 0);
    if (review) await ended;
  }
  async function play(ids: Id[], volume: number, slotMs: number, leadIn = 0) {
    if (!ctx || volume <= 0) return;
    stop();
    const current = generation;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    const clips = await Promise.all(ids.map(async id => {
      try {
        if (!decoded.has(id)) {
          decoded.set(id, ctx.decodeAudioData(bytes(id)));
        }
        return await decoded.get(id)!;
      } catch {
        decoded.delete(id);
      }
    }));
    if (generation !== current) return;
    let when = ctx.currentTime + leadIn;
    let last: AudioBufferSourceNode | undefined;
    for (const clip of clips) {
      if (!clip) continue;
      // Drop quiet padding so short words land on the animation beats.
      const samples = clip.getChannelData(0);
      let start = 0, end = samples.length;
      while (start < end && Math.abs(samples[start]) < .007) start++;
      while (end > start && Math.abs(samples[end - 1]) < .007) end--;
      if (end <= start) continue;
      const offset = leadIn && !last ? 0 : Math.max(0, start / clip.sampleRate - .025);
      const duration = Math.min(clip.duration, end / clip.sampleRate + .06) - offset;
      const source = ctx.createBufferSource();
      sources.add(source);
      source.onended = () => sources.delete(source);
      source.buffer = clip;
      source.playbackRate.value = Math.min(1.18, Math.max(1, duration * 1000 / slotMs));
      const gain = ctx.createGain();
      gain.gain.value = volume / 100;
      source.connect(gain).connect(ctx.destination);
      source.start(when, offset, duration);
      last = source;
      when += duration / source.playbackRate.value;
    }
    if (leadIn && last) {
      const finalSource = last;
      await new Promise<void>(resolve => {
        finalSource.onended = () => {
          sources.delete(finalSource);
          resolve();
        };
      });
    }
  }
  return {
    ready: !!ctx,
    announce: (san: string, volume: number) => move(san, volume, false),
    // Give mobile audio time to switch from microphone capture to speaker output.
    readBack: (san: string, volume: number) => move(san, volume, true),
    stop,
  };
}
