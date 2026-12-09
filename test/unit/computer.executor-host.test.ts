// The computer use executor host: queue, timeout, crash and restart, idle close, shot geometry, and the script lookup, against a
// FAKE executor (a .cjs speaking the same JSON lines). Nothing here captures the screen or touches the mouse or keyboard; the
// last block runs the real executor.ps1 on Windows with read-only ops (no screen, no input).
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { captureScale, captureSize, GeometryError, ShotRegistry } from '../../extensions/computer/geometry.ts'
import { LineSplitter, parseResponseLine } from '../../extensions/computer/executor-protocol.ts'
import {
  ExecutorError, ExecutorHost, resolveExecutorScript,
  type ExecutorHandlers, type ExecutorHostOptions, type ExecutorProcess,
} from '../../extensions/computer/executor-host.ts'
import { spawnPowerShellExecutor } from '../../extensions/computer/executor-launcher.ts'

const FAKE = `
const rd = require('node:readline').createInterface({ input: process.stdin })
let busy = 0
rd.on('line', line => {
  const req = JSON.parse(line)
  busy++
  const seen = busy
  const answer = (o) => { busy--; process.stdout.write(JSON.stringify({ id: req.id, ms: 1, ...o }) + '\\n') }
  const a = req.args || {}
  switch (req.op) {
    case 'ping': return answer({ ok: true, result: { pong: true, protocol: 1, pid: process.pid, bootMs: 0, dpi: 'fake' } })
    case 'echo': return setTimeout(() => answer({ ok: true, result: { args: a, busy: seen } }), a.ms || 0)
    case 'hang': return
    case 'crash': process.stderr.write('boom\\n'); process.exit(3)
    case 'fail': return answer({ ok: false, error: 'InvalidOperationException: nope' })
    case 'noise': process.stdout.write('not json\\n'); return answer({ ok: true, result: 'after noise' })
    case 'screenshot': return answer({ ok: true, result: { format: a.format, mime: 'image/jpeg', width: 1430, height: 804, srcWidth: 1920, srcHeight: 1080, scale: 0.7447, origin: { x: -1920, y: 0 }, source: 'screen', pwOk: true, bytes: 3, captureMs: 1, totalMs: 2, base64: 'AAAA', echoed: a } })
    case 'quit': answer({ ok: true, result: { bye: true } }); return process.exit(0)
    default: return answer({ ok: false, error: 'unknown op: ' + req.op })
  }
})
rd.on('close', () => process.exit(0))
`

let dir = ''
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'tether-computer-host-'))
  writeFileSync(join(dir, 'fake-executor.cjs'), FAKE)
})

/** Launches the fake as the real launcher does the PowerShell one (lines out, exit reason), counting the starts. */
function fakeLauncher(): { launch: ExecutorHostOptions['launch']; starts: () => number; alive: () => number } {
  let starts = 0
  let alive = 0
  const launch = (script: string, h: ExecutorHandlers): ExecutorProcess => {
    starts++
    alive++
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'NODE_TEST_CONTEXT') env[k] = v
    const child = spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'pipe'], env })
    const dec = new StringDecoder('utf8')
    const lines = new LineSplitter()
    let tail = ''
    let exited = false
    child.stdout.on('data', (b: Buffer) => { for (const l of lines.push(dec.write(b))) h.onLine(l) })
    child.stderr.on('data', (b: Buffer) => { tail += b.toString() })
    child.stdin.on('error', () => {})
    child.on('close', code => { if (exited) return; exited = true; alive--; h.onExit(`exit ${code}${tail.trim() ? `: ${tail.trim()}` : ''}`) })
    return {
      write: t => { child.stdin.write(t) },
      kill: () => { if (!exited) { try { child.stdin.end() } catch {} ; setTimeout(() => { if (!exited) child.kill() }, 500).unref() } },
    }
  }
  return { launch, starts: () => starts, alive: () => alive }
}

function host(over: Partial<ExecutorHostOptions> = {}): { h: ExecutorHost; l: ReturnType<typeof fakeLauncher>; logs: string[] } {
  const l = fakeLauncher()
  const logs: string[] = []
  const h = new ExecutorHost({ script: async () => join(dir, 'fake-executor.cjs'), launch: l.launch, log: m => logs.push(m), idleMs: 0, ...over })
  return { h, l, logs }
}

// The fake echoes any op name; the typed call() only knows the real ones, hence the cast in this helper.
const send = (h: ExecutorHost, op: string, args: Record<string, unknown> = {}, timeoutMs?: number): Promise<any> =>
  (h as unknown as { callRaw(op: string, args: Record<string, unknown>, t?: number): Promise<unknown> }).callRaw(op, args, timeoutMs)

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

