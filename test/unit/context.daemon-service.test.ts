// The tetherd context service (src/daemon/context-service.ts) with a fake lane: what triggers a read, coalescence, the floor,
// slices interleaved at the tail, priorities, queries that never wait, and the ceiling. The lane's real read is in
// context.gauge.test.ts; the loop's delay with a real worker is in context.service.timing.test.ts.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { ContextCursor, ContextReadReply } from '../../src/context/gauge.ts'
import { ContextService, type ContextServiceOptions } from '../../src/daemon/context-service.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

interface Call { slotId: string; cursor: ContextCursor | null; resolve: (r: ContextReadReply) => void; reject: (e: Error) => void }

/** A lane that answers when the test says (or at once, with `auto`), `slices` slices per read. */
class FakeLane {
  calls: Call[] = []
  auto = false
  slices: Record<string, number> = {}
  run(_op: 'contextRead', args: [string, string, string, ContextCursor | null, number]): Promise<ContextReadReply> {
    const [, slotId, , cursor] = args
    return new Promise((resolve, reject) => {
      const call = { slotId, cursor, resolve, reject }
      this.calls.push(call)
      if (this.auto) queueMicrotask(() => this.answer(call))
    })
  }
  answer(call = this.calls[this.calls.length - 1]!): void {
    const n = (call.cursor?.offset ?? 0) + 1
    call.resolve({
      gauge: { slotId: call.slotId, engine: 'claude', usedTokens: n * 1000, windowTokens: 200_000, usedPercent: n / 2, freshness: 'last-response', source: 'statusline', rev: 0 },
      cursor: { engine: 'claude', offset: n, compactions: { count: 0 } },
      done: n >= (this.slices[call.slotId] ?? 1),
      bytes: 100,
    })
  }
  of(slotId: string): Call[] { return this.calls.filter((c) => c.slotId === slotId) }
}

const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)) }
const st = (slotId: string, extra: Partial<SlotState> = {}): SlotState => ({ slotId, kind: 'claude', cwd: '.', status: 'running', ...extra } as SlotState)
const make = (o: Partial<ContextServiceOptions> = {}): { lane: FakeLane; svc: ContextService } => {
  const lane = new FakeLane()
  return { lane, svc: new ContextService({ exec: lane, home: 'h', minIntervalMs: 0, ...o }) }
}
/** A slot known to the service, idle, never read. */
const known = (svc: ContextService, id: string): void => svc.noteState(st(id))
const endTurn = (svc: ContextService, id: string): void => { svc.noteState(st(id, { turn: 'busy' })); svc.noteState(st(id)) }

