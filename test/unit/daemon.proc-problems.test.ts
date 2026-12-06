// The processes' problems (src/daemon/proc-problems.ts): detection from the facts, the owners first and the person after 10
// min, the options with one recommended, Aplicar and Adiar 1 h, and the timeline.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AGENTS_MS, detectProblems, isLowMemory, ProblemBook, SNOOZE_MS, type ProblemProc } from '../../src/daemon/proc-problems.ts'

const T0 = Date.parse('2026-12-06T16:12:00')
const proc = (p: Partial<ProblemProc> & { name: string }): ProblemProc => ({ live: false, ports: [], failures: 0, owner: 'você', inUse: false, ...p })
const map = (...ps: ProblemProc[]): Map<string, ProblemProc> => new Map(ps.map(p => [p.name, p]))
const PLENTY = { freeMB: 16_000, totalMB: 32_000 }

const holder = proc({ name: 'agency', live: true, ports: [{ port: 8605, listening: true }], startedAt: T0 - 3_600_000, owner: 'provimento-llm', slotId: 'p1', memoryMB: 1600 })
const late = proc({ name: 'bancada-serve', ports: [{ port: 8605, listening: true }], failedAt: T0, failCode: 1, failures: 3, owner: 'soul-context', slotId: 's1', purpose: 'medir o M5' })

test('a port conflict: the later one is down after an error and its port is listened by a live process of the board', () => {
  const d = detectProblems([holder, late], PLENTY, T0 + 1000)
  assert.deepEqual(d.map(x => [x.id, x.late, x.holder]), [['port:8605', 'bancada-serve', 'agency']])
  // an old failure is history; a clean exit is no conflict; no live holder, no conflict
  assert.equal(detectProblems([holder, { ...late, failedAt: T0 - 2 * 86_400_000 }], PLENTY, T0).length, 0)
  assert.equal(detectProblems([holder, { ...late, failedAt: undefined }], PLENTY, T0).length, 0)
  assert.equal(detectProblems([{ ...holder, live: false }, late], PLENTY, T0).length, 0)
})

test('low memory: the idle heaviest process first', () => {
  assert.equal(isLowMemory({ freeMB: 3600, totalMB: 31_700 }), false)
  assert.equal(isLowMemory({ freeMB: 900, totalMB: 31_700 }), true)
  const busy = proc({ name: 'big', live: true, memoryMB: 4000, inUse: true })
  const d = detectProblems([busy, holder], { freeMB: 900, totalMB: 31_700 }, T0)
  assert.deepEqual(d.map(x => [x.id, x.idle, x.procs]), [['memory', 'agency', ['agency', 'big']]])
  assert.equal(detectProblems([], { freeMB: 900, totalMB: 31_700 }, T0).length, 0, 'nothing runs: nothing to do about it')
})

test('agents first: notified, with the agents for 10 min, then a request for the person', () => {
  const book = new ProblemBook()
  const procs = map(holder, late)
  const notices = book.sweep(detectProblems([holder, late], PLENTY, T0), procs, T0)
  assert.deepEqual(notices.map(n => n.slotId).sort(), ['p1', 's1'])
  let [p] = book.view(procs, T0)
  assert.equal(p!.state, 'with-agents')
  assert.match(p!.stateText, /^com os agentes até \d\d:\d\d$/)
  assert.equal(book.nextDeadline(), T0 + AGENTS_MS)
  book.sweep(detectProblems([holder, late], PLENTY, T0 + AGENTS_MS), procs, T0 + AGENTS_MS)
  ;[p] = book.view(procs, T0 + AGENTS_MS)
  assert.equal(p!.state, 'waiting-you')
  assert.equal(p!.stateText, 'esperando você')
  assert.deepEqual(p!.timeline.map(s => s.text), ['bancada-serve falhou ao abrir a 8605', 'soul-context tentou religar 2×', 'O tether avisou os donos', 'Virou pedido para você'])
  assert.equal(p!.title, 'A porta 8605 está em conflito')
  assert.deepEqual(p!.sides.map(s => s.proc), ['bancada-serve', 'agency'])
  assert.match(p!.sides[0]!.needs, /precisa da 8605 · "medir o M5"/)
})

test('options: move the later one when a free port is known (recommended); "deixar os agentes" always; apply and snooze', () => {
  const book = new ProblemBook()
  const procs = map(holder, late)
  book.sweep(detectProblems([holder, late], PLENTY, T0), procs, T0)
  assert.deepEqual(book.needFreePort(), [{ id: 'port:8605', port: 8605 }])
  book.setFreePort('port:8605', 8615)
  const [p] = book.view(procs, T0)
  assert.deepEqual(p!.options.map(o => [o.id, !!o.recommended]), [['move', true], ['stop-holder', false], ['agents', false]])
  assert.equal(p!.options[0]!.label, 'Mudar bancada-serve para a 8615')
  // snooze
  assert.ok(book.snooze('port:8605', T0 + 1000))
  assert.equal(book.view(procs, T0 + 2000)[0]!.state, 'snoozed')
  book.sweep(detectProblems([holder, late], PLENTY, T0 + 1000 + SNOOZE_MS), procs, T0 + 1000 + SNOOZE_MS)
  assert.notEqual(book.view(procs, T0 + 1000 + SNOOZE_MS)[0]!.state, 'snoozed')
  // stop-holder: the plan stops the holder and starts the later one; tells the holder's agent
  const plan = book.apply('port:8605', 'stop-holder', procs, T0 + 5000)!
  assert.deepEqual([plan.stop?.name, plan.start, plan.notices.map(n => n.slotId)], ['agency', 'bancada-serve', ['p1']])
  // the conflict gone at the next sweep: resolved with what was done; no options
  book.sweep([], procs, T0 + 6000)
  const [r] = book.view(procs, T0 + 6000)
  assert.equal(r!.state, 'resolved')
  assert.equal(r!.resolution, 'Parar agency e religar bancada-serve')
  assert.deepEqual(r!.options, [])
  assert.equal(book.apply('port:8605', 'agents', procs, T0 + 7000), undefined)
})

test('the person\'s own processes: a request at once; stop-holder recommended when nobody uses the holder', () => {
  const mine = [{ ...holder, slotId: undefined, owner: 'você' }, { ...late, slotId: undefined, owner: 'você', failures: 1 }]
  const book = new ProblemBook()
  const procs = map(...mine)
  assert.deepEqual(book.sweep(detectProblems(mine, PLENTY, T0), procs, T0), [])
  const [p] = book.view(procs, T0)
  assert.equal(p!.state, 'waiting-you')
  assert.deepEqual(p!.options.map(o => [o.id, !!o.recommended]), [['stop-holder', true], ['agents', false]])
  // an apply that did not solve it reopens after the grace
  book.apply('port:8605', 'stop-holder', procs, T0 + 1000)
  assert.equal(book.view(procs, T0 + 2000)[0]!.state, 'with-agents')
  book.sweep(detectProblems(mine, PLENTY, T0 + 40_000), procs, T0 + 40_000)
  assert.equal(book.view(procs, T0 + 40_000)[0]!.state, 'waiting-you')
})
