// The beings' client (clients/being/) when only its event stream falls, against the real server in process: it goes on with the
// same session, so a call under way gets its answer, and no event is lost or repeated. And when it does start a new session.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { test, type TestContext } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { beingEndpointPath, type BeingServer } from '../../src/daemon/beings/server.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { SlotPort } from '../../src/daemon/door/port.ts'
import { removeHome, sleep, tempHome, waitUntil } from './daemon.basics.ts'

type Json = Record<string, any>
interface Slow { state: string; events: boolean }
type Client = { start(): Promise<unknown>; stop(): void; call(name: string, args?: unknown): Promise<Json> }
// By URL: the client is plain JavaScript, with no types of its own.
const { BeingClient } = await import(new URL('../../clients/being/being-client.mjs', import.meta.url).href) as { BeingClient: new (o: Json) => Client }

/** Long limit: the client and the server wait on files, and a disk reset holds writes for about 13 s. */
const DISK_MS = 60_000
const until = (cond: () => boolean, what: string): Promise<void> => waitUntil(cond, DISK_MS, what)
/** Fails instead of hanging the file when a call never ends. */
const soon = <T>(p: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, DISK_MS) }).then(() => assert.fail('the call never ended'))
  // Cleared, so the limit does not hold the process after the call ends.
  return Promise.race([p, late]).finally(() => clearTimeout(timer))
}
const isUnknown = (e: Json): boolean => { assert.equal(e.code, 'call-outcome-unknown'); return true }

/** What the tests reach inside the server. */
type Inside = { host: { server: Server; slots: Map<string, { session?: { id: string; stream?: ServerResponse } }> } }

async function setup(t: TestContext) {
  const home = tempHome()
  const doors: DoorHost[] = []
  const clients: Client[] = []
  t.after(async () => { for (const c of clients) c.stop(); for (const d of doors) await d.closing(); await removeHome(home) })
  /** The runs of the function `probe.wait`, each ended by hand. */
  const runs: ((text: string) => void)[] = []
  /** The streams and the sessions asked of the server, in order. */
  const asked: ('GET' | 'initialize')[] = []
  const net = {
    /** Answers a request in the server's place: true when it did. */
    before: undefined as ((req: IncomingMessage, res: ServerResponse) => boolean) | undefined,
  }
  async function boot(): Promise<BeingServer> {
    const door = new DoorHost({ log: (m) => { if (m.includes(' conectou (')) asked.push('initialize') }, beings: true })
    doors.push(door)
    door.attach({ home, stateOf: () => undefined, list: () => [], meta: () => undefined, broadcast: () => {} } as unknown as SlotPort)
    await door.beings!.server.start()
    door.apiFor('probe', new DisposableStore()).verbs.register({
      ns: 'probe', name: 'wait', description: 'wait', help: 'wait', input: { type: 'object' }, beings: true,
      run: () => new Promise((resolve) => { runs.push((text) => resolve({ text })) }),
    })
    return door.beings!.server
  }
  const watch = (server: BeingServer): void => {
    const http = (server as unknown as Inside).host.server
    const [real] = http.listeners('request') as ((req: IncomingMessage, res: ServerResponse) => void)[]
    http.removeAllListeners('request')
    http.on('request', (req: IncomingMessage, res: ServerResponse) => {
      if (net.before?.(req, res)) return
      if (req.method === 'GET') asked.push('GET')
      real!(req, res)
    })
  }
  const now = { server: await boot() }
  const { being: { id }, keyPath } = await doors[0]!.beings!.registry.add('Ana')
  await until(() => existsSync(beingEndpointPath(home)), 'the address')
  watch(now.server)
  const session = () => (now.server as unknown as Inside).host.slots.get(id)?.session
  const real = (o: Json = {}) => {
    const seen = { got: [] as string[], states: [] as string[], slow: [] as Slow[], replaced: 0, at: [] as number[], cursor: undefined as string | undefined }
    const client = new BeingClient({
      endpointFile: beingEndpointPath(home), keyFile: keyPath, minDelayMs: 20, maxDelayMs: 80, returnMs: 60_000, slowMs: 10,
      cursorStore: { load: async () => seen.cursor, save: async (c: string) => { seen.cursor = c } },
      onEvent: async (e: Json) => { seen.got.push(e.body) },
      onState: (s: string) => { seen.states.push(s) },
      onReplaced: () => { seen.replaced++ },
      onSlow: (s: Slow) => { seen.slow.push(s) },
      ...o,
    })
    clients.push(client)
    return { client, seen }
  }
  return {
    net, asked, runs, real, session,
    push: (body: string) => now.server.push(id, { kind: 'notice', origin: 'probe', body }),
    drop: () => { session()!.stream!.destroy() },
    count: (what: 'GET' | 'initialize') => asked.filter((a) => a === what).length,
    async online(o?: Json) {
      const x = real(o)
      await x.client.start()
      await until(() => x.seen.cursor !== undefined, 'the first cursor')
      return x
    },
    /** A call under way: `done` is its answer. */
    async under(client: Client) {
      const n = runs.length
      const done = client.call('run', { id: 'probe.wait' })
      done.catch(() => {})
      await until(() => runs.length === n + 1, 'the function runs')
      return { done, end: runs[n]! }
    },
    async restart() {
      await doors.at(-1)!.closing()
      now.server = await boot()
      watch(now.server)
    },
    /** The other client's `initialize`, with nothing after it. */
    async take() {
      const { url } = JSON.parse(readFileSync(beingEndpointPath(home), 'utf8')) as { url: string }
      const r = await fetch(`${url.replace('localhost', '127.0.0.1')}/mcp/${id}`, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${readFileSync(keyPath, 'utf8').trim()}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } }),
      })
      assert.equal(r.status, 200)
      await r.text()
    },
  }
}
const textOf = (r: Json): string => r.structuredContent.output.text

