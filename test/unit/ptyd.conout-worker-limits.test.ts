import assert from 'node:assert/strict'
import { createServer, Socket, type Server } from 'node:net'
import { pathToFileURL } from 'node:url'
import { describe, test } from 'node:test'
import { Worker } from 'node:worker_threads'
import { ConoutHub, ConoutSession, type HubWorkerCtor } from '../../src/ptyd/conout-hub.ts'
import { installConoutWorkerLimits, isConoutWorkerScript } from '../../src/ptyd/conout-worker-limits.ts'

class Recorder {
  static calls: unknown[][] = []
  constructor(...args: unknown[]) { Recorder.calls.push(args) }
}

type Ctor = new (f: unknown, o?: Record<string, unknown>) => object
const SCRIPT = 'C:/n/node-pty/lib/worker/conoutSocketWorker.js'

/** A hub whose open() is recorded and never starts a thread. */
function recordingHub(Base: HubWorkerCtor): ConoutHub & { opened: string[] } {
  const hub = new ConoutHub(Base) as ConoutHub & { opened: string[] }
  hub.opened = []
  hub.open = (pipe: string) => { hub.opened.push(pipe); return new ConoutSession(hub, hub.opened.length) }
  return hub
}

describe('ptyd conout Worker constructor', () => {
  test('recognizes only node-pty conout relay script, in any path form', () => {
    assert.ok(isConoutWorkerScript('C:\\app\\node_modules\\node-pty\\lib\\worker\\conoutSocketWorker.js'))
    assert.ok(isConoutWorkerScript('C:/x/node_modules.asar.unpacked/node-pty/lib/worker/conoutSocketWorker.js'))
    assert.ok(isConoutWorkerScript(pathToFileURL('C:/x/node-pty/lib/worker/conoutSocketWorker.js')))
    assert.ok(!isConoutWorkerScript('C:/x/node-pty/lib/worker/other.js'))
    assert.ok(!isConoutWorkerScript('C:/x/mine/lib/worker/conoutSocketWorker.js'))
    assert.ok(!isConoutWorkerScript(undefined))
  })

  test('the conout script gets a session of the shared hub, never its own Worker', () => {
    Recorder.calls = []
    const mod = { Worker: Recorder as unknown as Ctor }
    let made: (ConoutHub & { opened: string[] }) | undefined
    const hub = installConoutWorkerLimits(mod, (Base) => (made = recordingHub(Base)))
    assert.ok(hub && hub === made)
    assert.equal(installConoutWorkerLimits(mod), undefined, 'idempotent')
    assert.equal((Recorder as unknown as Record<symbol, unknown>)[Symbol.for('tether.conoutWorkerLimits')], undefined, 'original untouched')
    const a = new mod.Worker(SCRIPT, { workerData: { conoutPipeName: '\\\\.\\pipe\\conout-a' } })
    const b = new mod.Worker(pathToFileURL(SCRIPT), { workerData: { conoutPipeName: '\\\\.\\pipe\\conout-b' } })
    assert.ok(a instanceof ConoutSession && b instanceof ConoutSession)
    assert.deepEqual(made!.opened, ['\\\\.\\pipe\\conout-a', '\\\\.\\pipe\\conout-b'])
    assert.equal(Recorder.calls.length, 0, 'no Worker built for the conout script')
  })

  test('every other Worker, and a conout script without a pipe name, gets the original constructor untouched', () => {
    Recorder.calls = []
    const mod = { Worker: Recorder as unknown as Ctor }
    installConoutWorkerLimits(mod, recordingHub)
    const opts = { workerData: 1 }
    const w = new mod.Worker('C:/x/other.js', opts)
    new mod.Worker('C:/x/bare.js')
    new mod.Worker(SCRIPT, { workerData: {} })
    assert.ok(w instanceof Recorder, 'instance of the original')
    assert.ok(w instanceof mod.Worker, 'instanceof the wrapped constructor')
    assert.equal(Recorder.calls[0]?.[1], opts, 'same options object')
    assert.equal(Recorder.calls[1]?.length, 1, 'no options argument added')
    assert.equal(Recorder.calls.length, 3)
  })

  test('a subclass of the wrapped constructor keeps its own prototype', () => {
    const mod = { Worker: Recorder as unknown as Ctor }
    installConoutWorkerLimits(mod, recordingHub)
    class Mine extends (mod.Worker as unknown as typeof Recorder) { mine(): number { return 7 } }
    const m = new Mine('C:/x/other.js')
    assert.ok(m instanceof Mine && m instanceof Recorder)
    assert.equal(m.mine(), 7)
  })

  test('with the real worker_threads: the conout script relays a pipe through the hub, other scripts run as given', async () => {
    const mod = { Worker: Worker as unknown as Ctor }
    const hub = installConoutWorkerLimits(mod)!
    const pipe = `\\\\.\\pipe\\tether-conout-limits-${process.pid}-${Date.now()}`
    const server: Server = createServer((s) => { s.end('olá conout\r\n') })
    await new Promise<void>((r) => server.listen(pipe, r))
    try {
      const w = new mod.Worker(SCRIPT, { workerData: { conoutPipeName: pipe } }) as ConoutSession
      await new Promise<void>((resolve) => w.on('message', (m) => { assert.equal(m, 1); resolve() }))
      const out = new Socket()
      out.setEncoding('utf8')
      let text = ''
      out.on('data', (d) => { text += d })
      await new Promise<void>((r) => { out.on('end', r); out.connect(`${pipe}-worker`) })
      assert.equal(text, 'olá conout\r\n')
      await w.terminate()
      assert.equal(hub.size, 0)

      const plain = new mod.Worker("require('node:worker_threads').parentPort.postMessage(42)", { eval: true }) as Worker
      assert.ok(plain instanceof Worker)
      assert.equal(await new Promise((r) => plain.once('message', r)), 42)
      await plain.terminate()
    } finally {
      server.close()
      await hub.stop()
    }
  })
})
