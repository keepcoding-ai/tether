// The context service must not weigh on the tetherd loop (proposta.md §3): with 200 Claude slots, a batch of queries over and
// over and the first read of a transcript of hundreds of MB, the loop's delay is the same as the daemon's without the service.
// The reads run on the executor's `context` worker. What is asserted beyond the delay are counts, which do not wobble: no disk
// read in the loop for a query, one read per slot per event, N triggers are one read, no slice over the budget. A positive
// control (`debug-block`) proves the monitor sees a block. Times are printed; the delay is compared with a fixed tolerance.
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { after, before, test } from 'node:test'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { createSlot } from '../../src/core/store.ts'
import { BUDGET_BYTES, ContextService, type ContextReason } from '../../src/daemon/context-service.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { startDaemon, type Daemon, type FsProbeOp } from '../../src/daemon/server.ts'
import { createExecutor, type Executor } from '../../src/exec/executor.ts'
import { Recorder, removeHome, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const N = 200
const BIG = 'cx000000'
const BIG_MB = Number(process.env.CONTEXT_TIMING_BIG_MB) || 300
/** The service may add this much to the loop's p99 and max delay over the same run without it (ms). */
const P99_TOLERANCE_MS = 5
const MAX_TOLERANCE_MS = 25

process.env.TETHER_TEST_BLOCK = '1' // the daemon runs in this process: the positive control's request is allowed

function inertPlan(cwd: string): LaunchPlan {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
  return { command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], cwd, env }
}
const fakeClaude: AgentAdapter = { name: 'claude', plan: (input) => inertPlan(input.resume?.cwd ?? input.slot.cwd), sessionExists: async () => 'unknown', title: async () => undefined }

const id = (i: number): string => `cx${String(i).padStart(6, '0')}`
const meta = (i: number, cwd: string): SlotMeta => ({ v: 1, slotId: id(i), agent: 'claude', cwd, args: [], createdAt: `2026-12-01T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z` })
const boundary = (k: number): string => JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: `2026-12-06T09:${String(k % 60).padStart(2, '0')}:00.000Z`, compactMetadata: { trigger: 'auto', preTokens: 150_000 + k } }) + '\n'
const userLine = (n: number): string => JSON.stringify({ type: 'user', message: { role: 'user', content: 'x'.repeat(n) } }) + '\n'
const assistant = (k: number): string => JSON.stringify({ type: 'assistant', message: { id: `m${k}`, model: 'claude-opus-4-1', usage: { input_tokens: 5, cache_read_input_tokens: 30_000 + k, output_tokens: 9 } } }) + '\n'
const summary = (i: number, transcript: string): string => JSON.stringify({
  session_id: `sess-${i}`, transcript_path: transcript, at: new Date().toISOString(), model: { id: 'claude-opus-4-1', display_name: 'Opus' },
  context_window: { context_window_size: 200_000, used_percentage: 20, remaining_percentage: 80, current_usage: { input_tokens: 400, cache_creation_input_tokens: 1_600, cache_read_input_tokens: 38_000 } },
})

let home = ''
let bigCompactions = 0
before(() => {
  home = tempHome()
  mkdirSync(join(home, 'context'), { recursive: true })
  mkdirSync(join(home, 'transcripts'), { recursive: true })
  for (let i = 0; i < N; i++) {
    createSlot(home, meta(i, home))
    const t = join(home, 'transcripts', `${id(i)}.jsonl`)
    if (i === 0) continue
    let text = ''
    for (let k = 0; k < 20; k++) text += userLine(800) + assistant(k) + (k === 10 ? boundary(k) : '')
    writeFileSync(t, text)
    writeFileSync(join(home, 'context', `${id(i)}.json`), summary(i, t))
  }
  // The large one: BIG_MB of 4 KB lines, a compaction every 4 MB.
  const t = join(home, 'transcripts', `${BIG}.jsonl`)
  let block = ''
  while (block.length < 4 * 1024 * 1024) block += userLine(4_000) + assistant(block.length)
  writeFileSync(t, '')
  for (let mb = 0; mb < BIG_MB; mb += 4) { appendFileSync(t, block + boundary(mb)); bigCompactions++ }
  writeFileSync(join(home, 'context', `${BIG}.json`), summary(0, t))
})

const execs: Executor[] = []
after(async () => {
  for (const e of execs) await e.close().catch(() => {})
  if (home) await removeHome(home)
})