test('the stream falls under a call: the same session goes on, the call gets its answer, and new ones use it', async (t) => {
  const w = await setup(t)
  const { client, seen } = await w.online()
  const sid = w.session()!.id
  const { done, end } = await w.under(client)
  for (let i = 1; i <= 3; i++) {
    w.drop()
    await until(() => seen.states.filter((s) => s === 'online').length === i + 1, 'online again')
  }
  assert.ok(seen.slow.some((s) => s.state === 'sent' && !s.events), 'told that the stream was not open')
  end('late')
  assert.equal(textOf(await soon(done)), 'late')
  const next = await w.under(client)
  next.end('next')
  assert.equal(textOf(await soon(next.done)), 'next')
  assert.equal(w.runs.length, 2, 'each act once')
  assert.deepEqual([w.count('initialize'), w.session()!.id], [1, sid])
  assert.deepEqual(seen.states.slice(0, 5), ['connecting', 'online', 'offline', 'connecting', 'online'])
})

test('the stream goes silent under a call: the same', async (t) => {
  const w = await setup(t)
  const { client, seen } = await w.online({ silenceMs: 150 })
  const { done, end } = await w.under(client)
  await until(() => w.count('GET') >= 3, 'two silences')
  end('late')
  assert.equal(textOf(await soon(done)), 'late')
  assert.deepEqual([w.count('initialize'), w.runs.length], [1, 1])
  assert.ok(seen.states.includes('offline'))
})

test('no way to the server for many tries: the session is not given up, and a call made meanwhile goes out once', async (t) => {
  const w = await setup(t)
  const { client, seen } = await w.online()
  const { done, end } = await w.under(client)
  let refused = 0
  // The proof at first, then only what comes after it.
  w.net.before = (req, res) => { if (refused < 4 || !req.url!.endsWith('/proof')) { refused++; res.destroy(); return true } return false }
  w.drop()
  await until(() => seen.states.at(-1) === 'offline', 'offline')
  const waiting = client.call('run', { id: 'probe.wait' })
  waiting.catch(() => {})
  await until(() => refused >= 8, 'many tries')
  assert.equal(w.runs.length, 1, 'nothing goes out before the server proves itself and the session is there')
  w.net.before = undefined
  await until(() => w.runs.length === 2, 'the waiting call runs')
  end('one')
  w.runs[1]!('two')
  assert.deepEqual([textOf(await soon(done)), textOf(await soon(waiting))], ['one', 'two'])
  assert.deepEqual([w.count('initialize'), w.runs.length], [1, 2])
})

