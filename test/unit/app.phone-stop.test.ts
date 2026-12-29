// "Parar agentes" on the phone (app/renderer/phone-stop-rules.ts and phone-stop.ts): nobody is said to have stopped before the house
// says so and the turn is over, every answer has its words, "Parar agora" falls back to the house's deadline, and a wide window has
// nothing new.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PauseBatch, PauseEntry } from '../../src/daemon/pause.ts'
import {
  type Ask, endAgent, interruptAgent, interruptSaid, offersStopNow, type ProgressFacts, REQUEST_SENT, SOFTENED, startStop, stopAllDialog, stopItems, stopProgress, withStopRow,
} from '../../app/renderer/phone-stop-rules.ts'
import { offeredAfar } from '../../app/renderer/afar-offer.ts'
import { type FakeElement, loadView, page } from './support/channel-dom.ts'

const T0 = Date.parse('2026-12-29T12:00:00Z')
const at = (s: number): string => new Date(T0 + s * 1000).toISOString()
const entry = (slotId: string, state: PauseEntry['state'], more: Partial<PauseEntry> = {}): PauseEntry => ({ slotId, kind: 'claude', state, since: at(0), history: [], ...more })
const batchOf = (entries: PauseEntry[], more: Partial<PauseBatch> = {}): PauseBatch => ({ v: 1, id: 'p-1', createdAt: at(0), state: 'pausing', scope: 'all', entries, ...more })
const facts = (batch: PauseBatch | null, busy: Record<string, number | undefined> = {}, more: Partial<ProgressFacts> = {}): ProgressFacts => ({
  batch, waiting: false, softened: false, busy: new Map(Object.entries(busy).map(([id, since]) => [id, { name: id.toUpperCase(), ...(since !== undefined ? { since } : {}) }])),
  nameOf: id => id.toUpperCase(), going: new Set(), now: T0 + 1000, limit: 10, ...more,
})
/** Answers in turn, and keeps what was asked. */
const house = (...answers: unknown[]): { ask: Ask; asked: unknown[] } => {
  const asked: unknown[] = []
  return { asked, ask: (async (body: unknown) => { asked.push(body); const a = answers.shift(); if (a instanceof Error) throw a; return a }) as Ask }
}
const error = (code: string, message = 'recusado'): unknown => ({ t: 'error', id: 0, code, message })
const ok = (more: object = {}): unknown => ({ t: 'ok', id: 0, ...more })

