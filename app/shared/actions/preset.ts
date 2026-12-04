// The app's layer of pins: what the rows of a surface declare (`pin: 'highlight' | 'primary' | 'icon'`), read as pins. It
// counts while the person has written no pins for the surface, nor for '*' (see `stateFor`): the person's pins replace it
// whole. Pure.
import { GROUP_PREFIX, groupId } from './types.ts'
import type { Pin } from './schema.ts'

/** How a row of the app asks to be pinned. */
export type PresetPin = 'highlight' | 'primary' | 'icon'

/** What the preset reads of a row: the caller's own row type carries the rest. */
export interface PresetRow {
  id?: string
  label?: string
  pin?: PresetPin
  children?: readonly unknown[]
}

/** The look each preset gives: 'highlight' is the bar's main action, 'primary' a text, 'icon' the icon alone. */
export const PRESET_LOOK: Readonly<Record<PresetPin, Pick<Pin, 'mode' | 'text'>>> = {
  highlight: { mode: 'primary', text: true },
  primary: { mode: 'none', text: true },
  icon: { mode: 'none', text: false },
}

const ORDER: readonly PresetPin[] = ['highlight', 'primary', 'icon']

const isRow = (r: unknown): r is PresetRow => typeof r === 'object' && r !== null && !('heading' in r)

/** The id a row's pin is written under: its own, or for a submenu row the id of its group (as menu-tree.ts reads it). */
function idOf(r: PresetRow): string | undefined {
  if (!r.children) return r.id
  if (r.id !== undefined && r.id.startsWith(GROUP_PREFIX)) return r.id
  return r.label !== undefined ? groupId(r.label) : undefined
}

/**
 * The pins the rows declare (a submenu's rows included), on the right side: the highlight first, then the texts, then the
 * icons, each in the rows' order. Only one highlight: a second one is a text. A row without an id takes no pin.
 */
export function presetPins(rows: readonly unknown[]): Pin[] {
  const found: { id: string; pin: PresetPin }[] = []
  const seen = new Set<string>()
  let highlighted = false
  const visit = (list: readonly unknown[]): void => {
    for (const r of list) {
      if (!isRow(r)) continue
      const id = idOf(r)
      if (r.pin !== undefined && id !== undefined && !seen.has(id)) {
        seen.add(id)
        const pin = r.pin === 'highlight' && highlighted ? 'primary' : r.pin
        if (pin === 'highlight') highlighted = true
        found.push({ id, pin })
      }
      if (r.children) visit(r.children)
    }
  }
  visit(rows)
  return ORDER.flatMap(level => found.filter(f => f.pin === level).map(f => ({ id: f.id, side: 'right' as const, ...PRESET_LOOK[level] })))
}
