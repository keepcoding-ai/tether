// The list picker's rules (the `pick` block of TetherUi), free of the DOM: which rows a query leaves and in what order, where the
// selection goes on a key, and how one or two asks turn into an answer (Esc in the second goes back to the first, in the first
// closes). picker.ts draws; this file decides, so the unit tests load it.
import type { ContextMenuRow, PickItem, PickManySpec, PickSpec, PickTag } from '../ext-api.ts'
import { fuzzyMatch, highlightRuns } from '../fuzzy.ts'
import { engineOf as pickEngine } from '../agent-ui.ts'
import { PANE_STATE_TEXT, type PaneState } from '../../shared/pane-state.ts'

/** True when some row names an engine: the list is of agents, so every row reserves the engine column and the emblem slot. */
export function hasEngineColumn<T>(items: readonly PickItem<T>[], featured?: PickItem<T>): boolean {
  return featured?.engine !== undefined || items.some(i => i.engine !== undefined)
}

/** True when some row carries a state: every row then reserves the state's column at its right end. */
export function hasStateColumn<T>(items: readonly PickItem<T>[], featured?: PickItem<T>): boolean {
  return featured?.state !== undefined || items.some(i => i.state !== undefined)
}

/**
 * How a row draws its state: the mark's class (`pk-state <state>`, a coloured dot), an icon in place of the dot (the moon for a
 * sleeper, the pause for a suspended pane, amber in picker.css), whether the whole row is dimmed, and the words (hint and
 * aria-label): "espera você", "trabalhando", "livre", "suspenso", "hibernando".
 */
export function stateMark(state: PaneState): { className: string; icon?: 'moon' | 'pause'; dim: boolean; title: string } {
  const icon = state === 'asleep' ? 'moon' as const : state === 'suspended' ? 'pause' as const : undefined
  return { className: `pk-state ${state}`, ...(icon ? { icon } : {}), dim: state === 'asleep', title: PANE_STATE_TEXT[state] }
}

/** Rows moved by PageUp and PageDown. */
export const PICK_PAGE = 8

/** The chips of `PickSpec.tags` by group, in the order the groups first appear (the chips of no group under ''). */
export function tagGroups(tags: readonly PickTag[]): { group: string; tags: PickTag[] }[] {
  const at = new Map<string, PickTag[]>()
  for (const t of tags) {
    const g = t.group ?? ''
    const list = at.get(g)
    if (list) list.push(t); else at.set(g, [t])
  }
  return [...at].map(([group, tags]) => ({ group, tags }))
}

/**
 * The items the chips that are `on` let through: inside a group any chip on lets a row through (OR); every group with a chip on
 * must let it through (AND). Nothing on: every item. An id that is not a chip of `tags` is ignored. Pure: the same array when
 * nothing narrows.
 */
export function filterByTags<T>(items: readonly PickItem<T>[], tags: readonly PickTag[], on: ReadonlySet<string>): readonly PickItem<T>[] {
  const groups = new Map<string, Set<string>>()
  for (const t of tags) {
    if (!on.has(t.id)) continue
    const g = t.group ?? ''
    const ids = groups.get(g)
    if (ids) ids.add(t.id); else groups.set(g, new Set([t.id]))
  }
  if (groups.size === 0) return items
  const wanted = [...groups.values()]
  return items.filter(i => wanted.every(ids => (i.tags ?? []).some(t => ids.has(t))))
}

/** The chips on after a click on `id`: a new set, the chip added or taken away. */
export function toggleTag(on: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(on)
  if (!next.delete(id)) next.add(id)
  return next
}

/**
 * The rows of a paged list (`PickSpec.page`): the items in the order the pages gave them (the page matched the text), each
 * with the text highlighted where the label matches it.
 */
