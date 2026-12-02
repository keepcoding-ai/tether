// The HTML preview's isolation, main-process side (F5, "prévia de HTML"). A preview runs the author's page, scripts and all,
// so the page lives in a `<webview>`: a separate process (a guest WebContents), sandboxed, with
//   - no preload, no Node, context isolation on: no `window.tether`, no `require`, no `process`, no IPC channel to the app;
//   - a session of its own, in memory (partition `htmlprev-…`, no `persist:`), one per pane: no cookies, storage or cache shared
//     with the app or with another preview;
//   - an internal address, `tether-file://<id>/…`, never `file:`. Its handler (app/main/local-page) exists only in that session,
//     only while the preview lives, and reads only the page's folder and below;
//   - every request filtered by app/main/html-preview-policy.ts too, every permission refused, every download cancelled;
//   - top-level navigation decided here: inside the folder it moves the preview, `http(s)` and `window.open` go to the system
//     browser, the rest is dropped.
// The order: the renderer asks `open` (the folder is opened and checked, the handler goes in), then mounts the webview with the
// partition and the address it got, and `will-attach-webview` accepts exactly that pair, once. `close`, the guest's end, the
// window's end or another `open` on the partition takes the folder away.
// What the page asked of its folder is reported to the renderer (it watches those files for the live reload), and so is what
// was refused (the strip says how many). Chords pressed inside the page are forwarded as data (the guest cannot reach the
// app's key handling on its own).
import { protocol, type Session, session, shell, type WebContents, type WebPreferences } from 'electron'
import { statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { isHtmlPath } from '../shared/preview.ts'
import { addressOfPath, LOCAL_PAGE_PRIVILEGES, LOCAL_PAGE_SCHEME, pathOfAddress } from './local-page/address.ts'
import { openLocalRoot, type LocalFileDeps, type LocalRoot } from './local-page/files.ts'
import { createLocalPageHandler } from './local-page/handler.ts'
import { nameRefusal, realNamesUnder } from './local-page/path-rules.ts'
import { REFUSAL_TEXT, Refused, type Refusal } from './local-page/refusal.ts'
import { consoleBlock, decideNavigation, decideRequest, folderProblem, isBlock, isPreviewPartition, pageProblem, shownAddress } from './html-preview-policy.ts'

import type { PreviewKey, PreviewLoaded, PreviewOpened, PreviewReport } from '../shared/api.ts'
export type { PreviewKey, PreviewLoaded, PreviewOpened, PreviewReport }

const REPORT_DEBOUNCE_MS = 120
const MAX_FILES = 200
const MAX_BLOCKED = 50

/** Must run once per process, before the app is ready. `registerSchemesAsPrivileged` replaces what an earlier call registered. */
export function registerPreviewScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: LOCAL_PAGE_SCHEME, privileges: { ...LOCAL_PAGE_PRIVILEGES } }])
}

/** Where the previews report to (the note extension's bus events). */
export interface PreviewReporter {
  report(r: PreviewReport): void
  loaded(l: PreviewLoaded): void
  /** The guest ended and it was not `close` that ended it: the pane has nothing to show. */
  gone(partition: string): void
  key(k: PreviewKey): void
}

/** One preview, from `open` to the end of its folder. */
interface Preview {
  readonly partition: string
  readonly host: WebContents
  /** Set together, once the folder is open. */
  ready: { root: LocalRoot; url: string; session: Session } | undefined
  /** The one attach was accepted (the guest comes right after). */
  attached: boolean
  guest: WebContents | undefined
  readonly files: Set<string>
  readonly blocked: Map<string, string>
  /** The main-frame load under way and what the handler refused of it. */
  loading: { url: string; refusal: Refusal | undefined }
  timer: ReturnType<typeof setTimeout> | undefined
}

/** Where the handler cuts the address of a refusal (local-page/handler.ts). */
const MAX_REPORTED_URL = 300

const withoutHash = (url: string): string => url.split('#', 1)[0]!

/** A real path in the folder, spelled by the path the folder was opened by: what the pane shows, and what it and the notes watch. */
function asSpelled(root: LocalRoot, real: string): string | undefined {
  const names = realNamesUnder(root.path, real, process.platform)
  return names && join(root.askedPath, ...names)
}

