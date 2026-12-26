// Electron main's extension host (F9 §3.3, slice 0b): activates extensions/index.main.ts at startup (the ones
// that are on, app/shared/ext-state.ts) with a TetherMain each, and serves the core side of the extensions'
// settings and listing to the renderer:
//   extsettings:get-sync  (sendSync) the `extensions` object of settings.json, read before the renderer activates
//   extensions:external-sync  (sendSync) the installed extensions (app/shared/external-ext.ts), as main read them at its start;
//                         the window's start of them counts from here (app/main/external-boot.ts)
//   extsettings:set       one value `<id>.<key>`; normalized by the schema when main knows it; broadcast as tether:ext-setting
//   extensions:list       the main-side manifests, the person's choices (now and at the activation) and what failed (here
//                         and in tetherd, and why one from outside is off), for the "Extensões" screen
//   extensions:set-enabled  the screen's toggle: the choices after turning an id on or off (chooseExtension; takes effect
//                           at the next start, decision 3); answers the choices in force. One from outside is only turned off,
//                           and one of the product that would make one from outside run again is not turned on (`asks`):
//                           those go on by the answer to a question (app/main/extension-install.ts)
//   extensions:turn-on    turns on now, with no restart, one the manifest marks `live`: writes the choice, has tetherd activate
//                         it, and answers what the window has to activate (turnOnLive)
// The extensions' own traffic goes on the bus (app/shared/ext-ipc.ts). No Electron import at runtime: main.ts passes
// ipcMain and the window in, so this is unit-tested with fakes.
import type { BrowserWindow, WebContents } from 'electron'
import { summaryOf, type ExtensionEntry, type ExtensionManifest } from '../../extensions/types.ts'
import { captureThrown } from '../shared/fault-sink.ts'
import { activateExtensions, type ActivationResult, type ExtensionStates } from '../shared/ext-activation.ts'
import { PRODUCT_EXTENSIONS, type ProductExtensions } from '../shared/ext-product.ts'
import { chooseExtension, liveTurnOn, resolveExtensions, wokenWith, type ExtensionChoices } from '../shared/ext-state.ts'
import { applyMigrations, stateOf, withState } from '../shared/ext-migrations.ts'
import { migrateRetention } from '../shared/resource-life.ts'
import { mainIpc, type MainIpcTransport } from '../shared/ext-ipc.ts'
import { manifestData } from '../shared/ext-manifest.ts'
import { plainName } from '../shared/extension-install.ts'
import { STYLE_FILE, type WindowExtension } from '../shared/external-ext.ts'
import type { ExternalBoot } from './external-boot.ts'
import type { InstalledExtension } from '../../src/core/installed-extensions.ts'
import { ConfigurationRegistry, isValidSetting, withSetting, type ExtensionsSettings, type SettingValue } from '../shared/vscode-configuration-registry.ts'
import { DisposableStore, toDisposable } from '../shared/vscode-lifecycle.ts'
import type { ExtSurfaces, TetherMain } from './ext-api.ts'
import { AgentTracker, type MainAgents } from './agents.ts'
import { type MainNotices, TrayNotices } from './tray-notices.ts'
import { inertMainDaemon, type MainExtDaemon } from './ext-daemon.ts'
import { BRAND } from '../shared/brand.ts'
import { ActiveDeskHub, parseActiveDesk } from '../shared/active-desk.ts'

import type { ExtensionSwitched, ExtensionTurnedOn, ExtObjects, ExtSettingChange, MainExtensionsList } from '../shared/api.ts'
import type { ObjectKind } from '../../src/daemon/protocol.ts'
export type { ExtSettingChange, MainExtensionsList }

