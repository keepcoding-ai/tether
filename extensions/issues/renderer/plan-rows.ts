// The plan as an accordion, without DOM: from the plan's walk (`derivePlan`) and the folds, the flat list of the rows on show,
// each with a key that stays the same while its item lives; what opening, closing and revealing do to the folds; and the
// arithmetic of the window (which rows stay in the DOM and how tall the space of the others is). plan-view.ts draws it.
//
// What is open: milestones open by themselves while they are the current one or blocked, a task with something inside (parts, a reason,
// a block, what holds it) while it is blocked, and a run of finished ones never. What
// the person opened or closed (a key in the folds) wins over that, and lasts through any change of the plan.
import { getRenderRange, type IRangeMapQuery } from '../../../app/renderer/vscode-list-view.ts'
import type { PlanView } from '../plan-walk.ts'
import type { HoldMark } from './hold-rows.ts'
import { STATE_WORD as PLAN_STATE_NAME } from './view-rules.ts'
import type { PlanState } from '../schema.ts'
import { planRow } from './view-rules.ts'

/** Only what the person opened (true) or closed (false), by fold key: an item's id, or `<id>+` for a run of finished ones. Plain data, kept by whoever mounts the plan. */
export type PlanFolds = Readonly<Record<string, boolean>>

// ---- rows ------------------------------------------------------------------------------------

/** The direct children of a group, parked ones left out unless the group itself is parked. */
export interface RowCounts { done: number; doing: number; blocked: number; all: number }
/** What a closed group still says: its first stuck (or running) item, and how many more there are. */
export interface RowSays { state: 'blocked' | 'doing'; label: string; text: string; why?: string; more: number }

interface RowBase {
  /** The item's id, or `<first id>+` for a run. */
  key: string
  /** aria-level, aria-posinset, aria-setsize. */
  level: number
  pos: number
  size: number
  /** The key of the row this one hangs from. */
  up?: string
  /** The milestone whose card this row is inside of. */
  card?: string
  /** The item has a markdown block. */
  block?: true
  /** News: the item itself changed; for a folded group or run, anything inside it did. */
  news?: true
}
export interface MilestoneRow extends RowBase { kind: 'milestone'; text: string; why?: string; state: PlanState; word: string; open: boolean; here: boolean; counts: RowCounts; says: RowSays[] }
/** `open` only when it has something inside: parts, a reason, a block, what holds it; `counts` only with parts. `indent`: steps to the right (0 for a milestone's own tasks). */
export interface TaskRow extends RowBase { kind: 'task'; text: string; why?: string; state: PlanState; word: string; indent: number; open?: boolean; counts?: RowCounts; says: RowSays[]; /** What holds it, in short: it leads to "O que impede", and stands in the place of the reason. */ mark?: string }
/** Two or more finished neighbours in one line. */
export interface RunRow extends RowBase { kind: 'run'; ids: string[]; label: string; peek: string; open: boolean }
export type PlanRow = MilestoneRow | TaskRow | RunRow

export interface PlanList {
  rows: PlanRow[]
  /** The index of each row's key, and of each item inside a closed run (the run's row). */
  at: Map<string, number>
}

/** The names a closed run shows after its count (the line is cut by the width well before). */
const PEEK_NAMES = 8

/** The indices of the siblings from `from` up to `end`. */
function siblings(view: PlanView, from: number, end: number): number[] {
  const out: number[] = []
  for (let i = from; i < end; i = view.nodes[i]!.end) out.push(i)
  return out
}
const firstLevel = (view: PlanView): number[] => siblings(view, 0, view.nodes.length)
const childrenOf = (view: PlanView, i: number): number[] => siblings(view, i + 1, view.nodes[i]!.end)

/** Finished neighbours together; a lone one stays itself. */
function withRuns(view: PlanView, list: readonly number[]): (number | number[])[] {
  const out: (number | number[])[] = []
  let run: number[] = []
  const close = (): void => { if (run.length > 1) out.push(run); else out.push(...run); run = [] }
  for (const i of list) {
    if (view.nodes[i]!.state === 'done') run.push(i)
    else { close(); out.push(i) }
  }
  close()
  return out
}