export function pagedRows<T>(items: readonly PickItem<T>[], query: string): PickRow<T>[] {
  return items.map(item => {
    const m = query.trim() === '' ? undefined : fuzzyMatch(query, item.label)
    return { item, featured: false, runs: m && m.positions.length > 0 ? highlightRuns(item.label, m.positions) : [{ text: item.label, hit: false }] }
  })
}

// ---------- virtual rows ----------

/** The height of every row of a virtual list, headings included (picker.ts sets it as `--pk-row`). */
export const PICK_ROW_PX = 30
/** The same, under a finger. */
export const PICK_ROW_TOUCH_PX = 46
/** Rows drawn above and below the visible ones, so a quick scroll does not show a blank. */
export const PICK_OVERSCAN = 6
/** The list's tallest height (picker.css `.pk-list`: max-height min(52vh, 420px)): what a virtual list scrolls in. */
export function listViewport(windowHeight: number): number {
  return Math.max(PICK_ROW_PX, Math.min(windowHeight * 0.52, 420))
}
/** From how many rows a list is drawn as virtual rows (a paged list always is). */
export const PICK_VIRTUAL_MIN = 80
/** A paged list asks for its next page when the window comes this many rows near the end. */
export const PICK_PAGE_AHEAD = 20

/** What one place of the drawn list holds: a plain group heading, a line the selection walks (`lines[line]`), or the featured row's rule. */
export type PickDisplay = { kind: 'heading'; text: string } | { kind: 'line'; line: number } | { kind: 'sep' }

/**
 * The list as drawn, one place per element: the lines, a plain heading above an item that opens its group (without `folds`),
 * and the rule under the featured row when more follows. A virtual list leaves the rule out (every place has the row's height).
 * `at[line]` is the place of each line.
 */
export function displayRows<T>(lines: readonly PickLine<T>[], folds: boolean, virtual: boolean): { rows: PickDisplay[]; at: number[] } {
  const rows: PickDisplay[] = []
  const at: number[] = []
  const items = lines.flatMap(l => (l.kind === 'item' ? [l.row] : []))
  lines.forEach((line, k) => {
    if (line.kind === 'item' && !folds) {
      const heading = groupHeading(items, line.index)
      if (heading) rows.push({ kind: 'heading', text: heading })
    }
    at[k] = rows.length
    rows.push({ kind: 'line', line: k })
    if (!virtual && line.kind === 'item' && line.row.featured && lines.length > 1) rows.push({ kind: 'sep' })
  })
  return { rows, at }
}

/** The rows of a virtual list to draw: `[start, end)` of the places, and the empty space above and below them, in pixels. */
export interface RowWindow { start: number; end: number; before: number; after: number }

/** The highest scroll a list of `count` rows allows in a viewport of `viewport` pixels. */
export function maxScroll(count: number, viewport: number, row = PICK_ROW_PX): number {
  return Math.max(0, count * row - viewport)
}

/** The places in view at `scrollTop` (clamped to the list), plus `overscan` rows on each side. */
export function rowWindow(scrollTop: number, viewport: number, count: number, row = PICK_ROW_PX, overscan = PICK_OVERSCAN): RowWindow {
  if (count <= 0) return { start: 0, end: 0, before: 0, after: 0 }
  const top = Math.min(Math.max(0, scrollTop), maxScroll(count, viewport, row))
  const start = Math.max(0, Math.floor(top / row) - overscan)
  const end = Math.min(count, Math.ceil((top + Math.max(0, viewport)) / row) + overscan)
  return { start, end, before: start * row, after: (count - end) * row }
}

/** The scroll that brings place `index` into view, moving as little as possible (the same scroll when it is already in view). */
export function scrollToShow(index: number, scrollTop: number, viewport: number, count: number, row = PICK_ROW_PX): number {
  const top = Math.min(Math.max(0, scrollTop), maxScroll(count, viewport, row))
  const y = index * row
  if (y < top) return y
  if (y + row > top + viewport) return Math.min(maxScroll(count, viewport, row), y + row - viewport)
  return top
}

