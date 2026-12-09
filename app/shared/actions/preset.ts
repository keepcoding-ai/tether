// The app's layer of pins: what the rows of a surface declare (`pin: 'highlight' | 'primary' | 'icon'`), read as pins. It
// counts while the person has written no pins for the surface, nor for '*' (see `stateFor`): the person's pins replace it
// whole. Pure.
// A face of a swap pair (`slot`) gives its pin under the slot's id, with the face's text but no mode: the face's mode is
// drawn by the menu tree while the stored mode is plain (app/renderer/menu-tree.ts faceMode). The copy of the base in
// core-ui (packages/core-ui/src/lib/actions/) has no `slot` yet.
import { GROUP_PREFIX, groupId } from './types.ts'
import type { Pin } from './schema.ts'

/** How a row of the app asks to be pinned. */
export type PresetPin = 'highlight' | 'primary' | 'icon'

/** What the preset reads of a row: the caller's own row type carries the rest. */
export interface PresetRow {
  id?: string
  /** A face of a swap pair: the id its pin is written under. */
  slot?: string
  label?: string
  pin?: PresetPin
  /** Where the pin stands among the surface's pins, when the surface orders them itself (smaller first, before the pins with none). */
  pinAt?: number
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
  if (!r.children) return r.slot ?? r.id
  if (r.id !== undefined && r.id.startsWith(GROUP_PREFIX)) return r.id
  return r.label !== undefined ? groupId(r.label) : undefined
}

/**
 * The pins the rows declare (a submenu's rows included), on the right side: the highlight first, then the texts, then the
 * icons, each in the rows' order. Only one highlight: a second one is a text. A row without an id takes no pin.
 * A slot face's pin is written as its plain look ('highlight' reads as 'primary', a text) and placed by it, so the slot
 * keeps its place whichever face shows; both faces of a slot declare the same text (a 'highlight' or 'primary' face
 * with an 'icon' face would move between the texts and the icons).
 */
export function presetPins(rows: readonly unknown[]): Pin[] {
  const found: { id: string; pin: PresetPin; at?: number }[] = []
  const seen = new Set<string>()
  let highlighted = false
  const visit = (list: readonly unknown[]): void => {
    for (const r of list) {
      if (!isRow(r)) continue
      const id = idOf(r)
      if (r.pin !== undefined && id !== undefined && !seen.has(id)) {
        seen.add(id)
        const slot = r.slot !== undefined && !r.children
        const pin = r.pin === 'highlight' && (highlighted || slot) ? 'primary' : r.pin
        if (pin === 'highlight') highlighted = true
        found.push({ id, pin, ...(r.pinAt !== undefined ? { at: r.pinAt } : {}) })
      }
      if (r.children) visit(r.children)
    }
  }
  visit(rows)
  const byLevel = ORDER.flatMap(level => found.filter(f => f.pin === level))
  // A surface that gives `pinAt` orders those pins itself (stable: the others keep the level order after them).
  const ordered = byLevel.some(f => f.at !== undefined) ? byLevel.map((f, i) => ({ f, i })).sort((a, b) => (a.f.at ?? Infinity) - (b.f.at ?? Infinity) || a.i - b.i).map(x => x.f) : byLevel
  return ordered.map(f => ({ id: f.id, side: 'right' as const, menuSide: 'left' as const, ...PRESET_LOOK[f.pin] }))
}
