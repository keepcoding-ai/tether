// tetherd's side of background processes: the cards in memory, the connection to tether-procd, reconciliation
// with what the host and the run files say, the acts (start, stop, restart, forget), the declared uses that guard
// stop/restart/forget, the ports view, and the notices left to the panels that use a process. tetherd is the only
// writer of the history. It never restarts anything by itself, and kills only by pid + creation time (a process
// that the host lost but somehow survived), never by name.
import { userInfo } from 'node:os'
import { slotNoticesPath } from '../core/paths.ts'
import { perf } from '../core/perf.ts'
import type { SlotStore } from '../core/slot-store.ts'
import type { Executor } from '../exec/executor.ts'
import { isSameProcess, pidExists, processStartTime } from '../core/liveness.ts'
import { HostClient, HostRequestError } from '../procd/client.ts'
import type { HostRun, RunExit } from '../procd/protocol.ts'
import { relativeTime } from '../cli/format.ts'
import { sampleProcessTable, systemMemory } from './memory.ts'
import { detectProblems, ProblemBook, type ProblemOptionId, type ProblemProc, type ProcProblem } from './proc-problems.ts'
import { noticeLine, quoted } from './notices.ts'
import { askLease, CLOSE_REASON_TEXT, investigateText, LEASE_POLICY, LEASE_SWEEP_MS, LeaseClock, newLease, ownerGone, parseSpan, RAN_OUT_REASON, type Lease } from '../../app/shared/resource-lease.ts'
import { AfarCaps, afarDevice, type Release } from './afar-caps.ts'

const unknownProc = (name: string): ProcError => new ProcError('unknown-proc', `não há processo ${name} (veja: tether proc ls)`)
const tooMany = (message: string): never => { throw new ProcError('too-many', message) }
import { buildPortRows, listListeners, ownerText, probePort, treeOwners, type PortRow } from './ports.ts'
import { markAgentProcess } from './asker.ts'
import type { OfBeing } from './beings/origin.ts'
import { LaunchError, planForAsync } from './proc-launch.ts'
import {
  actionText,
  activeWait,
  applyNote,
  authorText,
  checkName,
  clockTime,
  deriveState,
  hasEnded,
  INFO_EVENTS,
  inUseBoard,
  liveUses,
  normalizeNoteInput,
  normalizeRecipe,
  othersUses,
  normalizeWaitInput,
  ownerName,
  pendingRequest,
  ProcError,
  ProcFiles,
  PURPOSE_MAX,
  isWaitHolder,
  recipeDiff,
  recipeOf,
  replay,
  starterText,
  statusText,
  waitRefusalText,
  USE_DEFAULT,
  USE_MAX_MS,
  useKey,
  useView,
  withNote,
  type AdoptFile,
  type GuardedAction,
  type ProcAuthor,
  type ProcBy,
  type ProcCard,
  type ProcEvent,
  type ProcNoteInput,
  type ProcRecipe,
  type ProcState,
  type ProcUse,
  type ProcWait,
  type UseView,
} from './procs.ts'
import { flatText, formatInterval, parseInterval, RondaError } from './ronda.ts'
import type { Event } from './protocol.ts'
import { killTree } from './pty.ts'
import { ExpiryQueue, PURGE_EVERY_MS, RETENTION_DEFAULT_DAYS, retentionMsOf, type ResourceCounts } from '../../app/shared/resource-life.ts'

/** How long a lost host connection is retried (without launching) before its processes count as lost with it. */
export const HOST_RECONNECT_MS = 3_000
const PLAN_COLS = 120
const PLAN_ROWS = 30
/** A refused panel hears "free again" only within this window. */
const REFUSED_KEEP_MS = 30 * 60_000
/** After killing an adopted process: how long its death and its ports' release are awaited. */
const EXTERNAL_GONE_MS = 8_000
const NOTICE_PREFIX = '[tether] processes: '

/** The recipe is an agent's; one from before `recipeBy` is as its author was recorded, the person's when unknown. */
/** Who gives a recipe, when it comes from a being. `isolated`: the being lacks the person's power, and learns nothing of the processes of others. */
export interface ProcBeing { id: string; isolated: boolean }

/** The being the card's recipe comes from. */
const beingOf = (card: OfBeing<ProcCard>): string | undefined => card.ofBeing

const agentRecipe = (card: ProcCard): boolean => (card.recipeBy ?? (card.registeredBy?.kind === 'agent' ? 'agent' : 'person')) === 'agent'

/** How an act meets the uses of others: refuse (default), wait up to `waitMs`, or go ahead with a reason. */
export interface GuardOptions {
  waitMs?: number
  force?: string
  /** Go over a wait request (recorded in the history, the ones concerned are told). */
  override?: boolean
}

export interface ProcManagerOptions {
  home: string
  /** The daemon's executor and snapshot store: every file of the model goes through them. */
  exec: Executor
  store: SlotStore
  log: (msg: string) => void
  broadcast: (msg: Event) => void
  /** Pids tetherd must never adopt: every panel's agent or shell (its own pid and the host's are known here). */
  protectedPids?: () => number[]
  /** The ceilings on processes registered from afar (RR5 M-2); absent, tetherd's own (AFAR_CAPS). */
  afarCaps?: AfarCaps
  /** The portrait of whoever asks (tetherd knows its slots). */
  author: (by: ProcBy | undefined, client: string | undefined) => ProcAuthor
  /** Connects to the host; `launch` = start one when nothing answers (only a start does). */
  connectHost: (launch: boolean) => Promise<HostClient>
  /** An unproven connection to a host before protocol 2 (HostOpenOptions.legacy): `host stop` uses it to let an upgrade past one. */
  openLegacyHost?: () => Promise<HostClient>
  /** Base environment of the processes (default: tetherd's). */
  env?: NodeJS.ProcessEnv
  reconnectMs?: number
  /** Use durations in seconds are accepted (tests; the same switch as the ronda's). */
  allowSeconds?: boolean
  /** The panels (slot ids) that go by this name: who looks after a process or needs it is a name, notices go to panels. */
  slotsNamed?: (name: string) => string[]
  /** Is this one of tetherd's slots? (a use of a panel forgotten while tetherd was down ends at boot). */
  slotExists?: (slotId: string) => boolean
  /**
   * Says it to the panel's agent by the way that reaches an idle one; undefined when the panel has no such way. `cancel` takes it
   * back while it still waits. Absent, undefined or rejected: the text goes to the panel's notices file.
   */
  tellSlot?: (slotId: string, text: string) => Promise<{ cancel(): void } | undefined>
  /** A process started: a memory sample soon would show it. */
  sampleSoon?: () => void
  /** Output of a process whose output someone watches (attachOutput). */
  onData?: (name: string, data: string) => void
  /** Does a `remote` connection watch this process' output now? (tetherd's connections decide; the state's `afar`). */
  watchedFromAfar?: (name: string) => boolean
  /** The shared retention of agent resources now, in ms (`resources.retentionDays`); default 30 days. */
  retentionMs?: () => number
  /** The clock of the lifecycle (tests move it); default Date.now. */
  now?: () => number
  /** How often expired processes are purged after the one at init (default PURGE_EVERY_MS; 0: never on a timer). */
  purgeEveryMs?: number
  /** The machine's memory for the problems' sweep (default os.freemem/totalmem; the tests give their own). */
  systemMemory?: () => { freeMB: number; totalMB: number }
  /** How often the leases are swept (default LEASE_SWEEP_MS). */
  leaseSweepMs?: number
}

interface Entry {
  card: ProcCard
  /** Identity of the adopted outside process while it lives (pid + creation time). */
  adopt?: AdoptFile
  events: ProcEvent[]
  stopping?: boolean
  /** The run a restart is taking down: its end is told by the restart, not on its own. */
  restarting?: number
  /** The run someone looked at (clears attention). */
  seenRun?: number
  /** An exit the host announced before the spawn reply came back (a process that ends at once). */
  earlyExit?: { run: number; exit: RunExit }
  /** Declared uses (persisted in <name>.uses.json); expired ones are removed by the timer. */
  uses: ProcUse[]
  useTimer?: NodeJS.Timeout
  /** Acts waiting for the uses of others to end. */
  waiters: Set<() => void>
  /** Panels refused by uses: they hear when the process is free (slotId → when). */
  refused: Map<string, number>
  /** Declared ports probed for the last state. */
  listening?: Map<number, boolean>
  memoryMB?: number
  /** The run's identity as the host reported it (spawn reply, host list or run.json): `startedAt` of the live run. */
  hostRun?: { run: number; startedAt: string }
  /** Guards out-of-order broadcasts (each emit probes the ports first). */
  emitSeq: number
}

export class ProcManager {
  private readonly home: string
  private readonly store: SlotStore
  private readonly files: ProcFiles
  private readonly log: (msg: string) => void
  private readonly broadcast: (msg: Event) => void
  private readonly author: ProcManagerOptions['author']
  private readonly connectHost: ProcManagerOptions['connectHost']
  private readonly openLegacyHost: ProcManagerOptions['openLegacyHost']
  private readonly env: NodeJS.ProcessEnv
  private readonly reconnectMs: number
  private readonly allowSeconds: boolean
  private readonly slotExists: ((slotId: string) => boolean) | undefined
  private readonly slotsNamed: (name: string) => string[]
  private readonly tellSlot: ProcManagerOptions['tellSlot']
  private readonly sampleSoon: (() => void) | undefined
  private readonly onData: ((name: string, data: string) => void) | undefined
  private readonly protectedPids: (() => number[]) | undefined
  private readonly watchedFromAfar: ((name: string) => boolean) | undefined
  private readonly afarCaps: AfarCaps
  private readonly retentionMs: () => number
  private readonly now: () => number
  private readonly purgeEveryMs: number
  private purgeTimer: NodeJS.Timeout | undefined
  /**
   * The leases of the live runs an agent started (app/shared/resource-lease.ts, kind 'process': 4 h even running, up to 24 h
   * asked with a reason): one heap, one sweep timer. The person's runs and adopted processes have none. `leaseOwner`: the panel
   * that started the run (called to investigate when the lease runs out; its removal is the owner gone).
   */
  private readonly leases = new LeaseClock<string>()
  private readonly leaseOwner = new Map<string, string>()
  /** Per live run, its last call to investigate: taken back, if it still waits, once the run ends or has another lease. */
  private readonly calls = new Map<string, Promise<(() => void) | undefined>>()
  private leaseTimer: NodeJS.Timeout | undefined
  private readonly leaseSweepMs: number
  /**
   * The problems no agent solves alone (proc-problems.ts): one book, one coalesced sweep (after a run starts or ends, after a
   * memory sample, at the book's next deadline), never a timer per process.
   */
  private readonly problems = new ProblemBook()
  private problemTimer: NodeJS.Timeout | undefined
  private problemAt = 0
  private problemsSig = ''
  private problemSweeping: Promise<void> | undefined
  /** Starts refused because a declared port was taken (`port-busy`), per process of the board, until it starts again. */
  private readonly portRefused = new Map<string, { port: number; at: number; count: number }>()
  private readonly freeMemory: () => { freeMB: number; totalMB: number }
  /** `proc rm`: the person's reserve, out of every agent's sight (the lifecycle of app/shared/resource-life.ts). */
  private readonly reserved = new Map<string, Entry>()
  /** Stopped and reserved processes by the time they entered that state: what the purge looks at, oldest first. */
  private readonly expiry = new ExpiryQueue<string>()
  /** Names whose output tetherd is attached to in the host (a new host connection attaches them again). */
  private readonly watched = new Set<string>()
  private readonly entries = new Map<string, Entry>()
  private readonly locks = new Map<string, Promise<void>>()
  private host: HostClient | undefined
  private connecting: Promise<HostClient | undefined> | undefined
  /** A shutdown of the host was asked: its close is expected, no reconnect wait. */
  private hostStopping = false
  private closing = false

