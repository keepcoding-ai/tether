// The clock of the steps: while a window of the app is watching, it keeps the count of every declared background command up to
// date (verbs/work-steps.ts) and tells the app what changed. The count is the one `agents work` reads, so no byte is read twice.
//
// - One timer for all of it, armed only while a connection of the app watches and a declared command is left to count; with
//   nobody watching nothing is kept and nothing is read. The next beat starts BEAT_MS after the last one ended.
// - The disk is shared with every write of the extensions (`api.io` is one queue), hence the ceilings of a beat. Commands take
//   turns: who was looked at goes to the end of the queue, who found no bytes left in the beat keeps its place at the front.
// - A track is never changed into another command, declaration or end: it is replaced, and what was still being read for the old
//   one is thrown away when it comes back.
import { toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { ExtRequestContext, TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { SlotState, SlotWorkItem } from '../../../src/daemon/protocol.ts'
import { WORK_SIGNS_REQUEST, WORK_STEPS_EVENT, WORK_WATCH_REQUEST, type WorkSigns, type WorkSteps } from '../work-steps-names.ts'
import { BAD_PATH, openOutput, whyUnread } from './verbs/work-output.ts'
import { InvalidPlans, onPlansChanged, PIECE_BYTES, readPlans, type StepCount, type StepCounts, type WorkPlan } from './verbs/work-steps.ts'
import type { WatchTimers } from './watch.ts'

export const BEAT_MS = 2000
export const BEAT_COMMANDS = 50
export const BEAT_BYTES = 8 * 1024 * 1024
/** Operations of the clock on the disk at once, of any kind. */
export const LANES = 8
/** Commands followed, below what `StepCounts` keeps, so that the reads of the verb do not push the clock's counts out. */
export const TRACKS_MAX = 1500
/** Failed reads in a row before a command is left alone; the wait between them doubles each time (some 4 minutes in all). */
export const MISSES_MAX = 7

type ClockApi = Pick<TetherDaemon, 'io' | 'home' | 'log' | 'slots' | 'events'>

const realTimers: WatchTimers = {
  set: (fn, ms) => { const h = setTimeout(fn, ms); h.unref(); return h },
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
}

interface Track {
  readonly key: string
  readonly slotId: string
  readonly item: SlotWorkItem
  readonly plan: WorkPlan
  /** The last count that reached the end of the output. */
  shown?: { done: number; total: number; signAt: string }
  /** What the windows were last told. */
  sent?: { done: number; total: number }
  /** How far the count went, and the size of the output when it last reached the end. */
  read: number
  counted?: number
  misses: number
  /** The beat before which it is not tried again. */
  notBefore: number
}

interface Pane {
  work: readonly SlotWorkItem[]
  plans: Map<string, WorkPlan>
  tracks: Map<string, Track>
  loading?: boolean
  loadAgain?: boolean
  told?: boolean
}

/** At most `free` operations at once; the others wait in order. */
class Lanes {
  private free: number
  private readonly waiting: (() => void)[] = []
  constructor(free: number) { this.free = free }

  async run<T>(op: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--
    else await new Promise<void>((go) => { this.waiting.push(go) })
    try { return await op() } finally {
      const next = this.waiting.shift()
      if (next) next()
      else this.free++
    }
  }
}

const samePlan = (a: WorkPlan, b: WorkPlan): boolean => a.at === b.at && a.total === b.total && JSON.stringify(a.marks) === JSON.stringify(b.marks)

export class WorkClock {
  private readonly api: ClockApi
  private readonly counts: StepCounts
  private readonly timers: WatchTimers
  private readonly lanes = new Lanes(LANES)
  private readonly watchers = new Set<number>()
  private readonly panes = new Map<string, Pane>()
  private readonly tracks = new Map<string, Track>()
  /** What is left to count, in the order of the turns. */
  private readonly queue = new Set<Track>()
  private readonly signing = new Map<string, Promise<WorkSigns>>()
  private timer: unknown
  private beating = false
  private beats = 0
  /** Some declared command was left out for lack of room. */
  private overflow = false
  private toldOverflow = false
  private toldFailure = false

  constructor(api: ClockApi, counts: StepCounts, opts: { timers?: WatchTimers } = {}) {
    this.api = api
    this.counts = counts
    this.timers = opts.timers ?? realTimers
  }

  /** Whether a timer is alive now (tests prove it is not, with nothing to count). */
  get armed(): boolean { return this.timer !== undefined }

  // ---- the windows ------------------------------------------------------------------------------

  watch(conn: number): WorkSteps {
    const first = this.watchers.size === 0
    this.watchers.add(conn)
    if (first) for (const s of this.api.slots.list()) this.stateChanged(s)
    return { items: [...this.tracks.values()].flatMap((t) => (t.shown ? [{ slotId: t.slotId, id: t.item.id, ...t.shown }] : [])) }
  }

  connClosed(conn: number): void {
    if (this.watchers.delete(conn) && this.watchers.size === 0) this.stop()
  }

  /** The last sign of each running command of the pane, declared or not. Who asks while it is being read gets the same answer. */
  signs(slotId: string): Promise<WorkSigns> {
    const asked = this.signing.get(slotId)
    if (asked) return asked
    const running = (this.api.slots.get(slotId)?.work ?? []).filter((w) => !w.end)
    const reading = Promise.all(running.map(async ({ id, output }) => {
      const opened = await this.lanes.run(() => openOutput(this.api.io, output, id))
      return opened.path === undefined ? [] : [{ id, signAt: opened.lastSign }]
    })).then((items) => ({ items: items.flat() })).finally(() => { this.signing.delete(slotId) })
    this.signing.set(slotId, reading)
    return reading
  }

  // ---- what there is to count -------------------------------------------------------------------

  stateChanged(s: Pick<SlotState, 'slotId' | 'work'>): void {
    if (this.watchers.size === 0) return
    const { slotId, work } = s
    if (!work?.length) return this.slotRemoved(slotId)
    let pane = this.panes.get(slotId)
    if (!pane) this.panes.set(slotId, pane = { work: [], plans: new Map(), tracks: new Map() })
    const known = new Set(pane.work.map((w) => w.id))
    pane.work = work
    this.settle(slotId, pane)
    if (work.some((w) => !known.has(w.id))) this.load(slotId, pane)
    this.sync()
  }

  slotRemoved(slotId: string): void {
    const pane = this.panes.get(slotId)
    if (!pane) return
    this.panes.delete(slotId)
    for (const t of pane.tracks.values()) this.drop(t)
    this.sync()
  }

  plansChanged(slotId: string): void {
    const pane = this.panes.get(slotId)
    if (pane) this.load(slotId, pane)
  }

  /** Reads the declarations of the pane; asked again meanwhile, once more when it ends. */
  private load(slotId: string, pane: Pane): void {
    if (pane.loading) { pane.loadAgain = true; return }
    pane.loading = true
    const here = (): boolean => this.panes.get(slotId) === pane
    void this.lanes.run(async () => {
      do {
        pane.loadAgain = false
        if (!here()) return
        const plans = await readPlans(this.api, slotId)
        if (!here()) return
        pane.plans = new Map(pane.work.flatMap((w) => { const p = plans.get(w.id); return p ? [[w.id, p]] : [] }))
        this.settle(slotId, pane)
        this.sync()
      } while (pane.loadAgain)
    }).catch((e: unknown) => {
      // The raw error of the disk names the file.
      if (pane.told) return
      pane.told = true
      this.api.log(`passos: não consegui ler o que ${slotId} declarou (${e instanceof InvalidPlans ? 'declaração inválida' : (e as { code?: string } | null)?.code ?? 'erro'})`)
    }).finally(() => {
      pane.loading = false
      if (pane.loadAgain && here()) this.load(slotId, pane)
    })
  }

  /** Makes the tracks of the pane what its commands and declarations say now. */
  private settle(slotId: string, pane: Pane): void {
    const items = new Map(pane.work.map((w) => [w.id, w]))
    for (const [id, t] of pane.tracks) if (!items.has(id) || !pane.plans.has(id)) this.drop(t)
    for (const [id, item] of items) {
      const plan = pane.plans.get(id)
      if (!plan || item.output === undefined) continue
      const old = pane.tracks.get(id)
      const same = old !== undefined && old.item.output === item.output && old.item.since === item.since && samePlan(old.plan, plan)
      if (old && same && (old.item.end === undefined) === (item.end === undefined)) continue
      const t: Track = { key: old?.key ?? JSON.stringify([slotId, id]), slotId, item, plan, read: 0, misses: 0, notBefore: 0 }
      if (old?.sent) t.sent = old.sent
      if (old && same) {
        t.read = old.read
        if (old.shown) t.shown = old.shown
        if (old.counted !== undefined) t.counted = old.counted
      }
      if (old) this.drop(old)
      else if (!this.makeRoom(t)) continue
      this.tracks.set(t.key, t)
      pane.tracks.set(id, t)
      this.queue.add(t)
    }
  }

  /** Whether the command may be followed: with no room left, only in the place of one that started before it. */
  private makeRoom(t: Track): boolean {
    if (this.tracks.size < TRACKS_MAX) return true
    this.overflow = true
    if (!this.toldOverflow) {
      this.toldOverflow = true
      this.api.log(`passos: há mais de ${TRACKS_MAX} comandos declarados; conto só os mais novos`)
    }
    let oldest = t
    for (const o of this.tracks.values()) if (o.item.since < oldest.item.since) oldest = o
    if (oldest === t) return false
    this.drop(oldest)
    return true
  }

  private drop(t: Track): void {
    this.queue.delete(t)
    if (this.tracks.get(t.key) === t) this.tracks.delete(t.key)
    const mine = this.panes.get(t.slotId)?.tracks
    if (mine?.get(t.item.id) === t) mine.delete(t.item.id)
  }

  /** The timer exists exactly while someone watches, something is left to count and no beat is running. */
  private sync(): void {
    if (this.overflow && this.tracks.size < TRACKS_MAX) { // room again for the ones left out
      this.overflow = false
      for (const [slotId, pane] of this.panes) this.settle(slotId, pane)
    }
    const wanted = this.watchers.size > 0 && this.queue.size > 0 && !this.beating
    if (wanted && this.timer === undefined) this.timer = this.timers.set(() => { this.timer = undefined; void this.beat() }, BEAT_MS)
    else if (!wanted && this.timer !== undefined) { this.timers.clear(this.timer); this.timer = undefined }
  }

  private stop(): void {
    this.panes.clear()
    this.tracks.clear()
    this.queue.clear()
    this.overflow = false
    this.sync()
  }

  // ---- the beat ---------------------------------------------------------------------------------

  private async beat(): Promise<void> {
    this.beating = true
    this.beats++
    try {
      const picked: Track[] = []
      for (const t of this.queue) {
        if (t.notBefore > this.beats) continue
        if (picked.push(t) === BEAT_COMMANDS) break
      }
      const purse = { left: BEAT_BYTES, each: Math.max(PIECE_BYTES, Math.floor(BEAT_BYTES / picked.length)) }
      await Promise.all(picked.map((t) => this.lanes.run(() => this.look(t, purse))))
      this.tell(picked)
    } catch (e) {
      if (!this.toldFailure) this.api.log(`passos: uma batida falhou (${(e as Error | null)?.name})`)
      this.toldFailure = true
    } finally {
      this.beating = false
      this.sync()
    }
  }

  private async look(t: Track, purse: { left: number; each: number }): Promise<void> {
    if (!this.queue.has(t)) return
    const opened = await openOutput(this.api.io, t.item.output, t.item.id)
    if (!this.queue.has(t)) return
    if (opened.path === undefined) return this.miss(t, opened.why)
    if (t.counted !== opened.size) {
      const fresh = opened.size < t.read ? opened.size : opened.size - t.read
      if (purse.left < Math.min(fresh, PIECE_BYTES)) return // first in the next beat
      const limit = Math.min(purse.left, purse.each)
      purse.left -= limit
      let spent = 0
      let c: StepCount
      try {
        c = await this.counts.count({
          readRange: async (path, from, max) => {
            const r = await this.api.io.readRange(path, from, max)
            spent += r.next - from
            return r
          },
        }, t.slotId, t.item.id, opened.path, t.plan, limit)
      } catch (e) {
        if (this.queue.has(t)) this.miss(t, whyUnread(e))
        return
      } finally { purse.left += limit - spent }
      if (!this.queue.has(t)) return
      t.read = c.read
      t.misses = 0
      if (!c.whole) return this.toTheEnd(t)
      t.counted = c.size
      t.shown = { done: c.done, total: t.plan.total, signAt: opened.lastSign }
    } else if (t.shown) t.shown = { ...t.shown, signAt: opened.lastSign }
    t.misses = 0
    if (t.item.end) this.queue.delete(t)
    else this.toTheEnd(t)
  }

  private toTheEnd(t: Track): void {
    this.queue.delete(t)
    this.queue.add(t)
  }

  /** `why` is one of the fixed sentences of work-output.ts: no path in it. */
  private miss(t: Track, why: string): void {
    t.misses++
    if (why === BAD_PATH || t.misses >= MISSES_MAX) {
      this.queue.delete(t)
      this.api.log(`passos: deixei de contar um comando de ${t.slotId}: ${why}`)
      return
    }
    t.notBefore = this.beats + 2 ** t.misses
    this.toTheEnd(t)
  }

  private tell(picked: readonly Track[]): void {
    const items: WorkSteps['items'] = []
    for (const { key } of picked) {
      const t = this.tracks.get(key) // the one in its place, when it was replaced during the beat
      if (!t?.shown) continue
      const { done, total } = t.shown
      if (t.sent?.done === done && t.sent.total === total) continue
      t.sent = { done, total }
      items.push({ slotId: t.slotId, id: t.item.id, ...t.shown })
    }
    if (items.length > 0) this.api.events.emit(WORK_STEPS_EVENT, { items } satisfies WorkSteps, { to: 'person' })
  }

  dispose(): void {
    this.watchers.clear()
    this.stop()
  }
}

/** The windows of the app only: neither an agent, nor the CLI, nor a device from afar turns the clock on. */
function appConn(ctx: ExtRequestContext): number {
  if (ctx.client !== 'app' || ctx.conn === undefined) throw new DoorError('app-only', 'os passos dos comandos são só do app')
  return ctx.conn
}

/** Wiring in daemon.ts; `counts` is the one the `work` verb was made with. */
export function registerWorkClock(api: ClockApi & Pick<TetherDaemon, 'requests' | 'onSlot'>, counts: StepCounts, opts: { timers?: WatchTimers } = {}): IDisposable[] {
  const clock = new WorkClock(api, counts, opts)
  return [
    api.requests.handle(WORK_WATCH_REQUEST, (_args, ctx) => clock.watch(appConn(ctx))),
    api.requests.handle(WORK_SIGNS_REQUEST, (args, ctx) => {
      appConn(ctx)
      const slot = (args as { slot?: unknown } | null | undefined)?.slot
      if (typeof slot !== 'string') throw new DoorError('bad-request', 'slot: o id de um slot')
      return clock.signs(slot)
    }),
    api.requests.onConnClosed((conn) => clock.connClosed(conn)),
    api.slots.onState((s) => clock.stateChanged(s)),
    api.onSlot((ev) => { if (ev.kind === 'removed') clock.slotRemoved(ev.slot.slotId) }),
    onPlansChanged(api, (slotId) => clock.plansChanged(slotId)),
    toDisposable(() => clock.dispose()),
  ]
}
