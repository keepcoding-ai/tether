// The person's pins on a management pad's row bar (the existing quick-actions setting): the surface `ext:<extension>:row`
// holds which of the pad's row actions stay out of the ⋯ (shared/actions pins; the quick-actions screen lists the surface by
// its plain name). One per pad: it reads the menu-state document once per change (never per row), tells the pad when its
// surface changed, and notes the surface with the actions the pad declares so the screen can list them. The pad disposes it.
import { getMenuState, onMenuStateChange } from './menu-state.ts'
import { noteSurface } from './surface-catalog.ts'
import type { RowAction } from './resource-pad-rules.ts'

export interface RowPins {
  /** The ids pinned on this surface; undefined while the person wrote none (every declared action may show). */
  pinned(): readonly string[] | undefined
  /** Lists the pad's non-red actions on the quick-actions screen (idempotent: a note equal to the last changes nothing). */
  note(actions: readonly RowAction[]): void
  dispose(): void
}

/** The surface of an extension pad's rows. */
export const rowSurfaceId = (extension: string): string => `ext:${extension}:row`

/** `onChange` runs when the person's pins for this surface changed (the pad restyles its rows). */
export function createRowPins(extension: string, label: string, onChange: () => void): RowPins {
  const id = rowSurfaceId(extension)
  let cache: readonly string[] | undefined
  let read = false
  const off = onMenuStateChange(change => {
    if (!change.touches(id)) return
    read = false
    onChange()
  })
  return {
    pinned() {
      if (!read) {
        const own = getMenuState().menus[id]?.pins
        cache = own ? own.map(p => p.id) : undefined
        read = true
      }
      return cache
    },
    note(actions) {
      const list = actions.filter(a => a.slot !== 'red')
      noteSurface({
        id, label,
        actions: list.map(a => ({ id: a.id, label: a.tip, icon: a.icon })),
        groups: [],
        customization: { marks: { hide: false, star: false, pin: true }, pinStyle: false, reorder: false, editor: true },
        preset: list.map(a => ({ id: a.id, side: 'right' as const, menuSide: 'left' as const, mode: 'none' as const, text: false })),
      })
    },
    dispose: off,
  }
}
