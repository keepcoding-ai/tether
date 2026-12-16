// Electron main's extension host (F9 §3.3, slice 0b): activates extensions/index.main.ts at startup (the ones
// that are on, app/shared/ext-state.ts) with a TetherMain each, and serves the core side of the extensions'
// settings and listing to the renderer:
//   extsettings:get-sync  (sendSync) the `extensions` object of settings.json, read before the renderer activates
//   extsettings:set       one value `<id>.<key>`; normalized by the schema when main knows it; broadcast as tether:ext-setting
//   extensions:list       the main-side manifests, the person's choices (now and at the activation) and what failed (here
//                         and in tetherd), for the "Extensões" screen
//   extensions:set-enabled  the screen's toggle: the choices after turning an id on or off (chooseExtension; takes effect
//                           at the next start, decision 3); answers the choices in force
// The extensions' own traffic goes on the bus (app/shared/ext-ipc.ts). No Electron import at runtime: main.ts passes
// ipcMain and the window in, so this is unit-tested with fakes.
import type { BrowserWindow, WebContents } from 'electron'
import { summaryOf, type ExtensionEntry, type ExtensionManifest } from '../../extensions/types.ts'
import { activateExtensions, type ActivationResult } from '../shared/ext-activation.ts'
import { PRODUCT_EXTENSIONS, type ProductExtensions } from '../shared/ext-product.ts'
import { chooseExtension, resolveExtensions, type ExtensionChoices } from '../shared/ext-state.ts'
import { applyMigrations, stateOf, withState } from '../shared/ext-migrations.ts'
import { migrateRetention } from '../shared/resource-life.ts'
import { mainIpc, type MainIpcTransport } from '../shared/ext-ipc.ts'
import { ConfigurationRegistry, isValidSetting, withSetting, type ExtensionsSettings, type SettingValue } from '../shared/vscode-configuration-registry.ts'
import { DisposableStore, toDisposable } from '../shared/vscode-lifecycle.ts'
import type { ExtSurfaces, TetherMain } from './ext-api.ts'
import { AgentTracker, type MainAgents } from './agents.ts'
import { type MainNotices, TrayNotices } from './tray-notices.ts'
import { inertMainDaemon, type MainExtDaemon } from './ext-daemon.ts'
import { BRAND } from '../shared/brand.ts'
import { ActiveDeskHub, parseActiveDesk } from '../shared/active-desk.ts'
import { discoverUserExtensions, loadUserExtensions, type UserExtensionsSettings } from '../shared/user-ext.ts'

import type { ExtObjects, ExtSettingChange, MainExtensionsList } from '../shared/api.ts'
import type { ObjectKind } from '../../src/daemon/protocol.ts'
export type { ExtSettingChange, MainExtensionsList }

export interface MainHostDeps {
  /** Every extension of every host: extensions/index.manifests.ts, plus the probes in a test build. */
  catalog: readonly ExtensionManifest[]
  /** Defaults to the product's list. */
  product?: ProductExtensions
  /** Whether the app runs from a clone of the source (app/shared/unpacked-path.ts runsFromSource); a dev-only extension is neither listed nor on otherwise. Default: true. */
  fromSource?: boolean
  home: string
  userDir: string
  dist: string
  ipc: MainIpcTransport & { on(channel: string, fn: (event: { returnValue?: unknown }, ...args: never[]) => void): void }
  /** main → renderer (the window's webContents.send, when there is a window). */
  broadcast(channel: string, ...args: unknown[]): void
  window(): BrowserWindow | undefined
  readSettings(): ExtensionsSettings
  writeSettings(s: ExtensionsSettings): void
  /** The whole settings.json object (migrations, remembered state). */
  readFile(): Record<string, unknown>
  writeFile(file: Record<string, unknown>): void
  log(msg: string): void
  /** What failed to activate in the connected tetherd; undefined: not known. */
  daemonFailed?(): MainExtensionsList['daemonFailed']
  /** Moves a path to the system's trash (shell.trashItem); absent in the unit tests. */
  trash?(path: string): Promise<void>
  /** One extension's native surfaces (app/main/surfaces.ts); absent in the unit tests. */
  surfaces?(owner: string): ExtSurfaces
  /** The agents main follows from the daemon (app/main/agents.ts); absent in the unit tests (an empty tracker). */
  agents?: MainAgents
  /** The tray's notices (app/main/tray-notices.ts); absent in the unit tests (a private set). */
  notices?: MainNotices
  /** The agent door's object data as main mirrors it; absent: reads are empty and writes are refused. */
  objects?: MainDoorObjects
  /** Extension requests and events over main's connection to tetherd; absent: requests reject and nothing is heard. */
  daemon?: MainExtDaemon
  /** `userExtensions.enabled` and `.dirs` of settings.json; absent: no user extensions. */
  userExtensions?(): UserExtensionsSettings
  /** A system notification (main.ts displayToast); absent in the unit tests (nothing shown). */
  toast?(ext: string, title: string, body: string): void
}

