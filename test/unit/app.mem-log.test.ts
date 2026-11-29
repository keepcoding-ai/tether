import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { appMemPath, buildAppMemLine, startAppMemLog } from '../../app/main/mem-log.ts'

const dir = mkdtempSync(join(tmpdir(), 'tether-app-mem-'))
after(() => rmSync(dir, { recursive: true, force: true }))

const metrics = [
  { type: 'Browser', pid: 10, memory: { privateBytes: 102400, workingSetSize: 204800 } },
  { type: 'Tab', pid: 11, memory: { privateBytes: 51200, workingSetSize: 71680 } },
]

describe('app memory ruler', () => {
  test('converts KB to MB and totals the private memory', () => {
    const o = JSON.parse(buildAppMemLine(5, metrics))
    assert.equal(o.t, 5)
    assert.deepEqual(o.procs[0], { type: 'Browser', pid: 10, privateMB: 100, workingSetMB: 200 })
    assert.equal(o.procs[1].workingSetMB, 70)
    assert.equal(o.totalPrivateMB, 150)
  })

  test('the timer appends to <home>/perf/app.jsonl and stops', async () => {
    const stop = startAppMemLog({ home: dir, getMetrics: () => metrics, everyMs: 20 })
    const t0 = Date.now()
    while (!existsSync(appMemPath(dir)) && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 20))
    stop()
    assert.equal(JSON.parse(readFileSync(appMemPath(dir), 'utf8').split('\n')[0] ?? '').totalPrivateMB, 150)
  })
})
