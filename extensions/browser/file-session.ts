// The file tabs' sessions (design "tether-browser-file", M2b): a page of a folder of this computer opens in a session of its own,
// one per (real folder, owner), its session made only once the page is checked and the person said yes (`open()`), and revoked when its last tab closes. The page is
// served from `tether-file://<id>/…` by app/main/local-page (the same base as the HTML preview), in the `offline` mode, and the
// session holds it in (the configuration proven in .tmp/browser-file-spike2, "A menor configuração que passou"):
//   - in memory (a fresh random partition, no `persist:`, no HTTP cache): nothing shared with the web tabs, another folder or
//     another owner, and nothing left on disk;
//   - the handler answers only that folder's files (names, links and the open handle checked: local-page/files.ts), with the
//     CSP and `Connection-Allowlist: (response-origin)` of every answer (local-page/headers.ts);
//   - webRequest cancels everything but the folder's own addresses, `data:`, its own `blob:` and the blank and error pages
//     (file-rules.ts); `file:` is refused by its own handler too (webRequest does not see what workers ask);
//   - every connection goes to a closed proxy (a socket of this process that drops each one, `<-loopback>`), so what webRequest
//     never sees (WebTransport, TURN over TCP, a shared worker's WebSocket) goes nowhere either; each tab's WebRTC sends no UDP
//     outside the proxy (the registry sets it per page);
//   - every permission is refused, downloads are cancelled, spell checking is off. Sandbox and web security are the surfaces'
//     locked preferences (app/main/surface-rules.ts).
// Internet per folder is NOT offered: WebRTC and dns-prefetch are not proven in that mode.
import { createServer, type Server } from 'node:net'
import { createHash } from 'node:crypto'
import electron, { type OnBeforeRequestListenerDetails, type Session } from 'electron'
import { decidePdfViewer } from '../../app/main/html-preview-policy.ts'
import { addressOfPath, LOCAL_PAGE_SCHEME, parseAddress } from '../../app/main/local-page/address.ts'
import { openLocalFile, openLocalRoot, openLoneFile, type LocalFileDeps, type LocalRoot } from '../../app/main/local-page/files.ts'
import { createLocalPageHandler, type LocalPageHandler } from '../../app/main/local-page/handler.ts'
import { pathsOf } from '../../app/main/local-page/path-rules.ts'
import { Refused, type Refusal } from '../../app/main/local-page/refusal.ts'
import { fileRequestAllowed, isOwnAddress } from './file-rules.ts'
import { isBeingOwned } from './tab-rules.ts'

/** The partition of a tab with no folder (a refused one, a missing file): it loads nothing, and would let nothing through. */
export const NO_FOLDER_PARTITION = 'tether-file-none'

/** One tab's hold on a folder: release it when the tab goes (once; a second call does nothing). */
export interface FileFolder {
  /** The folder's internal id (the host of its addresses). */
  readonly id: string
  readonly partition: string
  readonly session: Session
  readonly revoked: boolean
  /** The real folder (links resolved): what the agents' folder question names (file-folder.ts). */
  readonly realPath: string
  /** One file served alone: `realPath` is the file, and nothing beside it is served. */
  readonly alone?: true
  /**
   * An agent's folder: whether the person's yes (or her earlier "always") is in force while this (folder, owner) stays open. A
   * second tab of the same pair (a popup of the folder) needs no new question; a folder opened again (its tabs all closed) asks.
   */
  readonly allowed: boolean
  allow(): void
  /** Makes the session (once the folder is allowed and its page checked): nothing is made before, so a refusal leaves nothing behind. Throws Refused. */
  open(): Promise<void>
  /** The internal address of a path of the folder, or undefined when it is outside or its name is refused. */
  addressOf(path: string): string | undefined
  /** The path an internal address names, spelled by the path the folder was opened by; undefined when it is not one of its. */
  pathOf(url: string): string | undefined
  /** Why the file of `url` would not be served (the disk is asked), or undefined when it would. */
  check(url: string): Promise<Refusal | undefined>
  /** Follows what the handler refused (the address cut short and why). */
  onRefused(listener: (url: string, reason: Refusal) => void): () => void
  /** The page `webContentsId` shows `url` now (undefined: none): what lets the browser's own PDF viewer in, for a being's PDF. */
  showing(webContentsId: number, url: string | undefined): void
  release(): void
}

const fold = (path: string): string => (process.platform === 'win32' || process.platform === 'darwin' ? path.toLowerCase() : path)

class Folder {
  /** The same pair gets the same partition every time: Electron keeps one session for it, however many times it opens. */
  readonly partition: string
  opened = false
  readonly root: LocalRoot
  readonly key: string
  refs = 0
  allowed = false
  ready: Promise<void> = Promise.resolve()
  session: Session | undefined
  handler: LocalPageHandler | undefined
  /** The document each page of a being's folder last loaded; undefined for anybody else's, whose pages are never a PDF. */
  readonly documents: Map<number, string> | undefined
  readonly listeners = new Set<(url: string, reason: Refusal) => void>()

