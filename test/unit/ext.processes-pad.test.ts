// The pad "Processos" on the resources mold (extensions/processes/pad-records.ts): whom a process belongs to (its group),
// "Pedem atenção" as a group of its own, the record the mold shows (what makes its row redraw and what does not), and the
// adapter over tetherd's lifecycle (the mold's contract; "Liberar" is one `proc rm` per stopped process of that agent).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { ProcCard, ProcState } from '../../src/daemon/procs.ts'
import {
  ATTENTION, detailOf, factsOf, groupOwner, NOBODY, ownerKey, ownerSlot, procAt, procRecord, processesAdapter, type ProcResourceService, reservedRecord, YOU,
} from '../../extensions/processes/pad-records.ts'
import { CLOSE_ACTION, sameRecord } from '../../app/renderer/resource-pad-rules.ts'
import { barActions } from '../../extensions/processes/pad-row-actions.ts'
import { isNeeded } from '../../extensions/processes/proc-rules.ts'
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
  test('a record read from afar leads its sub line with the mark\'s word, and the signature changes', () => {
    const near = procRecord(proc('web', { card: card('web', { purpose: 'prévia' }) }), undefined, noNames, NOW)
    const far = procRecord(proc('web', { afar: {}, card: card('web', { purpose: 'prévia' }) }), undefined, noNames, NOW)
    assert.ok(far.sub!.startsWith('visto de longe · '), far.sub)
    assert.ok(!near.sub!.includes('de longe'))
    assert.notEqual(far.sig, near.sig)
  })

  test('running is active, stopped closed; the memory is the record\'s size; the time is when it last changed state', () => {
    const r = procRecord(proc('web', { memoryMB: 300, card: card('web', { ports: [5173], purpose: 'prévia' }) }), undefined, noNames, NOW)
    assert.deepEqual([r.id, r.state, r.title, r.sub, r.badge, r.bytes], ['web', 'active', 'web', ':5173 · sem prazo · prévia', ':5173', 300 * 1_048_576])
    assert.equal(r.at, Date.parse('2026-12-06T11:00:00.000Z'))
    const down = procRecord(proc('job', { status: 'stopped', lastMemoryMB: 40, exit: { at: '2026-12-06T11:30:00.000Z', cause: 'requested' } }), undefined, noNames, NOW)
    assert.deepEqual([down.state, down.sub, down.bytes], ['closed', '', 40 * 1_048_576])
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
function world(): { svc: ProcResourceService; forgotten: string[]; stopped: string[] } {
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
  const stopped: string[] = []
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
    async stop(name) {
      const p = board.get(name)
      if (!p || p.status !== 'running') return false
      stopped.push(name)
      board.set(name, { ...p, status: 'stopped' })
      return true
    },
    async start(name) {
      const p = board.get(name)
      if (!p || p.status === 'running') return false
      board.set(name, { ...p, status: 'running' })
      return true
    },
    get: name => board.get(name),
  }
  return { svc, forgotten, stopped }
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
  test('"Fechar": a running process stops, one that ended goes to the reserve, the mold passes only its own ids; one gone are not touched', async () => {
    const { svc, forgotten, stopped } = world()
    const a = processesAdapter(svc)
    assert.equal(await a.close!('a', ['x1', 'c1', 'nope']), 2)
    assert.deepEqual(stopped, ['x1'])
    assert.deepEqual(forgotten, ['c1'])
    assert.equal(await a.close!('b', ['c2']), 0)
  })
  test('"Desfazer": a stopped process starts again, one sent to the reserve comes back from it', async () => {
    const { svc } = world()
    const a = processesAdapter(svc)
    await a.close!('a', ['x1', 'c1'])
    assert.equal(svc.get('x1')?.status, 'stopped')
    assert.equal(await a.reopen!('a', ['x1', 'c1']), 2)
    assert.equal(svc.get('x1')?.status, 'running')
    assert.equal(svc.get('c1')?.status, 'stopped', 'restored, not started: it had ended')
  })
})