/** Whether two windows draw the same rows (a scroll inside a row draws nothing again). */
export const sameWindow = (a: RowWindow | undefined, b: RowWindow): boolean => a !== undefined && a.start === b.start && a.end === b.end

// ---------- pages ----------

/**
 * Where the pages of a paged list stand. `gen` counts the asks (a new text or new chips start a new one); `inFlight` is the
 * ask whose request is out (one at a time); `cursor` is where the next page starts; `done` when the last page came (or failed).
 */
export interface PagerState { gen: number; inFlight?: number; started: boolean; cursor?: string; done: boolean }

export const PAGER_START: PagerState = { gen: 0, started: false, done: false }

/** A new text or new chips: a new ask, from the first page. A request still out stays counted, and its answer will be dropped. */
export function pagerReset(s: PagerState): PagerState {
  return { gen: s.gen + 1, ...(s.inFlight !== undefined ? { inFlight: s.inFlight } : {}), started: false, done: false }
}

/**
 * Whether to ask for a page now, and which: the first page of an ask, or the next one when `near` the end; never while a
 * request is out or after the last page.
 */
export function pagerNext(s: PagerState, near: boolean): { state: PagerState; ask?: { gen: number; cursor?: string } } {
  if (s.inFlight !== undefined || s.done || (s.started && !near)) return { state: s }
  const ask = { gen: s.gen, ...(s.started && s.cursor !== undefined ? { cursor: s.cursor } : {}) }
  return { state: { ...s, inFlight: s.gen }, ask }
}

/**
 * A page came for ask `gen`: `fresh` when it is the current ask's (its rows are added), else it is dropped. Either way no
 * request is out any more, so the caller asks `pagerNext` again (a dropped answer lets the current ask start).
 */
export function pagerSettle(s: PagerState, gen: number, next: string | undefined): { state: PagerState; fresh: boolean } {
  const { inFlight: _out, ...rest } = s
  if (gen !== s.gen) return { state: rest, fresh: false }
  const { cursor: _old, ...base } = rest
  return { state: { ...base, started: true, ...(next !== undefined ? { cursor: next } : {}), done: next === undefined }, fresh: true }
}

/** A page failed for ask `gen`: the current ask stops asking (no retry loop); an older one's failure is dropped like its answer. */
export function pagerFail(s: PagerState, gen: number): { state: PagerState; fresh: boolean } {
  const { inFlight: _out, ...rest } = s
  if (gen !== s.gen) return { state: rest, fresh: false }
  return { state: { ...rest, started: true, done: true }, fresh: true }
}

/**
 * Reads the pages of a list again, from the first, until `want` rows came (or the list ended): the rows and where the next page
 * starts. Undefined when the answer no longer counts (`current` says no: the text or the chips changed, or the box closed).
 */
export async function rereadPages<T>(page: NonNullable<PickSpec<T>['page']>, q: { query: string; tags: string[] }, want: number, current: () => boolean): Promise<{ items: PickItem<T>[]; next?: string } | undefined> {
  const items: PickItem<T>[] = []
  let next: string | undefined
  do {
    const got = await page({ ...q, ...(next !== undefined ? { cursor: next } : {}) })
    if (!current()) return undefined
    items.push(...got.items)
    next = got.next
  } while (next !== undefined && items.length < want)
  return { items, ...(next !== undefined ? { next } : {}) }
}

/**
 * The core's box for a value the person types (a setting of the palette): the digits are text, never the number of a row, and
 * with something typed only the row `create` makes is left, so Enter can only answer with what was typed.
 */
export interface TypedPickSpec<T> extends PickSpec<T> {
  typed?: true
}

export interface PickRow<T> {
  item: PickItem<T>
  /** The row on top, apart from the rest. */
  featured: boolean
  /** The label split for the highlight (one plain run when nothing in the label matched). */
  runs: { text: string; hit: boolean }[]
  /** The row of `PickSpec.create`: last, and in no group. */
  created?: boolean
}

