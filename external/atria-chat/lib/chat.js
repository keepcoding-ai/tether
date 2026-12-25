// @ts-check
// The conversation: the list of messages, and the turns of the person sent one after another.
import { readFile } from 'node:fs/promises'
import { say } from './say.js'
import { baseUrl, envelope, plain, validInput } from './text.js'

const MAX_ITEMS = 500
const DELTA_MS = 100

/**
 * @typedef {{ id: string, from: 'person' | 'atria', text: string, at: string, unprompted?: true,
 *   state: 'waiting' | 'streaming' | 'done' | 'error', error?: string }} Item
 * @typedef {{ url: string, sessionId: string }} Session
 */

/**
 * The session the chat verb saved for this daemon, if any. The file is only read.
 * @param {string} file @param {string} url @returns {Promise<string | undefined>}
 */
export async function savedSession(file, url) {
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'))
    if (typeof saved.url === 'string' && baseUrl(saved.url) === url && typeof saved.sessionId === 'string') return saved.sessionId || undefined
  } catch {} // missing or half written: the same as none
}

/**
 * @param {{
 *   setting(key: 'url' | 'stateFile' | 'speaker'): string,
 *   lastSession: { get(): Session | undefined, set(session: Session): void },
 *   emit(item: Item): void,
 * }} options
 */
export function createChat({ setting, lastSession, emit }) {
  /** @type {Item[]} */
  const items = []
  const abort = new AbortController()
  let nextId = 1
  let queue = Promise.resolve()

  /** @param {Omit<Item, 'id'>} fields */
  const add = fields => {
    const item = { id: String(nextId++), ...fields }
    items.push(item)
    if (items.length > MAX_ITEMS) items.shift()
    emit({ ...item })
    return item
  }

  /** @param {Item} item @param {string} text */
  const answer = async (item, text) => {
    /** @type {NodeJS.Timeout | undefined} */
    let timer
    const onDelta = (/** @type {string} */ delta) => {
      item.text += plain(delta)
      item.state = 'streaming'
      timer ??= setTimeout(() => { timer = undefined; emit({ ...item }) }, DELTA_MS)
    }
    try {
      const url = baseUrl(setting('url'))
      const last = lastSession.get()
      const sessionId = await savedSession(setting('stateFile'), url) ?? (last?.url === url ? last.sessionId : undefined)
      const done = await say({ url, text: envelope(setting('speaker'), text), sessionId, signal: abort.signal, onDelta })
      item.state = 'done'
      if (typeof done.sessionId === 'string' && done.sessionId) lastSession.set({ url, sessionId: done.sessionId })
    } catch (err) {
      item.state = 'error'
      item.error = plain(/** @type {Error} */ (err).message)
    }
    clearTimeout(timer)
    if (!abort.signal.aborted) emit({ ...item })
  }

  return {
    list: () => items.map(item => ({ ...item })),
    /** Throws when the text is not valid; the answer comes through `emit`. @param {unknown} text */
    send(text) {
      const clean = validInput(text)
      const at = new Date().toISOString()
      add({ from: 'person', text: clean, at, state: 'done' })
      const item = add({ from: 'atria', text: '', at, state: 'waiting' })
      queue = queue.then(() => abort.signal.aborted ? undefined : answer(item, clean))
    },
    /** @param {{ at: string, text: string }} message */
    unprompted({ at, text }) { add({ from: 'atria', text, at, unprompted: true, state: 'done' }) },
    dispose: () => abort.abort(),
  }
}