/** Main's mirror of the extensions' object data (agent door): one store per extension, fed by tetherd's `object` events. */
export interface MainDoorObjects {
  apiFor(ext: string): ExtObjects
  /** tetherd's `object` event. */
  apply(e: { ext: string; kind: ObjectKind; objectId: string; key: string; value?: unknown }): void
}

const inertObjects: ExtObjects = {
  get: () => undefined,
  set: () => Promise.reject(new Error('door-unavailable: objects')),
  entries: () => [],
  onDidChange: () => toDisposable(() => {}),
}

const noSurfaces: ExtSurfaces = { create: () => Promise.reject(new Error('superfícies indisponíveis')), get: () => undefined, list: () => [] }

const noAgents: MainAgents = new AgentTracker()
const noNotices: MainNotices = new TrayNotices(() => {})

const KEY = /^[a-zA-Z0-9][a-zA-Z0-9.-]*$/
const ID = /^[a-z0-9][a-z0-9-]*$/
const isValue = (v: unknown): v is SettingValue => typeof v === 'boolean' || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))

export class MainExtensionHost {
  readonly store = new DisposableStore()
  readonly configuration = new ConfigurationRegistry()
  private readonly listeners = new Map<string, Set<(value: SettingValue) => void>>()
  private result: ActivationResult = { active: [], disabled: [], failed: [] }
  /** The choices main activated with, its own while it lives (a window made again reads the file again). */
  private activeChoices: ExtensionChoices | undefined
  private readonly webviewGuards = new Set<(host: WebContents) => void>()
  private readonly deps: MainHostDeps
  /** The desk the window says is active, for the user extensions' `desks`. */
  readonly activeDesk: ActiveDeskHub
  private readonly list: readonly ExtensionEntry<TetherMain>[]

  constructor(list: readonly ExtensionEntry<TetherMain>[], deps: MainHostDeps) {
    this.list = list
    this.deps = deps
    this.activeDesk = new ActiveDeskHub(msg => deps.log(msg))
    deps.ipc.on('desk:active', (_e, raw: never) => { const d = parseActiveDesk(raw); if (d) this.activeDesk.set(d) })
    deps.ipc.on('extsettings:get-sync', (e: { returnValue?: unknown }) => { e.returnValue = deps.readSettings() })
    deps.ipc.on('extsettings:set', (_e, id: unknown, key: unknown, value: unknown) => { if (typeof id === 'string' && typeof key === 'string') this.setSetting(id, key, value) })
    deps.ipc.handle('extensions:list', (): MainExtensionsList => {
      const daemonFailed = deps.daemonFailed?.()
      return {
        manifests: this.list.map(e => summaryOf(e.manifest)), choices: this.choices(), failed: this.result.failed, fromSource: this.fromSource,
        ...(this.activeChoices ? { activeChoices: this.activeChoices } : {}), ...(daemonFailed ? { daemonFailed } : {}),
      }
    })
    deps.ipc.handle('extensions:set-enabled', (_e, id: unknown, on: unknown): ExtensionChoices => (typeof id === 'string' && typeof on === 'boolean' ? this.setEnabled(id, on) : this.choices()))
  }

