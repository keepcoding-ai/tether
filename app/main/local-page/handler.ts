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

const CHUNK = 64 * 1024
const MAX_REPORTED_URL = 300

/**
 * Answers of one folder's handler under way at once: a file being opened, or a body the page has not read to its end. Each
 * holds a file handle and up to CHUNK bytes read ahead in the main process, and a page can ask without ever reading. Past the
 * limit the answer is 503 (with the same headers as any other) until some finish. Far above what a page loads at once.
 */
export const MAX_OPEN_ANSWERS = 256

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
  })
  forget = root.whenRevoked(stop)
  if (signal.aborted) stop()
  else if (!finished) signal.addEventListener('abort', stop, { once: true })
  return body
}

/** The handler of one folder. */
export function createLocalPageHandler(root: LocalRoot, opts: LocalPageHandlerOptions): (request: Request) => Promise<Response> {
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

  let underWay = 0

  return async request => {
    const { method } = request
    if (method !== 'GET' && method !== 'HEAD') return refuse(request, 405, 'method', { allow: 'GET, HEAD' })
    if (underWay >= MAX_OPEN_ANSWERS) return refuse(request, 503, 'busy', { 'retry-after': '1' })
    underWay++
    let released = false
    const release = (): void => { if (!released) { released = true; underWay-- } }
    const answer = await respond(request, release).catch(err => { release(); throw err })
    if (!answer.streaming) release()
    return answer.response
  }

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