  constructor(opts: ProcManagerOptions) {
    this.home = opts.home
    this.store = opts.store
    this.files = new ProcFiles(opts.home, opts.exec, opts.store)
    this.log = opts.log
    this.broadcast = opts.broadcast
    this.author = opts.author
    this.connectHost = opts.connectHost
    this.openLegacyHost = opts.openLegacyHost
    this.env = opts.env ?? process.env
    this.reconnectMs = opts.reconnectMs ?? HOST_RECONNECT_MS
    this.allowSeconds = opts.allowSeconds ?? false
    this.slotExists = opts.slotExists
    this.slotsNamed = opts.slotsNamed ?? (() => [])
    this.tellSlot = opts.tellSlot
    this.sampleSoon = opts.sampleSoon
    this.onData = opts.onData
    this.protectedPids = opts.protectedPids
    this.watchedFromAfar = opts.watchedFromAfar
    this.afarCaps = opts.afarCaps ?? new AfarCaps()
    this.retentionMs = opts.retentionMs ?? (() => retentionMsOf(RETENTION_DEFAULT_DAYS))
    this.now = opts.now ?? Date.now
    this.purgeEveryMs = opts.purgeEveryMs ?? PURGE_EVERY_MS
    this.leaseSweepMs = opts.leaseSweepMs ?? LEASE_SWEEP_MS
    this.freeMemory = opts.systemMemory ?? (() => systemMemory())
  }

  /** Loads the cards; with any, only TRIES the host (never launches it) and reconciles. */
  async init(): Promise<void> {
    for (const { card, events, uses } of await this.files.loadAll()) {
      const e = newEntry(card, events)
      if (card.deletedAt !== undefined) {
        this.reserved.set(card.name, e)
        this.expiry.set(card.name, stamp(card.deletedAt))
        continue
      }
      e.uses = uses
      this.entries.set(card.name, e)
      // Uses of panels that no longer exist end now; the ones that ran out while tetherd was down expire at their time.
      const gone = e.uses.filter((u) => u.by.slotId && u.key.startsWith('slot:') && this.slotExists && !this.slotExists(u.by.slotId))
      for (const u of gone) this.append(e, { kind: 'use-released', by: u.by, cause: 'panel-gone' })
      if (gone.length) e.uses = e.uses.filter((u) => !gone.includes(u))
      this.expireUses(e)
    }
    const external = [...this.entries.values()].filter(isExternalLive)
    await Promise.all(external.map(async (e) => { e.adopt = await this.files.readAdopt(e.card.name) }))
    for (const e of external) await this.checkExternal(e, true)
    if (this.entries.size) {
      const host = await this.retryConnect(1_000)
      await this.reconcile(host ? (await host.request({ t: 'list' })).runs ?? [] : [], host !== undefined)
    }
    // What stopped is closed since its last event (reconcile may have just ended some): the purge's queue, then a purge now.
    for (const e of this.entries.values()) if (!isLive(e) && !this.expiry.has(e.card.name)) this.expiry.set(e.card.name, closedClock(e))
    await this.purgeExpired()
    if (this.purgeEveryMs > 0 && !this.closing) {
      this.purgeTimer = setInterval(() => { void this.purgeExpired() }, this.purgeEveryMs)
      this.purgeTimer.unref()
    }
    // A run found live at boot has at least this long: its owner is not called before the panels are back and could answer.
    for (const e of this.entries.values()) if (isLive(e)) this.armLease(e, this.now() + BOOT_LEASE_FLOOR_MS)
    if (!this.closing) {
      this.leaseTimer = setInterval(() => this.sweepLeases(), this.leaseSweepMs)
      this.leaseTimer.unref()
    }
  }

  close(): void {
    this.closing = true
    if (this.purgeTimer) clearInterval(this.purgeTimer)
    if (this.leaseTimer) clearInterval(this.leaseTimer)
    if (this.problemTimer) clearTimeout(this.problemTimer)
    for (const e of this.entries.values()) {
      if (e.useTimer) clearTimeout(e.useTimer)
      for (const w of e.waiters) w()
    }
    this.host?.close()
    this.host = undefined
  }

  /** `owner`: only the processes that owner looks after (names compare without case). `being`: only those that come from it. */
  async list(filter: { owner?: string; being?: string } = {}): Promise<ProcState[]> {
    const owner = filter.owner?.trim().toLowerCase()
    const all = [...this.entries.values()]
      .filter((e) => (owner === undefined || e.card.owner?.toLowerCase() === owner) && (filter.being === undefined || beingOf(e.card) === filter.being))
      .sort((a, b) => a.card.name.localeCompare(b.card.name))
    await Promise.all(all.map((e) => this.checkExternal(e)))
    await Promise.all(all.map((e) => this.probe(e)))
    return all.map((e) => this.state(e))
  }

  comesFrom(being: string, name: string): boolean { const e = this.entries.get(name); return e !== undefined && beingOf(e.card) === being }

  /** Refuses a process that does not come from the being as one that does not exist. */
  assertOf(being: string, name: string): void {
    if (!this.comesFrom(being, name)) throw unknownProc(name)
  }

  /** Live processes (the CLI says how many keep running when tetherd restarts). */
  liveCount(): number {
    return [...this.entries.values()].filter(isLive).length
  }

  async info(name: string): Promise<{ proc: ProcState; events: ProcEvent[] }> {
    const e = this.require(name)
    await this.checkExternal(e)
    await this.probe(e)
    await this.files.flush(name)
    return { proc: this.state(e), events: e.events.slice(-INFO_EVENTS) }
  }

  /**
   * Starts relaying the process' output (onData) and returns what the host holds of its current run, or undefined when
   * the host has no run of it in memory (stopped before this host, or no host). Asking again gives a fresh scrollback.
   * Read only: there is no way to write to a process.
   */
  async attachOutput(name: string): Promise<string | undefined> {
    this.require(name)
    this.watched.add(name)
    const host = await this.connect(false)
    if (!host) return undefined
    try {
      return (await host.request({ t: 'attach', name })).scrollback ?? ''
    } catch (err) {
      if (err instanceof HostRequestError && err.code === 'unknown-run') return undefined
      throw err
    }
  }

  /** The process began or stopped being watched from afar: its state goes out again (the `afar` it carries changed). */
  afarChanged(name: string): void {
    const e = this.entries.get(name)
    if (e) this.emit(e)
  }

  /** Stops relaying the process' output (the last watcher left). */
  detachOutput(name: string): void {
    this.watched.delete(name)
    this.host?.request({ t: 'detach', name }).catch(() => { /* the run may be gone */ })
  }

  /** pid and name of every live process (the memory sample's roots, the ports' owners). */
  liveRoots(): { pid: number; name: string }[] {
    const out: { pid: number; name: string }[] = []
    for (const e of this.entries.values()) {
      const pid = isLive(e) ? replay(e.events).started?.pid : undefined
      if (typeof pid === 'number') out.push({ pid, name: e.card.name })
    }
    return out
  }

  /** The periodic sample's chance to notice that an adopted process vanished. */
  async observeExternals(): Promise<void> {
    await Promise.all([...this.entries.values()].map((e) => this.checkExternal(e)))
  }

  /** The memory sample's sums (bytes per root pid); a process whose reading moved enough is broadcast. */
  setMemory(sums: Map<number, number>, changed: (prev: number | undefined, next: number) => boolean): void {
    perf.timed('procs:memory', () => this.applyMemory(sums, changed))
  }

  private applyMemory(sums: Map<number, number>, changed: (prev: number | undefined, next: number) => boolean): void {
    for (const e of this.entries.values()) {
      const pid = isLive(e) ? replay(e.events).started?.pid : undefined
      const bytes = typeof pid === 'number' ? sums.get(pid) : undefined
      if (bytes === undefined) continue
      const mb = Math.round(bytes / 1048576)
      if (changed(e.memoryMB, mb)) { e.memoryMB = mb; this.emit(e) }
    }
    this.problemsSoon()
  }

  /** The ports view (`check`: that port only). */
  async ports(check?: number): Promise<PortRow[]> {
    if (check !== undefined && (!Number.isInteger(check) || check <= 0 || check > 65535)) throw new ProcError('bad-request', `porta inválida: ${check}`)
    const declared = [...this.entries.values()].map((e) => ({ name: e.card.name, status: this.state(e).status, ports: e.card.ports }))
    if (check !== undefined) {
      const listening = await probePort(check)
      const own = declared.filter((d) => d.ports.includes(check)).map((d) => ({ ...d, ports: [check] }))
      const rows = listening ? await this.portRows(own) : buildPortRows([], [], new Map(), own)
      const row = rows.find((r) => r.port === check)
      // The probe is the authority: a listener the table missed (another user's, a race) is still "busy".
      if (listening && !row?.listening) return [{ port: check, listening: true, ...(row?.declaredBy ? { declaredBy: row.declaredBy } : {}) }]
      return row ? [row] : []
    }
    return this.portRows(declared)
  }

  seen(name: string): void {
    const e = this.require(name)
    const r = replay(e.events)
    const run = r.failed?.run ?? r.started?.run
    if (run !== undefined && e.seenRun !== run) {
      e.seenRun = run
      this.emit(e)
    }
  }

