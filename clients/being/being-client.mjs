// The client of a being: an agent that lives outside the tether, calls its tools over MCP (Streamable HTTP) and receives its
// events on the server's GET stream. One file with no dependency, to be copied into the program that hosts the being.
//
// Delivery: events are handed to `onEvent` one at a time, in order, and the cursor is saved only after the handler resolved, so
// a crash repeats an event and never loses one. A handler that rejects is called again with the same event.
//
// The key: whoever listens at the address may not be the tether (the address file outlives a crash). Before each connection the
// server proves that it knows the key's digest for this being and this port (#prove); only then does the key leave this process.
//
// One connection per being: a client that connects replaces the one that was there. The replaced one waits and, from time to
// time, asks for the connection only if nobody has it, so two clients never take it from each other in turns.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path'

const PROTOCOL = '2025-06-18'
const EVENT = 'notifications/tether/event'
const GAP = 'notifications/tether/gap'
const REPLACED = 'notifications/tether/replaced'
/** Event ids remembered to discard repeats. */
const SEEN_MAX = 1000
/** Items waiting for the handler before the stream stops being read. */
const QUEUE_MAX = 100
const PROOF_TIMEOUT_MS = 10_000
/** The answer to a challenge is read up to here: nothing is known yet of who sends it. */
const PROOF_ANSWER_MAX = 1024

