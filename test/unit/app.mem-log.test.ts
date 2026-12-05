import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { appMemPath, buildAppMemLine, newCpuState, startAppMemLog } from '../../app/main/mem-log.ts'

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
  const cpu = (pid: number, type: string, cum: number | undefined) => ({ type, pid, memory: { privateBytes: 1024, workingSetSize: 2048 }, cpu: cum === undefined ? undefined : { cumulativeCPUUsage: cum } })
  const parse = (l: string) => JSON.parse(l) as { procs: Array<{ pid: number; cpuPct?: number; view?: string }>; totalCpuPct?: number }

  test('cpuPct is the cumulative difference over the wall time; the first sample has none', () => {
    const st = newCpuState()
    const a = parse(buildAppMemLine(1_000_000, [cpu(1, 'Browser', 10)], st))
    assert.equal(a.procs[0]!.cpuPct, undefined)
    assert.equal(a.totalCpuPct, undefined)
    const b = parse(buildAppMemLine(1_060_000, [cpu(1, 'Browser', 13)], st))
    assert.equal(b.procs[0]!.cpuPct, 5)
    assert.equal(b.totalCpuPct, 5)
  })

  test('totalCpuPct sums only the known ones; a proc without the field gets no cpuPct', () => {
    const st = newCpuState()
    buildAppMemLine(1000, [cpu(1, 'Browser', 1), cpu(2, 'Tab', 1), cpu(3, 'GPU', undefined)], st)
    const o = parse(buildAppMemLine(11_000, [cpu(1, 'Browser', 2), cpu(2, 'Tab', 1.5), cpu(3, 'GPU', undefined)], st))
    assert.deepEqual(o.procs.map((p) => p.cpuPct), [10, 5, undefined])
    assert.equal(o.totalCpuPct, 15)
  })

  test('a pid that leaves is dropped from the state, and a returning one starts over', () => {
    const st = newCpuState()
    buildAppMemLine(1000, [cpu(1, 'Browser', 1), cpu(2, 'Tab', 1)], st)
    buildAppMemLine(11_000, [cpu(1, 'Browser', 2)], st)
    assert.deepEqual([...st.cum.keys()], [1])
    const o = parse(buildAppMemLine(21_000, [cpu(1, 'Browser', 3), cpu(2, 'Tab', 9)], st))
    assert.equal(o.procs[1]!.cpuPct, undefined)
  })

  test('a cumulative value that goes down gives no cpuPct', () => {
    const st = newCpuState()
    buildAppMemLine(1000, [cpu(1, 'Tab', 50)], st)
    const o = parse(buildAppMemLine(61_000, [cpu(1, 'Tab', 2)], st))
    assert.equal(o.procs[0]!.cpuPct, undefined)
    assert.equal(o.totalCpuPct, undefined)
    assert.equal(parse(buildAppMemLine(121_000, [cpu(1, 'Tab', 5)], st)).procs[0]!.cpuPct, 5)
  })

  test('view comes from the map, only for renderers it knows', () => {
    const views = new Map([[2, 'window'], [3, 'webview']])
    const o = parse(buildAppMemLine(1, [cpu(1, 'Browser', 1), cpu(2, 'Tab', 1), cpu(3, 'Tab', 1), cpu(4, 'Tab', 1)], newCpuState(), views))
    assert.deepEqual(o.procs.map((p) => p.view), [undefined, 'window', 'webview', undefined])
  })

  test('the timer writes cpuPct on its second tick', async () => {
    const d2 = mkdtempSync(join(tmpdir(), 'tether-app-mem-cpu-'))
    let n = 0
    const stop = startAppMemLog({ home: d2, getMetrics: () => [cpu(1, 'Browser', ++n)], getViews: () => new Map([[1, 'window']]), everyMs: 30 })
    const t0 = Date.now()
    let lines: string[] = []
    while (Date.now() - t0 < 5000) {
      await new Promise((r) => setTimeout(r, 30))
      if (existsSync(appMemPath(d2))) { lines = readFileSync(appMemPath(d2), 'utf8').split('\n').filter(Boolean); if (lines.length >= 2) break }
    }
    stop()
    assert.ok(lines.length >= 2)
    assert.equal(parse(lines[0]!).procs[0]!.cpuPct, undefined)
    const second = parse(lines[1]!)
    assert.ok(Number.isFinite(second.procs[0]!.cpuPct) && second.procs[0]!.cpuPct! > 0)
    rmSync(d2, { recursive: true, force: true })
  })
})
