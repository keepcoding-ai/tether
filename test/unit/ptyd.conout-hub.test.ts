import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createServer, Socket, type Server } from 'node:net'
import { after, describe, test } from 'node:test'
import { Worker } from 'node:worker_threads'
import { CONOUT_HUB_LIMITS, ConoutHub, type HubWorkerCtor } from '../../src/ptyd/conout-hub.ts'

const BASE = `\\\\.\\pipe\\tether-conout-hub-${process.pid}-${Date.now()}`
let seq = 0
const servers: Server[] = []
after(() => { for (const s of servers) s.close() })

/** A fake ConPTY conout pipe: writes `chunks` to the one client it accepts, then ends (or stays open). */
async function conoutPipe(chunks: string[], end = true): Promise<string> {
  const pipe = `${BASE}-${++seq}`
  const server = createServer((s) => {
    s.on('error', () => {})
    for (const c of chunks) s.write(c)
    if (end) s.end()
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(pipe, r))
  return pipe
}

/** What node-pty does after READY: connect to `<pipe>-worker` and read everything until end. */
function readRelay(pipe: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const out = new Socket()
    out.setEncoding('utf8')
    let text = ''
    out.on('data', (d) => { text += d })
    out.on('end', () => resolve(text))
    out.on('error', reject)
    out.connect(`${pipe}-worker`)
  })
}

function onceReady(s: EventEmitter): Promise<unknown> {
  return new Promise((resolve) => s.once('message', resolve))
}

/** The real Worker, counting constructions and keeping the options. */
function countingWorker(): { Ctor: HubWorkerCtor, made: Record<string, unknown>[] } {
  const made: Record<string, unknown>[] = []
  const Ctor = function (script: string, options: Record<string, unknown>) {
    made.push(options)
    return new Worker(script, options)
  } as unknown as HubWorkerCtor
  return { Ctor, made }
}

/** A hub thread that never answers: records what it is told. */
class SilentWorker extends EventEmitter {
  static last: SilentWorker | undefined
  posted: unknown[] = []
  refs: string[] = []
  constructor() { super(); SilentWorker.last = this }
  postMessage(m: unknown): void { this.posted.push(m) }
  ref(): void { this.refs.push('ref') }
  unref(): void { this.refs.push('unref') }
  terminate(): Promise<number> { this.emit('exit', 1); return Promise.resolve(1) }
}