/** The current milestone: the first one being done. */
export function currentMilestone(view: PlanView): string | undefined {
  const i = firstLevel(view).find((n) => view.nodes[n]!.kids > 0 && view.nodes[n]!.state === 'doing')
  return i === undefined ? undefined : view.nodes[i]!.item.id
}

const runKey = (id: string): string => `${id}+`
/** A run is open when it was opened under any of its items: it goes on open when a neighbour joins or leaves it. */
const runOpen = (folds: PlanFolds, ids: readonly string[]): boolean => ids.some((id) => folds[runKey(id)] === true)
function itemOpen(view: PlanView, folds: PlanFolds, i: number, here: string | undefined): boolean {
  const { item, depth, state } = view.nodes[i]!
  return folds[item.id] ?? (state === 'blocked' || (depth === 1 && item.id === here))
}

/** What decides whether an item has something inside. `blocks`: a markdown block counts (false where nothing can show one). */
export interface PlanInside { marks?: HoldMarks; blocks?: boolean }
const hasInside = (view: PlanView, i: number, { marks = NO_MARKS, blocks = true }: PlanInside): boolean => {
  const { item, kids } = view.nodes[i]!
  return kids > 0 || Boolean(item.why) || marks.has(item.id) || (blocks && Boolean(item.block))
}

function countsOf(view: PlanView, kids: readonly number[], parked: boolean): RowCounts {
  const c: RowCounts = { done: 0, doing: 0, blocked: 0, all: 0 }
  for (const k of kids) {
    const s = view.nodes[k]!.state
    if (s !== 'parked' || parked) c.all++
    if (s === 'done' || s === 'doing' || s === 'blocked') c[s]++
  }
  return c
}

/** The deepest items inside a group that are stuck, then those being done: what really waits and what really runs. */
function saysOf(view: PlanView, i: number, marks: HoldMarks): RowSays[] {
  const out: RowSays[] = []
  for (const state of ['blocked', 'doing'] as const) {
    let first: RowSays | undefined
    for (let k = i + 1; k < view.nodes[i]!.end; k++) {
      const node = view.nodes[k]!
      if (node.state !== state || (node.kids > 0 && childrenOf(view, k).some((c) => view.nodes[c]!.state === state))) continue
      if (first) { first.more++; continue }
      const why = state === 'blocked' ? marks.get(node.item.id)?.text ?? node.item.why : undefined
      first = { state, label: PLAN_STATE_NAME[state], text: node.item.text, ...(why ? { why } : {}), more: 0 }
      out.push(first)
    }
  }
  return out
}

const NO_NEWS: ReadonlySet<string> = new Set()
export type HoldMarks = ReadonlyMap<string, HoldMark>
export const NO_MARKS: HoldMarks = new Map()