/**
 * The rows for a query: the featured item first (when it matches), then the others, the way fuzzy.ts ranks them (a match in the
 * label before one only in the detail; ties keep the list's order). An empty query keeps everything in the list's order. The
 * featured item is not repeated when the list holds it too. Rows with a `group` stay together: the groups keep the order in which
 * they first appear in the list, and the ranking orders the rows inside each group.
 */
export function rankPicks<T>(featured: PickItem<T> | undefined, items: readonly PickItem<T>[], query: string): PickRow<T>[] {
  const rows: PickRow<T>[] = []
  const rest = featured ? items.filter(i => !Object.is(i.value, featured.value)) : items
  const rank = (item: PickItem<T>, isFeatured: boolean): { row: PickRow<T>; key: number } | undefined => {
    const label = fuzzyMatch(query, item.label)
    const detail = label || !item.detail ? undefined : fuzzyMatch(query, item.detail)
    // The emblem's name is the last place a query can match, ranked like a detail-only match.
    const emblem = label || detail || !item.emblem ? undefined : fuzzyMatch(query, item.emblem.name)
    // The engine's name ("Soul", "Claude") is matched last too: typing "soul" finds the Soul agents whatever their names.
    const engine = label || detail || emblem || !item.engine ? undefined : fuzzyMatch(query, pickEngine(item.engine).label)
    if (!label && !detail && !emblem && !engine) return undefined
    const runs = label && label.positions.length > 0 ? highlightRuns(item.label, label.positions) : [{ text: item.label, hit: false }]
    return { row: { item, featured: isFeatured, runs }, key: label ? 1000 + label.score : (detail ?? emblem ?? engine)!.score }
  }
  const top = featured && rank(featured, true)
  if (top) rows.push(top.row)
  const ranked = rest.map((item, order) => ({ ...rank(item, false), order })).filter((r): r is { row: PickRow<T>; key: number; order: number } => r.row !== undefined)
  if (query.trim() !== '') ranked.sort((a, b) => b.key - a.key || a.order - b.order)
  const groupAt = new Map<string | undefined, number>()
  for (const item of rest) if (!groupAt.has(item.group)) groupAt.set(item.group, groupAt.size)
  if (groupAt.size > 1) {
    const at = ranked.map((r, i) => ({ r, i }))
    at.sort((a, b) => groupAt.get(a.r.row.item.group)! - groupAt.get(b.r.row.item.group)! || a.i - b.i)
    ranked.splice(0, ranked.length, ...at.map(x => x.r))
  }
  // Nothing typed: inside each group the awake rows come before the asleep ones (stable, so the list's order stays within each).
  if (query.trim() === '' && ranked.some(r => r.row.item.state === 'asleep')) {
    const at = ranked.map((r, i) => ({ r, i }))
    const g = (r: { row: PickRow<T> }): number => groupAt.get(r.row.item.group) ?? 0
    at.sort((a, b) => g(a.r) - g(b.r) || Number(a.r.row.item.state === 'asleep') - Number(b.r.row.item.state === 'asleep') || a.i - b.i)
    ranked.splice(0, ranked.length, ...at.map(x => x.r))
  }
  for (const r of ranked) rows.push(r.row)
  return rows
}

/** The heading drawn above row `i`: its group's, when it opens that group (never above the featured row). */
export function groupHeading<T>(rows: readonly PickRow<T>[], i: number): string | undefined {
  const row = rows[i]
  const group = row && !row.featured ? row.item.group : undefined
  if (typeof group !== 'string' || group === '') return undefined
  const before = rows[i - 1]
  return before && !before.featured && before.item.group === group ? undefined : group
}

/** How many rows answer to a number key (1 to 9). */
export const PICK_NUMBERED = 9

