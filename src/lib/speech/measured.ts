import { boundary, connected, type Delivery, type Unit } from './connected.ts'

export const subtleVariation = () => Math.random() * 2 - 1

export function renderMeasured(units: Unit[], variation: number, rate = 1, emphasis = 1, spacing = 1) {
  return connected(units, rate, emphasis, spacing, measured(units, variation))
}

// A single variation affects the whole phrase. Keeping it outside the sample
// loop also makes replay, blind comparisons and WAV export reproducible.
function measured(units: Unit[], variation: number): Delivery {
  const drift = Math.max(-1, Math.min(1, variation))
  const tempo = 1 + .022 * drift
  const pause = 1 - .06 * drift

  return (i, durationMs) => {
    const id = units[i].id
    const prev = units[i-1]?.id, next = units[i+1]?.id
    const file = id.startsWith('file') && next?.startsWith('rank')
    const rank = id.startsWith('rank') && prev?.startsWith('file')
    const mate = id === 'mate' && prev === 'check'
    const check = id === 'check'
    const capture = next === 'takes'
    if (units.length === 1) return

    // About 35–45 ms of quiet sound remains in the surrounding recordings.
    // Aim for audible breaks near 235 ms before check and 310 ms before mate.
    let gapMs = prev ? boundary(prev,id) : 0
    if (prev && check) gapMs = next === 'mate' ? 270 : 195
    else if (prev === 'takes') gapMs = 68
    else if (prev && id === 'promotes') gapMs = 125
    else if (file && prev && gapMs > 0) gapMs = 42
    if (gapMs > 0) gapMs *= pause

    // Stay close to Connected. Shorten only longer lead-ins a little and
    // preserve the consonants on the square and the check/mate overlap.
    const pace = check ? (next === 'mate' ? 1.24 : 1.1) : mate ? 1.4
      : file ? 1.4 : rank ? 1.09 : id === 'takes' ? 1.32
      : capture ? (durationMs > 500 ? 1.38 : 1.31) : next ? 1.12 : 1
    const accent = id === 'takes' || id === 'promotes' ? -.16
      : file ? -.04 : rank ? .045 : check ? .07 : mate ? -.1 : 0
    const semitones = (p: number) => {
      const eased = p*p*(3-2*p)
      const lift = .65 + drift*.18
      if (file) return .12 + (lift-.12)*eased
      if (rank) return lift - (lift + (next ? .65 : 1.05))*eased
      if (check) return .4 - (next === 'mate' ? .3 : 1.45)*eased
      if (mate) return .1 - 1.55*eased
      if (id === 'takes' || id === 'promotes') return .18 - .35*eased
      return .55 - (next ? .37 : 1.45)*eased
    }
    return { gapMs, pace: pace*tempo, accent, semitones }
  }
}
