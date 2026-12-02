// Answers the requests of one folder's pages: Request in, Response out, as `protocol.handle` wants it but with no Electron here.
// Every answer carries the headers of headers.ts. Every refused path gets the same empty 404: whether something exists outside
// the folder, or under a forbidden name, is never told to the page.
import type { FileHandle } from 'node:fs/promises'
import { openLocalFile, type LocalFile, type LocalFileDeps, type LocalRoot } from './files.ts'
import { baseHeaders, mimeOf, rangeOf, type LocalPageNetwork } from './headers.ts'
import { Refused, type Refusal } from './refusal.ts'

export interface LocalPageHandlerOptions {
  network: LocalPageNetwork
  /** A file was served (its real path): what the live reload watches. */
  onServed?: (path: string) => void
  /** A request was refused: the address asked (cut short) and why. Never any content. */
  onRefused?: (refused: { url: string; reason: Refusal }) => void
  deps?: Partial<LocalFileDeps>
}

/** Read per pull, and nothing is read before Chromium pulls (highWaterMark 0). */
const CHUNK = 16 * 1024
const MAX_REPORTED_URL = 300

/**
 * Answers of one folder's handler under way at once: a file being opened, or a body not yet read to its end. Each holds a file
 * handle, and Chromium pulls a body into its own buffer (about half a megabyte) whether the page reads it or not: a page can
 * ask without ever reading. A small file is read to its end at once and frees its place; only bodies larger than that buffer
 * that the page leaves unread keep one.
 */
export const MAX_OPEN_ANSWERS = 64
/**
 * Requests that wait for a place, in order (a gallery asks for hundreds of images at once). They hold no handle. Past this
 * too the answer is 503, with the same headers as any other; a request given up leaves the line.
 */
export const MAX_WAITING_ANSWERS = 512

/** `start..end` of the file, read as the page takes it. The handle closes at the end, on an error, and as soon as anyone gives up. */
function bodyOf(handle: FileHandle, start: number, end: number, root: LocalRoot, signal: AbortSignal, release: () => void): ReadableStream<Uint8Array> {
  let position = start
  let finished = false
  let forget = (): void => {}
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const finish = (): void => {
    if (finished) return
    finished = true
    release()
    forget()
    signal.removeEventListener('abort', stop)
    void handle.close().catch(() => { /* already closed */ })
  }
  /** Drops what is still queued too. */
  const stop = (): void => {
    if (finished) return
    finish()
    controller.error(new Error('stopped'))
  }
  const body = new ReadableStream<Uint8Array>({
    start(c) { controller = c },
    async pull(c) {
      try {
        const chunk = new Uint8Array(Math.min(CHUNK, end - position + 1))
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, position)
        if (finished) return // stopped while it was reading
        position += bytesRead
        if (bytesRead > 0) c.enqueue(chunk.subarray(0, bytesRead))
        // 0 bytes: the file shrank meanwhile.
        if (bytesRead === 0 || position > end) { finish(); c.close() }
      } catch (err) {
        if (finished) return
        finish()
        c.error(err)
      }
    },
    cancel: finish,
  }, { highWaterMark: 0 })
  forget = root.whenRevoked(stop)
  if (signal.aborted) stop()
  else if (!finished) signal.addEventListener('abort', stop, { once: true })
  return body
}

/** The handler of one folder. */
export type LocalPageHandler = ((request: Request) => Promise<Response>) & {
  /** Chromium says the page gave up on a request for `url`: if it is waiting for a place, it leaves the line. */
  abandon(url: string): void
}

