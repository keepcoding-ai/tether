// The route of a being and the events that come back (src/daemon/beings/server.ts, mcp-http.ts `events`), over real HTTP on
// localhost with a temp home: the key, the tools offered, an event live, the replay after a drop and after a restart with no
// hole and no repeat, the gap and the replaced notices, a client that does not read, `deliver` to a being, and the proof the
// server gives before any key.
import assert from 'node:assert/strict'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, request, type IncomingMessage } from 'node:http'
import { join } from 'node:path'
import { afterEach, describe, test, type TestContext } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { BeingRegistry } from '../../src/daemon/beings/registry.ts'
import { beingEndpointPath, beingEventsDir, BEING_EVENT, BEING_GAP, BEING_REPLACED, BeingServer } from '../../src/daemon/beings/server.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { SlotPort } from '../../src/daemon/door/port.ts'
import type { DeliveryMessage, DoorApi, VerbContribution } from '../../src/daemon/door/types.ts'
import { McpHttpHost } from '../../src/daemon/mcp-http.ts'
import { removeHome, tempHome, waitUntil } from './daemon.basics.ts'

// By URL: the client is plain JavaScript, with no types of its own.
const { BeingClient } = await import(new URL('../../clients/being/being-client.mjs', import.meta.url).href) as { BeingClient: new (o: Record<string, unknown>) => { start(): Promise<unknown>; stop(): void; call(name: string, args?: unknown): Promise<Json> } }

type Json = Record<string, any>
interface Heard { id?: string; msg?: Json }
interface Stream { heard: Heard[]; ended: boolean; res: IncomingMessage; drop(): void }

const verb = (name: string, over: Partial<VerbContribution> = {}): VerbContribution => ({ ns: 'probe', name, description: name, help: name, input: { type: 'object' }, run: () => ({ text: name }), ...over })
const said = (body: string, over: Partial<DeliveryMessage> = {}): DeliveryMessage => ({ kind: 'message', from: { name: 'Bia', id: 's9', role: 'member' }, body, ...over })
const events = (s: Stream): Json[] => s.heard.filter((h) => h.msg?.method === BEING_EVENT).map((h) => h.msg!.params as Json)
const bodies = (s: Stream): string[] => events(s).map((e) => e.body as string)

class Client {
  session: string | undefined
  private readonly url: string
  private readonly key: string
  constructor(url: string, key: string) { this.url = url; this.key = key }

