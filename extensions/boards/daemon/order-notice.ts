// Telling the agent that holds a delivered list when its order changes: ONCE, 2 s after the last move, with the new order, and not at
// all when the order ends as it was. The debounce lives here, in the daemon (closing the pane loses nothing). The one timer exists only
// between a move and its notice, per board that is being moved; at rest there is none, and a board nobody moves costs nothing.
// What the agent follows is what is in sight, so grouping counts: the order told is the list's rows as grouped. A notice of this
// kind still waiting in the delivery is taken back before the new one goes (an agent has at most one of ours waiting). The delivery's
// queue survives a restart of the daemon, so which notice may wait is kept on disk too (<home>/boards/.notices/order.json; a subfolder,
// since every .json right in <home>/boards is read as a board).
import { join } from 'node:path'
import type { DaemonIo } from '../../../src/daemon/ext-api.ts'
import type { Summary } from '../../issues/schema.ts'
import { groupsOf } from '../view-rules.ts'
import { ORDER_NOTICE_MS, orderNoticeOf, type HandItem } from '../hand-rules.ts'
import { orderItems, sameOrder } from '../order-rules.ts'
import type { BoardRecord } from '../schema.ts'
import { scanSummaries } from './listing.ts'
import type { BoardDoor, HandDelivery } from './ops.ts'
import type { Env } from '../filter-rules.ts'

type Reader = { door: Pick<BoardDoor, 'list'>; now(): number; env?: Env }

/** The open issues of the board's cut, in the order of the list as it is in sight: the board's own order, then grouped as it groups. */
export async function listInSight(c: Reader, b: BoardRecord): Promise<Summary[]> {
  const open = (await scanSummaries(c.door, b.filter, c.now(), c.env)).filter((s) => s.stage !== 'closed')
  const ordered = orderItems(b.order, open)
  const by = b.grp ?? 'none'
  if (by === 'none') return ordered
  const seen = new Set<string>()
  return groupsOf(ordered, by, c.now()).flatMap((g) => g.items).filter((s) => !seen.has(s.id) && (seen.add(s.id), true))
}

/** For each delivery of the board, the items of it that are in sight, in the order of the list (one read of the cut for all). */
export async function toldOrders(c: Reader, b: BoardRecord): Promise<Map<string, HandItem[]>> {
  const out = new Map<string, HandItem[]>()
  const hands = b.hands ?? []
  if (hands.length === 0) return out
  const list = await listInSight(c, b)
  for (const h of hands) {
    const mine = new Set(h.ids)
    out.set(h.agent, list.filter((s) => mine.has(s.id)).map((s) => ({ id: s.id, number: s.number, title: s.title })))
  }
  return out
}

const idsOf = (xs: readonly HandItem[] | undefined): string[] | undefined => xs?.map((x) => x.id)

export interface OrderTimers { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }
const realTimers: OrderTimers = {
  set: (fn, ms) => { const t = setTimeout(fn, ms); (t as { unref?: () => void }).unref?.(); return t },
  clear: (h) => { clearTimeout(h as ReturnType<typeof setTimeout>) },
}

export interface OrderNotices {
  /** The record changed from `before` to `after`: if that moved the order of a delivered list, the notice is (re)set to 2 s from now. */
  touch(before: BoardRecord | undefined, after: BoardRecord | undefined): void
  /** The agent's delivery was ended or renewed (or the board is gone, no `agent`): nothing of the order is to be told, and a notice still waiting is taken back. */
  forget(board: string, agent?: string): void
  /** Resolves when every notice due so far was handed to the delivery, or failed, and what waits was written. */
  idle(): Promise<void>
  /** Resolves when the notices that waited before this start are known. Never rejects. */
  readonly ready: Promise<void>
  /** Boards whose notice is waiting for its 2 s (the tests read it: it is 0 at rest). */
  readonly waiting: number
  /** Stops the timers; resolves when what was being written is written. */
  dispose(): Promise<void>
}

interface Entry { timer: unknown; baseline: Promise<Map<string, HandItem[]> | undefined>; skip: Set<string> }

export interface OrderDeps {
  delivery: HandDelivery | undefined
  reader: Reader
  board(id: string): BoardRecord | undefined
  log(msg: string): void
  timers?: OrderTimers
  ms?: number
  /** Where the waiting notices are kept; without it, in memory only. */
  file?: { io: Pick<DaemonIo, 'tryReadText' | 'writeTextAtomic'>; home: string }
}

/** The hands whose items changed from `a` to `b`, or the order or the grouping did: whether this record change can move a told order. */
const moves = (a: BoardRecord, b: BoardRecord): boolean => {
  if (!sameOrder(a.order, b.order) || (a.grp ?? 'none') !== (b.grp ?? 'none')) return true
  const was = new Map((a.hands ?? []).map((h) => [h.agent, h.ids.join('\n')]))
  return (b.hands ?? []).some((h) => was.has(h.agent) && was.get(h.agent) !== h.ids.join('\n'))
}

const KEPT = 200