export interface MainHostDeps {
  /** Every extension of every host (app/shared/ext-catalog.ts). Read each time: the installed ones join it before `activate`. */
  catalog: readonly ExtensionManifest[]
  /** The catalog the next start will have, for what is chosen now (app/main/extension-install.ts nextCatalog). Default: `catalog`. */
  nextCatalog?: readonly ExtensionManifest[]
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
  /** Resolves when settings.json holds what was written. */
  settingsSaved?(): Promise<void>
  /** Has tetherd (and main's own agents) turn on what the choices say now and may be turned on while running; the extensions active there after it, 'old' for a tetherd that does not do it, undefined with no answer. */
  daemonTurnOn?(choices: ExtensionChoices): Promise<readonly string[] | 'old' | undefined>
  /** Marks for good that the sign-in turned the extension on; false when it could not. */
  markBySignIn?(id: string): Promise<boolean>
  /** The care of the extensions from outside; absent in the unit tests. */
  external?: Pick<ExternalBoot, 'windowAsked' | 'turnedOn' | 'report'>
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
  /** What each active extension registered. */
  private readonly owned = new Map<string, DisposableStore>()
  /** The choices main activated with, its own while it lives (a window made again reads the file again). */
  private activeChoices: ExtensionChoices | undefined
  private readonly webviewGuards = new Set<(host: WebContents) => void>()
  private readonly deps: MainHostDeps
  /** The ids of the product: the catalog before the installed ones join it. */
  private readonly ours: ReadonlySet<string>
  private list: readonly ExtensionEntry<TetherMain>[]
  private installed: readonly InstalledExtension[] = []
  private removed: readonly ExtensionManifest[] = []
  private apart: readonly ExtensionManifest[] = []
  /** The desk the window says is active, for the extensions' `desks`. */
  readonly activeDesk: ActiveDeskHub
  /** What an extension subscribed through its TetherMain while activating; it joins the extension's own store once active. */
  private readonly subscriptions = new Map<string, DisposableStore>()

  constructor(list: readonly ExtensionEntry<TetherMain>[], deps: MainHostDeps) {
    this.list = list
    this.deps = deps
    this.ours = new Set(deps.catalog.map(m => m.id))
    this.activeDesk = new ActiveDeskHub(msg => deps.log(msg))
    deps.ipc.on('desk:active', (_e, raw: never) => { const d = parseActiveDesk(raw); if (d) this.activeDesk.set(d) })
    deps.ipc.on('extsettings:get-sync', (e: { returnValue?: unknown }) => { e.returnValue = deps.readSettings() })
    deps.ipc.on('extensions:external-sync', (e: { returnValue?: unknown }) => {
      e.returnValue = [
        ...this.installed.map((x): WindowExtension => ({ manifest: manifestData(x.manifest), digest: x.digest, style: Object.hasOwn(x.files, STYLE_FILE), ...(x.blocked !== undefined ? { blocked: x.blocked } : {}), ...(x.former ? { former: manifestData(x.former) } : {}) })),
        ...this.removed.map((m): WindowExtension => ({ manifest: manifestData(m), digest: '', style: false, removed: true })),
        ...this.apart.map((m): WindowExtension => ({ manifest: manifestData(m), digest: '', style: false, apart: true })),
      ]
      deps.external?.windowAsked()
    })
    deps.ipc.on('extsettings:set', (_e, id: unknown, key: unknown, value: unknown) => { if (typeof id === 'string' && typeof key === 'string') this.setSetting(id, key, value) })
    deps.ipc.handle('extensions:list', (): MainExtensionsList => {
      const daemonFailed = deps.daemonFailed?.()
      const external = deps.external?.report()
      return {
        manifests: this.list.map(e => summaryOf(e.manifest)), choices: this.choices(), failed: this.result.failed, fromSource: this.fromSource,
        ...(this.activeChoices ? { activeChoices: this.activeChoices } : {}), ...(daemonFailed ? { daemonFailed } : {}), ...(external ? { external } : {}),
      }
    })
    deps.ipc.handle('extensions:set-enabled', (_e, id: unknown, on: unknown): ExtensionSwitched => {
      return typeof id === 'string' && typeof on === 'boolean' ? this.switchNext(id, on) : this.choices()
    })
    deps.ipc.handle('extensions:turn-on', (_e, id: unknown, bySignIn: unknown): Promise<ExtensionTurnedOn> => (typeof id === 'string' ? this.turnOnLive(id, bySignIn === true) : Promise.resolve({ ok: false, why: 'next-start' })))
  }