describe('context service', () => {
  test('a slot seen for the first time costs nothing; the end of a turn reads it once and publishes with a rev', async () => {
    const { lane, svc } = make()
    lane.auto = true
    for (let i = 0; i < 50; i++) known(svc, `s${i}`)
    await flush()
    assert.equal(lane.calls.length, 0, 'at rest: no read')
    svc.noteState(st('s1', { turn: 'busy' }))
    await flush()
    assert.equal(lane.calls.length, 0, 'a turn starting reads nothing')
    svc.noteState(st('s1'))
    await flush()
    assert.equal(lane.of('s1').length, 1)
    const g = svc.get('s1')!
    assert.equal(g.usedTokens, 1000)
    assert.equal(g.rev, 1)
    assert.ok(g.readAt)
    assert.equal(svc.stats().queued, 0)
  })

  test('shells and unknown engines are not tracked; a session change and a launch also trigger', async () => {
    const { lane, svc } = make()
    lane.auto = true
    svc.noteState(st('sh', { kind: 'shell' }))
    assert.equal(svc.get('sh'), undefined)
    known(svc, 'c')
    svc.noteState(st('c', { binding: { sessionId: 'x' } as SlotState['binding'] }))
    await flush()
    assert.equal(lane.of('c').length, 1)
    svc.noteSlot('spawned', st('d'))
    await flush()
    assert.equal(lane.of('d').length, 1)
  })

  test('N triggers in one step are one read; a trigger during a read is one more read after it, never two at once', async () => {
    const { lane, svc } = make()
    known(svc, 'a')
    for (let i = 0; i < 10; i++) endTurn(svc, 'a')
    await flush()
    assert.equal(lane.of('a').length, 1)
    for (let i = 0; i < 10; i++) endTurn(svc, 'a')
    await flush()
    assert.equal(lane.of('a').length, 1, 'still running: nothing else sent')
    lane.answer()
    await flush()
    assert.equal(lane.of('a').length, 2, 'one more read for all the triggers that came meanwhile')
    lane.answer()
    await flush()
    assert.equal(lane.of('a').length, 2)
    assert.ok(svc.stats().coalesced >= 19)
  })

  test('the floor: a slot is not read twice within minIntervalMs, and one service timer waits for it', async () => {
    const { lane, svc } = make({ minIntervalMs: 80 })
    lane.auto = true
    known(svc, 'a')
    endTurn(svc, 'a')
    await flush()
    endTurn(svc, 'a')
    await flush()
    assert.equal(lane.of('a').length, 1, 'under the floor')
    await new Promise((r) => setTimeout(r, 120))
    assert.equal(lane.of('a').length, 2, 'read once the floor passed')
  })

  test('a large file goes in slices back at the tail: other slots are read between them; the gauge is published only when done', async () => {
    const { lane, svc } = make()
    lane.slices = { big: 3 }
    for (const id of ['big', 'b', 'c']) known(svc, id)
    endTurn(svc, 'big'); endTurn(svc, 'b'); endTurn(svc, 'c')
    const order: string[] = []
    const published: number[] = []
    for (let i = 0; i < 20; i++) {
      await flush()
      const call = lane.calls[order.length]
      if (!call) break
      order.push(call.slotId)
      lane.answer(call)
      await flush()
      published.push(svc.stats().reads)
    }
    await flush()
    assert.deepEqual(order.slice(0, 4), ['big', 'b', 'c', 'big'])
    assert.equal(order.filter((x) => x === 'big').length, 3)
    assert.deepEqual(published, [0, 1, 2, 2, 3], 'big publishes once, after its third slice (no partial number)')
    assert.equal(svc.get('big')!.freshness, 'last-response')
    assert.equal(svc.get('big')!.usedTokens, 3000)
  })

  test('a direct query passes an event, an event passes a cold batch', async () => {
    const { lane, svc } = make()
    for (const id of ['hold', 'cold', 'ev', 'q']) known(svc, id)
    endTurn(svc, 'hold') // occupies the lane
    await flush()
    svc.list({ slots: ['cold'] })
    endTurn(svc, 'ev')
    svc.get('q')
    lane.answer()
    await flush(); lane.answer()
    await flush(); lane.answer()
    await flush(); lane.answer()
    await flush()
    assert.deepEqual(lane.calls.map((c) => c.slotId), ['hold', 'q', 'ev', 'cold'])
  })

  test('queries answer from memory at once: fresh data asks nothing, stale data asks one refresh, a hot batch asks nothing', async () => {
    let now = 1_000_000
    const { lane, svc } = make({ now: () => now })
    lane.auto = true
    for (let i = 0; i < 200; i++) known(svc, `s${i}`)
    svc.list()
    await flush()
    assert.equal(lane.calls.length, 200, 'a cold batch queues each slot once')
    const before = lane.calls.length
    for (let k = 0; k < 50; k++) assert.equal(svc.list().items.length, 200)
    for (let k = 0; k < 50; k++) svc.get('s7')
    await flush()
    assert.equal(lane.calls.length, before, 'hot cache: no read')
    now += 1_500
    for (let k = 0; k < 50; k++) assert.equal(svc.get('s7')!.usedTokens, 1000, 'the cache, now')
    for (let k = 0; k < 50; k++) svc.list()
    await flush()
    assert.equal(lane.calls.length, before + 1, 'one refresh for the stale slot that was asked; batches never refresh known entries')
    const { rev } = svc.list()
    endTurn(svc, 's9')
    await flush()
    assert.deepEqual(svc.list({ since: rev }).items.map((g) => g.slotId), ['s9'])
    assert.equal(svc.list({ limit: 5 }).items.length, 5)
  })

  test('a removed slot is forgotten, its late reply dropped; the ceiling refuses past maxQueue', async () => {
    const { lane, svc } = make({ maxQueue: 3 })
    known(svc, 'gone')
    endTurn(svc, 'gone')
    await flush()
    svc.noteSlot('removed', st('gone'))
    lane.answer()
    await flush()
    assert.equal(svc.get('gone'), undefined)
    for (let i = 0; i < 6; i++) { known(svc, `q${i}`); endTurn(svc, `q${i}`) }
    assert.equal(svc.stats().queued, 3)
    assert.equal(svc.stats().dropped, 3)
  })

  test('a failed read is logged, leaves the slot readable again and does not stall the queue', async () => {
    const logs: string[] = []
    const { lane, svc } = make({ log: (m) => logs.push(m) })
    known(svc, 'a'); known(svc, 'b')
    endTurn(svc, 'a'); endTurn(svc, 'b')
    await flush()
    lane.calls[0]!.reject(new Error('boom'))
    await flush()
    assert.equal(lane.calls[1]?.slotId, 'b')
    assert.match(logs.join('\n'), /read of a failed: boom/)
  })
  test('P9: fresh() of stale data waits for the refresh; fresh data does not wait; the wait runs out with the cache', async () => {
    let now = 1_000_000
    const { lane, svc } = make({ now: () => now })
    known(svc, 'a')
    const first = svc.fresh('a', 5_000)
    await flush()
    assert.equal(lane.of('a').length, 1, 'a stale query asks one read')
    lane.answer()
    const g = await first
    assert.equal(g?.usedTokens, 1000, 'the answer is the refreshed gauge')
    assert.equal((await svc.fresh('a', 5_000))?.rev, g?.rev)
    await flush()
    assert.equal(lane.of('a').length, 1, 'fresh data: no read, no wait')
    now += 2_000
    const t0 = Date.now()
    const late = await svc.fresh('a', 50)
    assert.ok(Date.now() - t0 >= 40, 'waited')
    assert.equal(late?.rev, g?.rev, 'ran out: the cache')
    assert.equal(lane.of('a').length, 2)
    assert.equal(await svc.fresh('nobody'), undefined)
    const pending = svc.fresh('a', 5_000)
    svc.noteSlot('removed', st('a'))
    assert.equal(await pending, undefined, 'a removal wakes the waiter')
    svc.dispose()
  })

  test('list pages with `after`: the order is stable and the pages cover every slot once', async () => {
    const { lane, svc } = make()
    lane.auto = true
    for (let i = 0; i < 7; i++) known(svc, `s${i}`)
    const seen: string[] = []
    let after: string | undefined
    for (;;) {
      const page = svc.list({ limit: 3, ...(after ? { after } : {}) }).items
      seen.push(...page.map((g) => g.slotId))
      if (page.length < 3) break
      after = page[page.length - 1]!.slotId
    }
    assert.deepEqual(seen, ['s0', 's1', 's2', 's3', 's4', 's5', 's6'])
    svc.dispose()
  })

  test('list pages by its own `next`: a page that ends the list has none; the slot under the cursor leaving does not lose the rest', async () => {
    const { lane, svc } = make()
    lane.auto = true
    for (let i = 0; i < 6; i++) known(svc, `s${i}`)
    const p1 = svc.list({ limit: 3 })
    assert.deepEqual(p1.items.map((g) => g.slotId), ['s0', 's1', 's2'])
    assert.ok(p1.next, 'more after the first page')
    svc.noteSlot('removed', st('s2')) // the cursor's slot goes away between two pages
    const p2 = svc.list({ limit: 3, after: p1.next })
    assert.deepEqual(p2.items.map((g) => g.slotId), ['s3', 's4', 's5'])
    assert.equal(p2.next, undefined, 'the page that reaches the end says so')
    // `since` hides entries: the page still ends where the list ends, and the cursor still moves past what was hidden.
    await flush()
    const rev = svc.list().rev
    endTurn(svc, 's4')
    await flush()
    const changed = svc.list({ since: rev, limit: 1 })
    assert.deepEqual(changed.items.map((g) => g.slotId), ['s4'])
    assert.equal(changed.next, undefined)
    svc.dispose()
  })
})
