// The pure parts of scripts/perf-capture.ts: argument parsing, the app's pid from its memory log, and the trace, profile,
// metrics and CPU summaries on small synthetic inputs.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import {
  APP_LOG_FRESH_MS, appPidFromHome, captureStamp, cpuPerProcess, formatSummary, metricsDelta, parseArgs, pidFromAppLogLine,
  summarizeProfile, summarizeTrace, traceEventsOf, traceSummaryDecision, type Summary, type TraceEvent,
} from '../../scripts/perf-capture-lib.ts'
import { USAGE } from '../../scripts/perf-capture.ts'

describe('parseArgs', () => {
  test('defaults', () => assert.deepEqual(parseArgs([]), { mode: 'capture', port: 9229, seconds: 10 }))
  test('every flag', () => {
    assert.deepEqual(parseArgs(['--pid', '123', '--port', '9300', '--seconds', '3', '--out', 'C:/x']), { mode: 'capture', pid: 123, port: 9300, seconds: 3, out: 'C:/x' })
    assert.equal(parseArgs(['--list']).mode, 'list')
    assert.equal(parseArgs(['--close', '--pid', '9']).mode, 'close')
    assert.equal(parseArgs(['-h']).mode, 'help')
  })
  test('refusals', () => {
    assert.throws(() => parseArgs(['--pid']), /precisa de um valor/)
    assert.throws(() => parseArgs(['--pid', '--list']), /precisa de um valor/)
    assert.throws(() => parseArgs(['--seconds', '0']), /inválido/)
    assert.throws(() => parseArgs(['--seconds', '1.5']), /inválido/)
    assert.throws(() => parseArgs(['--port', '70000']), /inválido/)
    assert.throws(() => parseArgs(['--what']), /desconhecido/)
  })
  test('the usage names every flag', () => {
    for (const f of ['--pid', '--seconds', '--out', '--port', '--list', '--close', '--help']) assert.ok(USAGE.includes(f), f)
  })
})

describe('the app pid from <home>/perf/app.jsonl', () => {
  const line = (t: number, pid = 4242): string => JSON.stringify({ t, procs: [{ type: 'GPU', pid: 1, privateMB: 1, workingSetMB: 1 }, { type: 'Browser', pid, privateMB: 2, workingSetMB: 2 }], totalPrivateMB: 3 })
  test('one line', () => {
    assert.deepEqual(pidFromAppLogLine(line(1000)), { pid: 4242, t: 1000 })
    assert.equal(pidFromAppLogLine('not json'), undefined)
    assert.equal(pidFromAppLogLine(JSON.stringify({ t: 1, procs: [{ type: 'Tab', pid: 3 }] })), undefined)
    assert.equal(pidFromAppLogLine(JSON.stringify({ procs: [{ type: 'Browser', pid: 3 }] })), undefined)
  })
  test('the last line of a temp home, fresh or stale', async () => {
    const home = mkdtempSync(join(tmpdir(), 'tether-perf-capture-'))
    assert.ok('error' in await appPidFromHome(home))
    mkdirSync(join(home, 'perf'))
    const now = 10_000_000
    writeFileSync(join(home, 'perf', 'app.jsonl'), `${line(now - 120_000, 1)}\n${line(now - 60_000, 77)}\n\n`)
    assert.deepEqual(await appPidFromHome(home, now), { pid: 77 })
    const stale = await appPidFromHome(home, now + APP_LOG_FRESH_MS)
    assert.ok('error' in stale && /min/.test(stale.error))
    writeFileSync(join(home, 'perf', 'app.jsonl'), '')
    assert.ok('error' in await appPidFromHome(home, now))
    rmSync(home, { recursive: true, force: true })
  })
})