test('events around the gap arrive once and in order, also when the stream is cut in the middle of a frame', async (t) => {
  const w = await setup(t)
  const { seen } = await w.online()
  await w.push('a')
  await until(() => seen.got.length === 1, 'live')
  const { stream } = w.session()!
  const write = stream!.write.bind(stream) as (s: string) => boolean
  stream!.write = ((s: string) => { write(s.slice(0, s.length - 8)); stream!.socket!.destroySoon(); return true }) as never
  await w.push('ação €')
  for (const b of ['c', 'd']) await w.push(b)
  await until(() => seen.got.length >= 4, 'what was missed')
  w.drop()
  await Promise.all(Array.from({ length: 40 }, (_, i) => w.push(`m${i}`)))
  await until(() => seen.got.length >= 44, 'the second gap')
  await sleep(50)
  assert.deepEqual(seen.got, ['a', 'ação €', 'c', 'd', ...Array.from({ length: 40 }, (_, i) => `m${i}`)])
  assert.equal(w.count('initialize'), 1)
})

test('a tetherd that restarted does not know the session: a new one at the first try, and the call says that its act may have happened', async (t) => {
  const w = await setup(t)
  const { client, seen } = await w.online()
  const { done } = await w.under(client)
  await w.restart()
  await assert.rejects(soon(done), isUnknown)
  await w.push('after')
  await until(() => seen.got.length === 1, 'the event')
  assert.equal(w.count('initialize'), 2)
  const next = await w.under(client)
  next.end('ok')
  assert.equal(textOf(await soon(next.done)), 'ok')
  assert.equal(w.runs.length, 2, 'the first act was not asked for again')
  assert.deepEqual(seen.got, ['after'])
})

for (const returnMs of [60_000, 0]) {
  test(`replaced during the gap, returnMs ${returnMs}: it gives way at once, never says online, and does not take the place back`, async (t) => {
    const w = await setup(t)
    const { client, seen } = await w.online({ returnMs })
    const { done } = await w.under(client)
    w.net.before = (_req, res) => { res.destroy(); return true }
    w.drop()
    await until(() => seen.states.at(-1) === 'offline', 'offline')
    w.net.before = undefined
    await w.take()
    const other = w.session()!.id
    await assert.rejects(soon(done), isUnknown)
    await until(() => seen.replaced === 1, 'told')
    await sleep(200)
    assert.equal(seen.states.at(-1), 'replaced')
    assert.equal(seen.states.filter((s) => s === 'online').length, 1)
    assert.deepEqual([w.count('initialize'), w.session()!.id, seen.replaced], [2, other, 1])
    await assert.rejects(client.call('find', { query: 'x' }), returnMs ? /em uso/ : /parado/)
  })
}

test('a server that closes each stream at once is asked at growing intervals, and a stream that lives brings them down again', async (t) => {
  const w = await setup(t)
  const { client, seen } = await w.online({ minDelayMs: 20, maxDelayMs: 10_000 })
  const { done, end } = await w.under(client)
  const at: number[] = []
  let shut = true
  w.net.before = (req, res) => {
    if (req.method !== 'GET' || !shut) return false
    at.push(performance.now())
    res.writeHead(200, { 'content-type': 'text/event-stream' }).end()
    return true
  }
  w.drop()
  await until(() => at.length >= 6, 'six streams')
  // The least a sixth wait after five doublings may take, and far from what a loop with no growth takes.
  assert.ok(at[5]! - at[4]! > 20 * 2 ** 5 * 0.6, `${at.map((x) => Math.round(x - at[0]!))}`)
  shut = false
  await until(() => w.session()!.stream !== undefined, 'open')
  await w.push('alive')
  await until(() => seen.got.length === 1, 'the event')
  const from = performance.now()
  w.drop()
  await until(() => w.session()!.stream !== undefined && !w.session()!.stream!.destroyed && w.count('GET') >= 3, 'open again')
  assert.ok(performance.now() - from < 600, 'the first delay again')
  end('late')
  assert.equal(textOf(await soon(done)), 'late')
  assert.equal(w.count('initialize'), 1)
})

test('stop() during the gap ends it at once: the calls end and nothing more is asked', async (t) => {
  const w = await setup(t)
  const { client, seen } = await w.online()
  const { done } = await w.under(client)
  let tries = 0
  w.net.before = (_req, res) => { tries++; res.destroy(); return true }
  w.drop()
  await until(() => tries >= 2, 'trying')
  const waiting = client.call('find', { query: 'x' })
  waiting.catch(() => {})
  client.stop()
  await assert.rejects(soon(done), isUnknown)
  await assert.rejects(soon(waiting), (e: Json) => /parado/.test(e.message) && e.code === undefined)
  await sleep(30)
  const n = tries
  await sleep(200)
  assert.deepEqual([tries, seen.states.at(-1), w.count('initialize')], [n, 'stopped', 1])
})
