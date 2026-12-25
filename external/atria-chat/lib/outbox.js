// @ts-check
// The file where the being writes on its own: lines of { at, text }. Read-only here, and nothing in it is trusted.
import { open, stat } from 'node:fs/promises'
import { plain } from './text.js'

const OPENING_LINES = 10
const OPENING_BYTES = 1024 * 1024

/** @typedef {{ at: string, text: string }} Message */

/** @param {string} line @returns {Message | undefined} */
export function outboxMessage(line) {
  try {
    const { at, text } = JSON.parse(line)
    if (typeof text !== 'string') return
    const clean = plain(text)
    if (!clean.trim()) return
    const date = new Date(typeof at === 'string' ? at : NaN)
    return { at: (Number.isNaN(date.getTime()) ? new Date() : date).toISOString(), text: clean }
  } catch {}
}

/**
 * The messages of the complete lines after an offset, and the offset after the last of those lines.
 * @param {string} path @param {number} from @param {number} [tail] of more bytes than this, only the end is read
 */
export async function readOutbox(path, from, tail = Infinity) {
  let size
  try {
    size = (await stat(path)).size
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return { messages: [], offset: 0 }
    throw err
  }
  if (size === from) return { messages: [], offset: from }
  if (size < from) from = 0 // a smaller file is a new one
  const cut = size - from > tail
  const start = cut ? size - tail : from
  const file = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(size - start)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start)
    const bytes = buffer.subarray(0, bytesRead)
    const first = cut ? bytes.indexOf(10) + 1 : 0 // a cut read begins inside a line
    const end = Math.max(first, bytes.lastIndexOf(10) + 1)
    const messages = bytes.subarray(first, end).toString('utf8').split('\n').map(outboxMessage).filter(m => m !== undefined)
    return { messages, offset: start + end }
  } finally {
    await file.close()
  }
}

/**
 * Follows the file: first its last lines, then each new one.
 * @param {{ path(): string, onMessage(message: Message): void, onError(err: Error): void, every?: number }} options
 */
export function watchOutbox({ path, onMessage, onError, every = 1000 }) {
  /** @type {string | undefined} */
  let current
  let offset = 0
  let busy = false
  let disposed = false
  let lastError = ''
  const poll = async () => {
    if (busy) return
    busy = true
    try {
      const file = path()
      const opening = file !== current
      const read = await readOutbox(file, opening ? 0 : offset, opening ? OPENING_BYTES : Infinity)
      if (disposed) return
      current = file
      offset = read.offset
      lastError = ''
      for (const message of opening ? read.messages.slice(-OPENING_LINES) : read.messages) onMessage(message)
    } catch (err) {
      const error = /** @type {Error} */ (err)
      if (error.message !== lastError) onError(error)
      lastError = error.message
    } finally {
      busy = false
    }
  }
  const timer = setInterval(poll, every)
  timer.unref()
  void poll()
  return { dispose: () => { disposed = true; clearInterval(timer) } }
}