  constructor(root: LocalRoot, key: string, viewer: boolean) {
    this.documents = viewer ? new Map() : undefined
    this.root = root
    this.key = key
    this.partition = `tether-file-${createHash('sha256').update(key).digest('hex').slice(0, 24)}`
  }
}

export interface FileSessionsOptions {
  log(msg: string): void
  /** Replaced only by the tests (local-page/files.ts). */
  deps?: Partial<LocalFileDeps>
  /** Replaced only by the tests (no Electron): where a partition's session comes from. */
  fromPartition?(partition: string, options: { cache: boolean }): Session
}

export class FileSessions {
  private readonly folders = new Map<string, Folder>()
  private sink: Promise<number> | undefined
  private sinkServer: Server | undefined
  private none: Session | undefined
  private readonly locked = new WeakSet<Session>()
  /** The emptying of a partition's last session: its next one waits for it. */
  private readonly emptying = new Map<string, Promise<void>>()
  /** Sessions made (tests). */
  made = 0
  private disposed = false
  private readonly opts: FileSessionsOptions
  /** Tests: requests the sessions cancelled, and connections that reached the closed proxy. */
  blocked = 0
  sinkConnections = 0

  constructor(opts: FileSessionsOptions) {
    this.opts = opts
  }

  /** Folders open (each with its session). */
  get size(): number { return this.folders.size }

  /** Ids of the folders open (tests). */
  ids(): string[] { return [...this.folders.values()].map(f => f.root.id) }

  /**
   * A hold on the folder `dir` for `owner` (file-rules.ts `ownerKeyOf`) and the agent's `slot` (none for the person): the open one
   * of that pair, or a new one, with no session yet (`open()`). Throws Refused
   * when the folder may not be opened (local-page/files.ts `openLocalRoot`: a drive's root, the person's folder or above, a
   * network path, a name that is refused...).
   */
  async acquire(dir: string, owner: string, slot = ''): Promise<FileFolder> {
    if (this.disposed) throw new Refused('revoked')
    return this.hold(await openLocalRoot(dir, this.opts.deps), owner, slot)
  }

  /** The same for one file served alone (local-page/files.ts `openLoneFile`): nothing beside it is served. Throws Refused. */
  async acquireAlone(path: string, owner: string, slot = ''): Promise<FileFolder> {
    if (this.disposed) throw new Refused('revoked')
    return this.hold(await openLoneFile(path, this.opts.deps), owner, slot)
  }

  private hold(root: LocalRoot, owner: string, slot: string): FileFolder {
    if (this.disposed) { root.revoke(); throw new Refused('revoked') }
    const key = `${owner}\n${slot}\n${fold(root.path)}${root.only === undefined ? '' : '\nalone'}`
    let folder = this.folders.get(key)
    if (folder && !folder.root.revoked) {
      root.revoke() // the open one serves it
    } else {
      folder = new Folder(root, key, isBeingOwned(slot))
      this.folders.set(key, folder)
    }
    folder.refs++
    return this.handleOf(folder)
  }

  /** The partition of a tab with no folder, locked once. */
  noFolderPartition(): string {
    if (!this.none) {
      const ses = this.sessionOf(NO_FOLDER_PARTITION)
      this.lock(ses)
      ses.webRequest.onBeforeRequest((_d, callback) => callback({ cancel: true }))
      ses.protocol.handle('file', () => Response.error())
      this.none = ses
    }
    return NO_FOLDER_PARTITION
  }

  private sessionOf(partition: string): Session {
    this.made++
    return (this.opts.fromPartition ?? ((p, o) => electron.session.fromPartition(p, o)))(partition, { cache: false })
  }

  dispose(): void {
    this.disposed = true
    for (const f of [...this.folders.values()]) this.drop(f)
    this.sinkServer?.close()
    this.sinkServer = undefined
  }

  private handleOf(folder: Folder): FileFolder {
    let released = false
    const { root } = folder
    return {
      id: root.id,
      partition: folder.partition,
      get session() { return folder.session! },
      get revoked() { return root.revoked },
      realPath: root.path,
      get allowed() { return folder.allowed },
      allow: () => { folder.allowed = true },
      open: async () => {
        if (folder.root.revoked) throw new Refused('revoked')
        if (!folder.opened) {
          folder.opened = true
          folder.ready = this.setUp(folder).catch(err => { this.drop(folder); throw err })
        }
        try { await folder.ready } catch (err) { throw err instanceof Refused ? err : new Refused('error') }
        if (folder.root.revoked) throw new Refused('revoked')
      },
      ...(root.only === undefined ? {} : { alone: true as const }),
      addressOf: path => (root.only === undefined ? addressOfPath(root, path) : `${LOCAL_PAGE_SCHEME}://${root.id}/${root.only}`),
      pathOf: url => {
        if (root.only !== undefined) return isOwnAddress(url, root.id) ? root.askedPath : undefined
        try { return pathsOf(process.platform).join(root.askedPath, ...parseAddress(url, root.id)) } catch { return undefined }
      },
      check: async url => {
        try {
          const file = await openLocalFile(root, url, this.opts.deps)
          await file.handle.close().catch(() => { /* nothing was read */ })
          return undefined
        } catch (err) {
          return err instanceof Refused ? err.reason : 'error'
        }
      },
      onRefused: listener => {
        folder.listeners.add(listener)
        return () => { folder.listeners.delete(listener) }
      },
      showing: (page, url) => { if (url === undefined) folder.documents?.delete(page); else folder.documents?.set(page, url) },
      release: () => {
        if (released) return
        released = true
        if (--folder.refs <= 0) this.drop(folder)
      },
    }
  }

