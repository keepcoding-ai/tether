import assert from 'node:assert/strict'
import { test } from 'node:test'
import { termBacklog } from '../../app/renderer/perf-collector.ts'
import {
  EchoTracker, FrameSampler, Heartbeat, isRendererReport, Ring, RendererPerfStore, WindowStats, priorityName, ECHO_TTL_MS, INCIDENT_RING_CAP,
  RAF_STALL_INCIDENT_MS, type RendererReport,
} from '../../app/shared/perf-renderer.ts'
import { probeResult } from '../../app/shared/probe-app.ts'

const wall = () => 1000

test('WindowStats: a frame over 200 ms is an incident and a long frame; small gaps only move the max', () => {
  const s = new WindowStats(0, wall)
  s.frameGap(16); s.frameGap(120)
  assert.equal(s.incidents.length, 0)
  s.frameGap(450)
  assert.deepEqual(s.incidents.map(i => [i.kind, i.ms]), [['long-frame', 450]])
  const out = s.flush(5000, true, new EchoTracker())
  assert.equal(out?.longFrames.count, 1)
  assert.equal(out?.rafGapMaxMs, 450)
})

test('WindowStats: timer lag, long task and rAF stall become incidents', () => {
  const s = new WindowStats(0, wall)
  s.timerLag(50); s.timerLag(2900); s.longTask(3000); s.longTask(80); s.rafStalled(1400); s.webglLost('a')
  assert.deepEqual(s.incidents.map(i => i.kind), ['timer-lag', 'long-task', 'raf-stalled', 'webgl-lost'])
})

test('WindowStats.timerLag: a system pause (no work measured) is not a window stall', () => {
  const s = new WindowStats(0, wall)
  s.timerLag(11_000)
  assert.equal(s.incidents.length, 0)
  assert.equal(s.flush(12_000, true, new EchoTracker()), undefined)
})

test('WindowStats: a real 5 s busy loop stays recorded through the long task', () => {
  const s = new WindowStats(0, wall)
  s.timerLag(5000); s.longTask(5000, 'long-frame')
  assert.deepEqual(s.incidents.map(i => [i.kind, i.ms]), [['long-frame', 5000]])
  assert.equal(s.flush(6000, true, new EchoTracker())?.longFrames.maxMs, 5000)
})

test('WindowStats.flush: quiet window sends nothing; typing, backlog or a gap makes it notable; counters reset', () => {
  const echo = new EchoTracker()
  const s = new WindowStats(0, wall)
  s.frameGap(16); s.timerLag(3)
  assert.equal(s.flush(5000, true, echo), undefined)
  s.keyPainted(12); s.keyPainted(30)
  const typed = s.flush(10000, true, echo)
  assert.deepEqual(typed?.input, { count: 2, maxMs: 30, sumMs: 42 })
  assert.equal(s.flush(15000, true, echo), undefined)
  s.term({ slotId: 'x', kind: 'shell', renderer: 'webgl', pendingMax: 4096, sinceRenderMax: 20, webglLost: false })
  s.term({ slotId: 'x', kind: 'shell', renderer: 'webgl', pendingMax: 100, sinceRenderMax: 900, webglLost: false })
  s.term({ slotId: 'y', kind: 'agent', renderer: 'webgl', pendingMax: 0, sinceRenderMax: 20, webglLost: false })
  const t = s.flush(20000, true, echo)
  assert.deepEqual(t?.terms.map(x => [x.slotId, x.pendingMax, x.sinceRenderMax]), [['x', 4096, 900]])
})

test('WindowStats.flush: new echo samples make a window notable', () => {
  const echo = new EchoTracker(); const s = new WindowStats(0, wall)
  echo.key('a', 'shell', 0); echo.data('a', 10)
  assert.ok(s.flush(5000, true, echo))
  assert.equal(s.flush(10000, true, echo), undefined)
})

test('EchoTracker: first key of a burst waits; aggregates by kind and slot; stale keys never claim output', () => {
  const e = new EchoTracker()
  e.key('a', 'shell', 100); e.key('a', 'shell', 105)
  assert.equal(e.data('a', 112), 12)
  assert.equal(e.data('a', 113), undefined)
  e.key('b', 'agent', 0)
  assert.equal(e.data('b', ECHO_TTL_MS + 1), undefined)
  e.key('b', 'agent', 1000); assert.equal(e.data('b', 1300), 300)
  const sum = e.summary()
  assert.equal(sum.byKind.shell.count, 1)
  assert.equal(sum.byKind.shell.buckets[1], 1) // 12 ms: [8,16)
  assert.equal(sum.byKind.agent.maxMs, 300)
  assert.equal(sum.byKind.agent.buckets.at(-1), 1)
  assert.equal(sum.bySlot.b?.kind, 'agent')
})