  /**
   * `device`: the remote portal's device that asks for a new process (RR5 M-2). A process registered by the `remote` client
   * is marked `fromAfar` on its card and counts against the ceilings of src/daemon/afar-caps.ts.
   * `byAgent` (here, in `restart` and in `adoptExternal`): the connection that asks is an agent's, or proves nothing.
   * `being` (with `byAgent`): it comes from a being; to an isolated one a taken name and a busy port do not say whose they are.
   */
  start(name: string, recipe: ProcRecipe | undefined, by: ProcBy | undefined, client: string | undefined, force = false, device?: string, note?: ProcNoteInput, lease?: { duration: string; reason: string }, byAgent = false, being?: ProcBeing): Promise<ProcState> {
    checkName(name)
    const ficha = normalizeNoteInput(note)
    const leaseMs = lease ? leaseSpan(lease.duration) : undefined
    return this.locked(name, async () => {
      const author = this.author(by, client)
      const known = this.entries.get(name) ?? this.reserved.get(name)
      const foreign = being?.isolated === true && known !== undefined && beingOf(known.card) !== being.id
      if (foreign && recipe) throw new ProcError('proc-exists', `o nome ${name} não está livre: nada foi iniciado. Escolha outro nome`)
      // A name in the reserve is free for a new registration: the reserved one goes for good first (no recipe: unknown).
      if (recipe && this.reserved.has(name) && !this.entries.has(name)) {
        this.reserved.delete(name)
        this.expiry.delete(name)
        this.files.removeAll(name)
        await this.files.flush(name)
        this.log(`proc ${name}: the reserved one purged by a new registration`)
      }
      let e = foreign ? undefined : this.entries.get(name)
      // RR5 B-3: from afar a recipe only registers a new name; it never replaces another's (whose `recipe-changed` would keep
      // both recipes, env values included, in a history every pipe client reads). Here, in the name's lock: no race.
      if (e && recipe && client === 'remote') throw new ProcError('proc-exists', `já existe um processo ${name}`)
      if (e && isLive(e)) throw new ProcError('proc-running', this.runningMessage(e))
      if (!e && !recipe) throw new ProcError('unknown-proc', `não há processo ${name}; para registrar, passe o comando: tether proc start ${name} -- <comando…>`)
      const fields = recipe ? normalizeRecipe(recipe) : undefined
      if (!force) {
        const busy = await this.portConflict(name, fields?.ports ?? e!.card.ports)
        if (busy && e) this.noteRefusal(name, fields?.ports ?? e.card.ports)
        if (busy && being?.isolated) throw new ProcError('port-busy', `não iniciei ${name}: uma porta declarada já está em uso. Escolha outra porta, ou inicie mesmo assim com --force`)
        if (busy) throw new ProcError('port-busy', `não iniciei ${name}: ${busy}. Escolha outra porta (tether proc ports mostra quem ouve onde), pare quem ocupa, ou inicie mesmo assim com --force`)
      }
      const afar = client === 'remote'
      const registeredNow = !e
      // The ceilings, after the last await before the card is written: the count and the take are one step, and the place is
      // held until the launch is done (S-4: starts at once see each other).
      const held = fields && !e && afar
        ? this.afarCaps.takeLive('procs', afarDevice(device), this.liveFromAfar()) ?? tooMany('processos novos de longe demais por agora')
        : this.holdToWake(e, client)
      try {
        if (fields) {
          if (!e) {
            const card: OfBeing<ProcCard> = { v: 1, name, ...fields, registeredBy: author, ...(byAgent ? { recipeBy: 'agent' as const } : {}), ...(being ? { ofBeing: being.id } : {}), createdAt: new Date().toISOString(), ...(afar ? { fromAfar: true as const } : {}) }
            this.files.writeCard(card)
            e = newEntry(card, [])
            this.entries.set(name, e)
            this.append(e, { kind: 'registered', by: author })
          } else {
            const diff = recipeDiff(recipeOf(e.card), fields)
            // A recipe the person sends becomes hers; an agent's makes it the agent's only when it changes something.
            const passes = agentRecipe(e.card) !== byAgent && (diff !== undefined || !byAgent)
            if (diff || passes) {
              const card: OfBeing<ProcCard> = { ...e.card, ...fields, ...(passes ? { recipeBy: byAgent ? 'agent' as const : 'person' as const } : {}) }
              if (being) card.ofBeing = being.id
              else delete card.ofBeing
              if (fields.description === undefined) delete card.description
              this.files.writeCard(card)
              e.card = card
              if (diff) this.append(e, { kind: 'recipe-changed', by: author, before: diff.before, after: diff.after })
            }
          }
        }
        if (e) this.noteCard(e, ficha, author, registeredNow)
        await this.launch(e!, author, byAgent)
        if (lease && leaseMs !== undefined && isLive(e!)) this.askLeaseOn(e!, leaseMs, lease.reason, author)
      } finally { held() }
      return this.state(e!)
    })
  }

  /**
   * RR5 M-2, on waking: a process registered from afar, stopped, started again by the `remote` client must leave the house
   * within the live ceiling of its creation, and holds its place until its launch is done (the caller releases it in a
   * `finally`). One that runs now (a restart) keeps its place held while it stops and runs again, so no other wake takes
   * it in between. The person on the machine and the agents are never held by it.
   */
  private holdToWake(e: Entry | undefined, client: string | undefined): Release {
    if (client !== 'remote' || !e || e.card.fromAfar !== true) return () => {}
    if (isLive(e)) return this.afarCaps.keep('procs')
    return this.afarCaps.reserve('procs', this.liveFromAfar()) ?? tooMany('processos de longe demais rodando agora')
  }

  /** The processes registered from afar that run now (RR5 M-2: the house's live ceiling). */
  private liveFromAfar(): number {
    let n = 0
    for (const e of this.entries.values()) if (e.card.fromAfar === true && isLive(e)) n++
    return n
  }

  stop(name: string, reason: string | undefined, by: ProcBy | undefined, client: string | undefined, guard: GuardOptions = {}): Promise<ProcState> {
    return this.locked(name, async () => {
      const e = this.require(name)
      if (!isLive(e)) return this.state(e)
      const author = this.author(by, client)
      this.waitGuard(e, 'stop', author, guard)
      const over = await this.guard(e, 'stop', author, guard)
      const run = replay(e.events).started!.run!
      const why = reason ?? guard.force
      this.append(e, { kind: 'stop-requested', by: author, run, ...(why ? { reason: why } : {}) })
      if (e.adopt) await this.stopExternal(e, run)
      else await this.stopRun(e, run)
      this.tellUsers(e, author, `${e.card.name} foi parado por ${authorText(author)}${over ? ', à força sobre o seu uso' : ''}${why ? `, motivo: ${quoted(why)}` : ''}. O tether não o sobe de novo sozinho`, this.starterToTell(e))
      return this.state(e)
    })
  }

  restart(name: string, reason: string | undefined, by: ProcBy | undefined, client: string | undefined, guard: GuardOptions = {}, byAgent = false): Promise<ProcState> {
    return this.locked(name, async () => {
      const e = this.require(name)
      const author = this.author(by, client)
      this.waitGuard(e, 'restart', author, guard)
      const over = await this.guard(e, 'restart', author, guard)
      const why = reason ?? guard.force
      // A restart of a stopped process is its start: the same live ceiling from afar.
      const held = this.holdToWake(e, client)
      let starter: string | undefined
      let tellStarter = (): void => {}
      try {
        if (isLive(e)) {
          const run = replay(e.events).started!.run!
          this.append(e, { kind: 'restart-requested', by: author, run, ...(why ? { reason: why } : {}) })
          starter = this.starterToTell(e)
          if (starter) {
            const { started, request } = replay(e.events)
            e.restarting = run
            tellStarter = () => {
              const ended = e.events.find((ev) => ev.kind === 'ended' && ev.run === run)
              if (ended) void this.say(starter!, starterText(name, { started: started!, ended, request, ...(why ? { reason: quoted(why) } : {}), restarted: replay(e.events).started!.run !== run }))
            }
          }
          if (e.adopt) {
            await this.stopExternal(e, run)
            await this.waitPortsFree(e.card.ports)
          } else await this.stopRun(e, run)
        }
        await this.launch(e, author, byAgent)
      } catch (err) {
        tellStarter()
        throw err
      } finally {
        e.restarting = undefined
        held()
      }
      const s = this.state(e)
      // One who also declared a use hears it as a user, below.
      if (!liveUses(e.uses).some((u) => u.by.slotId === starter)) tellStarter()
      this.tellUsers(e, author, `${e.card.name} foi reiniciado por ${authorText(author)}${over ? ', à força sobre o seu uso' : ''}${why ? `, motivo: ${quoted(why)}` : ''}; ${s.status === 'running' ? `execução nova: pid ${s.pid}` : `não subiu: ${s.error ?? statusText(s)}`}. Seu uso continua valendo`)
      return s
    })
  }

  /**
   * `proc rm`: the process leaves every agent's sight into the person's reserve (its card is marked `deletedAt`; history and
   * logs stay) until she restores it, empties the reserve, or the retention runs out. Returns a note when something is worth
   * telling (an adopted process keeps running).
   */
  forget(name: string, by?: ProcBy, client?: string, guard: GuardOptions = {}): Promise<string | undefined> {
    return this.locked(name, async () => {
      const e = this.require(name)
      const left = isExternalLive(e) ? replay(e.events).started?.pid : undefined
      if (isLive(e) && left === undefined) throw new ProcError('proc-not-stopped', `${name} está rodando; pare antes: tether proc stop ${name}`)
      const author = this.author(by, client)
      this.waitGuard(e, 'forget', author, guard)
      await this.guard(e, 'forget', author, guard)
      this.tellUsers(e, author, `${name} foi apagado por ${authorText(author)}${guard.force ? `, motivo: ${quoted(guard.force)}` : ''}; seu uso acabou com ele`)
      try { await this.host?.request({ t: 'forget', name }) } catch { /* the host may not know it */ }
      if (e.useTimer) clearTimeout(e.useTimer)
      // An adopted process is no longer tracked once it leaves the board: its identity file goes (the process itself is untouched).
      if (e.adopt) this.endExternal(e)
      this.append(e, { kind: 'forgotten', by: author })
      // Its uses end with it (a restore brings it back free).
      if (e.uses.length) { e.uses = []; this.files.writeUses(name, []) }
      const card: ProcCard = { ...e.card, deletedAt: new Date(this.now()).toISOString(), deletedBy: author }
      this.files.writeCard(card)
      e.card = card
      this.entries.delete(name)
      this.reserved.set(name, e)
      this.expiry.set(name, this.now())
      this.log(`proc ${name}: deleted (reserve)`)
      this.broadcast({ t: 'proc-removed', name })
      return left === undefined ? undefined : `${name} saiu do quadro; o processo externo (pid ${left}) segue rodando, intocado`
    })
  }

  // ---- the lifecycle (app/shared/resource-life.ts): the person's reserve and the expiry ---------------------------------

  /** Running, stopped (closed) and reserved processes. */
  resources(): ResourceCounts {
    let active = 0
    for (const e of this.entries.values()) if (isLive(e)) active++
    return { active, closed: this.entries.size - active, reserved: this.reserved.size }
  }

  /** The person's reserve, by name: what agents deleted with `proc rm`. Only the app asks (server.ts). */
  reservedList(): ProcState[] {
    return [...this.reserved.values()].sort((a, b) => a.card.name.localeCompare(b.card.name)).map((e) => this.state(e))
  }

  /** The person takes a process back from the reserve: on the board again, stopped (an adopted one as it was). */
  restore(name: string): Promise<ProcState> {
    return this.locked(name, async () => {
      const e = this.reserved.get(name)
      if (!e) throw new ProcError('unknown-proc', `não há processo ${name} na reserva`)
      if (this.entries.has(name)) throw new ProcError('proc-exists', `já existe um processo ${name} no quadro`)
      const { deletedAt: _d, deletedBy: _b, ...card } = e.card
      this.files.writeCard(card)
      e.card = card
      this.reserved.delete(name)
      this.entries.set(name, e)
      this.append(e, { kind: 'restored', by: this.author(undefined, 'app') })
      this.log(`proc ${name}: restored from the reserve`)
      return this.state(e)
    })
  }

  /** "Esvaziar agora": the reserve (all, or the names given) goes for good. Returns the names that went. */
  async emptyReserved(names?: readonly string[]): Promise<string[]> {
    const which = (names ?? [...this.reserved.keys()]).filter((n) => this.reserved.has(n))
    const gone: string[] = []
    for (const name of which) if (await this.purge(name, 'reserved')) gone.push(name)
    return gone
  }

