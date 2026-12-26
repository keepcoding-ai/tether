// The one clock of the impediments: every blocked step has something that makes it be reviewed, and this is what calls its owner when
// that happens. One timer for all the issues, pointed at the nearest of the deadlines, the calls to make again and, only while an
// awake issue waits for a resource of the machine, the next check of it. It reads no file to know when: the store keeps what it
// follows beside the summaries (`watches`). What is due, and its words, are the rules' (hold-watch.ts).
//
// A call is written on the record first and only then goes out, so a crash between the two loses that one call and never repeats it
// for ever. What cannot go out yet (the owner's pane is asleep and another was raised less than a minute ago, or the person is
// typing in it) is not written either: it stays due and is tried again.
//
// Waking: a pane the app suspended is resumed by the delivery itself, a hibernated one is started here. Both count for one pace, a
// pane a minute. The clock never changes the state of a step.
import { connect } from 'node:net'
import { statfs } from 'node:fs/promises'
import { freemem } from 'node:os'
import { join, parse, resolve } from 'node:path'
import { slotIsLive, slotTitle } from '../../../app/shared/agent-info.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { PollClock } from '../../channels/daemon/fanout.ts'
import { CHECK_MINUTES, hearsEvent } from '../hold-view.ts'
import { dueCalls, nextCallAt, ownerLine, stoppedAt, tellsTo, toLine, watchOf, writeCalls, type Call, type CallWorld, type MadeCall } from '../hold-watch.ts'
import { ownerHere } from '../away-rules.ts'
import { derivePlan } from '../plan-walk.ts'
import { USER, type Who } from '../rules.ts'
import type { Issue, IssueEvent, Resource, ResourceCheck, Summary, Watch } from '../schema.ts'
import type { Notifier } from './notify.ts'
import type { IssuesStore, Watched } from './store.ts'

/** How often a resource is looked at, while something waits for it. */
export const CHECK_MS = CHECK_MINUTES * 60_000
/** At most one pane is raised in this time, and what could not go out is tried again after it. */
export const RAISE_MS = 60_000
/** How long an issue whose record refused the call is left alone. */
const RETRY_MS = 10 * 60_000
/** setTimeout's largest delay; a farther moment re-arms when it fires. */
const MAX_DELAY_MS = 2 ** 31 - 1
const GB = 1024 ** 3

const PROCESS_CLOCK: PollClock = {
  now: () => Date.now(),
  set: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t },
  clear: (t) => clearTimeout(t as NodeJS.Timeout),
}

/** What the machine has now. */
export interface Machine {
  /** GB free. */
  memory(): number | Promise<number>
  /** GB free in the disk that holds `path`. */
  disk(path: string): number | Promise<number>
  internet(): Promise<boolean>
}

/** Hosts the product already talks to; one that answers is enough. */
const NET_HOSTS = ['api.anthropic.com', 'github.com'] as const
const NET_TIMEOUT_MS = 4000

/** Whether a connection to `host` opens. Nothing is sent over it. */
const opens = (host: string): Promise<boolean> => new Promise((resolve) => {
  const s = connect({ host, port: 443 })
  const done = (ok: boolean): void => { s.destroy(); resolve(ok) }
  s.setTimeout(NET_TIMEOUT_MS, () => done(false))
  s.once('connect', () => done(true))
  s.once('error', () => done(false))
})

const THIS_MACHINE: Machine = {
  memory: () => freemem() / GB,
  disk: async (path) => { const s = await statfs(path); return s.bavail * s.bsize / GB },
  internet: async () => (await Promise.all(NET_HOSTS.map(opens))).some(Boolean),
}

/** Where the disk of a folder is looked at: its drive or share on Windows, so folders of one disk are one check; elsewhere the folder itself, which may be a mount of its own. */
export const diskOf = (folder: string): string => (process.platform === 'win32' ? parse(resolve(folder)).root.toUpperCase() : resolve(folder))

