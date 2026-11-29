import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { after, describe, test } from 'node:test'
import { Worker } from 'node:worker_threads'
import { CONOUT_WORKER_LIMITS, installConoutWorkerLimits, isConoutWorkerScript } from '../../src/ptyd/conout-worker-limits.ts'

const dir = mkdtempSync(join(tmpdir(), 'tether-conout-limits-'))
after(() => rmSync(dir, { recursive: true, force: true }))

class Recorder {
  static calls: unknown[][] = []
  constructor(...args: unknown[]) { Recorder.calls.push(args) }
}

describe('ptyd conout Worker limits', () => {
  test('recognizes only node-pty conout relay script, in any path form', () => {
    assert.ok(isConoutWorkerScript('C:\\app\\node_modules\\node-pty\\lib\\worker\\conoutSocketWorker.js'))
    assert.ok(isConoutWorkerScript('C:/x/node_modules.asar.unpacked/node-pty/lib/worker/conoutSocketWorker.js'))
    assert.ok(isConoutWorkerScript(pathToFileURL('C:/x/node-pty/lib/worker/conoutSocketWorker.js')))
    assert.ok(!isConoutWorkerScript('C:/x/node-pty/lib/worker/other.js'))
    assert.ok(!isConoutWorkerScript('C:/x/mine/lib/worker/conoutSocketWorker.js'))
    assert.ok(!isConoutWorkerScript(undefined))
  })

  test('adds the limits to the conout script, keeps its options and lets explicit limits win', () => {
    Recorder.calls = []
    const mod = { Worker: Recorder as unknown as new (f: unknown, o?: Record<string, unknown>) => object }
    assert.equal(installConoutWorkerLimits(mod), true)
    assert.equal(installConoutWorkerLimits(mod), false, 'idempotent')
    const script = 'C:/n/node-pty/lib/worker/conoutSocketWorker.js'
    const w = new mod.Worker(script, { workerData: { conoutPipeName: 'p' } })
    assert.ok(w instanceof Recorder)
    assert.deepEqual(Recorder.calls[0], [script, { workerData: { conoutPipeName: 'p' }, resourceLimits: { ...CONOUT_WORKER_LIMITS } }])
    new mod.Worker(script, { resourceLimits: { stackSizeMb: 2 } })
    assert.deepEqual(Recorder.calls[1], [script, { resourceLimits: { ...CONOUT_WORKER_LIMITS, stackSizeMb: 2 } }])
  })

  test('every other Worker gets its arguments exactly as given', () => {
    Recorder.calls = []
    const mod = { Worker: Recorder as unknown as new (f: unknown, o?: Record<string, unknown>) => object }
    installConoutWorkerLimits(mod)
    const opts = { workerData: 1 }
    new mod.Worker('C:/x/other.js', opts)
    new mod.Worker('C:/x/bare.js')
    assert.equal(Recorder.calls[0]?.[1], opts, 'same options object')
    assert.equal(Recorder.calls[1]?.length, 1, 'no options argument added')
  })

  test('a real Worker running a script at the conout path sees the limits', async () => {
    const wdir = join(dir, 'node-pty', 'lib', 'worker')
    mkdirSync(wdir, { recursive: true })
    const script = join(wdir, 'conoutSocketWorker.js')
    writeFileSync(script, "const w = require('worker_threads'); w.parentPort.postMessage({ data: w.workerData, limits: w.resourceLimits })\n")
    const mod = { Worker: Worker as unknown as new (f: unknown, o?: Record<string, unknown>) => Worker }
    installConoutWorkerLimits(mod)
    const w = new mod.Worker(script, { workerData: { conoutPipeName: 'x' } })
    const msg = await new Promise<{ data: unknown, limits: Record<string, number> }>((res, rej) => { w.once('message', res); w.once('error', rej) })
    await w.terminate()
    assert.deepEqual(msg.data, { conoutPipeName: 'x' })
    assert.equal(msg.limits.maxYoungGenerationSizeMb, CONOUT_WORKER_LIMITS.maxYoungGenerationSizeMb)
    assert.equal(msg.limits.maxOldGenerationSizeMb, CONOUT_WORKER_LIMITS.maxOldGenerationSizeMb)
    assert.equal(msg.limits.stackSizeMb, CONOUT_WORKER_LIMITS.stackSizeMb)
  })
})
