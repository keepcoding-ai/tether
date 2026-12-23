import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { PerfHistoryReader } from '../../app/main/perf-history.ts'
import { appStallsPath, StallLog } from '../../app/main/stall-log.ts'
import { RendererPerfStore } from '../../app/shared/perf-renderer.ts'
import { Perf } from '../../src/core/perf.ts'

const dirs: string[] = []
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
function home(): string {
  const d = mkdtempSync(join(tmpdir(), 'tether-stall-log-'))
  dirs.push(d)
  return d
}
const lines = (path: string): number => readFileSync(path, 'utf8').trim().split('\n').length

test('nothing is written without an incident; a burst shares one line and reaches the history', async () => {
  const dir = home()
  const log = new StallLog(dir)
  const perf = new Perf()
  const store = new RendererPerfStore()
  perf.onIncident = (i) => log.add('main', i)
  store.onIncident = (i) => log.add('window', i)
  await log.flush()
  assert.equal(existsSync(appStallsPath(dir)), false)

  const now = Date.now()
  perf.incident('slow-io', { op: 'readFile', ms: 700 })
  perf.incident('slow-io', { op: 'readFile', ms: 900 }) // rate limited: not kept, not written
  store.report({ t: 'incident', incident: { at: now, kind: 'long-task', ms: 300 } })
  store.incident({ at: now, kind: 'heartbeat-stall', ms: 1500 })
  await log.flush()
  assert.equal(lines(appStallsPath(dir)), 1)
  // The short one is on disk too; only the history leaves it out.
  assert.match(readFileSync(appStallsPath(dir), 'utf8'), /"long-task","ms":300/)

  const h = await new PerfHistoryReader(dir).read(1, now + 1000)
  assert.deepEqual(h.stalls.map((s) => `${s.where}:${s.kind}:${s.durationMs}`).sort(), ['main:slow-io:700', 'window:heartbeat-stall:1500'])
  assert.deepEqual(h.points, [])
})

test('the file rotates to .1 past the limit', async () => {
  const dir = home()
  const log = new StallLog(dir, 100)
  for (let i = 0; i < 2; i++) {
    log.add('window', { at: i, kind: 'timer-lag', ms: 300, detail: 'x'.repeat(80) })
    await log.flush()
  }
  assert.equal(lines(`${appStallsPath(dir)}.1`), 1)
  assert.equal(lines(appStallsPath(dir)), 1)
})