test('EchoTracker: the per-slot table is bounded', () => {
  const e = new EchoTracker()
  for (let i = 0; i < 500; i++) { e.key('s' + i, 'shell', 0); e.data('s' + i, 5) }
  assert.ok(Object.keys(e.summary().bySlot).length <= 64)
})

test('Ring: never exceeds its cap, oldest dropped', () => {
  const r = new Ring<number>(3)
  for (let i = 0; i < 10; i++) r.push(i)
  assert.deepEqual(r.toArray(), [7, 8, 9])
})

test('RendererPerfStore: incident ring is capped; priority samples count the demotions', () => {
  const st = new RendererPerfStore()
  for (let i = 0; i < INCIDENT_RING_CAP + 20; i++) st.report({ t: 'incident', incident: { at: i, kind: 'long-frame', ms: 300 } })
  assert.equal(st.incidents.size, INCIDENT_RING_CAP)
  st.samplePriority(1, -7); st.samplePriority(2, 0); st.samplePriority(3, 10)
  const v = st.view(123, 10, 4)
  assert.equal(v.prioritySamples, 3)
  assert.equal(v.priorityBelowRaised, 2)
  assert.equal(v.priority?.name, 'BELOW_NORMAL')
  assert.equal(v.pid, 123)
})

test('priorityName maps the os.getPriority classes', () => {
  assert.deepEqual([-7, 0, 10, 19, null].map(priorityName), ['ABOVE_NORMAL', 'NORMAL', 'BELOW_NORMAL', 'IDLE', 'unknown'])
})

test('Heartbeat: round trip, missed ping and one stall per ping', () => {
  const h = new Heartbeat()
  const a = h.ping(0)
  assert.equal(h.pong(a, 7), 7)
  const b = h.ping(2000)
  assert.equal(h.check(2500), undefined)
  assert.equal(h.check(3200), 1200)
  assert.equal(h.check(3300), undefined)
  h.ping(4000) // b never answered
  assert.equal(h.pong(b, 4001), undefined)
  const v = h.view()
  assert.equal(v.count, 1); assert.equal(v.missed, 1); assert.equal(v.lastMs, 7)
})

test('isRendererReport accepts a real summary and incident, refuses garbage', () => {
  const s = new WindowStats(0, wall); s.keyPainted(5)
  const summary = s.flush(5000, true, new EchoTracker())!
  assert.ok(isRendererReport({ t: 'summary', summary } satisfies RendererReport))
  assert.ok(isRendererReport({ t: 'incident', incident: { at: 1, kind: 'long-task', ms: 3000 } }))
  assert.ok(!isRendererReport({ t: 'incident', incident: { at: 1, kind: 'nope', ms: 3 } }))
  assert.ok(!isRendererReport({ t: 'summary', summary: { ...summary, terms: new Array(100).fill({}) } }))
  assert.ok(!isRendererReport(null)); assert.ok(!isRendererReport({ t: 'x' }))
})

/** A FrameSampler on a fake clock and a fake frame queue: `requests` counts the asks, `queued` is a frame owed. */
function sampled(visible = true) {
  const stats = new WindowStats(0, wall)
  const q = { requests: 0, queued: false }
  const sampler = new FrameSampler(stats, () => { q.requests++; q.queued = true }, 0, visible)
  const serve = (now: number, vis = true): number[] => { assert.ok(q.queued, 'no frame was asked'); q.queued = false; return sampler.frame(now, vis) }
  return { stats, q, sampler, serve }
}

test('FrameSampler: at rest, frames served at once, at most one request per second and nothing notable', () => {
  const { stats, q, sampler, serve } = sampled()
  for (let t = 100; t <= 10_000; t += 100) { sampler.tick(t, true); if (q.queued) serve(t + 4) }
  assert.ok(q.requests >= 9 && q.requests <= 10, `requests: ${q.requests}`)
  assert.equal(stats.incidents.length, 0)
  assert.equal(stats.flush(10_000, true, new EchoTracker()), undefined)
})

test('FrameSampler: a key asks one frame at once, a second key does not ask again, both settle on that frame', () => {
  const { stats, q, sampler, serve } = sampled()
  sampler.key(200, 201, true)
  assert.equal(q.requests, 1)
  sampler.key(205, 206, true)
  assert.equal(q.requests, 1)
  assert.deepEqual(serve(212), [200, 205])
  for (const t of [200, 205]) stats.keyPainted(214 - t) // the collector settles them after the MessageChannel hop
  assert.deepEqual(stats.flush(5000, true, new EchoTracker())?.input, { count: 2, maxMs: 14, sumMs: 23 })
  sampler.key(300, 300, true)
  assert.equal(q.requests, 2)
})