  /**
   * The expired go for good: stopped or reserved for the retention, counted from when each entered that state. Costs the
   * expired ones only (the queue). A stopped process someone still declares a use of, or asks to wait for, is not purged:
   * its clock starts again now.
   */
  async purgeExpired(): Promise<string[]> {
    const gone: string[] = []
    for (const name of this.expiry.due(this.now() - this.retentionMs())) {
      if (await this.purge(name, 'expired')) gone.push(name)
    }
    return gone
  }

  /** Removes one stopped or reserved process for good (card, history, uses, logs). False when it was not purged. */
  private purge(name: string, why: 'expired' | 'reserved'): Promise<boolean> {
    return this.locked(name, async () => {
      const r = this.reserved.get(name)
      if (r) {
        this.reserved.delete(name)
        this.expiry.delete(name)
        this.files.removeAll(name)
        this.log(`proc ${name}: purged from the reserve (${why})`)
        return true
      }
      const e = this.entries.get(name)
      if (why !== 'expired' || !e || isLive(e)) return false
      if (liveUses(e.uses).length || activeWait(e.card)) { this.expiry.set(name, this.now()); return false }
      if (e.useTimer) clearTimeout(e.useTimer)
      this.entries.delete(name)
      this.expiry.delete(name)
      this.files.removeAll(name)
      this.log(`proc ${name}: purged (stopped for the retention)`)
      this.broadcast({ t: 'proc-removed', name })
      return true
    })
  }

  /** Asks everyone else to wait: no stop, restart or forget by another agent until lifted (or `until`). Replaces a wait of its own. */
  wait(name: string, input: { reason: unknown; until?: unknown }, by: ProcBy | undefined, client: string | undefined): Promise<ProcState> {
    const ask = normalizeWaitInput(input.reason, input.until)
    return this.locked(name, async () => {
      const e = this.require(name)
      const author = this.author(by, client)
      const who = ownerName(author)
      if (!who) throw new ProcError('bad-request', 'só um agente ou shell pede espera; a pessoa não é recusada, ela vê o pedido no quadro')
      const held = activeWait(e.card)
      if (held && !isWaitHolder(held, author)) throw new ProcError('proc-waiting', `${held.who} já pediu para esperar ${name} (motivo: ${held.reason}); fale com ${held.who}`)
      const wait: ProcWait = { who, reason: ask.reason, ...(ask.until ? { until: ask.until } : {}), at: new Date().toISOString() }
      const card = { ...e.card, wait }
      this.files.writeCard(card)
      e.card = card
      this.append(e, { kind: 'wait-set', by: author, reason: wait.reason, ...(wait.until ? { until: wait.until } : {}) })
      this.tellKeepers(e, author, `${authorText(author)} pediu para esperar ${name}${wait.until ? ` até ${clockTime(wait.until)}` : ''}: ${quoted(wait.reason)}. Não pare, reinicie nem esqueça sem falar com ${who}`)
      await this.files.flush(name)
      return this.state(e)
    })
  }

  /** Lifts the wait request (an expired one too). Only who asked, or the person, lifts a live one. */
  unwait(name: string, by: ProcBy | undefined, client: string | undefined): Promise<ProcState> {
    return this.locked(name, async () => {
      const e = this.require(name)
      const author = this.author(by, client)
      const held = e.card.wait
      if (!held) return this.state(e)
      const live = activeWait(e.card)
      if (live && !isWaitHolder(live, author)) throw new ProcError('proc-waiting', `o pedido de espera é de ${live.who}; só ${live.who} (ou a pessoa, pelo app) o tira`)
      const { wait: _w, ...rest } = e.card
      this.files.writeCard(rest)
      e.card = rest
      this.append(e, { kind: 'wait-cleared', by: author })
      if (live) this.tellKeepers(e, author, `${authorText(author)} tirou o pedido de espera de ${name}`)
      await this.files.flush(name)
      return this.state(e)
    })
  }

  /** Updates the ficha (purpose, owner, needs) of a process, running or not. Answers once it is on disk. */
  note(name: string, input: ProcNoteInput | undefined, by: ProcBy | undefined, client: string | undefined): Promise<ProcState> {
    const ficha = normalizeNoteInput(input)
    if (!ficha) throw new ProcError('bad-request', 'nada a anotar: use --purpose, --owner, --need "quem:para quê" ou --done-need quem')
    return this.locked(name, async () => {
      const e = this.require(name)
      this.noteCard(e, ficha, this.author(by, client), false, false)
      await this.files.flush(name)
      return this.state(e)
    })
  }

  /**
   * Applies a ficha request to the card. A card with no owner gets the author's (the agent that started it looks after it),
   * unless `backfill` is off. `silent`: the card was just registered, its "registered" event already tells.
   */
  private noteCard(e: Entry, input: ProcNoteInput | undefined, author: ProcAuthor, silent: boolean, backfill = true): void {
    const owner = ownerName(author)
    const want: ProcNoteInput = { ...input }
    if (backfill && !e.card.owner && want.owner === undefined && owner) want.owner = owner
    if (!Object.keys(want).length) return
    const { note, changed } = applyNote(e.card, want)
    if (!changed.length) return
    const card = withNote(e.card, note)
    this.files.writeCard(card)
    e.card = card
    if (silent) this.emit(e)
    else this.append(e, { kind: 'note-changed', by: author, message: changed.join(', ') })
  }

  /** Declares (or renews) the caller's use: default 15m, at most 60m, a purpose is required. */
  async use(name: string, duration: string | undefined, purpose: string | undefined, by: ProcBy | undefined, client: string | undefined): Promise<ProcState> {
    const e = this.require(name)
    let ms: number
    try { ms = parseInterval(duration ?? USE_DEFAULT, this.allowSeconds) } catch (err) {
      if (err instanceof RondaError) throw new ProcError('bad-request', `prazo inválido: ${err.message.replace(/^intervalo inválido: /, '')}`)
      throw err
    }
    if (ms > USE_MAX_MS) throw new ProcError('bad-request', `prazo longo demais: o máximo é ${formatInterval(USE_MAX_MS)}; declare de novo antes de vencer para renovar`)
    let text = flatText(purpose)
    if (!text) throw new ProcError('bad-request', `diga para quê: tether proc use ${name} [tempo] "para quê"`)
    if (text.length > PURPOSE_MAX) text = text.slice(0, PURPOSE_MAX).trimEnd() + '…'
    const author = this.author(by, client)
    const key = useKey(author)
    const now = new Date()
    const use: ProcUse = { key, by: author, until: new Date(now.getTime() + ms).toISOString(), purpose: text, declaredAt: now.toISOString() }
    e.uses = [...e.uses.filter((u) => u.key !== key), use]
    this.append(e, { kind: 'use-declared', by: author, until: use.until, purpose: text })
    this.usesChanged(e)
    await this.files.flush(name)
    return this.state(e)
  }

  /**
   * Another lease on a live run (`proc lease`, or `proc start --lease`): `duration` from now, with a reason, up to 24 h; logged
   * in the history (`lease-set`). A run without a lease (the person's, an adopted one) has none to change.
   */
  async lease(name: string, duration: string | undefined, reason: string | undefined, by: ProcBy | undefined, client: string | undefined): Promise<ProcState> {
    const ms = leaseSpan(duration)
    return this.locked(name, async () => {
      const e = this.require(name)
      if (!isLive(e)) throw new ProcError('bad-request', `${name} não está rodando: não há prazo a mudar`)
      if (!this.leases.get(name)) throw new ProcError('bad-request', `${name} está sem prazo (processo da pessoa, adotado ou iniciado antes dos prazos): nada a mudar`)
      this.askLeaseOn(e, ms, reason, this.author(by, client))
      await this.files.flush(name)
      return this.state(e)
    })
  }

  private askLeaseOn(e: Entry, ms: number, reason: string | undefined, author: ProcAuthor): void {
    const cur = this.leases.get(e.card.name)
    if (!cur) return
    const a = askLease(cur, ms, reason, this.now())
    if (!a.ok) throw new ProcError('bad-request', a.why === 'say why you need it: every lease needs a reason' ? 'diga o motivo do prazo (--reason "…")' : `prazo longo demais: o teto é 24 h a partir de agora; renove antes de vencer`)
    this.leases.set(e.card.name, a.lease)
    this.append(e, { kind: 'lease-set', by: author, until: new Date(a.lease.until!).toISOString(), reason: a.lease.reason! })
  }

  /**
   * The live run's lease from its history: the default from its start, then each `lease-set` after it. Only a run whose `started`
   * carries the mark (`leased`): the person's runs, adopted ones and those started before leases existed have none ("sem prazo").
   */
  private armLease(e: Entry, floor?: number): void {
    const name = e.card.name
    let i = -1
    for (let k = e.events.length - 1; k >= 0; k--) if (e.events[k]!.kind === 'started') { i = k; break }
    const started = e.events[i]
    if (!started?.leased) { this.leases.delete(name); this.leaseOwner.delete(name); return }
    const slotId = started.by?.slotId
    let l: Lease = newLease('process', Date.parse(started.ts))
    for (const ev of e.events.slice(i + 1)) {
      if (ev.kind !== 'lease-set' || !ev.until || !ev.reason) continue
      const at = Date.parse(ev.ts), until = Date.parse(ev.until)
      l = { ...l, until, reason: ev.reason, renewals: [...l.renewals, { at, until, reason: ev.reason }].slice(-20) }
    }
    if (floor !== undefined && l.until! < floor) l = { ...l, until: floor }
    this.leases.set(name, l)
    if (slotId) this.leaseOwner.set(name, slotId)
    else this.leaseOwner.delete(name)
  }

  /**
   * The one sweep of the leases. A run whose lease ran out is never stopped for it: a new default lease is recorded in the
   * tether's name (so a restart knows it too) and the panel that started the run, if there is one, is called to investigate.
   */
  private sweepLeases(): void {
    const now = this.now()
    for (const x of this.leases.sweep(now).expire) {
      const e = this.entries.get(x.key)
      if (!e || !isLive(e)) continue
      // Someone is stopping it right now: looked at again at the next sweep, in case the stop fails.
      if (e.stopping) { this.leases.set(x.key, { ...x.lease, until: now + this.leaseSweepMs }); continue }
      // Another panel declared it still needs the run: the lease waits for that use to end.
      const owner = this.leaseOwner.get(x.key)
      const others = liveUses(e.uses).filter((u) => u.by.slotId !== owner)
      if (others.length) { this.leases.set(x.key, { ...x.lease, until: Math.max(...others.map((u) => Date.parse(u.until))) }); continue }
      // The sweep took it off the clock; the new lease renews the one that ran out.
      this.leases.set(x.key, x.lease)
      this.askLeaseOn(e, LEASE_POLICY.process.defaultMs!, RAN_OUT_REASON, TETHER_AUTHOR)
      this.log(`proc ${x.key}: its lease ran out; still running`)
      if (owner && (!this.slotExists || this.slotExists(owner))) this.calls.set(x.key, this.callToInvestigate(e, owner, now))
    }
  }

  /** One notice to the panel that started a run whose lease ran out, with what is known of it (never a line of its log). Resolves with how to take it back. */
  private async callToInvestigate(e: Entry, slotId: string, now: number): Promise<(() => void) | undefined> {
    const name = e.card.name
    const started = replay(e.events).started!
    const last = await this.files.lastLogAt(name, started.run!)
    if (!isLive(e) || replay(e.events).started?.run !== started.run) return undefined
    return this.say(slotId, investigateText(name, {
      runningMs: now - Date.parse(started.ts), ownUse: liveUses(e.uses).length > 0,
      ...(last !== undefined ? { quietMs: last === 'empty' ? last : Math.max(0, now - last) } : {}),
    }))
  }

