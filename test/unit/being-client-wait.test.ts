// How long a call of the beings' client (clients/being/) waits: for as long as it takes. What ends one, what the host hears
// meanwhile, and that a call whose act may have happened is never sent again.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import diagnostics from 'node:diagnostics_channel'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type ClientRequest, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

interface Slow { id: number; method: string; name?: string; waitedMs: number; state: string; events: boolean }
type Client = { start(): Promise<unknown>; stop(): void; call(name: string, args?: unknown, o?: { signal?: AbortSignal }): Promise<any>; listTools(): Promise<unknown[]> }
const { BeingClient } = await import(new URL('../../clients/being/being-client.mjs', import.meta.url).href) as { BeingClient: new (o: Record<string, unknown>) => Client }

const KEY = 'a1b2c3d4'
const UNKNOWN = 'call-outcome-unknown'
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
async function until(done: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 5000
  while (!done()) {
    if (Date.now() > end) assert.fail(`timed out: ${what}`)
    await sleep(5)
  }
}
/** Fails instead of hanging the file when a call never ends. */
const soon = <T>(p: Promise<T>): Promise<T> => Promise.race([p, sleep(4000).then(() => assert.fail('the call never ended'))])
const isUnknown = (e: any): boolean => {
  assert.equal(e.code, UNKNOWN)
  assert.match(e.message, /pode ter acontecido/)
  assert.match(e.message, /não foi repetida/)
  return true
}

interface Call { res: ServerResponse; id: number; name: string; answer(text?: string): void }

/** A tether whose calls are answered by hand. */
async function fake(t: TestContext) {
  const state = { session: 0, calls: [] as Call[], stream: undefined as ServerResponse | undefined, down: false }
  const server = createServer((req, res) => {
    const parts: Buffer[] = []
    req.on('data', (c: Buffer) => { parts.push(c) })
    req.on('end', () => {
      const text = Buffer.concat(parts).toString()
      if (state.down) { res.writeHead(503).end(); return }
      if (req.url!.endsWith('/proof')) {
        const cn = JSON.parse(text).nonce as string
        const nonce = randomBytes(32).toString('hex')
        const proof = createHmac('sha256', createHash('sha256').update(KEY).digest()).update(`tether-being-server\nbeing-ana\n${port}\n${cn}\n${nonce}`).digest('hex')
        res.writeHead(200).end(JSON.stringify({ nonce, proof, ifFree: true }))
        return
      }
      if (req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/event-stream' }).write('id: e-0\n\n')
        state.stream = res
        return
      }
      const m = JSON.parse(text)
      const json = { 'content-type': 'application/json', 'mcp-session-id': `s${state.session + (m.method === 'initialize' ? 1 : 0)}` }
      if (m.method === 'initialize') { state.session++; res.writeHead(200, json).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18' } })); return }
      if (req.headers['mcp-session-id'] !== `s${state.session}`) { res.writeHead(404).end(); return }
      if (m.id === undefined) { res.writeHead(202).end(); return }
      state.calls.push({
        res, id: m.id, name: m.params.name,
        answer: (text = 'done') => {
          const body = JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text }], tools: [] } })
          if (res.headersSent) res.end(`event: message\ndata: ${body}\n\n`)
          else res.writeHead(200, json).end(body)
        },
      })
    })
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  const dir = mkdtempSync(join(tmpdir(), 'being-wait-'))
  writeFileSync(join(dir, 'endpoint.json'), JSON.stringify({ v: 1, url: `http://localhost:${port}` }))
  writeFileSync(join(dir, 'being-ana.key'), KEY)
  const clients: Client[] = []
  t.after(() => { for (const c of clients) c.stop(); server.closeAllConnections(); server.close() })
  const client = (o: Record<string, unknown> = {}): Client => {
    const c = new BeingClient({
      endpointFile: join(dir, 'endpoint.json'), keyFile: join(dir, 'being-ana.key'), cursorStore: { load: async () => undefined, save: async () => {} },
      minDelayMs: 20, maxDelayMs: 50, ...o,
    })
    clients.push(c)
    return c
  }
  const called = async (n = 1): Promise<Call> => { await until(() => state.calls.length >= n, 'the call arrived'); return state.calls[n - 1]! }
  return { state, server, client, called }
}

test('past the limit an old host gives, a call still waits: with no headers, then with a silent body, and gets its answer', async t => {
  const { client, called } = await fake(t)
  const c = client({ callTimeoutMs: 40 })
  await c.start()
  const done = c.call('run')
  done.catch(() => {})
  const { res, answer } = await called()
  await sleep(150)
  res.writeHead(200, { 'content-type': 'text/event-stream' }).flushHeaders()
  await sleep(150)
  answer('late')
  assert.equal((await soon(done)).content[0].text, 'late')
})