const st = (slotId: string, busy: boolean): SlotState => ({ slotId, kind: 'claude', cwd: home, status: 'exited', ...(busy ? { turn: 'busy' } : {}) } as SlotState)
const endTurn = (svc: { noteState(s: SlotState): void }, slotId: string): void => { svc.noteState(st(slotId, true)); svc.noteState(st(slotId, false)) }
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** The daemon without the service: the same calls land on a service that does nothing. */
class NoService extends ContextService {
  constructor() { super({ exec: { run: () => Promise.reject(new Error('no service')) }, home: '' }) }
  override noteState(): void {}
  override noteSlot(): void {}
}

interface Run { daemon: Daemon; svc: ContextService; exec: Executor; rec: Recorder; ops: FsProbeOp[]; reads: { slotId: string; reason: ContextReason; bytes: number; done: boolean }[] }

async function boot(withService: boolean, staleMs?: number): Promise<Run> {
  const exec = createExecutor({ mode: 'worker' })
  execs.push(exec)
  const reads: Run['reads'] = []
  const svc = withService ? new ContextService({ exec, home, onRead: (e) => reads.push(e), ...(staleMs ? { staleMs } : {}) }) : new NoService()
  const ops: FsProbeOp[] = []
  const daemon = await startDaemon({ home, pipe: uniquePipe(home), readyFallbackMs: 60_000, minAgentAgeMs: 0, memoryIntervalMs: 0, adapters: { claude: fakeClaude }, executor: exec, context: svc, fsProbe: (op) => { ops.push(op) } })
  const rec = await Recorder.connect(daemon.pipe)
  await sleep(300) // the boot's own work settles before anything is measured
  return { daemon, svc, exec, rec, ops, reads }
}

async function shut(r: Run): Promise<void> {
  r.rec.close()
  await r.daemon.close()
  r.svc.dispose()
  await r.exec.close()
}

interface Measure { ms: number; p50: number; p99: number; max: number; queries: number; pipeLists: number }
const ms = (h: ReturnType<typeof monitorEventLoopDelay>, p?: number): number => Math.round(((p === undefined ? h.max : h.percentile(p)) / 1e6) * 10) / 10

/**
 * The workload, the same with and without the service: the end of a turn in every slot (what the hooks bring) or, with `cold`,
 * a first batch on the pipe that finds no data at all (a tetherd just restarted); then a batch query and a few direct ones every
 * 5 ms, a `list` on the pipe every 25 ms. Runs until `until()` and at least `minMs`.
 */
async function workload(r: Run, until: () => boolean, minMs: number, block?: number, kick: 'events' | 'cold' = 'events'): Promise<Measure> {
  const lag = monitorEventLoopDelay({ resolution: 1 })
  lag.enable()
  const t0 = performance.now()
  if (kick === 'events') for (let i = 0; i < N; i++) endTurn(r.svc, id(i))
  else await r.rec.client.request({ t: 'context', all: true }) // after a restart: the first batch finds every slot without data
  let queries = 0
  let pipeLists = 0
  let tick = 0
  let blocked = false
  while (performance.now() - t0 < minMs || !until()) {
    if (performance.now() - t0 > 120_000) throw new Error('workload did not end in 120 s')
    for (let k = 0; k < 5; k++) { r.svc.list(); r.svc.get(id((tick * 7 + k) % N)); queries += 2 }
    if (tick % 5 === 0) { await r.rec.client.request({ t: 'list' }); pipeLists++ }
    if (block && !blocked && performance.now() - t0 > minMs / 2) { blocked = true; await r.rec.client.request({ t: 'debug-block', ms: block }) }
    tick++
    await sleep(5)
  }
  lag.disable()
  return { ms: Math.round(performance.now() - t0), p50: ms(lag, 50), p99: ms(lag, 99), max: ms(lag), queries, pipeLists }
}

const fmt = (m: Measure): string => `${m.ms} ms, lag p50 ${m.p50} / p99 ${m.p99} / max ${m.max} ms, ${m.queries} queries, ${m.pipeLists} pipe lists`

test(`200 slots, batch queries and the first read of a ${BIG_MB} MB transcript: the loop's delay is the daemon's without the service (retried: parallel test files share the CPU)`, async () => {
  const results: string[] = []
  for (let attempt = 0; attempt < 3; attempt++) {
    const w = await boot(true)
    const big = (): boolean => w.reads.some((e) => e.slotId === BIG && e.done)
    const smallDone = (): boolean => new Set(w.reads.filter((e) => e.done).map((e) => e.slotId)).size >= N
    const withSvc = await workload(w, () => big() && smallDone(), 2_000)
    const slices = w.reads.length
    const bigSlices = w.reads.filter((e) => e.slotId === BIG).length
    const gauge = w.svc.get(BIG)!
    await shut(w)
    assert.equal(gauge.compactions?.count, bigCompactions, 'the large transcript was read to the end')
    const b = await boot(false)
    const without = await workload(b, () => true, withSvc.ms)
    await shut(b)
    const line = `attempt ${attempt + 1}: with service ${fmt(withSvc)} (${slices} slices, ${bigSlices} of the large file); without ${fmt(without)}`
    console.log(line)
    results.push(line)
    if (withSvc.p99 <= without.p99 + P99_TOLERANCE_MS && withSvc.max <= without.max + MAX_TOLERANCE_MS) return
  }
  assert.fail(`the service weighed on the loop in every attempt: ${results.join('; ')}`)
})

