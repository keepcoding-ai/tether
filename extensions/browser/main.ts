// The browser extension's Electron-main side (E2): the tabs' session (session.ts) and the tab registry (tabs.ts), served to
// the renderer over the extension's channels (ipc.ts). The gatekeeper, which creates tabs at an agent's request, is a later
// slice; until then only the E2E creates tabs, through `globalThis.__browserTabs` in a build with the test extensions.
// E4: the local-network question (local-network.ts) lives here; the gatekeeper's `Tether.requestLocalNetwork` is
// `registry.requestLocalNetwork(tabId, ownerSlotId, url)`.
// E5: the CDP gatekeeper (gate.ts) opens at activation: <home>/browser/endpoint.json and the agents' keys in <home>/browser/keys.
// E7: who has each tab (control.ts): the gate refuses and holds outside 'agent', the shield follows, the clean hand-off lives here.
// E13: files. Downloads land in the owner agent's folder (downloads.ts), the gate tells the agent, the pad lists them ("Baixados");
// an upload asks the person in the tether's dialog (upload-consent.ts), with the page's picture, and the gate holds the attach to it.
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, dialog, type NativeImage, shell, type WebContents } from 'electron'
import type { TetherMain } from '../../app/main/ext-api.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { ControlHub, type ControlView } from './control.ts'
import { helpLine } from './control-rules.ts'
import { type Gate, type GateResources, type GateTabs, startGate } from './gate.ts'
import { createDebugWriter, DEBUG_KEYS } from './debug-file.ts'
import { DownloadStore } from './downloads.ts'
import { UploadConsent } from './upload-consent.ts'
import { AGENT_TABS_FILE, AgentTabs } from './agent-tabs.ts'
import { CLOSED_HISTORY_FILE, ClosedHistory } from './closed-history.ts'
import { type ClosedBy, closedEntryOf } from './closed-rules.ts'
import { PURGE_EVERY_MS } from '../../app/shared/resource-life.ts'
import { askLease, type Lease, LEASE_SWEEP_MS, LeaseClock, leaseShow, newLease, nudgeText, personLease } from '../../app/shared/resource-lease.ts'
import { appendFile } from 'node:fs/promises'
import { slotNoticesPath } from '../../src/core/paths.ts'
import { noticeLine } from '../../src/daemon/notices.ts'
import { readRetentionMs } from '../../src/core/resource-retention.ts'
import { closeTabsOnAgentRemoved } from './agent-end.ts'
import type { BrowserChannels, ShotOutcome } from './ipc.ts'
import { fitLong, SHOT_MAX_BYTES, SHOT_TRIES } from '../../src/remote/peek-browser.ts'
import { remoteShotAllowed } from '../../app/main/surface-rules.ts'
import { LocalNetworkGate } from './local-network.ts'
import { FileFolderGate } from './file-folder.ts'
import { type ActionKind, hostOf } from './pad-rules.ts'
import { cookieEncryptionInForce, createTabSession, type TabSession } from './session.ts'
import { prepareDiskPartition } from './disk-partition.ts'
import { scrubLogLine } from './log-scrub.ts'
import { addressAsked, BeingFileRefused, isShown } from './being-files.ts'
import { bornForAgentVerdict, giveVerdict, isBeingOwned, isId, isNavigable, isPersonOwned, isWebUrl, personTabRoom, PERSON_OWNER, type SavedTab, savedTabOf, shotScopeAllowed, TABS_PER_OWNER, typedUrl } from './tab-rules.ts'
import { type TabBlocked, TabRegistry } from './tabs.ts'
import { FileSessions } from './file-session.ts'
import { PersonPage } from './person-page.ts'

import { activateRemote, wantsBrowserProcess } from './process-host.ts'

export { manifest } from './manifest.ts'

/**
 * Reloads the page and waits until it stopped loading (bounded: a page that never settles does not hold the hand-off). A reload
 * that does not start (the page is a form's answer: Chromium holds a reload that would post again) loads the address afresh.
 * A local page needs a ticket for a reload the browser starts (the filter's rule): `ticket` gives it without asking, since it
 * is the page already open, reloaded by the tether and not at the agent's request.
 */
function reloadAndWait(wc: WebContents, ticket: (url: string) => Promise<unknown>, ms = 10_000): Promise<void> {
  return ticket(wc.getURL()).catch(() => {}).then(() => new Promise<void>(resolve => {
    let started = false
    const onStart = (): void => { started = true }
    const done = (): void => {
      clearTimeout(timer); clearTimeout(nudge)
      wc.off('did-stop-loading', done); wc.off('did-start-loading', onStart)
      resolve()
    }
    const timer = setTimeout(done, ms)
    const nudge = setTimeout(() => { if (!started && !wc.isDestroyed()) wc.loadURL(wc.getURL()).catch(() => {}) }, 1000)
    wc.on('did-start-loading', onStart)
    wc.once('did-stop-loading', done)
    wc.reload()
  }))
}

/** How long the agent's new tab of a give may take to load before the give is called off (her tab stays hers). */
const GIVE_LOAD_MS = 15_000

// Defined by app/build.mjs: true only in a build made with TETHER_TEST_EXTENSIONS=1 (the E2E).
declare const __TETHER_TEST_EXTENSIONS__: boolean | undefined

/**
 * On Windows the browser runs in a process of its own (process-host.ts starts it; process-child.ts runs `activateLocal` there),
 * so nothing a page or the debugger does can take the app. Elsewhere it runs here, in the app's process, as before.
 */
export function activate(main: TetherMain): IDisposable[] {
  return wantsBrowserProcess(main) ? activateRemote(main) : activateLocal(main)
}

