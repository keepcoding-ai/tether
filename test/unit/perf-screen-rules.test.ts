import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PerfGet } from '../../app/shared/api.ts'
import {
  agoText, axisOf, buildPerfModel, buildScreen, culpritText, explain, fmtMs, freezesOf, historyBands, incidentRows, labelRows, lagTone, loopStats, quietSpans, rendererTotals, sameModel, seriesOf, shouldPoll,
  topMemory, totalOf, type HistoryLite, type ScreenInput, type SlotLite, type StallLite,
} from '../../extensions/perf-screen/perf-rules.ts'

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

// ---------- the screen ----------
const MIN = 60_000
const T = new Date(2026, 11, 22, 18, 40).getTime()
const names = (id: string): string | undefined => ({ loja: 'Testes da loja' })[id]
const stall = (over: Partial<StallLite> = {}): StallLite => ({ at: T - 12 * MIN, kind: 'loop-lag', durationMs: 1400, where: 'tetherd', culprit: null, ...over })
/** An hour, one point a minute: 1 GB in all (window 512, service 256, gpu 128, main 128). */
const hist = (over: Partial<HistoryLite> = {}, hours = 1, bucketMs = MIN): HistoryLite => {
  const from = T - hours * 60 * MIN
  return {
    from, to: T, bucketMs, stalls: [], stallCount: 0,
    points: Array.from({ length: hours * 60 * MIN / bucketMs }, (_, k) => ({ t: from + k * bucketMs, mb: { window: 512, tetherd: 256, gpu: 128, main: 128 } })), ...over,
  }
}
const input = (over: Partial<ScreenInput> = {}): ScreenInput => ({ hours: 1, history: hist(), recent: hist(), slots: [], nameOf: names, kindName: k => k.toUpperCase(), now: T, ...over })

test('explain: the label in plain words, with the tab that caused it', () => {
  assert.deepEqual(explain(stall({ culprit: 'host:data', slotId: 'loja' }), names), { who: 'Serviço do tether', cause: 'Muito texto chegando dos terminais (guia “Testes da loja”)' })
  assert.deepEqual(explain(stall({ culprit: 'host:data', slotId: 'x' }), names), { who: 'Serviço do tether', cause: 'Muito texto chegando dos terminais (uma guia já fechada)' })
  assert.equal(explain(stall({ culprit: 'timer:ronda' }), names).cause, 'Conferência das rondas dos agentes')
  assert.equal(explain(stall({ where: 'main', culprit: 'log' }), names).who, 'Núcleo do app')
  assert.deepEqual(explain(stall({ where: 'window', kind: 'long-frame' }), names), { who: 'Janela', cause: 'Demorou a desenhar a tela' })
  assert.equal(explain(stall({ kind: 'key-echo', slotId: 'loja' }), names).cause, 'Uma tecla demorou a aparecer (guia “Testes da loja”)')
})

test('explain: nobody to blame is "Causa desconhecida"; a busy computer needs a high load AND a low cpu of its own', () => {
  assert.equal(explain(stall(), names).who, 'Causa desconhecida')
  assert.equal(explain(stall({ machinePct: 95, cpuMs: 40 }), names).who, 'Computador ocupado')
  assert.equal(explain(stall({ machinePct: 95, cpuMs: 40, culprit: 'host:data' }), names).who, 'Computador ocupado', 'a starved section is not the culprit')
  assert.equal(explain(stall({ machinePct: 95, cpuMs: 1300 }), names).who, 'Causa desconhecida')
  assert.equal(explain(stall({ machinePct: 30, cpuMs: 40 }), names).who, 'Causa desconhecida')
  assert.equal(explain(stall({ machinePct: 95 }), names).who, 'Causa desconhecida', 'no cpu reading, no verdict')
})

test('culpritText never shows a raw label', () => {
  for (const l of ['host:data', 'req:proc-stop:wall', 'mcp:tether:tools/call', 'exec:stat', 'algo:novo', '(other)']) assert.doesNotMatch(culpritText(l), /[:/()]/, l)
})

test('freezesOf: half a second or more, only what stopped, newest first', () => {
  const list = freezesOf([stall({ at: 1000, durationMs: 499 }), stall({ at: 10_000, durationMs: 500 }), stall({ at: 20_000, durationMs: 900 }),
    stall({ at: 30_000, kind: 'slow', culprit: 'req:stop:wall', wall: true }), stall({ at: 40_000, kind: 'slow-io', culprit: 'stat' })])
  assert.deepEqual(list.map(s => s.at), [20_000, 10_000])
})