  // ---- problems (proc-problems.ts) -------------------------------------------------------------

  /** The problems as the app shows them. */
  problemList(): ProcProblem[] { return this.problems.view(this.problemFacts(), this.now()) }

  /** A start refused for a taken port: a fact of the problems' sweep (the later one cannot have the port). */
  private noteRefusal(name: string, ports: number[]): void {
    const taken = ports.find((port) => [...this.entries.values()].some((x) => x.card.name !== name && isLive(x) && x.card.ports.includes(port))) ?? ports[0]
    if (taken === undefined) return
    const cur = this.portRefused.get(name)
    this.portRefused.set(name, { port: taken, at: this.now(), count: (cur?.count ?? 0) + 1 })
    this.problemsSoon()
  }

  /** One sweep soon (coalesced: a burst of starts and ends is one sweep). The ports are probed first, as a broadcast does. */
  problemsSoon(ms = 400): void {
    if (this.closing) return
    this.armProblems(this.now() + ms)
  }
  private armProblems(at: number): void {
    if (this.problemTimer && this.problemAt <= at) return
    if (this.problemTimer) clearTimeout(this.problemTimer)
    this.problemAt = at
    this.problemTimer = setTimeout(() => { this.problemTimer = undefined; void this.sweepProblems() }, Math.max(0, at - this.now()))
    this.problemTimer.unref()
  }

  /** What a sweep reads of each process: its probed ports, how its last runs ended, its memory, its owner. */
  private problemFacts(): Map<string, ProblemProc> {
    const now = this.now()
    const out = new Map<string, ProblemProc>()
    for (const e of this.entries.values()) {
      const s = this.state(e)
      const live = isLive(e)
      let failedAt: number | undefined
      let failCode: number | undefined
      let failures = 0
      for (let i = e.events.length - 1; i >= 0; i--) {
        const ev = e.events[i]!
        const t = Date.parse(ev.at ?? ev.ts)
        if (now - t > 3_600_000) break
        const bad = (ev.kind === 'ended' && ev.cause === 'own' && ev.code !== 0) || ev.kind === 'start-failed'
        if (!bad) continue
        failures++
        if (failedAt === undefined) { failedAt = t; failCode = ev.code }
      }
      if (failedAt === undefined && !live) {
        // An older failure (beyond the hour) still says when the run went down.
        const last = e.events.findLast((ev) => ev.kind === 'ended' || ev.kind === 'start-failed')
        if (last && ((last.kind === 'ended' && last.cause === 'own' && last.code !== 0) || last.kind === 'start-failed')) { failedAt = Date.parse(last.at ?? last.ts); failCode = last.code; failures = 1 }
      }
      const refused = live ? undefined : this.portRefused.get(e.card.name)
      if (refused && now - refused.at <= 3_600_000) {
        if (failedAt === undefined || refused.at > failedAt) { failedAt = refused.at; failCode = undefined }
        failures += refused.count
      }
      const by = s.startedBy ?? s.card.registeredBy
      const slotId = by?.slotId && by.kind !== 'app' && (!this.slotExists || this.slotExists(by.slotId)) ? by.slotId : undefined
      const lease = this.leases.get(e.card.name)
      out.set(e.card.name, {
        name: e.card.name, live, ports: s.ports ?? [],
        ...(failedAt !== undefined ? { failedAt, failures } : { failures: 0 }), ...(failCode !== undefined ? { failCode } : {}),
        ...(live && s.startedAt ? { startedAt: Date.parse(s.startedAt) } : {}),
        ...(s.memoryMB !== undefined ? { memoryMB: s.memoryMB } : {}),
        ...(slotId ? { slotId } : {}),
        owner: s.card.owner || (by?.kind === 'app' ? 'você' : ownerName(by) ?? 'sem dono'),
        ...(s.card.purpose ? { purpose: s.card.purpose } : {}),
        ...(lease?.until !== undefined ? { leaseUntil: lease.until } : {}),
        inUse: liveUses(e.uses).length > 0,
      })
    }
    return out
  }

  /** The one sweep: the facts read again, the book moved on, the notices left, the app told when the view changed. */
  private sweepProblems(): Promise<void> {
    if (this.problemSweeping) return this.problemSweeping.then(() => this.sweepProblems())
    this.problemSweeping = (async () => {
      // The ports as the board's next broadcast would say: a process that just went down is probed now, not at its next event.
      await Promise.all([...this.entries.values()].filter((e) => e.card.ports.length).map((e) => this.probe(e).catch(() => undefined)))
      for (const n of this.portRefused.keys()) if (!this.entries.has(n)) this.portRefused.delete(n)
      const now = this.now()
      let facts = this.problemFacts()
      const notices = this.problems.sweep(detectProblems([...facts.values()], this.freeMemory(), now), facts, now)
      for (const n of notices) this.notifySlot(n.slotId, n.text)
      for (const need of this.problems.needFreePort()) {
        const free = await this.freePortNear(need.port)
        if (free !== undefined) this.problems.setFreePort(need.id, free)
      }
      facts = this.problemFacts()
      this.publishProblems(facts)
      const next = this.problems.nextDeadline()
      if (next !== undefined) this.armProblems(next)
    })().finally(() => { this.problemSweeping = undefined })
    return this.problemSweeping
  }

  private publishProblems(facts = this.problemFacts()): void {
    const list = this.problems.view(facts, this.now())
    const sig = JSON.stringify(list)
    if (sig === this.problemsSig) return
    this.problemsSig = sig
    this.broadcast({ t: 'proc-problems', problems: list })
  }

  /** A port near `port` that nothing listens on and no process declares: `port + 10` first, then the next ones. */
  private async freePortNear(port: number): Promise<number | undefined> {
    const declared = new Set<number>()
    for (const e of this.entries.values()) for (const p of e.card.ports) declared.add(p)
    const candidates = [port + 10, ...Array.from({ length: 40 }, (_, i) => port + 1 + i)].filter((p) => p < 65536)
    for (const p of candidates) if (!declared.has(p) && !(await probePort(p))) return p
    return undefined
  }

  private notifySlot(slotId: string, text: string): void {
    try { this.store.append(slotNoticesPath(this.home, slotId), noticeLine(text)) } catch (err) { this.log(`notice to ${slotId} failed: ${(err as Error).message}`) }
  }

  /**
   * Says it to a panel, idle or not: by `tellSlot`, else in its notices file; never both. A panel that is gone hears nothing.
   * Resolves with how to take it back while it waits, when there is one. Never rejects.
   */
  private async say(slotId: string, text: string): Promise<(() => void) | undefined> {
    try {
      const said = await this.tellSlot?.(slotId, text)
      if (said) return () => said.cancel()
    } catch (err) { this.log(`telling ${slotId} failed: ${(err as Error).message}`) }
    if (!this.slotExists || this.slotExists(slotId)) this.notifySlot(slotId, text)
    return undefined
  }

  /**
   * The panel that started the last run, when the run's end is news to it: not when it asked for the stop or restart itself, the
   * run is the person's or adopted, or the panel is gone.
   */
  private starterToTell(e: Entry): string | undefined {
    const { started, request } = replay(e.events)
    if (started?.kind !== 'started' || !started.by || started.by.kind === 'app') return undefined
    const slotId = started.by.slotId
    if (!slotId || request?.by?.slotId === slotId || (this.slotExists && !this.slotExists(slotId))) return undefined
    return slotId
  }

  /**
   * The person answered a problem: an option applied (its stops and starts carried out as hers, the agents told) or "Adiar 1 h".
   * Answers with the problems after a sweep.
   */
  async problemAct(id: string, act: { option?: string; snooze?: boolean }, client: string | undefined): Promise<ProcProblem[]> {
    const now = this.now()
    if (act.snooze) {
      if (!this.problems.snooze(id, now)) throw new ProcError('bad-request', `não há problema ${id} em aberto`)
    } else {
      const plan = this.problems.apply(id, String(act.option) as ProblemOptionId, this.problemFacts(), now)
      if (!plan) throw new ProcError('bad-request', `opção inválida para ${id}: ${String(act.option)}`)
      // Who started the process stopped here is told of its end, with this reason: not twice.
      const stops = plan.stop && this.entries.get(plan.stop.name)
      const told = stops && isLive(stops) ? this.starterToTell(stops) : undefined
      for (const n of plan.notices) if (n.slotId !== told) this.notifySlot(n.slotId, n.text)
      if (plan.stop) await this.stop(plan.stop.name, plan.stop.reason, undefined, client, { force: plan.stop.reason })
      if (plan.start) await this.start(plan.start, undefined, undefined, client)
    }
    await this.sweepProblems()
    return this.problemList()
  }

  /** The tether stops a live run for `reason` ("dono sumiu"): recorded as the tether's, the users told. */
  private closeByTether(name: string, reason: string): Promise<void> {
    return this.locked(name, async () => {
      const e = this.entries.get(name)
      if (!e || !isLive(e)) return
      const run = replay(e.events).started!.run!
      this.append(e, { kind: 'stop-requested', by: TETHER_AUTHOR, run, reason })
      if (e.adopt) await this.stopExternal(e, run)
      else await this.stopRun(e, run)
      this.tellUsers(e, undefined, `${name} foi parado pelo tether, motivo: ${reason}. O tether não o sobe de novo sozinho`, this.starterToTell(e))
      this.log(`proc ${name}: stopped by the tether (${reason})`)
    }).catch((err) => this.log(`proc ${name}: stop by the tether failed (${(err as Error).message})`))
  }

  /**
   * A panel was closed for good (its agent is gone, not merely exited): the runs it started pass to the heir of its effort when
   * the system knows one (none is known yet), else the tether stops them ("dono sumiu"). Never the person's task.
   */
  ownerRemoved(slotId: string, heirOf: (slotId: string) => string | undefined = () => undefined): void {
    for (const [name, owner] of [...this.leaseOwner]) {
      if (owner !== slotId) continue
      const step = ownerGone(heirOf(slotId))
      if ('pass' in step) { this.leaseOwner.set(name, step.pass); continue }
      void this.closeByTether(name, CLOSE_REASON_TEXT.gone)
    }
  }

  /** Ends the caller's use (no use: nothing changes). */
  async release(name: string, by: ProcBy | undefined, client: string | undefined): Promise<{ proc: ProcState; released: boolean }> {
    const e = this.require(name)
    const author = this.author(by, client)
    const key = useKey(author)
    const mine = e.uses.find((u) => u.key === key)
    if (!mine) return { proc: this.state(e), released: false }
    e.uses = e.uses.filter((u) => u !== mine)
    this.append(e, { kind: 'use-released', by: author, cause: 'released' })
    this.usesChanged(e)
    await this.files.flush(name)
    return { proc: this.state(e), released: true }
  }

  /**
   * A panel left for good (its agent exited, or it was forgotten): its uses end. Not called when the agent restarts
   * in place, nor when tetherd itself closes.
   */
  slotGone(slotId: string): void {
    const key = `slot:${slotId}`
    for (const e of this.entries.values()) {
      e.refused.delete(slotId)
      const mine = e.uses.filter((u) => u.key === key)
      if (!mine.length) continue
      e.uses = e.uses.filter((u) => u.key !== key)
      for (const u of mine) this.append(e, { kind: 'use-released', by: u.by, cause: 'panel-gone' })
      this.usesChanged(e)
    }
  }