/** The rows on show, in order. `light`: the form of a small issue, one plain line per item. `marks`: the steps "O que impede" has a block of. */
export function planRows(view: PlanView, folds: PlanFolds = {}, light = false, news: ReadonlySet<string> = NO_NEWS, marks: HoldMarks = NO_MARKS, blocks = true): PlanList {
  const rows: PlanRow[] = []
  const at = new Map<string, number>()
  const here = currentMilestone(view)
  interface Place { level: number; indent: number; up?: string; card?: string }
  const push = (row: PlanRow): void => { at.set(row.key, rows.length); rows.push(row) }

  const list = (entries: readonly (number | number[])[], place: Place, noun: string): void => {
    for (const [k, e] of entries.entries()) {
      const base = { level: place.level, pos: k + 1, size: entries.length, ...(place.up ? { up: place.up } : {}), ...(place.card ? { card: place.card } : {}) }
      if (typeof e === 'number') { item(e, base, place); continue }
      const ids = e.map((i) => view.nodes[i]!.item.id)
      const key = runKey(ids[0]!)
      const open = runOpen(folds, ids)
      if (!open) for (const id of ids) at.set(id, rows.length)
      push({ kind: 'run', key, ...base, ...(!open && ids.some((id) => news.has(id)) ? { news: true as const } : {}), ids, label: `${ids.length} ${noun}`, peek: open ? '' : e.slice(-PEEK_NAMES).reverse().map((i) => view.nodes[i]!.item.text).join(' · '), open })
      if (open) list(e, { ...place, level: place.level + 1, up: key }, noun)
    }
  }

  const item = (i: number, base: Omit<RowBase, 'key'>, place: Place): void => {
    const node = view.nodes[i]!
    const { id, text, why } = node.item
    // A folded group answers for what is inside it; the rows of an open one carry their own.
    const shut = node.kids > 0 && !itemOpen(view, folds, i, here)
    let hasNews = news.has(id)
    if (!hasNews && shut && news.size > 0) for (let k = i + 1; k < node.end && !hasNews; k++) hasNews = news.has(view.nodes[k]!.item.id)
    const common = { key: id, ...base, text, ...(why ? { why } : {}), ...(node.item.block ? { block: true as const } : {}), ...(hasNews ? { news: true as const } : {}), state: node.state }
    const name = PLAN_STATE_NAME[node.state]
    if (node.kids === 0) {
      const mark = marks.get(id)
      const word = mark?.word ?? (light ? planRow(node.item, node.state).word : node.state === 'done' || node.state === 'planned' ? '' : name)
      const { why: _why, ...bare } = common
      push({ kind: 'task', ...(mark ? { ...bare, mark: mark.text } : common), word, indent: place.indent, ...(hasInside(view, i, { marks, blocks }) ? { open: itemOpen(view, folds, i, here) } : {}), says: [] })
      return
    }
    const open = itemOpen(view, folds, i, here)
    const kids = childrenOf(view, i)
    const counts = countsOf(view, kids, node.state === 'parked')
    const says = open ? [] : saysOf(view, i, marks)
    if (node.depth === 1) {
      push({ kind: 'milestone', ...common, word: name, open, here: id === here, counts, says })
      if (open) list(withRuns(view, kids), { level: base.level + 1, indent: 0, up: id, card: id }, 'tarefas feitas')
      return
    }
    push({ kind: 'task', ...common, word: node.state === 'done' || node.state === 'planned' ? '' : name, indent: place.indent, open, counts, says })
    if (open) list(kids, { ...place, level: base.level + 1, indent: place.indent + 1, up: id }, '')
  }

  const top = firstLevel(view)
  const milestones = top.some((i) => view.nodes[i]!.kids > 0)
  list(light ? top : withRuns(view, top), { level: 1, indent: 0 }, milestones ? 'marcos feitos' : 'tarefas feitas')
  return { rows, at }
}

/** The index of the row that shows an item now: its own, the closed run it is in, or the closed group above it. */
export function rowShowing(view: PlanView, list: PlanList, id: string): number | undefined {
  for (let cur: string | undefined = id; cur !== undefined; cur = view.nodes[view.at.get(cur) ?? -1]?.item.parent) {
    const i = list.at.get(cur)
    if (i !== undefined) return i
  }
  return undefined
}

/** Where the keyboard goes when the plan changed: the same row, what shows its item now, or the nearest neighbour left (the next ones first). */
export function rowAfter(old: PlanList, view: PlanView, list: PlanList, key: string): number | undefined {
  const showing = (row: PlanRow): number | undefined => {
    const own = list.at.get(row.key)
    if (own !== undefined) return own
    for (const id of row.kind === 'run' ? row.ids : [row.key]) {
      const i = rowShowing(view, list, id)
      if (i !== undefined) return i
    }
    return undefined
  }
  const from = old.at.get(key)
  if (from === undefined) return undefined
  for (let i = from; i < old.rows.length; i++) { const to = showing(old.rows[i]!); if (to !== undefined) return to }
  for (let i = from - 1; i >= 0; i--) { const to = showing(old.rows[i]!); if (to !== undefined) return to }
  return list.rows.length > 0 ? 0 : undefined
}

/** What a screen reader says of a row. */
export function rowName(row: PlanRow): string {
  if (row.kind === 'run') return row.label
  const counts = row.counts ? `, ${row.counts.done} de ${row.counts.all}` : ''
  const here = row.kind === 'milestone' && row.here ? ', estamos aqui' : ''
  return `${row.text}, ${PLAN_STATE_NAME[row.state]}${counts}${here}`
}
/** The rest of it: the reason and what a closed group says. */
export function rowDescription(row: PlanRow): string {
  if (row.kind === 'run') return row.peek
  return [(row.kind === 'task' ? row.mark : undefined) ?? row.why ?? '', ...row.says.map((s) => `${s.label}${s.more > 0 ? ` ${s.more + 1}` : ''}: ${s.text}${s.why ? `: ${s.why}` : ''}`)].filter(Boolean).join('. ')
}

