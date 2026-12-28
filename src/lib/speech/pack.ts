import { hz, rms } from './acoustics.ts'
import { connected, prepareUnit, type Id, type Unit } from './connected.ts'
import { renderMeasured } from './measured.ts'
import { moveLines } from '../herald.ts'

export const words: Record<Id, string> = { ...moveLines, check: 'Check', mate: 'Mate' }
for (const id of Object.keys(words) as Id[]) {
  if (id.startsWith('file') || id.startsWith('rank')) words[id] = id.slice(4)
  else words[id] = words[id].replace(/\.$/, '')
}

const pieces = new Set(['movePawn','knight','bishop','rook','queen','king'])
export type Group = { id: Id, clip: string, label: string }

// Only consume a piece when the connector immediately follows it.
// Rook A takes D1 must keep the origin file between Rook and takes.
export function groupMove(ids: Id[], available: Set<string>) {
  const groups: Group[] = []
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i], b = ids[i+1], c = ids[i+2]
    const square = id.startsWith('file') && b?.startsWith('rank')
    const to = pieces.has(id) && b?.startsWith('file') && c?.startsWith('rank')
      && ids[i+3] !== 'takes' && !ids[i+3]?.startsWith('file')
    const capture = pieces.has(id) && b === 'takes'
    const mate = id === 'check' && b === 'mate'
    const key = square ? words[id]+words[b] : to ? id+'To' : capture ? id+'Takes' : mate ? 'checkmate' : ''
    if (key && available.has(key)) {
      groups.push({ id, clip: key, label: square ? key : mate ? 'Checkmate' : words[id]+(to ? ' to' : ' takes') })
      if (!to) i++
    } else groups.push({ id, clip: id, label: words[id] })
  }
  return groups
}

// Only cut inside sustained low-energy runs. Leave a quiet margin on both
// sides of each cut and never split a normal stop consonant or vowel.
export function compactPauses(x: Float32Array) {
  const block = hz / 200
  const threshold = Math.max(.0008, rms(x)*.055)
  const out = new Float32Array(x.length)
  let start = 0, written = 0, quiet = 0
  for (let j = 0; j < x.length; j += block) {
    if (rms(x.subarray(j,j+block)) < threshold) {
      quiet += block
      continue
    }
    if (quiet >= block*18 && j > quiet) {
      const end = j - quiet + block*5
      out.set(x.subarray(start,end),written)
      written += end-start
      start = j-block*5
      for (let k = 0; k < block; k++) out[written-1-k] *= k/block
    }
    quiet = 0
  }
  out.set(x.subarray(start),written)
  return out.subarray(0,written+x.length-start)
}

export function prepareGroup(group: Group, x: Float32Array) {
  return prepareUnit(group.id, group.clip === group.id ? x : compactPauses(x))
}

export function phraseHybrid(groups: Group[], units: Unit[], rate = 1, emphasis = 1, spacing = 1, drift = 0) {
  if (groups.every(g => g.id === g.clip)) return renderMeasured(units,drift,rate,emphasis,spacing)
  return connected(units,rate,emphasis,spacing,(i, duration) => {
    const {id,clip} = groups[i]
    const last = i === units.length-1
    const prev = groups[i-1]?.clip
    const lead = clip.endsWith('To') || clip.endsWith('Takes')
    const result = id === 'check'
    const target = lead ? (clip.endsWith('To') ? 590 : 760) : result ? 600 : 740
    const pace = id === clip ? (last ? 1 : 1.13) : Math.max(1,Math.min(1.42,duration/target))
    const gap = !i ? 0 : result ? (clip === 'checkmate' ? 270 : 195)
      : id === 'promotes' ? 125 : prev.endsWith('To') ? 12 : prev.toLowerCase().endsWith('takes') ? 68 : 24
    return {
      pace: pace*(1+.022*drift), gapMs: gap*(1-.06*drift),
      accent: lead ? -.055 : result ? .045 : 0,
      semitones: p => lead ? .35*p : (.4+.18*drift)*Math.sin(Math.PI*p) - (last ? .7 : .3)*p,
    }
  })
}