test(`after a restart, the first batch of ${N} cold slots: the loop's delay is the daemon's without the service (retried)`, async () => {
  const results: string[] = []
  for (let attempt = 0; attempt < 3; attempt++) {
    const w = await boot(true, 600_000)
    const allDone = (): boolean => new Set(w.reads.filter((e) => e.done).map((e) => e.slotId)).size >= N
    const withSvc = await workload(w, allDone, 2_000, undefined, 'cold')
    const slices = w.reads.length
    await shut(w)
    const b = await boot(false)
    const without = await workload(b, () => true, withSvc.ms, undefined, 'cold')
    await shut(b)
    const line = `attempt ${attempt + 1}: cold batch with service ${fmt(withSvc)} (${slices} slices); without ${fmt(without)}`
    console.log(line)
    results.push(line)
    if (withSvc.p99 <= without.p99 + P99_TOLERANCE_MS && withSvc.max <= without.max + MAX_TOLERANCE_MS) return
  }
  assert.fail(`the cold batch weighed on the loop in every attempt: ${results.join('; ')}`)
})

test(`the batch over the pipe with ${N} slots: cold answers unknown at once and queues one read per slot; after the drain it has the numbers; hot reads nothing; since and pages`, async () => {
  const r = await boot(true, 600_000)
  const batch = async (extra: { since?: number; limit?: number; cursor?: string } = {}) => (await r.rec.client.request({ t: 'context', all: true, ...extra })).contexts!
  const doneSlots = (): number => new Set(r.reads.filter((e) => e.done).map((e) => e.slotId)).size
  try {
    await sleep(200)
    assert.equal(r.reads.length, 0, 'after the boot the slots are only references: no read')

    // Cold: every slot comes back unknown at once; each is queued once, however many batches arrive during the drain.
    const t0 = performance.now()
    const cold = await batch()
    const coldMs = performance.now() - t0
    assert.equal(cold.items.length, N)
    assert.equal(cold.items.filter((g) => g.freshness === 'unknown').length, N, 'nothing read yet: all unknown')
    assert.equal(cold.next, undefined)
    const queued = r.svc.stats().queued + (r.reads.length > 0 ? 1 : 0)
    assert.ok(queued <= N, `at most one read queued per slot (${queued})`)
    for (let k = 0; k < 5; k++) await batch()
    await waitUntil(() => doneSlots() >= N, 120_000, 'the cold reads drained')
    await sleep(100)
    const per = new Map<string, number>()
    for (const e of r.reads) if (e.done) per.set(e.slotId, (per.get(e.slotId) ?? 0) + 1)
    for (let i = 0; i < N; i++) assert.equal(per.get(id(i)), 1, `slot ${id(i)}: one read for the cold batch`)
    assert.ok(r.reads.every((e) => e.reason === 'cold'), 'every read was a cold one')

    // Hot: the numbers are there; no slice, nothing queued, no disk read by the daemon.
    const slices0 = r.reads.length
    const ops0 = r.ops.length
    const t1 = performance.now()
    const hot = await batch()
    for (let k = 0; k < 49; k++) await batch()
    const hotMs = (performance.now() - t1) / 50
    assert.equal(hot.items.length, N)
    assert.equal(hot.items.filter((g) => g.freshness === 'unknown').length, 0, 'the second batch has every number')
    assert.ok(hot.items.every((g) => typeof g.usedPercent === 'number'))
    await sleep(100)
    assert.equal(r.reads.length, slices0, 'a hot batch queues no read')
    assert.equal(r.svc.stats().queued, 0)
    assert.equal(r.ops.length, ops0, 'no disk read by the daemon for a batch')

    // since: only what changed. A read that finds the same numbers keeps the rev, so the three turns write new usage first.
    assert.deepEqual((await batch({ since: hot.rev })).items, [])
    for (const i of [7, 42, 199]) {
      const s = JSON.parse(readFileSync(join(home, 'context', `${id(i)}.json`), 'utf8')) as { context_window: { current_usage: { input_tokens: number } } }
      s.context_window.current_usage.input_tokens += 1_000
      writeFileSync(join(home, 'context', `${id(i)}.json`), JSON.stringify(s))
      endTurn(r.svc, id(i))
    }
    await waitUntil(() => r.reads.length >= slices0 + 3, 10_000, 'three ends of turn read')
    await sleep(50)
    const changed = await batch({ since: hot.rev })
    assert.deepEqual(changed.items.map((g) => g.slotId), [id(7), id(42), id(199)])
    assert.ok(changed.rev > hot.rev)
    assert.deepEqual((await batch({ since: changed.rev })).items, [])

    // Pages of 7: every slot once, in order, and the last page says it is the last.
    const seen: string[] = []
    let cursor: string | undefined
    let pages = 0
    for (;;) {
      const p = await batch({ limit: 7, ...(cursor ? { cursor } : {}) })
      pages++
      seen.push(...p.items.map((g) => g.slotId))
      if (!p.next) break
      cursor = p.next
    }
    assert.equal(pages, Math.ceil(N / 7))
    assert.deepEqual(seen, Array.from({ length: N }, (_, i) => id(i)))
    console.log(`batch of ${N}: cold ${coldMs.toFixed(1)} ms (all unknown, ${slices0} slices to drain), hot ${hotMs.toFixed(2)} ms per batch, 0 slices, 0 daemon disk reads; ${pages} pages of 7`)
  } finally {
    await shut(r)
  }
})