describe('processes pad: the row to the management', () => {
  const now = Date.parse('2026-12-06T12:00:00.000Z')
  test('detail: ports · lease · purpose; the open problem leads, a refusal takes the place', () => {
    const p = proc('web', { card: card('web', { ports: [5173], purpose: 'preview' }), lease: { until: '2026-12-06T18:00:00.000Z', reason: 'fim do M5', renewals: 0 } as ProcState['lease'] })
    assert.match(detailOf(p, undefined, now), /^:5173 · até \d\d:\d\d · "fim do M5" · preview$/)
    assert.match(detailOf(p, undefined, now, 'porta'), /^⚠ porta · :5173/)
    assert.equal(detailOf(p, { error: 'recusou' }, now), 'recusou')
  })
  test('an ended one is grey (finished) or red (fell) and says "terminou (0) às HH:MM" / "caiu (N) às HH:MM"; the ⚠ is for a problem', () => {
    const at = new Date(2026, 11, 6, 9, 5).toISOString()
    const local = Date.parse(new Date(2026, 11, 6, 12, 0).toISOString())
    const done = procRecord(proc('d', { status: 'exited', exit: { code: 0, at, cause: 'own' } }), undefined, noNames, local)
    const fell = procRecord(proc('f', { status: 'exited', exit: { code: 3, at, cause: 'own' } }), undefined, noNames, local)
    assert.deepEqual([factsOf(done)?.mark, factsOf(fell)?.mark], ['ended', 'crash'])
    assert.equal(procRecord(proc('p', { status: 'exited', exit: { code: 0, at, cause: 'own' } }), undefined, noNames, local, 'porta').sub, '⚠ porta · terminou (0) às 09:05')
    assert.equal(factsOf(procRecord(proc('p', { status: 'exited', exit: { code: 0, at, cause: 'own' } }), undefined, noNames, local, 'porta'))?.mark, 'warn')
    assert.equal(detailOf(proc('f', { status: 'exited', exit: { code: 3, at, cause: 'own' } }), undefined, local), 'caiu (3) às 09:05')
  })
  test('in use is running and needed; abandoned is ended or crashed, never a live one whose lease ran out', () => {
    const needed = proc('n', { card: card('n', { needs: [{ who: 'ana', what: 'e2e', at: '2026-12-06T10:00:00.000Z' }] }) })
    assert.equal(isNeeded(needed), true)
    assert.equal(isNeeded({ ...needed, status: 'exited' }), false, 'ended: nobody uses it')
    assert.equal(isNeeded(proc('f')), false)
    const past = proc('l', { lease: { until: '2026-12-06T11:00:00.000Z', renewals: 0 } as ProcState['lease'] })
    assert.equal(factsOf(procRecord(past, undefined, noNames, now))?.abandoned, false, 'it runs on: "Limpar" leaves it')
    assert.equal(factsOf(procRecord({ ...past, status: 'exited', exit: { at: '2026-12-06T11:50:00.000Z', cause: 'own', code: 1 } }, undefined, noNames, now))?.abandoned, true)
  })
  test('the management reads the facts of the record itself: an older record keeps its answer when the process moves on', () => {
    const needs = [{ who: 'ana', what: 'e2e', at: '2026-12-06T10:00:00.000Z' }]
    const run = proc('n', { card: card('n', { needs }) })
    const before = procRecord(run, undefined, noNames, now)
    const after = procRecord({ ...run, status: 'exited', exit: { at: '2026-12-06T11:50:00.000Z', cause: 'own', code: 1 } }, undefined, noNames, now)
    assert.deepEqual([factsOf(before)?.inUse, factsOf(before)?.abandoned], [true, false], 'running and needed: in use')
    assert.deepEqual([factsOf(after)?.inUse, factsOf(after)?.abandoned], [false, true], 'ended: abandoned, nobody uses it')
    assert.equal(after.keep, true, 'ended and needed: it stays on the list')
  })
  test('the bar: running ⏹ Parar + ▤; ended ✕ Fechar + ↻ Religar + ▤', () => {
    assert.deepEqual(barActions({ status: 'running' }).map(a => `${a.slot}:${a.tip}`), ['red:Parar', 'own:Ver saída'])
    assert.deepEqual(barActions({ status: 'exited' }).map(a => `${a.slot}:${a.tip}`), ['red:Fechar', 'state:Religar', 'own:Ver saída'])
    assert.equal(barActions({ status: 'running' })[0]!.id, CLOSE_ACTION.id, 'the red one is the close of the mold')
  })
})
