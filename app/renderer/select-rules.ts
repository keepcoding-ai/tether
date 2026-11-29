// Pure rules of the tether's select button (select-button.ts): what a list of options shows, which rows a typed filter keeps,
// where the keyboard lands when the menu opens, and which keys feed the filter.
import { fuzzyMatch } from './fuzzy.ts'

/** One choice. `value` is what the caller keeps; `label` is what the person reads; `hint` is the gesture/note at the right. */
export interface SelectOption { value: string; label: string; icon?: string; hint?: string; disabled?: boolean }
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
  if (ev.key === 'Backspace') return query.slice(0, -1)
  // A space is the menu's "pick"; inside a word being typed it belongs to the word.
  if (ev.key === ' ') return query === '' ? undefined : `${query} `
  return [...ev.key].length === 1 ? query + ev.key : undefined
}

/** The line that shows the typed filter at the top of the menu. */
export function filterLine(query: string, found: number): string {
  if (query === '') return 'Digite para filtrar'
  return found === 0 ? `Nada com “${query}”` : `Filtro: ${query}`
}
