import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { memoryMB } from '../../src/exec/perf-log.ts'
import { buildPtydPerfLine, ptydPerfPath, startPtydPerfLog, writePerfLine } from '../../src/ptyd/mem-log.ts'

const dir = mkdtempSync(join(tmpdir(), 'tether-ptyd-mem-'))
after(() => rmSync(dir, { recursive: true, force: true }))

describe('ptyd memory ruler', () => {
  test('the line carries t, mem and the run counts', () => {
    const o = JSON.parse(buildPtydPerfLine(123, memoryMB(), { live: 2, total: 3 }))
    assert.equal(o.t, 123)
    assert.deepEqual(o.runs, { live: 2, total: 3 })
    assert.ok(o.mem.rss > 0 && Number.isInteger(o.mem.heapUsed))
  })

  test('rotates to .1 past maxBytes, replacing the older .1', async () => {
    const p = join(dir, 'perf', 'ptyd.jsonl')
    const line = 'x'.repeat(40) + '\n'
    for (let i = 0; i < 7; i++) await writePerfLine(p, line, 100)
    assert.ok(existsSync(`${p}.1`))
    assert.ok(readFileSync(p, 'utf8').length <= 100)
    assert.ok(readFileSync(`${p}.1`, 'utf8').length <= 100)
  })

  test('the timer writes lines to <home>/perf/ptyd.jsonl and stops', async () => {
    const home = join(dir, 'home')
    const stop = startPtydPerfLog({ home, runs: () => ({ live: 1, total: 4 }), everyMs: 20 })
    const t0 = Date.now()
    while (!existsSync(ptydPerfPath(home)) && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 20))
    stop()
    const first = JSON.parse(readFileSync(ptydPerfPath(home), 'utf8').split('\n')[0] ?? '')
    assert.deepEqual(first.runs, { live: 1, total: 4 })
  })
})