  /**
   * Activates the index, then the `entries` of the `installed` extensions (called once, when the app is ready). The moves of
   * values are the index's alone: a key the core kept is not for an extension from outside to take. `removed`: what stays of
   * the ones taken out, and `apart`: of the ones left out for using what is the product's, for the window to keep the place of their panes.
   */
  activate(installed: readonly InstalledExtension[] = [], entries: readonly ExtensionEntry<TetherMain>[] = [], removed: readonly ExtensionManifest[] = [], apart: readonly ExtensionManifest[] = []): ActivationResult {
    this.migrate()
    this.installed = installed
    this.removed = removed
    this.apart = apart
    this.list = [...this.list, ...entries]
    this.activeChoices = this.choices()
    const states = this.states(this.activeChoices)
    for (const e of this.list) {
      const settings = e.manifest.contributes?.settings
      if (settings && states.get(e.manifest.id)?.state === 'on') this.store.add(this.configuration.registerConfiguration({ id: e.manifest.id, title: plainName(e.manifest.displayName, e.manifest.id), properties: settings }))
    }
    this.result = activateExtensions(this.list, id => this.apiFor(id), this.store, states, this.owned, (id, err) => captureThrown('load', `ext:${id}`, err))
    for (const [id, subs] of this.subscriptions) {
      const own = this.owned.get(id)
      if (own) own.add(subs); else subs.dispose()
    }
    this.subscriptions.clear()
    if (this.result.active.length || this.result.failed.length) this.deps.log(`extensões (main): ativas ${this.result.active.join(', ') || '—'}; falharam ${this.result.failed.map(f => `${f.id} (${f.error})`).join(', ') || '—'}`)
    return this.result
  }

