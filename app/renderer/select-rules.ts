// Pure rules of the tether's select button (select-button.ts): what a list of options shows, which rows a typed filter keeps,
// where the keyboard lands when the menu opens, and which keys feed the filter.
import { fuzzyMatch } from './fuzzy.ts'

/** One choice. `value` is what the caller keeps; `label` is what the person reads; `hint` is the gesture/note at the right. */
export interface SelectOption {
  value: string
  label: string
  icon?: string
  hint?: string
  disabled?: boolean
  /** A dot before the label, on the button and in the list: a CSS colour, always a token ("var(--ok)"). */
  dot?: string
  /** The font family the row is written in (a font picker shows each face). */
  font?: string
  /** The row's tooltip. */
  tip?: string
}
/** A title line above a group of options. */
export interface SelectHeading { heading: string }
/** What a select lists: options, separators and group titles, in order. */
export type SelectRow = SelectOption | SelectHeading | 'sep'

/** More options than this and typing filters the list. */
export const FILTER_FROM = 8

export const isOption = (r: SelectRow): r is SelectOption => r !== 'sep' && !('heading' in r)

export const optionsOf = (rows: readonly SelectRow[]): SelectOption[] => rows.filter(isOption)

/** Whether the list is long enough that typing filters it. */
export function filterable(rows: readonly SelectRow[]): boolean {
  return optionsOf(rows).length > FILTER_FROM
}

/** The option with this value, if the list has one. */
export function findOption(rows: readonly SelectRow[], value: string): SelectOption | undefined {
  return optionsOf(rows).find(o => o.value === value)
}

/** The text on the button: the current option's label, else the shown stand-in, else the placeholder (else empty). */
export function buttonText(rows: readonly SelectRow[], value: string, shown?: SelectOption, placeholder = ''): string {
  return findOption(rows, value)?.label ?? (shown && shown.value === value ? shown.label : placeholder)
}

/**
 * The rows a query keeps: options whose label matches (accents and case do not matter, letters may be apart), with the
 * headings and separators that still lead somewhere. An empty query keeps everything.
 */
export function filterRows(rows: readonly SelectRow[], query: string): SelectRow[] {
  if (query.trim() === '') return [...rows]
  const kept: SelectRow[] = []
  for (const r of rows) {
    if (isOption(r)) { if (fuzzyMatch(query, r.label)) kept.push(r) } else kept.push(r)
  }
  // A heading stays only with an option right under it; a separator only between two kept groups.
  const out: SelectRow[] = []
  kept.forEach((r, i) => {
    if (isOption(r)) { out.push(r); return }
    if (r === 'sep') { if (out.length > 0 && out[out.length - 1] !== 'sep') out.push(r); return }
    const next = kept[i + 1]
    if (next !== undefined && isOption(next)) out.push(r)
  })
  while (out.length > 0 && out[out.length - 1] === 'sep') out.pop()
  return out
}

/** The index (among the options, in order) the keyboard starts on: the current value, else the first enabled one; -1 when none. */
export function startIndex(rows: readonly SelectRow[], value: string): number {
  const opts = optionsOf(rows)
  const at = opts.findIndex(o => o.value === value && !o.disabled)
  return at >= 0 ? at : opts.findIndex(o => !o.disabled)
}

/** What a key does to the filter text: the new text, or undefined when the key is not the filter's. */
export function nextQuery(query: string, ev: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }): string | undefined {
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return undefined
  // With nothing typed, Backspace is the menu's (a TV remote's Back key is often this one).
  if (ev.key === 'Backspace') return query === '' ? undefined : query.slice(0, -1)
  // A space is the menu's "pick"; inside a word being typed it belongs to the word.
  if (ev.key === ' ') return query === '' ? undefined : `${query} `
  return [...ev.key].length === 1 ? query + ev.key : undefined
}

/** The button's name for a screen reader: what the select is about and what it shows, as a native one reads out. */
export const buttonName = (label: string, text: string): string => (text === '' ? label : `${label}: ${text}`)

/** Letters typed within this time of each other make one word (the short list's type-to-find). */
export const TYPE_MS = 700

const plain = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/**
 * Type-to-find on a short list: the index (among the options) of the next enabled one whose label starts with what was typed.
 * One letter, or the same letter again and again, moves on from `from`; a longer word may stay where it is. -1: none.
 */
export function typeTo(rows: readonly SelectRow[], from: number, typed: string): number {
  const opts = optionsOf(rows)
  const q = plain(typed)
  const n = opts.length
  if (q === '' || n === 0) return -1
  const same = [...q].every(c => c === q[0])
  const word = same ? q[0]! : q
  const start = same ? from + 1 : Math.max(from, 0)
  for (let k = 0; k < n; k++) {
    const i = (start + k) % n
    if (!opts[i]!.disabled && plain(opts[i]!.label).startsWith(word)) return i
  }
  return -1
}

/**
 * Where an arrow, Home or End goes among `enabled` (the disabled rows are skipped, the ends wrap; -1: no row to go to);
 * undefined: not one of these keys.
 */
export function stepTo(enabled: readonly boolean[], from: number, key: string): number | undefined {
  const n = enabled.length
  const walk = (start: number, by: 1 | -1): number => {
    for (let k = 0; k < n; k++) { const i = (((start + k * by) % n) + n) % n; if (enabled[i]) return i }
    return -1
  }
  switch (key) {
    case 'ArrowDown': return walk(from + 1, 1)
    case 'ArrowUp': return walk(from < 0 ? n - 1 : from - 1, -1)
    case 'Home': return walk(0, 1)
    case 'End': return walk(n - 1, -1)
    default: return undefined
  }
}

/** Kept between the list and the button, and between the list and the window's edge. */
export const GAP = 4

/**
 * Where the list goes: under the button, or over it when it does not fit under and there is more room over; never past the
 * window's sides, never taller than the room there is (it scrolls).
 */
export function placeList(
  anchor: { left: number; top: number; bottom: number }, size: { width: number; height: number }, view: { width: number; height: number },
): { left: number; up: boolean; maxHeight: number } {
  const under = view.height - anchor.bottom - GAP * 2
  const over = anchor.top - GAP * 2
  const up = size.height > under && over > under
  return { left: Math.max(GAP, Math.min(anchor.left, view.width - size.width - GAP)), up, maxHeight: Math.max(0, up ? over : under) }
}

/** The line that shows the typed filter at the top of the menu. */
export function filterLine(query: string, found: number): string {
  if (query === '') return 'Digite para filtrar'
  return found === 0 ? `Nada com “${query}”` : `Filtro: ${query}`
}