  /** Activates the index (called once, when the app is ready). */
  activate(): ActivationResult {
    this.migrate()
    this.activeChoices = this.choices()
    const states = resolveExtensions(this.deps.catalog, this.activeChoices, this.deps.product ?? PRODUCT_EXTENSIONS, { fromSource: this.fromSource })
    for (const e of this.list) {
      const settings = e.manifest.contributes?.settings
      if (settings && states.get(e.manifest.id)?.state === 'on') this.store.add(this.configuration.registerConfiguration({ id: e.manifest.id, title: e.manifest.displayName, properties: settings }))
    }
    this.result = activateExtensions(this.list, id => this.apiFor(id), this.store, states)
    if (this.result.active.length || this.result.failed.length) this.deps.log(`extensões (main): ativas ${this.result.active.join(', ') || '—'}; falharam ${this.result.failed.map(f => `${f.id} (${f.error})`).join(', ') || '—'}`)
    return this.result
  }

  /** Loads the person's own extensions (app/shared/user-ext.ts) after the repo's; every failure stays in its own extension and in the log. */
  async activateUser(): Promise<void> {
    const settings = this.deps.userExtensions?.()
    if (!settings) return
    const found = await discoverUserExtensions(this.deps.userDir, settings)
    const loaded = await loadUserExtensions(found.active, {
      log: msg => this.deps.log(msg),
      desks: this.activeDesk,
      stateOf: id => ({
        get: <T>(key: string) => stateOf(this.deps.readFile(), `user:${id}`)[key] as T | undefined,
        update: (key, value) => this.deps.writeFile(withState(this.deps.readFile(), `user:${id}`, key, value)),
      }),
    })
    this.store.add(toDisposable(() => loaded.dispose()))
    const refused = [...found.refused.map(r => `${r.id ?? r.folder} (${r.reason})`), ...loaded.failed.map(f => `${f.id} (${f.error})`)]
    if (found.active.length || found.off.length || refused.length) {
      this.deps.log(`extensões de usuário: ativas ${loaded.active.join(', ') || '—'}; desligadas ${found.off.map(c => c.id).join(', ') || '—'}; recusadas ${refused.join('; ') || '—'}`)
    }
  }

  /** The manifests' one-time moves of values the core kept (every extension of the index, enabled or not). */
  private migrate(): void {
    const applied = applyMigrations(this.deps.readFile(), this.list.map(e => e.manifest))
    // The browser's closed-tab expiry became the shared retention of every agent resource (app/shared/resource-life.ts).
    const retention = migrateRetention(applied.file)
    const file = retention.tree
    const moved = retention.moved ? [...applied.moved, retention.moved] : applied.moved
    if (!moved.length) return
    this.deps.writeFile(file)
    this.deps.log(`extensões: configurações migradas: ${moved.join('; ')}`)
  }

  /** A new app window: the extensions' webview guards install on it; with none, every webview is refused. */
  guardWebviews(host: WebContents, refuseAll: () => void): void {
    if (this.webviewGuards.size === 0) { refuseAll(); return }
    for (const install of this.webviewGuards) install(host)
  }

  private get fromSource(): boolean { return this.deps.fromSource ?? true }

  /** The person's choices in settings.json now. */
  private choices(): ExtensionChoices {
    const { enabled, disabled } = this.deps.readSettings()
    return { enabled, disabled }
  }

  /**
   * Turns an extension on or off for the next start, over the whole catalog: an extension with no main entry (claude,
   * frame-pads) counts too. A builtin, a companion or an unknown id is refused. Writes only when the choices change.
   */
  setEnabled(id: string, on: boolean): ExtensionChoices {
    const before = this.choices()
    const after = chooseExtension(this.deps.catalog, before, this.deps.product ?? PRODUCT_EXTENSIONS, id, on, { fromSource: this.fromSource })
    if (JSON.stringify([after.enabled, after.disabled]) === JSON.stringify([before.enabled, before.disabled])) return before
    this.deps.writeSettings({ ...this.deps.readSettings(), ...after })
    this.deps.log(`extensões: ${id} ${on ? 'ligada' : 'desligada'} (vale no próximo início)`)
    return this.choices()
  }