/** The row a key chooses: '1' to '9' while the filter is empty, when that row exists; otherwise undefined (the key types). */
export function numberedRow(key: string, query: string, count: number): number | undefined {
  if (query !== '' || key.length !== 1 || key < '1' || key > '9') return undefined
  const i = Number(key) - 1
  return i < count ? i : undefined
}

/** The selected row after a navigation key; `current` when the key does not navigate or there are no rows. */
export function moveSelection(current: number, count: number, key: string): number {
  if (count <= 0) return 0
  switch (key) {
    case 'ArrowDown': return (current + 1) % count
    case 'ArrowUp': return (current - 1 + count) % count
    case 'PageDown': return Math.min(count - 1, current + PICK_PAGE)
    case 'PageUp': return Math.max(0, current - PICK_PAGE)
    case 'Home': return 0
    case 'End': return count - 1
    default: return current
  }
}

/** The selection to keep when the rows are drawn again (a new query): the row of the same item, else the first. */
export function reselect<T>(rows: readonly PickRow<T>[], previous: PickItem<T> | undefined): number {
  const at = previous ? rows.findIndex(r => Object.is(r.item.value, previous.value)) : -1
  return at < 0 ? 0 : at
}

/** A heading that opens and closes its group (`PickSpec.folds`). */
export interface PickHeading {
  kind: 'group'
  group: string
  /** The group's items; while something is typed, its results. */
  count: number
  open: boolean
  /** False while something is typed: the heading then neither toggles nor takes the selection. */
  foldable: boolean
}

/** A visible item; `index` counts the visible items alone (what the number keys use), `level` is its depth in the tree. */
export interface PickEntry<T> { kind: 'item'; row: PickRow<T>; index: number; level: 1 | 2 }

export type PickLine<T> = PickHeading | PickEntry<T>

/**
 * The lines the selection walks, from the rows of rankPicks (plus the created one). Without `folds` they are the rows, one to
 * one (a plain heading is not a line). With it, each group is a heading and, when open, its items; a typed query opens them all.
 */
export function pickLines<T>(rows: readonly PickRow<T>[], query: string, folds: PickSpec<T>['folds']): PickLine<T>[] {
  if (!folds) return rows.map((row, index) => ({ kind: 'item', row, index, level: 1 }))
  const searching = query.trim() !== ''
  const groupOf = (row: PickRow<T>): string => (row.featured || row.created ? '' : row.item.group ?? '')
  const counts = new Map<string, number>()
  for (const row of rows) counts.set(groupOf(row), (counts.get(groupOf(row)) ?? 0) + 1)
  const lines: PickLine<T>[] = []
  const open = new Map<string, boolean>()
  let index = 0
  for (const row of rows) {
    const group = groupOf(row)
    if (group !== '' && !open.has(group)) {
      open.set(group, searching || !folds.closed(group))
      lines.push({ kind: 'group', group, count: counts.get(group)!, open: open.get(group)!, foldable: !searching })
    }
    if (group === '' || open.get(group)) lines.push({ kind: 'item', row, index: index++, level: group === '' ? 1 : 2 })
  }
  return lines
}

/** The selected line after a navigation key: moveSelection over the items and the headings that fold. */
export function moveLine<T>(lines: readonly PickLine<T>[], current: number, key: string): number {
  const stops = lines.flatMap((l, i) => (l.kind === 'item' || l.foldable ? [i] : []))
  return stops[moveSelection(Math.max(0, stops.indexOf(current)), stops.length, key)] ?? 0
}

/** What the selection was on, to find it again when the lines change. */
export type PickSpot<T> = { item: PickItem<T> } | { group: string }

export function spotOf<T>(line: PickLine<T> | undefined): PickSpot<T> | undefined {
  if (!line) return undefined
  return line.kind === 'item' ? { item: line.row.item } : { group: line.group }
}