test('FrameSampler: the wait to serve an asked frame feeds rafGapMaxMs; past 200 ms it is a long-frame incident', () => {
  const { stats, sampler, serve } = sampled()
  sampler.tick(1000, true); serve(1008)
  assert.equal(stats.incidents.length, 0)
  stats.keyPainted(5) // makes the window notable so the summary shows the max
  assert.equal(stats.flush(5000, true, new EchoTracker())?.rafGapMaxMs, 8)
  sampler.tick(6000, true); serve(6250)
  assert.deepEqual(stats.incidents.map(i => [i.kind, i.ms]), [['long-frame', 250]])
  const out = stats.flush(10_000, true, new EchoTracker())
  assert.equal(out?.rafGapMaxMs, 250)
  assert.equal(out?.longFrames.count, 1)
})

test('FrameSampler: a request unserved past the stall limit is one raf-stalled; the frame resets it; a later stall reports again', () => {
  const { stats, q, sampler, serve } = sampled()
  sampler.tick(1000, true)
  for (let t = 1100; t <= 1000 + RAF_STALL_INCIDENT_MS; t += 100) sampler.tick(t, true)
  assert.equal(stats.incidents.length, 0)
  for (let t = 1000 + RAF_STALL_INCIDENT_MS + 100; t <= 4000; t += 100) sampler.tick(t, true)
  assert.deepEqual(stats.incidents.map(i => [i.kind, i.ms]), [['raf-stalled', RAF_STALL_INCIDENT_MS + 100]])
  serve(4050)
  assert.equal(sampler.pending, false)
  assert.deepEqual(stats.incidents.map(i => i.kind), ['raf-stalled', 'long-frame']) // the 3050 ms wait itself
  stats.incidents.splice(0)
  for (let t = 5100; t <= 8000; t += 100) sampler.tick(t, true)
  assert.equal(q.requests, 2)
  assert.deepEqual(stats.incidents.map(i => i.kind), ['raf-stalled'])
})

test('FrameSampler: hidden time asks nothing and counts for neither stall nor gap', () => {
  const { stats, q, sampler, serve } = sampled(false)
  for (let t = 100; t <= 5000; t += 100) sampler.tick(t, false)
  assert.equal(q.requests, 0)
  // a request pending across a hidden period: the wait restarts when the document turns visible
  sampler.visibility(5000, true)
  sampler.key(5010, 5010, true)
  sampler.visibility(5020, false)
  for (let t = 5100; t <= 9000; t += 100) sampler.tick(t, false)
  sampler.visibility(9000, true)
  sampler.tick(9100, true)
  serve(9130)
  assert.equal(stats.incidents.length, 0)
  assert.equal(stats.flush(10_000, true, new EchoTracker())?.rafGapMaxMs, 130)
  // unserved across a hidden period: the stall counts visible time only
  sampler.key(11_000, 11_000, true); sampler.visibility(11_001, false)
  for (let t = 11_100; t <= 15_000; t += 100) sampler.tick(t, false)
  sampler.visibility(15_000, true)
  for (let t = 15_100; t <= 15_000 + RAF_STALL_INCIDENT_MS; t += 100) sampler.tick(t, true)
  assert.equal(stats.incidents.length, 0)
  sampler.tick(15_100 + RAF_STALL_INCIDENT_MS, true)
  assert.deepEqual(stats.incidents.map(i => [i.kind, i.ms]), [['raf-stalled', RAF_STALL_INCIDENT_MS + 100]])
  // a frame served while hidden feeds no gap
  sampler.visibility(16_200, false)
  serve(16_300, false)
  assert.equal(stats.incidents.length, 1)
  assert.equal(stats.flush(20_000, false, new EchoTracker()), undefined) // no gap, no long frame: nothing notable
  assert.equal(q.requests, 2)
})

test('termBacklog reads xterm internals defensively', () => {
  assert.equal(termBacklog({ _core: { _writeBuffer: { _pendingData: 321 } } } as never), 321)
  assert.equal(termBacklog({} as never), 0)
  assert.equal(termBacklog({ get _core(): never { throw new Error('x') } } as never), 0)
})

test('probeResult: agentMs is the daemon-write to daemon-out time when the probe crossed tetherd', () => {
  assert.equal(probeResult('s', { seq: 1, t: [0, 1, 2, 10, 14, 15, 16] }).agentMs, 4)
  assert.equal(probeResult('s', { seq: 1, t: [0, 1] }).agentMs, undefined)
})
