// The pad "Processos" on the resources mold (extensions/processes/pad-records.ts): whom a process belongs to (its group),
// "Pedem atenção" as a group of its own, the record the mold shows (what makes its row redraw and what does not), and the
// adapter over tetherd's lifecycle (the mold's contract; "Liberar" is one `proc rm` per stopped process of that agent).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { ProcCard, ProcState } from '../../src/daemon/procs.ts'
import {
  ATTENTION, groupOwner, NOBODY, ownerKey, ownerSlot, procAt, procRecord, processesAdapter, type ProcResourceService, reservedRecord, YOU,
} from '../../extensions/processes/pad-records.ts'
import { sameRecord } from '../../app/renderer/resource-pad-rules.ts'
import { checkResourceAdapter } from './resource-pad.contract.ts'

const NOW = Date.parse('2026-12-06T12:00:00.000Z')
const card = (name: string, extra: Partial<ProcCard> = {}): ProcCard => ({
  v: 1, name, command: 'node', args: ['server.mjs'], cwd: 'C:\\w', env: {}, ports: [], stopGraceMs: 5000, info: {},
  registeredBy: { kind: 'agent', slotId: 's-reg', name: 'reg' }, createdAt: '2026-12-01T10:00:00.000Z', ...extra,
})
const proc = (name: string, extra: Partial<ProcState> = {}): ProcState => ({ name, card: card(name), status: 'running', startedAt: '2026-12-06T11:00:00.000Z', ...extra })
const noNames = (): undefined => undefined

describe('processes pad: owners and groups', () => {
  test('who looks after it (the ficha) wins; else who started it last; else who registered it; the person is "Você"', () => {
    assert.equal(ownerKey(proc('a', { card: card('a', { owner: 'kai' }), startedBy: { kind: 'agent', name: 'bia' } })), 'kai')
    assert.equal(ownerKey(proc('a', { startedBy: { kind: 'agent', slotId: 's1', name: 'bia' } })), 'bia')
    assert.equal(ownerKey(proc('a', { startedBy: { kind: 'external', label: 'ci' } })), 'ci')
    assert.equal(ownerKey(proc('a', { startedBy: { kind: 'app' } })), YOU)
    assert.equal(ownerKey(proc('a')), 'reg')
    assert.equal(ownerKey(proc('a', { card: card('a', { registeredBy: { kind: 'shell' } }) })), NOBODY)
  })
  test('an unseen notice keeps the process in its agent group (modelo das pranchetas: a badge on its row, not a group of its own)', () => {
    const p = proc('a', { status: 'exited', attention: true, startedBy: { kind: 'agent', name: 'bia' } })
    assert.equal(groupOwner(p), 'bia')
    assert.equal(groupOwner({ ...p, attention: undefined }), 'bia')
    assert.equal(groupOwner(proc('a', { attention: true, startedBy: { kind: 'agent', name: 'bia' } })), 'bia', 'a live one never asks')
  })
  test('the pane behind a group: only when the key came from that author', () => {
    assert.equal(ownerSlot(proc('a', { startedBy: { kind: 'agent', slotId: 's1', name: 'bia' } })), 's1')
    assert.equal(ownerSlot(proc('a', { card: card('a', { owner: 'kai' }), startedBy: { kind: 'agent', slotId: 's1', name: 'bia' } })), undefined)
  })
})