export function createLocalPageHandler(root: LocalRoot, opts: LocalPageHandlerOptions): LocalPageHandler {
  const base = baseHeaders(opts.network)

  const refuse = (request: Request, status: number, reason: Refusal, headers: Record<string, string> = {}): Response => {
    try { opts.onRefused?.({ url: request.url.slice(0, MAX_REPORTED_URL), reason }) } catch { /* a listener never changes the answer */ }
    return new Response(null, { status, headers: { ...base, 'content-type': 'text/plain; charset=utf-8', ...headers } })
  }

  const open = async (request: Request): Promise<LocalFile | Refusal> => {
    try {
      return await openLocalFile(root, request.url, opts.deps)
    } catch (err) {
      return err instanceof Refused ? err.reason : 'error'
    }
  }

  type Turn = 'go' | 'aborted' | 'revoked'
  interface Waiter { url: string; leave(turn: Turn): void }
  let underWay = 0
  /** Who waits for a place, first come first served: each is woken with the place already its own, or with why not. */
  const waiting = new Set<Waiter>()
  /** Requests of each address in this handler, waiting or under way: what `abandon` needs to know which one was given up. */
  const live = new Map<string, number>()
  const enter = (url: string): void => { live.set(url, (live.get(url) ?? 0) + 1) }
  const exit = (url: string): void => { const n = (live.get(url) ?? 1) - 1; if (n > 0) live.set(url, n); else live.delete(url) }

  /** A place freed goes straight to the first in line, so nobody arriving later overtakes it. */
  const free = (): void => {
    const next = waiting.values().next()
    if (next.done) { underWay--; return }
    next.value.leave('go')
  }

  const place = (request: Request): Promise<Turn | 'busy'> | Turn | 'busy' => {
    const { signal, url } = request
    if (root.revoked) return 'revoked'
    if (signal.aborted) return 'aborted'
    if (underWay < MAX_OPEN_ANSWERS) { underWay++; return 'go' }
    if (waiting.size >= MAX_WAITING_ANSWERS) return 'busy'
    return new Promise(resolve => {
      let forget = (): void => {}
      const waiter: Waiter = {
        url,
        leave: turn => {
          if (!waiting.delete(waiter)) return // already woken
          signal.removeEventListener('abort', onAbort)
          forget()
          resolve(turn)
        },
      }
      const onAbort = (): void => waiter.leave('aborted')
      waiting.add(waiter)
      signal.addEventListener('abort', onAbort, { once: true })
      forget = root.whenRevoked(() => waiter.leave('revoked'))
    })
  }

  const handler = async (request: Request): Promise<Response> => {
    const { method, url } = request
    if (method !== 'GET' && method !== 'HEAD') return refuse(request, 405, 'method', { allow: 'GET, HEAD' })
    enter(url)
    const turn = await place(request)
    if (turn !== 'go') {
      exit(url)
      return turn === 'busy' ? refuse(request, 503, 'busy', { 'retry-after': '1' }) : refuse(request, 404, turn)
    }
    let released = false
    const release = (): void => { if (!released) { released = true; exit(url); free() } }
    const answer = await respond(request, release).catch(err => { release(); throw err })
    if (!answer.streaming) release()
    return answer.response
  }

  /**
   * The page gave up on `url` (Chromium tells webRequest; the Request handed to `protocol.handle` is never aborted). It leaves
   * the line, unless another request for the same address is in the handler too: then which one was given up is unknown,
   * and both stay (one answered for nothing, its body dropped at once).
   */
  const abandon = (url: string): void => {
    if (live.get(url) !== 1) return
    for (const w of waiting) if (w.url === url) { w.leave('aborted'); return }
  }

  return Object.assign(handler, { abandon })

  /** `release` is the stream's to call when it streams; otherwise the caller calls it as soon as this answers. */
  async function respond(request: Request, release: () => void): Promise<{ response: Response; streaming: boolean }> {
    const { method, signal } = request
    const plain = (response: Response): { response: Response; streaming: boolean } => ({ response, streaming: false })
    const file = await open(request)
    if (typeof file === 'string') return plain(refuse(request, 404, file))

    const { handle, size } = file
    const gone = root.revoked ? 'revoked' : signal.aborted ? 'aborted' : undefined
    const range = method === 'GET' ? rangeOf(request.headers.get('range'), size) : undefined // a range means nothing to HEAD
    const { start, end } = typeof range === 'object' ? range : { start: 0, end: size - 1 }
    const streams = !gone && range !== 'unsatisfiable' && method === 'GET' && size > 0
    if (!streams) await handle.close().catch(() => { /* nothing was read from it */ })
    if (gone) return plain(refuse(request, 404, gone))
    if (range === 'unsatisfiable') return plain(refuse(request, 416, 'range', { 'content-range': `bytes */${size}`, 'accept-ranges': 'bytes' }))

    try { opts.onServed?.(file.path) } catch { /* a listener never changes the answer (nor leaks the handle) */ }
    const headers: Record<string, string> = {
      ...base,
      'content-type': mimeOf(file.name),
      'accept-ranges': 'bytes',
      'content-length': String(end - start + 1),
      ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
    }
    if (!streams) return plain(new Response(null, { status: range ? 206 : 200, headers }))
    return { response: new Response(bodyOf(handle, start, end, root, signal, release), { status: range ? 206 : 200, headers }), streaming: true }
  }
}