// ---- folds -----------------------------------------------------------------------------------

export const isFold = (row: PlanRow): boolean => row.kind !== 'task' || row.open !== undefined

/** The folds after the person opens or closes a row; what was said of items no longer in the plan goes. */
export function toggleFold(view: PlanView, folds: PlanFolds, row: PlanRow): PlanFolds {
  const next: Record<string, boolean> = {}
  for (const [key, open] of Object.entries(folds)) if (view.at.has(key.replace(/\+$/, ''))) next[key] = open
  if (row.kind !== 'run') next[row.key] = row.open !== true
  else if (row.open) for (const id of row.ids) delete next[runKey(id)]
  else next[row.key] = true
  return next
}

/** The folds with the way open down to an item, and the item itself when it has something inside (the same folds when it already is, or when the plan has no such item). */
export function reveal(view: PlanView, folds: PlanFolds, id: string, inside: PlanInside = {}): PlanFolds {
  if (!view.at.has(id)) return folds
  const way: number[] = []
  for (let i = view.at.get(id); i !== undefined; ) {
    way.unshift(i)
    const parent: string | undefined = view.nodes[i]!.item.parent
    i = parent === undefined ? undefined : view.at.get(parent)
  }
  const here = currentMilestone(view)
  const next: Record<string, boolean> = {}
  for (const i of way) if (hasInside(view, i, inside) && !itemOpen(view, folds, i, here)) next[view.nodes[i]!.item.id] = true
  // Finished neighbours are folded together on the first two levels.
  for (const [k, i] of way.slice(0, 2).entries()) {
    const run = withRuns(view, k === 0 ? firstLevel(view) : childrenOf(view, way[0]!)).find((e) => typeof e !== 'number' && e.includes(i)) as number[] | undefined
    const ids = run?.map((n) => view.nodes[n]!.item.id)
    if (ids && !runOpen(folds, ids)) next[runKey(ids[0]!)] = true
  }
  return Object.keys(next).length > 0 ? { ...folds, ...next } : folds
}

/** The runs of finished neighbours: on the first level (not in the light form) and among a milestone's tasks. */
function runsOf(view: PlanView, light: boolean): string[][] {
  const lists = firstLevel(view).filter((i) => view.nodes[i]!.kids > 0).map((i) => childrenOf(view, i))
  if (!light) lists.push(firstLevel(view))
  return lists.flatMap((l) => withRuns(view, l)).flatMap((e) => (typeof e === 'number' ? [] : [e.map((i) => view.nodes[i]!.item.id)]))
}

/** Whether anything in the plan folds, and whether any of it is open (what is inside a closed group counts too). One pass. */
export function foldState(view: PlanView, folds: PlanFolds, light = false, inside: PlanInside = {}): { has: boolean; open: boolean } {
  const here = currentMilestone(view)
  const runs = runsOf(view, light)
  let has = runs.length > 0
  let open = runs.some((ids) => runOpen(folds, ids))
  for (let i = 0; i < view.nodes.length && !(has && open); i++) {
    if (!hasInside(view, i, inside)) continue
    has = true
    open ||= itemOpen(view, folds, i, here)
  }
  return { has, open }
}

/** The folds with everything open, or everything closed. */
export function foldEverything(view: PlanView, open: boolean, light = false, inside: PlanInside = {}): PlanFolds {
  const next: Record<string, boolean> = {}
  for (const [i, n] of view.nodes.entries()) if (hasInside(view, i, inside)) next[n.item.id] = open
  if (open) for (const ids of runsOf(view, light)) next[runKey(ids[0]!)] = true
  return next
}

// ---- the window ------------------------------------------------------------------------------
// The extent of a row is how far below its top the next row's top is: the frame, the padding and the gap around it are in it.

