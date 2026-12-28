export const hz = 16000
const hop = 160, radius = 320, order = 18
const window = Float64Array.from({ length: 2 * radius }, (_, i) =>
  .5 - .5 * Math.cos(Math.PI * i / radius))

export function rms(x: Float32Array) {
  let sum = 0
  for (const s of x) sum += s * s
  return Math.sqrt(sum / x.length)
}

// 10 ms frames. Store only energy, pitch, periodicity and vocal tract coefficients.
export type Model = { frames: Float32Array[], length: number }
export function analyse(x: Float32Array): Model {
  const frames: Float32Array[] = []
  const y = new Float64Array(window.length)
  const r = new Float64Array(order + 1)
  const corr = new Float64Array(258)
  for (let t = 0; t < x.length + hop; t += hop) {
    let power = 0
    for (let i = 0; i < y.length; i++) {
      const j = t + i - radius
      const s = x[j] ?? 0
      y[i] = (s - .96 * (x[j - 1] ?? 0)) * window[i]
      power += s * s * window[i]
    }
    // Normalized autocorrelation over a fixed central window. Prefer shorter
    // periods when several multiples fit almost equally well.
    for (let lag = 55; lag < corr.length; lag++) {
      let aa = 1e-10, bb = 1e-10, ab = 0
      const start = t - 160 - (lag >> 1)
      for (let i = start; i < start + 320; i++) {
        const a = x[i] ?? 0, b = x[i + lag] ?? 0
        aa += a*a
        bb += b*b
        ab += a*b
      }
      corr[lag] = ab / Math.sqrt(aa * bb)
    }
    let best = 0, lag = 0
    for (let i = 56; i <= 256; i++) {
      const score = corr[i] - i * .0007
      if (score > best && corr[i] >= corr[i-1] && corr[i] > corr[i+1]) {
        best = score
        lag = i
      }
    }
    const frame = new Float32Array(order + 3)
    frame[0] = Math.sqrt(power / radius)
    frame[1] = lag && corr[lag] > .34 ? hz / lag : 0
    frame[2] = Math.max(0, Math.min(1, (corr[lag] - .34) / .55))
    // Levinson-Durbin recursion on pre-emphasized speech. A small diagonal
    // load and bandwidth expansion keep the resonances stable.
    for (let k = 0; k <= order; k++) {
      let sum = 0
      for (let i = k; i < y.length; i++) sum += y[i] * y[i-k]
      r[k] = sum
    }
    let error = r[0] * 1.0001 + 1e-12
    const a = new Float64Array(order + 1)
    for (let k = 1; k <= order; k++) {
      let sum = r[k]
      for (let j = 1; j < k; j++) sum -= a[j] * r[k-j]
      const reflection = sum / error
      const prev = a.slice()
      for (let j = 1; j < k; j++) a[j] -= reflection * prev[k-j]
      a[k] = reflection
      error *= 1 - reflection * reflection
    }
    for (let k = 1; k <= order; k++) frame[k+2] = a[k] * .996 ** k
    frames.push(frame)
  }
  return { frames, length: x.length }
}

export type Contour = (fraction: number) => number
const flat = () => 1

// Continuous pulse phase and seeded aspiration through overlapping local filters.
// A full frame of excitation precedes each synthesis window to warm the filter.
export function reconstruct(model: Model, rate = 1, pitch: Contour = flat) {
  const n = Math.round(model.length / rate)
  const out = new Float32Array(n)
  const excitation = new Float32Array(n + 4 * hop)
  const frameAt = (i: number) => model.frames[Math.min(model.frames.length-1, Math.round(i * rate / hop))]
  let phase = 0, seed = 773, f0 = 110
  for (let i = 0; i < excitation.length; i++) {
    const t = Math.max(0, i - 3 * hop)
    const frame = frameAt(t)
    if (frame[1]) f0 += .025 * (frame[1] * pitch(t/n) - f0)
    phase += f0 / hz
    let pulse = 0
    if (phase >= 1) {
      phase--
      pulse = Math.sqrt(hz / f0)
    }
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const noise = (seed / 4294967296 - .5) * 3.464
    excitation[i] = frame[2] * pulse + (1.02 - frame[2]) * noise
  }
  const buf = new Float64Array(4 * hop + order)
  const segment = new Float64Array(2 * hop)
  for (let t = 0; t < n + hop; t += hop) {
    const f = frameAt(t)
    let power = 0, sample = 0
    for (let i = 0; i < 4 * hop; i++) {
      let v = excitation[t+i] ?? 0
      for (let j = 1; j <= order; j++) v += f[j+2] * buf[order+i-j]
      buf[order+i] = v
      sample = v + .96 * sample
      if (i >= 2 * hop) {
        segment[i - 2*hop] = sample
        power += sample * sample
      }
    }
    const gain = f[0] / Math.sqrt(power / (2*hop) + 1e-12)
    for (let i = 0; i < 2 * hop; i++) {
      const j = t + i - hop
      if (j >= 0 && j < n) out[j] += segment[i] * gain * window[2*i]
    }
  }
  return out
}

// Waveform similarity overlap-add. Search near the planned source time for
// a matching cycle, then resample within the grain to shape pitch locally.
export function hybrid(x: Float32Array, rate: number, pitch: Contour) {
  const out = new Float32Array(Math.round(x.length / rate))
  const h = 240
  const read = (p: number) => {
    const j = Math.floor(p)
    return (x[j] ?? 0) * (1 - (p-j)) + (x[j+1] ?? 0) * (p-j)
  }
  for (let t = 0; t < out.length; t += h) {
    const step = pitch(t / out.length)
    const target = Math.round(t * rate)
    let pos = target, best = -Infinity
    if (t && t + h < out.length) {
      for (let start = Math.max(0, target-140); start <= target+140; start += 2) {
        let a = 0, b = 1e-9, c = 1e-9
        for (let i = 0; i < h; i += 4) {
          const l = out[t+i], r = read(start + i*step)
          a += l*r
          b += l*l
          c += r*r
        }
        const score = a / Math.sqrt(b*c) - Math.abs(start-target) * .0009
        if (score > best) { best = score; pos = start }
      }
    }
    for (let i = 0; i < 2*h && t+i < out.length; i++) {
      const blend = t && i < h ? .5 - .5*Math.cos(Math.PI*i/h) : 1
      out[t+i] += (read(pos+i*step) - out[t+i]) * blend
    }
  }
  return out
}