describe('computer geometry', () => {
  test('the default scale is min(1, max / longest side, sqrt(maxPixels / area))', () => {
    assert.equal(captureScale(800, 600), 1)
    assert.ok(Math.abs(captureScale(1920, 1080) - Math.sqrt(1_150_000 / (1920 * 1080))) < 1e-12)
    assert.equal(captureScale(4000, 1000, 1568, 0), 1568 / 4000)
    assert.equal(captureScale(1000, 1000, 500, 0), 0.5)
    assert.equal(captureScale(5000, 5000, 0, 0), 1)
    assert.throws(() => captureScale(0, 10), RangeError)
  })

  test('the delivered size rounds each side and never drops below 1', () => {
    assert.deepEqual(captureSize(800, 600), { width: 800, height: 600, scale: 1 })
    const s = captureSize(1920, 1080)
    assert.deepEqual([s.width, s.height], [1430, 804])
    assert.ok(s.width * s.height <= 1_150_000 + 2 * 1430)
    assert.deepEqual(captureSize(2000, 2000).width, 1072)
    assert.deepEqual(captureSize(4000, 1000, 1568, 0).height, 392)
    assert.equal(captureSize(10000, 1, 100, 0).height, 1)
  })

  test('toScreen maps image points to screen pixels through origin and scale', () => {
    const r = new ShotRegistry()
    const id = r.add({ origin: { x: -1920, y: 100 }, srcWidth: 1920, srcHeight: 1080, width: 960, height: 540 })
    assert.deepEqual(r.toScreen(id, 0, 0), { x: -1920, y: 100 })
    assert.deepEqual(r.toScreen(id, 480, 270), { x: -960, y: 640 })
    assert.deepEqual(r.toScreen(id, 960, 540), { x: -1, y: 1179 }, 'the far edge stays inside the source')
    assert.deepEqual(r.toScreen(id, 100.4, 50.6), { x: -1920 + 201, y: 100 + 101 })
    assert.throws(() => r.toScreen(id, 961, 10), GeometryError)
    assert.throws(() => r.toScreen(id, -1, 10), GeometryError)
    assert.throws(() => r.toScreen(id, Number.NaN, 10), GeometryError)
    assert.throws(() => r.toScreen('s99', 1, 1), /unknown capture/)
  })

  test('an unscaled capture maps one to one', () => {
    const r = new ShotRegistry()
    const id = r.add({ origin: { x: 10, y: 20 }, srcWidth: 300, srcHeight: 200, width: 300, height: 200 })
    assert.deepEqual(r.toScreen(id, 7, 9), { x: 17, y: 29 })
  })

  test('the registry keeps a capped number of captures, forgetting the oldest', () => {
    const r = new ShotRegistry(3)
    const g = { origin: { x: 0, y: 0 }, srcWidth: 10, srcHeight: 10, width: 10, height: 10 }
    const ids = [r.add(g), r.add(g), r.add(g), r.add(g), r.add(g)]
    assert.equal(r.size, 3)
    assert.equal(r.get(ids[0]!), undefined)
    assert.equal(r.get(ids[1]!), undefined)
    assert.ok(r.get(ids[2]!) && r.get(ids[4]!))
    assert.equal(new Set(ids).size, 5, 'ids never repeat')
  })
})

describe('computer executor protocol', () => {
  test('lines are split across chunks and noise is not a response', () => {
    const s = new LineSplitter()
    assert.deepEqual(s.push('{"id":1,'), [])
    assert.deepEqual(s.push('"ok":true}\r\n{"id":2'), ['{"id":1,"ok":true}'])
    assert.deepEqual(s.push(',"ok":false}\n\n'), ['{"id":2,"ok":false}'])
    assert.deepEqual(parseResponseLine('{"id":2,"ok":false,"error":"x","ms":3}'), { id: 2, ok: false, error: 'x', ms: 3 })
    assert.equal(parseResponseLine('VERBOSE: hello'), undefined)
    assert.equal(parseResponseLine('{"ok":true}'), undefined)
    assert.equal(parseResponseLine('{bad'), undefined)
  })
})

