// The tab registry (Tether Browser E2, design §2.1, §4.1, §5.2): each tab is a core surface (main.surfaces, a WebContentsView
// whose page follows the tab as a browser window's does: 1280×800 until first seen, then the tab's size, kept while out of
// sight; born hidden) in the tabs' partition, owned by one agent (its daemon slot id). The registry creates, closes
// and lists tabs and tells the renderer what changes (title, address, loading, closed). The page is held in:
//   - a popup never opens a window: a web address becomes a new tab of the same owner, anything else is denied;
//   - `<webview>` is never attached; a navigation to a scheme other than http(s) (or the blank page) is refused;
//   - addresses never go to the log;
//   - E3: the network filter (net-filter.ts) refuses the local network to a public origin. A tab created with `ticket` (the
//     gatekeeper's request, a restored tab the person showed) gets one ticket for its first address; `allowOnce` gives one
//     for a later navigation. A popup gets a ticket only when the frame that opened it and its page are both local (the
//     package's origin gate reads the opener's `Referer` the same way; no referrer, no ticket). Each refusal is a `blocked`
//     event with the reason and the destination's origin.
//   - E4: an agent's request for a LOCAL address (`requestLocalNetwork`, `allowOnce`, `create` with `ticket: true`) goes to the
//     local-network question (local-network.ts) before any ticket; the tab's first load waits for the answer (refused, it
//     loads without a ticket and the filter shows the block). A restored tab the person showed and a popup between local pages
//     get their ticket without asking (`ticket: 'granted'`): neither is the agent's request. A closed tab's questions are
//     withdrawn.
//   - E6: no native surface opens from the page (design §3.1): JavaScript dialogs wait for CDP (`-run-dialog` replaced; internal
//     Electron API, so a tab refuses to open on an Electron major it was not proven on), HTTP authentication is cancelled, no
//     client certificate is chosen, `beforeunload` is accepted, the native file chooser is intercepted on the core's own
//     debugger session (an upload goes through the tether's consent, E13), `window.print` does nothing. The tab's first load
//     waits until the chooser and print are held; failing that, the tab is not created. While the person holds the tab, the
//     tether answers dialogs and the chooser itself over the same root session (person-page.ts), still with no native box.
//   - E7c (H3): a page opens at most POPUPS_PER_WINDOW popups per POPUP_WINDOW_MS and an owner has at most TABS_PER_OWNER tabs;
//     past either, the popup is refused, one log line per burst, and the tab carries the count (its seal).
// When an agent exits its tabs stay (the "encerrado" chip is the interface's); nothing here destroys them.
import { randomUUID } from 'node:crypto'
import type { Event as ElectronEvent, WebContents } from 'electron'
import type { Surface, TetherMain } from '../../app/main/ext-api.ts'
import { type IDisposable, toDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { AgentInfo } from '../../app/main/agents.ts'
import type { LocalNetworkGate, LocalNetworkRequest } from './local-network.ts'
import type { FileFolderGate } from './file-folder.ts'
import { FILE_FOLDER_DENIED, FILE_FOLDER_REFUSED, FILE_NOT_A_PAGE, FILE_NOT_FOUND, fileRefusalText } from './file-folder-rules.ts'
import type { BlockedRequest } from './net-filter.ts'
import type { TabSession } from './session.ts'
import { scrubLogLine } from './log-scrub.ts'
import { throttlesInBackground } from './page-rules.ts'
import { PERSON_NAME } from './rules.ts'
import {
  cleanTitle, isBeingOwned, faviconPlan, FAVICON_MAX, filePathOfUrl, fileUrlOf, isFileUrl, isId, isNavigable, isPagePath, isPersonOwned, isTabUrl, isWebUrl, makeTab, POPUP_WINDOW_MS, POPUPS_PER_WINDOW, popupVerdict, type SavedFolder, type SavedTab,
  storableUrl, type Tab, type TabCrash, type TabInfo, type TabKind, type TabProblem, TABS_PER_OWNER, typedAddress,
} from './tab-rules.ts'
import type { GoOutcome } from './ipc.ts'
import { nameRefusal, pathsOf } from '../../app/main/local-page/path-rules.ts'
import { Refused, type Refusal } from '../../app/main/local-page/refusal.ts'
import type { FileFolder, FileSessions } from './file-session.ts'
import { BeingFileRefused, type FilePermit, openForBeing } from './being-files.ts'
import { LoadWatch, type PageState, pageStateOf } from './page-state.ts'
import { failedProblem, fileNavigation, filePopup, folderProblem, ownerKeyOf, pageProblem } from './file-rules.ts'

/** The page's size before the tab is first on screen (afterwards the visible tab defines it: SurfaceOptions.autoSize). */
export const PAGE_SIZE = { width: 1280, height: 800 } as const

/** The hang watchdog: how often a tab's page is asked, how long it may take to answer, and the isolated world it runs in. */
const HANG_PING_MS = 5_000
const HANG_MS = 15_000
const WATCHDOG_WORLD = 1_009_002

/**
 * The Electron major the dialog replacement was proven on (test/e2e/app.browser-gate.test.ts: a dialog stays open, with no native
 * box, until `Page.handleJavaScriptDialog`). Another major: tabs refuse to open until the test passes there and this moves.
 */
export const DIALOGS_PROVEN_ELECTRON_MAJOR = 45

/** True when `version` (process.versions.electron) is the major the dialog replacement was proven on. */
export function dialogsProven(version: string | undefined): boolean {
  return Number.parseInt(version ?? '', 10) === DIALOGS_PROVEN_ELECTRON_MAJOR
}

/**
 * `window.print` does nothing (Electron would open the system's print box): every new document of the tab's own process,
 * frames included, and the current one. Not configurable, so the page cannot put the original back.
 */
const NO_PRINT = `(() => { try { Object.defineProperty(window, 'print', { value: function print() {}, writable: false, configurable: false }) } catch {} })()`

interface Entry {
  tab: Tab; surface: Surface; loading: boolean; favicon?: string; cookies: number
  /** H3: the times of the page's last popups, how many were refused, and when the last refusal was logged. */
  popups: number[]; popupsRefused: number; popupLoggedAt: number
  /** The page's renderer went away or stopped answering: the pane shows the crash state until `reopen`. */
  crashed?: TabCrash
  /** A web tab (the tabs' session) or a file tab (its folder's session, file-session.ts). */
  kind: TabKind
  file?: FileState
  load: LoadWatch
  /** A being's tab that came back and found nothing: what it was born with. */
  lost?: SavedFolder
  /** A file tab with no page to show, and why (the pane says it). */
  problem?: TabProblem
}

/** What a file tab holds: its folder (none when it shows a problem) and its main-frame load under way. */
interface FileState {
  folder: FileFolder | undefined
  loading: { url: string; refusal: Refusal | undefined }
}

/** Where a new tab's page lives: its partition, the address the tab keeps, and for a file tab its folder and first address. */
interface Place {
  partition: string
  url: string
  folder?: FileFolder
  address?: string
  problem?: TabProblem
}

/** Where the handler cuts the address of a refusal (local-page/handler.ts). */
const MAX_REPORTED_URL = 300

const withoutHash = (url: string): string => url.split('#', 1)[0]!

/** A request of a tab refused by the network filter: never the full address, only the destination's origin. */
export interface TabBlocked {
  tabId: string
  reason: BlockedRequest['reason']
  resourceType: string
  destination: string
}

/** Who follows the tabs besides the renderer (the gatekeeper): a tab added (its surface exists) and a tab closed. */
export interface TabWatcher {
  added(info: TabInfo): void
  closed(tabId: string): void
}

export interface TabEvents {
  changed(info: TabInfo): void
  closed(tabId: string): void
  blocked?(event: TabBlocked): void
}

/** How the local network is asked: the gate, and who an owner slot id is (its name and profile). */
export interface TabLocalNetwork {
  gate: LocalNetworkGate
  /** The agents' folder question (file-folder.ts); absent: an agent's file page is refused. */
  folders?: FileFolderGate
  agent(slotId: string): AgentInfo | undefined
}

/**
 * Why an agent's file tab was not created: the code the agent reads first (file-folder-rules.ts), and nothing was left open.
 * The gate answers it as the refusal's text.
 */
export class FileOpenRefused extends Error {
  readonly code: string
  constructor(code: string, detail: string) {
    super(fileRefusalText(code, detail))
    this.name = 'FileOpenRefused'
    this.code = code
  }
}

/** A first address's ticket: `true` is the agent's request (asked when local), `'granted'` needs no question. */
export type FirstTicket = boolean | 'granted'

const POPUP_DISPOSITIONS = new Set(['default', 'foreground-tab', 'background-tab', 'new-window'])

/** What the navigation guard of a file tab needs of its page: a WebContents (a stand-in in the unit tests). */
export interface FileNavigationPage {
  on(event: string, listener: (...args: any[]) => void): unknown
  off(event: string, listener: (...args: any[]) => void): unknown
  isDestroyed(): boolean
  loadURL(url: string): Promise<void>
  navigationHistory: {
    getActiveIndex(): number
    length(): number
    getEntryAtIndex(index: number): { url: string } | null | undefined
    goToIndex(index: number): void
    removeEntryAtIndex(index: number): boolean
  }
}

/**
 * A page that leaves on load: an escape within `FILE_LOOP_MS` of the guard's own take-back is one more of a loop; after
 * `FILE_LOOPS_MAX` of them in a row the guard leaves the tab where it is. Escapes further apart (clicks, a timer) are taken back
 * every time.
 */
export const FILE_LOOPS_MAX = 3
export const FILE_LOOP_MS = 1_000

/**
 * A file tab's page never leaves its folder (the owner's rule, with no exception: a file page never has internet, not even with the
 * person's press). A main-frame navigation to anywhere else (the web, another folder, any other scheme), whoever started it (a
 * link, `location.href`, a form, a meta refresh, the agent's CDP click), ends with the tab back on its folder's page and no trace
 * of the escape in its history. No input counts as a press here, so no web tab is ever opened from a file tab.
 *
 * How (F2a of the Temper report, proven in the real app): the folder's answers carry `Connection-Allowlist: (response-origin)`, and
 * Chromium fails a top navigation out of such a page with ERR_NETWORK_ACCESS_REVOKED (-33) before any navigation throttle, so
 * `will-navigate` never comes for it and no request is made. Nothing in main can cancel it first: `stop()` inside
 * `did-start-navigation` (or in a microtask) crashes the browser process, and a later `stop()` does not keep the error page from
 * committing. So the guard takes it back once it failed: on the main frame's `did-fail-load` (or a `did-navigate`) outside the
 * folder it goes to the last entry of the folder (or loads the last page of the folder when the escape replaced it) and removes the
 * escape's entry. The page reloads; that is accepted. A page that leaves again right on every load is taken back `FILE_LOOPS_MAX`
 * times in a row; past that the tab stays on the error page (still offline) and `gaveUp` says so.
 * `will-navigate` and `will-redirect` stay as the guard for a navigation the header does not fail.
 */
export function guardFileNavigation(page: FileNavigationPage, folderId: string | undefined,
  refused: (url: string) => void, gaveUp: () => void = () => {}, now: () => number = Date.now): () => void {
  const outside = (url: string): boolean => folderId === undefined || fileNavigation(url, folderId) !== 'stay'
  const history = page.navigationHistory
  let lastGood: string | undefined
  let backAt = -Infinity
  let loops = 0
  let busy = false
  const takeBack = (url: string): void => {
    refused(url)
    if (busy || folderId === undefined) return
    loops = now() - backAt < FILE_LOOP_MS ? loops + 1 : 0
    if (loops >= FILE_LOOPS_MAX) { gaveUp(); return }
    busy = true
    // After the event: the error entry is in place, and the history is not touched from inside Chromium's own callback.
    setImmediate(() => {
      busy = false
      if (page.isDestroyed()) return
      const bad = history.getActiveIndex()
      const badUrl = history.getEntryAtIndex(bad)?.url
      if (badUrl === undefined || !outside(badUrl)) return
      let back = -1
      for (let i = bad - 1; i >= 0; i--) { const u = history.getEntryAtIndex(i)?.url; if (u !== undefined && !outside(u)) { back = i; break } }
      // Back on the folder: every entry outside it goes (this escape's, and one left by a page the guard gave up on).
      const removeBad = (): void => {
        page.off('did-navigate', removeBad)
        backAt = now()
        if (page.isDestroyed()) return
        for (let i = history.length() - 1; i >= 0; i--) {
          const u = history.getEntryAtIndex(i)?.url
          if (i !== history.getActiveIndex() && u !== undefined && outside(u)) history.removeEntryAtIndex(i)
        }
      }
      if (back >= 0) { page.on('did-navigate', removeBad); history.goToIndex(back); return }
      if (lastGood) { page.on('did-navigate', removeBad); page.loadURL(lastGood).catch(() => {}) }
    })
  }
  const onFail = (_e: unknown, code: number, _d: string, url: string, isMainFrame: boolean): void => {
    if (isMainFrame && code !== -3 && outside(url)) takeBack(url)
  }
  const onNavigated = (_e: unknown, url: string): void => {
    if (!outside(url)) lastGood = url
    else takeBack(url)
  }
  const onNavigate = (e: ElectronEvent, url: string): void => {
    if (!outside(url)) return
    e.preventDefault()
    refused(url)
  }
  const onRedirect = (e: ElectronEvent, url: string, _inPlace: boolean, isMainFrame: boolean): void => {
    if (!isMainFrame || !outside(url)) return
    e.preventDefault()
    refused(url)
  }
  page.on('did-fail-load', onFail)
  page.on('did-navigate', onNavigated)
  page.on('will-navigate', onNavigate)
  page.on('will-redirect', onRedirect)
  return () => {
    if (page.isDestroyed()) return
    page.off('did-fail-load', onFail); page.off('did-navigate', onNavigated); page.off('will-navigate', onNavigate); page.off('will-redirect', onRedirect)
  }
}

export class TabRegistry {
  private readonly entries = new Map<string, Entry>()
  private readonly pending = new Map<string, Promise<TabInfo>>()
  /** The owner of each tab still opening (the per-owner ceiling counts them). */
  private readonly pendingOwner = new Map<string, string>()
  private readonly main: TetherMain
  private readonly session: Promise<TabSession>
  /** E15: the main log without page addresses or keys (log-scrub.ts). */
  private scrubbedLog(msg: string): void { this.main.log(scrubLogLine(msg)) }
  private readonly events: TabEvents
  private readonly local: TabLocalNetwork
  private readonly watchers = new Set<TabWatcher>()
  /** A popup's tab -> the tab that opened it (the gatekeeper's `openerId`). */
  private readonly openers = new Map<string, string>()
  private disposed = false
  /** Tabs being recreated by `reopen`: their old surface goes without telling the renderer the tab closed. */
  private readonly reopening = new Set<string>()
  /** The file tabs' folders and sessions (absent: file pages are refused). */
  private readonly files: FileSessions | undefined

  constructor(main: TetherMain, session: Promise<TabSession>, events: TabEvents, local: TabLocalNetwork, files?: FileSessions) {
    this.main = main
    this.session = session
    this.events = events
    this.local = local
    this.files = files
    session.then(s => s.onBlocked(b => {
      const tabId = b.webContentsId === undefined ? undefined : this.tabOfPage(b.webContentsId)
      if (tabId === undefined) return
      if (b.resourceType === 'mainFrame') this.entries.get(tabId)?.load.blocked(b.reason)
      this.events.blocked?.({ tabId, reason: b.reason, resourceType: b.resourceType, destination: b.destination })
    })).catch(() => {})
  }

  /** The tab whose page is `webContentsId` (a download's page, a refused request's). */
  tabOfPage(webContentsId: number): string | undefined {
    for (const [tabId, e] of this.entries) if (!e.surface.webContents.isDestroyed() && e.surface.webContents.id === webContentsId) return tabId
    return undefined
  }

  /**
   * One ticket for the tab's next main-frame navigation to exactly `url` (one use, a few seconds): what the gatekeeper calls
   * before navigating at an agent's request. A redirect from it to another local destination does not inherit it.
   */
  allowOnce(tabId: string, url: string): Promise<boolean> {
    const e = this.entries.get(tabId)
    return e ? this.requestLocalNetwork(tabId, e.tab.ownerSlotId, url) : Promise.resolve(false)
  }

  /**
   * The gatekeeper's `Tether.requestLocalNetwork`: may the agent `ownerSlotId` open `url` in its tab `tabId` once? A public
   * address needs nobody; a local one goes to the setting or the person (pending as long as the person takes, refused when
   * the tab closes). True: the tab holds a ticket for exactly `url` (one use, a few seconds) and the caller navigates now.
   */
  async requestLocalNetwork(tabId: string, ownerSlotId: string, url: string): Promise<boolean> {
    const e = this.entries.get(tabId)
    if (!e || e.kind !== 'web' || e.tab.ownerSlotId !== ownerSlotId || !isWebUrl(url)) return false
    const wc = e.surface.webContents
    if (wc.isDestroyed()) return false
    const ses = await this.session
    if (ses.net.isLocal(url)) {
      const ok = await this.local.gate.request({ tabId, url, agent: this.asker(ownerSlotId) })
      if (!ok || wc.isDestroyed() || this.entries.get(tabId) !== e) return false
    }
    return ses.net.allowOnce(wc.id, url)
  }

  /**
   * The same question for an agent that has no tab to ask it on (its last tab closed, or `new_tab` before any exists): it is
   * filed under `questionKey` (local-network-rules, connectionQuestionKey) instead of a tab id, and no ticket is given: the
   * caller opens the tab afterwards with a granted first ticket. The setting and the profile's "always" apply exactly as for a
   * tab; `cancelQuestions(questionKey)` withdraws it when the asking connection goes.
   */
  async requestLocalNetworkNoTab(questionKey: string, ownerSlotId: string, url: string): Promise<boolean> {
    if (this.disposed || !isWebUrl(url)) return false
    const ses = await this.session
    if (!ses.net.isLocal(url)) return true
    return this.local.gate.request({ tabId: questionKey, url, agent: this.asker(ownerSlotId) })
  }

  /** Who a local-network question is asked for: the owner agent (its name and profile), or the person on her own tab. */
  private asker(ownerSlotId: string): LocalNetworkRequest['agent'] {
    if (isPersonOwned(ownerSlotId)) return { name: PERSON_NAME, person: true }
    const info = this.local.agent(ownerSlotId)
    return { name: info?.name ?? 'o agente', ...(info?.profile ? { profile: info.profile } : {}) }
  }

  /** Withdraws (refuses) the questions filed under `questionKey`. */
  cancelQuestions(questionKey: string): void { this.local.gate.cancelTab(questionKey); this.local.folders?.cancel(questionKey) }

  /**
   * The internal address an agent's `Page.navigate` to the `file:` address `url` goes to in its file tab `tabId`: only a page of the
   * folder the tab already holds (its own session). Undefined for a web tab, another folder, or a name that is refused.
   */
  fileAddress(tabId: string, url: string): string | undefined {
    const e = this.entries.get(tabId)
    const folder = e?.kind === 'file' ? e.file?.folder : undefined
    const path = filePathOfUrl(url)
    if (!folder || folder.revoked || path === undefined) return undefined
    return folder.addressOf(path)
  }

  /** How a file tab's internal addresses read to its agent (file-rules.ts `rewriteAddresses`); undefined for a web tab. */
  fileView(tabId: string): { id: string; toFile(internal: string): string | undefined; fallback: string } | undefined {
    const e = this.entries.get(tabId)
    const folder = e?.kind === 'file' ? e.file?.folder : undefined
    if (!e || !folder) return undefined
    const toFile = (internal: string): string | undefined => {
      const cut = /[?#]/.exec(internal)
      const path = folder.pathOf(cut ? internal.slice(0, cut.index) : internal)
      const url = path === undefined ? undefined : fileUrlOf(path)
      return url === undefined ? undefined : url + (cut ? internal.slice(cut.index) : '')
    }
    return { id: folder.id, toFile, fallback: e.tab.url }
  }

  /** One ticket for `url` without asking: the gatekeeper's, only after the person allowed it through `Tether.requestLocalNetwork`. */
  async grantLocal(tabId: string, url: string): Promise<boolean> {
    const e = this.entries.get(tabId)
    if (!e || e.kind !== 'web' || e.surface.webContents.isDestroyed() || !isWebUrl(url)) return false
    return (await this.session).net.allowOnce(e.surface.webContents.id, url)
  }

  /** The owner's tabs, open and opening (H3). */
  private tabsOf(owner: string): number {
    let n = 0
    for (const e of this.entries.values()) if (e.tab.ownerSlotId === owner) n++
    for (const o of this.pendingOwner.values()) if (o === owner) n++
    return n
  }

  watch(w: TabWatcher): IDisposable {
    this.watchers.add(w)
    return toDisposable(() => { this.watchers.delete(w) })
  }

  list(): TabInfo[] { return [...this.entries.values()].map(infoOf) }
  /** How the load of the tab's page went, as an agent reads it. */
  pageState(tabId: string): PageState | undefined {
    const e = this.entries.get(tabId)
    return e && pageStateOf({ title: e.tab.title, url: e.tab.url, kind: e.kind === 'file' ? 'file' : undefined, crashed: e.crashed, problem: e.problem }, e.load)
  }
  get(tabId: string): TabInfo | undefined { const e = this.entries.get(tabId); return e ? infoOf(e) : undefined }
  /** The tab's page (test hooks and, later, the gatekeeper). */
  webContents(tabId: string): WebContents | undefined { return this.entries.get(tabId)?.surface.webContents }
  /** The tab that opened `tabId` (a popup), while it is still open. */
  opener(tabId: string): string | undefined { const o = this.openers.get(tabId); return o !== undefined && this.entries.has(o) ? o : undefined }
  /** The tab's surface (its debugger is the gatekeeper's way in). */
  surface(tabId: string): Surface | undefined { return this.entries.get(tabId)?.surface }

  /** A new tab for `owner` opening `url` (http/https, or the blank page the gatekeeper's `Target.createTarget` asks for), hidden; `tabId` keeps a saved tab's id. Same id twice: the same tab. */
  create(owner: string, url: string, opts: { tabId?: string; title?: string; ticket?: FirstTicket; openerTabId?: string; questionKey?: string; permit?: FilePermit } = {}): Promise<TabInfo> {
    if (this.disposed) return Promise.reject(new Error('guia: extensão desligada'))
    if (!isId(owner)) return Promise.reject(new Error('guia: dono inválido'))
    if (!dialogsProven(process.versions.electron)) return Promise.reject(new Error('guia: diálogos não provados nesta versão do Electron'))
    // A file page: the person's own, or an agent's through the folder question (placeFile).
    const file = isFileUrl(url)
    // A being's tab is a file page with what allows it, and nothing else: a web page would have the person's session.
    const being = isBeingOwned(owner)
    if (being && (!file || !this.files || !opts.permit)) return Promise.reject(new Error('guia: um ser só abre um arquivo que ele alcança'))
    if (!isNavigable(url) && !file) return Promise.reject(new Error('guia: só endereços http e https'))
    if (file && !being && (!this.files || (!isPersonOwned(owner) && !this.local.folders))) return Promise.reject(new Error('guia: páginas de arquivo indisponíveis'))
    // An agent opens pages only (what the bar opens for her): never a folder's other files as a document.
    if (file && !being && !isPersonOwned(owner) && !isPagePath(filePathOfUrl(url)!)) return Promise.reject(new FileOpenRefused(FILE_NOT_A_PAGE, filePathOfUrl(url)!))
    if (opts.tabId !== undefined && !isId(opts.tabId)) return Promise.reject(new Error('guia: id inválido'))
    const tabId = opts.tabId ?? randomUUID()
    if (opts.openerTabId !== undefined) this.openers.set(tabId, opts.openerTabId)
    const known = this.entries.get(tabId)
    if (known) return Promise.resolve(infoOf(known))
    const inFlight = this.pending.get(tabId)
    if (inFlight) return inFlight
    // H3: a new tab (not a saved one coming back) counts against its owner's ceiling.
    if (opts.tabId === undefined && this.tabsOf(owner) >= TABS_PER_OWNER) return Promise.reject(new Error(`guia: no máximo ${TABS_PER_OWNER} guias por agente`))
    const p = this.open(tabId, owner, url, opts.title, opts.ticket ?? false, opts.questionKey ?? tabId, opts.permit).finally(() => { this.pending.delete(tabId); this.pendingOwner.delete(tabId) })
    this.pending.set(tabId, p)
    this.pendingOwner.set(tabId, owner)
    return p
  }

  /** A tab saved in layout.json, created again with its id and owner; undefined when its address was not kept. */
  async restore(saved: SavedTab): Promise<TabInfo | undefined> {
    if (!storableUrl(saved.url)) return undefined
    // The person showed the pane: its saved address opens once, even on the local network.
    return this.create(saved.ownerSlotId, saved.url, { tabId: saved.tabId, title: saved.title, ticket: 'granted', ...(saved.folder ? { permit: saved.folder } : {}) })
  }

  /**
   * The person's history buttons (the interface offers them while she holds the tab; main checks it too). The page she goes back
   * to is one the tab already showed, so its address gets the one-use ticket a local address needs: her click is the consent.
   */
  async navigate(tabId: string, how: 'back' | 'forward' | 'reload'): Promise<void> {
    const wc = this.webContents(tabId)
    if (!wc || wc.isDestroyed()) return
    const h = wc.navigationHistory
    const at = h.getActiveIndex() + (how === 'back' ? -1 : how === 'forward' ? 1 : 0)
    if (how === 'back' && !h.canGoBack()) return
    if (how === 'forward' && !h.canGoForward()) return
    const target = how === 'reload' ? wc.getURL() : h.getEntryAtIndex(at)?.url
    if (target && isWebUrl(target)) await this.allowOnce(tabId, target)
    if (wc.isDestroyed()) return
    if (how === 'back') h.goBack()
    else if (how === 'forward') h.goForward()
    else wc.reload()
  }

  /**
   * The person typed an address in the bar and pressed Enter (the caller checks she holds the tab). `raw` is checked here, in
   * main, whatever the interface did (typedUrl: http/https only, `https://` when there is no scheme). Typing it is her consent:
   * a local address gets its one-use ticket without a question.
   */
  async go(tabId: string, raw: unknown): Promise<GoOutcome> {
    const typed = typedAddress(raw, process.platform)
    if (!typed) return 'bad-url'
    const e = this.entries.get(tabId)
    const wc = e?.surface.webContents
    if (!e || !wc || wc.isDestroyed()) return 'no-tab'
    if (typed.kind === 'file') {
      // A page of this computer opens in the person's own tabs only, in the session of its folder.
      if (!isPersonOwned(e.tab.ownerSlotId) || !this.files) return 'bad-url'
      const folder = e.file?.folder
      const address = folder && !folder.revoked ? folder.addressOf(typed.path) : undefined
      if (address) { wc.loadURL(address).catch(() => {}); return 'ok' }
      const url = fileUrlOf(typed.path)
      if (!url) return 'bad-url'
      return this.replace(e, url)
    }
    // A being's tab never becomes a web page: that one would have the person's session.
    if (isBeingOwned(e.tab.ownerSlotId)) return 'bad-url'
    // A web address in a file tab: never in its folder's session.
    if (e.kind !== 'web') return this.replace(e, typed.url)
    await this.grantLocal(tabId, typed.url)
    if (wc.isDestroyed()) return 'no-tab'
    // A page that fails to load still shows (Chromium's error page): the promise's refusal is not the person's error.
    wc.loadURL(typed.url).catch(() => {})
    return 'ok'
  }

  /**
   * The person typed an address of the other kind (a web address in a file tab, a page of this computer in a web tab or in a
   * file tab of another folder): a page never changes session, so the tab gets a new page, in the right session, under the same
   * id and pane (as "Reabrir" does). Nothing of the old page goes with it: a fresh renderer, no history. Typing it is her consent,
   * as for any address she types.
   */
  private async replace(e: Entry, url: string): Promise<GoOutcome> {
    const { tabId, ownerSlotId } = e.tab
    this.reopening.add(tabId)
    try { this.letGo(e) } finally { this.reopening.delete(tabId) }
    const info = await this.create(ownerSlotId, url, { tabId, ticket: 'granted' }).catch(err => { this.scrubbedLog(`guia ${tabId}: página nova não abriu (${(err as Error).message})`); return undefined })
    if (!info) { this.events.closed(tabId); return 'no-tab' }
    return 'ok'
  }

  /** The tab's page goes now, its folder first (a file tab opened again gets its folder anew: a new id). */
  private letGo(e: Entry): void {
    e.file?.folder?.release()
    e.surface.destroy()
  }

  /**
   * "Reabrir" of a crashed tab: its surface is let go and the tab created again with the same id, owner and address (a fresh
   * renderer and debugger; the native surfaces held again). The renderer sees only the tab change (its new surface id). A tab
   * that is not crashed is left alone.
   */
  async reopen(tabId: string): Promise<TabInfo | undefined> {
    const e = this.entries.get(tabId)
    if (!e) return undefined
    if (!e.crashed) return infoOf(e)
    const { ownerSlotId, url, title } = e.tab
    const { folder } = infoOf(e)
    this.reopening.add(tabId)
    try { this.letGo(e) } finally { this.reopening.delete(tabId) }
    this.scrubbedLog(`guia ${tabId}: reaberta`)
    return this.create(ownerSlotId, isTabUrl(url) ? url : 'about:blank', { tabId, ...(title ? { title } : {}), ticket: 'granted', ...(folder ? { permit: folder } : {}) })
  }

  /**
   * Resolves once the tab's first document has loaded (Chromium's error page for a site that is down does not count); rejects
   * when the main frame fails, the tab goes, or `ms` pass first. The give waits on it before her tab closes.
   */
  loaded(tabId: string, ms: number): Promise<void> {
    const wc = this.webContents(tabId)
    if (!wc || wc.isDestroyed()) return Promise.reject(new Error('guia: não existe'))
    return new Promise<void>((resolve, reject) => {
      const finish = (err?: string): void => {
        clearTimeout(timer)
        if (!wc.isDestroyed()) { wc.off('did-finish-load', onLoad); wc.off('did-fail-load', onFail as never); wc.off('destroyed', onGone) }
        if (err) reject(new Error(err))
        else resolve()
      }
      const onLoad = (): void => finish()
      // -3 (ERR_ABORTED): the load was replaced by another (a redirect the page made); the next load decides.
      const onFail = (_e: unknown, code: number, _d: string, _u: string, isMainFrame: boolean): void => { if (isMainFrame && code !== -3) finish(`a página não carregou (${code})`) }
      const onGone = (): void => finish('a guia fechou')
      const timer = setTimeout(() => finish(`a página não carregou em ${Math.round(ms / 1000)} s`), ms)
      wc.on('did-finish-load', onLoad)
      wc.on('did-fail-load', onFail as never)
      wc.once('destroyed', onGone)
    })
  }

  /** How many tabs `owner` has, open and opening (the ceiling of a give). */
  countOf(owner: string): number { return this.tabsOf(owner) }

  close(tabId: string): void {
    this.entries.get(tabId)?.surface.destroy()
  }

  dispose(): void {
    this.disposed = true
    for (const e of [...this.entries.values()]) e.surface.destroy()
  }

  private async open(tabId: string, owner: string, url: string, title: string | undefined, ticket: FirstTicket, questionKey: string, permit?: FilePermit): Promise<TabInfo> {
    const ses = await this.session
    const place: Place = isFileUrl(url) ? await (permit ? this.placeBeing(owner, url, permit) : this.placeFile(owner, url, ticket, questionKey)) : { partition: ses.partition, url }
    const drop = (): void => place.folder?.release()
    if (this.disposed) { drop(); throw new Error('guia: não criada') }
    // Her own tab slows down out of view like any browser's; an agent's never does (the agent works on it unseen).
    let surface: Surface
    try {
      surface = await this.main.surfaces.create({ pageSize: { ...PAGE_SIZE }, autoSize: true, webPreferences: { partition: place.partition, backgroundThrottling: throttlesInBackground(owner) } })
    } catch (e) { drop(); throw e }
    const tab = makeTab({ tabId, ownerSlotId: owner, surfaceId: surface.id, url: place.url, title, createdAt: Date.now() })
    if (!tab || this.disposed) { surface.destroy(); drop(); throw new Error('guia: não criada') }
    try {
      await holdNativeSurfaces(surface)
    } catch (e) {
      surface.destroy()
      drop()
      throw new Error(`guia: superfícies nativas não neutralizadas (${(e as Error).message})`)
    }
    if (this.disposed) { surface.destroy(); drop(); throw new Error('guia: não criada') }
    const kind: TabKind = isFileUrl(url) ? 'file' : 'web'
    const entry: Entry = {
      tab, surface, loading: false, cookies: 0, popups: [], popupsRefused: 0, popupLoggedAt: 0, kind, load: new LoadWatch(),
      ...(kind === 'file' ? { file: { folder: place.folder, loading: { url: place.address ?? '', refusal: undefined } } } : {}),
      ...(place.problem ? { problem: place.problem } : {}),
      ...(permit && 'root' in permit && !place.folder ? { lost: permit } : {}),
    }
    this.entries.set(tabId, entry)
    const subs = this.guard(entry, ses)
    const pageId = surface.webContents.id
    surface.onDidDestroy(() => {
      if (kind === 'web') ses.net.forget(pageId)
      // The last tab of its (folder, owner) takes the folder and its session away.
      drop()
      this.local.gate.cancelTab(tabId)
      for (const s of subs) s.dispose()
      if (this.entries.get(tabId) !== entry) return
      this.entries.delete(tabId)
      this.openers.delete(tabId)
      if (!this.reopening.has(tabId)) this.events.closed(tabId)
      for (const w of [...this.watchers]) w.closed(tabId)
    })
    this.scrubbedLog(`guia ${tabId} criada para ${owner}`)
    this.events.changed(infoOf(entry))
    for (const w of [...this.watchers]) w.added(infoOf(entry))
    // A file tab loads its page's internal address (no ticket: its session reaches nothing else); one with a problem, nothing.
    if (kind === 'file') {
      if (place.address) surface.webContents.loadURL(place.address).catch(() => {})
      else entry.load.stopped()
      return infoOf(entry)
    }
    // The first load is not awaited: a slow or failing site still gives the tab (its frame shows the state). An agent's local
    // address waits for the question; refused, it loads without a ticket and the filter refuses it.
    const granted = ticket === 'granted' ? Promise.resolve(ses.net.allowOnce(pageId, url))
      : ticket ? this.requestLocalNetwork(tabId, owner, url) : Promise.resolve(false)
    granted.catch(() => false).then(() => { if (!surface.webContents.isDestroyed()) surface.webContents.loadURL(url).catch(() => {}) })
    return infoOf(entry)
  }

  /**
   * Where the page of the `file:` address `url` lives: its folder opened for the owner (the open one of that pair, or a new one),
   * its page checked on the disk. A folder or a page that is refused, or a file that does not exist, gives a tab with no folder
   * and the problem to show; it loads nothing.
   */
  private async placeFile(owner: string, url: string, ticket: FirstTicket, questionKey: string): Promise<Place> {
    const files = this.files!
    const asked = filePathOfUrl(url)!
    const paths = pathsOf(process.platform)
    const agent = !isPersonOwned(owner)
    // The person's tab shows what went wrong in its pane; an agent's is not created, and the agent reads why.
    const none = (problem: TabProblem, reason: Refusal): Place => {
      if (agent) throw problem.kind === 'missing' ? new FileOpenRefused(FILE_NOT_FOUND, `no page at ${asked}`) : new FileOpenRefused(FILE_FOLDER_REFUSED, reason)
      return { partition: files.noFolderPartition(), url, problem }
    }
    let folder: FileFolder
    try {
      folder = await files.acquire(paths.dirname(asked), ownerKeyOf(owner, this.local.agent(owner)?.profile?.id), agent ? owner : '')
    } catch (e) {
      const reason = e instanceof Refused ? e.reason : 'error'
      return none(folderProblem(reason, asked), reason)
    }
    const address = folder.addressOf(asked)
    const why = address === undefined ? nameRefusal(paths.basename(asked)) ?? 'address' : await folder.check(address)
    if (why || address === undefined) { folder.release(); return none(pageProblem(why ?? 'address', asked), why ?? 'address') }
    // An agent's folder: the person's yes first, for the real folder, once the rules and the disk said it may open at all. Her own
    // act (a restored pane she showed, "Reabrir") is her consent, as for a local address.
    if (agent && !folder.allowed) {
      let ok = ticket === 'granted'
      if (!ok) {
        const who = this.asker(owner)
        ok = await this.local.folders!.request({ key: questionKey, folder: folder.realPath, agent: { name: who.name, ...(who.profile ? { profile: who.profile } : {}) } })
      }
      if (!ok || folder.revoked) { folder.release(); throw new FileOpenRefused(FILE_FOLDER_DENIED, folder.realPath) }
      folder.allow()
    }
    // Only now, with the page checked and the person's yes, the folder gets its session.
    try { await folder.open() } catch (e) { folder.release(); return none(folderProblem(e instanceof Refused ? e.reason : 'error', asked), e instanceof Refused ? e.reason : 'error') }
    const shown = folder.pathOf(address)
    return { partition: folder.partition, url: (shown && fileUrlOf(shown)) ?? url, folder, address }
  }

  /**
   * The same for a being (being-files.ts). At its act a refusal makes no tab, and says nothing of why; a tab that comes back and
   * no longer finds its folder or its file tells the person so in its pane, as hers does.
   */
  private async placeBeing(owner: string, url: string, permit: FilePermit): Promise<Place> {
    const path = filePathOfUrl(url)!
    try {
      const { folder, address } = await openForBeing(this.files!, owner, path, permit)
      return { partition: folder.partition, url: fileUrlOf(folder.pathOf(address) ?? path) ?? url, folder, address }
    } catch (e) {
      if (!(e instanceof BeingFileRefused) || !('root' in permit)) throw e
      return { partition: this.files!.noFolderPartition(), url, problem: folderProblem('not-found', path) }
    }
  }

  /** A file tab's page (its own folder, nothing else: no web, no popup out of it) and how it tells where it is. */
  private guardFile(entry: Entry, file: FileState): IDisposable[] {
    const wc = entry.surface.webContents
    const { tabId } = entry.tab
    const folder = file.folder
    const changed = (): void => this.events.changed(infoOf(entry))
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    wc.setWindowOpenHandler(details => {
      // A being's page opens no tab: it would be born wherever the person is.
      if (folder && !isBeingOwned(entry.tab.ownerSlotId) && filePopup(details.url, folder.id) === 'file-tab' && POPUP_DISPOSITIONS.has(details.disposition)) {
        const path = folder.pathOf(details.url)
        const target = path === undefined ? undefined : fileUrlOf(path)
        const verdict = popupVerdict(entry.popups, Date.now(), this.tabsOf(entry.tab.ownerSlotId))
        if (target && verdict === 'ok') {
          this.create(entry.tab.ownerSlotId, target, { openerTabId: tabId }).catch(e => this.scrubbedLog(`guia ${tabId}: popup não virou guia (${(e as Error).message})`))
          return { action: 'deny' }
        }
        if (verdict !== 'ok') { entry.popupsRefused++; changed() }
      }
      this.scrubbedLog(`guia ${tabId}: popup recusado`)
      return { action: 'deny' }
    })
    const unguard = guardFileNavigation(wc, folder?.id, () => this.scrubbedLog(`guia ${tabId}: navegação recusada (fora da pasta)`), () => {
      this.scrubbedLog(`guia ${tabId}: a página sai da pasta a cada carga; a guia fica parada, sem internet`)
      entry.problem = { kind: 'refused', title: 'Esta página não abre no navegador', text: 'A página tenta sair da pasta a cada vez que abre, e a página de arquivo nunca tem internet.' }
      changed()
    })
    const pathOf = (url: string): string | undefined => folder?.pathOf(url)
    // Only a load inside the folder is this tab's to report.
    const onStartNav = (details: { url: string; isMainFrame: boolean; isSameDocument: boolean }): void => {
      if (details.isMainFrame && !details.isSameDocument && folder && fileNavigation(details.url, folder.id) === 'stay') file.loading = { url: withoutHash(details.url), refusal: undefined }
    }
    const forgetRefusals = folder?.onRefused((url, reason) => {
      if (url === file.loading.url.slice(0, MAX_REPORTED_URL)) file.loading.refusal = reason
    })
    const show = (url: string): void => {
      const path = pathOf(url)
      const shown = path === undefined ? undefined : fileUrlOf(path)
      if (shown) entry.tab.url = shown
    }
    const pageId = wc.id
    const onNav = (_e: ElectronEvent, url: string, status: number): void => {
      folder?.showing(pageId, status < 400 ? url : undefined)
      show(url)
      if (status >= 400) {
        const refusal = file.loading.url === withoutHash(url) ? file.loading.refusal : undefined
        entry.problem = pageProblem(refusal ?? 'not-found', filePathOfUrl(entry.tab.url) ?? '')
      } else entry.problem = undefined
      changed()
    }
    const onInPage = (_e: ElectronEvent, url: string, isMainFrame: boolean): void => { if (isMainFrame) { show(url); changed() } }
    const onFail = (_e: ElectronEvent, code: number, description: string, url: string, isMainFrame: boolean): void => {
      // -3: replaced by a newer load. Not a failure. Outside the folder: an escape the guard takes back (guardFileNavigation).
      if (!isMainFrame || code === -3 || !folder || fileNavigation(url, folder.id) !== 'stay') return
      entry.problem = failedProblem(description, code)
      changed()
    }
    wc.on('did-start-navigation', onStartNav as never)
    wc.on('did-navigate', onNav as never)
    wc.on('did-navigate-in-page', onInPage)
    wc.on('did-fail-load', onFail as never)
    return [toDisposable(() => {
      forgetRefusals?.()
      folder?.showing(pageId, undefined)
      unguard()
      if (wc.isDestroyed()) return
      wc.off('did-start-navigation', onStartNav as never); wc.off('did-navigate', onNav as never); wc.off('did-navigate-in-page', onInPage)
      wc.off('did-fail-load', onFail as never)
    })]
  }

  /** The page's limits and the events the renderer follows. */
  private guard(entry: Entry, ses: TabSession): IDisposable[] {
    const wc = entry.surface.webContents
    // The owner is read when a popup opens (`entry.tab` is the one place it lives).
    const { tabId } = entry.tab
    const fileSubs = entry.file ? this.guardFile(entry, entry.file) : []
    if (entry.kind === 'web') ses.prepare(wc)
    // JavaScript dialogs: Electron's default listener of its internal '-run-dialog' event shows a NATIVE box. It is replaced so
    // nothing is shown and the dialog waits for CDP (`Page.handleJavaScriptDialog`, the agent's). Internal Electron API (E6
    // pins it with a test per Electron version).
    // The listener must prevent the default: otherwise Electron answers the dialog at once (cancelled) and CDP sees it close.
    // E6 found the "dialog closed 2 ms after opening" of E5 was the test harness's own Playwright (attached to every page of the
    // app, it dismisses dialogs nobody listens to), not Electron: with this listener the dialog stays open until CDP answers.
    wc.removeAllListeners('-run-dialog' as never)
    wc.on('-run-dialog' as never, (() => { /* held for CDP */ }) as never)
    // beforeunload: accepted (decision E6). Electron shows no box and would keep the page, leaving the agent's navigation or the
    // person's close stuck on a page that asks; the agent sees the navigation go through.
    const onUnload = (e: ElectronEvent): void => { e.preventDefault() }
    wc.on('will-prevent-unload', onUnload)
    // HTTP authentication: no box, the request is cancelled (the page gets its 401). Electron forwards the tab's `login` to
    // the app's `login` from a listener of its own registered first, so the egress proxy's challenge (egress-session.ts) is
    // already answered with the proxy's credential when this runs: answering it again calls Electron's callback a second time,
    // and that froze the whole main process in the E6b probe (what E6 saw as "the next tab's creation hangs"). Only a
    // challenge nobody answered is cancelled here.
    const onLogin = (e: ElectronEvent, _d: unknown, info: { isProxy?: boolean } | undefined, cb: () => void): void => {
      if (info?.isProxy || e.defaultPrevented) return
      e.preventDefault(); cb()
    }
    // Client certificate: none is chosen (Electron's default picks the first one, silently).
    const onCert = (e: ElectronEvent, _u: unknown, _l: unknown, cb: () => void): void => {
      if (e.defaultPrevented) return
      e.preventDefault(); cb()
    }
    wc.on('login', onLogin as never)
    wc.on('select-client-certificate', onCert as never)
    const changed = (): void => this.events.changed(infoOf(entry))
    // A file tab's popups, navigations and address are its own (guardFile).
    if (entry.kind === 'web') wc.setWindowOpenHandler(details => {
      if (isWebUrl(details.url) && POPUP_DISPOSITIONS.has(details.disposition)) {
        const now = Date.now()
        const ownerSlotId = entry.tab.ownerSlotId
        const verdict = popupVerdict(entry.popups, now, this.tabsOf(ownerSlotId))
        if (verdict !== 'ok') {
          // H3: refused; one log line per burst (at most one per window), and the tab's seal counts them.
          entry.popupsRefused++
          if (now - entry.popupLoggedAt >= POPUP_WINDOW_MS) {
            entry.popupLoggedAt = now
            this.scrubbedLog(`guia ${tabId}: popups recusados (${verdict === 'owner' ? `o agente já tem ${TABS_PER_OWNER} guias` : `mais de ${POPUPS_PER_WINDOW} em ${POPUP_WINDOW_MS / 1000} s`})`)
          }
          changed()
          return { action: 'deny' }
        }
        const opener = details.referrer?.url ?? ''
        const ticket = opener !== '' && ses.net.isLocal(opener) && ses.net.isLocal(wc.getURL())
        this.create(ownerSlotId, details.url, { ticket: ticket ? 'granted' : false, openerTabId: tabId }).catch(e => this.scrubbedLog(`guia ${tabId}: popup não virou guia (${(e as Error).message})`))
      } else this.scrubbedLog(`guia ${tabId}: popup recusado`)
      return { action: 'deny' }
    })
    const refuse = (e: ElectronEvent, url: string): void => {
      if (isNavigable(url)) return
      e.preventDefault()
      this.scrubbedLog(`guia ${tabId}: navegação recusada (esquema não permitido)`)
    }
    const onNavigate = (e: ElectronEvent, url: string): void => refuse(e, url)
    const onRedirect = (e: ElectronEvent, url: string, _inPlace: boolean, isMainFrame: boolean): void => { if (isMainFrame) refuse(e, url) }
    const onAttach = (e: ElectronEvent): void => { e.preventDefault(); this.scrubbedLog(`guia ${tabId}: webview recusado`) }
    const onTitle = (_e: ElectronEvent, title: string): void => { entry.tab.title = cleanTitle(title); changed() }
    let faviconFor = ''
    const onUrl = (_e: ElectronEvent, url: string): void => {
      if (!isNavigable(url)) return
      // The icon belongs to the site: another origin drops it until the new page names its own.
      if (entry.favicon && originOf(url) !== originOf(entry.tab.url)) { entry.favicon = undefined; faviconFor = '' }
      entry.tab.url = url
      changed()
    }
    const onInPage = (e: ElectronEvent, url: string, isMainFrame: boolean): void => { if (isMainFrame) onUrl(e, url) }
    const onStart = (): void => { entry.loading = true; changed() }
    const { load } = entry
    const onLoadStart = (d: { url: string; isMainFrame: boolean; isSameDocument: boolean }): void => { if (d.isMainFrame && !d.isSameDocument) load.started(d.url) }
    const onLoadPage = (_e: ElectronEvent, url: string, status: number): void => load.committed(url, status)
    const onLoadFail = (_e: ElectronEvent, code: number, text: string, url: string, isMainFrame: boolean): void => { if (isMainFrame) load.failed(code, text, url) }
    const onStop = (): void => { entry.loading = false; load.stopped(); changed(); if (entry.kind === 'web') ses.flush(); void countCookies() }
    // E9: the cookie count of the page's address (a sign, never the cookies), and the icon fetched by main.
    const countCookies = async (): Promise<void> => {
      const url = entry.tab.url
      if (!isWebUrl(url) || wc.isDestroyed()) return
      const n = (await wc.session.cookies.get({ url }).catch(() => [])).length
      if (n !== entry.cookies) { entry.cookies = n; changed() }
    }
    const onIcon = (_e: ElectronEvent, icons: string[]): void => {
      const plan = faviconPlan(entry.tab.url, icons)
      if (!plan || plan.url === faviconFor) return
      faviconFor = plan.url
      if (plan.kind === 'data') { entry.favicon = plan.url; changed(); return }
      void wc.session.fetch(plan.url, { credentials: 'omit' }).then(async r => {
        const type = r.headers.get('content-type') ?? ''
        if (!r.ok || !/^image\/(png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml)/.test(type)) return
        const body = Buffer.from(await r.arrayBuffer())
        if (body.length === 0 || body.length > FAVICON_MAX || wc.isDestroyed() || faviconFor !== plan.url) return
        entry.favicon = `data:${type.split(';')[0]};base64,${body.toString('base64')}`
        changed()
      }).catch(() => {})
    }
    // A renderer that dies or hangs takes only this tab: the pane shows the crash state, nothing else is touched.
    const onGone = (_e: ElectronEvent, details: { reason?: string; exitCode?: number }): void => {
      entry.crashed = 'gone'; entry.loading = false
      this.scrubbedLog(`guia ${tabId}: renderer parou (${details?.reason ?? '?'}, código ${details?.exitCode ?? '?'})`)
      changed()
    }
    const onHung = (): void => {
      if (entry.crashed) return
      entry.crashed = 'unresponsive'
      this.scrubbedLog(`guia ${tabId}: página não responde`)
      changed()
    }
    const onAlive = (): void => { if (entry.crashed === 'unresponsive') { entry.crashed = undefined; changed() } }
    // Chromium's own `unresponsive` waits for input the page leaves unanswered, and a hidden tab gets none: a watchdog asks the
    // page's main thread (an isolated world of the core's) every HANG_PING_MS while it is not loading; no answer in HANG_MS is a hang.
    let pinging = false
    const watchdog = setInterval(() => {
      if (pinging || entry.loading || entry.crashed === 'gone' || entry.crashed === 'browser' || wc.isDestroyed()) return
      pinging = true
      let answered = false
      const timer = setTimeout(() => { if (!answered && !wc.isDestroyed()) onHung() }, HANG_MS)
      wc.executeJavaScriptInIsolatedWorld(WATCHDOG_WORLD, [{ code: '1' }])
        .then(() => { answered = true; onAlive() }, () => { answered = true })
        .finally(() => { clearTimeout(timer); pinging = false })
    }, HANG_PING_MS)
    wc.on('render-process-gone', onGone as never)
    wc.on('unresponsive', onHung)
    wc.on('responsive', onAlive)
    wc.on('page-favicon-updated', onIcon as never)
    if (entry.kind === 'web') {
      wc.on('will-navigate', onNavigate)
      wc.on('will-redirect', onRedirect)
      wc.on('did-navigate', onUrl)
      wc.on('did-navigate-in-page', onInPage)
    }
    wc.on('will-attach-webview', onAttach)
    wc.on('page-title-updated', onTitle)
    wc.on('did-start-navigation', onLoadStart as never)
    wc.on('did-navigate', onLoadPage)
    wc.on('did-fail-load', onLoadFail as never)
    wc.on('did-start-loading', onStart)
    wc.on('did-stop-loading', onStop)
    return [...fileSubs, toDisposable(() => {
      clearInterval(watchdog)
      if (wc.isDestroyed()) return
      wc.off('will-navigate', onNavigate); wc.off('will-redirect', onRedirect); wc.off('will-attach-webview', onAttach)
      wc.off('page-title-updated', onTitle); wc.off('did-navigate', onUrl); wc.off('did-navigate-in-page', onInPage)
      wc.off('did-start-navigation', onLoadStart as never); wc.off('did-navigate', onLoadPage); wc.off('did-fail-load', onLoadFail as never)
      wc.off('did-start-loading', onStart); wc.off('did-stop-loading', onStop); wc.off('page-favicon-updated', onIcon as never)
      wc.off('login', onLogin as never); wc.off('select-client-certificate', onCert as never); wc.off('will-prevent-unload', onUnload)
      wc.off('render-process-gone', onGone as never); wc.off('unresponsive', onHung); wc.off('responsive', onAlive)
    })]
  }
}

/**
 * The file chooser and `window.print`, held on the core's own (root) debugger session before the tab loads anything: the
 * chooser is intercepted (no native box; the gate does not route root-session events, so nobody sees `fileChooserOpened`
 * unless an agent's own session intercepts it too), print replaced in every new document.
 */
async function holdNativeSurfaces(surface: Surface): Promise<void> {
  const dbg = surface.debugger
  await dbg.send('Page.enable')
  await dbg.send('Page.setInterceptFileChooserDialog', { enabled: true })
  await dbg.send('Page.addScriptToEvaluateOnNewDocument', { source: NO_PRINT, runImmediately: true })
}

const originOf = (url: string): string => { try { return new URL(url).origin } catch { return '' } }

/** What a being's file tab keeps of its birth, for when it comes back; one that found nothing keeps what it was asked with. */
function beingFolderOf(e: Entry): Pick<TabInfo, 'folder'> {
  if (!isBeingOwned(e.tab.ownerSlotId)) return {}
  const f = e.file?.folder
  if (f) return { folder: { root: f.realPath, ...(f.alone ? { alone: true as const } : {}) } }
  return e.lost ? { folder: e.lost } : {}
}

function infoOf(e: Entry): TabInfo {
  const wc = e.surface.webContents
  const live = !wc.isDestroyed()
  return {
    ...e.tab, loading: e.loading,
    canGoBack: live && wc.navigationHistory.canGoBack(), canGoForward: live && wc.navigationHistory.canGoForward(),
    ...(e.favicon ? { favicon: e.favicon } : {}), cookies: e.cookies, ...(e.popupsRefused > 0 ? { popupsRefused: e.popupsRefused } : {}),
    ...(e.crashed ? { crashed: e.crashed } : {}),
    ...(e.kind === 'file' ? { kind: 'file' as const } : {}), ...beingFolderOf(e), ...(e.problem ? { problem: { ...e.problem } } : {}),
  }
}
