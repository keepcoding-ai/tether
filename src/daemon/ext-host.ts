// tetherd's extension host (F9 slice 0c): activates extensions/index.daemon.ts before the daemon loads its slots, so
// the agents an extension registers are known when slot metas are read. Each extension gets a TetherDaemon whose
// registrations land in its own DisposableStore (the lifecycle the renderer and main hosts use, ported from VS Code).
// tetherd runs .ts with Node directly, so the static index is just imported; the installed extensions come after it, already
// imported by src/daemon/external-boot.ts (no other process loads their daemon side). The catalog, the person's choices and
// the product's list say which ones are on (app/shared/ext-state.ts). Order follows `requires`; a failing or
// unsatisfiable extension is logged and skipped, never taking tetherd down. An extension from outside gets the same API, minus
// what the CLI and Electron main also read by activating this list (agent engines, doctor checks, trace logs): its code does not run there.
import { DisposableStore, toDisposable, type IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { captureThrown } from '../../app/shared/fault-sink.ts'
import { activationOrder, failedRequirement } from '../../app/shared/ext-activation.ts'
import { PRODUCT_EXTENSIONS, type ProductExtensions } from '../../app/shared/ext-product.ts'
import { resolveExtensions, type ExtensionChoices, type ExtensionNode, type ExtensionStatus } from '../../app/shared/ext-state.ts'
import { extensions as daemonExtensions } from '../../extensions/index.daemon.ts'
import { extensionCatalog } from '../../app/shared/ext-catalog.ts'
import type { DaemonCheck, SlotEventKind, TetherDaemon, TraceSource } from './ext-api.ts'
import type { ExtensionEntry, ExtensionManifest } from '../../extensions/types.ts'
import type { ReportedFailure } from '../../app/shared/external-faults.ts'
import { remoteCatalog, type RemoteCatalogEntry } from '../../app/shared/remote-catalog.ts'
import { agentRegistry, type AgentRegistry } from '../agents/registry.ts'
import type { LaunchPlan } from '../agents/types.ts'
import type { SlotMeta } from '../core/event.ts'
import { perf } from '../core/perf.ts'
import { defaultProfileFor, type Profile } from '../core/profile.ts'
import { treeValueAt } from '../../app/shared/settings-file.ts'
import type { SlotState } from './protocol.ts'
import { BRAND } from '../../app/shared/brand.ts'
import type { Executor } from '../exec/executor.ts'
import { createExecutorIo, createExecutorSyncedDisk, fsIo, fsSyncedDisk } from './ext-io.ts'
import { createSynced, syncFolder, syncLink, SyncedChanges } from './ext-synced.ts'
import { machineId } from '../core/machine-id.ts'
import { SYNC_TRASH_DIR } from '../core/storage/areas.ts'
import { parseArrivals } from '../core/synced-arrivals.ts'
import { INERT_CONTEXT, type ContextQuery } from './context-service.ts'
import { AgentNames, AGENT_NAMES_FILE } from '../core/agent-names.ts'
import { slotTitle } from '../../app/shared/agent-info.ts'
import { join } from 'node:path'
import { DoorHost } from './door/host.ts'
import { DoorError } from './door/port.ts'

type Middleware = (plan: LaunchPlan, slot: SlotMeta, state?: SlotState) => LaunchPlan | Promise<LaunchPlan>
/** A middleware with the extension that registered it (for the ceiling's log). */
interface LaunchStep { id: string; mw: Middleware }

/** How long one extension's launch middleware may take before the launch goes on without it. */
export const PLAN_MIDDLEWARE_TIMEOUT_MS = 10_000
const TIMED_OUT: unique symbol = Symbol('timed-out')
/** What the extensions see when the host was given no snapshots (a bare unit test): nothing. */
const NO_PROFILES = { profiles: (): Profile[] => [] }
interface SettingsSource { get(): Record<string, unknown>; onDidChange?(listener: () => void): IDisposable }
const NO_SETTINGS: SettingsSource = { get: () => ({}) }
type SlotListener = (ev: { kind: SlotEventKind; slot: SlotState }) => void

export interface DaemonHostOptions {
  home: string
  log: (msg: string) => void
  /** Defaults to the process-wide registry. */
  agents?: AgentRegistry
  /** Defaults to extensions/index.daemon.ts. */
  extensions?: readonly ExtensionEntry<TetherDaemon>[]
  /** Every extension of every host. Defaults to the process' catalog (app/shared/ext-catalog.ts). */
  catalog?: readonly ExtensionNode[]
  /** The ids of the extensions from outside. Default: none. */
  external?: ReadonlySet<string>
  /** Defaults to the product's list. */
  product?: ProductExtensions
  /** The person's choices (settings.json `extensions.enabled` and `extensions.disabled`). Default: none. */
  enabled?: readonly string[]
  disabled?: readonly string[]
  /** Whether tetherd runs from a clone of the source (app/shared/unpacked-path.ts runsFromSource); a dev-only extension is off otherwise. Default: true. */
  fromSource?: boolean
  /** tetherd's snapshots (memory, reloaded by the executor), shared with the daemon. Default: read from disk when asked (the CLI and Electron main). */
  profileStore?: { profiles(): Profile[] }
  /** Without `onDidChange` (the CLI and Electron main read from disk when asked) no change is ever told. */
  settings?: SettingsSource
  /** tetherd's executor: `api.io` runs on it. Default: node's async file API (the CLI and Electron main, which never run the io-using code in earnest). */
  executor?: Executor
  /** Ceiling per launch middleware (ms). Default PLAN_MIDDLEWARE_TIMEOUT_MS. */
  planTimeoutMs?: number
  /** The agent door the extensions get (tetherd shares its own with the daemon). Default: an inert one (satellites, bare tests). */
  door?: DoorHost
  /** The context service the extensions read as `api.context` (tetherd shares its own with the daemon). Default: an inert one. */
  context?: ContextQuery
}

/**
 * The states the daemon host activates by: the catalog's, except an entry whose manifest names `daemonWhen` (extensions/types.ts)
 * and is off while that extension is on and every requirement of its own is on: that one daemon entry is on.
 */
export function daemonStates<A>(list: readonly ExtensionEntry<A>[], states: ReadonlyMap<string, ExtensionStatus>): ReadonlyMap<string, ExtensionStatus> {
  let out: Map<string, ExtensionStatus> | undefined
  const isOn = (id: string): boolean => states.get(id)?.state === 'on'
  for (const { manifest: m } of list) {
    const status = states.get(m.id)
    if (!m.daemonWhen || status?.state !== 'off' || !isOn(m.daemonWhen) || !(m.requires ?? []).every(isOn)) continue
    out ??= new Map(states)
    out.set(m.id, { ...status, state: 'on' })
  }
  return out ?? states
}

export class DaemonExtensionHost implements IDisposable {
  private readonly store = new DisposableStore()
  private readonly middlewares: LaunchStep[] = []
  private readonly slotListeners = new Set<SlotListener>()
  private readonly startListeners = new Set<() => void>()
  private started = false
  /** The agents adopted by the boot (`emitStarted`). */
  private adopted: readonly string[] = []
  readonly checks: Array<() => Promise<DaemonCheck>> = []
  readonly traceSources: TraceSource[] = []
  readonly activated: string[] = []
  readonly failed: ReportedFailure[] = []
  /** What each active extension registered. */
  private readonly owned = new Map<string, DisposableStore>()
  /**
   * What reaches the remote app (app/shared/remote-catalog.ts) from the manifests of the extensions the person has on (her
   * choice, not the daemon-only `daemonWhen` lift): fixed at `activate`, plus what `activateLive` puts on. Empty before it.
   */
  remoteCatalog: readonly RemoteCatalogEntry[] = []
  /** The extensions `remoteCatalog` is made of. */
  private readonly remoteOn = new Set<string>()
  private readonly opts: DaemonHostOptions
  /** The agent door behind each extension's door services; inert unless tetherd's daemon attached its port. */
  readonly door: DoorHost
  /** Between the extensions' synced folders and the sync; it reaches the app only where the door has its port (tetherd). */
  private readonly synced: SyncedChanges
  /** The last name seen per slot (<home>/agent-names.json); tetherd hands it to the daemon, which teaches it the names. */
  readonly names: AgentNames

  constructor(opts: DaemonHostOptions) {
    this.opts = opts
    this.door = opts.door ?? new DoorHost({ log: opts.log })
    this.synced = this.store.add(new SyncedChanges({ ask: () => this.door.port?.broadcast({ t: 'synced-written' }, ['app']), log: opts.log }))
    this.store.add(this.door.requests.register('synced-arrived', async (req) => {
      const arrived = parseArrivals((req as { extensions?: unknown }).extensions)
      if (!arrived) throw new DoorError('bad-request', 'synced-arrived: extensions precisa dizer os caminhos por extensão')
      this.synced.arrived(arrived)
      return {}
    }))
    this.store.add(this.door.requests.register('synced-sent', async () => { this.synced.sent(); return {} }))
    this.names = new AgentNames(join(opts.home, AGENT_NAMES_FILE), opts.executor ? createExecutorIo(opts.executor) : fsIo, opts.log)
  }

  activate(): void {
    // tetherd's own host fills the process registry: the lazy loader of the other processes (src/agents/load.ts) stays off.
    if (!this.opts.extensions && !this.opts.agents) agentRegistry.markLoaded()
    const list = this.opts.extensions ?? daemonExtensions
    const { enabled = [], disabled = [] } = this.opts
    const chosen = this.statesOf({ enabled: [...enabled], disabled: [...disabled] })
    this.toRemote([...chosen].filter(([, s]) => s.state === 'on').map(([id]) => id))
    const states = daemonStates(list, chosen)
    const { ordered, failed } = activationOrder(list, states)
    for (const f of failed) this.fail(f.id, f.error)
    this.activateAll(ordered)
  }

  /**
   * The person's choices changed while tetherd runs: activates the extensions of the house marked `live` that are on by
   * `choices` and not active yet. Everything else, and turning off, waits for the next start; so does one that requires an
   * extension of this host that is not active. One that failed before is tried again. Answers what it activated.
   */
  activateLive(choices: ExtensionChoices): string[] {
    const list = this.opts.extensions ?? daemonExtensions
    const chosen = this.statesOf(choices)
    const here = new Set(list.map((e) => e.manifest.id))
    const waiting = list.filter(({ manifest: m }) => m.live === true && this.opts.external?.has(m.id) !== true && !this.activated.includes(m.id) && chosen.get(m.id)?.state === 'on')
    const ready = new Set(this.activated)
    const ordered = activationOrder(waiting, chosen).ordered.filter(({ manifest: m }) => {
      const met = (m.requires ?? []).every((r) => ready.has(r) || !here.has(r))
      if (met) ready.add(m.id)
      return met
    })
    for (const e of ordered) {
      const i = this.failed.findIndex((f) => f.id === e.manifest.id)
      if (i >= 0) this.failed.splice(i, 1)
    }
    const before = this.activated.length
    this.activateAll(ordered)
    const added = this.activated.slice(before)
    if (added.length) {
      this.toRemote(added)
      this.opts.log(`extensions turned on while running: ${added.join(', ')}`)
    }
    return added
  }

  private get catalog(): readonly ExtensionNode[] { return this.opts.catalog ?? extensionCatalog() }

  private statesOf(choices: ExtensionChoices): Map<string, ExtensionStatus> {
    const { product = PRODUCT_EXTENSIONS, fromSource = true } = this.opts
    return resolveExtensions(this.catalog, choices, product, { fromSource })
  }

  private toRemote(ids: readonly string[]): void {
    for (const id of ids) this.remoteOn.add(id)
    // The catalog is the manifests by default; a test's bare nodes carry no `contributes` and add nothing.
    this.remoteCatalog = Object.freeze(remoteCatalog(this.catalog.filter((n) => this.remoteOn.has(n.id)) as unknown as readonly ExtensionManifest[]))
  }

  private fail(id: string, error: string): void {
    this.failed.push({ id, error })
    this.opts.log(`extension ${id}: ${error}`)
  }

  private activateAll(ordered: readonly ExtensionEntry<TetherDaemon>[]): void {
    for (const e of ordered) {
      const id = e.manifest.id
      const blocked = failedRequirement(e.manifest.requires, this.failed)
      if (blocked) { this.fail(id, blocked); continue }
      const own = new DisposableStore()
      try {
        for (const d of e.activate(this.apiFor(id, own)) ?? []) own.add(d)
        if (e.deactivate) { const deactivate = e.deactivate; own.add(toDisposable(() => deactivate())) }
      } catch (err) {
        own.dispose()
        captureThrown('load', `ext:${id}`, err)
        this.fail(id, `falhou ao ativar: ${(err as Error).message}`)
        continue
      }
      this.store.add(own)
      this.owned.set(id, own)
      this.activated.push(id)
    }
  }

  /** Takes back what an active extension registered, and counts it as failed from now on. */
  discard(failure: ReportedFailure): void {
    const own = this.owned.get(failure.id)
    if (!own) return
    this.owned.delete(failure.id)
    this.activated.splice(this.activated.indexOf(failure.id), 1)
    this.failed.push(failure)
    this.opts.log(`extension ${failure.id}: ${failure.error}; what it registered was taken back`)
    try { this.store.delete(own) } catch (e) { this.opts.log(`extension ${failure.id}: taking it back failed: ${(e as Error).message}`) }
  }

  /**
   * The launch middlewares, applied in order, each awaited before the next (DaemonOptions.transformPlan). One that throws,
   * rejects or outlasts the ceiling is logged and skipped: the next one gets the plan it was given. A late answer is dropped.
   */
  readonly transformPlan = async (plan: LaunchPlan, meta: SlotMeta, state?: SlotState): Promise<LaunchPlan> => {
    let out = plan
    const ceiling = this.opts.planTimeoutMs ?? PLAN_MIDDLEWARE_TIMEOUT_MS
    for (const { id, mw } of [...this.middlewares]) {
      try {
        const r = mw(out, meta, state)
        if (!(r instanceof Promise)) { out = r; continue }
        let timer: NodeJS.Timeout | undefined
        const late = new Promise<typeof TIMED_OUT>((resolve) => { timer = setTimeout(resolve, ceiling, TIMED_OUT); timer.unref() })
        r.catch(() => { /* reported below when it loses no race; a rejection after the ceiling is moot */ })
        const next = await Promise.race([r, late]).finally(() => clearTimeout(timer))
        if (next === TIMED_OUT) this.opts.log(`launch middleware of ${id} took over ${ceiling} ms for slot ${meta.slotId}: skipped`)
        else out = next
      } catch (e) {
        this.opts.log(`launch middleware of ${id} failed for slot ${meta.slotId}: ${(e as Error).message}`)
      }
    }
    return out
  }

  /** tetherd owns its pipe and pid file (src/daemon/main.ts): the extensions' `onStarted` listeners run, once. Never called by the satellites. */
  readonly emitStarted = (adopted: readonly string[] = []): void => {
    if (this.started) return
    this.started = true
    this.adopted = [...adopted]
    void this.names.load()
    for (const l of [...this.startListeners]) {
      try { l() } catch (e) { this.opts.log(`onStarted listener failed: ${(e as Error).message}`) }
    }
  }

  /** Slot lifecycle fan-out (DaemonOptions.onSlot). */
  readonly emitSlot = (kind: SlotEventKind, slot: SlotState): void => {
    this.door.reach.outside(() => {
      for (const l of [...this.slotListeners]) {
        try { l({ kind, slot }) } catch (e) { this.opts.log(`onSlot listener failed: ${(e as Error).message}`) }
      }
    })
  }

  dispose(): void {
    this.store.dispose()
  }

  private get profileStore(): { profiles(): Profile[] } { return this.opts.profileStore ?? NO_PROFILES }
  private get userSettings(): SettingsSource { return this.opts.settings ?? NO_SETTINGS }

  private apiFor(id: string, own: DisposableStore): TetherDaemon {
    const { home, log } = this.opts
    const io = this.opts.executor ? createExecutorIo(this.opts.executor) : fsIo
    const disk = this.opts.executor ? createExecutorSyncedDisk(this.opts.executor) : fsSyncedDisk
    const synced = createSynced({
      id, disk, folder: () => syncFolder(home, disk), trash: join(home, SYNC_TRASH_DIR), changes: this.synced,
      machine: () => machineId(home), connected: async () => (await syncLink(home, disk)) !== undefined,
    })
    const agents = this.opts.agents ?? agentRegistry
    const removing = <T>(list: T[], item: T): IDisposable => toDisposable(() => {
      const i = list.indexOf(item)
      if (i >= 0) list.splice(i, 1)
    })
    const doorApi = this.door.apiFor(id, own)
    const external = this.opts.external?.has(id) === true
    const productOnly = (what: string): void => { if (external) throw new Error(`uma extensão de fora ainda não pode registrar ${what}`) }
    const currentName = (slotId: string): string | undefined => {
      try {
        const s = doorApi.slots.get(slotId)
        return s && s.kind !== 'shell' ? slotTitle(s) : undefined
      } catch { return undefined } // the door is inert here: no live slot to ask
    }
    return {
      ...doorApi,
      id,
      brand: BRAND,
      home,
      agents: {
        register: (agent) => { productOnly('um agente (agents.register)'); return own.add(agents.register(agent)) },
        get: (name) => agents.get(name),
        nameOf: (slotId) => this.names.nameOf(slotId, currentName(slotId)),
      },
      onStarted: (l) => {
        if (this.started) { l(); return toDisposable(() => {}) }
        this.startListeners.add(l)
        return own.add(toDisposable(() => { this.startListeners.delete(l) }))
      },
      // perf.wrap times the synchronous part, the one that holds the loop; a promise's wait is the ceiling's business.
      launch: { use: (mw) => { const step: LaunchStep = { id, mw: perf.wrap(`ext:${id}:plan`, mw) }; this.middlewares.push(step); return own.add(removing(this.middlewares, step)) } },
      doctor: { register: (check) => { productOnly('uma checagem do doctor (doctor.register)'); this.checks.push(check); return own.add(removing(this.checks, check)) } },
      traces: { register: (source) => { productOnly('um registro do trace (traces.register)'); this.traceSources.push(source); return own.add(removing(this.traceSources, source)) } },
      extensions: { isActive: (extId) => this.activated.includes(extId), remoteCatalog: () => this.remoteCatalog },
      settings: {
        get: <T>(key: string): T | undefined => treeValueAt(this.userSettings.get(), key) as T | undefined,
        onDidChange: (l) => {
          const timed = perf.wrap(`ext:${id}:settings`, l)
          // A being's request may be what made the file be read again: the listener works for everybody.
          const told = (): void => this.door.reach.outside(() => {
            try { timed() } catch (e) { log(`settings.onDidChange listener of ${id} failed: ${(e as Error).message}`) }
          })
          return own.add(this.userSettings.onDidChange?.(told) ?? toDisposable(() => {}))
        },
      },
      profiles: {
        get: (pid) => this.profileStore.profiles().find((p) => p.id === pid),
        defaultFor: (agent) => defaultProfileFor(this.profileStore.profiles(), agent),
        list: () => [...this.profileStore.profiles()],
      },
      io,
      synced: { ...synced, onDidChange: (l) => own.add(synced.onDidChange(perf.wrap(`ext:${id}:synced`, l))), onDidSend: (l) => own.add(synced.onDidSend(perf.wrap(`ext:${id}:synced`, l))) },
      log: (msg) => log(`[${id}] ${msg}`),
      context: this.opts.context ?? INERT_CONTEXT,
      mcpSwap: { adopted: () => this.adopted, lost: (slotId, server, lost) => this.door.mcpLost(slotId, server, lost) },
      onSlot: (l) => {
        const timed: SlotListener = perf.wrap(`ext:${id}:slot`, l)
        this.slotListeners.add(timed)
        return own.add(toDisposable(() => { this.slotListeners.delete(timed) }))
      },
    }
  }
}
