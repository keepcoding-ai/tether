// The daemon's MCP over Streamable HTTP (src/daemon/mcp-http.ts) against an in-process server (a fake McpBackend):
// every request authenticated by the slot's own key (none, wrong, another slot's, revoked, a browser Origin: refused), no
// server before the session's initialize, the rewriter applied, progress relayed on the request's stream, two slots isolated
// (own instance, own session), NO process spawned, the instance kept across a pause and across a second initialize, and what
// the server sends on its own (a request to the client, a notification) reaching the client's GET stream.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname } from 'node:path'
import { McpHttpHost, type McpBackend, type McpBackendSpec, type McpPersist, type McpTransport } from '../../src/daemon/mcp-http.ts'
import { mcpStateFileOf, parseSavedHost } from '../../src/daemon/mcp-state.ts'
import { removeHome, tempHome } from './daemon.basics.ts'
import { McpRewriter, NAVIGATE_NEW } from '../../extensions/browser/mcp-texts.ts'

const KEY_A = 'a'.repeat(32)
const KEY_B = 'b'.repeat(32)
const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }

let made = 0
/** A server inside this process: state that must outlive sessions (`calls`), and a way to speak on its own (`push`). */
class FakeBackend implements McpBackend {
  readonly serial = ++made
  calls = 0
  connects = 0
  closed = false
  transport: McpTransport | undefined
  /** Answers of the client to the server's own requests. */
  readonly answers: unknown[] = []
  private readonly slot: string
  constructor(slot: string) { this.slot = slot }
  async connect(t: McpTransport): Promise<void> {
    const previous = this.transport
    this.transport = undefined
    await previous?.close()
    this.connects++
    this.transport = t
    let initialized = false
    t.onmessage = raw => {
      const m = raw as Record<string, any>
      const send = (x: unknown, related?: string | number): void => { void t.send(x, related !== undefined ? { relatedRequestId: related } : undefined) }
      if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } })
      else if (m.method === 'notifications/initialized') initialized = true
      else if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'WebNavigate', description: 'Go. Only public http(s) addresses are reachable; addresses inside the machine or its private network are refused.', inputSchema: { type: 'object' } }] } })
      else if (m.method === 'tools/call') {
        if (!initialized) { send({ jsonrpc: '2.0', id: m.id, error: { code: -32002, message: 'not initialized' } }); return }
        const token = m.params?._meta?.progressToken
        if (token !== undefined) send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: 1 } }, m.id)
        if (m.params?.name === 'hang') return
        send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `serial=${this.serial} calls=${++this.calls} slot=${this.slot}` }] } })
      } else if (m.method === undefined && m.id !== undefined) this.answers.push(m)
      else if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } })
    }
  }
  /** The server speaks on its own (no request in flight). */
  push(message: unknown): void { void this.transport?.send(message) }
  async close(): Promise<void> { this.closed = true; await this.transport?.close() }
}

const backends = new Map<string, FakeBackend>()
const spec = (slot: string): McpBackendSpec => ({
  create: () => { const b = new FakeBackend(slot); backends.set(slot, b); return b },
  rewriter: () => new McpRewriter({ evaluate: false }),
})

/** POSTs one message; returns the status, the session id and every JSON-RPC message of the answer (SSE or JSON). */
async function post(url: string, key: string | undefined, msg: unknown, session?: string, extra: Record<string, string> = {}) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(key ? { authorization: `Bearer ${key}` } : {}), ...(session ? { 'mcp-session-id': session } : {}), ...extra },
    body: JSON.stringify(msg),
  })
  const text = await r.text()
  const messages = (r.headers.get('content-type') ?? '').includes('event-stream')
    ? text.split('\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6)) as Record<string, any>)
    : text ? [JSON.parse(text) as Record<string, any>] : []
  return { status: r.status, session: r.headers.get('mcp-session-id') ?? undefined, messages }
}

