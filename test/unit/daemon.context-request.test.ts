// The `context` request of a real daemon over its pipe, with a context service on a fake lane: one slot waits for the refresh
// of stale data (P9) and carries ageSeconds; the batch never waits, narrows, keeps what changed since a rev, and pages.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { ContextCursor, ContextReadReply } from '../../src/context/gauge.ts'
import { ContextService } from '../../src/daemon/context-service.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

let home: string
let daemon: Daemon
let c: Recorder
let svc: ContextService
const calls: string[] = []
let hold = false
const held: (() => void)[] = []

const lane = {
  run(_op: 'contextRead', args: [string, string, string, ContextCursor | null, number]): Promise<ContextReadReply> {
    const slotId = args[1]
    calls.push(slotId)
    return new Promise((resolve) => {
      const reply = (): void => resolve({
        gauge: { slotId, engine: 'claude', usedTokens: 50_000, windowTokens: 200_000, usedPercent: 25, leftPercent: 75, measuredAt: new Date(Date.now() - 3_000).toISOString(), freshness: 'last-response', source: 'statusline', rev: 0 },
        cursor: { engine: 'claude', offset: 1, compactions: { count: 0 } }, done: true, bytes: 10,
      })
      if (hold) held.push(reply); else setImmediate(reply)
    })
  },
}
const st = (slotId: string): SlotState => ({ slotId, kind: 'claude', cwd: '.', status: 'running' } as SlotState)

before(async () => {
  home = tempHome()
  svc = new ContextService({ exec: lane, home, minIntervalMs: 0 })
  daemon = await startDaemon({ home, pipe: uniquePipe(home), context: svc })
  c = await Recorder.connect(daemon.pipe)
  for (let i = 0; i < 5; i++) svc.noteState(st(`c${i}`))
})
after(async () => {
  c.close()
  await daemon.close()
  svc.dispose()
  await removeHome(home)
})

describe('the context request', () => {
  test('one slot: waits for the refresh, answers the gauge with its age; an unknown slot is null', async () => {
    const r = await c.client.request({ t: 'context', slot: 'c0' })
    assert.equal(r.context?.usedPercent, 25)
    assert.equal(r.context?.freshness, 'last-response')
    assert.ok((r.context?.ageSeconds ?? -1) >= 3)
    assert.equal(calls.filter((s) => s === 'c0').length, 1)
    assert.equal((await c.client.request({ t: 'context', slot: 'nope' })).context, null)
  })

  test('the batch never waits: cold slots come back unknown at once and are queued once each', async () => {
    hold = true
    const before = calls.length
    const r = await c.client.request({ t: 'context', all: true })
    assert.equal(r.contexts?.items.length, 5)
    assert.equal(r.contexts?.items.filter((g) => g.freshness === 'unknown').length, 4)
    await new Promise((res) => setTimeout(res, 50))
    hold = false
    while (held.length) held.shift()!()
    await new Promise((res) => setTimeout(res, 50))
    assert.equal(calls.length - before, 4)
  })

  test('slots narrows, since keeps what changed, limit/cursor page', async () => {
    const all = (await c.client.request({ t: 'context', all: true })).contexts!
    assert.equal(all.items.every((g) => g.freshness === 'last-response'), true)
    const narrow = (await c.client.request({ t: 'context', all: true, slots: ['c3', 'c1'] })).contexts!
    assert.deepEqual(narrow.items.map((g) => g.slotId), ['c3', 'c1'])
    assert.deepEqual((await c.client.request({ t: 'context', all: true, since: all.rev })).contexts!.items, [])
    const p1 = (await c.client.request({ t: 'context', all: true, limit: 2 })).contexts!
    assert.equal(p1.items.length, 2)
    assert.equal(typeof p1.next, 'string', 'an opaque cursor while more follow')
    const p2 = (await c.client.request({ t: 'context', all: true, limit: 2, cursor: p1.next })).contexts!
    const p3 = (await c.client.request({ t: 'context', all: true, limit: 2, cursor: p2.next })).contexts!
    assert.equal(p3.next, undefined)
    assert.deepEqual([...p1.items, ...p2.items, ...p3.items].map((g) => g.slotId), ['c0', 'c1', 'c2', 'c3', 'c4'])
  })

  test('neither slot nor all is a bad request', async () => {
    await assert.rejects(c.client.request({ t: 'context' }), /slot ou all/)
  })
})