test('freezesOf: the section and the late loop of one stop are one freeze', () => {
  const list = freezesOf([
    stall({ at: 50_000, kind: 'slow', culprit: 'host:data', durationMs: 2600, slotId: 'loja' }), stall({ at: 50_600, durationMs: 2590, machinePct: 40, cpuMs: 2500 }),
    stall({ at: 51_600, durationMs: 700 }), // the next second's own late loop
  ])
  assert.equal(list.length, 2)
  assert.deepEqual([list[1]!.durationMs, list[1]!.culprit, list[1]!.slotId, list[1]!.machinePct], [2600, 'host:data', 'loja', 40])
  const late = freezesOf([stall({ at: 9000, kind: 'key-echo', slotId: 'vitima' }), stall({ at: 9500, culprit: 'pump' })])
  assert.deepEqual([late.length, late[0]!.slotId, late[0]!.culprit], [1, undefined, 'pump'], 'the tab whose key was late is not the culprit')
})

test('freezesOf: a busy computer that stopped two processes is one freeze, the longest', () => {
  const busy = { machinePct: 99, cpuMs: 5 }
  const list = freezesOf([stall({ at: 9000, ...busy, durationMs: 700 }), stall({ at: 9400, ...busy, durationMs: 900, where: 'main' }), stall({ at: 9500, where: 'window', kind: 'long-frame' })])
  assert.deepEqual(list.map(s => [s.where, s.durationMs]), [['window', 1400], ['main', 900]])
})

test('freezesOf: measures whose time overlaps are one freeze, whatever their hour of writing', () => {
  // A requested block is written as it begins, the late loop once it is over.
  const block = freezesOf([stall({ at: 100_000, kind: 'debug-block', durationMs: 11_500 }), stall({ at: 112_000, durationMs: 11_700, culprit: 'req:debug-block' }), stall({ at: 111_600, kind: 'key-echo', durationMs: 1100 })])
  assert.deepEqual(block.map(s => [s.kind, s.durationMs]), [['debug-block', 11_700]])
  // The same kind twice over one interval.
  assert.equal(freezesOf([stall({ at: 200_000, kind: 'slow', durationMs: 5000 }), stall({ at: 203_000, kind: 'slow', durationMs: 8000 })]).length, 1)
  // The main stopped: its heartbeat says the window did, and the app's key probe was late.
  const main = freezesOf([stall({ at: 312_000, where: 'main', durationMs: 11_700 }), stall({ at: 311_500, where: 'window', kind: 'heartbeat-stall', durationMs: 11_500 }), stall({ at: 311_400, kind: 'key-echo', durationMs: 1100 })])
  assert.deepEqual(main.map(s => [s.where, s.durationMs]), [['main', 11_700]])
})

test('freezesOf: distinct stops stay apart', () => {
  // A key stuck through two stops joins one of them and does not chain them.
  assert.equal(freezesOf([stall({ at: 10_000, durationMs: 2000 }), stall({ at: 14_000, durationMs: 2000 }), stall({ at: 14_100, kind: 'key-echo', durationMs: 6000 })]).length, 2)
  // Two processes stopped at once for reasons of their own.
  assert.equal(freezesOf([stall({ at: 30_000, durationMs: 3000 }), stall({ at: 30_000, where: 'window', kind: 'long-frame', durationMs: 3000 })]).length, 2)
  // A short delay of the main does not explain a long silence of the window.
  assert.equal(freezesOf([stall({ at: 50_000, where: 'main', durationMs: 600 }), stall({ at: 51_000, where: 'window', kind: 'heartbeat-stall', durationMs: 9000 })]).length, 2)
})

test('explain: an unlabeled stop of the main says where it was and that the cause is not known', () => {
  assert.deepEqual(explain(stall({ where: 'main' }), names), { who: 'Núcleo do app', cause: 'A causa não foi identificada' })
})

test('historyBands: an hour with nothing written says so instead of 0 MB', () => {
  const h = hist()
  h.points = h.points.slice(30)
  const rows = historyBands(h, buildScreen(input({ history: h })).chart, T).memory.table!.rows
  assert.deepEqual(rows.at(-1)!.slice(1), ['—', '—', '—', '—', 'sem anotações'])
  assert.doesNotMatch(rows[0]!.join(' '), /sem anotações/)
})

test('seriesOf: a late line keeps the last reading; a long hole is a part that was closed', () => {
  const h = hist()
  h.points = h.points.filter((_, k) => k !== 10 && (k < 20 || k >= 40)).map((p, i) => (i < 5 ? { t: p.t, mb: { tetherd: 256 } } : p))
  const s = seriesOf(h)
  assert.equal(s.length, 60)
  assert.equal(totalOf(s[10]!), 1024)
  assert.equal(totalOf(s[30]!), 0)
  assert.deepEqual(quietSpans(s, MIN).map(q => [(q.from - h.from) / MIN, (q.to - h.from) / MIN, q.text]), [[0, 5, 'janela fechada'], [20, 40, 'tether fechado']])
})

test('axisOf: round steps, at most five lines, above the peak', () => {
  for (const peak of [1, 300, 1024, 1900, 2600, 9000]) {
    const a = axisOf(peak)
    assert.ok(a.top >= peak && a.top / a.step <= 4, JSON.stringify({ peak, a }))
  }
  assert.deepEqual(axisOf(2600), { top: 3072, step: 1024 })
})

