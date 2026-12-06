// The pinned speeches' floating box as pure rules (no DOM): the day sections (Hoje / Ontem / dd/mm), the filter by text and author
// (case and accents do not count: find-rules' `normalize`) and the walk of the keys. The pane (channel-pane.ts) only draws these.
import type { PinView } from '../rules.ts'
import { normalize } from './find-rules.ts'

export interface PinDay { heading: string; pins: PinView[] }

const two = (n: number): string => String(n).padStart(2, '0')
const dayKey = (d: Date): number => d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate()

/** "Hoje", "Ontem" or "dd/mm" (local time) for the day of `at`. */
export function dayLabel(at: string, now: Date): string {
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return ''
  const k = dayKey(d)
  if (k === dayKey(now)) return 'Hoje'
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (k === dayKey(yesterday)) return 'Ontem'
  return `${two(d.getDate())}/${two(d.getMonth() + 1)}`
}

/** "HH:MM" (local time); '' when the time is unknown. */
export function timeLabel(at: string): string {
  const d = new Date(at)
  return Number.isNaN(d.getTime()) ? '' : `${two(d.getHours())}:${two(d.getMinutes())}`
}

/** The pins in day sections, the newest day and the newest speech first; a pin with no time goes last, in a section of no label. */
export function groupByDay(pins: readonly PinView[], now: Date): PinDay[] {
  const t = (p: PinView): number => { const n = new Date(p.at).getTime(); return Number.isNaN(n) ? -Infinity : n }
  const sorted = [...pins].sort((a, b) => t(b) - t(a) || b.seq - a.seq)
  const out: PinDay[] = []
  for (const p of sorted) {
    const label = dayLabel(p.at, now)
    const last = out[out.length - 1]
    if (last && last.heading === label) last.pins.push(p)
    else out.push({ heading: label, pins: [p] })
  }
  return out
}

/** The pins whose author or text hold every word of `query` (an empty query keeps all). */
export function filterPins(pins: readonly PinView[], query: string): PinView[] {
  const words = normalize(query).split(' ').filter(w => w !== '')
  if (words.length === 0) return [...pins]
  return pins.filter(p => {
    const hay = `${normalize(p.author)} ${normalize(p.text)}`
    return words.every(w => hay.includes(w))
  })
}

/** A stable hue (0-359) from the author's name: the avatar's colour. */
export function hueOfName(name: string): number {
  let h = 0
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) % 360
  return h
}

/** The avatar's letter. */
export const initialOf = (name: string): string => (name.trim()[0] ?? '?').toUpperCase()

/** The row the arrows land on: `current` moved by `dir` inside `count` rows, stopping at the ends; -1 with no rows. */
export function moveRow(current: number, count: number, dir: 1 | -1): number {
  if (count <= 0) return -1
  if (current < 0) return dir === 1 ? 0 : count - 1
  return Math.min(count - 1, Math.max(0, current + dir))
}