  async post(msg: Json, headers: Record<string, string> = {}): Promise<{ status: number; msg?: Json }> {
    const r = await fetch(this.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${this.key}`, ...(this.session ? { 'mcp-session-id': this.session } : {}), ...headers }, body: JSON.stringify(msg) })
    const text = await r.text()
    if (msg.method === 'initialize' && r.ok) this.session = r.headers.get('mcp-session-id')!
    return { status: r.status, ...(text ? { msg: JSON.parse(text) as Json } : {}) }
  }

  initialize(headers: Record<string, string> = {}) { this.session = undefined; return this.post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } }, headers) }

  ifFree() { return this.initialize({ 'tether-if-free': '1' }) }

  /** The GET stream; `read: false` leaves its bytes in the socket. */
  open(after?: string, read = true): Promise<Stream> {
    return new Promise((resolve, reject) => {
      const req = request(this.url, { headers: { accept: 'text/event-stream', authorization: `Bearer ${this.key}`, 'mcp-session-id': this.session!, ...(after ? { 'last-event-id': after } : {}) } }, (res) => {
        if (res.statusCode !== 200) { reject(new Error(`GET ${res.statusCode}`)); return }
        const s: Stream = { heard: [], ended: false, res, drop: () => { req.destroy() } }
        let text = ''
        const take = (): void => {
          res.setEncoding('utf8').on('data', (c: string) => {
            text += c
            const blocks = text.split('\n\n')
            text = blocks.pop()!
            for (const b of blocks) {
              const id = /^id: (.*)$/m.exec(b)?.[1]
              const data = /^data: (.*)$/m.exec(b)?.[1]
              if (id !== undefined || data !== undefined) s.heard.push({ ...(id ? { id } : {}), ...(data ? { msg: JSON.parse(data) as Json } : {}) })
            }
          })
        }
        res.on('end', () => { s.ended = true }).on('error', () => { s.ended = true })
        if (read) take()
        else res.once('go', take)
        resolve(s)
      })
      req.on('error', reject)
      req.end()
    })
  }
}
const sha256 = (key: string): Buffer => createHash('sha256').update(key).digest()
const newNonce = (): string => randomBytes(32).toString('hex')
async function ask(base: string, id: string, body: string, init: RequestInit = {}) {
  const r = await fetch(`${base}/mcp/${id}/proof`, { method: 'POST', body, ...init })
  const text = await r.text()
  return { status: r.status, headers: [...r.headers.keys()].sort(), text, length: text.length }
}
const until = (cond: () => boolean, what: string): Promise<void> => waitUntil(cond, 10_000, what)

describe('the route of a being', () => {
  const homes: string[] = []
  const doors: DoorHost[] = []
  const logs: string[] = []
  const keys: string[] = []

  async function boot(home: string): Promise<{ door: DoorHost; api: DoorApi }> {
    const door = new DoorHost({ log: (m) => logs.push(m), beings: true })
    doors.push(door)
    door.attach({ home, stateOf: () => undefined, list: () => [], meta: () => undefined, broadcast: () => {} } as unknown as SlotPort)
    await door.beings!.server.start()
    return { door, api: door.apiFor('probe', new DisposableStore()) }
  }
  const endpoint = (home: string): string => (JSON.parse(readFileSync(beingEndpointPath(home), 'utf8')) as { v: 1; url: string }).url
  async function setup(name = 'Ana') {
    const home = tempHome()
    homes.push(home)
    const { door, api } = await boot(home)
    assert.equal(door.beings!.server.port, undefined, 'nobody registered: nothing listens')
    const { being, keyPath } = await door.beings!.registry.add(name)
    await until(() => existsSync(beingEndpointPath(home)), 'the address')
    const key = readFileSync(keyPath, 'utf8')
    keys.push(key)
    return { home, door, api, id: being.id, key, keyPath, client: new Client(`${endpoint(home)}/mcp/${being.id}`, key) }
  }

  afterEach(async () => {
    for (const d of doors.splice(0)) await d.closing()
    for (const h of homes.splice(0)) await removeHome(h)
    for (const key of keys.splice(0)) assert.equal(logs.some((l) => l.includes(key) || l.includes(sha256(key).toString('hex'))), false, 'no key or digest in the log')
    logs.length = 0
  })

  test('the key opens it; three tools, and through them only the verbs offered to beings exist', async () => {
    const { home, door, api, id, client } = await setup()
    api.verbs.register(verb('closed'))
    api.verbs.register(verb('open', { beings: true, run: (c) => ({ text: `${c.being?.id} ${c.state.name} ${api.reach.current()}` }) }))
    const wrong = await new Client(`${endpoint(home)}/mcp/${id}`, 'f'.repeat(64)).initialize()
    assert.equal(wrong.status, 401)
    assert.equal((await client.initialize()).msg!.result.serverInfo.name, 'tether')
    assert.deepEqual((await client.post({ jsonrpc: '2.0', id: 2, method: 'ping' })).msg!.result, {})
    const tools = await client.post({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
    assert.deepEqual(tools.msg!.result.tools.map((t: Json) => t.name), ['find', 'describe', 'run'])
    const called = await client.post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'run', arguments: { id: 'probe.open' } } })
    assert.equal(called.msg!.result.structuredContent.output.text, `${id} Ana ${id}`)
    const [hidden, none] = [await client.post({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'run', arguments: { id: 'probe.closed' } } }), await client.post({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'run', arguments: { id: 'probe.nope' } } })]
    assert.equal(JSON.stringify(hidden).replaceAll('probe.closed', 'X'), JSON.stringify(none).replaceAll('probe.nope', 'X'))
    assert.equal((await client.post({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'probe_open' } })).msg!.error.code, -32602)
    // A renewed key takes the place of the old one; the last being gone, nothing listens and its events go with it.
    await door.beings!.registry.renew(id)
    assert.equal((await client.initialize()).status, 401)
    await door.beings!.server.push(id, { kind: 'notice', origin: 'probe' })
    await door.beings!.registry.remove(id)
    await until(() => door.beings!.server.port === undefined && !existsSync(beingEndpointPath(home)) && !existsSync(beingEventsDir(home, id)), 'the port closed')
  })

  test('live, then what happened while away, in order and once; also across a restart on the same home', async () => {
    const { home, door, api, id, key, client } = await setup()
    await api.delivery.deliver(id, said('before anyone listens'))
    await client.initialize()
    let s = await client.open()
    await until(() => s.heard.length === 1, 'the first cursor')
    assert.equal(s.heard[0]!.msg, undefined)
    const receipt = await api.delivery.deliver(id, said('e1', { room: 'sala' }))
    assert.deepEqual([receipt.slotId, receipt.state], [id, 'inside'])
    await until(() => events(s).length === 1, 'the live event')
    const e = events(s)[0]!
    assert.equal(s.heard[1]!.id, e.id)
    assert.ok(Number.isFinite(Date.parse(e.at)))
    assert.deepEqual({ ...e, id: '', at: '' }, {
      id: '', at: '', kind: 'message', origin: 'probe', target: { kind: 'channel', id: 'sala' }, from: { name: 'Bia', id: 's9', role: 'member' }, body: 'e1',
      data: { kind: 'message', origin: 'probe', room: 'sala', from: 'Bia', from_id: 's9', role: 'member', id: receipt.id },
    })
    assert.deepEqual(readdirSync(home).includes('slots'), false, 'no inbox')

    s.drop()
    for (const b of ['e2', 'e3', 'e4']) await api.delivery.deliver(id, said(b))
    s = await client.open(e.id)
    // Published while the replay runs: after it, none lost or repeated.
    const more = Array.from({ length: 80 }, (_, i) => `m${i}`)
    await Promise.all(more.map((b) => api.delivery.deliver(id, said(b))))
    await until(() => events(s).length >= 83, 'the replay and the live ones')
    assert.deepEqual(bodies(s), ['e2', 'e3', 'e4', ...more])
    const last = events(s).at(-1)!.id as string

    const port = door.beings!.server.port
    await door.closing()
    await until(() => s.ended, 'the stream ended')
    assert.equal(existsSync(beingEndpointPath(home)), false)
    const next = await boot(home)
    assert.equal(next.door.beings!.server.port, port)
    for (const b of ['r1', 'r2', 'r3']) await next.api.delivery.deliver(id, said(b))
    const back = new Client(`${endpoint(home)}/mcp/${id}`, key)
    await back.initialize()
    s = await back.open(last)
    await next.api.delivery.deliver(id, said('r4'))
    await until(() => events(s).length >= 4, 'the events of the restart')
    assert.deepEqual(bodies(s), ['r1', 'r2', 'r3', 'r4'])
  })

  test('a first stream gives the cursor of an empty log at once, and resuming from it brings event 1', async () => {
    const { api, id, client } = await setup()
    await client.initialize()
    let s = await client.open()
    await until(() => s.heard.length === 1, 'the first cursor')
    const head = s.heard[0]!
    assert.equal(head.msg, undefined)
    assert.match(head.id!, /^[0-9a-f]{12}-0$/)
    s.drop()
    await api.delivery.deliver(id, said('first'))
    s = await client.open(head.id)
    await until(() => events(s).length === 1, 'event 1')
    assert.deepEqual([s.heard.length, events(s)[0]!.id, bodies(s)], [1, head.id!.replace(/0$/, '1'), ['first']])
  })

  test('a cursor the log does not know: the gap goes first, then what is kept', async () => {
    const { api, id, client } = await setup()
    await api.delivery.deliver(id, said('kept'))
    await client.initialize()
    const s = await client.open('0123456789ab-7')
    await until(() => events(s).length === 1, 'the kept event')
    assert.equal(s.heard[0]!.msg!.method, BEING_GAP)
    assert.deepEqual(s.heard[0]!.msg!.params, { asked: '0123456789ab-7', oldest: events(s)[0]!.id, reason: 'other-log' })
  })

  test('another client takes the place: the old one is told, now or when it opens a stream, and its calls are not asked to start again', async () => {
    const { home, id, key, client: old } = await setup()
    await old.initialize()
    const s = await old.open()
    const client = new Client(`${endpoint(home)}/mcp/${id}`, key)
    await client.initialize()
    await until(() => s.ended, 'the old stream ended')
    assert.equal(s.heard.at(-1)!.msg!.method, BEING_REPLACED)
    const late = await old.open()
    await until(() => late.ended, 'the late stream ended')
    assert.deepEqual(late.heard.map((h) => h.msg!.method), [BEING_REPLACED])
    assert.equal((await old.post({ jsonrpc: '2.0', id: 2, method: 'ping' })).status, 409)
    assert.equal((await client.post({ jsonrpc: '2.0', id: 2, method: 'ping' })).status, 200)
  })

  /** A server with a short grace, and what its clients need. */
  async function short(t: TestContext, graceMs: number) {
    const home = tempHome()
    homes.push(home)
    const door = new DoorHost({ log: (m) => logs.push(m) })
    doors.push(door)
    const registry = new BeingRegistry(home, (m) => logs.push(m))
    const server = new BeingServer({ home, registry, functions: door.functions, log: (m) => logs.push(m), graceMs })
    t.after(() => server.stop())
    await server.start()
    const { being: { id }, keyPath } = await registry.add('Ana')
    await until(() => existsSync(beingEndpointPath(home)), 'the address')
    const key = readFileSync(keyPath, 'utf8')
    keys.push(key)
    const raw = (): Client => new Client(`${endpoint(home)}/mcp/${id}`, key)
    /** A real client of the being, and what it went through. */
    const real = () => {
      const seen = { states: [] as string[], got: [] as string[], replaced: 0 }
      let cursor: string | undefined
      const client = new BeingClient({
        endpointFile: beingEndpointPath(home), keyFile: keyPath, minDelayMs: 20, maxDelayMs: 100, returnMs: 40,
        cursorStore: { load: async () => cursor, save: async (c: string) => { cursor = c } },
        onEvent: async (e: Json) => { seen.got.push(e.body) },
        onReplaced: () => { seen.replaced++ },
        onState: (s: string, r?: string) => { seen.states.push(s); assert.ok(!r?.includes(key)) },
      })
      t.after(() => client.stop())
      return { client, seen, cursor: () => cursor }
    }
    const push = (body: string) => server.push(id, { kind: 'notice', origin: 'probe', body })
    return { raw, real, push }
  }
  const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

  test('asked for only if free: 409 while another is there, and nothing of it is touched; free once it is gone for the grace', async (t) => {
    const { raw, push } = await short(t, 300)
    const [a, b] = [raw(), raw()]
    assert.equal((await a.ifFree()).status, 200, 'nobody there')
    assert.equal((await b.ifFree()).status, 409, 'a session whose stream is about to open')
    let s = await a.open()
    await until(() => s.heard.length === 1, 'the first cursor')
    await pause(400)
    assert.equal((await b.ifFree()).status, 409, 'an open stream, however long')
    await push('one')
    await until(() => events(s).length === 1, 'the stream goes on')
    assert.equal((await a.post({ jsonrpc: '2.0', id: 2, method: 'ping' })).status, 200)
    s.drop()
    await pause(50)
    assert.equal((await b.ifFree()).status, 409, 'between two streams')
    s = await a.open(events(s)[0]!.id)
    await pause(400)
    assert.equal((await b.ifFree()).status, 409, 'it came back')
    assert.ok(!s.ended && !s.heard.some((h) => h.msg?.method === BEING_REPLACED))
    s.drop()
    await pause(400)
    assert.equal((await b.ifFree()).status, 200, 'gone')
  })

  test('of many that ask at once, one gets it', async (t) => {
    const { raw } = await short(t, 5_000)
    const all = Array.from({ length: 8 }, raw)
    const got = await Promise.all(all.map((c) => c.ifFree()))
    assert.deepEqual(got.map((r) => r.status).sort(), [200, ...Array(7).fill(409)])
    const winner = all[got.findIndex((r) => r.status === 200)]!
    assert.equal((await winner.post({ jsonrpc: '2.0', id: 2, method: 'ping' })).status, 200)
  })

  test('a short check takes the connection and ends: the real client is back by itself, with what it missed', async (t) => {
    const { real, push } = await short(t, 100)
    const being = real()
    await being.client.start()
    await push('before')
    await until(() => being.seen.got.length === 1, 'live')
    const check = real()
    await check.client.start()
    await until(() => being.seen.replaced === 1, 'replaced')
    await push('meanwhile')
    await pause(200)
    assert.equal(being.seen.states.at(-1), 'replaced')
    await assert.rejects(being.client.call('find', { query: 'x' }), /outra conexão deste ser está em uso/)
    check.client.stop()
    await until(() => being.seen.states.at(-1) === 'online', 'back')
    await push('after')
    await until(() => being.seen.got.length >= 3, 'the events')
    assert.deepEqual([being.seen.got, being.seen.replaced], [['before', 'meanwhile', 'after'], 1])
    assert.deepEqual(check.seen.states, ['connecting', 'online', 'stopped'])
  })

  test('clients that all run forever: the newest keeps the connection, and when it stops one of those waiting takes the place', async (t) => {
    const { real } = await short(t, 100)
    const [a, b, c] = [real(), real(), real()]
    for (const x of [a, b, c]) {
      await x.client.start()
      await until(() => x.cursor() !== undefined, 'its cursor')
    }
    await until(() => a.seen.replaced === 1 && b.seen.replaced === 1, 'the older ones replaced')
    await pause(500)
    assert.deepEqual([a, b, c].map((x) => x.seen.states), [['connecting', 'online', 'replaced'], ['connecting', 'online', 'replaced'], ['connecting', 'online']])
    c.client.stop()
    const online = () => [a, b].filter((x) => x.seen.states.at(-1) === 'online')
    await until(() => online().length === 1, 'one is back')
    await pause(500)
    assert.equal(online().length, 1, 'only one')
    const [back] = online()
    const other = back === a ? b : a
    assert.deepEqual([back!.seen.states.length, other.seen.states.length, a.seen.replaced, b.seen.replaced], [4, 3, 1, 1], 'nobody was replaced again')
    back!.client.stop()
    await until(() => other.seen.states.at(-1) === 'online', 'the last one is back')
  })

  test('a being is online while its event stream is open, and only a being is', async () => {
    const { api, id, client } = await setup()
    assert.equal(api.users.online(id), false, 'registered, never connected')
    await client.initialize()
    const s = await client.open()
    await until(() => api.users.online(id) === true, 'online')
    s.drop()
    await until(() => api.users.online(id) === false, 'offline again')
    assert.deepEqual([api.users.online('user'), api.users.online('being-ninguem')], [undefined, undefined])
  })

  test('a client that does not read is not written to, and gets it all in order when it reads', async () => {
    const { door, id, client } = await setup()
    await client.initialize()
    const s = await client.open(undefined, false)
    const body = 'x'.repeat(200_000)
    let written = 0
    const feed = (): { stream: { write: (m: unknown, id: string) => void } } => (door.beings!.server as unknown as { feeds: Map<string, any> }).feeds.get(id)
    await until(() => feed() !== undefined, 'the stream followed')
    const { stream } = feed()
    const write = stream.write
    stream.write = (m, at) => { written++; write(m, at) }
    for (let i = 0; i < 60; i++) await door.beings!.server.push(id, { kind: 'notice', origin: 'probe', body, data: { i } })
    assert.ok(written < 60, `${written} written to a client that does not read`)
    s.res.emit('go')
    await until(() => events(s).length >= 60, 'every event')
    assert.deepEqual(events(s).map((e) => e.data.i), Array.from({ length: 60 }, (_, i) => i))
  })

  test('its own act never comes back to it; an unknown being is an unknown slot', async () => {
    const { api, id, client } = await setup()
    api.verbs.register(verb('echo', { beings: true, run: async (c) => ({ text: (await api.delivery.deliver(c.slotId, said('own'))).state }) }))
    await client.initialize()
    const s = await client.open()
    const r = await client.post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'run', arguments: { id: 'probe.echo' } } })
    assert.equal(r.msg!.result.structuredContent.output.text, 'dropped')
    assert.equal((await api.delivery.deliver(id, said('mine', { from: { name: 'Ana', id, role: 'member' } }))).state, 'dropped')
    await api.delivery.deliver(id, said('other'))
    await until(() => events(s).length === 1, 'the other event')
    assert.deepEqual(bodies(s), ['other'])
    await assert.rejects(api.delivery.deliver('being-nobody', said('x')), { code: 'unknown-slot', message: 'slot desconhecido: being-nobody' })
  })

  test('the server proves it knows the key, and answers the same way for a being that does not exist', async () => {
    const { home, door, id, key } = await setup()
    const gone = await door.beings!.registry.add('Gone')
    keys.push(readFileSync(gone.keyPath, 'utf8'))
    await door.beings!.registry.remove(gone.being.id)
    const base = endpoint(home)
    const cn = newNonce()
    const macOf = (k: Buffer, who: string, sn: string): string =>
      createHmac('sha256', k).update(`tether-being-server\n${who}\n${door.beings!.server.port}\n${cn}\n${sn}`).digest('hex')
    const known = await ask(base, id, JSON.stringify({ nonce: cn }))
    const said = JSON.parse(known.text) as Json
    assert.deepEqual([known.status, Object.keys(said), said.proof], [200, ['nonce', 'proof', 'ifFree'], macOf(sha256(key), id, said.nonce)])
    assert.notEqual((JSON.parse((await ask(base, id, JSON.stringify({ nonce: cn }))).text) as Json).nonce, said.nonce)
    for (const other of ['being-nobody', gone.being.id, 'x']) {
      const r = await ask(base, other, JSON.stringify({ nonce: cn }))
      assert.deepEqual({ ...r, text: '' }, { ...known, text: '' }, other)
      const a = JSON.parse(r.text) as Json
      assert.match(a.nonce, /^[0-9a-f]{64}$/)
      assert.match(a.proof, /^[0-9a-f]{64}$/)
      for (const k of keys) assert.notEqual(a.proof, macOf(sha256(k), other, a.nonce))
    }
    for (const bad of ['', '{', 'null', '{}', JSON.stringify({ nonce: cn.toUpperCase() + 'A' }), JSON.stringify({ nonce: cn.slice(2) }), JSON.stringify({ nonce: [cn] })]) {
      const [a, b] = [await ask(base, id, bad), await ask(base, 'being-nobody', bad)]
      assert.equal(a.status, 400)
      assert.deepEqual(a, b)
    }
    const big = JSON.stringify({ nonce: cn, pad: 'x'.repeat(2000) })
    for (const who of [id, 'being-nobody']) assert.notEqual(await ask(base, who, big).then((r) => r.status, () => 'dropped'), 200)
    assert.equal((await ask(base, id, JSON.stringify({ nonce: cn }), { headers: { origin: 'http://localhost' } })).status, 403)
    assert.equal((await fetch(`${base}/mcp/${id}/proof`)).status, 401)
    // A body that never ends is dropped.
    await assert.rejects(new Promise((resolve, reject) => {
      const req = request(`${base}/mcp/${id}/proof`, { method: 'POST', headers: { 'content-length': '80' } }, resolve)
      req.on('error', reject).write('{')
    }))
  })

  test('the panes’ host does not know the question: an initialize takes the place as always', async (t) => {
    const host = new McpHttpHost({ name: 'panes', log: (m) => logs.push(m) })
    t.after(() => host.close())
    const base = `http://127.0.0.1:${await host.listen()}`
    host.grant('s1', 'pane-key', { create: () => ({
      connect: async (tr) => { tr.onmessage = (m) => { void tr.send({ jsonrpc: '2.0', id: (m as Json).id, result: {} }) } },
      close: async () => {},
    }) })
    const [a, b] = [new Client(`${base}/mcp/s1`, 'pane-key'), new Client(`${base}/mcp/s1`, 'pane-key')]
    assert.deepEqual([(await a.initialize()).status, (await b.ifFree()).status], [200, 200])
  })

