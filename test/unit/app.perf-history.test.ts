import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { PerfHistoryReader } from '../../app/main/perf-history.ts'
import { buildPerfHistory, HISTORY_MAX_POINTS, HISTORY_MAX_SLOTS, HISTORY_MAX_STALLS, historyHours, parseHistoryLine, type HistoryRecord } from '../../app/shared/perf-history.ts'

const dirs: string[] = []
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
function home(): string {
  const d = mkdtempSync(join(tmpdir(), 'tether-perf-history-'))
  dirs.push(d)
  mkdirSync(join(d, 'perf'))
  return d
}

const NOW = 1_800_000_000_000
const MIN = 60_000
const mem = (t: number, rss: number, incidents?: unknown[]): string => JSON.stringify({ t, mem: { rss }, ...(incidents ? { incidents } : {}) }) + '\n'

describe('perf history rules', () => {
  test('app processes are summed by owner; only the main window is "window"', () => {
    const line = JSON.stringify({ t: 1, procs: [
      { type: 'Browser', privateMB: 100 }, { type: 'GPU', privateMB: 50 }, { type: 'Tab', privateMB: 200, view: 'window' },
      { type: 'Tab', privateMB: 30, view: 'webview' }, { type: 'Tab', privateMB: 20 }, { type: 'Utility', privateMB: 10 }, { type: 'Utility', privateMB: 0, workingSetMB: 5 },
    ] })
    assert.deepEqual(parseHistoryLine('app', line)?.mb, { main: 100, gpu: 50, window: 200, pages: 50, utility: 15 })
    assert.deepEqual(parseHistoryLine('ptyd', mem(1, 70))?.mb, { ptyd: 70 })
  })

  test('corrupt and unknown lines are ignored', () => {
    for (const bad of ['{"t":1,', 'null', '[]', '{"mem":{"rss":1}}', '']) assert.equal(parseHistoryLine('tetherd', bad), undefined)
    assert.equal(parseHistoryLine('app', mem(1, 2)), undefined)
  })

  test('stalls carry duration and culprit, or say there is none', () => {
    const r = parseHistoryLine('tetherd', mem(10, 1, [
      { t: 1, kind: 'loop-lag', data: { maxMs: 300, label: 'slots:save', labelMs: 150, cpuMs: 5, machinePct: -1 } },
      { t: 2, kind: 'loop-lag', data: { maxMs: 150 } },
      { t: 3, kind: 'slow', data: { label: 'boot', ms: 90, wall: true } },
      { t: 4, kind: 'slow-io', data: { op: 'readFile', ms: 800 } },
      { t: 5, kind: 'key-echo', data: { slotId: 's1', t: [1000, 1100, 1400] } },
      { t: 6, kind: 'store-fail', data: { code: 'EPERM' } },
      { t: 7, kind: 'slow' },
    ]))
    assert.deepEqual(r?.stalls?.map((s) => [s.kind, s.durationMs, s.culprit]), [
      ['loop-lag', 300, 'slots:save'], ['loop-lag', 150, null], ['slow', 90, 'boot'], ['slow-io', 800, 'readFile'], ['key-echo', 400, null],
    ])
    assert.equal(r?.stalls?.[0]?.cpuMs, 5)
    assert.equal(r?.stalls?.[0]?.machinePct, undefined)
    assert.equal(r?.stalls?.[2]?.wall, true)
    assert.equal(r?.stalls?.[4]?.slotId, 's1')
  })

  test('a loop-lag label is the culprit only when it covers at least half of the delay', () => {
    const lag = (labelMs?: number): string | null | undefined =>
      parseHistoryLine('tetherd', mem(10, 1, [{ t: 1, kind: 'loop-lag', data: { maxMs: 300, label: 'slots:save', labelMs } }]))?.stalls?.[0]?.culprit
    assert.deepEqual([lag(300), lag(150)], ['slots:save', 'slots:save'])
    assert.deepEqual([lag(149), lag(1), lag(0), lag()], [null, null, null, null])
  })

  test('a loop-lag carries the pane that caused it only when the daemon named one', () => {
    const slot = (slotId?: unknown): unknown =>
      parseHistoryLine('tetherd', mem(10, 1, [{ t: 1, kind: 'loop-lag', data: { maxMs: 300, slotId } }]))?.stalls?.[0]
    assert.equal((slot('s1') as { slotId?: string }).slotId, 's1')
    for (const none of [undefined, '', 7]) assert.equal('slotId' in (slot(none) as object), false)
  })

  test('the series is bounded, keeps the peak and leaves holes where there is no data', () => {
    const records: HistoryRecord[] = []
    for (let i = 0; i < 360; i++) records.push({ t: NOW - i * MIN - 1, mb: { tetherd: i === 1 ? 900 : 100 } })
    records.push({ t: NOW - 7 * 60 * MIN, mb: { tetherd: 9999 } })
    const h = buildPerfHistory(records, NOW, 6)
    assert.equal(h.bucketMs, 2 * MIN)
    assert.equal(h.points.length, HISTORY_MAX_POINTS)
    assert.equal(h.points.at(-1)?.mb.tetherd, 900)
    assert.equal(Math.max(...h.points.map((p) => p.mb.tetherd ?? 0)), 900)
    assert.equal(buildPerfHistory([records[0]!], NOW, 6).points.length, 1)
    assert.ok(buildPerfHistory(records, NOW, 24).points.length <= HISTORY_MAX_POINTS)
  })

  test('stalls are filtered by their own time, newest first and capped', () => {
    const stalls = Array.from({ length: HISTORY_MAX_STALLS + 5 }, (_, i) => ({ at: NOW - i * 1000, kind: 'slow' as const, durationMs: 600, where: 'tetherd' as const, culprit: 'x' }))
    const old = { ...stalls[0]!, at: NOW - 7 * 60 * MIN }
    const h = buildPerfHistory([{ t: NOW, mb: {}, stalls: [...stalls].reverse().concat(old) }], NOW, 6)
    assert.equal(h.stalls.length, HISTORY_MAX_STALLS)
    assert.equal(h.stallCount, HISTORY_MAX_STALLS + 5)
    assert.equal(h.stalls[0]?.at, NOW)
  })

  test('many short stalls do not hide a long one from hours ago', () => {
    const short = Array.from({ length: 300 }, (_, i) => ({ at: NOW - i * 1000, kind: 'slow' as const, durationMs: 60, where: 'tetherd' as const, culprit: null }))
    const long = { ...short[0]!, at: NOW - 5 * 60 * MIN, durationMs: 2000 }
    const h = buildPerfHistory([{ t: NOW, mb: {}, stalls: [...short, long] }], NOW, 6)
    assert.deepEqual([h.stalls, h.stallCount], [[long], 1])
  })

  test('window and main stalls say where they happened; one without duration is left out', () => {
    const r = parseHistoryLine('stalls', JSON.stringify({ t: 10, main: [{ t: 1, kind: 'loop-lag', data: { maxMs: 200 } }, { t: 2, kind: 'store-fail' }, { t: 3, kind: 'key-echo-app', data: { slotId: 's1', t: [0, 400] } }], window: [
      { at: 4, kind: 'long-frame', ms: 250 }, { at: 5, kind: 'webgl-lost', ms: 0, detail: 's2' }, { at: 6, kind: 'webgl-lost', ms: 40, detail: 's2' }, { at: 7, kind: 'nope', ms: 9 },
    ] }))
    assert.deepEqual(r?.stalls?.map((s) => [s.where, s.kind, s.durationMs, s.slotId]), [
      ['main', 'loop-lag', 200, undefined], ['main', 'key-echo', 400, 's1'], ['window', 'long-frame', 250, undefined], ['window', 'webgl-lost', 40, 's2'],
    ])
  })

  test('pane memory keeps the peak of the bucket, only for the biggest panes of the window', () => {
    const line = (t: number, slotMem: Record<string, unknown>): HistoryRecord => parseHistoryLine('tetherd', JSON.stringify({ t, mem: { rss: 1 }, slotMem }))!
    const many = Object.fromEntries(Array.from({ length: HISTORY_MAX_SLOTS + 5 }, (_, i) => [`s${i}`, i + 1]))
    const h = buildPerfHistory([line(NOW - 30_000, many), line(NOW - 20_000, { s0: 500, s10: 2, bad: 'x' })], NOW, 1)
    assert.equal(h.points.length, 1)
    const slots = h.points[0]!.slots!
    assert.equal(Object.keys(slots).length, HISTORY_MAX_SLOTS)
    assert.deepEqual([slots.s0, slots.s10, slots.s24, slots.s5, slots.bad], [500, 11, 25, undefined, undefined])
    assert.equal(buildPerfHistory([line(NOW - 1, {})], NOW, 1).points[0]!.slots, undefined)
  })

  test('the window in hours is clamped', () => {
    assert.deepEqual([undefined, -1, Number.NaN, '3', 2, 500].map(historyHours), [6, 6, 6, 6, 2, 24])
  })
})