describe('summarizeTrace', () => {
  const R = 10, T = 1
  const ev = (e: Partial<TraceEvent> & { name: string; ph: string }): TraceEvent => ({ pid: R, tid: T, ...e })
  const events: TraceEvent[] = [
    ev({ name: 'thread_name', ph: 'M', args: { name: 'CrRendererMain' } }),
    ev({ name: 'thread_name', ph: 'M', tid: 2, args: { name: 'Compositor' } }),
    // A task of 10 ms with a 4 ms function call inside it, itself holding a 1 ms style pass.
    ev({ name: 'RunTask', ph: 'X', ts: 0, dur: 10_000 }),
    ev({ name: 'FunctionCall', ph: 'X', ts: 1000, dur: 4000 }),
    ev({ name: 'UpdateLayoutTree', ph: 'X', ts: 2000, dur: 1000, args: { elementCount: 5 } }),
    // A B/E pair of 2 ms, an empty style pass, and two main frames.
    ev({ name: 'Paint', ph: 'B', ts: 20_000 }), ev({ name: 'Paint', ph: 'E', ts: 22_000 }),
    ev({ name: 'UpdateLayoutTree', ph: 'X', ts: 30_000, dur: 500, args: { elementCount: 0 } }),
    ev({ name: 'BeginMainThreadFrame', ph: 'I', ts: 40_000 }), ev({ name: 'BeginMainThreadFrame', ph: 'I', ts: 50_000 }),
    // Other threads and processes are not counted.
    ev({ name: 'RunTask', ph: 'X', tid: 2, ts: 0, dur: 900_000 }),
    ev({ name: 'RunTask', ph: 'X', pid: 99, ts: 0, dur: 900_000 }),
  ]
  test('self time, rates and passes on the renderer main thread', () => {
    const s = summarizeTrace(events, R, 2)
    assert.equal(s.rendererMainTid, T)
    assert.deepEqual(s.top.map(t => [t.name, t.selfMs]), [['RunTask', 6], ['FunctionCall', 3], ['Paint', 2], ['UpdateLayoutTree', 1.5]])
    assert.equal(s.top[0]!.pct, 0.3) // 6 ms of 2 s
    assert.equal(s.busyPct, 0.6) // top-level slices: 10 + 2 + 0.5 ms of 2 s
    assert.equal(s.mainFrames, 2)
    assert.equal(s.mainFramesPerS, 1)
    assert.equal(s.updateLayoutTree, 2)
    assert.equal(s.updateLayoutTreeWithElements, 1)
    assert.equal(s.updateLayoutTreeWithElementsPerS, 0.5)
  })
  test('no main thread: zeros, finite', () => {
    const s = summarizeTrace([], R, 2)
    assert.equal(s.mainFramesPerS, 0)
    assert.deepEqual(s.top, [])
  })
  test('trace file shapes', () => {
    assert.equal(traceEventsOf('{"traceEvents":[{"name":"a","ph":"X","pid":1,"tid":1}],"metadata":{}}').length, 1)
    assert.equal(traceEventsOf('[{"name":"a","ph":"X","pid":1,"tid":1}]').length, 1)
  })
})

describe('summarizeProfile', () => {
  const cf = (functionName: string, url = '', lineNumber = -1) => ({ functionName, url, lineNumber, columnNumber: 0 })
  test('self time by function, with idle, program and GC apart', () => {
    const s = summarizeProfile({
      nodes: [
        { id: 1, callFrame: cf('(root)'), children: [2, 3, 4, 5] },
        { id: 2, callFrame: cf('(idle)') },
        { id: 3, callFrame: cf('(program)') },
        { id: 4, callFrame: cf('paint', 'file:///C:/app/dist/renderer.js', 41) },
        { id: 5, callFrame: cf('(garbage collector)') },
      ],
      startTime: 0, endTime: 10_000,
      // Each sample owns the delta to the next one, the last until endTime: idle 5 ms, paint 3 ms, program 1 ms, gc 1 ms.
      samples: [2, 4, 3, 5],
      timeDeltas: [0, 5000, 3000, 1000],
    })
    assert.equal(s.idlePct, 50)
    assert.equal(s.programPct, 10)
    assert.equal(s.gcPct, 10)
    assert.deepEqual(s.top, [{ name: 'paint', where: 'renderer.js:42', selfMs: 3, pct: 30 }])
    assert.equal(s.samples, 4)
    assert.equal(s.totalMs, 10)
  })
  test('the time before the first sample is owned by no sample: the shares are over the sampled time and add up to 100%', () => {
    const s = summarizeProfile({
      nodes: [{ id: 1, callFrame: cf('(root)') }, { id: 2, callFrame: cf('(idle)') }, { id: 3, callFrame: cf('(program)') }, { id: 4, callFrame: cf('f', 'a.js', 0) }],
      startTime: 0, endTime: 11_000,
      // The profiler starts 2 ms before its first sample; samples at 2, 7 and 10 ms own 5, 3 and 1 ms.
      samples: [2, 4, 3],
      timeDeltas: [2000, 5000, 3000],
    })
    assert.equal(s.unsampledMs, 2)
    assert.equal(s.totalMs, 9)
    assert.deepEqual([s.idlePct, s.top[0]!.pct, s.programPct], [55.6, 33.3, 11.1])
    assert.ok(Math.abs(s.idlePct + s.programPct + s.gcPct + s.top.reduce((n, f) => n + f.pct, 0) - 100) < 0.5)
  })
})