/** The previews of the app: at most one per partition, each gone with its guest. */
export class HtmlPreviews {
  private readonly previews = new Map<string, Preview>()
  private readonly locked = new WeakSet<Session>()
  private readonly reporter: PreviewReporter
  private readonly deps: Partial<LocalFileDeps> | undefined
  private host: WebContents | undefined

  /** `deps`: replaced only by the tests (local-page/files.ts). */
  constructor(reporter: PreviewReporter, deps?: Partial<LocalFileDeps>) {
    this.reporter = reporter
    this.deps = deps
  }

  /** How many previews hold (or are getting) a folder. */
  get size(): number { return this.previews.size }

  /** Opens the folder of the page `path` for `partition`, taking away what the partition had. */
  async open(partition: unknown, path: unknown): Promise<PreviewOpened> {
    const host = this.host
    if (!host || host.isDestroyed() || !isPreviewPartition(partition)) return { ok: false, cancelled: true }
    this.end(partition)
    if (typeof path !== 'string' || !isAbsolute(path) || !isHtmlPath(path)) {
      return { ok: false, problem: { kind: 'refused', title: 'Esta página não abre na prévia', text: 'A prévia só abre páginas .html.' } }
    }
    const preview: Preview = {
      partition, host, ready: undefined, attached: false, guest: undefined,
      files: new Set(), blocked: new Map(), loading: { url: '', refusal: undefined }, timer: undefined,
    }
    this.previews.set(partition, preview)
    let root: LocalRoot
    try {
      root = await openLocalRoot(dirname(path), this.deps)
    } catch (err) {
      if (!this.isCurrent(preview)) return { ok: false, cancelled: true }
      this.end(partition)
      return { ok: false, problem: folderProblem(err instanceof Refused ? err.reason : 'error', path) }
    }
    // Closed, or opened again, while the folder was being opened: nobody would take this one away later.
    if (!this.isCurrent(preview)) { root.revoke(); return { ok: false, cancelled: true } }
    const url = addressOfPath(root, path)
    if (!url) {
      root.revoke()
      this.end(partition)
      return { ok: false, problem: pageProblem(nameRefusal(basename(path)) ?? 'address', path) }
    }
    try {
      const ses = session.fromPartition(partition)
      this.lock(ses, partition)
      ses.protocol.handle(LOCAL_PAGE_SCHEME, createLocalPageHandler(root, {
        network: 'https',
        onServed: real => this.asked(preview, root, real),
        onRefused: ({ url: refused, reason }) => this.refused(preview, root, refused, reason),
        ...(this.deps ? { deps: this.deps } : {}),
      }))
      preview.ready = { root, url, session: ses }
      // The guest's first load starts before its listeners exist (adopt): it is this one.
      preview.loading = { url, refusal: undefined }
    } catch {
      root.revoke()
      this.end(partition)
      return { ok: false, problem: folderProblem('error', path) }
    }
    return { ok: true, url }
  }

  /** The pane closed, or shows something else: its folder goes, and its guest with it. */
  close(partition: unknown): void {
    if (typeof partition === 'string') this.end(partition)
  }

  closeAll(host?: WebContents): void {
    for (const p of [...this.previews.values()]) if (!host || p.host === host) this.end(p.partition)
  }

  private isCurrent(preview: Preview): boolean {
    return this.previews.get(preview.partition) === preview
  }

  /** Out of the map first: whatever the rest causes finds the preview already gone. */
  private end(partition: string): void {
    const preview = this.previews.get(partition)
    if (!preview) return
    this.previews.delete(partition)
    if (preview.timer) clearTimeout(preview.timer)
    if (preview.ready) {
      preview.ready.root.revoke()
      try { preview.ready.session.protocol.unhandle(LOCAL_PAGE_SCHEME) } catch { /* the app is leaving */ }
    }
    if (preview.guest && !preview.guest.isDestroyed()) preview.guest.close({ waitForBeforeUnload: false })
  }

  // ---------- what is told ----------

  private report(p: Preview): void {
    if (p.timer || !this.isCurrent(p)) return
    p.timer = setTimeout(() => {
      p.timer = undefined
      if (this.isCurrent(p) && !p.host.isDestroyed()) this.reporter.report({ partition: p.partition, files: [...p.files], blocked: [...p.blocked].map(([url, reason]) => ({ url, reason })) })
    }, REPORT_DEBOUNCE_MS)
  }