/** A cursor kept in a file, written with temp + rename. */
export function fileCursorStore(path) {
  return {
    async load() {
      try {
        return (await readFile(path, 'utf8')).trim() || undefined
      } catch (e) {
        if (e.code === 'ENOENT') return undefined
        throw e
      }
    },
    async save(cursor) {
      await mkdir(dirname(path), { recursive: true })
      const tmp = `${path}.${process.pid}.tmp`
      await writeFile(tmp, `${cursor}\n`)
      for (let attempt = 1; ; attempt++) {
        try {
          return await rename(tmp, path)
        } catch (e) {
          // Windows refuses the rename while another process has the target open.
          if (attempt >= 10 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e
          await new Promise((r) => setTimeout(r, 20 * attempt))
        }
      }
    },
  }
}

const IN_USE = 'outra conexão deste ser está em uso'

class HttpError extends Error {
  constructor(status) {
    super(status === 401 ? 'o tether recusou a chave (401)' : status === 409 ? `${IN_USE} (409)` : `o tether respondeu ${status}`)
    this.status = status
  }
}

/** Whoever answers at the address did not prove to be the tether: the key was not sent. */
class UnprovenError extends Error {
  constructor(why) {
    super(`não enviei a chave: ${why}`)
  }
}

export class BeingClient {
  #opts
  #stop = new AbortController()
  /** The live connection: set once its event stream is open. */
  #session
  /** The abort of the connection being made or in use. */
  #conn
  #waiters = new Set()
  #queue = Promise.resolve()
  #queued = 0
  /** The cursor of the last frame received: where a reconnect goes on from. */
  #resume
  #seen = new Set()
  #nextId = 0
  #attempt = 0
  /** Another client has the connection: this one waits for it to be free. */
  #replaced = false
  #started

  /**
   * `endpointFile` and `keyFile` are read again at every reconnect. The being's id is the key file's name unless `beingId`
   * is given. `onState(state, reason)` gets 'connecting', 'online', 'offline', 'refused', 'error', 'replaced' and 'stopped'.
   * 'refused': whoever answers at the address did not prove to be the tether, so the key was not sent; it tries again, as when
   * 'offline'.
   * 'replaced': another client of this being took the connection. Every `returnMs`, more or less, it is asked for only if free;
   * the state stays 'replaced' until 'online', and calls fail at once. With `returnMs: 0` a replaced client stops for good.
   * `identity`: `{ type, id, name }`, who the being says it is, sent on `initialize`. A tether without it ignores it; one that
   * refuses it answers with why, which `onIdentityRefused(reason)` gets, and that connection is made without it. The next one offers it again.
   */
  constructor({ endpointFile, keyFile, beingId, cursorStore, onEvent, onGap, onReplaced, onState, identity, onIdentityRefused,
    silenceMs = 45_000, minDelayMs = 500, maxDelayMs = 15_000, callTimeoutMs = 300_000, returnMs = 15_000 }) {
    this.#opts = {
      endpointFile, keyFile, cursorStore, onEvent, onGap, onReplaced, onState, identity, onIdentityRefused,
      beingId: beingId ?? basename(keyFile, '.key'), silenceMs, minDelayMs, maxDelayMs, callTimeoutMs, returnMs,
    }
  }

  /** Connects and stays connected. Resolves at the first time online; rejects if it stops before that. */
  start() {
    if (!this.#started) {
      this.#started = this.#wait()
      this.#started.catch(() => {})
      void this.#run()
    }
    return this.#started
  }

  /** Ends the connection. A handler already running finishes and its cursor is saved; nothing else is handed over. */
  stop() {
    this.#halt('stopped')
  }

  async listTools() {
    const tools = []
    let cursor
    do {
      const result = await this.#request('tools/list', cursor ? { cursor } : {})
      tools.push(...result.tools)
      cursor = result.nextCursor
    } while (cursor)
    return tools
  }

  /** The tool's result as MCP gives it (`content`, `structuredContent`, `isError`). A protocol error is thrown. */
  call(name, args = {}) {
    return this.#request('tools/call', { name, arguments: args })
  }

  // ---- connection -----------------------------------------------------------------------------

  async #run() {
    try {
      this.#resume = await this.#opts.cursorStore.load()
    } catch (e) {
      this.#state('error', `não li o cursor: ${e.message}`)
      this.#halt('stopped')
      return
    }
    const { returnMs } = this.#opts
    while (!this.#stop.signal.aborted) {
      if (this.#replaced) {
        await this.#sleep(returnMs * (0.8 + Math.random() * 0.4))
        if (this.#stop.signal.aborted) break
      }
      const conn = this.#conn = new AbortController()
      let state = 'offline'
      let reason = 'o fluxo de eventos terminou'
      try {
        if (!this.#replaced) this.#state('connecting')
        await this.#connection(conn)
      } catch (e) {
        if (e instanceof UnprovenError) state = 'refused'
        reason = e.message
        // Replaced before the stream was open.
        if (e.status === 409 && returnMs > 0) this.#giveWay()
      }
      this.#session = undefined
      conn.abort()
      if (this.#stop.signal.aborted) break
      if (this.#replaced) continue
      this.#state(state, reason)
      const { minDelayMs, maxDelayMs } = this.#opts
      const delay = Math.min(maxDelayMs, minDelayMs * 2 ** Math.min(this.#attempt++, 16))
      await this.#sleep(delay * (0.7 + Math.random() * 0.3))
    }
  }

  /** One session: check the server, initialize (only if free, when replaced), open the stream and read it until it ends. */
  async #connection(conn) {
    const { endpointFile, keyFile, beingId, silenceMs, identity } = this.#opts
    let url
    try {
      const endpoint = JSON.parse(await readFile(endpointFile, 'utf8'))
      url = new URL(endpoint.url)
    } catch (e) {
      throw new Error(`não li o endereço do tether (${e.code ?? 'conteúdo inválido'})`)
    }
    // The tether listens on 127.0.0.1 only; `localhost` may also be ::1, where another program can hold the same port.
    if (url.hostname === 'localhost') url.hostname = '127.0.0.1'
    if (!url.pathname.includes('/mcp/')) url.pathname = `${url.pathname.replace(/\/$/, '')}/mcp/${encodeURIComponent(beingId)}`
    let key
    try {
      key = (await readFile(keyFile, 'utf8')).trim()
    } catch (e) {
      throw new Error(`não li o arquivo da chave (${e.code})`)
    }
    // A header the runtime refuses is quoted in its error message: the key is checked before it gets there.
    if (!/^[\x21-\x7e]+$/.test(key)) throw new Error('o arquivo da chave não tem uma chave válida')

    const { ifFree } = await this.#prove(url, key, conn.signal)
    // A tether that does not know the header would give the connection, taking it from the other client.
    if (this.#replaced && !ifFree) throw new Error('este tether não sabe dar a conexão só se estiver livre')

    const session = { url, headers: { authorization: `Bearer ${key}` }, conn }
    const opening = AbortSignal.any([conn.signal, AbortSignal.timeout(silenceMs)])
    const initialize = (capabilities, headers) => this.#post(session, {
      jsonrpc: '2.0', id: ++this.#nextId, method: 'initialize',
      params: { protocolVersion: PROTOCOL, capabilities, clientInfo: { name: 'tether-being', version: '1.0.0' } },
    }, opening, headers)
    const ifFreeOnly = this.#replaced ? { 'tether-if-free': '1' } : {}
    let hello
    try {
      hello = await initialize(identity ? { experimental: { 'tether/identity': identity } } : {}, ifFreeOnly)
    } catch (e) {
      if (!identity || e.code !== -32602) throw e
      try { Promise.resolve(this.#opts.onIdentityRefused?.(e.message)).catch(() => {}) } catch { /* the listener's own problem */ }
      // The refused attempt left a session of this client on the server, which `tether-if-free` would count as another one there.
      hello = await initialize({}, {})
    }
    session.headers['mcp-session-id'] = hello.sessionId
    session.headers['mcp-protocol-version'] = hello.result.protocolVersion
    await this.#post(session, { jsonrpc: '2.0', method: 'notifications/initialized' }, opening)

    let timer
    const listen = () => { timer = setTimeout(() => conn.abort(new Error('o tether ficou mudo')), silenceMs) }
    listen()
    try {
      const res = await this.#fetch(url, {
        headers: { ...session.headers, accept: 'text/event-stream', ...(this.#resume ? { 'last-event-id': this.#resume } : {}) },
        signal: conn.signal,
      })
      if (!res.ok) throw new HttpError(res.status)
      this.#session = session
      this.#replaced = false
      this.#attempt = 0
      this.#state('online')
      for (const w of this.#waiters) w.resolve(session)
      this.#waiters.clear()

      const decoder = new TextDecoder()
      let text = ''
      let id
      let data = []
      for await (const chunk of res.body) {
        clearTimeout(timer)
        text += decoder.decode(chunk, { stream: true })
        const lines = text.split('\n')
        text = lines.pop()
        for (const raw of lines) {
          const line = raw.replace(/\r$/, '')
          if (line === '') {
            if (id !== undefined || data.length > 0) this.#frame(id, data.join('\n'))
            id = undefined
            data = []
          } else if (line.startsWith('id:')) id = line.slice(3).trim()
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
          if (conn.signal.aborted) return
        }
        // Not reading is the backpressure; the server goes on from the cursor when it is read again.
        if (this.#queued > QUEUE_MAX) await this.#queue
        listen()
      }
    } catch (e) {
      throw conn.signal.reason?.message ? conn.signal.reason : e
    } finally {
      clearTimeout(timer)
    }
  }

  /** Resolves only if the server at `url` knows the key's digest and listens on the very port dialed. Sends nothing of the key.
   *  `ifFree`: that server knows the header `tether-if-free`. */
  async #prove(url, key, signal) {
    const target = new URL(url)
    target.pathname += '/proof'
    target.search = ''
    const nonce = randomBytes(32).toString('hex')
    const timeout = AbortSignal.timeout(Math.min(PROOF_TIMEOUT_MS, this.#opts.silenceMs))
    let text = ''
    try {
      const res = await this.#fetch(target, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ nonce }),
        signal: AbortSignal.any([signal, timeout]),
      })
      if (res.status !== 200) {
        await res.body?.cancel()
        throw new UnprovenError([401, 404, 405].includes(res.status)
          ? `quem atende nesse endereço não sabe provar que é o tether (${res.status}). Se for o tether, a versão dele é antiga demais: atualize-o`
          : `quem atende nesse endereço não provou que é o tether (respondeu ${res.status})`)
      }
      const decoder = new TextDecoder()
      for await (const chunk of res.body ?? []) {
        text += decoder.decode(chunk, { stream: true })
        if (text.length > PROOF_ANSWER_MAX) throw new UnprovenError('a resposta de quem atende nesse endereço não é a do tether')
      }
    } catch (e) {
      if (timeout.aborted) throw new UnprovenError('quem atende nesse endereço não provou a tempo que é o tether')
      throw e
    }
    let answer
    try { answer = JSON.parse(text) } catch { /* not the tether's */ }
    const isHex = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
    if (!isHex(answer?.nonce) || !isHex(answer.proof)) throw new UnprovenError('a resposta de quem atende nesse endereço não é a do tether')
    const id = decodeURIComponent(url.pathname.split('/mcp/').at(-1))
    const port = url.port || (url.protocol === 'https:' ? '443' : '80')
    const want = createHmac('sha256', createHash('sha256').update(key).digest())
      .update(`tether-being-server\n${id}\n${port}\n${nonce}\n${answer.nonce}`).digest()
    if (!timingSafeEqual(Buffer.from(answer.proof, 'hex'), want)) {
      throw new UnprovenError('a prova não confere. Ou quem atende nesse endereço não é o tether, ou a chave deste ser foi trocada ou removida')
    }
    return { ifFree: answer.ifFree === true }
  }

  // ---- events ---------------------------------------------------------------------------------

  #frame(cursor, data) {
    let message
    try { message = data ? JSON.parse(data) : undefined } catch { return this.#state('error', 'mensagem ilegível do tether') }
    if (message?.method === REPLACED) {
      this.#giveWay()
      return
    }
    let handle
    if (message?.method === EVENT) {
      const event = message.params
      if (!this.#seen.has(event.id)) {
        this.#seen.add(event.id)
        if (this.#seen.size > SEEN_MAX) this.#seen.delete(this.#seen.values().next().value)
        handle = () => this.#opts.onEvent?.(event)
      }
    } else if (message?.method === GAP) handle = () => this.#opts.onGap?.(message.params)
    if (cursor !== undefined) this.#resume = cursor
    if (!handle && cursor === undefined) return
    this.#queued++
    this.#queue = this.#queue.then(() => this.#deliver(handle, cursor)).finally(() => { this.#queued-- })
  }

  /** Another client has the connection. What was already received goes on to the handler. */
  #giveWay() {
    if (this.#replaced || this.#stop.signal.aborted) return
    if (this.#opts.returnMs > 0) {
      this.#replaced = true
      this.#session = undefined
      this.#conn.abort()
      for (const w of this.#waiters) {
        if (!w.call) continue
        this.#waiters.delete(w)
        w.reject(new Error(IN_USE))
      }
      this.#state('replaced')
    } else this.#halt('replaced')
    void Promise.resolve().then(() => this.#opts.onReplaced?.()).catch((e) => this.#state('error', e.message))
  }

  async #deliver(handle, cursor) {
    for (let attempt = 0; ; attempt++) {
      if (this.#stop.signal.aborted) return
      try {
        await handle?.()
        break
      } catch (e) {
        this.#state('error', `o tratamento do evento falhou: ${e?.message}`)
        await this.#sleep(Math.min(this.#opts.maxDelayMs, this.#opts.minDelayMs * 2 ** Math.min(attempt, 16)))
      }
    }
    if (cursor === undefined) return
    try {
      await this.#opts.cursorStore.save(cursor)
    } catch (e) {
      this.#state('error', `não gravei o cursor: ${e.message}`)
    }
  }

  // ---- requests -------------------------------------------------------------------------------

  async #request(method, params) {
    for (let again = true; ; again = false) {
      if (this.#replaced && !this.#stop.signal.aborted) throw new Error(IN_USE)
      const session = this.#session ?? await this.#wait(AbortSignal.timeout(this.#opts.callTimeoutMs))
      try {
        const signal = AbortSignal.any([this.#stop.signal, AbortSignal.timeout(this.#opts.callTimeoutMs)])
        return (await this.#post(session, { jsonrpc: '2.0', id: ++this.#nextId, method, params }, signal)).result
      } catch (e) {
        // 404 and 401 are answered before the request is looked at: a new session can safely send it again.
        if (e.status !== 404 && e.status !== 401) throw e
        if (this.#session === session) this.#session = undefined
        session.conn.abort(e)
        if (!again) throw e
      }
    }
  }

  async #post(session, message, signal, headers = {}) {
    const res = await this.#fetch(session.url, {
      method: 'POST',
      headers: { ...session.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify(message),
      signal,
    })
    const text = await res.text()
    if (!res.ok) throw new HttpError(res.status)
    if (message.id === undefined) return {}
    const bodies = res.headers.get('content-type')?.includes('text/event-stream')
      ? text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5))
      : [text]
    const answer = bodies.map((b) => JSON.parse(b)).find((m) => m.id === message.id)
    if (!answer) throw new Error(`o tether não respondeu a ${message.method}`)
    if (answer.error) throw Object.assign(new Error(answer.error.message), { code: answer.error.code })
    return { result: answer.result, sessionId: res.headers.get('mcp-session-id') }
  }

  /** A redirect comes back as the answer it is, never followed: the key goes to no other address. */
  async #fetch(url, init) {
    try {
      return await fetch(url, { ...init, redirect: 'manual' })
    } catch (e) {
      throw new Error(`não consegui falar com o tether (${e.cause?.code ?? e.name})`)
    }
  }

  // ---- small things ---------------------------------------------------------------------------

  /** The next live session; rejects on stop. With `signal` it is a call's wait: rejects also when that aborts or when replaced. */
  #wait(signal) {
    if (this.#stop.signal.aborted) return Promise.reject(new Error('o cliente está parado'))
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, call: signal !== undefined }
      this.#waiters.add(waiter)
      signal?.addEventListener('abort', () => {
        if (this.#waiters.delete(waiter)) reject(new Error('sem conexão com o tether'))
      }, { once: true })
    })
  }

  #sleep(ms) {
    const { signal } = this.#stop
    return new Promise((resolve) => {
      if (signal.aborted) return resolve()
      const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
      const timer = setTimeout(done, ms)
      signal.addEventListener('abort', done)
    })
  }

  #halt(state) {
    if (this.#stop.signal.aborted) return
    this.#stop.abort()
    this.#conn?.abort()
    this.#session = undefined
    for (const w of this.#waiters) w.reject(new Error('o cliente está parado'))
    this.#waiters.clear()
    this.#state(state)
  }

  #state(state, reason) {
    try { this.#opts.onState?.(state, reason) } catch { /* the listener's own problem */ }
  }
}