describe('metrics and CPU', () => {
  test('main-thread busy % and rates', () => {
    const d = metricsDelta({ Timestamp: 100, TaskDuration: 1, ScriptDuration: 0.5, RecalcStyleCount: 10, LayoutCount: 2 }, { Timestamp: 102, TaskDuration: 1.2, ScriptDuration: 0.6, RecalcStyleCount: 30, LayoutCount: 6 })
    assert.deepEqual(d, { seconds: 2, busyPct: 10, scriptPct: 5, recalcStylePerS: 10, layoutPerS: 2 })
    assert.equal(metricsDelta({}, {}).busyPct, 0)
  })
  test('CPU per process in % of one core', () => {
    const before = [{ pid: 1, type: 'Browser', cpu: { cumulativeCPUUsage: 10 } }, { pid: 2, type: 'Tab', cpu: { cumulativeCPUUsage: 3 } }]
    const after = [{ pid: 1, type: 'Browser', cpu: { cumulativeCPUUsage: 10.5 } }, { pid: 2, type: 'Tab', cpu: { cumulativeCPUUsage: 5 } }, { pid: 3, type: 'GPU', cpu: { percentCPUUsage: 4 } }]
    assert.deepEqual(cpuPerProcess(before, after, 10), [{ pid: 2, type: 'Tab', pct: 20 }, { pid: 3, type: 'GPU', pct: 4 }, { pid: 1, type: 'Browser', pct: 5 }].sort((a, b) => b.pct - a.pct))
  })
})

test('summary text and folder stamp', () => {
  assert.equal(captureStamp(new Date(2026, 11, 5, 9, 3, 7)), '20261205-090307')
  const s: Summary = {
    at: 'x', seconds: 3, target: { pid: 1, rendererPid: 2, webContentsId: 3, url: 'u' }, versions: { electron: '45' }, uptimeS: 120,
    window: { visible: true, minimized: false, focused: false }, display: { width: 1, height: 1, scale: 1, refreshHz: 60 },
    mainThread: { seconds: 3, busyPct: 1, scriptPct: 0.5, recalcStylePerS: 2, layoutPerS: 0 },
    mainThreadWhileProfiling: { seconds: 3, busyPct: 6, scriptPct: 0.5, recalcStylePerS: 2, layoutPerS: 0 },
    trace: { events: 1, eventsOnMain: 1, busyPct: 1, mainFrames: 0, mainFramesPerS: 0, updateLayoutTree: 0, updateLayoutTreePerS: 0, updateLayoutTreeWithElements: 0, updateLayoutTreeWithElementsPerS: 0 },
    traceTop: [{ name: 'RunTask', selfMs: 1, pct: 0.1, count: 1 }],
    profile: { totalMs: 1, unsampledMs: 0, samples: 1, idlePct: 90, programPct: 5, gcPct: 1, top: [] },
    animations: { total: 2, running: 1, hiddenRunning: [{ name: 'spin', target: 'div.x', state: 'running', hidden: true, count: 1 }] },
    observers: { ResizeObserver: 4 }, metrics: { Nodes: 10 }, cpu: [{ pid: 1, type: 'Browser', pct: 1 }],
  }
  const text = formatSummary(s)
  for (const want of ['sem instrumentos (3 s): ocupada 1%', 'Durante o perfil: ocupada 6%', 'Quadros principais 0/s (tela a 60 Hz)', 'RunTask', 'spin @ div.x', 'ResizeObserver 4', 'Browser pid 1']) assert.ok(text.includes(want), want)
  const skipped = formatSummary({ ...s, trace: undefined, traceTop: undefined, traceSkipped: 'grande demais' })
  assert.ok(skipped.includes('Trace não resumido: grande demais') && !skipped.includes('Quadros principais'))
})

test('a trace too large is not summarized, and the reason says its size and the way out', () => {
  assert.deepEqual(traceSummaryDecision(1000, 2000), { summarize: true })
  assert.deepEqual(traceSummaryDecision(2000, 2000), { summarize: true })
  const d = traceSummaryDecision(5 * 1048576, 2 * 1048576)
  assert.equal(d.summarize, false)
  assert.ok(!d.summarize && /5 MB/.test(d.reason) && /--seconds/.test(d.reason))
  assert.equal(traceSummaryDecision(299 * 1048576).summarize, true)
  assert.equal(traceSummaryDecision(301 * 1048576).summarize, false)
})