test('past that limit a call still waits for a session', async t => {
  const { state, client, called } = await fake(t)
  state.down = true
  const c = client({ callTimeoutMs: 40 })
  void c.start().catch(() => {})
  const done = c.call('run')
  done.catch(() => {})
  await sleep(150)
  state.down = false
  ;(await called()).answer()
  assert.equal((await soon(done)).content[0].text, 'done')
})

test('a call goes out with no use of fetch and with no timeout on the request, its socket or its agent', async t => {
  const { client, called } = await fake(t)
  const c = client()
  await c.start()
  const requests: ClientRequest[] = []
  const seen = (m: unknown): void => { requests.push((m as { request: ClientRequest }).request) }
  diagnostics.subscribe('http.client.request.start', seen)
  const real = globalThis.fetch
  globalThis.fetch = () => assert.fail('a call used fetch')
  t.after(() => { diagnostics.unsubscribe('http.client.request.start', seen); globalThis.fetch = real })
  const done = c.call('run')
  done.catch(() => {})
  const { answer } = await called()
  assert.equal(requests.length, 1)
  const r = requests[0]! as ClientRequest & { timeout?: number; agent: { keepAlive: boolean; options: { timeout?: number } } }
  assert.ok(!r.timeout)
  assert.ok(!r.socket!.timeout)
  assert.ok(!r.agent.options.timeout)
  assert.equal(r.agent.keepAlive, false, 'no connection the server may be closing is used again')
  answer()
  await soon(done)
})

test('replaced while calls wait for a session: they fail, with a signal of the caller or without, and start() goes on waiting', async t => {
  const { state, client, server } = await fake(t)
  state.down = true
  const c = client({ returnMs: 30 })
  let started = false
  void c.start().then(() => { started = true }, () => {})
  const waiting = Promise.all([c.call('x'), c.call('y', {}, { signal: new AbortController().signal })]
    .map(call => assert.rejects(soon(call), /outra conexão deste ser está em uso/)))
  // The opening finds the session taken: 409 to one request that is not the proof.
  const [answer] = server.listeners('request') as ((req: any, res: ServerResponse) => void)[]
  server.removeAllListeners('request')
  let taken = false
  server.on('request', (req, res) => {
    if (!taken && !req.url!.endsWith('/proof')) { taken = true; res.writeHead(409).end(); return }
    answer!(req, res)
  })
  state.down = false
  await waiting
  await until(() => started, 'online later')
  assert.equal(state.calls.length, 0)
})

for (const phase of ['before the headers', 'in the body']) {
  test(`the tether dies with a call in flight, ${phase}: it says the act may have happened, and it is not sent again`, async t => {
    const { state, client, called } = await fake(t)
    const c = client()
    await c.start()
    const done = c.call('run', { secret: 'x' })
    done.catch(() => {})
    const { res } = await called()
    if (phase === 'in the body') { res.writeHead(200, { 'content-type': 'text/event-stream' }).write(': keepalive\n\n'); await sleep(30) }
    res.socket!.destroy()
    await assert.rejects(soon(done), isUnknown)
    await sleep(150)
    assert.equal(state.calls.length, 1)
  })
}

test('a session ended by the server under a call in flight counts as an act that may have happened', async t => {
  const { client, called } = await fake(t)
  const c = client()
  await c.start()
  const done = c.call('run')
  done.catch(() => {})
  const { res, id } = await called()
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'tether-beings: a sessão MCP terminou' } }))
  await assert.rejects(soon(done), (e: Error) => isUnknown(e) && /a sessão MCP terminou/.test(e.message))
})

test('nobody at the address: nothing was sent, and the error does not say otherwise', async t => {
  const { server, client } = await fake(t)
  const c = client({ silenceMs: 60_000 })
  await c.start()
  // Only the listening ends; the event stream is still open, so the client has a session.
  server.close()
  await assert.rejects(soon(c.call('run')), (e: any) => {
    assert.match(e.message, /não consegui falar com o tether \(ECONNREFUSED\)/)
    assert.notEqual(e.code, UNKNOWN)
    return true
  })
})