describe('computer executor host (fake executor)', () => {
  test('starts at the first call, once, and serves every call from the one process', async () => {
    const { h, l } = host()
    assert.equal(h.running, false)
    const [a, b] = await Promise.all([h.call('ping', {}), h.call('ping', {})])
    assert.equal(a.pong, true)
    assert.equal(a.pid, b.pid)
    assert.equal(l.starts(), 1)
    assert.equal(h.running, true)
    h.close()
  })

  test('requests wait in a FIFO queue and go one at a time', async () => {
    const { h } = host()
    const order: number[] = []
    const rs = await Promise.all([40, 5, 20].map((ms, i) => send(h, 'echo', { ms, i }).then(r => { order.push(r.args.i); return r })))
    assert.deepEqual(order, [0, 1, 2])
    assert.deepEqual(rs.map(r => r.busy), [1, 1, 1], 'the executor never held two requests')
    h.close()
  })

  test('a failing op rejects with the executor message and leaves the process up', async () => {
    const { h, l } = host()
    await assert.rejects(send(h, 'fail'), (e: unknown) => e instanceof ExecutorError && e.code === 'failed' && /nope/.test(e.message))
    assert.equal((await h.call('ping', {})).pong, true)
    assert.equal(l.starts(), 1)
    h.close()
  })

  test('noise on stdout is ignored', async () => {
    const { h } = host()
    assert.equal(await send(h, 'noise'), 'after noise')
    h.close()
  })

  test('a timeout fails that request, ends the process and the next call starts a new one', async () => {
    const { h, l } = host()
    await h.call('ping', {})
    const slow = send(h, 'hang', {}, 150)
    const queued = send(h, 'echo', { x: 1 })
    await assert.rejects(slow, (e: unknown) => e instanceof ExecutorError && e.code === 'timeout')
    assert.equal((await queued).args.x, 1, 'a request not yet sent survives the restart')
    assert.equal(l.starts(), 2)
    h.close()
  })

  test('a crash fails what is pending with a clear error; the next call starts the process again', async () => {
    const { h, l } = host()
    await h.call('ping', {})
    const dying = send(h, 'crash')
    const queued = send(h, 'echo')
    await assert.rejects(dying, (e: unknown) => e instanceof ExecutorError && e.code === 'crashed' && /during crash/.test(e.message) && /exit 3/.test(e.message) && /boom/.test(e.message))
    await assert.rejects(queued, (e: unknown) => e instanceof ExecutorError && e.code === 'crashed')
    assert.equal((await h.call('ping', {})).pong, true)
    assert.equal(l.starts(), 2)
    h.close()
  })

  test('failures in a row hit a cap, then calls fail fast until the cooldown ends', async () => {
    let t = 1000
    const { h, l } = host({ maxFailures: 2, cooldownMs: 10_000, now: () => t })
    for (let i = 0; i < 2; i++) await assert.rejects(send(h, 'crash'), (e: unknown) => e instanceof ExecutorError && e.code === 'crashed')
    assert.equal(l.starts(), 2)
    await assert.rejects(h.call('ping', {}), (e: unknown) => e instanceof ExecutorError && e.code === 'unavailable' && /keeps failing/.test(e.message))
    assert.equal(l.starts(), 2, 'no new process during the cooldown')
    t += 10_001
    assert.equal((await h.call('ping', {})).pong, true)
    assert.equal(l.starts(), 3)
    h.close()
  })

  test('an answer resets the count of failures in a row', async () => {
    const { h } = host({ maxFailures: 2 })
    await assert.rejects(send(h, 'crash'))
    await h.call('ping', {})
    await assert.rejects(send(h, 'crash'))
    assert.equal((await h.call('ping', {})).pong, true)
    h.close()
  })

  test('a script that cannot be found makes the calls fail as unavailable', async () => {
    const l = fakeLauncher()
    const h = new ExecutorHost({ script: async () => { throw new Error('executor.ps1 not found') }, launch: l.launch })
    await assert.rejects(h.call('ping', {}), (e: unknown) => e instanceof ExecutorError && e.code === 'unavailable' && /not found/.test(e.message))
    assert.equal(l.starts(), 0)
    h.close()
  })

  test('the process closes after the idle time (one timer) and the next call starts it again', async () => {
    const { h, l, logs } = host({ idleMs: 120 })
    await h.call('ping', {})
    await h.call('ping', {})
    assert.equal(h.running, true)
    await sleep(400)
    assert.equal(h.running, false)
    assert.ok(logs.some(m => /idle/.test(m)))
    assert.equal((await h.call('ping', {})).pong, true)
    assert.equal(l.starts(), 2)
    h.close()
  })

  test('activity keeps it open: the idle time counts from the last request', async () => {
    const { h, l } = host({ idleMs: 250 })
    for (let i = 0; i < 4; i++) { await h.call('ping', {}); await sleep(100) }
    assert.equal(l.starts(), 1)
    h.close()
  })

  test('close ends the process and fails what is pending; later calls fail as closed', async () => {
    const { h, l } = host()
    await h.call('ping', {})
    const p = send(h, 'hang')
    await sleep(30)
    h.close()
    await assert.rejects(p, (e: unknown) => e instanceof ExecutorError && e.code === 'closed')
    await assert.rejects(h.call('ping', {}), (e: unknown) => e instanceof ExecutorError && e.code === 'closed')
    await sleep(700)
    assert.equal(l.alive(), 0)
  })

  test('screenshot fills the defaults, remembers the geometry under a shotId and toScreen uses it', async () => {
    const { h } = host()
    const s = await h.screenshot({ window: 77 })
    assert.match(s.shotId, /^s\d+$/)
    const echoed = (s as unknown as { echoed: Record<string, unknown> }).echoed
    assert.deepEqual(echoed, { window: 77, max: 1568, maxPixels: 1_150_000, format: 'jpeg', quality: 80 })
    assert.deepEqual(h.toScreen(s.shotId, 0, 0), { x: -1920, y: 0 })
    assert.deepEqual(h.toScreen(s.shotId, 715, 402), { x: -1920 + 960, y: 540 })
    const t = await h.screenshot({ format: 'png', max: 800 })
    assert.notEqual(t.shotId, s.shotId)
    assert.throws(() => h.toScreen('nope', 1, 1), GeometryError)
    h.close()
  })

  test('the captures are capped per host', async () => {
    const { h } = host({ shotCap: 2 })
    const a = await h.screenshot()
    await h.screenshot()
    await h.screenshot()
    assert.equal(h.geometryOf(a.shotId), undefined)
    h.close()
  })
})