  private asked(p: Preview, root: LocalRoot, real: string): void {
    const path = asSpelled(root, real)
    if (path === undefined || p.files.size >= MAX_FILES || p.files.has(path)) return
    p.files.add(path)
    this.report(p)
  }

  private block(p: Preview, url: string, reason: string): void {
    if (p.blocked.size >= MAX_BLOCKED) return
    p.blocked.set(shownAddress(url, p.ready?.root.id ?? ''), reason)
    this.report(p)
  }

  private refused(p: Preview, root: LocalRoot, url: string, reason: Refusal): void {
    if (url === p.loading.url.slice(0, MAX_REPORTED_URL)) p.loading.refusal = reason
    if (isBlock(reason)) { this.block(p, url, REFUSAL_TEXT[reason]); return }
    // A missing file is watched too: the page reloads when it appears.
    const missing = reason === 'not-found' ? pathOfAddress(root, url) : undefined
    if (missing) this.asked(p, root, missing)
  }

  // ---------- the session ----------

  /** Once per session, and it holds no preview: a partition with none refuses everything. */
  private lock(ses: Session, partition: string): void {
    if (this.locked.has(ses)) return
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false)) // `openExternal` (mailto: and the like) included
    ses.setPermissionCheckHandler(() => false)
    ses.setDevicePermissionHandler(() => false)
    ses.setSpellCheckerEnabled(false)
    ses.on('will-download', event => { event.preventDefault() })
    ses.webRequest.onBeforeRequest((details, callback) => {
      const p = this.previews.get(partition)
      if (!p) { callback({ cancel: true }); return }
      const decision = decideRequest(details.url, p.ready?.root.id ?? '')
      if (decision.allow) { callback({}); return }
      this.block(p, details.url, decision.reason)
      callback({ cancel: true })
    })
    // Behind the filter above, which does not see what workers ask.
    ses.protocol.handle('file', request => {
      const p = this.previews.get(partition)
      if (p) this.block(p, request.url, 'arquivo fora da prévia')
      return Response.error()
    })
    this.locked.add(ses)
  }

  // ---------- the window ----------

  guard(host: WebContents): void {
    this.host = host
    const leave = (): void => this.closeAll(host)
    host.once('destroyed', leave)
    host.on('render-process-gone', leave)
    // The app's own page loads again: its panes open their pages again.
    host.on('did-start-navigation', details => { if (details.isMainFrame && !details.isSameDocument) leave() })

    host.on('will-attach-webview', (event, webPreferences: WebPreferences & { preloadURL?: string }, params) => {
      const p = isPreviewPartition(params.partition) ? this.previews.get(params.partition) : undefined
      if (!p?.ready || p.host !== host || p.attached || params.src !== p.ready.url) { event.preventDefault(); return }
      p.attached = true
      // Whatever the element asked for, the guest gets exactly this.
      delete webPreferences.preload
      delete webPreferences.preloadURL
      Object.assign(webPreferences, {
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        nodeIntegrationInWorker: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        experimentalFeatures: false,
        navigateOnDragDrop: false,
        spellcheck: false,
        enableWebSQL: false,
        // A page that names no charset: as a file: page it was read as UTF-8 (Chromium guesses for local files), and so it still is.
        defaultEncoding: 'UTF-8',
      })
      // The guest may ask for windows only to be answered by setWindowOpenHandler (below): always "deny", http(s) goes to the system browser.
      params.allowpopups = 'true'
      params.nodeintegration = 'false'
      delete params.disablewebsecurity
      delete params.preload
    })

    host.on('did-attach-webview', (_event, guest) => {
      const p = [...this.previews.values()].find(x => x.ready?.session === guest.session && x.attached && !x.guest)
      if (!p?.ready) { guest.close(); return } // closed between the two events
      this.adopt(p, p.ready.root, guest)
    })
  }

  private adopt(p: Preview, root: LocalRoot, guest: WebContents): void {
    p.guest = guest
    guest.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    guest.once('destroyed', () => {
      if (!this.isCurrent(p)) return
      this.end(p.partition)
      if (!p.host.isDestroyed()) this.reporter.gone(p.partition)
    })
    const navigate = (event: { preventDefault(): void }, url: string): void => {
      const d = decideNavigation(url, root.id)
      if (d.kind === 'allow') return
      event.preventDefault()
      if (d.kind === 'external') openExternal(d.url)
      else this.block(p, url, d.reason)
    }
    guest.setWindowOpenHandler(({ url }) => {
      const d = decideNavigation(url, root.id)
      if (d.kind === 'external') openExternal(d.url)
      return { action: 'deny' }
    })
    // What Chromium refused before any request (file:, and what the page's policy does not allow): only its log tells.
    guest.on('console-message', event => {
      const blocked = event.level === 'error' ? consoleBlock(event.message, root.id) : undefined
      if (blocked) this.block(p, blocked.url, blocked.reason)
    })
    guest.on('will-navigate', (event, url) => navigate(event, url))
    guest.on('will-redirect', (event, url) => navigate(event, url))
    // A page that asks "leave site?" must not hold the preview (a reload for the live update, a closing tab).
    guest.on('will-prevent-unload', event => { event.preventDefault() })
    guest.on('before-input-event', (_event, input) => {
      if (input.type !== 'keyDown') return
      if (!input.control && !input.meta && !input.alt && !/^F\d+$/.test(input.key)) return // typing stays in the page
      if (!p.host.isDestroyed()) this.reporter.key({ partition: p.partition, key: input.key, code: input.code, control: input.control, shift: input.shift, alt: input.alt, meta: input.meta })
    })
    this.followLoads(p, root, guest)
  }

  /** Tells which local file shows, or why none does: the renderer never reads an internal address. */
  private followLoads(p: Preview, root: LocalRoot, guest: WebContents): void {
    const tell = (loaded: { path: string } | { problem: PreviewLoaded['problem'] }): void => {
      if (this.isCurrent(p) && !p.host.isDestroyed()) this.reporter.loaded({ partition: p.partition, ...loaded } as PreviewLoaded)
    }
    const pathOf = (url: string): string | undefined => {
      const real = pathOfAddress(root, url)
      return real === undefined ? undefined : asSpelled(root, real)
    }
    guest.on('did-start-navigation', details => {
      if (details.isMainFrame && !details.isSameDocument) p.loading = { url: withoutHash(details.url), refusal: undefined }
    })
    const failed = (url: string, why: string): void => {
      const refusal = p.loading.url === withoutHash(url) ? p.loading.refusal : undefined
      const path = pathOf(url) ?? ''
      tell({ problem: refusal ? pageProblem(refusal, path) : { kind: 'failed', title: 'Não foi possível abrir a página', text: why } })
    }
    guest.on('did-navigate', (_event, url, status) => {
      if (status >= 400) { failed(url, `Resposta ${status}.`); return }
      const path = pathOf(url)
      tell(path === undefined ? { problem: undefined } : { path })
    })
    guest.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      // -3: the load was aborted by a newer one (a reload, a navigation): not a failure.
      if (isMainFrame && code !== -3) failed(url, `${description} (${code})`)
    })
  }
}

