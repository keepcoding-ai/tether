// The file tabs' sessions (design "tether-browser-file", M2b): a page of a folder of this computer opens in a session of its own,
// one per (real folder, owner), made when the first tab of that pair opens and revoked when its last tab closes. The page is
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
import { randomBytes } from 'node:crypto'
import { session as electronSession, type Session } from 'electron'
import { addressOfPath, LOCAL_PAGE_SCHEME, parseAddress } from '../../app/main/local-page/address.ts'
import { openLocalFile, openLocalRoot, type LocalFileDeps, type LocalRoot } from '../../app/main/local-page/files.ts'
import { createLocalPageHandler, type LocalPageHandler } from '../../app/main/local-page/handler.ts'
import { pathsOf } from '../../app/main/local-page/path-rules.ts'
import { Refused, type Refusal } from '../../app/main/local-page/refusal.ts'
import { fileRequestAllowed } from './file-rules.ts'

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
  /**
   * An agent's folder: whether the person's yes (or her earlier "always") is in force while this (folder, owner) stays open. A
   * second tab of the same pair (a popup of the folder) needs no new question; a folder opened again (its tabs all closed) asks.
   */
  readonly allowed: boolean
  allow(): void
  /** The internal address of a path of the folder, or undefined when it is outside or its name is refused. */
  addressOf(path: string): string | undefined
  /** The path an internal address names, spelled by the path the folder was opened by; undefined when it is not one of its. */
  pathOf(url: string): string | undefined
  /** Why the file of `url` would not be served (the disk is asked), or undefined when it would. */
  check(url: string): Promise<Refusal | undefined>
  /** Follows what the handler refused (the address cut short and why). */
  onRefused(listener: (url: string, reason: Refusal) => void): () => void
  release(): void
}

const fold = (path: string): string => (process.platform === 'win32' || process.platform === 'darwin' ? path.toLowerCase() : path)

class Folder {
  readonly partition = `tether-file-${randomBytes(8).toString('hex')}`
  readonly root: LocalRoot
  readonly key: string
  refs = 0
  allowed = false
  ready: Promise<void> = Promise.resolve()
  session: Session | undefined
  handler: LocalPageHandler | undefined
  readonly listeners = new Set<(url: string, reason: Refusal) => void>()

  constructor(root: LocalRoot, key: string) {
    this.root = root
    this.key = key
  }
}

export interface FileSessionsOptions {
  log(msg: string): void
  /** Replaced only by the tests (local-page/files.ts). */
  deps?: Partial<LocalFileDeps>
}

export class FileSessions {
  private readonly folders = new Map<string, Folder>()
  private sink: Promise<number> | undefined
  private sinkServer: Server | undefined
  private none: Session | undefined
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
   * A hold on the folder `dir` for `owner` (file-rules.ts `ownerKeyOf`): the open one of that pair, or a new one. Throws Refused
   * when the folder may not be opened (local-page/files.ts `openLocalRoot`: a drive's root, the person's folder or above, a
   * network path, a name that is refused...).
   */
  async acquire(dir: string, owner: string): Promise<FileFolder> {
    if (this.disposed) throw new Refused('revoked')
    const root = await openLocalRoot(dir, this.opts.deps)
    if (this.disposed) { root.revoke(); throw new Refused('revoked') }
    const key = `${owner}\n${fold(root.path)}`
    let folder = this.folders.get(key)
    if (folder && !folder.root.revoked) {
      root.revoke() // the open one serves it
    } else {
      folder = new Folder(root, key)
      this.folders.set(key, folder)
      const made = folder
      made.ready = this.setUp(made).catch(err => { this.drop(made); throw err })
    }
    folder.refs++
    try {
      await folder.ready
    } catch (err) {
      folder.refs--
      throw err instanceof Refused ? err : new Refused('error')
    }
    if (folder.root.revoked) throw new Refused('revoked')
    return this.handleOf(folder)
  }

  /** The partition of a tab with no folder, locked once. */
  noFolderPartition(): string {
    if (!this.none) {
      const ses = electronSession.fromPartition(NO_FOLDER_PARTITION, { cache: false })
      lockSession(ses)
      ses.webRequest.onBeforeRequest((_d, callback) => callback({ cancel: true }))
      ses.protocol.handle('file', () => Response.error())
      this.none = ses
    }
    return NO_FOLDER_PARTITION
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
      session: folder.session!,
      get revoked() { return root.revoked },
      realPath: root.path,
      get allowed() { return folder.allowed },
      allow: () => { folder.allowed = true },
      addressOf: path => addressOfPath(root, path),
      pathOf: url => {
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
    const ses = electronSession.fromPartition(folder.partition, { cache: false })
    folder.session = ses
    lockSession(ses)
    const { root } = folder
    ses.webRequest.onBeforeRequest((details, callback) => {
      if (!root.revoked && fileRequestAllowed(details.url, root.id)) { callback({}); return }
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
    void ses.closeAllConnections().catch(() => {})
    void ses.clearStorageData().catch(() => {})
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

/** Once per session: every permission refused, downloads cancelled, no spell checking. */
function lockSession(ses: Session): void {
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false)) // `openExternal` (mailto: and the like) included
  ses.setPermissionCheckHandler(() => false)
  ses.setDevicePermissionHandler(() => false)
  ses.setDisplayMediaRequestHandler((_req, callback) => callback({}))
  ses.setSpellCheckerEnabled(false)
  ses.on('will-download', event => { event.preventDefault() })
}
