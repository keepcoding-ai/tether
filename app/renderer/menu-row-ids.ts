// The stable id of an extension's menu row. A row names its action by `id` ('note.reveal'); a row that declares none gets
// one derived from its extension and its label ('<extension>.<slug of the label>') and is marked as derived, so that the
// core's few label fallbacks (tab-menu-basics.ts `isActionRow`) still recognise it. Pure: no DOM, the unit tests load it.
import type { ContextMenuRow } from './ext-api.ts'

/** Set on a row whose id was derived from its label: survives the object spreads the menus copy rows with. */
export const DERIVED_ID: unique symbol = Symbol('menu-row-derived-id')

/** 'Copiar link do painel' → 'copiar-link-do-painel': lowercase, no accents, words joined by hyphens. */
export function slugOfLabel(label: string): string {
  return label.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

/** The id a row of extension `ext` gets when it declares none. */
export function derivedRowId(ext: string, label: string): string {
  return `${ext}.${slugOfLabel(label)}`
}

/**
 * The id of a row of a list built from live objects (the hidden tabs, the sleeping desks): '<action>:<object id>'
 * ('tab.wake:<paneId>'). Such a row is `dynamic`: its id lives as long as its object, so it takes no mark.
 */
export function dynamicRowId(action: string, objectId: string): string {
  return `${action}:${objectId}`
}

/** The ids already warned about: one warning per id, not one per menu opening. */
const warned = new Set<string>()

/**
 * The rows of extension `ext` with an id each, submenus included: a row's own id as is; a missing one derived from the
 * label, marked with DERIVED_ID and reported once (`warn`). Rows that already have an id are returned as they are.
 */
export function withExtRowIds(rows: readonly ContextMenuRow[], ext: string, warn: (msg: string) => void = m => console.warn(m)): ContextMenuRow[] {
  return rows.map((r): ContextMenuRow => {
    if (r === 'sep' || 'heading' in r) return r
    const children = Array.isArray(r.children) ? withExtRowIds(r.children, ext, warn) : undefined
    if (r.id !== undefined && !children) return r
    if (r.id !== undefined) return { ...r, children }
    const id = derivedRowId(ext, String(r.label))
    if (!warned.has(id)) { warned.add(id); warn(`menu row without an id: "${String(r.label)}" of ${ext} gets "${id}"; declare an id`) }
    const row = { ...r, id, ...(children ? { children } : {}) }
    Object.defineProperty(row, DERIVED_ID, { value: true, enumerable: true })
    return row
  })
}

/** Whether a row's id was derived from its label (the row declared none). */
export function hasDerivedId(row: object): boolean {
  return (row as { [DERIVED_ID]?: boolean })[DERIVED_ID] === true
}