  /** Takes back what an active extension registered, and counts it as failed from now on. */
  discard(id: string, error: string): void {
    const own = this.owned.get(id)
    if (!own) return
    this.owned.delete(id)
    this.result = { ...this.result, active: this.result.active.filter(x => x !== id), failed: [...this.result.failed, { id, error }] }
    try { this.store.delete(own) } catch (e) { this.deps.log(`extensões: ${id} não devolveu tudo o que registrou: ${e instanceof Error ? e.message : String(e)}`) }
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

  private get nextCatalog(): readonly ExtensionManifest[] { return this.deps.nextCatalog ?? this.deps.catalog }

  private states(choices: ExtensionChoices, catalog = this.deps.catalog): ExtensionStates {
    return resolveExtensions(catalog, choices, this.deps.product ?? PRODUCT_EXTENSIONS, { fromSource: this.fromSource })
  }

  /** Whether an extension is on for someone alive: main, which keeps the choices it activated with, or a window made now, which reads the file again. */
  isOn(id: string): boolean {
    return [this.choices(), this.activeChoices].some(c => c !== undefined && this.states(c).get(id)?.state === 'on')
  }

  /** Whether it is on by settings.json as it is now: for the next process, or window, that reads it. */
  isOnNext(id: string): boolean { return this.states(this.choices(), this.nextCatalog).get(id)?.state === 'on' }

  /** What says which extensions are on, now (`activeChoices`) and at the next start (`choices`), and what failed to activate. */
  snapshot(): {
    catalog: readonly ExtensionManifest[]; nextCatalog: readonly ExtensionManifest[]; product: ProductExtensions; fromSource: boolean
    ours: ReadonlySet<string>; choices: ExtensionChoices; activeChoices: ExtensionChoices; failed: readonly { id: string; error: string }[]
  } {
    const choices = this.choices()
    return {
      catalog: this.deps.catalog, nextCatalog: this.nextCatalog, product: this.deps.product ?? PRODUCT_EXTENSIONS, fromSource: this.fromSource,
      ours: this.ours, choices, activeChoices: this.activeChoices ?? choices, failed: [...this.result.failed, ...(this.deps.daemonFailed?.() ?? [])],
    }
  }

  /** The switch of the "Extensões" screen: one from outside is only turned off, and nothing is written when it has to be asked (`asks`). */
  switchNext(id: string, on: boolean): ExtensionSwitched {
    if (on && !this.ours.has(id)) return this.choices()
    if (on && this.wakesOutside(id)) return { ...this.choices(), asks: true }
    const after = this.setEnabled(id, on)
    if (on) this.deps.external?.turnedOn(after.enabled)
    return after
  }

  /** Whether turning it on makes one from outside run again at the next start. */
  private wakesOutside(id: string): boolean {
    return wokenWith(this.nextCatalog, this.choices(), this.deps.product ?? PRODUCT_EXTENSIONS, id, { fromSource: this.fromSource }).some(x => !this.ours.has(x))
  }

  /** The person's choices in settings.json now. */
  private choices(): ExtensionChoices {
    const { enabled, disabled } = this.deps.readSettings()
    return { enabled, disabled }
  }

  /**
   * Turns an extension on or off for the next start, over the whole catalog of it: an extension with no main entry (claude,
   * frame-pads) counts too. A builtin, a companion or an unknown id is refused. Writes only when the choices change.
   */
  setEnabled(id: string, on: boolean): ExtensionChoices {
    const before = this.choices()
    const after = chooseExtension(this.nextCatalog, before, this.deps.product ?? PRODUCT_EXTENSIONS, id, on, { fromSource: this.fromSource })
    if (JSON.stringify([after.enabled, after.disabled]) === JSON.stringify([before.enabled, before.disabled])) return before
    this.deps.writeSettings({ ...this.deps.readSettings(), ...after })
    this.deps.log(`extensões: ${id} ${on ? 'ligada' : 'desligada'} (vale no próximo início)`)
    return this.choices()
  }

  /**
   * Turns on, with no restart, an extension of the house that may be (ExtensionManifest.live), when all it brings along may be
   * too. It counts as on for this process only once tetherd has it. `bySignIn`: asked by "Entrar"; marked when it was off.
   */
  async turnOnLive(id: string, bySignIn = false): Promise<ExtensionTurnedOn> {
    const active = this.activeChoices ?? this.choices()
    const product = this.deps.product ?? PRODUCT_EXTENSIONS
    const context = { fromSource: this.fromSource }
    const ids = this.ours.has(id) && !this.wakesOutside(id) ? liveTurnOn(this.deps.catalog, active, product, id, context) : undefined
    if (!ids) return { ok: false, why: 'next-start' }
    const choices = this.setEnabled(id, true)
    if (!this.isOnNext(id)) return { ok: false, why: 'not-saved' }
    await this.deps.settingsSaved?.()
    const there = await this.deps.daemonTurnOn?.(choices)
    // An older tetherd that already started with it needs nothing.
    if (there === 'old' ? ids.length > 0 : !there?.includes(id)) {
      this.deps.log(`extensões: ${id} não ligou com o app aberto (${there === 'old' ? 'tetherd antigo' : 'o tetherd não a ativou'}); vale no próximo início`)
      return { ok: false, why: there === 'old' ? 'old-tetherd' : 'failed' }
    }
    this.activeChoices = chooseExtension(this.deps.catalog, this.activeChoices ?? active, product, id, true, context)
    if (ids.length) this.deps.log(`extensões: ligadas sem reiniciar: ${ids.join(', ')}`)
    // Without the mark it is on all the same.
    const marked = bySignIn && ids.includes(id) && await this.deps.markBySignIn?.(id).catch(() => false)
    return { ok: true, ids, ...(marked ? { bySignIn: true } : {}) }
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
    const subs = new DisposableStore()
    this.subscriptions.set(id, subs)
    const folder = this.installed.find(x => x.manifest.id === id)?.dir
    const hub = this.activeDesk
    return {
      id,
      brand: BRAND,
      home: deps.home,
      userDir: deps.userDir,
      dist: deps.dist,
      ...(folder ? { folder } : {}),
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
      desks: {
        active: () => hub.active(),
        onDidChangeActive: listener => subs.add(hub.onDidChangeActive(listener)),
      },
      toast: (title, body) => { deps.toast?.(id, title, body) },
      shell: { trash: path => (deps.trash ? deps.trash(path) : Promise.reject(new Error('lixeira indisponível'))) },
      log: msg => deps.log(`[${id}] ${msg}`),
    }
  }
}
