// The checklist section's pure rules: the rows a list shows with its closed groups, the next state of a step, the states the
// person just asked for laid over what was read, the keys of the tree and the closed groups kept in the pane's params. No DOM here.
import { countChecklist, isGroup, normalizeChecklist, type CheckItem, type Checklist, type CheckState } from '../checklist-rules.ts'

/** A click on a step: to do, doing, done, and back to do. */
export const nextState = (s: CheckState): CheckState => (s === 'queued' ? 'doing' : s === 'doing' ? 'done' : 'queued')

export interface Tally { done: number; total: number }
/** "3 de 7". */
export const tallyText = (t: Tally): string => `${t.done} de ${t.total}`

/** One row of a list as drawn: a step, or a group (`tally` counts its leaves). */
export interface CheckRow {
  item: CheckItem
  group: boolean
  open: boolean
  tally: Tally
  /** 1 at the top of a list; the place among its siblings, from 1. */
  level: number
  pos: number
  size: number
}

/** The rows of a list in order; what is inside a closed group is left out. */
export function checkRows(items: readonly CheckItem[], closed: ReadonlySet<string>, level = 1): CheckRow[] {
  return items.flatMap((item, i) => {
    const group = isGroup(item)
    const open = group && !closed.has(item.id)
    const tally = countChecklist({ agent: item.items ?? [], user: [] }).agent
    const row: CheckRow = { item, group, open, tally, level, pos: i + 1, size: items.length }
    return open ? [row, ...checkRows(item.items!, closed, level + 1)] : [row]
  })
}

/** The lists with the given states laid over their steps (never over a group: it takes the state of its steps). */
export function withStates(list: Checklist, states: ReadonlyMap<string, CheckState>): Checklist {
  if (states.size === 0) return list
  const lay = (items: readonly CheckItem[]): CheckItem[] => items.map(i => (isGroup(i) ? { ...i, items: lay(i.items!) } : { ...i, state: states.get(i.id) ?? i.state }))
  const { agent, user } = normalizeChecklist({ agent: lay(list.agent), user: lay(list.user) })
  return { agent, user }
}

/** What a key does on a row of a list: go to another row, open or close a group, or act on the row as a click does. */
export type CheckKey = { go: string } | { fold: boolean } | 'act' | undefined

export function checkKey(rows: readonly CheckRow[], id: string, key: string): CheckKey {
  const i = rows.findIndex(r => r.item.id === id)
  const row = rows[i]
  if (!row) return undefined
  const go = (r: CheckRow | undefined): CheckKey => (r ? { go: r.item.id } : undefined)
  switch (key) {
    case 'Enter': case ' ': return 'act'
    case 'ArrowDown': return go(rows[i + 1])
    case 'ArrowUp': return go(rows[i - 1])
    case 'Home': return go(rows[0])
    case 'End': return go(rows[rows.length - 1])
    case 'ArrowRight': return !row.group ? undefined : row.open ? go(rows[i + 1]) : { fold: true }
    case 'ArrowLeft': return row.open ? { fold: false } : go(rows.slice(0, i).reverse().find(r => r.level < row.level))
    default: return undefined
  }
}

/** Where the focus goes after a repaint: the same step, else the nearest one after it that is still shown, else before it. */
export function keepFocus(before: readonly string[], id: string, after: readonly string[]): string | undefined {
  if (after.includes(id)) return id
  const i = before.indexOf(id)
  return before.slice(i + 1).find(x => after.includes(x)) ?? before.slice(0, Math.max(0, i)).reverse().find(x => after.includes(x))
}

// ---- the closed groups: the person's own, in the pane's params (never in the effort) ------------------

/** The closed groups kept in a pane's params (anything else there reads as none closed). */
export function closedOf(params: unknown): Set<string> {
  const c = (params as { checklist?: { closed?: unknown } } | null | undefined)?.checklist?.closed
  return new Set(Array.isArray(c) ? c.filter((x): x is string => typeof x === 'string') : [])
}

/** The params that keep them: only the groups that still exist, so the list never outgrows the checklist. */
export function closedParams(closed: ReadonlySet<string>, list: Checklist): Record<string, unknown> {
  const groups = (items: readonly CheckItem[]): string[] => items.flatMap(i => (isGroup(i) ? [i.id, ...groups(i.items!)] : []))
  return { checklist: { closed: [...groups(list.agent), ...groups(list.user)].filter(id => closed.has(id)) } }
}