/** The line to select when the lines are drawn (again): the same spot, else the first item (the featured one leads), else the first heading. */
export function reselectLine<T>(lines: readonly PickLine<T>[], previous: PickSpot<T> | undefined): number {
  const same = (l: PickLine<T>): boolean => {
    if (!previous) return false
    if (l.kind === 'item') return 'item' in previous && Object.is(l.row.item.value, previous.item.value)
    return 'group' in previous && l.foldable && l.group === previous.group
  }
  const at = lines.findIndex(same)
  return at >= 0 ? at : Math.max(0, lines.findIndex(l => l.kind === 'item'))
}

/** What a key does to the heading under the selection: the group's new closed state, or undefined (the key is not for the heading). */
export function foldKey<T>(line: PickLine<T> | undefined, key: string, query: string): boolean | undefined {
  if (line?.kind !== 'group' || !line.foldable) return undefined
  if (key === 'Enter') return line.open
  if (query !== '') return undefined
  return key === 'ArrowRight' ? false : key === 'ArrowLeft' ? true : undefined
}

/** A folding heading's name for a screen reader: the group and its count ("Outras mesas, 3 itens"). */
export function headingName(h: PickHeading): string {
  const noun = h.foldable ? (h.count === 1 ? 'item' : 'itens') : (h.count === 1 ? 'resultado' : 'resultados')
  return `${h.group}, ${h.count} ${noun}`
}

/** What one ask of the picker came back with. */
export type PickAnswer<T> =
  | { kind: 'pick'; item: PickItem<T>; query: string }
  /** `pick.many`: the confirmed items, in the list's order. */
  | { kind: 'many'; items: PickItem<T>[]; query: string }
  /** Esc in a later step. */
  | { kind: 'back' }
  /** Esc in the first step, a click outside, or a newer picker taking the place. */
  | { kind: 'close' }

/** Where an ask stands: the picker shows "1 de 2", a way back, and what was chosen before. */
export interface AskContext {
  step: number
  steps: number
  /** The label chosen in the step before (shown on top of the second). */
  chosen?: string
  /** What was typed the last time this step was open (coming back restores it), and the item that was picked then. */
  query?: string
  previous?: PickItem<unknown>
  /** Present when the ask marks several (`pick.many`). */
  many?: ManyOptions
}

/** The words of a `pick.many` box. */
export interface ManyOptions {
  confirmLabel: string
  confirmHint: string
  /** `PickManySpec.held`: the values marked from the start that are never answered. */
  held: ReadonlySet<unknown>
}

export const MANY_CONFIRM_LABEL = 'Confirmar'
export const MANY_CONFIRM_HINT = 'confirma'

export function manyOptions(spec: PickManySpec<unknown>): ManyOptions {
  return { confirmLabel: spec.confirmLabel?.trim() || MANY_CONFIRM_LABEL, confirmHint: spec.confirmHint?.trim() || MANY_CONFIRM_HINT, held: new Set(spec.held ?? []) }
}

/** The footer of a `pick.many` box: the keys, said in writing. */
export function manyFooter(o: ManyOptions): string {
  return `Espaço marca vários · Enter ${o.confirmHint} · Esc fecha`
}

/**
 * A row menu's rows as the box opens them (`PickSpec.rowMenu`): each row's `run` first calls `leave` (the box closes) and then
 * runs the row's own, a submenu's rows too. Headings, separators and the rest of a row stay as given.
 */
export function leavingRows(rows: readonly ContextMenuRow[], leave: (run: () => void) => void): ContextMenuRow[] {
  return rows.map((r): ContextMenuRow => {
    if (r === 'sep' || 'heading' in r) return r
    const run = r.run
    return { ...r, run: () => leave(() => run.call(r)), ...(r.children ? { children: leavingRows(r.children, leave) } : {}) }
  })
}

/** The keys that open the menu of the row under the cursor (`PickSpec.rowMenu`): Shift+F10 and the context-menu key. */
export function isRowMenuKey(ev: { key: string; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }): boolean {
  if (ev.ctrlKey || ev.altKey || ev.metaKey) return false
  return ev.key === 'ContextMenu' || (ev.key === 'F10' && ev.shiftKey)
}