describe('how far a stop got', () => {
  test('stopped is the entry saying so and the turn being over', () => {
    const p = stopProgress(facts(batchOf([entry('a', 'stopped'), entry('b', 'stopped-silent', { interruptedAt: at(0) }), entry('c', 'listening'), entry('d', 'stopped-silent')]), { c: 0, d: T0 + 5 }))
    assert.equal(p.title, '2 de 4 pararam')
    assert.deepEqual(p.late.map(x => [x.name, x.why]), [['C', 'Pedido enviado'], ['D', 'Voltou a trabalhar']])
    assert.deepEqual(p.stopped, ['A', 'B'])
  })

  test('done said inside the last turn is not going back to work', () => {
    const why = (since: number | undefined): string => stopProgress(facts(batchOf([entry('a', 'stopped', { since: at(60) })]), { a: since })).late[0]!.why
    assert.equal(why(T0), 'Terminando a resposta')
    assert.equal(why(T0 + 61_000), 'Voltou a trabalhar')
    assert.equal(why(undefined), 'Voltou a trabalhar')
  })

  test('at work with no entry has not stopped, in a pause of everybody only; who left the pause is out', () => {
    const entries = [entry('a', 'stopped'), entry('r', 'resumed'), entry('s', 'resume-skipped'), entry('x', 'removed')]
    const busy = { n: undefined, r: undefined, x: undefined }
    assert.equal(stopProgress(facts(batchOf(entries), busy)).title, '1 de 2 pararam')
    assert.deepEqual(stopProgress(facts(batchOf(entries), busy)).late.map(x => x.id), ['n'])
    assert.equal(stopProgress(facts(batchOf(entries, { scope: 'list' }), busy)).title, '1 de 1 parou')
  })

  test('before the batch comes, only that it was sent, even over an older pause', () => {
    const p = stopProgress(facts(batchOf([entry('a', 'stopped')]), {}, { waiting: true }))
    assert.equal(p.title, REQUEST_SENT)
    assert.equal(p.stoppedCount, 0)
    assert.equal(stopProgress(facts(null)).title, 'Nenhuma parada em andamento.')
  })

  test('the deadline is told while somebody did not stop; the list is cut, the last to stop come first', () => {
    const late = Array.from({ length: 12 }, (_, i) => entry(`l${i}`, 'listening'))
    const done = Array.from({ length: 7 }, (_, i) => entry(`d${i}`, 'stopped', { since: at(i) }))
    const p = stopProgress(facts(batchOf([...late, ...done]), {}, { softened: true }))
    assert.equal(p.note, SOFTENED)
    assert.deepEqual([p.late.length, p.more, p.lateCount, p.stoppedCount], [10, 2, 12, 7])
    assert.deepEqual(p.stopped, ['D6', 'D5', 'D4', 'D3', 'D2'])
    assert.equal(p.resume, false)
    const end = stopProgress(facts(batchOf(done, { state: 'paused' }), {}, { softened: true }))
    assert.equal(end.note, undefined)
    assert.equal(end.resume, true)
  })
})

describe('what is said', () => {
  test('each answer of an interrupt', () => {
    assert.deepEqual(interruptSaid('Ana', { state: 'stopped', proven: true }), { text: 'Ana parou.' })
    assert.deepEqual(interruptSaid('Ana', { state: 'not-busy' }), { text: 'Ana já estava parado.' })
    assert.deepEqual(interruptSaid('Ana', { state: 'sent', proven: false }), { text: 'Pedi a Ana que parasse, mas ainda não vi parar.', end: true })
    assert.deepEqual(interruptSaid('Ana', { state: 'refused', reason: 'with-user' }), { text: 'Ana não parou: alguém está digitando nele no computador.' })
    assert.deepEqual(interruptSaid('Ana', { state: 'refused', reason: 'no-conductor' }), { text: 'Não dá para interromper Ana daqui.', end: true })
    assert.equal(interruptSaid('Ana', undefined).text, 'O computador não disse se Ana parou.')
  })

  test('errors and a house that does not answer are said too', async () => {
    const h = house(error('x', 'Muitos pedidos.'), new Error('gone'), error('with-user', 'ocupado'))
    assert.equal((await interruptAgent(h.ask, 'a', 'Ana')).text, 'Ana: Muitos pedidos.')
    assert.match((await interruptAgent(h.ask, 'a', 'Ana')).text, /Não sei se Ana parou/)
    assert.equal((await endAgent(h.ask, 'a', 'Ana')).text, 'Ana não foi encerrado: ocupado')
    assert.deepEqual(h.asked[0], { t: 'ext-request', ext: 'for-agents', name: 'direct.interrupt', args: { slot: 'a' } })
    assert.deepEqual(h.asked[2], { t: 'stop', slotId: 'a' })
  })
})

