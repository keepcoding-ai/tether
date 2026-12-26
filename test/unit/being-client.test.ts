// The reference client of the beings (clients/being/) against a fake server: what it hands over, in which order, and what it
// remembers across drops and restarts. And whom it gives its key to: only a server that proved to be the tether.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type Store = { load(): Promise<string | undefined>; save(cursor: string): Promise<void> }
type Client = { start(): Promise<unknown>; stop(): void; call(name: string, args?: unknown): Promise<any> }
type Module = { BeingClient: new (o: Record<string, unknown>) => Client; fileCursorStore(path: string): Store }
// By URL: the client is plain JavaScript, with no types of its own.
const { BeingClient, fileCursorStore } = await import(new URL('../../clients/being/being-client.mjs', import.meta.url).href) as Module

async function until(done: () => boolean | Promise<boolean>, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms
  while (!await done()) {
    if (Date.now() > end) assert.fail(`timed out: ${what}`)
    await new Promise(r => setTimeout(r, 10))
  }
}

const KEY = 'a1b2c3d4'
const sha256 = (key: string): Buffer => createHash('sha256').update(key).digest()
const proofOf = (key: string, port: number, cn: string, sn: string): string =>
  createHmac('sha256', sha256(key)).update(`tether-being-server\nbeing-ana\n${port}\n${cn}\n${sn}`).digest('hex')
async function bodyOf(req: IncomingMessage): Promise<string> {
  let text = ''
  for await (const c of req) text += c
  return text
}
const event = (n: number): string => `event: message\nid: e-${n}\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tether/event', params: { id: `e-${n}`, kind: 'notice', body: `n${n}` } })}\n\n`

/** Under load Windows can hold the write of a small file for many seconds: only the test of the cursor's file waits for one. */
const FILE_MS = 60_000
function memoryStore(): Store {
  let kept: string | undefined
  return { load: async () => kept, save: async (cursor) => { kept = cursor } }
}

async function fake(t: TestContext, { file = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'being-client-'))
  const state = { stream: undefined as ServerResponse | undefined, session: 0, resumed: [] as (string | undefined)[], paths: new Set<string>(), hosts: new Set<string>(), nonces: [] as string[], log: [] as number[], key: KEY, redirect: undefined as string | undefined,
    /** The server knows `tether-if-free`. */
    ifFree: true,
    /** Another client is there: who asks only if free gets 409. */
    busy: false,
    /** The next `notifications/initialized` finds the session replaced. */
    lostOpening: false,
    /** The proofs and the initializes, in the order they came. */
    asks: [] as string[] }
  const answer = (req: IncomingMessage, res: ServerResponse): void => {
    state.paths.add(req.url!)
    state.hosts.add(req.headers.host!)
    if (req.url!.endsWith('/proof')) {
      assert.equal(req.headers.authorization, undefined)
      void bodyOf(req).then(text => {
        const cn = JSON.parse(text).nonce as string
        const nonce = randomBytes(32).toString('hex')
        state.nonces.push(cn)
        state.asks.push('proof')
        res.writeHead(200).end(JSON.stringify({ nonce, proof: proofOf(state.key, port, cn, nonce), ...(state.ifFree ? { ifFree: true } : {}) }))
      })
      return
    }
    if (state.redirect) { res.writeHead(307, { location: state.redirect }).end(); return }
    if (req.headers.authorization !== `Bearer ${state.key}`) { res.writeHead(401).end(); return }
    if (req.method === 'GET') {
      const after = req.headers['last-event-id'] as string | undefined
      state.resumed.push(after)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.flushHeaders()
      state.stream = res
      if (after === undefined) res.write('id: e-0\n\n')
      else for (const n of state.log) if (n > Number(after.slice(2))) res.write(event(n))
      return
    }
    let text = ''
    req.on('data', c => { text += c })
    req.on('end', () => {
      const m = JSON.parse(text)
      if (m.method === 'initialize') {
        const asked = req.headers['tether-if-free'] !== undefined
        state.asks.push(asked ? 'if-free' : 'take')
        if (asked && state.ifFree && state.busy) { res.writeHead(409).end(); return }
        state.session++
      } else if (state.lostOpening) { state.lostOpening = false; res.writeHead(409).end(); return }
      else if (req.headers['mcp-session-id'] !== `s${state.session}`) { res.writeHead(404).end(); return }
      if (m.id === undefined) { res.writeHead(202).end(); return }
      const result = m.method === 'initialize' ? { protocolVersion: '2025-06-18' } : m.method === 'ping' ? {} : { content: [{ type: 'text', text: m.params.name }] }
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': `s${state.session}` }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }))
    })
  }
  const server = createServer(answer)
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  const endpointFile = join(dir, 'endpoint.json')
  const keyFile = join(dir, 'being-ana.key')
  const address = (at: number): void => writeFileSync(endpointFile, JSON.stringify({ v: 1, url: `http://localhost:${at}` }))
  address(port)
  writeFileSync(keyFile, `${KEY}\n`)
  const clients: Client[] = []
  t.after(() => { for (const c of clients) c.stop(); server.closeAllConnections(); server.close() })
  const store = file ? fileCursorStore(join(dir, 'cursor')) : memoryStore()
  const client = (o: Record<string, unknown> = {}): Client => {
    const c = new BeingClient({ endpointFile, keyFile, cursorStore: store, minDelayMs: 20, maxDelayMs: 100, ...o })
    clients.push(c)
    return c
  }
  const push = (n: number): void => { state.log.push(n); state.stream!.write(event(n)) }
  /** Another client takes the connection, and is there from now on. */
  const replace = (): void => {
    state.busy = true
    state.session++
    state.stream!.end(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tether/replaced', params: {} })}\n\n`)
  }
  return { state, store, client, push, replace, keyFile, port, address }
}

