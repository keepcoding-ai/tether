// The lists of the pocket app's items (tether de bolso, M5 5b1): the issues (`issues.list`, by a filter, paged by cursor),
// the boards (`boards.list`) and the efforts (`efforts.list`, paged), over a live session. A list is read the first time it
// shows and again when `items.changed` makes it old; a list out of sight is only marked old and read when it shows again
// (the shell says what shows). One reading per list in flight; a change that comes meanwhile asks once more when it ends.
// Nothing polls, nothing is kept on the device. Bodies are checked by items-rules.ts before the screen sees them.
import { opByName, RES_STATUS } from '../../../src/remote/index.ts'
import {
  boardsOf, effortPageOf, issueListBody, issuePageOf, listsOfChange, refusalOf,
  type BoardRow, type EffortRow, type IssueFilter, type IssueRow, type ItemChanged, type ItemKind,
} from './items-rules.ts'
import type { Reply } from './live.ts'

export interface ItemsListSession { request(op: number, body: Record<string, unknown>): Promise<Reply> }

export interface ListState<R> {
  rows: R[]
  next?: string
  /** The first reading ended (it came, or the house said why not). */
  loaded: boolean
  /** Why the rows are not shown: the house's refusal in words. */
  problem?: string
  /** Changed at the house since it was read, while it was out of sight. */
  stale: boolean
  /** How many times it was read (a test counts the readings a gesture costs). */
  reads: number
}

export interface ItemLists {
  readonly issues: ListState<IssueRow>
  readonly boards: ListState<BoardRow>
  readonly efforts: ListState<EffortRow>
  readonly filter: IssueFilter
  /** The list shows now: read it when it was never read or is old. */
  show(kind: ItemKind): void
  /** The next page (issues and efforts). */
  more(kind: ItemKind): void
  setFilter(f: IssueFilter): void
  /** A change at the house; `shown` is the list on screen now (the others are only marked old). */
  changed(c: ItemChanged, shown: ItemKind | undefined): void
  onChange(listener: () => void): { dispose(): void }
  dispose(): void
}

const OP = { issues: opByName('issues.list')!.code, boards: opByName('boards.list')!.code, efforts: opByName('efforts.list')!.code }
/** A page of a list from afar (the portal's ceiling is 50). */
export const LIST_PAGE = 30
const PAGE_MAX = 50

const fresh = <R>(): ListState<R> => ({ rows: [], loaded: false, stale: false, reads: 0 })

export function createItemLists(session: ItemsListSession, o: { onLocked?: () => void } = {}): ItemLists {
  const listeners = new Set<() => void>()
  const state = { issues: fresh<IssueRow>(), boards: fresh<BoardRow>(), efforts: fresh<EffortRow>() }
  let filter: IssueFilter = 'open'
  let disposed = false
  const reading = new Set<ItemKind>()
  const again = new Set<ItemKind>()
  const notify = (): void => { for (const l of [...listeners]) { try { l() } catch (e) { console.error('items listener', e) } } }

  const ask = async (op: number, body: Record<string, unknown>): Promise<Reply | undefined> => {
    const r = await session.request(op, body)
    if (disposed) return undefined
    if (r.status === RES_STATUS.locked) o.onLocked?.()
    return r
  }

  /** Reads the list from its start, as many rows as it held (within a page's ceiling): what was paged in stays in view. */
  const read = async (kind: ItemKind): Promise<void> => {
    if (reading.has(kind)) { again.add(kind); return }
    reading.add(kind)
    try {
      do {
        again.delete(kind)
        const s = state[kind] as ListState<unknown>
        s.reads++
        s.stale = false
        const limit = Math.min(PAGE_MAX, Math.max(LIST_PAGE, s.rows.length))
        const usedFilter = filter
        const r = await ask(OP[kind], kind === 'issues' ? issueListBody(filter, limit) : kind === 'efforts' ? { limit } : {})
        if (!r) return
        if (kind === 'issues' && usedFilter !== filter) { again.add(kind); continue }
        const page = r.status === RES_STATUS.ok ? (kind === 'issues' ? issuePageOf(r.body) : kind === 'boards' ? boardsOf(r.body) : effortPageOf(r.body)) : undefined
        if (page) { s.rows = page.rows; if (page.next) s.next = page.next; else delete s.next; delete s.problem }
        else { s.problem = refusalOf(r.status, r.body); s.rows = []; delete s.next }
        s.loaded = true
        notify()
      } while (again.has(kind) && !disposed)
    } finally { reading.delete(kind) }
  }

  const more = async (kind: ItemKind): Promise<void> => {
    const s = state[kind] as ListState<IssueRow | EffortRow>
    if (!s.next || reading.has(kind) || kind === 'boards') return
    reading.add(kind)
    try {
      s.reads++
      const after = s.next
      const r = await ask(OP[kind], kind === 'issues' ? issueListBody(filter, LIST_PAGE, after) : { limit: LIST_PAGE, cursor: after })
      if (!r) return
      const page = r.status === RES_STATUS.ok ? (kind === 'issues' ? issuePageOf(r.body) : effortPageOf(r.body)) : undefined
      if (page) {
        const seen = new Set(s.rows.map((x) => x.id))
        s.rows = [...s.rows, ...(page.rows as (IssueRow | EffortRow)[]).filter((x) => !seen.has(x.id))]
        if (page.next) s.next = page.next; else delete s.next
      } else s.problem = refusalOf(r.status, r.body)
      notify()
    } finally {
      reading.delete(kind)
      if (again.has(kind) && !disposed) void read(kind)
    }
  }

  return {
    get issues() { return state.issues },
    get boards() { return state.boards },
    get efforts() { return state.efforts },
    get filter() { return filter },
    show: (kind) => { const s = state[kind]; if (!disposed && (!s.loaded || s.stale)) void read(kind) },
    more: (kind) => { if (!disposed) void more(kind) },
    setFilter: (f) => {
      if (f === filter || disposed) return
      filter = f
      state.issues.rows = []
      delete state.issues.next
      state.issues.loaded = false
      notify()
      void read('issues')
    },
    changed: (c, shown) => {
      if (disposed) return
      for (const kind of listsOfChange(c)) {
        const s = state[kind]
        if (!s.loaded) continue
        if (kind === shown) void read(kind)
        else s.stale = true
      }
    },
    onChange: (l) => { listeners.add(l); return { dispose: () => { listeners.delete(l) } } },
    dispose: () => { disposed = true; listeners.clear() },
  }
}