test('agoText', () => { assert.deepEqual([0, 12, 60, 128].map(m => agoText(m * MIN)), ['agora mesmo', 'há 12 min', 'há 1 h', 'há 2 h 8 min']) })

test('buildScreen: the top, the parts and the freezes', () => {
  const history = hist({ stalls: [stall({ culprit: 'host:data', slotId: 'loja' }), stall({ at: T - 30 * MIN, durationMs: 600, machinePct: 99, cpuMs: 9 })], stallCount: 2 })
  history.points = history.points.map((p, k) => (k < 5 ? { t: p.t, mb: { ...p.mb, window: 256 } } : p))
  const m = buildScreen(input({ history }))
  assert.equal(m.state, 'ready')
  assert.deepEqual(m.top, {
    now: '1,0 GB', nowSub: 'há 1 h: 768 MB · pico: 1,0 GB, 17:45', who: 'Janela', whoSub: '512 MB, 50% do total',
    last: 'há 12 min, por 1,4 s', lastSub: 'Serviço do tether: muito texto chegando dos terminais (guia “Testes da loja”)',
  })
  assert.deepEqual(m.parts.map(p => [p.name, p.now, p.delta]), [['Janela', '512 MB', '+256 MB'], ['Serviço do tether', '256 MB', 'igual'], ['Placa de vídeo', '128 MB', 'igual'], ['Núcleo do app', '128 MB', 'igual']])
  assert.equal(m.freezeSub, '2 de meio segundo ou mais na última hora. Serviço do tether: 1 · Computador ocupado: 1')
  assert.deepEqual(m.freezes.map(f => [f.time, f.duration, f.who]), [['18:28', '1,4 s', 'Serviço do tether'], ['18:10', '0,6 s', 'Computador ocupado']])
})

test('buildScreen: the programs of the tabs stay out of the total, live only, with the change when the history has them', () => {
  const slots: SlotLite[] = [
    { slotId: 'a', name: 'Site', kind: 'claude', status: 'running', memoryMB: 700 }, { slotId: 'b', kind: 'shell', profileName: 'PowerShell', cwd: 'C:\\casa\\loja', status: 'running', memoryMB: 300 },
    { slotId: 'c', status: 'ended', memoryMB: 900 },
  ]
  const plain = buildScreen(input({ slots }))
  assert.equal(plain.tabSub, '1000 MB agora, fora dos 1,0 GB do tether: é o que os agentes e programas gastam.')
  assert.equal(plain.top.now, '1,0 GB')
  assert.equal(plain.tabDelta, false)
  assert.deepEqual(plain.tabs.map(t => [t.name, t.kind, t.now]), [['Site', 'CLAUDE', '700 MB'], ['loja', 'PowerShell', '300 MB']])
  const history = hist()
  history.points = history.points.map(p => ({ ...p, slots: { a: 500 } }))
  const known = buildScreen(input({ slots, history }))
  assert.equal(known.tabDelta, true)
  assert.deepEqual(known.tabs.map(t => t.delta), ['+200 MB', '—'])
})

test('buildScreen: a part whose ruler was silent at the start has no change to tell', () => {
  const history = hist()
  history.points = history.points.map((p, k) => (k < 20 ? { t: p.t, mb: { tetherd: 200 } } : p))
  assert.deepEqual(buildScreen(input({ history })).parts.map(p => p.delta), ['—', '+56 MB', '—', '—'])
})

test('buildScreen: waiting, failed, empty, and a list of stalls that was cut says so', () => {
  assert.equal(buildScreen(input({ history: null })).state, 'waiting')
  assert.equal(buildScreen(input({ history: null, failed: true })).state, 'failed')
  const empty = hist({ points: [] })
  const m = buildScreen(input({ history: empty, recent: empty }))
  assert.deepEqual([m.state, m.top.now, m.top.last, m.freezeSub], ['empty', '—', 'Nenhuma', 'Nenhuma de meio segundo ou mais na última hora.'])
  const cut = buildScreen(input({ history: hist({ stalls: [stall()], stallCount: 900 }) }))
  assert.equal(cut.freezeSub, '1 de meio segundo ou mais desde 18:28. Causa desconhecida: 1. O histórico guarda só as mais recentes.')
})

test('buildScreen: two readings inside the same minute are the same screen', () => {
  assert.equal(sameModel(buildScreen(input()), buildScreen(input({ now: T + 40_000 }))), true)
})

test('historyBands: the memory table ends in "agora"; long waits that stopped nothing are counted apart', () => {
  const h = hist({ stalls: [stall({ kind: 'slow-io', culprit: 'stat' }), stall({ kind: 'slow-io', culprit: 'readText', durationMs: 3000 }), stall()], stallCount: 3 })
  const { memory, waits } = historyBands(h, buildScreen(input({ history: h })).chart, T)
  assert.deepEqual([memory.table!.rows[0]![0], memory.table!.rows.at(-1)![0], memory.table!.rows.length], ['agora', '17:40', 7])
  assert.deepEqual(waits.table!.rows, [['Leitura no disco', '2', '3,0 s']])
})