/** Up to this many rows all of them stay in the DOM, and nothing watches the scroll. */
export const WINDOW_OVER = 60
/** Rows kept on each side of those in view. */
export const OVERSCAN = 10
/** The room between the first level's rows (plan.css `.pa` gap). */
export const TOP_GAP = 5
/** What comes after a card's last row: padding, border and the gap (plan.css `.pa-b`, `.pa-m`). */
export const CARD_END = 6 + 1 + TOP_GAP

/** Until a row is measured: one line for each text, as plan.css draws it. What an open task says inside counts, a closed one's does not; its block has no height to guess. */
export function guessExtent(rows: readonly PlanRow[], i: number): number {
  const row = rows[i]!
  const outside = row.card === undefined ? TOP_GAP : rows[i + 1]?.card === row.card ? 0 : CARD_END
  if (row.kind === 'run') return outside + (row.card === undefined ? 30 : 26)
  if (row.kind === 'milestone') return row.open ? 35 + 5 + (row.why ? 21 : 0) : 35 + 18 * row.says.length + (row.state === 'planned' && row.why ? 18 : 0) + TOP_GAP
  return outside + 24 + (row.open && (row.why || row.mark) ? 19 + 7 : 0) + 18 * row.says.length
}

/** The measured extent is kept by row and by how it is folded. */
export const extentKey = (row: PlanRow): string => (row.kind !== 'run' && row.open ? `${row.key}*` : row.key)

/** Where each row's top is, from the plan's: `tops[rows.length]` is the end. */
export function topsOf(rows: readonly PlanRow[], measured: ReadonlyMap<string, number>): Float64Array {
  const tops = new Float64Array(rows.length + 1)
  for (let i = 0; i < rows.length; i++) tops[i + 1] = tops[i]! + (measured.get(extentKey(rows[i]!)) ?? guessExtent(rows, i))
  return tops
}

export interface RowSpan { start: number; end: number }

/** The rows that touch [top, top + height), widened by `overscan` on each side. */
export function spanAt(tops: Float64Array, top: number, height: number, overscan: number): RowSpan {
  const count = tops.length - 1
  /** The row at a position (0 above the first, `count` below the last). */
  const indexAt = (y: number): number => {
    if (y < 0) return 0
    let lo = 0
    let hi = count
    while (lo < hi) { const mid = (lo + hi) >> 1; if (tops[mid + 1]! > y) hi = mid; else lo = mid + 1 }
    return lo
  }
  const map: IRangeMapQuery = { count, indexAt, indexAfter: (y) => (y < 0 ? 0 : Math.min(indexAt(y) + 1, count)) }
  return getRenderRange(map, top, height, overscan)
}

export type Space = { space: number }
export type Piece = Space | { row: number } | { card: number; body: (Space | { row: number })[] }

/** What goes in the plan's element: the rows that stay, inside their cards, and one space in the place of each stretch left out. */
export function piecesOf(rows: readonly PlanRow[], tops: Float64Array, stays: (i: number) => boolean): Piece[] {
  const out: Piece[] = []
  let skipped = 0
  /** Every top-level piece is followed by the gap, so the space of a stretch is its extent less one. */
  const flush = (): void => { if (skipped > 0) out.push({ space: Math.max(0, skipped - TOP_GAP) }); skipped = 0 }
  for (let i = 0; i < rows.length; ) {
    const row = rows[i]!
    let end = i + 1
    while (end < rows.length && rows[end]!.card === row.key) end++
    let any = false
    for (let k = i; k < end && !any; k++) any = stays(k)
    if (!any) skipped += tops[end]! - tops[i]!
    else {
      flush()
      if (row.kind !== 'milestone' || !row.open) out.push({ row: i })
      else {
        const body: (Space | { row: number })[] = []
        let from = i + 1
        for (let k = i + 1; k < end; k++) {
          if (!stays(k)) continue
          if (k > from) body.push({ space: tops[k]! - tops[from]! })
          body.push({ row: k })
          from = k + 1
        }
        if (from < end) body.push({ space: Math.max(0, tops[end]! - tops[from]! - CARD_END) })
        out.push({ card: i, body })
      }
    }
    i = end
  }
  flush()
  return out
}