test('counts: zero work at rest, one read per slot per event, N triggers are one read, no slice over the budget, a hot batch reads nothing', async () => {
  const r = await boot(true, 600_000)
  try {
    await sleep(200)
    assert.equal(r.reads.length, 0, 'at rest (200 slots booted): no read')
    for (let i = 0; i < N; i++) endTurn(r.svc, id(i))
    await waitUntil(() => new Set(r.reads.filter((e) => e.done).map((e) => e.slotId)).size >= N, 120_000, 'every slot read')
    await sleep(100)
    const per = new Map<string, { slices: number; done: number }>()
    for (const e of r.reads) { const c = per.get(e.slotId) ?? { slices: 0, done: 0 }; c.slices++; if (e.done) c.done++; per.set(e.slotId, c) }
    for (let i = 1; i < N; i++) assert.deepEqual(per.get(id(i)), { slices: 1, done: 1 }, `slot ${id(i)}: one read for one event`)
    assert.equal(per.get(BIG)!.done, 1, 'the large file: one read')
    assert.ok(per.get(BIG)!.slices >= Math.floor(BIG_MB / 4), `the large file in slices (${per.get(BIG)!.slices})`)
    const maxSlice = Math.max(...r.reads.map((e) => e.bytes))
    assert.ok(maxSlice <= BUDGET_BYTES, `largest slice ${maxSlice} <= ${BUDGET_BYTES}`)
    assert.equal(r.svc.stats().maxSliceBytes, maxSlice)

    // A hot batch: no slice, no disk read by the daemon in the loop.
    const slices0 = r.reads.length
    const ops0 = r.ops.length
    const t0 = performance.now()
    for (let k = 0; k < 1_000; k++) { assert.equal(r.svc.list().items.length, N); r.svc.get(id(k % N)) }
    const queryMs = performance.now() - t0
    await sleep(100)
    assert.equal(r.reads.length, slices0, 'a hot batch queues no read')
    assert.equal(r.ops.length, ops0, 'no disk read by the daemon for a query')
    console.log(`1000 batch queries of ${N} + 1000 direct: ${queryMs.toFixed(1)} ms in the loop, 0 slices, 0 daemon disk reads`)

    // N triggers in one step: one read.
    for (let k = 0; k < 10; k++) endTurn(r.svc, id(3))
    await waitUntil(() => r.reads.length > slices0, 5_000, 'the coalesced read')
    await sleep(1_300) // past the floor: nothing else comes
    assert.equal(r.reads.length - slices0, 1, '10 ends of turn in one step = 1 read')
  } finally {
    await shut(r)
  }
})

test('the wiring: the daemon tells the service a launch, which reads the slot', async () => {
  const r = await boot(true)
  try {
    const slotId = id(5)
    await r.rec.client.request({ t: 'start', slotId })
    await waitUntil(() => r.reads.some((e) => e.slotId === slotId && e.done), 10_000, 'the launch read the slot')
    assert.equal(r.svc.get(slotId)?.usedTokens, 40_000)
    assert.equal(r.svc.get(slotId)?.compactions?.count, 1)
  } finally {
    await shut(r)
  }
})

test('positive control: the same measure sees a 200 ms block of the loop (debug-block)', async () => {
  const r = await boot(false)
  try {
    const m = await workload(r, () => true, 1_000, 200)
    console.log(`with debug-block 200 ms: ${fmt(m)}`)
    assert.ok(m.max >= 150, `the monitor saw the block (max ${m.max} ms)`)
  } finally {
    await shut(r)
  }
})