async function open(url: string, key: string) {
  const init = await post(url, key, INIT)
  assert.equal(init.status, 200)
  assert.ok(init.session)
  assert.equal(init.messages.at(-1)!.result.serverInfo.name, 'fake')
  assert.equal((await post(url, key, { jsonrpc: '2.0', method: 'notifications/initialized' }, init.session)).status, 202)
  return init.session!
}

/** The client's GET stream: the messages as they arrive, and the raw text (comments included). */
async function stream(url: string, key: string, session: string) {
  const ctl = new AbortController()
  const r = await fetch(url, { headers: { accept: 'text/event-stream', authorization: `Bearer ${key}`, 'mcp-session-id': session }, signal: ctl.signal })
  const messages: Record<string, any>[] = []
  let raw = ''
  let ended = false
  const reader = r.body!.getReader()
  const dec = new TextDecoder()
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        raw += dec.decode(value, { stream: true })
        let i
        while ((i = raw.indexOf('\n\n')) !== -1) {
          const event = raw.slice(0, i)
          raw = raw.slice(i + 2)
          const data = event.split('\n').find(l => l.startsWith('data: '))
          if (data) messages.push(JSON.parse(data.slice(6)) as Record<string, any>)
          else if (event.startsWith(':')) messages.push({ comment: event })
        }
      }
    } catch { /* aborted */ }
    ended = true
  })()
  return { status: r.status, messages, close: () => ctl.abort(), ended: () => ended }
}

const until = async (cond: () => boolean, what: string): Promise<void> => {
  const end = Date.now() + 5000
  while (!cond()) { if (Date.now() > end) throw new Error(`timeout: ${what}`); await new Promise(r => setTimeout(r, 10)) }
}

const hosts: McpHttpHost[] = []
async function host(over: { keepAliveMs?: number; maxQueued?: number } = {}) {
  const h = new McpHttpHost({ name: 'test', log: () => {}, ...over })
  await h.listen()
  hosts.push(h)
  return h
}
after(async () => { for (const h of hosts) await h.close() })