export interface HoldClockOptions {
  store: Pick<IssuesStore, 'ready' | 'watches' | 'closedAt' | 'actOnItems' | 'onChange'>
  slots: Pick<TetherDaemon['slots'], 'get' | 'start' | 'userFree'>
  /** The desk map, which also says that a pane is asleep. */
  desks?: Partial<Pick<TetherDaemon['desks'], 'deskOf'>>
  notifier: Pick<Notifier, 'say'>
  io: Pick<TetherDaemon['io'], 'tryReadText' | 'writeTextAtomic'>
  home: string
  /** Where it keeps when it first ran in this home. Default: `<home>/issues/clock.json`. */
  bornPath?: string
  log(msg: string): void
  /** Who signs what the tether writes in an issue. */
  author: Who
  machine?: Machine
  clock?: PollClock
}

export interface HoldClock {
  /** The owner was told something of a held step by another way: if its pane is hibernated it is started, at the clock's pace. */
  wake(slotId: string): void
  /** The last check, since the tether started, of a resource as this issue waits for it: of the disk, the one of its owner's folder. An issue has one owner, so one reading per resource says it all. */
  lastCheck(issue: Pick<Issue, 'owner' | 'away'>, resource: Resource): ResourceCheck | undefined
  /** When the owner of an issue that stopped with nothing on the record will be asked (no `calls`), or last was; undefined when there is nothing to ask or nobody. From memory: complete once `ready`. */
  ask(issue: Pick<Summary, 'owner' | 'pause' | 'away'>, stopped: Watch['stopped']): Summary['ask']
  /** Resolves when `ask` can answer: one small file read, started with the clock. Never rejects. */
  ready: Promise<void>
  /** For tests: resolves when nothing is being done. */
  settled(): Promise<void>
  /** Stops the timer; resolves when what was being written is written. */
  dispose(): Promise<void>
}

type Sleep = 'asleep' | 'suspended'

