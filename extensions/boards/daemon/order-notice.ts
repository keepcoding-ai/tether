// Telling the agent that holds a delivered list when its order changes: ONCE, 2 s after the last move, with the new order, and not at
// all when the order ends as it was. The debounce lives here, in the daemon (closing the pane loses nothing). The one timer exists only
// between a move and its notice, per board that is being moved; at rest there is none, and a board nobody moves costs nothing.
// What the agent follows is what is in sight, so grouping counts: the order told is the list's rows as grouped. A notice of this
// kind still waiting in the delivery is taken back before the new one goes (an agent has at most one of ours waiting).
import type { Summary } from '../../issues/schema.ts'
import { groupsOf } from '../view-rules.ts'
import { ORDER_NOTICE_MS, orderNoticeOf, ownHands, type HandItem } from '../hand-rules.ts'
import { orderItems, sameOrder } from '../order-rules.ts'
import type { BoardRecord } from '../schema.ts'
import { scanSummaries } from './listing.ts'
import { aboutBoard, NO_RECORD, type BoardDoor, type HandDelivery } from './ops.ts'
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

/** For each delivery of the board made on this machine (the others warn on theirs), the items of it that are in sight, in the order of the list (one read of the cut for all). */
export async function toldOrders(c: Reader, b: BoardRecord): Promise<Map<string, HandItem[]>> {
  const out = new Map<string, HandItem[]>()
  const hands = ownHands(b.hands ?? [])
  if (hands.length === 0) return out
  const list = await listInSight(c, b)
  for (const h of hands) {
    const mine = new Set(h.ids)
    out.set(h.agent, list.filter((s) => mine.has(s.id)).map((s) => ({ id: s.id, number: s.number, title: s.title, ...(s.twin ? { twin: s.twin } : {}) })))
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
  /** The issues' record opened: the notices that were due with none to read go now. */
  again(): void
  /** Resolves when every notice due so far was handed to the delivery, or failed. */
  idle(): Promise<void>
  /** Boards whose notice is waiting for its 2 s (the tests read it: it is 0 at rest). */
  readonly waiting: number
  dispose(): void
}

/** `before`: the board as it was before the first move, to know its order when the record could not be read then. */
interface Entry { timer: unknown; before: BoardRecord; baseline: Promise<Map<string, HandItem[]> | undefined>; skip: Set<string>; held?: true }

export interface OrderDeps {
  delivery: HandDelivery | undefined
  reader: Reader
  board(id: string): BoardRecord | undefined
  log(msg: string): void
  timers?: OrderTimers
  ms?: number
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
  /** The notice being made of each board: an end of the delivery meanwhile is said to it too. */
  const firing = new Map<string, Entry>()
  let disposed = false
  /** The last notice of ours for (board, agent) that may still wait in his queue. */
  const sent = new Map<string, string>()
  const key = (board: string, agent: string): string => `${board}\u0000${agent}`

  function takeBack(board: string, agent: string): void {
    const k = key(board, agent), receipt = sent.get(k)
    if (receipt === undefined) return
    sent.delete(k)
    try { if (d.delivery?.pending(agent).some((r) => r.id === receipt)) d.delivery.cancel(receipt) } catch { /* it already went */ }
  }

  function run(id: string, e: Entry): void {
    entries.delete(id)
    firing.set(id, e)
    const it = fire(id, e).finally(() => { running.delete(it); if (firing.get(id) === e) firing.delete(id) })
    running.add(it)
  }

  /** No record is open to say the order: the notice waits for it, joined to one that came after. */
  function hold(id: string, e: Entry): void {
    if (disposed || firing.get(id) !== e) return
    const newer = entries.get(id)
    if (newer) { newer.before = e.before; newer.baseline = e.baseline; return }
    entries.set(id, { ...e, timer: undefined, held: true })
  }

  async function fire(id: string, e: Entry): Promise<void> {
    const b = d.board(id)
    if (!b?.hands || b.hands.length === 0 || !d.delivery) return
    let baseline: Map<string, HandItem[]> | undefined
    try { baseline = await e.baseline } catch { baseline = undefined }
    let now: Map<string, HandItem[]>
    try {
      now = await toldOrders(d.reader, d.board(id) ?? b)
      baseline ??= await toldOrders(d.reader, e.before)
    } catch (err) {
      if ((err as { code?: unknown } | null)?.code === NO_RECORD) { hold(id, e); return }
      d.log(`quadros: não consegui montar a nova ordem de ${id}: ${(err as Error).message}`)
      return
    }
    for (const h of ownHands(b.hands)) {
      if (e.skip.has(h.agent)) continue
      const cur = now.get(h.agent) ?? []
      const was = idsOf(baseline?.get(h.agent))
      if (cur.length === 0 || (was && sameOrder(was, idsOf(cur)))) continue
      takeBack(id, h.agent)
      try {
        const r = await d.delivery.deliver(h.agent, { kind: 'notice', from: { name: 'tether', id: 'tether', role: 'system' }, body: orderNoticeOf(b.name, cur), about: aboutBoard(id) })
        if (r.state === 'queued') { sent.set(key(id, h.agent), r.id); while (sent.size > KEPT) sent.delete(sent.keys().next().value as string) }
      } catch (err) { d.log(`quadros: o aviso da nova ordem de ${id} ao painel ${h.agent} falhou: ${(err as Error).message}`) }
    }
  }

  return {
    touch(before, after) {
      if (!d.delivery || !before || !after?.hands || ownHands(after.hands).length === 0 || !moves(before, after)) return
      let e = entries.get(after.id)
      if (!e) {
        const base = toldOrders(d.reader, before).catch(() => undefined)
        e = { timer: undefined, before, baseline: base, skip: new Set() }
        entries.set(after.id, e)
      } else timers.clear(e.timer)
      const entry = e
      delete entry.held
      entry.timer = timers.set(() => { run(after.id, entry) }, ms)
    },
    forget(board, agent) {
      const e = entries.get(board)
      if (agent === undefined) {
        if (e) { timers.clear(e.timer); entries.delete(board) }
        firing.delete(board)
        for (const k of [...sent.keys()]) if (k.startsWith(`${board}\u0000`)) takeBack(board, k.slice(board.length + 1))
        return
      }
      e?.skip.add(agent)
      firing.get(board)?.skip.add(agent)
      takeBack(board, agent)
    },
    again() { for (const [id, e] of [...entries]) if (e.held) run(id, e) },
    async idle() { while (running.size > 0) await Promise.all(running) },
    get waiting() { return entries.size },
    dispose() {
      disposed = true
      for (const e of entries.values()) timers.clear(e.timer)
      entries.clear()
    },
  }
}