  async hostStatus(): Promise<{ pid: number; version: string; startedAt: string; live: number } | null> {
    const host = await this.connect(false)
    if (!host) return null
    const runs = (await host.request({ t: 'list' })).runs ?? []
    return { pid: host.hello.pid, version: host.hello.version, startedAt: host.hello.startedAt, live: runs.filter((r) => !r.exit).length }
  }

  /** `host stop` on a host of protocol 1: the same refusal while it runs something, then its shutdown. Nothing of ours is recorded (it ran nothing we can see). */
  private async stopLegacyHost(old: HostClient, force: boolean): Promise<void> {
    try {
      const live = ((await old.request({ t: 'list' })).runs ?? []).filter((r) => !r.exit)
      if (live.length && !force) {
        throw new ProcError('proc-host', `o anfitrião antigo tem ${live.length} processo(s) rodando (${live.map((r) => r.name).join(', ')}); pare-os antes ou use --force (eles param)`)
      }
      this.log(`host pid ${old.hello.pid} predates the identified protocol: asked to shut down (force ${force})`)
      await old.request({ t: 'shutdown', ...(force ? { force: true } : {}) }).catch((err: Error) => { throw new ProcError('proc-host', `o anfitrião antigo recusou: ${err.message}`) })
    } finally {
      old.close()
    }
  }

  async hostStop(force: boolean, by: ProcBy | undefined, client: string | undefined): Promise<void> {
    if (this.openLegacyHost && !(this.host && !this.host.isClosed)) {
      // A host before protocol 2 refuses this tetherd; it still takes a `list` and a `shutdown` (never a plan).
      const old = await this.openLegacyHost().catch(() => undefined)
      if (old?.hello.legacy) return this.stopLegacyHost(old, force)
      old?.close()
    }
    const host = await this.connect(false)
    if (!host) return
    const runs = (await host.request({ t: 'list' })).runs ?? []
    const live = runs.filter((r) => !r.exit)
    if (live.length && !force) {
      throw new ProcError('proc-host', `o anfitrião tem ${live.length} processo(s) rodando (${live.map((r) => r.name).join(', ')}); pare-os antes ou use --force (eles param)`)
    }
    const author = this.author(by, client)
    for (const r of live) {
      const e = this.entries.get(r.name)
      if (e && isLive(e) && replay(e.events).started?.run === r.run) this.append(e, { kind: 'stop-requested', by: author, run: r.run, reason: 'anfitrião encerrado à força' })
    }
    await Promise.all(live.map((r) => this.files.flush(r.name)))
    this.hostStopping = true
    const closed = new Promise<void>((resolve) => { if (host.isClosed) resolve(); else host.once('close', () => resolve()) })
    try {
      await host.request({ t: 'shutdown', force })
    } catch (err) {
      this.hostStopping = false
      throw new ProcError('proc-host', `o anfitrião recusou: ${(err as Error).message}`)
    }
    await Promise.race([closed, new Promise((r) => setTimeout(r, 10_000))])
  }

  // ---- internals -----------------------------------------------------------------------------

  private require(name: string): Entry {
    const e = this.entries.get(name)
    if (!e) throw unknownProc(name)
    return e
  }

  private state(e: Entry): ProcState {
    const s = deriveState(e.card, e.events, { ...(e.hostRun ? { runFile: e.hostRun } : {}), ...(e.stopping ? { stopping: true } : {}), ...(e.adopt ? { adoptedStartedAt: e.adopt.startedAt } : {}), ...(e.seenRun !== undefined ? { seenRun: e.seenRun } : {}) })
    if (e.card.ports.length) s.ports = e.card.ports.map((port) => ({ port, listening: e.listening?.get(port) ?? false }))
    if (e.memoryMB !== undefined && (s.status === 'running' || s.status === 'stopping')) s.memoryMB = e.memoryMB
    const uses = liveUses(e.uses)
    if (uses.length) s.uses = uses.map(useView)
    if (this.watchedFromAfar?.(e.card.name)) s.afar = {}
    if (isLive(e)) {
      const l = this.leases.get(e.card.name)
      s.lease = l?.until !== undefined ? { until: new Date(l.until).toISOString(), ...(l.reason ? { reason: l.reason } : {}), renewals: l.renewals.length } : { renewals: 0 }
    }
    return s
  }

  /** Probes the declared ports (cheap: a refused localhost connect takes ~1 ms). */
  private async probe(e: Entry): Promise<void> {
    if (!e.card.ports.length) { e.listening = undefined; return }
    const results = await Promise.all(e.card.ports.map(async (p) => [p, await probePort(p)] as const))
    e.listening = new Map(results)
  }

  /** Broadcasts the state with freshly probed ports; a newer emit that finishes first wins. */
  private emit(e: Entry): void {
    const seq = ++e.emitSeq
    void this.probe(e).catch(() => undefined).then(() => {
      if (seq === e.emitSeq && this.entries.get(e.card.name) === e) this.broadcast({ t: 'proc', proc: this.state(e) })
    })
  }

  private append(e: Entry, ev: Omit<ProcEvent, 'v' | 'ts'>): void {
    const full: ProcEvent = { v: 1, ts: new Date().toISOString(), ...ev }
    // A run started from now on carries a lease, unless the person started it (her processes have none).
    if (full.kind === 'started' && full.by && full.by.kind !== 'app') full.leased = true
    if (full.kind === 'started' || full.kind === 'adopted') e.memoryMB = undefined   // a new run has no sample yet
    // An end keeps the run's last memory sample: the stopped process still tells what it used.
    if (full.kind === 'ended' && full.memoryMB === undefined && e.memoryMB !== undefined) full.memoryMB = e.memoryMB
    this.files.appendEvent(e.card.name, full)
    e.events.push(full)
    // The lifecycle: running is active; anything that happens to a stopped one is when it was last closed.
    if (this.entries.get(e.card.name) === e) {
      if (isLive(e)) this.expiry.delete(e.card.name)
      else this.expiry.set(e.card.name, this.now())
      // The lease: a new run starts on the default; a run that ended has none.
      if (full.kind === 'started') this.armLease(e)
      else if (!isLive(e)) { this.leases.delete(e.card.name); this.leaseOwner.delete(e.card.name) }
    }
    if (full.kind === 'ended' || full.kind === 'lease-set') {
      void this.calls.get(e.card.name)?.then((takeBack) => takeBack?.())
      this.calls.delete(e.card.name)
    }
    const starter = full.kind === 'ended' ? this.starterToTell(e) : undefined
    if (starter && e.restarting !== full.run) {
      const { started, request } = replay(e.events)
      void this.say(starter, starterText(e.card.name, { started: started!, ended: full, ...(request ? { request } : {}), ...(request?.reason ? { reason: quoted(request.reason) } : {}) }))
    }
    this.emit(e)
    if (full.kind === 'started') this.portRefused.delete(e.card.name)
    if (full.kind === 'started' || full.kind === 'ended' || full.kind === 'start-failed') this.problemsSoon()
    if (full.kind === 'ended' && full.cause === 'own') {
      this.tellUsers(e, undefined, `${e.card.name} encerrou sozinho às ${clockTime(full.at ?? full.ts)}${typeof full.code === 'number' ? ` com código ${full.code}` : ''}; o tether não o sobe de novo sozinho. Veja: tether proc logs ${e.card.name}`, starter)
    } else if (full.kind === 'ended' && full.cause === 'external') {
      this.tellUsers(e, undefined, `${e.card.name}: o processo externo adotado (pid ${full.pid}) não existe mais; código de saída desconhecido; o tether não o sobe de novo sozinho (tether proc restart ${e.card.name} sobe a receita)`)
    } else if (full.kind === 'ended' && full.cause === 'host') {
      this.tellUsers(e, undefined, `${e.card.name} caiu com o anfitrião de processos às ${clockTime(full.at ?? full.ts)}; o tether não o sobe de novo sozinho. Veja: tether proc logs ${e.card.name}`, starter)
    }
  }

  // ---- uses and notices ----------------------------------------------------------------------

  /**
   * Leaves a notice to every panel with a use in force on the process, except `except`'s own and `told` (it hears the same as who
   * started the run). Panels of soul get the
   * line in the file too, but nobody reads it yet: soul's client lives in another repository (soul-cli).
   */
  private tellUsers(e: Entry, except: ProcAuthor | undefined, text: string, told?: string): void {
    const skip = except ? useKey(except) : undefined
    for (const u of liveUses(e.uses)) {
      if (u.key === skip || !u.key.startsWith('slot:') || !u.by.slotId || u.by.slotId === told) continue
      this.notice(u.by.slotId, text)
    }
  }

  /** Tells the panels of who looks after the process, who needs it and who asked to wait, except the author's own. */
  private tellKeepers(e: Entry, except: ProcAuthor | undefined, text: string): void {
    const skip = except ? ownerName(except)?.toLowerCase() : undefined
    const names = new Set<string>()
    for (const n of [e.card.owner, ...(e.card.needs ?? []).map((x) => x.who), e.card.wait?.who]) if (n && n.toLowerCase() !== skip) names.add(n)
    const slots = new Set<string>()
    for (const n of names) for (const id of this.slotsNamed(n)) if (id !== except?.slotId) slots.add(id)
    for (const id of slots) this.notice(id, text)
  }

  /**
   * A live wait request refuses the act of anyone but who asked (the person is not refused). `override` goes ahead,
   * records it in the history and tells the ones concerned.
   */
  private waitGuard(e: Entry, action: GuardedAction, author: ProcAuthor, opts: GuardOptions): void {
    const w = activeWait(e.card)
    if (!w || isWaitHolder(w, author)) return
    if (opts.override) {
      this.append(e, { kind: 'forced-wait', by: author, action, message: `espera de ${w.who}: ${w.reason}` })
      this.tellKeepers(e, author, `${authorText(author)} passou por cima do pedido de espera de ${w.who} para ${actionText(action)} ${e.card.name} (motivo da espera: ${quoted(w.reason)})`)
      return
    }
    const text = waitRefusalText(e.card.name, action, w)
    this.append(e, { kind: 'refused-wait', by: author, action, message: `${w.who} pediu para esperar: ${w.reason}` })
    throw new ProcError('proc-waiting', text)
  }

  private notice(slotId: string, text: string): void {
    try { this.store.append(slotNoticesPath(this.home, slotId), noticeLine(NOTICE_PREFIX + text)) } catch (err) { this.log(`notice to ${slotId} failed: ${(err as Error).message}`) }
  }

