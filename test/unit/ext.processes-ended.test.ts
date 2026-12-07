// An ended process (by itself or with an error) is closed: it leaves the open list and the pad's badge ignores it; only an end that
// another agent needed is kept as a request. Pure rules (modelo das pranchetas de gestão, Processos 1 and 7).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { procRecord } from '../../extensions/processes/pad-records.ts'
import { endedNeeded } from '../../extensions/processes/proc-rules.ts'
import { groupLine } from '../../extensions/processes/pad-problems.ts'
import type { ProcState } from '../../src/daemon/procs.ts'

const NOW = Date.parse('2026-12-06T15:00:00.000Z')
const AT = '2026-12-06T13:14:00.000Z'
const card = (extra: object = {}): ProcState['card'] => ({ name: 'job', command: 'node', args: [], cwd: 'C:/', ports: [], createdAt: AT, ...extra }) as unknown as ProcState['card']
const proc = (p: Partial<ProcState>): ProcState => ({ name: 'job', status: 'exited', card: card(), startedBy: { kind: 'agent', name: 'bia' }, ...p }) as ProcState
// The pad lists a record when it is active or kept (resource-pad: `listed`).
const listed = (p: ProcState): boolean => { const r = procRecord(p, undefined, () => undefined, NOW); return r.state === 'active' || !!r.keep }

test('an end by itself or with an error is closed, even when nobody looked yet, and says why, when and how much it used', () => {
  const clean = procRecord(proc({ attention: true, exit: { at: AT, code: 0 }, lastMemoryMB: 310 } as Partial<ProcState>), undefined, () => undefined, NOW)
  assert.equal(clean.state, 'closed')
  assert.equal(clean.keep, undefined)
  assert.equal(clean.closedNote, 'terminou (0) · usou 310 MB')
  assert.equal(clean.at, Date.parse(AT))
  const crashed = procRecord(proc({ attention: true, exit: { at: AT, code: 3 } } as Partial<ProcState>), undefined, () => undefined, NOW)
  assert.equal(crashed.closedNote, 'caiu (3)')
  assert.equal(listed(proc({ attention: true, exit: { at: AT, code: 3 } } as Partial<ProcState>)), false, 'an old board\'s unseen notice stays out of the open list')
  assert.equal(listed(proc({ status: 'running' })), true)
})

test('an end someone needed is kept as a request; a stop on purpose never is', () => {
  const needs = card({ needs: [{ who: 'kai', what: 'e2e', at: AT }] })
  assert.equal(endedNeeded(proc({ card: needs })), true)
  assert.equal(listed(proc({ card: needs })), true)
  assert.equal(endedNeeded(proc({ card: needs, status: 'stopped' })), false)
  assert.equal(endedNeeded(proc({ card: needs, status: 'running' })), false)
  assert.equal(endedNeeded(proc({})), false)
})

test('the group line counts only what runs and carries the share as text', () => {
  assert.equal(groupLine(2, 1536, 0.52), '2 rodando · 1,5 GB · 52%')
  assert.equal(groupLine(2, 410), '2 rodando · 410 MB')
  assert.equal(groupLine(0, 0, 0.5), '')
})
