// The "⋮" of a strip (note strip, HTML preview, image preview): the bar's own rows, then the tab menu's. A tab-menu row with
// the id of a bar row is the same action (one id, one icon, one label): it is shown once, in the bar's place.
import type { ContextMenuEntry } from './ext-api.ts'

export function barMenuRows(own: ContextMenuEntry[], tab: ContextMenuEntry[]): ContextMenuEntry[] {
  const ids = new Set(own.map(e => (typeof e === 'string' ? '' : e.id)))
  return [...own, 'sep', ...tab.filter(e => typeof e === 'string' || !ids.has(e.id))]
}