export function createOrderNotices(d: OrderDeps): OrderNotices {
  const timers = d.timers ?? realTimers
  const ms = d.ms ?? ORDER_NOTICE_MS
  const entries = new Map<string, Entry>()
  const running = new Set<Promise<void>>()
  /** The last notice of ours for (board, agent) that may still wait in his queue, oldest first; on disk too when `file` is given. */
  const sent = new Map<string, string>()
  const key = (board: string, agent: string): string => `${board}\u0000${agent}`
  const cap = (): void => { while (sent.size > KEPT) sent.delete(sent.keys().next().value as string) }
  const path = d.file ? join(d.file.home, 'boards', '.notices', 'order.json') : ''
  let dirty = false
  let writing: Promise<void> | undefined

  async function load(): Promise<void> {
    if (!d.file) return
    try {
      const text = await d.file.io.tryReadText(path)
      if (text === undefined) return
      const doc = JSON.parse(text) as { version?: unknown; waiting?: unknown } | null
      if (doc?.version !== 1 || !Array.isArray(doc.waiting)) throw new Error('formato desconhecido')
      // What was set while reading is newer than the file.
      const newer = [...sent]
      sent.clear()
      for (const x of doc.waiting as ({ board?: unknown; agent?: unknown; receipt?: unknown } | null)[]) {
        if (typeof x?.board === 'string' && typeof x.agent === 'string' && typeof x.receipt === 'string') sent.set(key(x.board, x.agent), x.receipt)
      }
      for (const [k, receipt] of newer) { sent.delete(k); sent.set(k, receipt) }
      cap()
    } catch (e) { d.log(`quadros: não consegui ler ${path}: ${(e as Error).message}; sigo sem os avisos que esperavam`) }
  }
  const ready = load()

  /** One write at a time, always of the latest state; changes made while it goes are written after it. */
  function save(): void {
    const file = d.file
    if (!file) return
    dirty = true
    writing ??= (async () => {
      await ready
      while (dirty) {
        dirty = false
        const waiting = [...sent].map(([k, receipt]) => { const [board, agent] = k.split('\u0000'); return { board, agent, receipt } })
        try { await file.io.writeTextAtomic(path, `${JSON.stringify({ version: 1, waiting })}\n`) } catch (e) { d.log(`quadros: ${path} não foi gravado: ${(e as Error).message}`) }
      }
      writing = undefined
    })()
  }

  function takeBack(board: string, agent: string): void {
    const k = key(board, agent), receipt = sent.get(k)
    if (receipt === undefined) return
    sent.delete(k)
    save()
    try { if (d.delivery?.pending(agent).some((r) => r.id === receipt)) d.delivery.cancel(receipt) } catch { /* it already went */ }
  }

  async function fire(id: string, e: Entry): Promise<void> {
    entries.delete(id)
    const b = d.board(id)
    if (!b?.hands || b.hands.length === 0 || !d.delivery) return
    let baseline: Map<string, HandItem[]> | undefined
    try { baseline = await e.baseline } catch { baseline = undefined }
    let now: Map<string, HandItem[]>
    try { now = await toldOrders(d.reader, d.board(id) ?? b) } catch (err) { d.log(`quadros: não consegui montar a nova ordem de ${id}: ${(err as Error).message}`); return }
    for (const h of b.hands) {
      if (e.skip.has(h.agent)) continue
      const cur = now.get(h.agent) ?? []
      const was = idsOf(baseline?.get(h.agent))
      if (cur.length === 0 || (was && sameOrder(was, idsOf(cur)))) continue
      await ready
      takeBack(id, h.agent)
      try {
        const r = await d.delivery.deliver(h.agent, { kind: 'notice', from: { name: 'tether', id: 'tether', role: 'system' }, body: orderNoticeOf(b.name, cur) })
        if (r.state === 'queued') { sent.set(key(id, h.agent), r.id); cap(); save() }
      } catch (err) { d.log(`quadros: o aviso da nova ordem de ${id} ao painel ${h.agent} falhou: ${(err as Error).message}`) }
    }
  }

  return {
    touch(before, after) {
      if (!d.delivery || !before || !after?.hands || after.hands.length === 0 || !moves(before, after)) return
      let e = entries.get(after.id)
      if (!e) {
        const base = toldOrders(d.reader, before).catch(() => undefined)
        e = { timer: undefined, baseline: base, skip: new Set() }
        entries.set(after.id, e)
      } else timers.clear(e.timer)
      const entry = e
      entry.timer = timers.set(() => {
        const run = fire(after.id, entry)
        running.add(run)
        void run.finally(() => running.delete(run))
      }, ms)
    },
    forget(board, agent) {
      const e = entries.get(board)
      if (agent === undefined) {
        if (e) { timers.clear(e.timer); entries.delete(board) }
        for (const k of [...sent.keys()]) if (k.startsWith(`${board}\u0000`)) takeBack(board, k.slice(board.length + 1))
        return
      }
      e?.skip.add(agent)
      takeBack(board, agent)
    },
    async idle() { while (running.size > 0 || writing) await Promise.all([...running, writing]) },
    ready,
    get waiting() { return entries.size },
    async dispose() {
      for (const e of entries.values()) timers.clear(e.timer)
      entries.clear()
      while (writing) await writing
    },
  }
}