/** Hooks one app window: its webviews become isolated previews (and nothing else may be a webview). */
export function guardHtmlPreviews(host: WebContents, previews: HtmlPreviews): void {
  previews.guard(host)
}

/** The guests of this app (tests count and read them). */
export function isPreviewGuest(wc: WebContents): boolean {
  return wc.getType() === 'webview'
}

/** http(s) only (the policy already chose it): looked up on `shell` at call time. */
function openExternal(url: string): void {
  if (!/^https?:\/\//i.test(url)) return
  void Promise.resolve(shell.openExternal(url)).catch(() => { /* no browser to open: nothing to tell the page */ })
}

/**
 * "Abrir no navegador": the page's file with the system's program for it (the browser, normally). Only an existing web page
 * file: the path is never interpreted and nothing else is spawned.
 */
export async function openHtmlInBrowser(path: unknown): Promise<{ ok: true } | { ok: false; message: string }> {
  if (typeof path !== 'string' || !isAbsolute(path) || !isHtmlPath(path)) return { ok: false, message: 'Só abro páginas .html.' }
  try { if (!statSync(path).isFile()) return { ok: false, message: 'Não é um arquivo.' } } catch { return { ok: false, message: 'O arquivo não existe mais.' } }
  const err = await shell.openPath(path)
  return err ? { ok: false, message: err } : { ok: true }
}