export function activateLocal(main: TetherMain): IDisposable[] {
  const ipc = main.ipc<BrowserChannels>()
  // E15: no page address, key or endpoint content reaches the log (log-scrub.ts).
  const log = (msg: string): void => main.log(scrubLogLine(msg))
  let made: TabSession | undefined
  let testBlocked: TabBlocked[] | undefined
  // The session waits for the fuse to be read (rule 19), once; the first tab waits for it.
  // Test builds may ask for the persistent partition on a runtime without the fuse (to look at what reaches the disk).
  const forcePersist = typeof __TETHER_TEST_EXTENSIONS__ !== 'undefined' && __TETHER_TEST_EXTENSIONS__ && process.env.TETHER_TEST_PERSIST_PARTITION === '1'
  const session = cookieEncryptionInForce().then(async fuse => {
    const on = fuse || forcePersist
    prepareDiskPartition({ fuseOn: on, home: main.home, userData: app.getPath('userData'), log })
    return (made = await createTabSession(on, log))
  })
  const localGate = new LocalNetworkGate({
    dir: join(main.home, 'browser'),
    setting: () => main.settings.get('localNetwork'),
    ask: ask => ipc.send('localNetworkAsk', ask),
    cancelled: id => ipc.send('localNetworkCancelled', id),
    log,
  })
  // The file tabs' folders, each in a session of its own (file-session.ts), and the agents' folder question (file-folder.ts).
  const files = new FileSessions({ log })
  const folderGate = new FileFolderGate({
    dir: join(main.home, 'browser'),
    ask: ask => ipc.send('fileFolderAsk', ask),
    cancelled: id => ipc.send('fileFolderCancelled', id),
    log,
  })
  const registry = new TabRegistry(main, session, {
    changed: info => ipc.send('tab', info),
    closed: tabId => ipc.send('closed', tabId),
    blocked: event => { ipc.send('blocked', event); testBlocked?.push(event) },
  }, { gate: localGate, folders: folderGate, agent: slotId => main.agents.get(slotId) }, files)
  let gate: Gate | undefined
  let gateDisposed = false
  const testing = typeof __TETHER_TEST_EXTENSIONS__ !== 'undefined' && __TETHER_TEST_EXTENSIONS__
  // E13: downloads, by the agent that owns the tab; the person's go to the system's Downloads folder (a test build: its home's).
  const personDownloads = testing ? join(main.home, 'system-downloads') : app.getPath('downloads')
  const downloads = new DownloadStore(join(main.home, 'browser'), log, personDownloads)
  void session.then(s => s.onDownload((item, page) => {
    const tabId = registry.tabOfPage(page.id)
    const owner = tabId === undefined ? undefined : registry.get(tabId)?.ownerSlotId
    if (tabId === undefined || owner === undefined) { item.cancel(); log('download recusado (não é de uma guia)'); return }
    downloads.take(item, owner, tabId)
  })).catch(() => {})
  /** Test builds: the files "Mostrar na pasta" would have shown (no window opens in a test). */
  const shownInFolder: string[] = []
  // E13: the upload consent; the page's picture goes in the dialog (design §2.3).
  const uploads = new UploadConsent({
    ask: ask => ipc.send('uploadAsk', ask),
    cancelled: id => ipc.send('uploadCancelled', id),
    log,
  })
  const pagePicture = async (tabId: string): Promise<string | undefined> => {
    const surface = registry.surface(tabId)
    const wc = surface?.webContents
    if (!surface || !wc || wc.isDestroyed()) return undefined
    const shot = (): Promise<NativeImage> => wc.capturePage()
    const timeout = new Promise<undefined>(r => setTimeout(() => r(undefined), 3000))
    const img = await Promise.race([(surface.state().visibility === 'hidden' ? surface.whileDrawing(shot) : shot()).catch(() => undefined), timeout])
    if (!img || img.isEmpty()) return undefined
    return `data:image/jpeg;base64,${img.resize({ width: 480, quality: 'good' }).toJPEG(70).toString('base64')}`
  }
  /**
   * A photo of the tab asked from afar (RR6, fio-spec 21): only a live tab is captured, one main has loaded and whose page did
   * not crash; any other is `not-shown` and nothing is loaded or woken for it. A hidden tab is `not-shown` too, and it is never
   * drawn for the photo: a capture in flight makes Electron report the page as visible (unless `stayHidden`), so a chat hidden
   * on the machine would mark messages read and show the person online at every renewal (Temper RR6, B-7). Only a tab the
   * machine already shows (or parks, at its full size) is captured, with a plain `capturePage`. The JPEG fits SHOT_LONG_SIDE_PX and the
   * first try of SHOT_TRIES within SHOT_MAX_BYTES; past the last try, `too-large`. Only the image leaves: never the page's
   * address, text or cookies, and the image never touches the disk nor the log.
   */
  const remoteShot = async (tabId: unknown, person: unknown): Promise<ShotOutcome> => {
    if (!isId(tabId)) return { ok: false, why: 'cannot' }
    // The person's own tab ("Você") needs the device's scope `peek:browser:person`; the owner is read here, now, never told by a renderer.
    if (!shotScopeAllowed(registry.get(tabId)?.ownerSlotId, person)) return { ok: false, why: 'no-scope' }
    const surface = registry.surface(tabId)
    const wc = surface?.webContents
    if (!surface || !wc || wc.isDestroyed() || wc.isCrashed()) return { ok: false, why: 'not-shown' }
    const win = main.window.current()
    const minimized = !!win && !win.isDestroyed() && win.isMinimized()
    if (!remoteShotAllowed(surface.state().visibility, minimized)) return { ok: false, why: 'not-shown' }
    const timeout = new Promise<undefined>(r => setTimeout(() => r(undefined), 3000))
    // `stayHidden`: a page its window does not show (covered, screen locked) must not be made visible by the capture (Temper RR7, N-1).
    const img = await Promise.race([wc.capturePage(undefined, { stayHidden: true }).catch(() => undefined), timeout])
    if (!img || img.isEmpty()) return { ok: false, why: 'not-shown' }
    const size = img.getSize()
    for (const t of SHOT_TRIES) {
      const fit = fitLong(size.width, size.height, t.long)
      const scaled = fit.width === size.width && fit.height === size.height ? img : img.resize({ width: fit.width, height: fit.height, quality: 'good' })
      const jpeg = scaled.toJPEG(t.quality)
      if (jpeg.length <= SHOT_MAX_BYTES) return { ok: true, jpeg: jpeg.toString('base64url') }
    }
    return { ok: false, why: 'too-large' }
  }
  const confirmUpload = async (req: { tabId: string; slotId: string; path: string; frameOrigin: string }): Promise<boolean> => {
    const wc = registry.webContents(req.tabId)
    let pageOrigin = ''
    try { pageOrigin = new URL(wc?.getURL() ?? '').origin } catch { /* no address */ }
    const image = await pagePicture(req.tabId)
    return uploads.request({ tabId: req.tabId, agent: main.agents.get(req.slotId)?.name || 'agente', path: req.path, frameOrigin: req.frameOrigin, pageOrigin, ...(image ? { image } : {}) })
  }
  const traceFile = testing ? process.env.TETHER_GATE_TRACE : undefined
  const trace = traceFile ? (line: string): void => { try { appendFileSync(traceFile, `${Date.now() % 1_000_000} ${line}
`) } catch { /* test trace only */ } } : undefined
  // E7: who has each tab. The shield is on while the agent has it, off when the person does (rules 10-11).
  const control = new ControlHub({
    ownerOf: tabId => registry.get(tabId)?.ownerSlotId,
    cleanHandoff: async tabId => {
      const removed = (await gateReady)?.cleanTab(tabId)
      await removed
      const surface = registry.surface(tabId)
      const wc = surface?.webContents
      if (!surface || !wc || wc.isDestroyed()) return
      const url = wc.getURL()
      // The service worker survives a reload (it is the origin's, not the document's): it goes first (rule 15).
      if (isWebUrl(url)) await wc.session.clearStorageData({ origin: new URL(url).origin, storages: ['serviceworkers'] })
      await reloadAndWait(wc, url => registry.grantLocal(tabId, url))
      await surface.reapplyEmulation().catch(() => {})
      log(`guia ${tabId}: entrega limpa`)
    },
    beforeGiveBack: async tabId => {
      const surface = registry.surface(tabId)
      const wc = surface?.webContents
      if (!surface || !wc || wc.isDestroyed()) return
      // Rule 16 (H1/M1): what the person left typed and did not send (a 2FA code, a card, a password), the agent would read.
      await reloadAndWait(wc, url => registry.grantLocal(tabId, url))
      await surface.reapplyEmulation().catch(() => {})
      log(`guia ${tabId}: recarregada ao devolver`)
    },
    log,
  })
  // E9: the agent's commands light the tab's dot; at most one event per tab every 400 ms (forgotten when the tab closes).
  const lastPulse = new Map<string, { at: number; kind: ActionKind }>()
  const shieldOf = (tabId: string): void => {
    void registry.surface(tabId)?.setInputShield(control.control(tabId) === 'agent').catch(() => {})
  }
  // E12: a pending help request also reaches the system tray (the same attention the terminals raise), until handed back.
  const notices = new Map<string, { resolve(): void; update(message: string): void }>()
  const syncNotice = (v: ControlView): void => {
    const have = notices.get(v.tabId)
    if (v.holder !== 'user' || (!v.ask && !v.askExpired)) { have?.resolve(); notices.delete(v.tabId); return }
    const info = registry.get(v.tabId)
    const message = helpLine(main.agents.get(info?.ownerSlotId ?? '')?.name || 'agente', hostOf(info?.url ?? ''), v.ask)
    if (have) have.update(message)
    else notices.set(v.tabId, main.notices.raise({ ...(info?.ownerSlotId ? { slotId: info.ownerSlotId } : {}), message }))
  }
  // F3: the page in her hands (dialogs, the file chooser, Ctrl+T/Ctrl+L) while she holds the tab. Test builds may stand in a
  // list of paths for the system's chooser (no window opens in a test).
  let chooserStub: string[] | undefined
  let chooserCalls = 0
  const personPage = new PersonPage({
    surface: tabId => registry.surface(tabId),
    control: tabId => control.control(tabId),
    ownTab: tabId => isPersonOwned(registry.get(tabId)?.ownerSlotId),
    ask: a => ipc.send('pageDialog', a),
    cancelled: id => ipc.send('pageDialogClosed', id),
    key: (tabId, key) => ipc.send('pageKey', tabId, key),
    chooseFiles: async properties => {
      chooserCalls++
      if (testing && chooserStub) return [...chooserStub]
      const r = await dialog.showOpenDialog({ properties })
      return r.canceled ? [] : r.filePaths
    },
    log,
  })
  // The leases of the agents' tabs (app/shared/resource-lease.ts): born with the tab (the person's have none), moved by every
  // command of the agent on the tab, looked at by ONE sweep timer below (the heap: only what is due costs).
  const leases = new LeaseClock<string>()
  /** A lease set (born, asked for, extended by the person): the pad's row hears its new shape (a use moves nothing here). */
  const putLease = (tabId: string, l: Lease): void => { leases.set(tabId, l); ipc.send('lease', tabId, leaseShow(l)) }
  const controlSubs: IDisposable[] = [
    registry.watch({
      added: info => {
        control.added(info.tabId, registry.opener(info.tabId), info.ownerSlotId); shieldOf(info.tabId); personPage.added(info.tabId)
        // A being has no tool to renew a lease with: its tab stays until it, or the person, closes the pane.
        if (!isPersonOwned(info.ownerSlotId) && !isBeingOwned(info.ownerSlotId)) putLease(info.tabId, newLease('tab', Date.now()))
      },
      closed: tabId => { leases.delete(tabId); personPage.closed(tabId); uploads.cancelTab(tabId, 'guia fechada'); control.closed(tabId); lastPulse.delete(tabId); notices.get(tabId)?.resolve(); notices.delete(tabId) },
    }),
    control.onChange(v => {
      if (v.control !== 'agent') uploads.cancelTab(v.tabId, v.control === 'paused' ? 'guia pausada' : 'a pessoa assumiu')
      // A fixed page size exists only while the agent tests a dimension (WebResize): the person taking the tab ends it.
      if (v.holder === 'user') { const s = registry.surface(v.tabId); if (s && !s.state().autoSize) s.setPageSize('auto').catch(() => {}) }
      personPage.controlChanged(v.tabId, v.control)
      shieldOf(v.tabId); syncNotice(v); ipc.send('control', v)
    }),
    downloads.onEvent(e => {
      gate?.download(e)
      if (e.state === 'completed') void downloads.list().then(l => ipc.send('downloads', l), () => {})
    }),
    main.agents.onDidExit(e => control.agentExited(e.slotId)),
    main.agents.onDidChange(a => ipc.send('agent', { slotId: a.slotId, name: a.name, alive: a.alive })),
    { dispose: () => { for (const n of notices.values()) n.resolve(); notices.clear() } },
  ]
  const pulse = (tabId: string, kind: ActionKind): void => {
    const now = Date.now()
    leases.touch(tabId, now)
    const last = lastPulse.get(tabId)
    // A new kind of action goes through at once (the pad says what the agent does now); the same one at most every 400 ms.
    if (last && last.kind === kind && now - last.at < 400) return
    lastPulse.set(tabId, { at: now, kind })
    ipc.send('activity', tabId, kind)
  }
  // What each agent's tool calls its tabs, kept with the tabs (the gate creates `<home>/browser` owner-only before serving).
  const agentTabs = new AgentTabs(join(main.home, 'browser', AGENT_TABS_FILE), log)
  const tabIdsOf = (ids: unknown): string[] => (Array.isArray(ids) ? ids.filter(isId).slice(0, 512) : [])
  /**
   * Tabs a give closed (her tab handed over, or the agent's new tab of a give that failed): they were not closed by anybody, so
   * the pane's close that follows does not put them in the closed history. Bounded: an id nobody closes again is let go.
   */
  const quietCloses = new Set<string>()
  const closeQuietly = (tabId: string): void => {
    quietCloses.add(tabId)
    if (quietCloses.size > 64) quietCloses.delete(quietCloses.values().next().value!)
    registry.close(tabId)
    control.closed(tabId)
  }
  /**
   * A tab born the agent's at `url`: loaded, its blank entry cleared (no way back), its shield up and checked (the surface is
   * shielded as it is added, asynchronously, so the caller waits here). Any failure closes the new tab and throws: no tab, no
   * give. `afterLoad` lets a give check that her tab is still there.
   */
  const bornForAgent = async (slotId: string, url: string, newTabId: string, title?: string, afterLoad?: () => void): Promise<void> => {
    try {
      await registry.create(slotId, url, { tabId: newTabId, ...(title ? { title } : {}), ticket: 'granted' })
      await registry.loaded(newTabId, GIVE_LOAD_MS)
      afterLoad?.()
      const wc = registry.webContents(newTabId)
      if (wc && !wc.isDestroyed()) wc.navigationHistory.clear()
      const surface = registry.surface(newTabId)
      if (!surface) throw new Error('a guia nova fechou')
      const shielded = control.control(newTabId) === 'agent'
      await surface.setInputShield(shielded)
      if (shielded && !surface.state().shield) throw new Error('o escudo da guia nova não subiu')
    } catch (e) {
      closeQuietly(newTabId)
      throw e
    }
  }
  // The closed history (closed-history.ts), next to the agents' tab ids; it expires by the shared retention
  // (`resources.retentionDays`) at open and on a coarse timer below.
  const closedReady = ClosedHistory.open({ file: join(main.home, 'browser', CLOSED_HISTORY_FILE), retentionMs: () => readRetentionMs(main.home, main.userDir), log })
  /** The pad's list changed: the closed entries and the counts again. */
  const tellClosed = (h: ClosedHistory): void => { ipc.send('closedHistory', h.closed()); ipc.send('resources', h.counts(registry.list().length)) }
  /** Per agent, the tab its WebDeleteTab is closing now (the close records it, then it goes to the reserve). */
  const deleting = new Set<string>()
  /**
   * A tab is closing on purpose: it enters the history before it goes (the live tab's address, else the pane's saved one for a
   * tab main never loaded). A tab that goes with the window, or is recreated after a crash, never passes here.
   */
  const recordClose = (tabId: string, by: ClosedBy, saved?: SavedTab, ownerNameWas?: string): void => {
    if (quietCloses.delete(tabId)) return
    const live = registry.get(tabId)
    const from = live ?? (saved && saved.tabId === tabId ? saved : undefined)
    if (!from) return
    const ownerName = main.agents.get(from.ownerSlotId)?.name || ownerNameWas || ''
    const entry = closedEntryOf({ tabId, ownerSlotId: from.ownerSlotId, ownerName, title: from.title, url: from.url, closedAt: Date.now(), by })
    if (!entry) return
    const toReserve = deleting.delete(tabId)
    void closedReady.then(h => {
      const recorded = h.record(entry)
      if (toReserve) h.delete(entry.id)
      if (recorded) tellClosed(h)
    })
  }
  // The history once open, for the gate's synchronous answers (before it opens an agent has no closed tab to see).
  let closedNow: ClosedHistory | undefined
  void closedReady.then(h => { closedNow = h })
  /** The agent's lifecycle of its tabs, asked by its tools through the gate (gate.ts GateResources, agent-resources.ts). */
  const gateResources: GateResources = {
    closed: slotId => (closedNow?.closedOf(slotId) ?? []).map(c => ({ id: c.id, title: c.title, url: c.url, closedAt: c.closedAt, by: c.by })),
    deleteTab: (slotId, handle) => {
      const tabId = agentTabs.tabOf(slotId, handle)
      const tab = tabId ? registry.get(tabId) : undefined
      if (!tabId || !tab || tab.ownerSlotId !== slotId) return { ok: false, why: handle ? `you have no open tab "${handle}" (WebTabs lists them)` : 'you have no active tab' }
      if (control.view(tabId).holder === 'user') return { ok: false, why: 'the person has this tab now: it stays with her' }
      deleting.add(tabId)
      recordClose(tabId, 'agent')
      deleting.delete(tabId)
      agentTabs.forget(tabId); registry.close(tabId); control.closed(tabId)
      return { ok: true, tabId }
    },
    deleteClosed: (slotId, id) => {
      if (!closedNow?.delete(id, slotId)) return false
      tellClosed(closedNow)
      return true
    },
    lease: (slotId, handle, minutes, reason) => {
      const tabId = agentTabs.tabOf(slotId, handle)
      const tab = tabId ? registry.get(tabId) : undefined
      const cur = tabId ? leases.get(tabId) : undefined
      if (!tabId || !tab || tab.ownerSlotId !== slotId || !cur) return { ok: false, why: handle ? `you have no open tab "${handle}" (WebTabs lists them)` : 'you have no active tab' }
      const a = askLease(cur, minutes * 60_000, reason, Date.now())
      if (!a.ok) return a
      putLease(tabId, a.lease)
      log(`prazo da guia ${tabId}: ${minutes} min (${a.lease.renewals.length}ª vez)`)
      return { ok: true, tab: agentTabs.view(slotId)?.handles[tabId] ?? tabId, until: new Date(a.lease.until!).toISOString(), reason: a.lease.reason!, renewals: a.lease.renewals.length }
    },
    resize: async (slotId, size) => {
      const tabId = agentTabs.tabOf(slotId, undefined)
      const tab = tabId ? registry.get(tabId) : undefined
      const surface = tabId ? registry.surface(tabId) : undefined
      if (!tabId || !tab || tab.ownerSlotId !== slotId || !surface) return { ok: false, why: 'you have no active tab' }
      if (control.view(tabId).holder === 'user') return { ok: false, why: 'the person has this tab now: its page follows the tab she sees' }
      const st = await surface.setPageSize(size)
      const measured = await registry.webContents(tabId)?.executeJavaScript('[innerWidth, innerHeight]', true).catch(() => undefined) as number[] | undefined
      const [width, height] = measured ?? [st.pageSize?.width ?? 0, st.pageSize?.height ?? 0]
      return { ok: true, mode: st.autoSize ? 'auto' : 'fixed', width: width!, height: height! }
    },
  }
  // Expiry at start (in open) and then on a coarse timer: the queue costs nothing while nothing is due.
  const purgeTimer = setInterval(() => { void closedReady.then(h => { if (h.purge()) tellClosed(h) }) }, PURGE_EVERY_MS)
  purgeTimer.unref?.()
  // The leases' one sweep: a nudge goes to the owner agent's notices (its next step reads it; never the person); a lease that ran
  // out closes the tab ("prazo vencido"), unless the person holds it now (it stays with her, on a fresh lease).
  const leaseTimer = setInterval(() => {
    const now = Date.now()
    const due = leases.sweep(now)
    for (const n of due.nudge) {
      const tab = registry.get(n.key)
      if (!tab || isPersonOwned(tab.ownerSlotId)) continue
      const handle = agentTabs.view(tab.ownerSlotId)?.handles[n.key]
      appendFile(slotNoticesPath(main.home, tab.ownerSlotId), noticeLine(nudgeText(`a sua guia ${handle ?? ''} (${tab.title || 'sem título'})`.replace('  ', ' '), n.deadline, `WebLease com tab${handle ? ` "${handle}"` : ''}, minutes e reason`))).catch(e => log(`aviso de prazo não gravado (${(e as Error).message})`))
    }
    for (const x of due.expire) {
      const tab = registry.get(x.key)
      if (!tab || isPersonOwned(tab.ownerSlotId)) continue
      if (control.view(x.key).holder === 'user') { putLease(x.key, newLease('tab', now)); continue }
      recordClose(x.key, 'expired'); agentTabs.forget(x.key); registry.close(x.key); control.closed(x.key)
      log(`guia ${x.key} fechada: prazo vencido`)
    }
  }, LEASE_SWEEP_MS)
  leaseTimer.unref?.()
  // The gate's way to the tabs: the registry, with the agent's own close (WebCloseTab) entering the history first.
  const gateTabs: GateTabs = {
    list: () => registry.list(),
    surface: tabId => registry.surface(tabId),
    opener: tabId => registry.opener(tabId),
    create: (owner, url, opts) => registry.create(owner, url, opts),
    close: tabId => { recordClose(tabId, 'agent'); registry.close(tabId) },
    requestLocalNetwork: (tabId, owner, url) => registry.requestLocalNetwork(tabId, owner, url),
    requestLocalNetworkNoTab: (key, owner, url) => registry.requestLocalNetworkNoTab(key, owner, url),
    cancelQuestions: key => registry.cancelQuestions(key),
    grantLocal: (tabId, url) => registry.grantLocal(tabId, url),
    fileAddress: (tabId, url) => registry.fileAddress(tabId, url),
    fileView: tabId => registry.fileView(tabId),
    watch: w => registry.watch(w),
  }
  const gateReady = startGate({ home: main.home, tabs: gateTabs, control, confirmUpload, agentTabs, activity: pulse, log, resources: gateResources, ...(trace ? { trace } : {}) }).then(g => {
    if (gateDisposed) g.dispose()
    else gate = g
    return g
  }, e => { log(`porteiro não abriu (${(e as Error).message})`); return undefined })
  // The debug mode (debug-file.ts): <home>/browser/debug.json follows the settings live, from this start on.
  const debugWriter = createDebugWriter({ home: main.home, settings: main.settings, log })
  void debugWriter.sync()
  // An agent that exits keeps its tabs: only its open help requests are dismissed; the interface marks them "encerrado".
  const subs: IDisposable[] = [
    // The slot was removed for good: its tabs go with it, except those with the person (agent-end.ts).
    closeTabsOnAgentRemoved(main.agents, {
      list: () => registry.list(),
      controlOf: tabId => { const v = control.view(tabId); return { holder: v.holder, asking: !!v.ask } },
      close: (tabId, removal) => { recordClose(tabId, 'ended', undefined, removal.name); agentTabs.forget(tabId); registry.close(tabId); control.closed(tabId) },
    }),
    ipc.handle('list', () => registry.list()),
    ipc.handle('pageState', tabId => (typeof tabId === 'string' ? registry.pageState(tabId) ?? null : null)),
    ipc.handle('openFile', async (owner, newTabId, path, reach) => {
      if (typeof owner !== 'string' || !isBeingOwned(owner) || !isId(newTabId) || registry.get(newTabId)) return 'failed'
      if (typeof path !== 'string' || !isShown(path)) return 'not-shown'
      if (registry.countOf(owner) >= TABS_PER_OWNER) return 'full'
      const url = addressAsked(path, reach)
      if (url === undefined) return 'no-file'
      try { await registry.create(owner, url, { tabId: newTabId, permit: reach }) } catch (e) {
        if (e instanceof BeingFileRefused) return 'no-file'
        log(`guia de arquivo de um ser não abriu (${(e as Error).message})`)
        return 'failed'
      }
      log(`guia ${newTabId}: arquivo aberto por ${owner}`)
      return 'ok'
    }),
    ipc.handle('get', tabId => (typeof tabId === 'string' ? registry.get(tabId) ?? null : null)),
    ipc.handle('restore', async raw => {
      const saved = savedTabOf(raw)
      return saved ? (await registry.restore(saved)) ?? null : null
    }),
    // The person closed the tab: what the agent's tool knew it by goes with it (a tab that merely went away with the window keeps it).
    ipc.handle('close', (tabId, by, saved) => {
      if (typeof tabId !== 'string') return
      recordClose(tabId, by === 'cleanup' ? 'cleanup' : 'user', savedTabOf(saved))
      agentTabs.forget(tabId); registry.close(tabId); control.closed(tabId)
    }),
    ipc.handle('closedList', async () => (await closedReady).closed()),
    ipc.handle('leases', () => [...registry.list()].flatMap(t => { const l = leases.get(t.tabId); return l ? [[t.tabId, leaseShow(l)] as [string, ReturnType<typeof leaseShow>]] : [] })),
    // The person extends an agent's tab lease or leaves it with no deadline (the pad's row "⋯"): no ceiling binds her.
    ipc.handle('setLease', (tabId, op) => {
      const cur = typeof tabId === 'string' ? leases.get(tabId) : undefined
      if (!cur || (op !== 'extend' && op !== 'none')) return false
      putLease(tabId as string, personLease(cur, op, Date.now()))
      log(`prazo da guia ${tabId}: ${op === 'none' ? 'sem prazo' : 'prorrogado'} pela pessoa`)
      return true
    }),
    ipc.handle('reservedList', async () => (await closedReady).reserved()),
    ipc.handle('resourceCounts', async () => (await closedReady).counts(registry.list().length)),
    ipc.handle('restoreReserved', async id => {
      const h = await closedReady
      const ok = typeof id === 'string' && h.restore(id)
      if (ok) tellClosed(h)
      return ok
    }),
    ipc.handle('releaseClosed', async (slotId, ids) => {
      const h = await closedReady
      const n = typeof slotId === 'string' && Array.isArray(ids) ? h.release(ids.filter((x): x is string => typeof x === 'string'), slotId) : 0
      if (n) tellClosed(h)
      return n
    }),
    ipc.handle('releaseAllClosed', async () => {
      const h = await closedReady
      const n = h.releaseAll()
      if (n) tellClosed(h)
      return n
    }),
    ipc.handle('emptyReserved', async ids => {
      const h = await closedReady
      const n = h.emptyReserved(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : undefined)
      if (n) tellClosed(h)
      return n
    }),
    // "Reabrir": a new tab with the address, under the same owner (a tab always has one), held by the person: she asked for it,
    // whether the agent is alive or not; she hands it to a live agent with "Devolver". Her click is the consent a local address needs.
    ipc.handle('reopenClosed', async id => {
      const closedTabs = await closedReady
      const entry = typeof id === 'string' ? closedTabs.get(id) : undefined
      if (!entry) return null
      const info = await registry.create(entry.ownerSlotId, entry.url, { ...(entry.title ? { title: entry.title } : {}), ticket: 'granted' })
        .catch(e => { log(`guia fechada não reaberta (${(e as Error).message})`); return undefined })
      if (!info) return null
      control.take(info.tabId)
      closedTabs.remove(entry.id)
      tellClosed(closedTabs)
      return info
    }),
    ipc.handle('reopen', async tabId => (isId(tabId) ? (await registry.reopen(tabId).catch(e => { log(`guia ${tabId}: não reabriu (${(e as Error).message})`); return undefined })) ?? null : null)),
    ipc.handle('agents', () => main.agents.list().map(a => ({ slotId: a.slotId, name: a.name, alive: a.alive }))),
    ipc.handle('logoutAll', async () => {
      const ses = await session
      await ses.session.clearStorageData()
      await ses.session.clearAuthCache()
      ses.flush()
      const open = registry.list()
      await Promise.all(open.map(async t => {
        const wc = registry.webContents(t.tabId)
        if (!wc || wc.isDestroyed()) return
        await reloadAndWait(wc, url => registry.grantLocal(t.tabId, url))
        await registry.surface(t.tabId)?.reapplyEmulation().catch(() => {})
      }))
      log(`sair de todas as contas: cookies e armazenamento limpos, ${open.length} ${open.length === 1 ? 'guia recarregada' : 'guias recarregadas'}`)
    }),
    ipc.handle('status', async () => ({ persistentLogins: (await session).persistentLogins })),
    ipc.handle('localNetworkOpen', () => localGate.open()),
    ipc.handle('localNetworkAnswer', (id, choice) => { if (typeof id === 'string') localGate.answer(id, choice) }),
    ipc.handle('fileFolderOpen', () => folderGate.open()),
    ipc.handle('fileFolderAnswer', (id, choice) => { if (typeof id === 'string') folderGate.answer(id, choice) }),
    ipc.handle('controls', () => control.views()),
    ipc.handle('downloads', () => downloads.list()),
    // Opens the system's file browser on the file (selected), never the file itself.
    ipc.handle('showDownload', async (slotId, name) => {
      const path = typeof slotId === 'string' && typeof name === 'string' ? await downloads.pathOf(slotId, name) : undefined
      if (!path) return
      if (testing) shownInFolder.push(path)
      else shell.showItemInFolder(path)
    }),
    ipc.handle('uploadOpen', () => uploads.open()),
    ipc.handle('uploadAnswer', (id, choice) => { if (typeof id === 'string') uploads.answer(id, choice) }),
    ipc.handle('shot', (tabId, person) => remoteShot(tabId, person)),
    ipc.handle('pageDialogOpen', () => personPage.open()),
    ipc.handle('pageDialogAnswer', (id, accept, text) => personPage.answer(id, accept, text)),
    ipc.handle('take', tabId => { if (typeof tabId === 'string' && registry.get(tabId)) control.take(tabId) }),
    ipc.handle('giveBack', async (tabId, note) => { if (typeof tabId === 'string' && registry.get(tabId)) await control.giveBack(tabId, note) }),
    ipc.handle('decline', async (tabId, note) => { if (typeof tabId === 'string' && registry.get(tabId)) await control.decline(tabId, note) }),
    ipc.handle('cleanReload', async tabId => { if (typeof tabId === 'string' && registry.get(tabId)) await control.cleanReload(tabId) }),
    ipc.handle('back', tabId => { if (typeof tabId === 'string' && control.control(tabId) === 'user') void registry.navigate(tabId, 'back') }),
    ipc.handle('forward', tabId => { if (typeof tabId === 'string' && control.control(tabId) === 'user') void registry.navigate(tabId, 'forward') }),
    ipc.handle('reload', tabId => { if (typeof tabId === 'string' && control.control(tabId) === 'user') void registry.navigate(tabId, 'reload') }),
    // The person's own tab: her gesture (palette, the pad's "+", Ctrl+T) is the consent a local address needs, as on "Reabrir".
    ipc.handle('openForPerson', async (url, tabId) => {
      // No address arrives as undefined here, or as null across the browser process's wire: the blank page.
      const target = url === undefined || url === null || url === '' ? 'about:blank' : typedUrl(url)
      if (!target) return null
      // A name given by the interface (a tab drawn on another desk) skips the registry's own ceiling: it is checked here.
      const named = tabId === undefined || tabId === null ? undefined : tabId
      if (named !== undefined && (!isId(named) || registry.get(named) || !personTabRoom(registry.countOf(PERSON_OWNER)))) return null
      return registry.create(PERSON_OWNER, target, { ticket: 'granted', ...(named ? { tabId: named } : {}) }).catch(e => { log(`guia da pessoa não abriu (${(e as Error).message})`); return null })
    }),
    // A tab born an agent's, on the blank page: same rules as the new tab of a give (loaded, history cleared, shield up and checked);
    // failing at any point closes what opened.
    ipc.handle('openForAgent', async (slotId, newTabId) => {
      if (typeof slotId !== 'string') return 'no-agent'
      const verdict = bornForAgentVerdict(slotId, main.agents.get(slotId), registry.countOf(slotId))
      if (verdict !== 'ok') return verdict
      if (!isId(newTabId) || registry.get(newTabId)) return 'failed'
      try { await bornForAgent(slotId, 'about:blank', newTabId) } catch (e) { log(`guia do agente ${slotId} não abriu (${(e as Error).message})`); return 'failed' }
      return 'ok'
    }),
    // The address she typed: only on a tab she holds (hers, or an agent's she took); the address is checked in the registry.
    ipc.handle('go', async (tabId, raw) => {
      const outcome = typeof tabId !== 'string' || !registry.get(tabId) ? 'no-tab' : control.control(tabId) !== 'user' ? 'not-held' : await registry.go(tabId, raw)
      // Never the address: only how it ended, so a typed path that opened nothing leaves a trace in the app's log.
      if (outcome !== 'ok') log(`endereço digitado não abriu (${outcome})`)
      return outcome
    }),
    // "Entregar a um agente…" (her gesture, confirmed in the interface): checked, her tab leaves her hands (shield on, her dialog
    // dismissed), and the agent gets a NEW tab (`newTabId`, named by the interface so it draws the pane where hers is) at the
    // same address, a fresh page: nothing of hers per tab (sessionStorage, window.name, history and its state, what she typed)
    // exists there. Her tab closes only once the new one has loaded; anything failing first (the tab not created, the page not
    // loading, the time) closes the new tab and leaves hers with her. Her click is the consent a local address needs.
    ipc.handle('give', async (tabId, slotId, newTabId) => {
      if (typeof tabId !== 'string' || typeof slotId !== 'string') return 'no-tab'
      const verdict = giveVerdict(registry.get(tabId), slotId, main.agents.get(slotId), registry.countOf(slotId))
      if (verdict !== 'ok') return verdict
      if (!isId(newTabId) || registry.get(newTabId)) return 'failed'
      if (control.view(tabId).why !== 'own') return 'not-hers'
      const handOver = async (): Promise<void> => {
        const from = registry.get(tabId)
        if (!from) throw new Error('a guia dela fechou')
        await bornForAgent(slotId, isNavigable(from.url) ? from.url : 'about:blank', newTabId, from.title, () => { if (!registry.get(tabId)) throw new Error('a guia dela fechou') })
      }
      if (!await control.give(tabId, handOver)) return 'failed'
      closeQuietly(tabId)
      log(`guia ${tabId} entregue a ${slotId} (guia nova ${newTabId})`)
      return 'ok'
    }),
    // E12: a tab restored from layout.json and not loaded yet has no entry in the registry; pausing it keeps the state in the hub,
    // and the tab is born paused when the person shows it.
    ipc.handle('pause', tabId => { if (isId(tabId)) control.pause(tabId) }),
    ipc.handle('resume', tabId => { if (isId(tabId)) control.resume(tabId) }),
    ipc.handle('pauseTabs', ids => control.pauseMany(tabIdsOf(ids))),
    ipc.handle('resumeTabs', ids => control.resumeMany(tabIdsOf(ids))),
    ...controlSubs,
    ...DEBUG_KEYS.map(k => main.settings.onChange(k, () => { void debugWriter.sync() })),
    { dispose: () => { clearInterval(purgeTimer); clearInterval(leaseTimer); gateDisposed = true; gate?.dispose(); personPage.dispose(); uploads.dispose(); downloads.dispose(); control.dispose(); localGate.dispose(); folderGate.dispose(); registry.dispose(); files.dispose(); made?.dispose() } },
  ]
  if (typeof __TETHER_TEST_EXTENSIONS__ !== 'undefined' && __TETHER_TEST_EXTENSIONS__) {
    const g = globalThis as { __browserTabs?: unknown }
    g.__browserTabs = {
      registry,
      session: () => session,
      /** The file tabs' folders: how many, their ids, what their sessions refused and what reached the closed proxy. */
      files: () => ({ size: files.size, ids: files.ids(), blocked: files.blocked, sinkConnections: files.sinkConnections }),
      /** The agents' folder questions waiting for the person, and her answer given from the test (as the dialog would). */
      folderAsks: () => folderGate.open(),
      answerFolder: (id: string, choice: string) => folderGate.answer(id, choice),
      /** The gatekeeper (E5): its port, instance and live connections. */
      gate: async () => { const g = await gateReady; return g ? { port: g.port, instance: g.instance, connections: g.connections() } : null },
      // Stands in for the gatekeeper: the first address gets a ticket unless `ticket` is false.
      create: (owner: string, url: string, ticket = true) => registry.create(owner, url, { ticket }),
      allowOnce: (tabId: string, url: string) => registry.allowOnce(tabId, url),
      requestLocalNetwork: (tabId: string, owner: string, url: string) => registry.requestLocalNetwork(tabId, owner, url),
      /** Crash probes: the tab's renderer killed, or its main thread hung for `ms`. */
      crashRenderer: (tabId: string) => { registry.webContents(tabId)?.forcefullyCrashRenderer() },
      hangRenderer: (tabId: string, ms: number) => { void registry.webContents(tabId)?.executeJavaScript(`{ const t = Date.now() + ${Number(ms) || 0}; while (Date.now() < t) {} }`).catch(() => {}) },
      /** Names the proxy resolves from this map instead of the system (no lookup leaves the machine); unknown names fail. */
      setTestHosts: async (hosts: Record<string, string[]>) => (await session).egress.setTestResolver(async host => {
        if (Object.hasOwn(hosts, host)) return hosts[host]!
        if (host === 'localhost') return ['::1', '127.0.0.1']
        throw new Error('unknown test host')
      }),
      egressBlocked: async () => (await session).egress.blockedCount(),
      setLocalNetwork: (value: string) => main.settings.set('localNetwork', value),
      setPublicStandIns: async (hosts: string[]) => (await session).net.setPublicStandIns(hosts),
      blocked: (testBlocked = []),
      /** A browser-started navigation of the tab (what the gatekeeper does): '' when it loaded, else Chromium's error. */
      load: (tabId: string, url: string) => registry.webContents(tabId)?.loadURL(url).then(() => '', (e: Error) => e.message),
      /** The same through CDP `Page.navigate` on the surface's debugger (the gatekeeper's path). */
      cdpNavigate: async (tabId: string, url: string) => {
        const surface = registry.surface(tabId)
        if (!surface) return 'no tab'
        return ((await surface.debugger.send('Page.navigate', { url })) as { errorText?: string }).errorText ?? ''
      },
      eval: (tabId: string, code: string) => registry.webContents(tabId)?.executeJavaScript(code, true),
      /** A photo from afar as the app's main process answers it (the scope decision is here), for a device with or without `person`. */
      remoteShot,
      /** E7: who has each tab, and the person's actions. */
      control,
      /** E13: where the downloads land, and what "Mostrar na pasta" would have shown. */
      downloadsDir: () => join(main.home, 'browser', 'downloads'),
      /** N7: the folder that stands in for the system's Downloads (her own tabs' downloads). */
      personDownloadsDir: () => personDownloads,
      shownInFolder,
      openUploads: () => uploads.open().map(a => ({ ...a, image: a.image ? a.image.slice(0, 32) : undefined })),
      shield: (tabId: string) => registry.surface(tabId)?.state().shield,
      /** F3: the paths the tether's chooser answers instead of the system's (null: the system's again), and how often it opened. */
      setChooser: (paths: string[] | null) => { chooserStub = paths ?? undefined },
      chooserCalls: () => chooserCalls,
      /** F3: the dialogs her bands show, and the page's background throttling. */
      pageDialogs: () => personPage.open(),
      throttling: (tabId: string) => registry.webContents(tabId)?.getBackgroundThrottling(),
      /** F3: a Ctrl+<key> typed with the keyboard in the tab's page (the page has the focus). */
      ctrlKey: (tabId: string, key: string) => {
        const wc = registry.webContents(tabId)
        if (!wc) return
        wc.focus()
        wc.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers: ['control'] })
        wc.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers: ['control'] })
      },
      /** The person's typing on the tab's page (what reaches the page when she holds it). */
      type: (tabId: string, text: string) => {
        const wc = registry.webContents(tabId)
        if (!wc) return
        wc.focus()
        for (const ch of text) wc.sendInputEvent({ type: 'char', keyCode: ch })
      },
    }
    // The E2E runs its functions against these hooks through `__browserRun` wherever the browser lives (here, or its process).
    const run = globalThis as { __browserRun?: unknown }
    const evalHook = globalThis as { __browserEval?: unknown }
    if (!process.env.TETHER_BROWSER_PIPE) {
      run.__browserRun = async (src: string, arg: unknown) => (new Function('t', 'a', `return (${src})(t, a)`))(g.__browserTabs, arg)
      evalHook.__browserEval = async (src: string, arg: unknown) => (new Function('a', `return (${src})(undefined, a)`))(arg)
    }
    subs.push({ dispose: () => { delete g.__browserTabs; if (!process.env.TETHER_BROWSER_PIPE) { delete run.__browserRun; delete evalHook.__browserEval } } })
  }
  return subs
}
