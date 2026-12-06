// The Processos pad on the model (extensions/processes/pad-problems.ts) and the Computador's seen sessions and trail
// (extensions/computer/session-rules.ts): pure rules.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contextLine, fichaRows, groupLine, leaseFicha, leaseLine, problemRequests } from '../../extensions/processes/pad-problems.ts'
import { readSeen, sessionCrumb } from '../../extensions/computer/session-rules.ts'
import type { ProcState } from '../../src/daemon/procs.ts'
import type { ProcProblem } from '../../src/daemon/proc-problems.ts'

const until = new Date(2026, 11, 6, 18, 0).toISOString()
const proc = (p: Partial<ProcState>): ProcState => ({ name: 'bench', status: 'running', card: { name: 'bench', command: 'node', args: [], cwd: 'C:/', ports: [9810], createdAt: until } as unknown as ProcState['card'], ...p })

test('row, group and bar texts', () => {
  assert.equal(leaseLine(proc({ lease: { until, reason: 'fim do M5', renewals: 2 } })), 'até 18:00 · "fim do M5"')
  assert.equal(leaseLine(proc({ lease: { renewals: 0 } })), 'sem prazo')
  assert.equal(leaseLine(proc({ status: 'stopped' })), '')
  assert.equal(leaseFicha(proc({ lease: { until, reason: 'fim do M5', renewals: 2 } })), 'até 18:00 · prorrogado 2× (último: "fim do M5")')
  assert.equal(groupLine(2, 410), '2 rodando · 410 MB')
  assert.equal(groupLine(0, 0), '')
  assert.equal(contextLine(4, 2252), '4 rodando · 2,2 GB')
  assert.equal(contextLine(0, 0), undefined)
})

test('the ficha in the model\'s order, the port in conflict marked', () => {
  const rows = fichaRows(proc({ memoryMB: 310, lease: { until, renewals: 0 } }), 'soul-context', 9810)
  assert.deepEqual(rows.map(r => r[0]), ['Dono', 'Prazo', 'Portas', 'Memória', 'Quem precisa'])
  assert.equal(rows[2]![1], ':9810 (em conflito)')
})

test('only the problems that wait for the person become requests', () => {
  const base = { title: '', text: 'x', stateText: '', sides: [], options: [], timeline: [] }
  const list: ProcProblem[] = [
    { ...base, id: 'port:8605', kind: 'port', state: 'waiting-you', procs: ['bancada-serve', 'agency'] },
    { ...base, id: 'memory', kind: 'memory', state: 'with-agents', procs: ['agency'] },
  ]
  const r = problemRequests(list, () => 'soul-context')
  assert.deepEqual(r.map(x => [x.id, x.kind, x.title, x.owner]), [['port:8605', 'port', ':8605 · bancada-serve e agency', 'soul-context']])
})

test('Computador: the seen sessions read back, the trail names the agent and the time', () => {
  assert.deepEqual(readSeen('["a","b",3]'), ['a', 'b'])
  assert.deepEqual(readSeen('{'), [])
  assert.deepEqual(readSeen(null), [])
  const at = new Date(2026, 11, 6, 16, 40).getTime()
  assert.equal(sessionCrumb('knot-m7', at, at + 60_000), 'knot-m7 · 16:40')
})