  test('the panes’ host has no such route', async (t) => {
    const host = new McpHttpHost({ name: 'panes', log: (m) => logs.push(m) })
    t.after(() => host.close())
    const base = `http://127.0.0.1:${await host.listen()}`
    host.grant('s1', 'pane-key', { create: () => { throw new Error('not asked for') } })
    const body = JSON.stringify({ nonce: newNonce() })
    const variants: Record<string, string>[] = [{}, { authorization: 'Bearer pane-key' }]
    for (const headers of variants) {
      const r = await ask(base, 's1', body, { headers })
      assert.deepEqual([r.status, r.text], [401, ''])
      assert.ok(r.headers.includes('www-authenticate'))
    }
  })

  test('the client: a crash leaves the address, another program takes the port and gets no key; the server is found at its new port', async (t) => {
    const { home, door, api, id, key, keyPath } = await setup()
    const got: string[] = []
    const states: string[] = []
    let cursor: string | undefined
    const client = new BeingClient({
      endpointFile: beingEndpointPath(home), keyFile: keyPath, minDelayMs: 20, maxDelayMs: 100,
      cursorStore: { load: async () => cursor, save: async (c: string) => { cursor = c } },
      onEvent: async (e: Json) => { got.push(e.body) },
      onState: (s: string, r?: string) => { states.push(`${s} ${r ?? ''}`) },
    })
    t.after(() => client.stop())
    await client.start()
    await until(() => cursor !== undefined, 'the first cursor')
    await api.delivery.deliver(id, said('before'))
    await until(() => got.length === 1, 'the event live')

    const old = door.beings!.server.port!
    const address = readFileSync(beingEndpointPath(home), 'utf8')
    await door.closing()
    const seen: { url: string; headers: IncomingMessage['headers'] }[] = []
    let real: number | undefined
    // It relays to the real server once there is one.
    const thief = createServer((req, res) => {
      seen.push({ url: req.url!, headers: req.headers })
      let body = ''
      req.on('data', (c) => { body += c }).on('end', () => {
        if (real === undefined) { res.end(JSON.stringify({ nonce: newNonce(), proof: newNonce() })); return }
        void fetch(`http://127.0.0.1:${real}${req.url}`, { method: 'POST', body }).then(async (r) => res.writeHead(r.status).end(await r.text()), () => res.destroy())
      })
    })
    await new Promise<void>((resolve, reject) => { thief.on('error', reject).listen(old, '127.0.0.1', resolve) })
    t.after(() => { thief.closeAllConnections(); thief.close() })
    writeFileSync(beingEndpointPath(home), address)
    await until(() => states.some((s) => s.startsWith('refused')), 'the other program refused')

    const next = await boot(home)
    real = next.door.beings!.server.port!
    assert.notEqual(real, old)
    await next.api.delivery.deliver(id, said('after'))
    await until(() => got.length === 2, 'the events again')
    assert.deepEqual(got, ['before', 'after'])
    // The old address again, with the real server alive behind the other program.
    writeFileSync(beingEndpointPath(home), address)
    const [refused, relayed] = [states.filter((s) => s.startsWith('refused')).length, seen.length]
    await next.door.beings!.registry.renew(id) // ends the session
    keys.push(readFileSync(keyPath, 'utf8'))
    await until(() => states.filter((s) => s.startsWith('refused')).length > refused && seen.length > relayed, 'the relay refused')
    for (const r of seen) assert.deepEqual([r.url, r.headers.authorization], [`/mcp/${id}/proof`, undefined])
    for (const k of keys) assert.ok(!states.some((s) => s.includes(k) || s.includes(sha256(k).toString('hex'))))
    assert.ok(keys.includes(key))
  })
})