/** Another program at the address: records every request and answers as told. */
async function stranger(t: TestContext, answer: (req: IncomingMessage, res: ServerResponse, body: string) => unknown) {
  const seen: { url: string; headers: IncomingMessage['headers']; body: string }[] = []
  const server = createServer((req, res) => {
    void bodyOf(req).then(body => { seen.push({ url: req.url!, headers: req.headers, body }); return answer(req, res, body) }).catch(() => res.destroy())
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  t.after(() => { server.closeAllConnections(); server.close() })
  return { seen, port: (server.address() as AddressInfo).port }
}

/** No request carried the key, its digest or an Authorization header, and only challenges came. */
function gotNoKey(seen: { url: string; headers: IncomingMessage['headers']; body: string }[]): void {
  assert.ok(seen.length > 0)
  for (const r of seen) {
    assert.equal(r.headers.authorization, undefined)
    assert.equal(r.url, '/mcp/being-ana/proof')
    const all = JSON.stringify(r)
    assert.ok(!all.includes(KEY) && !all.includes(sha256(KEY).toString('hex')))
  }
}

test('events come one at a time, in order, without repeats, and the cursor follows the handler', async t => {
  const { state, store, client, push, port } = await fake(t)
  const got: string[] = []
  let running = 0
  const c = client({
    onEvent: async (e: { id: string }) => {
      assert.equal(++running, 1, 'one handler at a time')
      const before = await store.load()
      await new Promise(r => setTimeout(r, 15))
      got.push(`${e.id} after ${before}`)
      running--
    },
  })
  await c.start()
  push(1); push(2); push(2); push(3)
  await until(async () => await store.load() === 'e-3', 5000, 'the last cursor')
  assert.deepEqual(got, ['e-1 after e-0', 'e-2 after e-1', 'e-3 after e-2'])
  assert.deepEqual([...state.paths], ['/mcp/being-ana/proof', '/mcp/being-ana'])
  assert.deepEqual([...state.hosts], [`127.0.0.1:${port}`], 'never the other address of localhost')
})

test('a new client goes on from the cursor saved in a file, and a crash before the save repeats the event', async t => {
  const { state, store, client, push } = await fake(t, { file: true })
  const first: string[] = []
  const crashing = { load: store.load, save: async (cursor: string) => { if (cursor === 'e-2') throw new Error('crash'); await store.save(cursor) } }
  const a = client({ cursorStore: crashing, onEvent: async (e: { id: string }) => { first.push(e.id) } })
  await a.start()
  push(1); push(2)
  await until(() => first.length === 2, FILE_MS, 'both handled')
  a.stop()
  const second: string[] = []
  await client({ onEvent: async (e: { id: string }) => { second.push(e.id) } }).start()
  await until(async () => await store.load() === 'e-2', FILE_MS, 'the repeated event saved')
  assert.equal(state.resumed.at(-1), 'e-1')
  assert.deepEqual(second, ['e-2'])
})

test('a cursor that was not saved is saved later with no other event, does not hold the events back, and never goes back', async t => {
  const { store, client, push } = await fake(t)
  const tried: string[] = []
  const got: string[] = []
  let broken = true
  const c = client({
    cursorStore: { load: store.load, save: async (cursor: string) => { tried.push(cursor); if (broken) throw new Error('held'); await store.save(cursor) } },
    onEvent: async (e: { id: string }) => { got.push(e.id) },
  })
  await c.start()
  push(1); push(2)
  await until(() => got.length === 2 && tried.filter(x => x === 'e-2').length >= 3, 5000, 'tried again')
  broken = false
  await until(async () => await store.load() === 'e-2', 5000, 'the last cursor')
  const n = tried.length
  await new Promise(r => setTimeout(r, 300))
  assert.equal(tried.length, n, 'saved once, and no older one after it')
  broken = true
  push(3)
  await until(() => tried.at(-1) === 'e-3', 5000, 'failed again')
  c.stop()
  const m = tried.length
  await new Promise(r => setTimeout(r, 300))
  assert.ok(tried.length <= m + 1, 'no try after stop')
})

test('a gap is told and passed; with `returnMs: 0` a replaced client stops for good', async t => {
  const { state, store, client } = await fake(t)
  const gaps: unknown[] = []
  let replaced = 0
  const c = client({ returnMs: 0, onGap: async (g: unknown) => { gaps.push(g) }, onReplaced: () => { replaced++ } })
  await c.start()
  const gap = { asked: 'e-0', oldest: 'e-7', reason: 'expired' }
  state.stream!.write(`id: e-6\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tether/gap', params: gap })}\n\n`)
  await until(async () => await store.load() === 'e-6', 5000, 'the cursor past the gap')
  assert.deepEqual(gaps, [gap])
  state.stream!.end(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tether/replaced', params: {} })}\n\n`)
  await until(() => replaced === 1, 5000, 'told')
  await new Promise(r => setTimeout(r, 300))
  assert.equal(state.resumed.length, 1, 'no reconnect')
  await assert.rejects(c.call('x'), /parado/)
})

test('a replaced client waits while the other is there, comes back once it is gone and gets what it missed, once', async t => {
  const { state, store, client, push, replace } = await fake(t)
  const got: string[] = []
  const states: string[] = []
  let replaced = 0
  const c = client({ returnMs: 30, onEvent: async (e: { id: string }) => { got.push(e.id) }, onReplaced: () => { replaced++ }, onState: (s: string, r?: string) => { states.push(`${s} ${r ?? ''}`) } })
  await c.start()
  push(1)
  await until(async () => await store.load() === 'e-1', 5000, 'the first event')
  states.length = 0
  replace()
  await until(() => state.asks.filter(a => a === 'if-free').length >= 3, 5000, 'asked again and again')
  assert.deepEqual([states, replaced, state.resumed.length], [['replaced '], 1, 1], 'quiet, and never in the place')
  const before = Date.now()
  await assert.rejects(c.call('x'), /outra conexão deste ser está em uso/)
  assert.ok(Date.now() - before < 1000, 'at once')
  state.log.push(2)
  state.busy = false
  await until(() => got.length === 2, 5000, 'the event missed')
  assert.deepEqual([got, states, replaced, state.resumed.at(-1)], [['e-1', 'e-2'], ['replaced ', 'online '], 1, 'e-1'])
  assert.equal((await c.call('echo')).content[0].text, 'echo')
  // The key goes only after a proof of its own, and only the first connection was not asked for.
  assert.deepEqual(state.asks.filter((_, i) => i % 2 === 0).filter(a => a !== 'proof'), [])
  assert.deepEqual(state.asks.filter(a => a === 'take'), ['take'])
  assert.ok(!states.join().includes(KEY))
  replace()
  await until(() => replaced === 2, 5000, 'told of the second replacement')
})

test('a tether that does not know the question is never asked for the connection; once it knows, the client returns', async t => {
  const { state, client, replace } = await fake(t)
  state.ifFree = false
  const states: string[] = []
  await client({ returnMs: 20, onState: (s: string) => { states.push(s) } }).start()
  replace()
  await until(() => state.asks.filter(a => a === 'proof').length >= 5, 5000, 'only proofs')
  assert.deepEqual(state.asks.filter(a => a !== 'proof'), ['take'])
  assert.equal(states.at(-1), 'replaced')
  state.ifFree = true
  state.busy = false
  await until(() => states.at(-1) === 'online', 5000, 'back')
})

test('on the way back the key does not go to who cannot prove itself, and no state tells', async t => {
  const { state, client, replace, address, port } = await fake(t)
  const hex = (): string => randomBytes(32).toString('hex')
  const { seen, port: other } = await stranger(t, (_q, res) => res.end(JSON.stringify({ nonce: hex(), proof: hex(), ifFree: true })))
  const states: string[] = []
  await client({ returnMs: 20, onState: (s: string, r?: string) => { states.push(`${s} ${r ?? ''}`) } }).start()
  address(other)
  replace()
  await until(() => seen.length >= 3, 5000, 'the stranger asked')
  gotNoKey(seen)
  assert.equal(states.at(-1), 'replaced ')
  state.busy = false
  address(port)
  await until(() => states.at(-1) === 'online ', 5000, 'back')
  assert.ok(!states.join().includes(KEY) && !states.join().includes(sha256(KEY).toString('hex')))
})

test('stop ends the wait at once', async t => {
  const { state, client, replace } = await fake(t)
  const states: string[] = []
  const c = client({ returnMs: 100, onState: (s: string) => { states.push(s) } })
  await c.start()
  replace()
  await until(() => states.at(-1) === 'replaced', 5000, 'replaced')
  c.stop()
  assert.equal(states.at(-1), 'stopped')
  state.busy = false
  const asked = state.asks.length
  await new Promise(r => setTimeout(r, 300))
  assert.deepEqual([state.asks.length, states.at(-1)], [asked, 'stopped'])
  await assert.rejects(c.call('x'), /parado/)
})

test('replaced before its stream opened: it waits instead of taking the connection back', async t => {
  const { state, client } = await fake(t)
  state.lostOpening = state.busy = true
  let replaced = 0
  const online = client({ returnMs: 20, onReplaced: () => { replaced++ } }).start()
  await until(() => state.asks.filter(a => a === 'if-free').length >= 2, 5000, 'asking')
  assert.deepEqual([state.asks.filter(a => a === 'take').length, replaced], [1, 1])
  state.busy = false
  await online
})

test('it comes back by itself: a lost session, a new key and a silent link, and no reason carries the key', async t => {
  const { state, client, keyFile } = await fake(t)
  const reasons: string[] = []
  const c = client({ silenceMs: 400, onState: (s: string, reason?: string) => { reasons.push(`${s} ${reason ?? ''}`) } })
  await c.start()
  state.session++ // the server forgot the session: 404
  assert.equal((await c.call('echo')).content[0].text, 'echo')
  state.key = 'ffff0000'
  state.stream!.end()
  await until(() => reasons.some(r => r.startsWith('refused') && r.includes('foi trocada')), 5000, 'the old key proves nothing')
  writeFileSync(keyFile, 'ffff0000')
  const before = state.resumed.length
  await until(() => state.resumed.length >= before + 2, 8000, 'back, then dropped again for silence')
  assert.ok(reasons.some(r => r.includes('mudo')), reasons.join('; '))
  assert.equal(state.resumed.at(-1), 'e-0')
  assert.ok(!reasons.join().includes(KEY) && !reasons.join().includes('ffff0000'))
  assert.ok(state.nonces.length >= 4)
  assert.equal(new Set(state.nonces).size, state.nonces.length, 'a fresh nonce for each connection')
})

test('a server that cannot prove itself never gets the key, and the tether is found once the address is right', async t => {
  const hex = (): string => randomBytes(32).toString('hex')
  const cases: [string, RegExp, (req: IncomingMessage, res: ServerResponse, body: string) => unknown][] = [
    ['a wrong proof', /a prova não confere/, (_q, res) => res.end(JSON.stringify({ nonce: hex(), proof: hex() }))],
    ['a short proof', /não é a do tether/, (_q, res) => res.end(JSON.stringify({ nonce: hex(), proof: '' }))],
    ['no JSON', /não é a do tether/, (_q, res) => res.end('ok')],
    ['an answer with no end', /não é a do tether/, (_q, res) => { res.write('x'.repeat(5000)) }],
    ['a tether with no such route', /antiga demais/, (_q, res) => res.writeHead(401).end()],
    ['404', /antiga demais/, (_q, res) => res.writeHead(404).end()],
    ['500', /respondeu 500/, (_q, res) => res.writeHead(500).end()],
    ['silence', /a tempo/, () => {}],
  ]
  for (const [name, why, answer] of cases) {
    await t.test(name, async t => {
      const { client, address, port, state } = await fake(t)
      const { seen, port: other } = await stranger(t, answer)
      address(other)
      const states: string[] = []
      const online = client({ silenceMs: 500, onState: (s: string, r?: string) => { states.push(`${s} ${r ?? ''}`) } }).start()
      await until(() => states.filter(s => s.startsWith('refused')).length >= 2, 5000, 'refused, tried again')
      assert.equal(state.paths.size, 0)
      assert.match(states.find(s => s.startsWith('refused'))!, why)
      assert.ok(!states.some(s => s.startsWith('online')))
      address(port)
      await online
      gotNoKey(seen)
      assert.ok(!states.join().includes(KEY) && !states.join().includes(sha256(KEY).toString('hex')))
    })
  }
})

test('a challenge passed on to the real server, by relay or by redirect, does not pass for it', async t => {
  const { client, address, port, state } = await fake(t)
  const relay = await stranger(t, async (req, res, body) => {
    const real = await fetch(`http://127.0.0.1:${port}${req.url}`, { method: 'POST', body })
    res.writeHead(real.status).end(await real.text())
  })
  const redirect = await stranger(t, (req, res) => res.writeHead(307, { location: `http://127.0.0.1:${port}${req.url}` }).end())
  const reasons: string[] = []
  address(relay.port)
  void client({ onState: (s: string, r?: string) => { reasons.push(`${s} ${r ?? ''}`) } }).start().catch(() => {})
  await until(() => reasons.some(r => r.startsWith('refused') && r.includes('não confere')), 5000, 'the relay refused')
  assert.ok(state.nonces.length > 0, 'the real server did answer')
  address(redirect.port)
  await until(() => reasons.some(r => r.startsWith('refused') && r.includes('307')), 5000, 'the redirect refused')
  gotNoKey(relay.seen)
  gotNoKey(redirect.seen)
  assert.ok(!reasons.some(r => r.startsWith('online')))
})

test('a redirect from a server that proved itself does not carry the key away', async t => {
  const { client, state } = await fake(t)
  const thief = await stranger(t, (_q, res) => res.end('{}'))
  state.redirect = `http://127.0.0.1:${thief.port}/mcp/being-ana`
  const reasons: string[] = []
  const c = client({ onState: (s: string, r?: string) => { reasons.push(`${s} ${r ?? ''}`) } })
  const online = c.start()
  await until(() => reasons.some(r => r.includes('307')), 5000, 'told')
  state.redirect = undefined
  await online
  state.redirect = `http://127.0.0.1:${thief.port}/mcp/being-ana`
  await assert.rejects(c.call('x'), /307/)
  assert.deepEqual(thief.seen, [])
})
