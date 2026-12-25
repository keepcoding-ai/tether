// The reference client of the beings (clients/being/) against a fake server: what it hands over, in which order, and what it
// remembers across drops and restarts.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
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
const event = (n: number): string => `event: message\nid: e-${n}\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tether/event', params: { id: `e-${n}`, kind: 'notice', body: `n${n}` } })}\n\n`

async function fake(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'being-client-'))
  const state = { stream: undefined as ServerResponse | undefined, session: 0, resumed: [] as (string | undefined)[], paths: new Set<string>(), log: [] as number[], key: KEY }
  const answer = (req: IncomingMessage, res: ServerResponse): void => {
    state.paths.add(req.url!)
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
      if (m.method === 'initialize') state.session++
      else if (req.headers['mcp-session-id'] !== `s${state.session}`) { res.writeHead(404).end(); return }
      if (m.id === undefined) { res.writeHead(202).end(); return }
      const result = m.method === 'initialize' ? { protocolVersion: '2025-06-18' } : { content: [{ type: 'text', text: m.params.name }] }
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': `s${state.session}` }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }))
    })
  }
  const server = createServer(answer)
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const endpointFile = join(dir, 'endpoint.json')
  const keyFile = join(dir, 'being-ana.key')
  writeFileSync(endpointFile, JSON.stringify({ v: 1, url: `http://localhost:${(server.address() as AddressInfo).port}` }))
  writeFileSync(keyFile, `${KEY}\n`)
  const clients: Client[] = []
  t.after(() => { for (const c of clients) c.stop(); server.closeAllConnections(); server.close() })
  const store = fileCursorStore(join(dir, 'cursor'))
  const client = (o: Record<string, unknown> = {}): Client => {
    const c = new BeingClient({ endpointFile, keyFile, cursorStore: store, minDelayMs: 20, maxDelayMs: 100, ...o })
    clients.push(c)
    return c
  }
  const push = (n: number): void => { state.log.push(n); state.stream!.write(event(n)) }
  return { state, store, client, push, keyFile }
}

test('events come one at a time, in order, without repeats, and the cursor follows the handler', async t => {
  const { state, store, client, push } = await fake(t)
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
  assert.deepEqual([...state.paths], ['/mcp/being-ana'])
})

test('a new client goes on from the saved cursor, and a crash before the save repeats the event', async t => {
  const { state, store, client, push } = await fake(t)
  const first: string[] = []
  const crashing = { load: store.load, save: async (cursor: string) => { if (cursor === 'e-2') throw new Error('crash'); await store.save(cursor) } }
  const a = client({ cursorStore: crashing, onEvent: async (e: { id: string }) => { first.push(e.id) } })
  await a.start()
  push(1); push(2)
  await until(() => first.length === 2, 5000, 'both handled')
  a.stop()
  const second: string[] = []
  await client({ onEvent: async (e: { id: string }) => { second.push(e.id) } }).start()
  await until(async () => await store.load() === 'e-2', 5000, 'the repeated event saved')
  assert.equal(state.resumed.at(-1), 'e-1')
  assert.deepEqual(second, ['e-2'])
})

test('a gap is told and passed; a replaced client stops for good', async t => {
  const { state, store, client } = await fake(t)
  const gaps: unknown[] = []
  let replaced = 0
  const c = client({ onGap: async (g: unknown) => { gaps.push(g) }, onReplaced: () => { replaced++ } })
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

test('it comes back by itself: a lost session, a new key and a silent link, and no reason carries the key', async t => {
  const { state, client, keyFile } = await fake(t)
  const reasons: string[] = []
  const c = client({ silenceMs: 400, onState: (s: string, reason?: string) => { reasons.push(`${s} ${reason ?? ''}`) } })
  await c.start()
  state.session++ // the server forgot the session: 404
  assert.equal((await c.call('echo')).content[0].text, 'echo')
  state.key = 'ffff0000'
  state.stream!.end()
  await until(() => reasons.some(r => r.includes('401')), 5000, 'the old key refused')
  writeFileSync(keyFile, 'ffff0000')
  const before = state.resumed.length
  await until(() => state.resumed.length >= before + 2, 8000, 'back, then dropped again for silence')
  assert.ok(reasons.some(r => r.includes('mudo')), reasons.join('; '))
  assert.equal(state.resumed.at(-1), 'e-0')
  assert.ok(!reasons.join().includes(KEY) && !reasons.join().includes('ffff0000'))
})
