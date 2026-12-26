// The client of a being: an agent that lives outside the tether, calls its tools over MCP (Streamable HTTP) and receives its
// events on the server's GET stream. One file with no dependency, to be copied into the program that hosts the being.
//
// Delivery: events are handed to `onEvent` one at a time, in order, and the cursor is saved only after the handler resolved, so
// a crash repeats an event and never loses one. A handler that rejects is called again with the same event.
//
// The key: whoever listens at the address may not be the tether (the address file outlives a crash). Before each connection the
// server proves that it knows the key's digest for this being and this port (#prove); only then does the key leave this process.
//
// A call has no deadline: a function may take as long as it takes, and giving up on one whose act goes on invites a repeat. What
// ends it is its answer, the fall of its own connection, `stop()`, a replacement or the caller's signal. A call that was sent and
// got no answer fails with the code `call-outcome-unknown` and is never sent again from here. So its requests go by `node:http`:
// `fetch` has limits of its own for the headers and for the silence of a body.
//
// The session outlives its event stream: when only the stream falls, or goes silent, the server is proved again and the stream is
// opened on the same session, from the cursor, so a call under way keeps its answer. A new session, which ends those calls on the
// server, is for when the old one is refused, the address or the key is another, or there is none. A call made while there is no
// stream waits for it: until the server has proved itself again, whoever listens at the address may not be the tether.
//
// One connection per being: a client that connects replaces the one that was there. The replaced one waits and, from time to
// time, asks for the connection only if nobody has it, so two clients never take it from each other in turns.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path'

const PROTOCOL = '2025-06-18'
const EVENT = 'notifications/tether/event'
const GAP = 'notifications/tether/gap'
const REPLACED = 'notifications/tether/replaced'
/** The statuses of a session that the server does not have, or not for this key. */
const REFUSED = [400, 401, 404]
/** Event ids remembered to discard repeats. */
const SEEN_MAX = 1000
/** Items waiting for the handler before the stream stops being read. */
const QUEUE_MAX = 100
/** The system asks a quiet connection of a call for a sign of life this often: a peer that vanished ends the call, a slow one does not. */
const PEER_CHECK_MS = 30_000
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

const STOPPED = 'o cliente está parado'
/** Resolves when `signal` aborts. */
const aborted = (signal) => new Promise((resolve) => {
  if (signal.aborted) resolve()
  else signal.addEventListener('abort', resolve, { once: true })
})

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

/** A call was sent and its answer will not come. */
class UnknownOutcomeError extends Error {
  code = 'call-outcome-unknown'
  constructor(why, cause) {
    super(`${why}. A chamada já tinha sido enviada: o ato pode ter acontecido, e ela não foi repetida. Confira antes de repetir`, { cause })
  }
}

export class BeingClient {
  #opts
  #stop = new AbortController()
  /** The live session: set while its event stream is open. Calls go out on it. */
  #session
  /** The last session made, open stream or not: what a fallen stream is opened on again. Unset once the server refuses it. */
  #known
  /** The abort of the connection being made or in use. */
  #conn
  #waiters = new Set()
  #queue = Promise.resolve()
  #queued = 0
  /** The cursor of the last frame received: where a reconnect goes on from. */
  #resume
  /** The cursor of the last item handled: the one to be saved. */
  #handled
  #seen = new Set()
  #nextId = 0
  /** Tries since a stream last proved alive: the delay grows with it. */
  #attempt = 0
  /** Another client has the connection: this one waits for it to be free. */
  #replaced = false
  #started

