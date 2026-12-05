// The "Ações rápidas…" screen's model, pure: the surfaces' names, the rows of a surface (its actions and groups, each with
// the three marks as the base lets them), the search by label, and the two columns (the strip's pins, the quick rows). It
// reads a surface's catalog (app/renderer/surface-catalog.ts) and its marks (shared/actions stateFor); it writes nothing.
import { resolve, stateFor, withinLevel, type Mark, type MenuStateDocInput, type PinMode, type PinSide } from '../../app/shared/actions/index.ts'
import { UNNAMED_SURFACE, type SurfaceCatalog } from '../../app/renderer/surface-catalog.ts'
import { wordFilter } from '../../app/renderer/word-filter.ts'

/** The id of the surface the list opens with. */
export const FIRST_SURFACE = 'tab'

/** The name a person reads for a surface: the one its declaration gave (never its id). */
export function surfaceName(c: SurfaceCatalog | undefined): string {
  return c?.label ?? UNNAMED_SURFACE
}

/** Whether the person can change anything on a surface: some row takes a mark there. */
export function isConfigurable(c: SurfaceCatalog, doc: MenuStateDocInput): boolean {
  return screenRows(c, doc).some(r => MARK_ORDER.some(m => r.marks[m].allowed))
}

/**
 * The surfaces the screen lists, as `{ id, label }`: only those seen with an action the person can configure, 'tab' first
 * and the rest in the order they were registered. `ids` come in the order they were registered.
 */
export function listedSurfaces(ids: readonly string[], catalogOf: (id: string) => SurfaceCatalog | undefined, doc: MenuStateDocInput): { id: string; label: string }[] {
  const out: { id: string; label: string }[] = []
  for (const id of ids) {
    const c = catalogOf(id)
    if (c && isConfigurable(c, doc)) out.push({ id, label: surfaceName(c) })
  }
  const first = out.findIndex(o => o.id === FIRST_SURFACE)
  return first > 0 ? [out[first]!, ...out.slice(0, first), ...out.slice(first + 1)] : out
}

/** One mark of a row: whether it is set, and whether the person may toggle it here. */
export interface MarkCell { on: boolean; allowed: boolean }

export interface ScreenRow {
  id: string
  label: string
  icon?: string
  kind: 'group' | 'action'
  /** A member of a group: drawn under it. */
  inGroup?: string
  /** A row of the close block. */
  close?: boolean
  /** A row of live objects, or a group with a derived id: no mark at all. */
  fixed?: boolean
  marks: Record<Mark, MarkCell>
}

const MARK_ORDER: readonly Mark[] = ['hide', 'star', 'pin']

/**
 * Every action and group of the surface, in the menu's order (a group's row before its first member, the members under it).
 * The marks follow the base: a dynamic row or a derived group takes none; a close row takes only the pin; the level turns
 * the rest off (a mark already written still shows as on).
 */
export function screenRows(c: SurfaceCatalog, doc: MenuStateDocInput): ScreenRow[] {
  const state = stateFor(doc, c.id, c.preset)
  const pinned = new Set(state.pins.map(p => p.id))
  const isOn = (m: Mark, id: string): boolean => (m === 'pin' ? pinned.has(id) : m === 'star' ? state.starred.includes(id) : state.hidden.includes(id))
  const cells = (id: string, allowedMarks: readonly Mark[]): Record<Mark, MarkCell> =>
    Object.fromEntries(MARK_ORDER.map(m => [m, { on: isOn(m, id), allowed: allowedMarks.includes(m) && c.customization.marks[m] }])) as Record<Mark, MarkCell>
  const groups = new Map(c.groups.map(g => [g.id, g]))
  const out: ScreenRow[] = []
  const shown = new Set<string>()
  for (const a of c.actions) {
    const g = a.group !== undefined ? groups.get(a.group) : undefined
    if (g && !shown.has(g.id)) {
      shown.add(g.id)
      out.push({ id: g.id, label: g.label, ...(g.icon ? { icon: g.icon } : {}), kind: 'group', ...(g.fixed ? { fixed: true } : {}), marks: cells(g.id, g.fixed ? [] : MARK_ORDER) })
    }
    const close = a.close === true || a.closeLast === true
    const allowed: readonly Mark[] = a.dynamic === true ? [] : close ? ['pin'] : MARK_ORDER
    out.push({
      id: a.id, label: a.label, ...(a.icon ? { icon: a.icon } : {}), kind: 'action', ...(g ? { inGroup: g.id } : {}),
      ...(close ? { close: true } : {}), ...(a.dynamic === true ? { fixed: true } : {}), marks: cells(a.id, allowed),
    })
  }
  return out
}

/**
 * The rows whose label matches the query (VS Code's word filter, accent-blind). A group that matches keeps all its members;
 * a member that matches brings its group's row along. An empty query keeps everything.
 */
export function filterRows(rows: readonly ScreenRow[], query: string): ScreenRow[] {
  const q = query.trim()
  if (q === '') return [...rows]
  const hit = (r: ScreenRow): boolean => wordFilter(q, r.label) !== null
  const groupsHit = new Set(rows.filter(r => r.kind === 'group' && hit(r)).map(r => r.id))
  const membersHit = new Set(rows.filter(r => r.inGroup !== undefined && hit(r)).map(r => r.inGroup!))
  return rows.filter(r => {
    if (r.kind === 'group') return groupsHit.has(r.id) || membersHit.has(r.id)
    if (r.inGroup !== undefined && groupsHit.has(r.inGroup)) return true
    return hit(r)
  })
}

/** A pin of the strip column, ready for pin-button.ts. */
export interface ColumnPin {
  id: string
  label: string
  icon?: string
  mode: PinMode
  side: PinSide
  text: boolean
  isGroup: boolean
}

/** A quick row of its column. */
export interface ColumnStar { id: string; label: string; icon?: string }

/** The two columns as the menu would show them: the strip's pins (in order, with their look) and the quick rows. */
export function screenColumns(c: SurfaceCatalog, doc: MenuStateDocInput): { strip: ColumnPin[]; starred: ColumnStar[] } {
  const state = withinLevel(stateFor(doc, c.id, c.preset), c.customization)
  const r = resolve(c.actions, c.groups.filter(g => !g.fixed), state, { customization: c.customization })
  const labelOf = (id: string): { label: string; icon?: string } | undefined => {
    const g = c.groups.find(x => x.id === id)
    if (g) return { label: g.label, ...(g.icon ? { icon: g.icon } : {}) }
    const a = c.actions.find(x => x.id === id)
    return a ? { label: a.label, ...(a.icon ? { icon: a.icon } : {}) } : undefined
  }
  const strip = r.strip.map((p): ColumnPin => ({ id: p.id, ...labelOf(p.id)!, mode: p.mode, side: p.side, text: p.text, isGroup: p.isGroup }))
  // The quick rows in the order written, as far as the base takes them (resolve: no dynamic row, no close row, no empty group).
  const takes = (id: string): boolean => {
    const g = c.groups.find(x => x.id === id)
    if (g) return !g.fixed && c.actions.some(a => a.group === id && a.close !== true && a.closeLast !== true)
    const a = c.actions.find(x => x.id === id)
    return a !== undefined && a.dynamic !== true && a.close !== true && a.closeLast !== true
  }
  const ids = state.starred.filter(takes)
  return { strip, starred: ids.map(id => ({ id, ...labelOf(id)! })) }
}