export function createHoldClock(o: HoldClockOptions): HoldClock {
  const { store, slots } = o
  const clock = o.clock ?? PROCESS_CLOCK
  const machine = o.machine ?? THIS_MACHINE
  const bornPath = o.bornPath ?? join(o.home, 'issues', 'clock.json')
  let timer: unknown
  let disposed = false
  let running: Promise<void> | undefined
  /** The call being written and told: the end waits for it and for the write of clock.json, not for the rest of a pass (a look at the network may take seconds). */
  let calling: Promise<void> | undefined
  let again = false
  let unhear: (() => void) | undefined
  /** When this clock first ran in this home (`clock.json`): read as the clock is made; undefined until then. */
  let born: number | undefined
  /** clock.json does not have it: it is written the first time a stopped issue is seen. */
  let bornUnsaved = false
  /** The write of clock.json once started: the end waits for it. */
  let saving: Promise<void> | undefined
  let raisedAt = -Infinity
  /** Panes raised within the last RAISE_MS: they are coming, though their state may not say so yet. */
  const raised = new Map<string, number>()
  /** Panes to raise when the pace allows, with what they are to be told (nothing: they were told already). */
  const waiting = new Map<string, { lines: string[]; issue: Pick<Issue, 'id' | 'number'> | undefined }>()
  /** Issues whose record refused the call, until when. */
  const refused = new Map<string, number>()
  /** The last check of each place (`placeOf`). */
  const checks = new Map<string, ResourceCheck>()
  let checkAt: number | undefined

  const reasonOf = (e: unknown): string => (e as Error | null)?.message ?? String(e)

  // ---- the panes -----------------------------------------------------------------------------

  /** The owner, when it is an agent with a pane on this machine. */
  const ownerOf = (issue: Pick<Issue, 'owner' | 'away'>): string | undefined => {
    const id = ownerHere(issue)
    const s = id === undefined || id === USER ? undefined : slots.get(id)
    return s && s.kind !== 'shell' ? s.slotId : undefined
  }
  /**
   * How a pane sleeps; undefined when it runs, was just raised, or ended by itself. One that ended by itself is not a sleep of the
   * tether's: nothing starts it, and what it is told waits for whoever opens it again. Only the hibernated and the suspended are raised.
   */
  function sleepOf(slotId: string): Sleep | undefined {
    const s = slots.get(slotId)
    if (!s || slotIsLive(s) || fresh(slotId)) return undefined
    const desk = o.desks?.deskOf?.(slotId)
    const pane = desk?.panes.find((p) => p.id === slotId)
    if (s.want === 'asleep' || desk?.asleep === true || pane?.asleep === true) return 'asleep'
    return s.want === 'suspended' || pane?.suspended === true ? 'suspended' : undefined
  }
  const fresh = (slotId: string): boolean => { const at = raised.get(slotId); return at !== undefined && Math.abs(clock.now() - at) < RAISE_MS }
  /** The pace leaves one more pane to be raised; a clock set back does not hold it. */
  const mayRaise = (): boolean => Math.abs(clock.now() - raisedAt) >= RAISE_MS
  /** Whether a line can go to this pane now. */
  const reachable = (slotId: string): boolean => {
    const sleep = sleepOf(slotId)
    return sleep === undefined || (mayRaise() && (sleep === 'suspended' || slots.userFree(slotId)))
  }

  /** Tells a pane that is `reachable`, and raises it when it sleeps. */
  async function tell(slotId: string, lines: readonly string[], issue: Pick<Issue, 'id' | 'number'> | undefined, start = true): Promise<void> {
    const sleep = sleepOf(slotId)
    if (sleep === 'suspended' || (sleep === 'asleep' && start)) {
      raisedAt = clock.now()
      for (const id of [...raised.keys()]) if (!fresh(id)) raised.delete(id)
      raised.set(slotId, raisedAt)
    }
    if (lines.length > 0 && issue) await o.notifier.say(slotId, lines, issue)
    if (sleep === 'asleep' && start && !disposed) {
      slots.start(slotId, 'resume').catch((e: unknown) => o.log(`issues: o painel ${slotId}, hibernado, não voltou para rever um impedimento: ${reasonOf(e)}; o aviso espera por ele`))
    }
  }

  /** An agent an issue is for: its line goes now, or waits for the pace when it would raise a suspended pane. A hibernated one gets it when it comes back. */
  async function tellTo(slotId: string, lines: string[], issue: Pick<Issue, 'id' | 'number'>): Promise<void> {
    if (sleepOf(slotId) !== 'suspended' || mayRaise()) return tell(slotId, lines, issue, false)
    waiting.set(slotId, { lines: [...waiting.get(slotId)?.lines ?? [], ...lines], issue })
  }

  async function raiseWaiting(): Promise<void> {
    for (const [slotId, w] of [...waiting]) {
      if (disposed) return
      if (!slots.get(slotId)) { waiting.delete(slotId); continue }
      if (!reachable(slotId)) continue
      waiting.delete(slotId)
      await tell(slotId, w.lines, w.issue)
    }
  }

  // ---- the machine ---------------------------------------------------------------------------

  /** The holds that wait for a resource and were not told of it yet, oldest first. */
  function wanting(open: readonly Watched[]): { x: Watched; id: string; at: string; resource: Resource; place: string; free: number }[] {
    return open.flatMap((x) => x.watch.holds.flatMap((h) => (h.wait.resource !== undefined && hearsEvent(h) && (!h.woke || ownerOf(x.summary)) ? [{ x, id: h.id, at: h.at, resource: h.wait.resource, place: placeOf(x.summary, h.wait.resource), free: h.wait.free ?? 0 }] : [])))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  }

  /** The disk an issue's agent works in: the one of its owner's folder, the tether's home with no owner or no folder. */
  const diskFor = (issue: Pick<Issue, 'owner' | 'away'>): string => { const owner = ownerOf(issue); return diskOf((owner === undefined ? undefined : slots.get(owner)?.cwd) || o.home) }
  /** What one check looks at: a resource of the machine, or one of its disks. */
  const placeOf = (issue: Pick<Issue, 'owner' | 'away'>, resource: Resource): string => (resource === 'disk' ? `disk ${diskFor(issue)}` : resource)

  async function look(resource: Resource, place: string): Promise<ResourceCheck | undefined> {
    try {
      const found = resource === 'internet' ? { up: await machine.internet() }
        : { free: Math.max(0, await (resource === 'disk' ? machine.disk(place.slice('disk '.length)) : machine.memory())) }
      const check: ResourceCheck = { resource, at: new Date(clock.now()).toISOString(), ...found }
      checks.set(place, check)
      return check
    } catch (e) {
      o.log(`issues: a checagem de ${place} falhou: ${reasonOf(e)}; tento de novo em ${CHECK_MS / 60_000} minutos`)
      return undefined
    }
  }

  /**
   * One look at each resource somebody waits for (each disk apart), when its time comes, and the hold each one is found for: only the
   * oldest that fits, so that those waiting for the same thing do not come back together and use it up. By issue, the hold and the GB free.
   */
  async function checkMachine(open: readonly Watched[]): Promise<Map<string, Map<string, number | undefined>>> {
    const hits = new Map<string, Map<string, number | undefined>>()
    const wants = wanting(open)
    const now = clock.now()
    if (wants.length === 0) { checkAt = undefined; return hits }
    // The first look comes one interval after somebody starts to wait; a clock set back does not push it further.
    checkAt = Math.min(checkAt ?? Infinity, now + CHECK_MS)
    if (now < checkAt) return hits
    checkAt = now + CHECK_MS
    for (const [place, resource] of new Map(wants.map((w) => [w.place, w.resource]))) {
      const check = await look(resource, place)
      const fits = (free: number): boolean => check !== undefined && (resource === 'internet' ? check.up === true : check.free! >= free)
      const first = wants.find((w) => {
        const owner = ownerOf(w.x.summary)
        return w.place === place && fits(w.free) && !(refused.has(w.x.summary.id)) && (owner === undefined || reachable(owner))
      })
      if (first) hits.set(first.x.summary.id, (hits.get(first.x.summary.id) ?? new Map<string, number | undefined>()).set(first.id, check!.free))
    }
    return hits
  }

  // ---- the calls -----------------------------------------------------------------------------

  /** Reads the date this clock first ran here; with none on the disk, it is now. */
  async function readBorn(): Promise<void> {
    const text = await o.io.tryReadText(bornPath).catch(() => undefined)
    try {
      const at = text === undefined ? NaN : Date.parse((JSON.parse(text) as { since?: string }).since ?? '')
      if (!Number.isNaN(at)) { born = at; return }
    } catch { /* not readable: it counts from now */ }
    born = clock.now()
    bornUnsaved = true
  }
  const bornKnown = readBorn()
  async function saveBorn(): Promise<void> {
    await bornKnown
    // No write starts after the end: nothing would wait for it.
    if (disposed || !bornUnsaved) return
    bornUnsaved = false
    await (saving = o.io.writeTextAtomic(bornPath, `${JSON.stringify({ version: 1, since: new Date(born!).toISOString() })}\n`)
      .catch((e: unknown) => o.log(`issues: ${bornPath} não foi gravado: ${reasonOf(e)}; as issues paradas contam o dia de novo no próximo início`)))
  }

  const worldOf = (owner: string | undefined): CallWorld => ({ now: clock.now(), born: born ?? clock.now(), closedAt: (id) => store.closedAt(id), reachable: owner !== undefined })

  /** Writes what is due of one issue on its record, then tells who must know. The rules look again at the fresh record: what changed meanwhile is not called for. */
  async function call(x: Watched, fits: ReadonlyMap<string, number | undefined> | undefined): Promise<void> {
    const { id, number } = x.summary
    const owner = ownerOf(x.summary)
    let made: MadeCall[] = []
    let after: Issue
    try {
      after = (await store.actOnItems(id, o.author, (doc, stamp, issue) => {
        const none = { doc, changed: [], removed: [], entries: [] }
        const watch = issue.pause || issue.away?.owner || ownerOf(issue) !== owner ? undefined : watchOf(issue, doc, derivePlan(doc.plan))
        if (!watch || disposed) return none
        const calls: Call[] = dueCalls(watch, worldOf(owner), fits)
        const name = owner === undefined ? undefined : issue.ownerName || slotTitle(slots.get(owner)!)
        const w = writeCalls(doc, calls, { ...(name === undefined ? {} : { owner: name }), to: issue }, stamp)
        made = w.made
        return w.result
      })).issue
    } catch (e) {
      o.log(`issues: a chamada do dono da issue ${id} não foi gravada e ninguém foi chamado: ${reasonOf(e)}; tento de novo em ${RETRY_MS / 60_000} minutos`)
      refused.set(id, clock.now() + RETRY_MS)
      return
    }
    if (made.length === 0) { refused.set(id, clock.now() + RAISE_MS); return }
    const ref = { id, number }
    if (owner !== undefined) await tell(owner, made.map((m) => ownerLine(after, m)), ref)
    const told = made.filter((m) => tellsTo(m, owner !== undefined))
    if (told.length > 0 && !after.away?.to && after.to !== USER && after.to !== ownerHere(after) && slots.get(after.to)) {
      const name = owner === undefined ? undefined : after.ownerName || owner
      await tellTo(after.to, told.map((m) => toLine(after, m, name)), ref)
    }
  }

  // ---- the timer -----------------------------------------------------------------------------

  /** A paused issue calls nobody; what is overdue fires when it comes back. */
  const awake = (): Watched[] => store.watches().filter((x) => !x.summary.pause)

  function point(): void {
    if (timer !== undefined) clock.clear(timer)
    timer = undefined
    if (disposed) return
    const now = clock.now()
    // What is due and did not go out (the pace, the person's typing, a refusal) is looked at again when that may have changed.
    const later = now + (mayRaise() ? RAISE_MS : RAISE_MS - Math.abs(now - raisedAt))
    let next = waiting.size > 0 ? later : Infinity
    for (const x of awake()) {
      const at = nextCallAt(x.watch, worldOf(ownerOf(x.summary)))
      if (at !== undefined) next = Math.min(next, Math.max(at > now ? at : later, refused.get(x.summary.id) ?? 0))
    }
    if (checkAt !== undefined) next = Math.min(next, Math.max(checkAt, now))
    if (next === Infinity) return
    timer = clock.set(() => { timer = undefined; trigger() }, Math.min(Math.max(0, next - now), MAX_DELAY_MS))
  }

  async function pass(): Promise<void> {
    for (const [id, until] of [...refused]) if (until <= clock.now() || until - clock.now() > RETRY_MS) refused.delete(id)
    const open = awake()
    if ((born === undefined || bornUnsaved) && open.some((x) => x.watch.stopped && !x.watch.stopped.woke)) await saveBorn()
    const hits = await checkMachine(open)
    const due = open.flatMap((x) => {
      const world = worldOf(ownerOf(x.summary))
      const at = nextCallAt(x.watch, world)
      const fits = hits.get(x.summary.id)
      return fits || (at !== undefined && at <= world.now) ? [{ x, at: at ?? world.now, fits }] : []
    }).sort((a, b) => a.at - b.at)
    for (const { x, fits } of due) {
      if (disposed) return
      const owner = ownerOf(x.summary)
      if (refused.has(x.summary.id) || (owner !== undefined && !reachable(owner))) continue
      await (calling = call(x, fits))
    }
    await raiseWaiting()
  }

  /** Looks at everything now, or once more when it is already looking. */
  function trigger(): void {
    if (disposed) return
    again = true
    running ??= (async () => {
      while (again && !disposed) {
        again = false
        await pass().catch((e: unknown) => o.log(`issues: o relógio dos impedimentos falhou numa volta: ${reasonOf(e)}`))
      }
    })().finally(() => {
      running = undefined
      // Asked between the last look and here.
      if (again && !disposed) trigger(); else point()
    })
  }

  store.ready.then(() => {
    if (disposed) return
    unhear = store.onChange((e: IssueEvent) => { refused.delete(e.id); trigger() })
    trigger()
  }, () => undefined)

  return {
    wake(slotId) {
      if (sleepOf(slotId) !== 'asleep') return
      if (!waiting.has(slotId)) waiting.set(slotId, { lines: [], issue: undefined })
      trigger()
    },
    lastCheck: (issue, resource) => checks.get(placeOf(issue, resource)),
    ask(issue, stopped) {
      if (!stopped || issue.pause) return undefined
      const owner = ownerOf(issue)
      if (owner === undefined) return undefined
      const { woke } = stopped
      if (woke && !woke.nobody) return { at: woke.at, calls: woke.n }
      // Not known yet: no hour is said rather than one that would change.
      if (!woke && born === undefined) return undefined
      return { at: new Date(stoppedAt(stopped, worldOf(owner))!).toISOString() }
    },
    ready: bornKnown,
    async settled() { await store.ready; while (running) await running },
    async dispose() {
      disposed = true
      unhear?.()
      if (timer !== undefined) clock.clear(timer)
      timer = undefined
      await Promise.all([calling, saving])
    },
  }
}