describe('McpHttpHost', () => {
  test('binds 127.0.0.1 and refuses: no key, a wrong key, another slot\'s key, an unknown slot, a revoked key, a browser Origin', async () => {
    const h = await host()
    h.grant('slotA', KEY_A, spec('slotA'))
    h.grant('slotB', KEY_B, spec('slotB'))
    const a = h.urlOf('slotA')!
    assert.match(a, /^http:\/\/127\.0\.0\.1:\d+\/mcp\/slotA$/)
    assert.equal((await post(a, undefined, INIT)).status, 401)
    assert.equal((await post(a, 'x'.repeat(32), INIT)).status, 401)
    assert.equal((await post(a, KEY_B, INIT)).status, 401, 'slot B\'s key does not open slot A')
    assert.equal((await post(h.urlOf('nobody')!, KEY_A, INIT)).status, 401)
    assert.equal((await post(a, KEY_A, INIT, undefined, { origin: 'https://evil.example' })).status, 403)
    assert.equal(h.running(), 0, 'no refused request made a server')
    const session = await open(a, KEY_A)
    assert.equal(h.running(), 1)
    h.revoke('slotA')
    assert.equal(h.running(), 0)
    await until(() => backends.get('slotA')!.closed, 'the revoked slot\'s server to be closed')
    assert.equal((await post(a, KEY_A, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, session)).status, 401)
  })

  test('no server before initialize; the session id is required; the rewriter and progress go through', async () => {
    const h = await host()
    h.grant('s1', KEY_A, spec('s1'))
    const url = h.urlOf('s1')!
    assert.equal(h.running(), 0)
    assert.equal((await post(url, KEY_A, { jsonrpc: '2.0', id: 9, method: 'tools/list' })).status, 400, 'no session yet')
    const session = await open(url, KEY_A)
    assert.equal((await post(url, KEY_A, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, 'wrong-session')).status, 404)
    const list = await post(url, KEY_A, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, session)
    assert.equal(list.messages.at(-1)!.result.tools[0].description, `Go. ${NAVIGATE_NEW}`)
    const call = await post(url, KEY_A, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'whoami', arguments: {}, _meta: { progressToken: 'p1' } } }, session)
    assert.deepEqual(call.messages.map(m => m.method ?? 'result'), ['notifications/progress', 'result'])
    assert.match(call.messages[1]!.result.content[0].text, /slot=s1/)
    assert.equal(h.createsOf('s1'), 1)
  })

  test('a client that only takes JSON gets the answer as JSON', async () => {
    const h = await host()
    h.grant('j', KEY_A, spec('j'))
    const url = h.urlOf('j')!
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${KEY_A}` }, body: JSON.stringify(INIT) })
    assert.equal(r.status, 200)
    assert.match(r.headers.get('content-type') ?? '', /application\/json/)
    assert.equal(((await r.json()) as Record<string, any>).result.serverInfo.name, 'fake')
  })

  test('two slots: own instance, own session, and no process is spawned', async () => {
    const h = await host()
    h.grant('A', KEY_A, spec('A'))
    h.grant('B', KEY_B, spec('B'))
    const sa = await open(h.urlOf('A')!, KEY_A)
    const sb = await open(h.urlOf('B')!, KEY_B)
    const call = (slot: string, key: string, session: string) => post(h.urlOf(slot)!, key, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'whoami', arguments: {} } }, session)
    const ta = (await call('A', KEY_A, sa)).messages.at(-1)!.result.content[0].text as string
    const tb = (await call('B', KEY_B, sb)).messages.at(-1)!.result.content[0].text as string
    assert.match(ta, /slot=A$/)
    assert.match(tb, /slot=B$/)
    assert.notEqual(ta.split(' ')[0], tb.split(' ')[0], 'different instances')
    assert.equal((await call('A', KEY_A, sb)).status, 404, 'B\'s session does not exist on A')
    assert.equal(h.running(), 2)
    // The handles of this process: sockets and the server, never a child process.
    const children = (process as unknown as { _getActiveHandles(): Array<{ constructor: { name: string } }> })._getActiveHandles().filter(x => x.constructor.name === 'ChildProcess')
    assert.equal(children.length, 0)
  })

  test('the instance is never stopped for being idle, and a second initialize is a new session on the SAME instance', async () => {
    const h = await host({ keepAliveMs: 30 })
    h.grant('s', KEY_A, spec('s'))
    const url = h.urlOf('s')!
    const session = await open(url, KEY_A)
    const call = (id: number, s: string) => post(url, KEY_A, { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'whoami', arguments: {} } }, s)
    assert.match((await call(2, session)).messages.at(-1)!.result.content[0].text, /calls=1 /)
    await new Promise(r => setTimeout(r, 400)) // a pause, many keep-alive periods long
    assert.equal(h.running(), 1)
    const after = (await call(3, session)).messages.at(-1)!.result
    assert.equal(after.content.length, 1, 'no restart notice: nothing was restarted')
    assert.match(after.content[0].text, /calls=2 /, 'what the server held is still there')
    // The client reconnects: a new session, the old one is gone, the instance and its state are the same.
    const again = await open(url, KEY_A)
    assert.notEqual(again, session)
    assert.equal((await call(4, session)).status, 404)
    const text = (await call(5, again)).messages.at(-1)!.result.content[0].text as string
    assert.match(text, /calls=3 /)
    assert.equal(h.createsOf('s'), 1)
    assert.equal(backends.get('s')!.connects, 2)
  })

  test('what the server sends on its own reaches the GET stream; the client\'s answer reaches the server; keep-alive comments flow', async () => {
    const h = await host({ keepAliveMs: 40 })
    h.grant('g', KEY_A, spec('g'))
    const url = h.urlOf('g')!
    const session = await open(url, KEY_A)
    const b = backends.get('g')!
    // Said before the client opened its stream: kept, then delivered in order.
    b.push({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
    const s = await stream(url, KEY_A, session)
    assert.equal(s.status, 200)
    await until(() => s.messages.some(m => m.method === 'notifications/tools/list_changed'), 'the queued notification')
    // A request of the server (an elicitation) with no call in flight.
    b.push({ jsonrpc: '2.0', id: 'srv-1', method: 'elicitation/create', params: { message: 'allow?', requestedSchema: { type: 'object', properties: {} } } })
    await until(() => s.messages.some(m => m.method === 'elicitation/create'), 'the elicitation on the GET stream')
    const answer = await post(url, KEY_A, { jsonrpc: '2.0', id: 'srv-1', result: { action: 'accept', content: {} } }, session)
    assert.equal(answer.status, 202)
    await until(() => b.answers.length === 1, 'the client\'s answer at the server')
    assert.deepEqual((b.answers[0] as Record<string, any>).result, { action: 'accept', content: {} })
    await until(() => s.messages.some(m => typeof m.comment === 'string'), 'a keep-alive comment')
    // Another slot's key cannot listen in.
    const spy = await fetch(url, { headers: { accept: 'text/event-stream', authorization: `Bearer ${KEY_B}`, 'mcp-session-id': session } })
    assert.equal(spy.status, 401)
    s.close()
  })

  test('a request of the server during a call goes on that call\'s stream (an elicitation inside a tool call)', async () => {
    const h = await host()
    h.grant('e', KEY_A, spec('e'))
    const url = h.urlOf('e')!
    const session = await open(url, KEY_A)
    const b = backends.get('e')!
    const s = await stream(url, KEY_A, session)
    const hanging = fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${KEY_A}`, 'mcp-session-id': session },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'hang', arguments: {} } }),
    })
    const r = await hanging
    const reader = r.body!.getReader()
    void b.transport!.send({ jsonrpc: '2.0', id: 'srv-2', method: 'elicitation/create', params: { message: 'm' } }, { relatedRequestId: 7 })
    const { value } = await reader.read()
    assert.match(new TextDecoder().decode(value), /"elicitation\/create"/)
    assert.equal(s.messages.some(m => m.method === 'elicitation/create'), false, 'not on the GET stream')
    // The session ends while the call waits: the call is answered with an error, never left hanging.
    h.revoke('e')
    let rest = ''
    for (;;) { const x = await reader.read(); if (x.done) break; rest += new TextDecoder().decode(x.value) }
    assert.match(rest, /"error"/)
    await until(() => s.ended(), 'the GET stream to end with the session')
  })

  test('DELETE ends the session and keeps the slot\'s server', async () => {
    const h = await host()
    h.grant('d', KEY_A, spec('d'))
    const url = h.urlOf('d')!
    const session = await open(url, KEY_A)
    const r = await fetch(url, { method: 'DELETE', headers: { authorization: `Bearer ${KEY_A}`, 'mcp-session-id': session } })
    assert.equal(r.status, 200)
    assert.equal(h.running(), 1)
    assert.equal((await post(url, KEY_A, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, session)).status, 404)
    await open(url, KEY_A)
    assert.equal(h.createsOf('d'), 1)
  })

  test('a server that cannot be made: the initialize is answered with an error and the next one tries again', async () => {
    const h = await host()
    let fail = true
    h.grant('f', KEY_A, { create: () => { if (fail) throw new Error('boom'); return new FakeBackend('f') } })
    const url = h.urlOf('f')!
    const bad = await post(url, KEY_A, INIT)
    assert.equal(bad.messages.at(-1)!.error.code, -32000)
    assert.equal(h.running(), 0)
    fail = false
    await open(url, KEY_A)
    assert.equal(h.running(), 1)
  })
})