  /**
   * `endpointFile` and `keyFile` are read again at every reconnect. The being's id is the key file's name unless `beingId`
   * is given. `onState(state, reason)` gets 'connecting', 'online', 'offline', 'refused', 'error', 'replaced' and 'stopped'.
   * 'offline': there is no event stream, and calls wait; those already sent go on if the session does. 'online': the stream is open.
   * 'refused': whoever answers at the address did not prove to be the tether, so the key was not sent; it tries again, as when
   * 'offline'.
   * 'replaced': another client of this being took the connection. Every `returnMs`, more or less, it is asked for only if free;
   * the state stays 'replaced' until 'online', and calls fail at once. With `returnMs: 0` a replaced client stops for good.
   * `onSlow({ id, method, name, waitedMs, state, events })` is told every `slowMs` of each request still waiting: `state` is
   * 'no-session' or 'sent', `events` whether the event stream is open. Nothing of the arguments or the answer is in it.
   */
  constructor({ endpointFile, keyFile, beingId, cursorStore, onEvent, onGap, onReplaced, onState, onSlow,
    silenceMs = 45_000, minDelayMs = 500, maxDelayMs = 15_000, returnMs = 15_000, slowMs = 30_000 }) {
    this.#opts = {
      endpointFile, keyFile, cursorStore, onEvent, onGap, onReplaced, onState, onSlow,
      beingId: beingId ?? basename(keyFile, '.key'), silenceMs, minDelayMs, maxDelayMs, returnMs, slowMs,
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

  /**
   * The tool's result as MCP gives it (`content`, `structuredContent`, `isError`), however long it takes. A protocol error is
   * thrown; the code `call-outcome-unknown` says that the call was sent and the act may have happened. `signal` gives up on it:
   * before it was sent the signal's reason is thrown, after that the error above, with the reason as its `cause`.
   */
  call(name, args = {}, { signal } = {}) {
    return this.#request('tools/call', { name, arguments: args }, signal)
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
        if (e.status === 409 && (returnMs > 0 || this.#known)) this.#giveWay()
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

  /** One stream: check the server, take the known session or make one, open the stream and read it until it ends. */
  async #connection(conn) {
    const { url, key } = await this.#address()
    const { ifFree } = await this.#prove(url, key, conn.signal)
    if (this.#known && (this.#known.url.href !== url.href || this.#known.key !== key || !await this.#lives(this.#known, conn))) this.#known = undefined
    if (!this.#known) {
      const session = await this.#initialize(url, key, ifFree, conn)
      conn.signal.throwIfAborted()
      this.#known = session
    }
    await this.#listen(this.#known, conn)
  }

  /** The address and the key, as their files are now. */
  async #address() {
    const { endpointFile, keyFile, beingId } = this.#opts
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
    return { url, key }
  }

  /** False when the server refuses the session. A replaced one throws 409; a failure of the network throws and says nothing of it. */
  async #lives(session, conn) {
    try {
      // Asked before the stream: the GET of a replaced session opens as any other, and the client would say it is online.
      await this.#post(session, { jsonrpc: '2.0', id: ++this.#nextId, method: 'ping' }, this.#opening(conn))
      return true
    } catch (e) {
      if (REFUSED.includes(e.status)) return false
      throw e
    }
  }

  #opening(conn) {
    return AbortSignal.any([conn.signal, AbortSignal.timeout(this.#opts.silenceMs)])
  }

  /** A new session; only if free, when replaced. */
  async #initialize(url, key, ifFree, conn) {
    // A tether that does not know the header would give the connection, taking it from the other client.
    if (this.#replaced && !ifFree) throw new Error('este tether não sabe dar a conexão só se estiver livre')

    const session = { url, key, headers: { authorization: `Bearer ${key}` } }
    const opening = this.#opening(conn)
    const hello = await this.#post(session, {
      jsonrpc: '2.0', id: ++this.#nextId, method: 'initialize',
      params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'tether-being', version: '1.0.0' } },
    }, opening, this.#replaced ? { 'tether-if-free': '1' } : {})
    session.headers['mcp-session-id'] = hello.sessionId
    session.headers['mcp-protocol-version'] = hello.result.protocolVersion
    await this.#post(session, { jsonrpc: '2.0', method: 'notifications/initialized' }, opening)
    return session
  }

  /** Opens the event stream of the session and reads it until it ends. */
  async #listen(session, conn) {
    const { silenceMs } = this.#opts
    let timer
    const listen = () => { timer = setTimeout(() => conn.abort(new Error('o tether ficou mudo')), silenceMs) }
    listen()
    try {
      const res = await this.#fetch(session.url, {
        headers: { ...session.headers, accept: 'text/event-stream', ...(this.#resume ? { 'last-event-id': this.#resume } : {}) },
        signal: conn.signal,
      })
      conn.signal.throwIfAborted()
      if (!res.ok) {
        if (REFUSED.includes(res.status)) this.#known = undefined
        throw new HttpError(res.status)
      }
      this.#session = session
      this.#replaced = false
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
            if (id !== undefined || data.length > 0) {
              this.#attempt = 0
              this.#frame(id, data.join('\n'))
            }
            id = undefined
            data = []
          } else if (line.startsWith('id:')) id = line.slice(3).trim()
          else if (line.startsWith(':')) this.#attempt = 0
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
          if (conn.signal.aborted) return
        }
        // Not reading is the backpressure; the server goes on from the cursor when it is read again.
        // The end of the connection ends this wait: a handler may be waiting for a call that needs the next session.
        if (this.#queued > QUEUE_MAX) await Promise.race([this.#queue, aborted(conn.signal)])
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
    this.#known = undefined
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
    this.#handled = cursor
    await this.#save(cursor)
  }