describe('perf history reader', () => {
  test('absent files give an empty answer', async () => {
    const h = await new PerfHistoryReader(home()).read(undefined, NOW)
    assert.deepEqual([h.points, h.stalls, h.stallCount], [[], [], 0])
  })

  test('reads the current and the rotated file, then only what was appended', async () => {
    const dir = home()
    const file = join(dir, 'perf', 'tetherd.jsonl')
    writeFileSync(`${file}.1`, mem(NOW - 60 * MIN, 10))
    writeFileSync(file, mem(NOW - 30 * MIN, 20) + 'garbage\n')
    const reader = new PerfHistoryReader(dir)
    const series = async (): Promise<Array<number | undefined>> => (await reader.read(6, NOW)).points.map((p) => p.mb.tetherd)
    assert.deepEqual(await series(), [10, 20])
    const first = reader.bytesRead
    assert.deepEqual(await series(), [10, 20])
    assert.equal(reader.bytesRead, first)

    const next = mem(NOW - 10 * MIN, 30)
    appendFileSync(file, next.slice(0, 10)) // a line still being written
    assert.deepEqual(await series(), [10, 20])
    const before = reader.bytesRead
    appendFileSync(file, next.slice(10))
    assert.deepEqual(await series(), [10, 20, 30])
    assert.equal(reader.bytesRead - before, next.length)

    renameSync(file, `${file}.1`)
    writeFileSync(file, mem(NOW - MIN, 40))
    assert.deepEqual(await series(), [20, 30, 40])
  })

  test('a file past 5 MB is read only at its tail', async () => {
    const dir = home()
    const line = mem(NOW - MIN, 50, [])
    writeFileSync(join(dir, 'perf', 'ptyd.jsonl'), mem(NOW - 60 * MIN, 999) + 'x'.repeat(5 * 1024 * 1024) + '\n' + line)
    const reader = new PerfHistoryReader(dir)
    const h = await reader.read(6, NOW)
    assert.deepEqual(h.points.map((p) => p.mb), [{ ptyd: 50 }])
    assert.equal(reader.bytesRead, 5 * 1024 * 1024)
  })
})