describe('"Parar todos"', () => {
  test('now goes with the short deadline; refused as not implemented, once more without it', async () => {
    let h = house(ok())
    assert.deepEqual(await startStop(h.ask, true), { state: 'sent', softened: false })
    assert.deepEqual(h.asked, [{ t: 'pause-start', deadlineMs: 1000 }])
    h = house(error('not-implemented'), ok())
    assert.deepEqual(await startStop(h.ask, true), { state: 'sent', softened: true })
    assert.deepEqual(h.asked, [{ t: 'pause-start', deadlineMs: 1000 }, { t: 'pause-start' }])
    h = house(ok())
    assert.deepEqual(await startStop(h.ask, false), { state: 'sent', softened: false })
    assert.deepEqual(h.asked, [{ t: 'pause-start' }])
  })

  test('a pause that holds them all is not an error; any other refusal is told and not repeated', async () => {
    assert.deepEqual(await startStop(house(error('pause-active')).ask, true), { state: 'already' })
    assert.deepEqual(await startStop(house(error('not-implemented'), error('pause-active')).ask, true), { state: 'already' })
    for (const now of [true, false]) {
      const h = house(error('bad-request', 'ninguém'))
      assert.deepEqual(await startStop(h.ask, now), { state: 'failed', text: 'ninguém' })
      assert.equal(h.asked.length, 1)
    }
    assert.equal((await startStop(house(new Error('gone')).ask, true)).state, 'failed')
  })

  test('one question, with "Parar agora" destructive (Enter never takes one)', () => {
    assert.equal(stopAllDialog(3).title, 'Parar os 3 agentes que estão trabalhando?')
    assert.deepEqual(stopAllDialog(3).choices.map(c => [c.id, c.tone]), [['now', 'destructive'], ['gently', 'neutral']])
  })
})

describe('where it is offered', () => {
  test('nothing new in a wide window', () => {
    const rows = ['a', '-', 'b']
    assert.equal(withStopRow(rows, false, e => e === '-', () => { throw new Error('built') }), rows)
    assert.deepEqual(withStopRow(rows, true, e => e === '-', () => 'stop'), ['a', 'stop', '-', 'b'])
    assert.equal(offersStopNow(false, { kind: 'claude', turn: 'busy' }), false)
    assert.equal(offersStopNow(true, { kind: 'claude', turn: 'busy' }), true)
    assert.equal(offersStopNow(true, { kind: 'claude', turn: 'idle' }), false)
    assert.equal(offersStopNow(true, { kind: 'shell', turn: 'busy' }), false)
  })
  test('its rows are offered away from the PC', () => {
    for (const id of ['phone.stop-agents', 'phone.stop-agent']) assert.equal(offeredAfar(id), true, id)
  })
})

test('the list holds who works, sleeping desk included, and a row never trades places', () => {
  const agent = (id: string, more: object = {}) => ({ id, name: id, labels: [], busy: true, ...more })
  const order = new Map<string, number>()
  const list = (agents: ReturnType<typeof agent>[], visited: string[] = []): string[] => stopItems(agents, [], visited, T0, order, new Set()).map(x => x.ref)
  assert.deepEqual(list([agent('a', { at: T0 - 5 }), agent('b', { at: T0 - 1, deskAsleep: true }), agent('idle', { busy: false }), agent('gone', { exited: true })]), ['b', 'a'])
  assert.deepEqual(list([agent('n', { at: T0 }), agent('a', { at: T0 }), agent('b')], ['n', 'a']), ['b', 'a', 'n'])
})

// ---------- the drawer ----------

interface Stop { openStopAgents(host: unknown): void }
Object.assign(globalThis, { matchMedia: () => ({ matches: false, addEventListener() {} }) })
Object.assign(page, { querySelectorAll: () => [] })
// A second view makes the one under it inert, which the stand-in page does not know.
Object.assign(Object.getPrototypeOf(page.createElement('i')), { toggleAttribute() {} })
const { openStopAgents } = await loadView<Stop>('app/renderer/phone-stop.ts')
Object.assign(globalThis.window, { setTimeout, clearTimeout })
const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)) }