  /** A save that fails is tried again later, in its turn between the events, unless a newer cursor took its place. */
  async #save(cursor, attempt = 0) {
    try {
      await this.#opts.cursorStore.save(cursor)
    } catch (e) {
      this.#state('error', `não gravei o cursor: ${e.message}`)
      const { minDelayMs, maxDelayMs } = this.#opts
      void this.#sleep(Math.min(maxDelayMs, minDelayMs * 2 ** Math.min(attempt, 16))).then(() => {
        this.#queue = this.#queue.then(() => {
          if (this.#handled === cursor && !this.#stop.signal.aborted) return this.#save(cursor, attempt + 1)
        })
      })
    }
  }

  // ---- requests -------------------------------------------------------------------------------

  async #request(method, params, signal) {
    const id = ++this.#nextId
    const progress = { sent: false }
    const slow = this.#watch(id, method, params.name, progress)
    try {
      for (let again = true; ; again = false) {
        signal?.throwIfAborted()
        if (this.#replaced && !this.#stop.signal.aborted) throw new Error(IN_USE)
        const session = this.#session ?? await this.#wait({ call: true, signal })
        try {
          return (await this.#post(session, { jsonrpc: '2.0', id, method, params }, signal ? AbortSignal.any([this.#stop.signal, signal]) : this.#stop.signal, {}, progress)).result
        } catch (e) {
          // 404 and 401 are answered before the request is looked at: a new session can safely send it again.
          if (e.status !== 404 && e.status !== 401) throw this.#outcome(e, method, progress, signal)
          progress.sent = false
          // Unless a newer one is already there, the next connection makes a new session.
          if (this.#known === session) {
            this.#known = this.#session = undefined
            this.#conn.abort(e)
          }
          if (!again) throw e
        }
      }
    } finally {
      clearInterval(slow)
    }
  }

  /** What the caller is told of a request that failed with `e`: whether the act of a call may have happened. */
  #outcome(e, method, progress, signal) {
    const stopped = this.#stop.signal.aborted
    if (!progress.sent) return stopped ? new Error(STOPPED) : signal?.aborted ? signal.reason : e
    if (method !== 'tools/call' || !e.unanswered) return e
    return stopped ? new UnknownOutcomeError(STOPPED, e)
      : signal?.aborted ? new UnknownOutcomeError('quem chamou desistiu da chamada', signal.reason)
        : new UnknownOutcomeError(e.message, e)
  }

  /** Tells the host of a request that goes on waiting. The timer does not hold the process. */
  #watch(id, method, name, progress) {
    const { onSlow, slowMs } = this.#opts
    if (!onSlow) return undefined
    const from = performance.now()
    return setInterval(() => {
      const told = { id, method, name, waitedMs: Math.round(performance.now() - from), state: progress.sent ? 'sent' : 'no-session', events: this.#session !== undefined }
      try { Promise.resolve(onSlow(told)).catch(() => {}) } catch { /* the listener's own problem */ }
    }, slowMs).unref()
  }

  /** `progress.sent` is set once the request may have reached the server; an error after which no answer comes has `unanswered`. */
  async #post(session, message, signal, headers = {}, progress = {}) {
    const res = await this.#send(session.url, {
      ...session.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers,
    }, JSON.stringify(message), signal, progress)
    if (res.status < 200 || res.status > 299) throw new HttpError(res.status)
    if (message.id === undefined) return {}
    const text = new TextDecoder().decode(res.body)
    const bodies = res.headers['content-type']?.includes('text/event-stream')
      ? text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5))
      : [text]
    const answer = bodies.map((b) => { try { return JSON.parse(b) } catch { return undefined } }).find((m) => m?.id === message.id)
    if (!answer) throw Object.assign(new Error(`o tether não respondeu a ${message.method}`), { unanswered: true })
    // -32000: the session ended with this request under way.
    if (answer.error) throw Object.assign(new Error(answer.error.message), { code: answer.error.code, unanswered: answer.error.code === -32000 })
    return { result: answer.result, sessionId: res.headers['mcp-session-id'] }
  }

  /**
   * One POST, with no deadline: `{ status, headers, body }` with the body whole. A redirect comes back as the answer it is. Each
   * request has a connection of its own (`agent: false`), so none goes out on one that the server is about to close.
   */
  #send(url, headers, body, signal, progress) {
    return new Promise((resolve, reject) => {
      const fail = (e) => {
        signal.removeEventListener('abort', abort)
        reject(Object.assign(new Error(`não consegui falar com o tether (${e.code || e.name})`), { unanswered: true }))
        req.destroy()
      }
      const abort = () => fail({ name: signal.reason?.name ?? 'AbortError' })
      const secure = url.protocol === 'https:'
      const req = (secure ? httpsRequest : httpRequest)(url, { method: 'POST', headers, agent: false })
      req.on('socket', (socket) => {
        socket.setKeepAlive(true, PEER_CHECK_MS)
        socket.once(secure ? 'secureConnect' : 'connect', () => { progress.sent = true })
      })
      req.on('error', fail)
      // After an answer or an error this changes nothing; without either, nothing else would end the wait.
      req.on('close', () => fail({ code: 'ECONNRESET' }))
      req.on('response', (res) => {
        const chunks = []
        res.on('data', (chunk) => { chunks.push(chunk) })
        res.on('error', fail)
        res.on('end', () => {
          signal.removeEventListener('abort', abort)
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) })
        })
      })
      if (signal.aborted) return abort()
      signal.addEventListener('abort', abort)
      req.end(body)
    })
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

  /** The next live session; rejects on stop and on `signal`. The wait of a `call` rejects also when replaced. */
  #wait({ call = false, signal } = {}) {
    if (this.#stop.signal.aborted) return Promise.reject(new Error(STOPPED))
    return new Promise((resolve, reject) => {
      const settle = (end) => (value) => { signal?.removeEventListener('abort', abort); end(value) }
      const waiter = { resolve: settle(resolve), reject: settle(reject), call }
      const abort = () => { if (this.#waiters.delete(waiter)) waiter.reject(signal.reason) }
      this.#waiters.add(waiter)
      signal?.addEventListener('abort', abort)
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
    for (const w of this.#waiters) w.reject(new Error(STOPPED))
    this.#waiters.clear()
    this.#state(state)
  }

  #state(state, reason) {
    try { this.#opts.onState?.(state, reason) } catch { /* the listener's own problem */ }
  }
}
