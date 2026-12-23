// Handing one fault to an agent (src/daemon/fault-hand.ts), with the registry, the slots and the delivery faked.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createFaultHand, REPORT_TTL_MS, type FaultHandDeps } from '../../src/daemon/fault-hand.ts'
import { faultHandResult } from '../../app/shared/fault-hand.ts'
import { faultReport } from '../../app/shared/fault-report.ts'
import type { Fault } from '../../src/core/faults.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import type { DeliveryMessage, DeliveryReceipt, SlotCreate } from '../../src/daemon/door/types.ts'

const FAULT: Fault = { sig: 'abc', kind: 'error', source: 'daemon', message: 'boom', stack: '', count: 2, first: '2026-01-01T10:00:00Z', last: '2026-01-01T11:00:00Z' }

interface World {
  slots: Record<string, Partial<SlotState>>
  route: 'inside' | 'terminal' | 'wait'
  state: DeliveryReceipt['state']
  sent: { slotId: string; msg: DeliveryMessage; paths?: readonly string[]; until?: string }[]
  created: SlotCreate[]
  cancelled: string[]
}

function world(over: Partial<World> = {}): { w: World; hand: ReturnType<typeof createFaultHand> } {
  const w: World = { slots: { a: { kind: 'claude', status: 'running' } }, route: 'inside', state: 'inside', sent: [], created: [], cancelled: [], ...over }
  const get = (id: string): SlotState | undefined => w.slots[id] && { slotId: id, ...w.slots[id] } as SlotState
  const deps: FaultHandDeps = {
    faults: async () => [FAULT],
    slots: {
      get,
      awake: async id => get(id),
      create: async input => { w.created.push(input); w.slots['n'] = { kind: input.kind, status: 'starting' }; return get('n')! },
    },
    delivery: {
      routeOf: () => w.route,
      deliver: async (slotId, msg, opts) => { w.sent.push({ slotId, msg, ...(opts?.paths ? { paths: opts.paths } : {}), ...(opts?.until ? { until: opts.until } : {}) }); return { id: 'm1', slotId, state: w.state, at: '' } },
      cancel: id => { w.cancelled.push(id); return true },
    },
    takesChannel: kind => kind === 'claude',
    channelOpen: async () => {},
    desk: ref => { if (ref !== 'd1') throw new Error('a mesa não existe'); return ref },
  }
  return { w, hand: createFaultHand(deps) }
}

test('nothing is sent without a call, and a call sends the composed report to that pane alone', async () => {
  const { w, hand } = world()
  assert.equal(w.sent.length, 0)
  assert.deepEqual(await hand({ sig: 'abc', target: { slotId: 'a' }, body: 'free text' }), { ok: true, slotId: 'a', state: 'sent' })
  assert.deepEqual(w.sent.map(s => [s.slotId, s.msg.body]), [['a', faultReport(FAULT)]])
})

test('unknown fault, vanished pane, shell, stopped agent and bad request send nothing', async () => {
  const { w, hand } = world({ slots: { a: { kind: 'claude', status: 'running' }, s: { kind: 'shell', status: 'running' }, x: { kind: 'claude', status: 'exited' } } })
  for (const args of [{ sig: 'nope', target: { slotId: 'a' } }, { sig: 'abc', target: { slotId: 'gone' } }, { sig: 'abc', target: { slotId: 's' } }, { sig: 'abc', target: { slotId: 'x' } }, { sig: 'abc' }, undefined]) {
    assert.equal((await hand(args)).ok, false)
  }
  assert.equal(w.sent.length, 0)
  assert.equal(w.created.length, 0)
})

test('an agent with no channel is reached only when its pane is held, by the terminal path', async () => {
  const free = world({ slots: { c: { kind: 'codex', status: 'running' } }, route: 'wait' })
  assert.equal((await free.hand({ sig: 'abc', target: { slotId: 'c' } })).ok, false)
  assert.equal(free.w.sent.length, 0)
  const held = world({ slots: { c: { kind: 'codex', status: 'running', held: { ext: 'for-agents', by: 'x' } } }, state: 'queued' })
  assert.deepEqual(await held.hand({ sig: 'abc', target: { slotId: 'c' } }), { ok: true, slotId: 'c', state: 'queued' })
  assert.deepEqual(held.w.sent[0]!.paths, ['terminal'])
})

test('a channel agent that is not listening gets nothing queued', async () => {
  const { w, hand } = world({ route: 'wait' })
  assert.equal((await hand({ sig: 'abc', target: { slotId: 'a' } })).ok, false)
  assert.equal(w.sent.length, 0)
})

test('a new agent is born in the desk and its report waits for the channel; a kind without one opens nothing', async () => {
  const { w, hand } = world({ state: 'queued' })
  assert.equal((await hand({ sig: 'abc', target: { new: { kind: 'codex', cwd: '/p', desk: 'd1' } } })).ok, false)
  assert.equal((await hand({ sig: 'abc', target: { new: { kind: 'claude', cwd: '/p', desk: 'zz' } } })).ok, false)
  assert.equal(w.created.length, 0)
  assert.deepEqual(await hand({ sig: 'abc', target: { new: { kind: 'claude', cwd: '/p', desk: 'd1' } } }), { ok: true, slotId: 'n', state: 'queued' })
  assert.deepEqual(w.created, [{ kind: 'claude', cwd: '/p', desk: 'd1' }])
  assert.deepEqual(w.sent.map(s => [s.slotId, s.paths]), [['n', ['inside']]])
})

test('a report left waiting expires in about ten minutes, for an open agent and for a new one', async () => {
  const { w, hand } = world({ state: 'queued' })
  const from = Date.now()
  await hand({ sig: 'abc', target: { slotId: 'a' } })
  await hand({ sig: 'abc', target: { new: { kind: 'claude', cwd: '/p', desk: 'd1' } } })
  assert.equal(w.sent.length, 2)
  for (const { until } of w.sent) {
    const left = Date.parse(until!) - from
    assert.ok(left >= REPORT_TTL_MS && left < REPORT_TTL_MS + 5_000, String(until))
  }
})

test('the window reads an error reply as a failure', () => {
  assert.deepEqual(faultHandResult({ t: 'error', id: 1, code: 'door-denied', message: 'não' }), { ok: false, message: 'não' })
})