test('stop() ends a call in flight and one that waits for a session', async t => {
  const { state, client, called } = await fake(t)
  const c = client()
  await c.start()
  const flying = c.call('run')
  flying.catch(() => {})
  await called()
  c.stop()
  await assert.rejects(soon(flying), (e: Error) => isUnknown(e) && /parado/.test(e.message))
  state.down = true
  const other = client()
  void other.start().catch(() => {})
  const waiting = other.call('run')
  waiting.catch(() => {})
  other.stop()
  await assert.rejects(soon(waiting), (e: any) => /parado/.test(e.message) && e.code !== UNKNOWN)
})

test('the signal of the caller ends its call alone, sent or not', async t => {
  const { state, client, called } = await fake(t)
  const c = client()
  state.down = true
  void c.start().catch(() => {})
  const why = new Error('changed my mind')
  const early = new AbortController()
  const waiting = c.call('a', {}, { signal: early.signal })
  waiting.catch(() => {})
  early.abort(why)
  await assert.rejects(soon(waiting), e => e === why)
  await assert.rejects(soon(c.call('a', {}, { signal: early.signal })), e => e === why)
  state.down = false
  await c.start()
  assert.equal(state.calls.length, 0)
  const late = new AbortController()
  const one = c.call('one', {}, { signal: late.signal })
  one.catch(() => {})
  await called(1)
  const two = c.call('two')
  await called(2)
  late.abort(why)
  await assert.rejects(soon(one), (e: any) => isUnknown(e) && e.cause === why)
  state.calls[1]!.answer()
  await soon(two)
})

test('onSlow tells of a call that waits, at a steady pace, with nothing of its content, and stops with it', async t => {
  const { state, client, called } = await fake(t)
  const told: Slow[] = []
  state.down = true
  const c = client({ slowMs: 60, onSlow: (s: Slow) => { told.push(s); if (told.length % 2) throw new Error('of the host'); return Promise.reject(new Error('of the host, later')) } })
  void c.start().catch(() => {})
  const done = c.call('run', { id: 'desks.create', input: 'SECRET' })
  await until(() => told.length >= 2, 'told while there is no session')
  assert.deepEqual([told[0]!.state, told[0]!.events], ['no-session', false])
  state.down = false
  const { answer } = await called()
  const from = told.length
  await until(() => told.length >= from + 3, 'told after it was sent')
  const last = told.at(-1)!
  assert.deepEqual(last, { id: told[0]!.id, method: 'tools/call', name: 'run', waitedMs: last.waitedMs, state: 'sent', events: true })
  assert.ok(told[0]!.waitedMs >= 50)
  for (let i = 1; i < told.length; i++) assert.ok(told[i]!.waitedMs > told[i - 1]!.waitedMs)
  assert.ok(!JSON.stringify(told).includes('SECRET') && !JSON.stringify(told).includes('desks.create'))
  answer('SECRET')
  assert.equal((await soon(done)).content[0].text, 'SECRET')
  const n = told.length
  await sleep(200)
  assert.equal(told.length, n)
})

test('a quick call says nothing', async t => {
  const { client, called } = await fake(t)
  const told: Slow[] = []
  const c = client({ slowMs: 100, onSlow: (s: Slow) => { told.push(s) } })
  await c.start()
  const done = c.call('run')
  ;(await called()).answer()
  await done
  await sleep(200)
  assert.deepEqual(told, [])
})

test('an answer of 21 MB arrives whole, its characters cut between chunks', async t => {
  const { client, called } = await fake(t)
  const c = client()
  await c.start()
  const text = 'ação€😀'.repeat(1_700_000)
  const done = c.call('run')
  const { res, id } = await called()
  const bytes = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } }))
  assert.ok(bytes.length > 21_000_000)
  res.writeHead(200, { 'content-type': 'application/json' })
  // Odd pieces at first, each in a turn of its own.
  for (let i = 0; i < 700; i += 7) { res.write(bytes.subarray(i, i + 7)); await new Promise(r => setImmediate(r)) }
  res.end(bytes.subarray(700))
  assert.ok((await done).content[0].text === text)
})

test('a handler that awaits a call while the queue is full does not hold back the new session that the call needs', async t => {
  const { state, client, called } = await fake(t)
  let handled = 0
  const c = client({ onEvent: async () => { if (handled++ === 0) await c.call('run') } })
  await c.start()
  state.session++ // forgotten by the server: the call gets 404 and waits for the next session
  let frames = ''
  for (let i = 1; i <= 150; i++) frames += `id: e-${i}\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tether/event', params: { id: `e-${i}` } })}\n\n`
  state.stream!.write(frames)
  ;(await called()).answer()
  await until(() => handled === 150, 'every event handled')
})
