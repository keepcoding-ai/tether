// The shared conout hub (src/ptyd/conout-hub.ts) stands in for node-pty's per-terminal Worker with only the members node-pty
// uses. This reads the installed node-pty and fails when it starts using anything else of that Worker, or changes the
// relay contract the hub mirrors (script path, workerData key, READY value, `-worker` pipe name).
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'node:test'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const LIB = join(ROOT, 'node_modules', 'node-pty', 'lib')
const read = (f: string): string => readFileSync(join(LIB, f), 'utf8')

describe('node-pty conout Worker contract', () => {
  const src = read('windowsConoutConnection.js')

  test('one Worker, built from worker/conoutSocketWorker.js with workerData { conoutPipeName }', () => {
    const news = src.match(/new\s+[\w$.]*Worker\s*\(/g) ?? []
    assert.equal(news.length, 1, `Worker constructions: ${news.join(', ')}`)
    // tsc emits `path_1.join(...)` or `(0, path_1.join)(...)` depending on its version: the same call.
    assert.match(src, /new worker_threads_1\.Worker\((?:path_1\.join|\(0, path_1\.join\))\(scriptPath, 'worker\/conoutSocketWorker\.js'\), \{ workerData: workerData \}\)/)
    assert.match(src, /var workerData = \{\s*conoutPipeName: _conoutPipeName\s*\};/)
  })

  // on('exit') (node-pty 1.2) only reports a Worker that died before READY; the hub reports that through 'error' and a
  // session never emits 'exit', which node-pty tolerates (its listener just never runs).
  test("only on('message'), on('error'), on('exit') and terminate() of the Worker are used", () => {
    const uses = [...src.matchAll(/_worker\b(\s*\??\.\s*[\w$]+(\s*\(\s*['"][\w$]+['"])?|\s*\[[^\]]*\]|)/g)].map((m) => m[0].replace(/\s+/g, ''))
    const allowed = new Set(["_worker.on('message'", "_worker.on('error'", "_worker.on('exit'", '_worker.terminate'])
    const assignments = uses.filter((u) => u === '_worker')
    const members = uses.filter((u) => u !== '_worker')
    assert.ok(members.length > 0, 'the Worker is still used through this._worker')
    for (const u of members) assert.ok(allowed.has(u), `node-pty uses a Worker member the hub does not offer: ${u}`)
    assert.equal(assignments.length, 1, `this._worker is assigned once: ${assignments.length}`)
  })

  test('no other node-pty file reaches the Worker', () => {
    for (const f of readdirSync(LIB, { recursive: true }) as string[]) {
      if (!f.endsWith('.js') || f.endsWith('windowsConoutConnection.js') || f.includes('test')) continue
      assert.ok(!/\._worker\b/.test(read(f)), `${f} touches _worker`)
    }
  })

  test('the relay the hub mirrors: READY is 1, the served pipe is <conout>-worker, utf8, pipe to each client', () => {
    assert.match(src, /case 1 \/\* (?:ConoutWorkerMessage\.)?READY \*\/:/)
    assert.match(read(join('shared', 'conout.js')), /return (?:conoutPipeName \+ "-worker"|"".concat\(conoutPipeName, "-worker"\));/)
    const worker = read(join('worker', 'conoutSocketWorker.js'))
    assert.match(worker, /conoutSocket\.setEncoding\('utf8'\);/)
    assert.match(worker, /conoutSocket\.pipe\(workerSocket\);/)
    assert.match(worker, /postMessage\(1 \/\* (?:ConoutWorkerMessage\.)?READY \*\/\);/)
  })

  test("tether's own dispose touches only on('error') of that Worker", () => {
    const pty = readFileSync(join(ROOT, 'src', 'daemon', 'pty.ts'), 'utf8')
    const uses = [...pty.matchAll(/_worker\??\.([\w$]+)\(\s*'?([\w$]*)/g)].map((m) => `${m[1]}:${m[2]}`)
    assert.deepEqual(uses, ['on:error'])
  })
})