  /** The folder's session, its handler and its closed proxy, before any tab can load. */
  private async setUp(folder: Folder): Promise<void> {
    const port = await this.sinkPort()
    await this.emptying.get(folder.partition)
    const ses = this.sessionOf(folder.partition)
    folder.session = ses
    this.lock(ses)
    // The same session as an earlier one of this pair: what that one left is taken off first.
    for (const scheme of ['file', LOCAL_PAGE_SCHEME]) { try { ses.protocol.unhandle(scheme) } catch { /* nothing was there */ } }
    const { root } = folder
    ses.webRequest.onBeforeRequest((details, callback) => {
      if (!root.revoked && fileRequestAllowed(details.url, root.id)) { callback({}); return }
      if (!root.revoked && isPdfViewer(folder, details)) { callback({}); return }
      this.blocked++
      callback({ cancel: true })
    })
    // The request handed to the handler is never aborted when the page gives up on it; Chromium tells this instead.
    ses.webRequest.onErrorOccurred(details => {
      if (details.error === 'net::ERR_ABORTED' && details.url.startsWith(`${LOCAL_PAGE_SCHEME}:`)) folder.handler?.abandon(details.url)
    })
    // Behind the filter above, which does not see what workers ask.
    ses.protocol.handle('file', () => { this.blocked++; return Response.error() })
    const handler = createLocalPageHandler(root, {
      network: 'offline',
      onRefused: ({ url, reason }) => { for (const l of [...folder.listeners]) { try { l(url, reason) } catch { /* the listener's own */ } } },
      ...(this.opts.deps ? { deps: this.opts.deps } : {}),
    })
    folder.handler = handler
    ses.protocol.handle(LOCAL_PAGE_SCHEME, handler)
    await ses.setProxy({ mode: 'fixed_servers', proxyRules: `127.0.0.1:${port}`, proxyBypassRules: '<-loopback>' })
    await ses.closeAllConnections()
  }

  /** The last tab of the pair went (or the setup failed): the folder is revoked and its session emptied. */
  private drop(folder: Folder): void {
    if (this.folders.get(folder.key) === folder) this.folders.delete(folder.key)
    if (folder.root.revoked) return
    folder.root.revoke()
    folder.listeners.clear()
    const ses = folder.session
    if (!ses) return
    try { ses.protocol.unhandle(LOCAL_PAGE_SCHEME) } catch { /* the app is leaving */ }
    const done = Promise.all([ses.closeAllConnections().catch(() => {}), ses.clearStorageData().catch(() => {})]).then(() => {
      if (this.emptying.get(folder.partition) === done) this.emptying.delete(folder.partition)
    })
    this.emptying.set(folder.partition, done)
  }

  /** Once per session (the partition comes back): every permission refused, downloads cancelled, no spell checking. */
  private lock(ses: Session): void {
    if (this.locked.has(ses)) return
    this.locked.add(ses)
    lockSession(ses)
  }

  /** The closed proxy: one socket of this process for every folder, which drops every connection at once. */
  private sinkPort(): Promise<number> {
    this.sink ??= new Promise<number>((resolve, reject) => {
      const server = createServer(socket => {
        this.sinkConnections++
        socket.on('error', () => {})
        socket.destroy()
      })
      server.maxConnections = 64
      server.once('error', err => { this.sink = undefined; reject(err) })
      server.listen({ host: '127.0.0.1', port: 0 }, () => {
        this.sinkServer = server
        server.unref()
        const address = server.address()
        resolve(typeof address === 'object' && address ? address.port : 0)
      })
    })
    return this.sink
  }
}

/** Whether a request is the browser's own PDF viewer at work in a page that is itself a PDF of the folder (html-preview-policy.ts). */
function isPdfViewer(folder: Folder, r: OnBeforeRequestListenerDetails): boolean {
  const page = r.webContentsId === undefined ? undefined : folder.documents?.get(r.webContentsId)
  if (page === undefined) return false
  let frame: string | undefined
  try { frame = r.frame?.url } catch { /* the frame is gone */ }
  return decidePdfViewer({ url: r.url, resourceType: r.resourceType, page, frame }, folder.root.id)
}

/** Once per session: every permission refused, downloads cancelled, no spell checking. */
function lockSession(ses: Session): void {
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false)) // `openExternal` (mailto: and the like) included
  ses.setPermissionCheckHandler(() => false)
  ses.setDevicePermissionHandler(() => false)
  ses.setDisplayMediaRequestHandler((_req, callback) => callback({}))
  ses.setSpellCheckerEnabled(false)
  ses.on('will-download', event => { event.preventDefault() })
}