  /**
   * The uses of others decide an act: none → go; `force` → go and record over whose use; `waitMs` → hold the act
   * until they end (one notice at the start of the wait); else refuse with the board. Returns the uses forced over.
   */
  private async guard(e: Entry, action: GuardedAction, author: ProcAuthor, opts: GuardOptions): Promise<UseView[] | undefined> {
    const key = useKey(author)
    const others = othersUses(e.uses, key)
    if (!others.length) return undefined
    const views = others.map(useView)
    if (author.slotId) e.refused.delete(author.slotId)
    if (opts.force !== undefined) {
      this.append(e, { kind: 'forced', by: author, action, reason: opts.force, over: views })
      return views
    }
    const wanted = (u: ProcUse): string => `${authorText(author)} quer ${actionText(action)} ${e.card.name}; seu uso vai até ${clockTime(u.until)}; libere antes se puder (tether proc release ${e.card.name})`
    for (const u of others) if (u.key.startsWith('slot:') && u.by.slotId) this.notice(u.by.slotId, wanted(u))
    if (opts.waitMs !== undefined) {
      const t0 = Date.now()
      if (await this.waitFree(e, key, opts.waitMs)) return undefined
      return this.refuse(e, action, author, othersUses(e.uses, key).map(useView), Date.now() - t0)
    }
    return this.refuse(e, action, author, views)
  }

  private refuse(e: Entry, action: GuardedAction, author: ProcAuthor, uses: UseView[], waitedMs?: number): never {
    this.append(e, { kind: 'refused-in-use', by: author, action, uses })
    if ((author.kind === 'agent' || author.kind === 'shell') && author.slotId) e.refused.set(author.slotId, Date.now())
    throw new ProcError('proc-in-use', inUseBoard(e.card.name, action, uses, waitedMs))
  }

  /** Resolves true once no use of others is in force, false when `ms` runs out first. */
  private async waitFree(e: Entry, key: string, ms: number): Promise<boolean> {
    const deadline = Date.now() + ms
    for (;;) {
      if (!othersUses(e.uses, key).length) return true
      const left = deadline - Date.now()
      if (left <= 0 || this.closing) return false
      await new Promise<void>((resolve) => {
        const done = (): void => { clearTimeout(timer); e.waiters.delete(done); resolve() }
        const timer = setTimeout(done, left)
        e.waiters.add(done)
      })
    }
  }

  /** After any change of the uses: persist, re-arm the expiry timer, wake the waiting acts, tell refused panels. */
  private usesChanged(e: Entry): void {
    this.files.writeUses(e.card.name, e.uses)
    if (e.useTimer) clearTimeout(e.useTimer)
    e.useTimer = undefined
    if (e.uses.length && !this.closing) {
      const next = Math.min(...e.uses.map((u) => Date.parse(u.until)))
      e.useTimer = setTimeout(perf.wrap('procs:uses', () => this.expireUses(e)), Math.max(0, next - Date.now()) + 50)
      e.useTimer.unref()
    }
    for (const w of [...e.waiters]) w()
    const now = Date.now()
    for (const [slotId, at] of e.refused) {
      if (now - at > REFUSED_KEEP_MS) { e.refused.delete(slotId); continue }
      if (othersUses(e.uses, `slot:${slotId}`, now).length) continue
      e.refused.delete(slotId)
      this.notice(slotId, `${e.card.name} ficou livre: ninguém mais declara uso dele`)
    }
    this.emit(e)
  }

  /** Uses past their time end as `use-expired` at that time; their panels hear it. */
  private expireUses(e: Entry): void {
    if (this.entries.get(e.card.name) !== e) return
    const now = Date.now()
    const over = e.uses.filter((u) => Date.parse(u.until) <= now)
    e.uses = e.uses.filter((u) => !over.includes(u))
    for (const u of over) {
      this.append(e, { kind: 'use-expired', by: u.by, until: u.until })
      if (u.key.startsWith('slot:') && u.by.slotId) {
        this.notice(u.by.slotId, `seu uso de ${e.card.name} venceu às ${clockTime(u.until)} (para quê: ${quoted(u.purpose)}); se ainda precisa, declare de novo: tether proc use ${e.card.name} 15m "para quê"`)
      }
    }
    if (over.length || e.uses.length) this.usesChanged(e)
  }

  // ---- ports ---------------------------------------------------------------------------------

  /** Why the declared ports cannot be taken now: another live managed process declares one, or something listens. */
  private async portConflict(name: string, ports: number[]): Promise<string | undefined> {
    for (const port of ports) {
      const other = [...this.entries.values()].find((x) => x.card.name !== name && isLive(x) && x.card.ports.includes(port))
      if (other) return `a porta ${port} é declarada por ${other.card.name}, que está rodando (iniciado por ${authorText(replay(other.events).started?.by)})`
    }
    for (const port of ports) {
      if (!(await probePort(port))) continue
      const row = (await this.portRows([])).find((r) => r.port === port)
      return `a porta ${port} já está ocupada${row?.listening ? ` por ${ownerText(row)}` : ''}`
    }
    return undefined
  }

  /** Listeners + process table + managed trees → the rows (owner lookup fails soft: the row says "?"). */
  private async portRows(declared: { name: string; status: ProcState['status']; ports: number[] }[]): Promise<PortRow[]> {
    const [listeners, table] = await Promise.all([
      listListeners().catch((err) => { this.log(`ports: listener table failed: ${(err as Error).message}`); return [] }),
      sampleProcessTable().catch((err) => { this.log(`ports: process table failed: ${(err as Error).message}`); return [] }),
    ])
    return buildPortRows(listeners, table, treeOwners(table, this.liveRoots()), declared)
  }

  private runningMessage(e: Entry): string {
    const s = this.state(e)
    if (s.external) return `${e.card.name} roda fora do tether (pid ${s.pid ?? '?'}, adotado por ${authorText(s.startedBy)}); use restart para o tether assumir: tether proc restart ${e.card.name}`
    const cmd = [e.card.command, ...e.card.args].join(' ')
    return `${e.card.name} já está rodando: pid ${s.pid ?? '?'}, iniciado por ${authorText(s.startedBy)} ${relativeTime(s.startedAt)} (${cmd}, em ${e.card.cwd}). ` +
      `Para usar outro comando, pare antes (tether proc stop ${e.card.name}) ou escolha outro nome; para recomeçar com a mesma receita: tether proc restart ${e.card.name}`
  }