describe('computer executor script lookup', () => {
  test('finds executor/executor.ps1 beside the module', async () => {
    const seen: string[] = []
    const p = await resolveExecutorScript({ dir: '/work/extensions/computer', exists: async f => { seen.push(f); return true } })
    assert.equal(p, join('/work/extensions/computer', 'executor', 'executor.ps1'))
    assert.equal(seen.length, 1)
  })

  test('inside app.asar it looks in app.asar.unpacked first', async () => {
    const dir = join('C:', 'App', 'resources', 'app.asar', 'extensions', 'computer')
    const p = await resolveExecutorScript({ dir, exists: async f => f.includes('app.asar.unpacked') })
    assert.equal(p, join('C:', 'App', 'resources', 'app.asar.unpacked', 'extensions', 'computer', 'executor', 'executor.ps1'))
  })

  test('says where it looked when it finds nothing', async () => {
    await assert.rejects(resolveExecutorScript({ dir: '/nowhere', exists: async () => false }), /executor\.ps1 not found \(looked in: .*nowhere/)
  })

  test('the real worktree has the script', async () => {
    const p = await resolveExecutorScript()
    assert.match(p, /executor[\\/]executor\.ps1$/)
  })
})

describe('computer executor (real executor.ps1, no screen and no input)', { skip: process.platform !== 'win32' }, () => {
  test('ping, displays, cursor read, and the guards that refuse before sending any input', async () => {
    const h = new ExecutorHost({
      script: () => resolveExecutorScript(),
      launch: spawnPowerShellExecutor,
      idleMs: 0,
      timeoutMs: 60_000,
    })
    try {
      const ping = await h.call('ping', {})
      assert.equal(ping.pong, true)
      assert.equal(ping.protocol, 1)
      assert.match(ping.dpi, /PER_MONITOR_AWARE_V2/)

      const d = await h.call('displays', {})
      assert.ok(d.monitors.length >= 1)
      assert.ok(d.virtual.w > 0 && d.virtual.h > 0)
      assert.ok(d.monitors.some(m => m.primary))

      const c = await h.call('cursor', {})
      assert.ok(Number.isInteger(c.x) && Number.isInteger(c.y))

      // refused before any input or capture happens
      await assert.rejects(send(h, 'click', { x: 10_000_000, y: 0 }), /outside the virtual screen/)
      await assert.rejects(send(h, 'key', { keys: 'ctrl+nopekey' }), /unknown key: nopekey/)
      await assert.rejects(send(h, 'click', { x: 0, y: 0, button: 'sixth' }), /unknown button/)
      await assert.rejects(send(h, 'screenshot', { window: 1 }), /invalid window/)
      await assert.rejects(send(h, 'screenshot', { region: { x: 10_000_000, y: 0, w: 5, h: 5 } }), /outside the virtual screen/)
      await assert.rejects(send(h, 'nosuchop'), /unknown op/)
      // Not an equality check: the person may move the mouse during the run.
      // If the cursor was not at (0,0) before, a refused click must not have left it there.
      const after = await h.call('cursor', {})
      assert.ok(Number.isInteger(after.x) && Number.isInteger(after.y))
      if (c.x !== 0 || c.y !== 0) {
        assert.notDeepEqual({ x: after.x, y: after.y }, { x: 0, y: 0 }, 'a refused click moved the cursor to its target')
      }
    } finally { h.close() }
  })
})

after(() => { /* the temp folder is left for the OS; nothing here may delete files */ })