function stage(names: string[]) {
  const watchers = new Set<() => void>()
  const s = {
    busy: new Set(names), pause: null as PauseBatch | null, asked: [] as Record<string, unknown>[], toasts: [] as string[], choice: 'now', dialogs: 0,
    answer: (_body: Record<string, unknown>): unknown => ok(), watchers,
    tell: async () => { for (const fn of [...watchers]) fn(); await settle() },
  }
  const funnel = {
    agents: () => names.map(id => ({ id, name: id, labels: [], busy: s.busy.has(id) })), labels: () => [], visited: () => [], agentMark: () => undefined,
    watch: (fn: () => void) => { watchers.add(fn); return { dispose: () => { watchers.delete(fn) } } },
  }
  const host = {
    funnel, pause: () => s.pause, nameOf: (id: string) => id, busySince: () => undefined, toast: (t: { text: string }) => { s.toasts.push(t.text) },
    request: async (b: Record<string, unknown>) => { s.asked.push(b); return s.answer(b) }, ask: async () => { s.dialogs++; return { choice: s.choice, remember: false } },
  }
  return { s, host }
}
const view = (): FakeElement => page.body.querySelectorAll('.dwr-view').at(-1)!
const find = (key: string): FakeElement | undefined => view().querySelectorAll('button').find(b => b.dataset.key === key)
const shade = (): void => { page.body.querySelector('.dwr-shade')!.click() }

test('a wide window opens nothing', () => {
  page.body.classList.remove('nw')
  const { s, host } = stage(['ana'])
  openStopAgents(host)
  assert.equal(page.body.querySelectorAll('.dwr-view').length, 0)
  assert.equal(s.watchers.size, 0)
})

test('a tap interrupts once, the drawer stays and says it; closed, nothing listens', async () => {
  page.body.classList.add('nw')
  const { s, host } = stage(['ana', 'bia'])
  s.answer = () => ok({ result: { state: 'stopped', proven: true } })
  openStopAgents(host)
  assert.equal(find('all')!.textContent, 'Parar todos os 2')
  const row = find('row:agent:ana')!
  row.click()
  row.click()
  s.busy.delete('ana')
  await s.tell()
  assert.equal(s.asked.length, 1)
  assert.equal(view().querySelector('.fun-said')!.textContent, 'ana parou.')
  assert.equal(find('row:agent:ana'), undefined)
  s.busy.clear()
  await s.tell()
  assert.equal(find('all'), undefined)
  assert.match(view().textContent, /Ninguém está trabalhando agora/)
  shade()
  assert.equal(s.watchers.size, 0)
  assert.deepEqual(s.toasts, [])
})

test('"Parar todos" asks once, says it was sent until the batch comes, then how far it got', async () => {
  const { s, host } = stage(['ana', 'bia'])
  s.answer = b => ('deadlineMs' in b ? error('not-implemented') : ok())
  openStopAgents(host)
  find('all')!.click()
  find('all')!.click()
  await settle()
  assert.equal(s.dialogs, 1)
  assert.match(view().textContent, new RegExp(REQUEST_SENT))
  assert.doesNotMatch(view().textContent, /parou|pararam/)
  s.pause = batchOf([entry('ana', 'stopped-silent'), entry('bia', 'listening')])
  s.busy.delete('ana')
  await s.tell()
  assert.match(view().textContent, /1 de 2 pararam/)
  assert.ok(view().textContent.includes(SOFTENED))
  assert.ok(find('late:bia'))
  s.pause = batchOf([entry('ana', 'stopped-silent'), entry('bia', 'stopped-silent')], { state: 'paused' })
  s.busy.clear()
  await s.tell()
  assert.match(view().textContent, /2 de 2 pararam/)
  assert.ok(!view().textContent.includes(SOFTENED))
  find('resume')!.click()
  await settle()
  assert.deepEqual(s.asked.at(-1), { t: 'pause-resume' })
  shade()
  assert.equal(s.watchers.size, 0)
})

test('a refused "Parar todos" is said and goes nowhere', async () => {
  const { s, host } = stage(['ana'])
  s.answer = () => error('bad-request', 'nenhum agente em andamento para pausar')
  openStopAgents(host)
  find('all')!.click()
  await settle()
  assert.ok(find('all'))
  assert.equal(view().querySelector('.fun-said')!.textContent, 'nenhum agente em andamento para pausar')
  shade()
})