  /** One act at a time per name (a second start waits and then sees the first one running). */
  private async locked<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(name) ?? Promise.resolve()
    const run = prev.then(async () => {
      try { return await fn() } finally { await this.files.flush(name) } // barrier: the files of the act are on disk before it answers
    })
    const tail = run.then(() => {}, () => {})
    this.locks.set(name, tail)
    try {
      return await run
    } finally {
      if (this.locks.get(name) === tail) this.locks.delete(name)
    }
  }

  private async launch(e: Entry, author: ProcAuthor, byAgent: boolean): Promise<void> {
    const name = e.card.name
    const run = replay(e.events).lastRun + 1
    let plan
    try {
      plan = await planForAsync(e.card, this.env)
      plan = { ...plan, env: markAgentProcess(plan.env, byAgent || agentRecipe(e.card) ? this.home : undefined, beingOf(e.card)) }
    } catch (err) {
      if (!(err instanceof LaunchError)) throw err
      this.append(e, { kind: 'start-failed', by: author, run, message: err.message })
      return
    }
    const host = await this.connect(true)
    if (!host) throw new ProcError('proc-host', 'o anfitrião de processos não está disponível (veja tether-procd.log na pasta do tether)')
    let reply
    try {
      reply = await host.request({ t: 'spawn', name, run, plan, cols: PLAN_COLS, rows: PLAN_ROWS, home: this.home })
    } catch (err) {
      if (err instanceof HostRequestError && err.code === 'spawn-failed') {
        this.append(e, { kind: 'start-failed', by: author, run, message: `não consegui iniciar ${plan.command}: ${err.message}` })
        return
      }
      if (err instanceof HostRequestError && err.code === 'already-running') throw new ProcError('proc-running', err.message)
      throw new ProcError('proc-host', `o anfitrião falhou ao iniciar: ${(err as Error).message}`)
    }
    e.memoryMB = undefined
    e.hostRun = reply.startedAt ? { run, startedAt: reply.startedAt } : undefined
    this.append(e, { kind: 'started', by: author, run, pid: reply.pid! })
    this.log(`proc ${name}: run ${run} started pid ${reply.pid} by ${authorText(author)}`)
    this.sampleSoon?.()
    const early = e.earlyExit
    if (early?.run === run) {
      e.earlyExit = undefined
      this.recordEnd(e, run, early.exit)
    }
  }

  /**
   * Brings a process that already runs outside tether into the board. Only with the complete recipe (so tether can
   * restart it). The process is identified by pid + creation time and left running; nothing here looks it up by name.
   */
  adoptExternal(name: string, pid: number, recipe: ProcRecipe | undefined, by: ProcBy | undefined, client: string | undefined, note?: ProcNoteInput, byAgent = false): Promise<ProcState> {
    checkName(name)
    const ficha = normalizeNoteInput(note)
    return this.locked(name, async () => {
      const author = this.author(by, client)
      if (this.entries.has(name)) throw new ProcError('bad-adopt', `já existe um processo ${name} no quadro; escolha outro nome`)
      if (!recipe || typeof recipe.command !== 'string' || !recipe.command.trim()) {
        throw new ProcError('bad-adopt', 'a adoção exige a receita completa (comando, pasta e variáveis) para o tether poder reiniciar o processo: tether proc adopt <nome> --pid N [opções] -- <comando…>')
      }
      const fields = normalizeRecipe(recipe)
      if (!Number.isInteger(pid) || pid <= 0 || !pidExists(pid)) throw new ProcError('bad-adopt', `o pid ${pid} não existe; confira o processo e tente de novo`)
      await this.refuseUnsafe(pid)
      const clash = [...this.entries.values()].find((x) => isLive(x) && x.card.ports.some((p) => fields.ports.includes(p)))
      if (clash) throw new ProcError('bad-adopt', `a porta ${fields.ports.find((p) => clash.card.ports.includes(p))} já é declarada por ${clash.card.name}, que está rodando; use outra porta ou pare ${clash.card.name} antes`)
      const startedAt = await processStartTime(pid)
      if (startedAt === undefined) throw new ProcError('bad-adopt', `não consegui ler a identidade do pid ${pid} (hora de criação); sem ela não adoto`)
      const card: ProcCard = { v: 1, name, ...fields, registeredBy: author, ...(byAgent ? { recipeBy: 'agent' as const } : {}), createdAt: new Date().toISOString() }
      const adopt: AdoptFile = { v: 1, pid, startedAt, adoptedAt: new Date().toISOString() }
      this.files.writeCard(card)
      this.files.writeAdopt(name, adopt)
      const e = newEntry(card, [])
      e.adopt = adopt
      this.entries.set(name, e)
      this.append(e, { kind: 'registered', by: author })
      this.noteCard(e, ficha, author, true)
      this.append(e, { kind: 'adopted', by: author, run: 1, pid })
      this.log(`proc ${name}: adopted external pid ${pid} by ${authorText(author)}`)
      this.sampleSoon?.()
      return this.state(e)
    })
  }

  /** The reasons not to adopt `pid`, with what to do; nothing is touched. */
  private async refuseUnsafe(pid: number): Promise<void> {
    const table = await sampleProcessTable().catch((err) => { throw new ProcError('bad-adopt', `não consegui ler a tabela de processos (${(err as Error).message}); tente de novo`) })
    const guarded = new Map<number, string>([[process.pid, 'o tetherd']])
    if (this.host && !this.host.isClosed) guarded.set(this.host.hello.pid, 'o anfitrião de processos')
    for (const p of this.protectedPids?.() ?? []) guarded.set(p, 'o agente ou shell de um painel deste tether')
    const tree = (rootPid: number): Set<number> => {
      const seen = new Set<number>()
      const stack = [rootPid]
      while (stack.length) {
        const x = stack.pop()!
        if (seen.has(x)) continue
        seen.add(x)
        for (const r of table) if (r.ppid === x && r.pid !== x) stack.push(r.pid)
      }
      return seen
    }
    const mine = tree(pid)
    for (const [p, what] of guarded) {
      if (!mine.has(p)) continue
      throw new ProcError('bad-adopt', p === pid
        ? `o pid ${pid} é ${what}; adote o processo de fundo que você quer gerir, não ele`
        : `a árvore do pid ${pid} contém ${what} (pid ${p}); parar o adotado mataria o tether. Adote o processo filho que você quer, não o pai`)
    }
    for (const r of this.liveRoots()) {
      if (tree(r.pid).has(pid)) throw new ProcError('bad-adopt', `o pid ${pid} já está na árvore de ${r.name} (pid ${r.pid}), que o tether gere; não precisa adotar`)
      if (mine.has(r.pid)) throw new ProcError('bad-adopt', `a árvore do pid ${pid} contém ${r.name} (pid ${r.pid}), que já está no quadro; parar o adotado mataria os dois`)
    }
  }

  /**
   * An adopted process that is not the recorded one anymore (gone, or its pid was reused) ends as `external`: tether
   * never kills it then. A name with an act in progress is skipped (its own act decides), except at boot.
   */
  private async checkExternal(e: Entry, boot = false): Promise<void> {
    const ad = e.adopt
    if (!ad && !(boot && isExternalLive(e))) return
    if (!boot && this.locks.has(e.card.name)) return
    if (ad && await isSameProcess(ad.pid, ad.startedAt)) return
    if (!boot && (this.locks.has(e.card.name) || e.adopt !== ad)) return
    this.endExternal(e)
  }

  private endExternal(e: Entry): void {
    const r = replay(e.events)
    if (!r.started || r.ended) return
    const pid = e.adopt?.pid ?? r.started.pid
    e.adopt = undefined
    this.files.removeAdopt(e.card.name)
    this.append(e, { kind: 'ended', run: r.started.run!, ...(pid !== undefined ? { pid } : {}), at: new Date().toISOString(), cause: 'external' })
    this.log(`proc ${e.card.name}: adopted pid ${pid} is gone; ended (external)`)
  }

  /** Stops the adopted process by pid, only while it is still the recorded one; no Ctrl+C (there is no terminal). */
  private async stopExternal(e: Entry, run: number): Promise<void> {
    const ad = e.adopt!
    e.stopping = true
    this.emit(e)
    try {
      if (await isSameProcess(ad.pid, ad.startedAt)) {
        await killTree(ad.pid)
        const deadline = Date.now() + EXTERNAL_GONE_MS
        while (pidExists(ad.pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100))
        e.adopt = undefined
        this.files.removeAdopt(e.card.name)
        this.append(e, { kind: 'ended', run, pid: ad.pid, at: new Date().toISOString(), cause: 'requested' })
      } else {
        this.endExternal(e)
      }
    } finally {
      e.stopping = false
      this.emit(e)
    }
  }

  /** Waits (with a ceiling) for the declared ports to be released after an adopted process was killed. */
  private async waitPortsFree(ports: number[]): Promise<void> {
    const deadline = Date.now() + EXTERNAL_GONE_MS
    while (Date.now() < deadline) {
      const busy = await Promise.all(ports.map((p) => probePort(p)))
      if (!busy.some(Boolean)) return
      await new Promise((r) => setTimeout(r, 150))
    }
  }

  private async stopRun(e: Entry, run: number): Promise<void> {
    const host = await this.connect(false)
    if (!host) throw new ProcError('proc-host', `o anfitrião não responde; ${e.card.name} provavelmente caiu com ele (veja tether proc ls)`)
    e.stopping = true
    this.emit(e)
    try {
      const reply = await host.request({ t: 'stop', name: e.card.name, graceMs: e.card.stopGraceMs })
      if (reply.exit) this.recordEnd(e, run, reply.exit)
    } catch (err) {
      throw new ProcError('proc-host', `o anfitrião falhou ao parar ${e.card.name}: ${(err as Error).message}`)
    } finally {
      e.stopping = false
      this.emit(e)
    }
  }

  /** The run ended (host event, stop reply, or run.json): `requested` when a stop/restart was pending, else `own`. */
  private recordEnd(e: Entry, run: number, exit: RunExit): void {
    if (hasEnded(e.events, run)) return
    if (replay(e.events).started?.run !== run) {
      e.earlyExit = { run, exit }
      return
    }
    const cause = pendingRequest(e.events, run) ? 'requested' : 'own'
    this.append(e, { kind: 'ended', run, code: exit.code, at: exit.at, cause })
    this.log(`proc ${e.card.name}: run ${run} ended (${cause}, code ${exit.code}, at ${exit.at})`)
  }

  private onExit(name: string, run: number, exit: RunExit): void {
    const e = this.entries.get(name)
    if (e) this.recordEnd(e, run, exit)
  }

  // ---- host connection -----------------------------------------------------------------------

  /** The connected host; or a new connection (launching one when `launch`). Undefined when none answers (and !launch). */
  private async connect(launch: boolean): Promise<HostClient | undefined> {
    if (this.host && !this.host.isClosed) return this.host
    if (this.connecting && !launch) return this.connecting
    const attempt = (async () => {
      try {
        const c = await this.connectHost(launch)
        this.adopt(c)
        return c
      } catch (err) {
        if (err instanceof HostRequestError && err.code === 'version') {
          throw new ProcError('proc-host', `${err.message}. Pare o anfitrião antigo (tether proc host stop, com --force se houver processos) e tente de novo`)
        }
        if (err instanceof HostRequestError && err.code === 'outdated') throw new ProcError('proc-host', err.message)
        if (launch) throw new ProcError('proc-host', `não consegui falar com o anfitrião de processos: ${(err as Error).message}`)
        return undefined
      }
    })()
    this.connecting = attempt
    try {
      return await attempt
    } finally {
      if (this.connecting === attempt) this.connecting = undefined
    }
  }

  private adopt(c: HostClient): void {
    this.host = c
    this.hostStopping = false
    c.on('exit', perf.wrap('procs:exit', (name: string, run: number, exit) => this.onExit(name, run, exit)))
    c.on('data', perf.wrap('procs:data', (name: string, data: string) => { if (this.watched.has(name)) this.onData?.(name, data) }))
    c.on('close', () => void this.onHostClose(c))
    for (const name of this.watched) c.request({ t: 'attach', name }).catch(() => { /* no run of it in this host */ })
    this.log(`proc host: connected to pid ${c.hello.pid} (${c.hello.version})`)
  }

  private async retryConnect(windowMs: number): Promise<HostClient | undefined> {
    const deadline = Date.now() + windowMs
    for (;;) {
      try {
        const c = await this.connect(false)
        if (c) return c
      } catch (err) {
        this.log(`proc host: ${(err as Error).message}`)
        return undefined
      }
      if (Date.now() >= deadline || this.closing) return undefined
      await new Promise((r) => setTimeout(r, 300))
    }
  }

  private async onHostClose(c: HostClient): Promise<void> {
    if (this.host !== c || this.closing) return
    this.host = undefined
    const expected = this.hostStopping
    this.log(`proc host: connection to pid ${c.hello.pid} closed${expected ? ' (shutdown asked)' : ''}`)
    const again = expected ? undefined : await this.retryConnect(this.reconnectMs)
    if (this.closing) return
    try {
      await this.reconcile(again ? (await again.request({ t: 'list' })).runs ?? [] : [], again !== undefined)
    } catch (err) {
      this.log(`proc host: reconcile after close failed: ${(err as Error).message}`)
    }
  }

  /**
   * For every process whose latest run has no `ended`: run.json with an exit → `ended` at that real time;
   * listed alive by the host → running; otherwise the host that ran it is gone, and so is the process (it dies
   * with its host): `ended` cause host. A host that still exists (pid + creation time) but does not answer is
   * left alone (no verdict on a guess). A survivor matching pid + creation time is killed with its tree.
   */
  private async reconcile(runs: HostRun[], hostAnswered: boolean): Promise<void> {
    for (const e of this.entries.values()) {
      const r = replay(e.events)
      if (!r.started || r.ended) continue
      if (r.started.kind === 'adopted') continue
      const run = r.started.run!
      const name = e.card.name
      const file = await this.files.readRun(name)
      if (file?.run === run) e.hostRun = { run, startedAt: file.startedAt }
      if (file?.run === run && file.exit) { this.recordEnd(e, run, file.exit); continue }
      const listed = runs.find((x) => x.name === name && x.run === run)
      if (listed?.exit) { this.recordEnd(e, run, listed.exit); continue }
      if (listed) { e.hostRun = { run, startedAt: listed.startedAt }; continue }
      if (!hostAnswered && file && await isSameProcess(file.hostPid, file.hostStartedAt)) {
        this.log(`proc ${name}: host pid ${file.hostPid} is alive but does not answer; leaving run ${run} as running`)
        continue
      }
      if (file?.run === run && await isSameProcess(file.pid, file.startedAt)) {
        await killTree(file.pid)
        this.log(`proc ${name}: run ${run} pid ${file.pid} outlived its host; killed by identity`)
      }
      if (hasEnded(e.events, run)) continue
      this.append(e, { kind: 'ended', run, at: new Date().toISOString(), cause: 'host' })
      this.log(`proc ${name}: run ${run} lost with its host`)
    }
  }
}

/** An ISO time as epoch ms (0 when unreadable: the oldest, first to expire). */
function stamp(iso: string | undefined): number {
  const t = iso ? Date.parse(iso) : NaN
  return Number.isFinite(t) ? t : 0
}

/** When a stopped process was last closed: its last event, else its registration. */
function closedClock(e: Entry): number {
  return stamp(e.events.at(-1)?.ts ?? e.card.createdAt)
}

function newEntry(card: ProcCard, events: ProcEvent[]): Entry {
  return { card, events, uses: [], waiters: new Set(), refused: new Map(), emitSeq: 0 }
}

/** Live and adopted from outside (no host run behind it). */
function isExternalLive(e: Entry): boolean {
  const r = replay(e.events)
  return r.started?.kind === 'adopted' && r.ended === undefined
}

/** The tether itself, as the author of what it does on its own (a lease that ran out, an owner gone). */
const TETHER_AUTHOR: ProcAuthor = { kind: 'external', label: 'tether' }
/** The least a lease found at boot still runs: time for the panels to be back. */
const BOOT_LEASE_FLOOR_MS = 15 * 60_000

/** A lease's span as written ("8h", "90m", "45"), or the refusal. */
function leaseSpan(duration: string | undefined): number {
  const ms = parseSpan(duration)
  if (ms === undefined) throw new ProcError('bad-request', `prazo inválido: ${JSON.stringify(duration ?? '')} (ex.: 8h, 90m)`)
  return ms
}

function isLive(e: Entry): boolean {
  const r = replay(e.events)
  return r.started !== undefined && r.ended === undefined && !r.failed
}

/** The OS user, for authors of requests that carry none. */
export function osUser(): string | undefined {
  try { return userInfo().username } catch { return undefined }
}