describe('ptyd conout hub', () => {
  test('one hub thread, with lean limits and an eval script, relays many terminals in order and apart', async () => {
    const { Ctor, made } = countingWorker()
    const logs: string[] = []
    const hub = new ConoutHub(Ctor, { log: (m) => logs.push(m) })
    try {
      const streams = [0, 1, 2, 3].map((t) => Array.from({ length: 200 }, (_, i) => `t${t} linha ${i} ação ✓ 日本\r\n`))
      const pipes = await Promise.all(streams.map((s) => conoutPipe(s)))
      const sessions = pipes.map((p) => hub.open(p))
      assert.deepEqual(await Promise.all(sessions.map(onceReady)), [1, 1, 1, 1], 'READY is node-pty\'s 1')
      const texts = await Promise.all(pipes.map(readRelay))
      texts.forEach((t, i) => {
        assert.equal(t, streams[i]!.join(''), `terminal ${i}: every byte, in order, nothing from another`)
        assert.ok(!t.includes('�'))
      })
      assert.equal(made.length, 1, 'one Worker for all terminals')
      assert.equal(made[0]!.eval, true)
      assert.deepEqual(made[0]!.resourceLimits, { ...CONOUT_HUB_LIMITS })
      assert.equal(await hub.relayCount(), 4)
      assert.equal(hub.size, 4)

      const closing = sessions[0]!.terminate()
      assert.equal(sessions[0]!.terminate(), closing, 'terminate() is idempotent (node-pty may dispose twice)')
      await Promise.all(sessions.map((s) => s.terminate()))
      assert.equal(hub.size, 0)
      assert.equal(await hub.relayCount(), 0, 'the hub holds no relay after every close')
      assert.deepEqual(logs, [])
    } finally {
      await hub.stop()
    }
  })

  test('closing one terminal leaves the others relaying', async () => {
    const hub = new ConoutHub(Worker as unknown as HubWorkerCtor, { log: () => {} })
    try {
      const keep = await conoutPipe(['antes\r\n'], false)
      const gone = await conoutPipe(['x'], false)
      const a = hub.open(keep)
      const b = hub.open(gone)
      await Promise.all([onceReady(a), onceReady(b)])
      const out = new Socket()
      out.setEncoding('utf8')
      let text = ''
      out.on('data', (d) => { text += d })
      await new Promise<void>((r) => out.connect(`${keep}-worker`, r))
      await b.terminate()
      while (!text.includes('antes')) await new Promise((r) => setTimeout(r, 10))
      assert.equal(await hub.relayCount(), 1)
      out.destroy()
      await a.terminate()
    } finally {
      await hub.stop()
    }
  })

  test('a connection error reaches an error listener, or the log when nobody listens', async () => {
    const logs: string[] = []
    const hub = new ConoutHub(Worker as unknown as HubWorkerCtor, { log: (m) => logs.push(m) })
    try {
      const heard = hub.open(`${BASE}-missing-a`)
      const err = await new Promise<Error>((r) => heard.on('error', r))
      assert.match(err.message, /ENOENT|connect/i)
      const unheard = hub.open(`${BASE}-missing-b`)
      while (!logs.some((l) => l.includes(`conout relay ${unheard.id}`))) await new Promise((r) => setTimeout(r, 10))
      await Promise.all([heard.terminate(), unheard.terminate()])
      assert.equal(await hub.relayCount(), 0)
    } finally {
      await hub.stop()
    }
  })

  test('terminate() resolves after the timeout when the hub never confirms; ref only while a session is open', async () => {
    const hub = new ConoutHub(SilentWorker as unknown as HubWorkerCtor, { log: () => {}, closeTimeoutMs: 50 })
    const s = hub.open('\\\\.\\pipe\\never')
    const w = SilentWorker.last!
    assert.deepEqual(w.posted, [{ op: 'open', id: s.id, pipe: '\\\\.\\pipe\\never' }])
    const t0 = Date.now()
    await s.terminate()
    assert.ok(Date.now() - t0 >= 40, 'waited for the timeout')
    assert.deepEqual(w.posted[1], { op: 'close', id: s.id })
    assert.equal(hub.size, 0)
    assert.deepEqual(w.refs, ['ref', 'unref'])
    const late = hub.open('\\\\.\\pipe\\never-2')
    w.emit('message', { id: s.id, closed: true }) // a late answer for a forgotten id is ignored
    assert.equal(hub.size, 1)
    assert.deepEqual(w.refs, ['ref', 'unref', 'ref'])
    void late
    await hub.stop()
  })

  test('hub death: logged, sessions dead (terminate resolves at once), the next open starts a new hub', async () => {
    const { Ctor, made } = countingWorker()
    const logs: string[] = []
    const hub = new ConoutHub(Ctor, { log: (m) => logs.push(m) })
    try {
      const pipes = await Promise.all([conoutPipe(['a'], false), conoutPipe(['b'], false)])
      const sessions = pipes.map((p) => hub.open(p))
      await Promise.all(sessions.map(onceReady))
      await hub.stop()
      assert.equal(hub.alive, false)
      assert.equal(hub.size, 0)
      assert.ok(logs.some((l) => /conout hub exited .*2 terminal/.test(l)), logs.join('\n'))
      const t0 = Date.now()
      await Promise.all(sessions.map((s) => s.terminate()))
      assert.ok(Date.now() - t0 < 100, 'dead sessions resolve at once')

      const next = await conoutPipe(['depois\r\n'])
      const s = hub.open(next)
      assert.equal(await onceReady(s), 1)
      assert.equal(await readRelay(next), 'depois\r\n')
      assert.equal(made.length, 2, 'a new hub thread')
      await s.terminate()
    } finally {
      await hub.stop()
    }
  })
})