/** The marks after Space (or a click) on `value`: a new set, the mark added or taken away. */
export function toggleMark(marks: ReadonlySet<unknown>, value: unknown): Set<unknown> {
  const next = new Set(marks)
  if (!next.delete(value)) next.add(value)
  return next
}

/** The items to answer with: no mark, the row under the cursor alone; with marks, the marked ones in the list's order (a mark outlives a filter that hides its row). */
export function manyChosen<T>(ordered: readonly PickItem<T>[], marks: ReadonlySet<unknown>, cursor: PickItem<T> | undefined, held: ReadonlySet<unknown> = NONE_HELD): PickItem<T>[] {
  const fresh = freshMarks(marks, held)
  if (fresh.size === 0) return cursor && !held.has(cursor.value) ? [cursor] : []
  return ordered.filter(i => fresh.has(i.value))
}

/** How many the Enter key (and the button) would answer with: the marks, else the cursor row, else none. The held values never count. */
export function manyCount(marks: ReadonlySet<unknown>, hasCursor: boolean, held: ReadonlySet<unknown> = NONE_HELD): number {
  const n = freshMarks(marks, held).size
  return n > 0 ? n : hasCursor ? 1 : 0
}

const NONE_HELD: ReadonlySet<unknown> = new Set()

/** The marks the person made: those of the values that were in already (`PickManySpec.held`) are left out. */
export function freshMarks(marks: ReadonlySet<unknown>, held: ReadonlySet<unknown>): Set<unknown> {
  if (held.size === 0) return new Set(marks)
  return new Set([...marks].filter(v => !held.has(v)))
}

/** The confirm button's text: the verb and the count ("Juntar 3"); the verb alone when there is nothing to answer with. */
export function confirmText(o: ManyOptions, count: number): string {
  return count > 0 ? `${o.confirmLabel} ${count}` : o.confirmLabel
}

/** The list the marks are read against: the featured item (once) and then the items, as given. */
export function orderedItems<T>(featured: PickItem<T> | undefined, items: readonly PickItem<T>[]): PickItem<T>[] {
  return featured ? [featured, ...items.filter(i => !Object.is(i.value, featured.value))] : [...items]
}

export type Ask = <T>(spec: PickSpec<T>, ctx: AskContext) => Promise<PickAnswer<T>>

/** One step: the picked value, or undefined when the person closed it. */
export async function runList<T>(ask: Ask, spec: PickSpec<T>): Promise<T | undefined> {
  const answer = await ask(spec, { step: 1, steps: 1 })
  return answer.kind === 'pick' ? answer.item.value : undefined
}

/** Several at once: the confirmed values, or undefined when the person closed it. */
export async function runMany<T>(ask: Ask, spec: PickManySpec<T>): Promise<T[] | undefined> {
  const answer = await ask(spec, { step: 1, steps: 1, many: manyOptions(spec as PickManySpec<unknown>) })
  return answer.kind === 'many' ? answer.items.map(i => i.value) : undefined
}

/** Two steps. Esc in the second goes back to the first with its query and choice kept; closing anywhere resolves undefined. */
export async function runSteps<A, B>(ask: Ask, first: PickSpec<A>, second: (a: A) => PickSpec<B>): Promise<{ first: A; second: B } | undefined> {
  let again: { query: string; item: PickItem<A> } | undefined
  for (;;) {
    const a = await ask(first, { step: 1, steps: 2, ...(again ? { query: again.query, previous: again.item as PickItem<unknown> } : {}) })
    if (a.kind !== 'pick') return undefined
    again = { query: a.query, item: a.item }
    const b = await ask(second(a.item.value), { step: 2, steps: 2, chosen: a.item.label })
    if (b.kind === 'back') continue
    if (b.kind !== 'pick') return undefined
    return { first: a.item.value, second: b.item.value }
  }
}
