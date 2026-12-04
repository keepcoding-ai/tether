import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PerfGet } from '../../app/shared/api.ts'
import { buildPerfModel, fmtMs, incidentRows, labelRows, lagTone, loopStats, rendererTotals, sameModel, shouldPoll, topMemory, type SlotLite } from '../../extensions/perf-screen/perf-rules.ts'

const NOW = 1_000_000
const snap = (over: object = {}) => ({ now: NOW, intervalMs: 1000, samples: [{ t: NOW - 2000, maxMs: 4, p99Ms: 2 }, { t: NOW - 1000, maxMs: 120, p99Ms: 30 }, { t: NOW, maxMs: 6, p99Ms: 3 }], incidents: [], dropped: {}, ...over })
const get = (over: Partial<PerfGet> = {}): PerfGet => ({ main: snap(), daemon: snap({ incidents: [{ t: NOW - 500, kind: 'loop-lag' }, { t: NOW - 400, kind: 'loop-lag' }, { t: 1, kind: 'slow' }], labels: { 'pane:data': { n: 10, totalMs: 50, maxMs: 9 }, pump: { n: 2, totalMs: 400, maxMs: 300 } } }), daemonRttMs: 3.2, ...over })

test('fmtMs formats in pt-BR and tolerates missing numbers', () => {
  assert.equal(fmtMs(3.25), '3,3 ms'); assert.equal(fmtMs(48.4), '48 ms'); assert.equal(fmtMs(1234), '1,2 s')
  assert.equal(fmtMs(null), '—'); assert.equal(fmtMs(NaN), '—')
})

test('loopStats: last sample, worst max, worst p99; empty is null', () => {
  assert.deepEqual(loopStats(snap()), { last: 6, max: 120, p99: 30 })
  assert.deepEqual(loopStats(null), { last: null, max: null, p99: null })
})

test('lagTone thresholds', () => {
  assert.equal(lagTone(10), 'ok'); assert.equal(lagTone(50), 'warn'); assert.equal(lagTone(200), 'bad'); assert.equal(lagTone(null), undefined)
})

test('incidentRows counts only the window, by origin and kind', () => {
  assert.deepEqual(incidentRows(get(), NOW - 60_000), [['tetherd', 'Laço atrasado', '2']])
})

test('rendererTotals sums the summaries inside the window', () => {
  const s = (at: number, c: number) => ({ at, windowMs: 5000, visible: true, longFrames: { count: c, maxMs: 300 + c }, rafGapMaxMs: 10 * c, timerLagMaxMs: c, input: { count: 2, maxMs: 20, sumMs: 30 }, terms: [], echo: { byKind: {}, bySlot: {} } }) as never
  const t = rendererTotals([s(1, 9), s(NOW, 2), s(NOW, 3)], NOW - 1000)
  assert.deepEqual(t, { longCount: 5, longMax: 303, rafGapMax: 30, timerLagMax: 3, keys: 4, keyAvg: 15, keyMax: 20 })
})

test('topMemory: live only, heaviest first, capped', () => {
  const slots: SlotLite[] = [
    { slotId: 'a', status: 'running', memoryMB: 100 }, { slotId: 'b', status: 'ended', memoryMB: 900 },
    { slotId: 'c', status: 'running', memoryMB: 300 }, { slotId: 'd', status: 'running' }, { slotId: 'e', status: 'running', memoryMB: 200 },
  ]
  assert.deepEqual(topMemory(slots, 2).map(s => s.slotId), ['c', 'e'])
})

test('labelRows: costliest total first, both origins', () => {
  const rows = labelRows(get())
  assert.equal(rows[0]![0], 'pump'); assert.deepEqual(rows[0], ['pump', 'tetherd', '2', '400 ms', '200 ms', '300 ms'])
})

test('buildPerfModel: waiting, ready, missing daemon', () => {
  assert.equal(buildPerfModel(null, null, NOW).state, 'waiting')
  const slots: SlotLite[] = [{ slotId: 'a', name: 'Alfa', status: 'running', memoryMB: 512 }, { slotId: 'b', status: 'ended' }]
  const m = buildPerfModel(get(), slots, NOW)
  assert.equal(m.state, 'ready'); assert.equal(m.daemonMissing, false)
  assert.deepEqual(m.bands.map(b => b.id), ['summary', 'renderer', 'memory', 'labels'])
  assert.equal(m.bands[0]!.cells[0]!.value, '6,0 ms')
  assert.deepEqual(m.bands[2]!.cells.map(c => c.value), ['1 de 2', '512 MB'])
  assert.deepEqual(m.bands[2]!.table!.rows, [['Alfa', '512 MB']])
  const noDaemon = buildPerfModel(get({ daemon: null, daemonRttMs: null }), null, NOW)
  assert.equal(noDaemon.daemonMissing, true); assert.equal(noDaemon.bands[0]!.cells[0]!.value, '—')
})

test('sameModel and shouldPoll', () => {
  const a = buildPerfModel(get(), [], NOW)
  assert.equal(sameModel(null, a), false); assert.equal(sameModel(a, buildPerfModel(get(), [], NOW)), true)
  assert.equal(shouldPoll(true, false, true), true); assert.equal(shouldPoll(false, false, true), false)
  assert.equal(shouldPoll(true, true, true), false); assert.equal(shouldPoll(true, false, false), false)
})