describe('processes pad: the record', () => {
  test('running is active, stopped closed; the memory is the record\'s size; the time is when it last changed state', () => {
    const r = procRecord(proc('web', { memoryMB: 300, card: card('web', { ports: [5173], purpose: 'prévia' }) }), undefined, noNames, NOW)
    assert.deepEqual([r.id, r.state, r.title, r.sub, r.badge, r.bytes], ['web', 'active', 'web', 'prévia', ':5173', 300 * 1_048_576])
    assert.equal(r.at, Date.parse('2026-12-06T11:00:00.000Z'))
    const down = procRecord(proc('job', { status: 'stopped', lastMemoryMB: 40, exit: { at: '2026-12-06T11:30:00.000Z', cause: 'requested' } }), undefined, noNames, NOW)
    assert.deepEqual([down.state, down.sub, down.bytes], ['closed', 'node server.mjs', 40 * 1_048_576])
    assert.equal(down.at, procAt(proc('job', { status: 'stopped', exit: { at: '2026-12-06T11:30:00.000Z', cause: 'requested' } })))
  })
  test('a memory sample changes the size only; the clock changes nothing; a use, a refusal or a renamed agent change the row', () => {
    const p = proc('web', { memoryMB: 300, startedBy: { kind: 'agent', slotId: 's1', name: 'bia' } })
    const a = procRecord(p, undefined, noNames, NOW)
    assert.ok(sameRecord(a, procRecord(p, undefined, noNames, NOW + 3_600_000)), 'an hour later the record shows the same')
    const sampled = procRecord({ ...p, memoryMB: 310 }, undefined, noNames, NOW)
    assert.equal(sampled.sig, a.sig, 'the memory is not in the signature (its own cell)')
    assert.notEqual(sampled.bytes, a.bytes)
    assert.notEqual(procRecord({ ...p, uses: [{ by: { kind: 'agent', name: 'kai' }, until: '2026-12-06T13:00:00.000Z', purpose: 'e2e' }] }, undefined, noNames, NOW).sig, a.sig)
    assert.notEqual(procRecord(p, { error: 'recusado' }, noNames, NOW).sig, a.sig)
    assert.notEqual(procRecord(p, undefined, s => (s === 's1' ? 'bia-2' : undefined), NOW).sig, a.sig)
  })
  test('in the reserve: deleted, in its agent\'s group (never "Pedem atenção"), when it was deleted', () => {
    const r = reservedRecord(proc('old', { status: 'exited', attention: true, card: card('old', { owner: 'kai', deletedAt: '2026-12-05T10:00:00.000Z' }) }))
    assert.deepEqual([r.state, r.owner, r.at], ['deleted', 'kai', Date.parse('2026-12-05T10:00:00.000Z')])
  })
})

/** tetherd's lifecycle of processes as the proc manager answers it, in memory. */
function world(): { svc: ProcResourceService; forgotten: string[] } {
  const board = new Map<string, ProcState>()
  const reserve = new Map<string, ProcState>()
  const mine = card('x', { owner: 'a' })
  const put = (p: ProcState): void => { board.set(p.name, p) }
  put(proc('x1', { card: { ...mine, name: 'x1' } }))
  put(proc('c1', { status: 'stopped', card: { ...mine, name: 'c1' } }))
  put(proc('c2', { status: 'stopped', card: { ...mine, name: 'c2' } }))
  reserve.set('d1', proc('d1', { status: 'stopped', card: { ...mine, name: 'd1', deletedAt: '2026-12-06T10:00:00.000Z' } }))
  reserve.set('d2', proc('d2', { status: 'stopped', card: { ...mine, name: 'd2', deletedAt: '2026-12-06T09:00:00.000Z' } }))
  const forgotten: string[] = []
  const svc: ProcResourceService = {
    async resources() {
      let active = 0
      for (const p of board.values()) if (p.status === 'running') active++
      return { active, closed: board.size - active, reserved: reserve.size }
    },
    async reserved() { return [...reserve.values()] },
    async restore(name) {
      const p = reserve.get(name)
      if (!p || board.has(name)) return false
      reserve.delete(name)
      const { deletedAt: _d, ...c } = p.card
      board.set(name, { ...p, card: c })
      return true
    },
    async empty(names) {
      const which = (names ?? [...reserve.keys()]).filter(n => reserve.has(n))
      for (const n of which) reserve.delete(n)
      return which
    },
    async forget(name) {
      const p = board.get(name)
      if (!p || p.status === 'running') return false
      forgotten.push(name)
      board.delete(name)
      reserve.set(name, { ...p, card: { ...p.card, deletedAt: new Date(NOW).toISOString() } })
      return true
    },
    get: name => board.get(name),
  }
  return { svc, forgotten }
}

describe('processes pad: the adapter', () => {
  test('the mold\'s contract', async () => {
    await checkResourceAdapter(() => processesAdapter(world().svc))
  })
  test('the header\'s size is the memory the running processes use now', async () => {
    assert.equal((await processesAdapter(world().svc, () => 5).counts()).bytes, 5)
  })
  test('"Liberar": a `proc rm` per stopped process of that agent; a running one, another agent\'s, or one gone are not asked', async () => {
    const { svc, forgotten } = world()
    const a = processesAdapter(svc)
    assert.equal(await a.release('a', ['x1', 'c1', 'nope']), 1)
    assert.equal(await a.release('b', ['c2']), 0)
    assert.deepEqual(forgotten, ['c1'])
  })
})
