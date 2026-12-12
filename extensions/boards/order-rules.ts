// The board's own order of the list, as pure rules (no zod, no DOM, no disk, no clock: `at` comes in), so the screen and the tests run
// the very same code. The order is a list of issue ids kept in the board's record. An id stays in it when its issue leaves the cut,
// so one that comes back finds its place; an issue the order does not know yet (never placed) sits after the known ones, newest
// first, which is also where one that enters the cut goes. Nothing here touches an issue.
import type { Summary } from '../issues/schema.ts'

/** The screen trims the order to this many ids before it writes (the record takes ORDER_MAX). */
export const ORDER_KEEP = 1500
/** Presses of Alt+arrow within this many ms on one row are one act, with one way back. */
export const RUN_MS = 3000

/** Where a move lands, always next to a row that is in sight (or at the edge of the scope in sight). */
export type Place = { before: string } | { after: string } | { top: true } | { end: true }

const newestFirst = (a: Pick<Summary, 'updated' | 'id'>, b: Pick<Summary, 'updated' | 'id'>): number =>
  (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** The items in the board's order: the known ones by their place, then the unknown ones, newest first. */
export function orderItems<T extends Pick<Summary, 'updated' | 'id'>>(order: readonly string[] | undefined, items: readonly T[]): T[] {
  if (!order || order.length === 0) return [...items].sort(newestFirst)
  const rank = new Map<string, number>()
  for (let i = 0; i < order.length; i++) rank.set(order[i]!, i)
  const known: { s: T; n: number }[] = []
  const rest: T[] = []
  for (const s of items) { const n = rank.get(s.id); if (n === undefined) rest.push(s); else known.push({ s, n }) }
  known.sort((a, b) => a.n - b.n)
  rest.sort(newestFirst)
  return [...known.map((k) => k.s), ...rest]
}

/** The whole order with what the cut holds: the record's ids, then the loaded ids it does not know (in the order given). */
export function fullOrder(order: readonly string[] | undefined, loaded: readonly string[]): string[] {
  const have = new Set(order ?? [])
  return [...(order ?? []), ...loaded.filter((id) => !have.has(id))]
}

/** The ids of the cut the order does not know: what entered after the person last placed a row. */
export function unknownIds(order: readonly string[] | undefined, ids: readonly string[]): string[] {
  if (!order || order.length === 0) return []
  const have = new Set(order)
  return ids.filter((id) => !have.has(id))
}

export const sameOrder = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean => {
  if (a === b) return true
  const x = a ?? [], y = b ?? []
  if (x.length !== y.length) return false
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false
  return true
}

/**
 * `ids` moved to `to` inside `full` (the whole order). `scope` is what is in sight, in order (a group, or the rows a word leaves): the
 * rows out of sight keep their order and their seats around the ones that move. The moved ones keep their order among themselves.
 * Undefined when nothing would change, or the place is not found.
 */
export function moveInOrder(full: readonly string[], ids: readonly string[], to: Place, scope: readonly string[]): string[] | undefined {
  const set = new Set(ids)
  const mv = full.filter((x) => set.has(x))
  if (mv.length === 0) return undefined
  const rest = full.filter((x) => !set.has(x))
  let at: number
  if ('before' in to) at = rest.indexOf(to.before)
  else if ('after' in to) { const i = rest.indexOf(to.after); at = i < 0 ? -1 : i + 1 }
  else if ('top' in to) { const f = scope.find((x) => !set.has(x)); at = f === undefined ? -1 : rest.indexOf(f) }
  else { const l = [...scope].reverse().find((x) => !set.has(x)); const i = l === undefined ? -1 : rest.indexOf(l); at = i < 0 ? -1 : i + 1 }
  if (at < 0) return undefined
  const out = [...rest.slice(0, at), ...mv, ...rest.slice(at)]
  return out.every((x, n) => x === full[n]) ? undefined : out
}

/** What an Alt+arrow asks for one row of a scope: one step, the top or the bottom. Undefined at the edge. */
export function stepOf(scope: readonly string[], id: string, key: 'up' | 'down' | 'top' | 'end'): Place | undefined {
  const i = scope.indexOf(id)
  if (i < 0) return undefined
  if (key === 'up') return i > 0 ? { before: scope[i - 1]! } : undefined
  if (key === 'down') return i < scope.length - 1 ? { after: scope[i + 1]! } : undefined
  if (key === 'top') return i > 0 ? { top: true } : undefined
  return i < scope.length - 1 ? { end: true } : undefined
}

/** Sorting by a column kept as the board's order: the cut sits in the sorted order, in the seats it had; the ids out of the cut keep theirs. */
export function adoptSort(full: readonly string[], sorted: readonly string[]): string[] | undefined {
  const cut = new Set(sorted)
  let n = 0
  const out = full.map((x) => (cut.has(x) ? sorted[n++]! : x))
  return out.every((x, i) => x === full[i]) ? undefined : out
}

/** The order trimmed to `max`: only ids out of the loaded cut go, from the end. The loaded ones are never dropped. */
export function trimOrder(order: readonly string[], loaded: ReadonlySet<string>, max: number = ORDER_KEEP): string[] {
  let extra = order.length - max
  if (extra <= 0) return [...order]
  const out: string[] = []
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i]!
    if (extra > 0 && !loaded.has(id)) { extra--; continue }
    out.push(id)
  }
  return out.reverse()
}

/** A press joins the last act when it is of the same run and within RUN_MS of it (a comparison of stamps: no timer). */
export const joinsRun = (last: { run?: string; at: number } | undefined, run: string | undefined, at: number): boolean =>
  run !== undefined && last?.run === run && at - last.at < RUN_MS && at >= last.at

/** Where a row landed, in words: "em primeiro", "no fim", "em 4º"; with a word typed the place means little, so it only says it moved. */
export function positionText(after: readonly string[], moved: readonly string[], word: boolean): string {
  if (word) return 'mudou de lugar'
  const n = after.indexOf(moved[0] ?? '')
  if (n === 0) return 'em primeiro'
  if (n + moved.length === after.length) return 'no fim'
  return `em ${n + 1}º`
}
