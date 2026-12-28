import { analyse, hybrid, hz, rms, type Model } from './acoustics.ts'
import type { MoveLine } from '../herald.ts'

export type Id = MoveLine | 'check' | 'mate'
export type Unit = { id: Id, pcm: Float32Array, model: Model }

export function trim(x: Float32Array, baseline: boolean) {
  let a = 0, b = x.length
  while (a < b && Math.abs(x[a]) < .007) a++
  while (b > a && Math.abs(x[b-1]) < .007) b--
  if (a === b) throw Error('Silent reference')
  return x.slice(Math.max(0, a - (baseline ? 400 : 160)), b + (baseline ? 960 : 240))
}

export function prepareUnit(id: Id, samples: Float32Array): Unit {
  const pcm = trim(samples, true)
  return { id, pcm, model: analyse(trim(pcm, false)) }
}

export function level(audio: Float32Array) {
  const gain = .075 / Math.max(.001, rms(audio))
  for (let j = 0; j < audio.length; j++) audio[j] = .98 * Math.tanh(audio[j] * gain)
}

const samples = (ms: number) => Math.round(ms * hz / 1000)
const square = (a: Id, b: Id) => a.startsWith('file') && b.startsWith('rank')

// Negative times are overlaps. Keep stops and vowel-on-vowel boundaries
// shorter than fricative transitions so the second sound remains distinct.
export function boundary(left: Id, right: Id) {
  if (right === 'check') return 145
  if (left === 'check' && right === 'mate') return -94
  if (left === 'takes') return 64
  if (right === 'takes') return left === 'queen' || left === 'movePawn' ? -63 : -24
  if (square(left, right)) {
    if (right === 'rank8' || right === 'rank2') return -19
    if (left === 'fileF' && (right === 'rank6' || right === 'rank7')) return -85
    return -39
  }
  if (right === 'promotes') return 85
  if (left === 'promotes') return -23
  return 24
}

// Find sustained sound at each edge, retaining quiet consonants. Isolated
// samples above the normal trimming threshold can otherwise leave a long gap.
function active(x: Float32Array) {
  const block = samples(4)
  const threshold = Math.max(.0008, rms(x) * .034)
  let a = 0, b = x.length
  while (a + block < b && rms(x.subarray(a,a+block)) < threshold) a += block
  while (b - block > a && rms(x.subarray(b-block,b)) < threshold) b -= block
  return x.subarray(Math.max(0,a-block), b+block)
}

function voicedPitch({model}: Unit) {
  const values = model.frames.filter(f => f[2] > .6 && f[0] > .01).map(f => f[1]).sort((a,b) => a-b)
  return values[Math.floor(values.length / 2)]
}

export type Delivery = (index: number, durationMs: number) => {
  pace: number
  accent: number
  semitones: (fraction: number) => number
  gapMs?: number
} | undefined

export function connected(units: Unit[], rate = 1, emphasis = 1, spacing = 1, delivery?: Delivery) {
  const pitches = units.map(voicedPitch)
  const typical = pitches.filter(Boolean).sort((a,b) => a-b)
  const center = typical[Math.floor(typical.length/2)]
  let length = 0, previousLength = 0
  const parts = units.map(({id,pcm}, i) => {
    const prev = units[i-1]?.id, next = units[i+1]?.id
    const file = !!next && square(id,next)
    const rank = !!prev && square(prev,id)
    const check = id === 'check' && next === 'mate'
    const mate = prev === 'check' && id === 'mate'
    const lead = next === 'takes'
    const signal = active(pcm)
    const style = delivery?.(i, signal.length * 1000 / hz)
    const pace = style?.pace ?? (file ? 1.43 : check ? 1.24 : mate ? 1.4 : id === 'takes' ? 1.29
      : lead ? 1.34 : rank ? 1.09 : next ? 1.14 : 1)
    // Pull the pitch toward the phrase median and approach the next syllable
    // before the join. One accent spans both halves of a square or checkmate.
    const correction = pitches[i] ? Math.max(-1.4, Math.min(1.4, 7 * Math.log2(center / pitches[i]))) : 0
    const [from,to] = file ? [.35,1] : rank ? [1,-.75] : check ? [.35,.1] : mate ? [.1,-1.65]
      : lead ? [.8,.3] : id === 'takes' ? [.3,-.25] : [.35,next ? 0 : -1]
    const pitch = (p: number) => 2 ** ((correction + emphasis * (style?.semitones(p) ?? (from + (to-from)*p))) / 12)
    const x = hybrid(signal, rate * pace, pitch)
    const accent = style?.accent ?? (check ? .1 : mate ? -.12 : file ? -.07 : id === 'takes' ? -.11 : 0)
    const gain = Math.min(5, .09 / (rms(x)+.0001)) * (1 + emphasis * accent)
    const ms = style?.gapMs ?? (prev ? boundary(prev,id) : 0)
    const gap = Math.max(samples(ms * (ms > 0 ? spacing : 1) / rate),
      -Math.floor(Math.min(previousLength,x.length) / 3))
    const start = length + gap
    length = start + x.length
    previousLength = x.length
    return {id, start, x, gain, overlap: Math.max(0,-gap)}
  })
  const audio = new Float32Array(length)
  for (const {start,x,gain,overlap} of parts) {
    for (let j = 0; j < x.length; j++) {
      const s = x[j] * gain * Math.min(1, j/48, (x.length-1-j)/48)
      if (j < overlap) {
        const angle = Math.PI * .5 * j / overlap
        audio[start+j] = audio[start+j] * Math.cos(angle) + s * Math.sin(angle)
      } else audio[start+j] = s
    }
  }
  level(audio)
  // The vowel in "eight" starts unusually loud. Ease back to unity after
  // 180 ms at normal speed, leaving the final T and phrase level intact.
  for (const [i, part] of parts.entries()) {
    if (part.id !== 'rank8') continue
    const span = Math.min(samples(180 / rate), (parts[i+1]?.start ?? length) - part.start)
    for (let j = 0; j < span; j++) {
      audio[part.start+j] *= 1 - .23 * (1 + Math.cos(Math.PI * (j / span)))
    }
  }
  return { audio, marks: parts.map(({id,start}) => ({id,start})) }
}