describe('mcp over http: a swap of tetherd', () => {
  const homes: string[] = []
  const made: McpHttpHost[] = []
  after(async () => { for (const h of made) await h.close(); for (const h of homes) await removeHome(h) })
  const newHome = (): string => { const h = tempHome(); homes.push(h); return h }
  const fileOf = (home: string): string => mcpStateFileOf(home, 'swap')
  const sha = (key: string): string => createHash('sha256').update(key).digest('hex')

  function make(home: string, over: Partial<McpPersist> = {}) {
    const logs: string[] = []
    const lost: [string, boolean][] = []
    const discarded: string[] = []
    const asked: [string, unknown][] = []
    const h = new McpHttpHost({
      name: 'swap', log: m => logs.push(m),
      persist: { home: () => home, restore: (id, data) => { asked.push([id, data]); return spec(id) }, onLost: (id, l) => lost.push([id, l]), onDiscard: id => { discarded.push(id) }, ...over },
    })
    made.push(h)
    return { h, logs, lost, discarded, asked }
  }
  /** A tetherd that served `slots` (each with a client unless it is in `idle`) and died without stopping them. */
  async function died(home: string, slots: Record<string, string>, idle: string[] = []): Promise<number> {
    const { h, logs } = make(home)
    const port = await h.start()
    for (const [id, key] of Object.entries(slots)) {
      h.grant(id, key, { ...spec(id), data: { of: id } })
      if (!idle.includes(id)) await open(h.urlOf(id)!, key)
    }
    await h.close({ keep: true })
    assert.ok(Object.values(slots).every(k => !logs.join().includes(k)), 'no key in the log')
    return port
  }
  async function squat(port: number) {
    const s = createServer((_q, r) => { r.writeHead(500).end() })
    await new Promise<void>((ok, ko) => { s.once('error', ko); s.listen(port, '127.0.0.1', ok) })
    return { close: () => new Promise<void>(r => { s.closeAllConnections(); s.close(() => r()) }) }
  }

  test('the adopted slot answers on the same port with the same key; a wrong key and a slot not adopted are 401; the file holds digests only', async () => {
    const home = newHome()
    const port = await died(home, { a: KEY_A, b: KEY_B })
    const text = readFileSync(fileOf(home), 'utf8')
    assert.ok(!text.includes(KEY_A) && !text.includes(KEY_B), 'never the key')
    assert.deepEqual(JSON.parse(text), { v: 1, port, slots: { a: { sha256: sha(KEY_A), seen: true, data: { of: 'a' } }, b: { sha256: sha(KEY_B), seen: true, data: { of: 'b' } } } })

    const t = make(home)
    assert.equal(await t.h.start(['a']), port)
    assert.deepEqual(t.asked, [['a', { of: 'a' }]], 'only the adopted slot is made again, from its data')
    const url = t.h.urlOf('a')!
    assert.equal((await post(url, KEY_B, INIT)).status, 401)
    assert.equal((await post(url, undefined, INIT)).status, 401)
    assert.equal((await post(url, KEY_A, INIT, undefined, { origin: 'http://x' })).status, 403)
    assert.equal((await post(t.h.urlOf('b')!, KEY_B, INIT)).status, 401)
    await open(url, KEY_A)
    await t.h.close({ keep: true })
    assert.deepEqual([...parseSavedHost(readFileSync(fileOf(home), 'utf8')).slots.keys()], ['a'], 'the entry not taken back is gone')
    // A second swap: the restored grant was kept with its data.
    const again = make(home)
    assert.equal(await again.h.start(['a']), port)
    assert.deepEqual(again.asked, [['a', { of: 'a' }]])
    await open(again.h.urlOf('a')!, KEY_A)
  })

  test('a revoke takes the entry away, the last write winning; a normal close leaves no file', async () => {
    const home = newHome()
    const { h } = make(home)
    await h.start()
    h.grant('a', KEY_A, spec('a'))
    h.grant('b', KEY_B, spec('b'))
    h.revoke('a') // while the write of both is still under way
    await until(() => existsSync(fileOf(home)) && !readFileSync(fileOf(home), 'utf8').includes(sha(KEY_A)), 'the revoked digest to be gone')
    assert.ok(readFileSync(fileOf(home), 'utf8').includes(sha(KEY_B)))
    await h.close()
    assert.equal(existsSync(fileOf(home)), false)
  })

  test('nothing adopted: the old entries go, and no old key works', async () => {
    const home = newHome()
    await died(home, { a: KEY_A })
    const t = make(home)
    await t.h.start([])
    assert.equal((await post(t.h.urlOf('a')!, KEY_A, INIT)).status, 401)
    await until(() => !existsSync(fileOf(home)), 'the old file to go')
    assert.deepEqual([t.lost, t.discarded], [[], []])
  })

  test('the saved port busy for a moment is waited for; a slot revoked meanwhile does not come back', async () => {
    const home = newHome()
    const port = await died(home, { a: KEY_A, b: KEY_B })
    const other = await squat(port)
    const t = make(home, { portWaitMs: 5000 })
    const starting = t.h.start(['a', 'b'])
    await until(() => t.asked.length === 2, 'the grants to be read')
    t.h.revoke('b')
    await other.close()
    assert.equal(await starting, port)
    await open(t.h.urlOf('a')!, KEY_A)
    assert.equal((await post(t.h.urlOf('b')!, KEY_B, INIT)).status, 401)
  })

  test('the saved port taken for good: another port, the old keys refused, who lost the tools is told', async () => {
    const home = newHome()
    const port = await died(home, { a: KEY_A, idle: KEY_B }, ['idle'])
    const other = await squat(port)
    try {
      const t = make(home, { portWaitMs: 200 })
      const now = await t.h.start(['a', 'idle'])
      assert.notEqual(now, port)
      assert.equal((await post(t.h.urlOf('a')!, KEY_A, INIT)).status, 401)
      assert.deepEqual(t.discarded, ['a', 'idle'])
      assert.deepEqual(t.lost, [['a', true]], 'a server that never had a client is not missed')
      assert.equal(t.logs.filter(l => /slot a: .*swap/.test(l)).length, 1)
      assert.ok(!t.logs.join().includes(KEY_A))
      await until(() => !existsSync(fileOf(home)), 'the discarded digests to leave the disk')
    } finally { await other.close() }
  })

  test('a restored slot whose client does not come back is lost, once, and found again when it does', async () => {
    const home = newHome()
    await died(home, { a: KEY_A, b: KEY_B, idle: 'c'.repeat(32) }, ['idle'])
    const t = make(home, { lostAfterMs: 400 })
    await t.h.start(['a', 'b', 'idle'])
    await open(t.h.urlOf('b')!, KEY_B)
    await until(() => t.lost.length > 0, 'the report')
    assert.deepEqual(t.lost, [['a', true]])
    await open(t.h.urlOf('a')!, KEY_A)
    assert.deepEqual(t.lost, [['a', true], ['a', false]])
  })

  test('a slot its owner cannot make again is not restored, and is told', async () => {
    const home = newHome()
    await died(home, { a: KEY_A })
    const t = make(home, { restore: () => undefined })
    await t.h.start(['a'])
    assert.equal((await post(t.h.urlOf('a')!, KEY_A, INIT)).status, 401)
    assert.deepEqual([t.lost, t.discarded], [[['a', true]], ['a']])
  })

  test('a file that is not whole counts as absent, and is said in the log', async () => {
    const good = { v: 1, port: 5000, slots: { a: { sha256: sha(KEY_A) } } }
    assert.equal(parseSavedHost(JSON.stringify(good)).slots.size, 1)
    const slotOf = (s: unknown) => ({ ...good, slots: { a: s } })
    const bad = [{ ...good, v: 2 }, { ...good, port: 0 }, { ...good, port: '5000' }, { ...good, slots: [] }, { ...good, slots: { '../x': good.slots.a } },
      slotOf({ sha256: 'abc' }), slotOf({ ...good.slots.a, seen: 1 }), slotOf({ ...good.slots.a, data: 'x' }), []].map(x => JSON.stringify(x))
    for (const text of ['{', ...bad]) assert.throws(() => parseSavedHost(text), text)
    const home = newHome()
    mkdirSync(dirname(fileOf(home)), { recursive: true })
    writeFileSync(fileOf(home), bad[5]!)
    const t = make(home)
    await t.h.start(['a'])
    assert.equal((await post(t.h.urlOf('a')!, KEY_A, INIT)).status, 401)
    assert.match(t.logs.join('\n'), /estado do servidor MCP ignorado/)
  })
})
