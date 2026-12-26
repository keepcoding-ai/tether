// The client of a being: an agent that lives outside the tether, calls its tools over MCP (Streamable HTTP) and receives its
// events on the server's GET stream. One file with no dependency, to be copied into the program that hosts the being.
//
// Delivery: events are handed to `onEvent` one at a time, in order, and the cursor is saved only after the handler resolved, so
// a crash repeats an event and never loses one. A handler that rejects is called again with the same event.
//
// The key: whoever listens at the address may not be the tether (the address file outlives a crash). Before each connection the
// server proves that it knows the key's digest for this being and this port (#prove); only then does the key leave this process.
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

class HttpError extends Error {
  constructor(status) {
    super(status === 401 ? 'o tether recusou a chave (401)' : `o tether respondeu ${status}`)
    this.status = status
  }
}

/** Whoever answers at the address did not prove to be the tether, or the way there is open: the key was not sent. */
class UnprovenError extends Error {
  constructor(why) {
    super(`não enviei a chave: ${why}`)
  }
}

/** The address as a URL. The errors never repeat it: it may carry a secret by mistake. */
function parseAddress(text) {
  let url
  try { url = new URL(text) } catch { throw new Error('o endereço do tether não é uma URL válida') }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('o endereço do tether precisa começar com http:// ou https://')
  if (url.username || url.password || url.search) {
    throw new Error('o endereço do tether não pode levar usuário, senha nem parâmetros (?...): a chave vem só do keyFile')
  }
  // The tether listens on 127.0.0.1 only; `localhost` may also be ::1, where another program can hold the same port.
  // Over https the name stays: the certificate is for it.
  if (url.protocol === 'http:' && url.hostname === 'localhost') url.hostname = '127.0.0.1'
  return url
}

/** By the literal address only: what a name resolves to is not known before the request. */
const isLoopback = ({ hostname }) => hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(hostname)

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
  #started

  /**
   * The address is `url` or what `endpointFile` says, exactly one of them. `endpointFile` and `keyFile` are read again at every
   * reconnect. `serverPort` is the port the tether itself listens on, when a tunnel or a proxy makes it another than the one
   * dialed: it comes from who set that up, never from who answers. `plainHttp` allows http: to a host that is not loopback.
   * The being's id is the key file's name unless `beingId`
   * is given. `onState(state, reason)` gets 'connecting', 'online', 'offline', 'refused', 'error', 'replaced' and 'stopped'.
   * 'refused': whoever answers at the address did not prove to be the tether, or the address needs `plainHttp`, so the key was
   * not sent; it tries again, as when 'offline'.
   */
  constructor({ url, endpointFile, serverPort, plainHttp = false, keyFile, beingId, cursorStore, onEvent, onGap, onReplaced, onState,
    silenceMs = 45_000, minDelayMs = 500, maxDelayMs = 15_000, callTimeoutMs = 300_000 }) {
    if ((url == null) === (endpointFile == null)) throw new Error('informe url ou endpointFile: um dos dois, e só um')
    if (url != null) parseAddress(url)
    if (serverPort !== undefined && !(Number.isInteger(serverPort) && serverPort > 0 && serverPort < 65536)) {
      throw new Error('serverPort precisa ser um número de porta, de 1 a 65535')
    }
    this.#opts = {
      address: url, endpointFile, serverPort, plainHttp: plainHttp === true, keyFile, cursorStore, onEvent, onGap, onReplaced, onState,
      beingId: beingId ?? basename(keyFile, '.key'), silenceMs, minDelayMs, maxDelayMs, callTimeoutMs,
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
    while (!this.#stop.signal.aborted) {
      const conn = this.#conn = new AbortController()
      let state = 'offline'
      let reason = 'o fluxo de eventos terminou'
      try {
        this.#state('connecting')
        await this.#connection(conn)
      } catch (e) {
        if (e instanceof UnprovenError) state = 'refused'
        reason = e.message
      }
      this.#session = undefined
      conn.abort()
      if (this.#stop.signal.aborted) break
      this.#state(state, reason)
      const { minDelayMs, maxDelayMs } = this.#opts
      const delay = Math.min(maxDelayMs, minDelayMs * 2 ** Math.min(this.#attempt++, 16))
      await this.#sleep(delay * (0.7 + Math.random() * 0.3))
    }
  }

  /** One session: check the server, initialize, open the stream and read it until it ends. */
  async #connection(conn) {
    const { endpointFile, plainHttp, keyFile, beingId, silenceMs } = this.#opts
    let { address } = this.#opts
    if (address == null) {
      try {
        address = JSON.parse(await readFile(endpointFile, 'utf8')).url
      } catch (e) {
        throw new Error(`não li o endereço do tether (${e.code ?? 'conteúdo inválido'})`)
      }
    }
    const url = parseAddress(address)
    if (url.protocol === 'http:' && !isLoopback(url) && !plainHttp) {
      throw new UnprovenError('o endereço usa http: para fora desta máquina, e a chave passaria aberta pela rede. '
        + 'Use https: ou um túnel que termine em 127.0.0.1; se o caminho já é cifrado (SSH, VPN) ou é um contêiner falando com a própria máquina, ligue plainHttp: true')
    }
    if (!url.pathname.includes('/mcp/')) url.pathname = `${url.pathname.replace(/\/$/, '')}/mcp/${encodeURIComponent(beingId)}`
    let key
    try {
      key = (await readFile(keyFile, 'utf8')).trim()
    } catch (e) {
      throw new Error(`não li o arquivo da chave (${e.code})`)
    }
    // A header the runtime refuses is quoted in its error message: the key is checked before it gets there.
    if (!/^[\x21-\x7e]+$/.test(key)) throw new Error('o arquivo da chave não tem uma chave válida')

    await this.#prove(url, key, conn.signal)

    const session = { url, headers: { authorization: `Bearer ${key}` }, conn }
    const opening = AbortSignal.any([conn.signal, AbortSignal.timeout(silenceMs)])
    const hello = await this.#post(session, {
      jsonrpc: '2.0', id: ++this.#nextId, method: 'initialize',
      params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'tether-being', version: '1.0.0' } },
    }, opening)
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
          if (this.#stop.signal.aborted) return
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

  /** Resolves only if the server at `url` knows the key's digest and listens on the very port dialed (or on `serverPort`).
   *  Sends nothing of the key. */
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
    const port = this.#opts.serverPort ?? (url.port || (url.protocol === 'https:' ? '443' : '80'))
    const want = createHmac('sha256', createHash('sha256').update(key).digest())
      .update(`tether-being-server\n${id}\n${port}\n${nonce}\n${answer.nonce}`).digest()
    if (!timingSafeEqual(Buffer.from(answer.proof, 'hex'), want)) {
      throw new UnprovenError('a prova não confere. Ou quem atende nesse endereço não é o tether, ou a chave deste ser foi trocada ou removida')
    }
  }

  // ---- events ---------------------------------------------------------------------------------

  #frame(cursor, data) {
    let message
    try { message = data ? JSON.parse(data) : undefined } catch { return this.#state('error', 'mensagem ilegível do tether') }
    if (message?.method === REPLACED) {
      this.#halt('replaced')
      void Promise.resolve().then(() => this.#opts.onReplaced?.()).catch((e) => this.#state('error', e.message))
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

  async #post(session, message, signal) {
    const res = await this.#fetch(session.url, {
      method: 'POST',
      headers: { ...session.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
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

  /** The next live session; rejects on stop, or when `signal` aborts. */
  #wait(signal) {
    if (this.#stop.signal.aborted) return Promise.reject(new Error('o cliente está parado'))
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject }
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