  /** Writes one setting and tells both sides. A value main has a schema for is normalized; an unknown key is kept as given (the renderer normalized it). */
  setSetting(id: string, key: string, value: unknown): void {
    if (!ID.test(id) || !KEY.test(key) || !isValue(value)) return
    const schema = this.configuration.schemaOf(id, key)
    const v = schema ? this.configuration.read({ enabled: [], disabled: [], values: { [id]: { [key]: value } } }, id, key)! : value
    try {
      this.deps.writeSettings(withSetting(this.deps.readSettings(), id, key, v))
    } catch (e) {
      this.deps.log(`extensões: falha ao gravar ${id}.${key}: ${e instanceof Error ? e.message : String(e)}`)
      return
    }
    this.announce(id, key, v)
  }

  private announce(id: string, key: string, v: SettingValue): void {
    const change: ExtSettingChange = { id, key, value: v }
    this.deps.broadcast('tether:ext-setting', change)
    for (const l of this.listeners.get(`${id}.${key}`) ?? []) l(v)
  }

  /** settings.json was edited outside the app: tells both sides of each changed `extensions.<id>.<key>` (`enabled` and `disabled` wait for the next start). */
  settingsChangedOnDisk(keys: readonly string[]): void {
    for (const full of keys) {
      const [root, id, ...rest] = full.split('.')
      const key = rest.join('.')
      if (root !== 'extensions' || !id || !key || !ID.test(id) || !KEY.test(key)) continue
      const raw = this.deps.readSettings().values[id]?.[key]
      const schema = this.configuration.schemaOf(id, key)
      const v = schema ? this.configuration.read(this.deps.readSettings(), id, key)! : raw
      if (isValue(v)) this.announce(id, key, v)
    }
  }

  /** tetherd's `object` event (agent door): main's mirror follows it. */
  objectEvent(e: { ext: string; kind: ObjectKind; objectId: string; key: string; value?: unknown }): void {
    this.deps.objects?.apply(e)
  }

  private apiFor(id: string): TetherMain {
    const deps = this.deps
    return {
      id,
      brand: BRAND,
      home: deps.home,
      userDir: deps.userDir,
      dist: deps.dist,
      ipc: () => mainIpc(id, deps.ipc, deps.broadcast),
      settings: {
        get: <T extends SettingValue>(key: string) => this.configuration.read(deps.readSettings(), id, key) as T | undefined,
        set: (key, value) => this.setSetting(id, key, value),
        isSet: key => {
          const schema = this.configuration.schemaOf(id, key)
          const raw = deps.readSettings().values[id]?.[key]
          return schema ? isValidSetting(schema, raw) : raw !== undefined
        },
        onChange: (key, listener) => {
          const full = `${id}.${key}`
          let set = this.listeners.get(full)
          if (!set) { set = new Set(); this.listeners.set(full, set) }
          set.add(listener)
          return toDisposable(() => { set.delete(listener) })
        },
      },
      state: {
        get: <T>(key: string) => stateOf(deps.readFile(), id)[key] as T | undefined,
        update: (key, value) => deps.writeFile(withState(deps.readFile(), id, key, value)),
      },
      webviews: {
        guard: install => {
          this.webviewGuards.add(install)
          return toDisposable(() => { this.webviewGuards.delete(install) })
        },
      },
      window: { current: () => deps.window() },
      surfaces: deps.surfaces ? deps.surfaces(id) : noSurfaces,
      agents: deps.agents ?? noAgents,
      notices: deps.notices ?? noNotices,
      objects: deps.objects ? deps.objects.apiFor(id) : inertObjects,
      daemon: deps.daemon ? deps.daemon.apiFor(id) : inertMainDaemon,
      toast: (title, body) => { deps.toast?.(id, title, body) },
      shell: { trash: path => (deps.trash ? deps.trash(path) : Promise.reject(new Error('lixeira indisponível'))) },
      log: msg => deps.log(`[${id}] ${msg}`),
    }
  }
}
