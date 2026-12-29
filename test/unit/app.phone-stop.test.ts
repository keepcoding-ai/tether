// "Parar agentes" on the phone (app/renderer/phone-stop-rules.ts and phone-stop.ts): nobody is said to have stopped before
// the turn is over, who did not stop comes by importance, every answer has its words, "Parar agora" falls back to the house's deadline, and a wide window has
// nothing new.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PauseBatch, PauseEntry } from '../../src/daemon/pause.ts'
import {
  type Ask, endAgent, hastenLabel, hastenStop, interruptAgent, interruptSaid, LATE_STEP, memoryFor, NOT_CLOSED, noteInterrupt, offersStopNow, ORDERED_NOTE, type ProgressFacts, rememberStops, REQUEST_SENT, SOFTENED, type StopMemory, startStop, stopAllDialog, stopItems, stopProgress, withStopRow,
} from '../../app/renderer/phone-stop-rules.ts'
import { defaultChoice } from '../../app/renderer/dialog.ts'
import { offeredAfar } from '../../app/renderer/afar-offer.ts'
import { type FakeElement, loadView, page } from './support/channel-dom.ts'

const T0 = Date.parse('2026-12-29T12:00:00Z')
const at = (s: number): string => new Date(T0 + s * 1000).toISOString()
const entry = (slotId: string, state: PauseEntry['state'], more: Partial<PauseEntry> & { seen?: 'stopped' | 'working' | 'unread' } = {}): PauseEntry => ({ slotId, kind: 'claude', state, since: at(0), history: [], ...more })
const batchOf = (entries: PauseEntry[], more: Partial<PauseBatch> = {}): PauseBatch => ({ v: 1, id: 'p-1', createdAt: at(0), state: 'pausing', scope: 'all', entries, ...more })
const facts = (batch: PauseBatch | null, busy: Record<string, number | undefined> = {}, more: Partial<ProgressFacts> = {}, kept?: StopMemory): ProgressFacts => {
  const f = {
    batch, waiting: false, softened: false, busy: new Map(Object.entries(busy).map(([id, since]) => [id, { name: id.toUpperCase(), ...(since !== undefined ? { since } : {}) }])),
    nameOf: (id: string) => id.toUpperCase(), going: new Set<string>(), now: T0 + 1000, limit: LATE_STEP, ...more,
  }
  const memory = memoryFor(kept, batch)
  if (memory && batch) rememberStops(memory, { ...f, batch })
  return { confirmed: memory?.confirmed ?? new Set(), ...f }
}
/** Answers in turn, and keeps what was asked. */
const house = (...answers: unknown[]): { ask: Ask; asked: unknown[] } => {
  const asked: unknown[] = []
  return { asked, ask: (async (body: unknown) => { asked.push(body); const a = answers.shift(); if (a instanceof Error) throw a; return a }) as Ask }
}
const error = (code: string, message = 'recusado'): unknown => ({ t: 'error', id: 0, code, message })
const ok = (more: object = {}): unknown => ({ t: 'ok', id: 0, ...more })

describe('how far a stop got', () => {
  test('confirmed is who said so; closed at the deadline is only ordered; at work is late', () => {
    const p = stopProgress(facts(batchOf([entry('a', 'stopped'), entry('b', 'stopped-silent', { interruptedAt: at(0) }), entry('c', 'listening'), entry('d', 'stopped-silent')]), { c: 0, d: T0 + 5 }))
    assert.equal(p.title, '1 de 4 confirmou que parou')
    assert.deepEqual(p.late.map(x => [x.name, x.why]), [['D', 'Voltou a trabalhar'], ['C', 'Pedido enviado']])
    assert.deepEqual([p.confirmed, p.ordered], [['A'], ['B']])
  })

  test('262 closed at the deadline: none confirmed, all ordered; one back at work is late', () => {
    const batch = batchOf(Array.from({ length: 262 }, (_, i) => entry(`a${i}`, 'stopped-silent', { interruptedAt: at(0) })), { state: 'paused' })
    const p = stopProgress(facts(batch))
    assert.deepEqual([p.title, p.lateCount, p.orderedCount, p.ordered.length, p.confirmedCount, p.resume], ['0 de 262 confirmaram que pararam', 0, 262, 5, 0, true])
    const again = stopProgress(facts(batch, { a7: T0 + 5 }))
    assert.deepEqual([again.late.map(x => x.id), again.orderedCount], [['a7'], 261])
  })

  test('a turn that ended before the deadline stays confirmed past it, until it is busy again', () => {
    const before = batchOf([entry('a', 'listening', { deadlineAt: at(300) }), entry('b', 'listening', { deadlineAt: at(300) })])
    const after = batchOf([entry('a', 'stopped-silent'), entry('b', 'stopped-silent')])
    const memory = memoryFor(undefined, before)!
    const read = (batch: PauseBatch, busy: Record<string, number>, now: number) => stopProgress(facts(batch, busy, { now }, memory))
    assert.deepEqual(read(before, { b: T0 }, T0 + 1000).confirmed, ['A'])
    const p = read(after, {}, T0 + 301_000)
    assert.deepEqual([p.title, p.confirmed, p.ordered], ['1 de 2 confirmou que parou', ['A'], ['B']])
    assert.equal(read(after, { a: T0 + 302_000 }, T0 + 303_000).lateCount, 1)
    assert.deepEqual(read(after, {}, T0 + 304_000).confirmed, [])
    assert.equal(memoryFor(memory, batchOf([], { id: 'p-2' }))!.confirmed.size, 0)
    assert.equal(memoryFor(memory, null), undefined)
  })

  test('a turn closed at the deadline is not confirmed while the house has not closed its entry yet', () => {
    const p = stopProgress(facts(batchOf([entry('a', 'listening', { deadlineAt: at(1) })]), {}, { now: T0 + 1000 }))
    assert.deepEqual([p.title, p.orderedCount], ['0 de 1 confirmou que parou', 1])
  })

  test('an interrupt says whether the stop was seen: unproven is not confirmed, not even while it goes', () => {
    const batch = batchOf([entry('a', 'listening'), entry('b', 'stopped-silent')])
    const memory = memoryFor(undefined, batch)!
    const read = (busy: Record<string, number> = {}, more: Partial<ProgressFacts> = {}) => stopProgress(facts(batch, busy, more, memory))
    assert.equal(read({}, { going: new Set(['a']) }).confirmedCount, 0)
    noteInterrupt(memory, 'a', false, T0)
    noteInterrupt(memory, 'b', true, T0)
    assert.deepEqual([read().ordered, read().confirmed], [['A'], ['B']])
    read({ a: T0 }) // the same turn, told late
    assert.deepEqual(read().ordered, ['A'])
    read({ a: T0 + 9 })
    assert.deepEqual(read().confirmed, ['A', 'B'])
  })

  test('who went back to work after stopping is interrupted by the house unseen: not confirmed again', () => {
    assert.equal(stopProgress(facts(batchOf([entry('a', 'stopped', { rewoken: 1 })]))).orderedCount, 1)
    const batch = batchOf([entry('a', 'stopped', { since: at(60) }), entry('b', 'stopped', { since: at(60) })])
    const memory = memoryFor(undefined, batch)!
    stopProgress(facts(batch, { a: T0 + 61_000, b: T0 }, {}, memory))
    const p = stopProgress(facts(batch, {}, {}, memory))
    assert.deepEqual([p.ordered, p.confirmed], [['A'], ['B']])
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
    assert.equal(stopProgress(facts(batchOf(entries), busy)).title, '1 de 2 confirmou que parou')
    assert.deepEqual(stopProgress(facts(batchOf(entries), busy)).late.map(x => x.id), ['n'])
    assert.equal(stopProgress(facts(batchOf(entries, { scope: 'list' }), busy)).title, 'O agente parou')
  })

  test('before the batch comes, only that it was sent, even over an older pause', () => {
    const p = stopProgress(facts(batchOf([entry('a', 'stopped')]), {}, { waiting: true }))
    assert.equal(p.title, REQUEST_SENT)
    assert.equal(p.confirmedCount + p.orderedCount, 0)
    assert.equal(stopProgress(facts(null)).title, 'Nenhuma parada em andamento.')
  })

  test('the deadline is told while somebody did not stop; the list is cut, the last to stop come first', () => {
    const late = Array.from({ length: 12 }, (_, i) => entry(`l${i}`, 'listening'))
    const done = Array.from({ length: 7 }, (_, i) => entry(`d${i}`, 'stopped', { since: at(i) }))
    const p = stopProgress(facts(batchOf([...late, ...done]), Object.fromEntries(late.map(e => [e.slotId, T0])), { softened: true }))
    assert.equal(p.note, SOFTENED)
    assert.deepEqual([p.late.length, p.more, p.lateCount, p.confirmedCount], [5, 7, 12, 7])
    assert.deepEqual(p.confirmed, ['D6', 'D5', 'D4', 'D3', 'D2'])
    assert.equal(p.resume, false)
    const end = stopProgress(facts(batchOf(done, { state: 'paused' }), {}, { softened: true }))
    assert.equal(end.note, undefined)
    assert.equal(end.resume, true)
  })

  test('of 300, the five that matter most, in an order an interrupt on its way does not change', () => {
    const entries = Array.from({ length: 293 }, (_, i) => entry(`w${String(i).padStart(3, '0')}`, 'listening'))
    const busy: Record<string, number | undefined> = Object.fromEntries(entries.map((e, i) => [e.slotId, T0 - i]))
    entries.push(entry('ending', 'stopped', { since: at(60) }), entry('typing', 'delivered', { withUser: true }), entry('asked', 'preparing', { more: { minutes: 5, at: at(0) } }), entry('again', 'stopped-silent'))
    Object.assign(busy, { ending: T0 - 9e6, typing: T0 - 10, asked: T0 - 20, again: T0 + 5, newB: undefined, newA: undefined, newOld: T0 - 1 })
    const read = (more: Partial<ProgressFacts> = {}) => stopProgress(facts(batchOf(entries), busy, more))
    const p = read()
    assert.deepEqual([p.late.length, p.more, p.lateCount, p.hasten], [5, 295, 300, true])
    assert.deepEqual(p.late.map(x => x.id), ['again', 'newOld', 'newA', 'newB', 'asked'])
    const all = read({ limit: 300 }).late.map(x => x.id)
    assert.deepEqual(all.slice(5, 8), ['typing', 'w292', 'w291'])
    assert.equal(all.at(-1), 'ending')
    const going = read({ limit: 300, going: new Set(['newA', 'w100']) }).late
    assert.deepEqual(going.map(x => x.id), all)
    assert.equal(going[2]!.why, 'Parando…')
  })

  test('a turn that ended counts at once, before the house closes its entry; resuming waits for the house', () => {
    const p = stopProgress(facts(batchOf([entry('a', 'listening'), entry('b', 'preparing', { since: at(9) }), entry('c', 'stopped')])))
    assert.deepEqual([p.title, p.lateCount, p.hasten, p.resume, p.note], ['Todos os 3 pararam', 0, false, false, NOT_CLOSED])
    assert.equal(p.confirmed[0], 'B')
    assert.equal(stopProgress(facts(batchOf([entry('a', 'listening'), entry('b', 'listening')]), { b: T0 })).note, undefined)
    assert.equal(stopProgress(facts(batchOf([entry('a', 'listening')], { state: 'resuming' }))).note, undefined)
    assert.equal(stopProgress(facts(batchOf([entry('a', 'queued')]))).lateCount, 1)
  })

  test('nobody is hurried while the agents are being resumed', () => {
    assert.equal(stopProgress(facts(batchOf([entry('a', 'stopped')], { state: 'resuming' }), { a: T0 + 5 })).hasten, false)
  })
})

describe('what tetherd saw on the screen after its order', () => {
  type Seen = 'stopped' | 'working' | 'unread' | undefined
  const ordered = (id: string, seen: Seen, more: Partial<PauseEntry> = {}): PauseEntry => entry(id, 'stopped-silent', { interruptedAt: at(0), ...(seen ? { seen } : {}), ...more })
  const DISOBEYED = 'Não obedeceu à ordem de parar'
  /** One batch read again and again with the same memory. */
  const watch = () => {
    const memory = memoryFor(undefined, batchOf([]))!
    const read = (entries: PauseEntry[], busy: Record<string, number | undefined> = {}, more: Partial<ProgressFacts> = {}) => {
      const p = stopProgress(facts(batchOf(entries), busy, more, memory))
      return { late: p.late.map(x => x.why), ordered: p.ordered, confirmed: p.confirmed }
    }
    return { memory, read }
  }
  const LATE = { late: [DISOBEYED], ordered: [], confirmed: [] }
  const ORDERED = { late: [], ordered: ['A'], confirmed: [] }
  const CONFIRMED = { late: [], ordered: [], confirmed: ['A'] }

  test('of 172, 163 stopped, 6 go on and 3 could not be read; all seen stopped is all of them', () => {
    const seen = (i: number): Seen => (i < 163 ? 'stopped' : i < 169 ? 'working' : 'unread')
    const p = stopProgress(facts(batchOf(Array.from({ length: 172 }, (_, i) => ordered(`a${i}`, seen(i))), { state: 'paused' })))
    assert.deepEqual([p.title, p.confirmedCount, p.lateCount, p.orderedCount, p.hasten], ['163 de 172 confirmaram que pararam', 163, 6, 3, true])
    assert.equal(stopProgress(facts(batchOf(Array.from({ length: 172 }, (_, i) => ordered(`a${i}`, 'stopped'))))).title, 'Todos os 172 pararam')
  })

  test('who ignored the order comes first, before its busy state arrives and after', () => {
    const entries = [entry('w', 'listening'), ordered('back', undefined), ordered('a', 'working')]
    const busy = { w: T0, back: T0 - 9000, n: T0 - 9000 }
    for (const b of [busy, { ...busy, a: T0 + 5000 }]) {
      const p = stopProgress(facts(batchOf(entries), b))
      assert.deepEqual([p.late[0], p.lateCount], [{ id: 'a', name: 'A', why: DISOBEYED }, 4])
    }
  })

  test('working and then stopped; a new order forgets what was seen', () => {
    const { read } = watch()
    assert.deepEqual(read([ordered('a', undefined)]), ORDERED)
    assert.deepEqual(read([ordered('a', 'working')], { a: T0 + 5 }), LATE)
    assert.deepEqual(read([ordered('a', 'working')]), LATE)
    assert.deepEqual(read([ordered('a', 'stopped')]), CONFIRMED)
    assert.deepEqual(read([ordered('a', 'stopped')], { a: T0 + 9 }).late, ['Voltou a trabalhar'])
    assert.deepEqual(read([ordered('a', undefined, { rewoken: 1 })]), ORDERED)
    assert.deepEqual(read([ordered('a', 'unread', { rewoken: 1 })]), ORDERED)
  })

  test('one that said it was done and was ordered again waits for the look', () => {
    const { read } = watch()
    const done = (seen: Seen): PauseEntry => entry('a', 'stopped', seen ? { seen } : {})
    assert.deepEqual(read([done('stopped')]), CONFIRMED)
    assert.deepEqual(read([done('stopped')], { a: T0 + 5 }).late, ['Voltou a trabalhar'])
    assert.deepEqual(read([done('stopped')]), CONFIRMED)
    assert.deepEqual(read([done(undefined)]), ORDERED)
    assert.deepEqual(read([done('unread')]), ORDERED)
  })

  test('between an interrupt and a look, the newer one tells', () => {
    let { memory, read } = watch()
    read([ordered('a', undefined)])
    noteInterrupt(memory, 'a', false, T0)
    assert.deepEqual(read([ordered('a', undefined)]), ORDERED)
    assert.deepEqual(read([ordered('a', 'stopped')]), CONFIRMED)
    noteInterrupt(memory, 'a', false, T0 + 9)
    assert.deepEqual(read([ordered('a', 'stopped')]), ORDERED);
    ({ memory, read } = watch())
    assert.deepEqual(read([ordered('a', 'working')], { a: T0 + 5 }), LATE)
    noteInterrupt(memory, 'a', true, T0 + 5)
    assert.deepEqual(read([ordered('a', 'working')]), CONFIRMED)
    assert.deepEqual(read([ordered('a', undefined)]), CONFIRMED)
    assert.deepEqual(read([ordered('a', 'unread')]), CONFIRMED)
    assert.deepEqual(read([ordered('a', 'working')]), LATE)
  })
})

describe('what is said', () => {
  test('each answer of an interrupt', () => {
    assert.deepEqual(interruptSaid('Ana', { state: 'stopped', proven: true }), { text: 'Ana parou.' })
    assert.deepEqual(interruptSaid('Ana', { state: 'stopped', proven: false }), { text: 'Mandei Ana parar, mas a tela dele não confirmou.', end: true })
    assert.deepEqual(interruptSaid('Ana', { state: 'not-busy' }), { text: 'Ana já estava parado.' })
    assert.deepEqual(interruptSaid('Ana', { state: 'sent', proven: false }), { text: 'Pedi a Ana que parasse, mas ainda não vi parar.', end: true })
    assert.deepEqual(interruptSaid('Ana', { state: 'refused', reason: 'with-user' }), { text: 'Ana não parou: alguém está digitando nele no computador.' })
    assert.deepEqual(interruptSaid('Ana', { state: 'refused', reason: 'no-conductor' }), { text: 'Não dá para interromper Ana daqui.', end: true })
    assert.equal(interruptSaid('Ana', undefined).text, 'O computador não disse se Ana parou.')
  })

  test('only an explicit `proven: false` is a stop not seen; an older portal leaves it out', async () => {
    const h = house(ok({ result: { state: 'stopped', proven: true } }), ok({ result: { state: 'stopped' } }), ok({ result: { state: 'stopped', proven: false } }), ok({ result: { state: 'sent', proven: false } }), ok({ result: { state: 'sent' } }))
    const say = () => interruptAgent(h.ask, 'a', 'Ana')
    assert.deepEqual(await say(), { text: 'Ana parou.', seen: true })
    assert.deepEqual(await say(), { text: 'Ana parou.', seen: true })
    assert.deepEqual(await say(), { text: 'Mandei Ana parar, mas a tela dele não confirmou.', end: true, seen: false })
    assert.deepEqual(await say(), { text: 'Pedi a Ana que parasse, mas ainda não vi parar.', end: true, seen: false })
    assert.deepEqual(await say(), { text: 'Pedi a Ana que parasse, mas ainda não vi parar.', end: true })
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

  test('hurrying goes once, whatever the answer, and says what came of it', async () => {
    assert.deepEqual([hastenLabel(1), hastenLabel(7)], ['Parar já o que falta', 'Parar já os 7 que faltam'])
    const cannot = 'Não deu para apressar os que faltam de uma vez. Toque em Parar já em cada um.'
    const cases: [unknown, number, boolean, string][] = [
      [ok(), 7, true, 'Pedi que os 7 parem agora.'], [ok(), 1, true, 'Pedi que ele pare agora.'],
      [error('pause-active'), 7, false, cannot], [error('not-implemented'), 7, false, cannot], [error('bad-request', 'não deu'), 7, false, 'não deu'],
      [new Error('gone'), 7, false, 'O computador não respondeu. Não sei se o pedido chegou.'],
    ]
    for (const [answer, n, taken, text] of cases) {
      const h = house(answer)
      assert.deepEqual(await hastenStop(h.ask, n), { ok: taken, text })
      assert.deepEqual(h.asked, [{ t: 'pause-start', deadlineMs: 1000 }])
    }
  })

  test('one question, with "Parar agora" first and the default', () => {
    assert.equal(stopAllDialog(3).title, 'Parar os 3 agentes que estão trabalhando?')
    assert.deepEqual(stopAllDialog(3).choices.map(c => [c.id, c.tone]), [['now', 'neutral'], ['gently', 'neutral']])
    assert.equal(stopAllDialog(3).tone, 'danger')
    assert.equal(defaultChoice(stopAllDialog(3)), 'now')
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
  assert.match(view().textContent, /0 de 2 confirmaram que pararam/)
  assert.ok(view().textContent.includes(SOFTENED))
  assert.ok(find('late:bia'))
  s.pause = batchOf([entry('ana', 'stopped-silent'), entry('bia', 'stopped-silent')], { state: 'paused' })
  s.busy.clear()
  await s.tell()
  assert.match(view().textContent, /0 de 2 confirmaram que pararam/)
  assert.ok(view().textContent.includes(`Receberam a ordem de parar · 2${ORDERED_NOTE}anabia`))
  assert.doesNotMatch(view().textContent, /Confirmaram que pararam ·/)
  assert.ok(!view().textContent.includes(SOFTENED))
  find('resume')!.click()
  await settle()
  assert.deepEqual(s.asked.at(-1), { t: 'pause-resume' })
  shade()
  assert.equal(s.watchers.size, 0)
})

test('over a gentle pause, "Parar todos" goes to how far it got, and who is missing is hurried with one tap and no question', async () => {
  const names = Array.from({ length: 7 }, (_, i) => `a${i}`)
  const { s, host } = stage(names)
  s.pause = batchOf(names.map(n => entry(n, 'listening')))
  s.answer = () => error('pause-active')
  openStopAgents(host)
  find('all')!.click()
  await settle()
  assert.deepEqual(s.asked, [{ t: 'pause-start', deadlineMs: 1000 }])
  assert.match(view().textContent, /Ainda não pararam · 7/)
  assert.equal(find('more')!.textContent, 'Mostrar mais 2')
  let reply = (_: unknown): void => {}
  s.answer = () => new Promise(r => { reply = r })
  assert.equal(find('late-all')!.textContent, 'Parar já os 7 que faltam')
  find('late-all')!.click()
  await settle()
  assert.equal(find('late-all')!.textContent, 'Enviando o pedido…')
  assert.equal(find('late-all')!.disabled, true)
  reply(ok())
  await settle()
  assert.equal(s.dialogs, 1)
  assert.equal(s.asked.length, 2)
  assert.equal(view().querySelector('.fun-said')!.textContent, 'Pedi que os 7 parem agora.')
  assert.equal(find('late-all')!.disabled, false)
  find('more')!.click()
  assert.equal(find('more'), undefined)
  s.busy.clear()
  await s.tell()
  assert.equal(find('late-all'), undefined)
  assert.ok(view().textContent.includes(NOT_CLOSED))
  shade()
  assert.equal(s.watchers.size, 0)
})

test('"Parar já" with the stop not seen: the agent goes to who was only ordered, and the list says the same title', async () => {
  const { s, host } = stage(['ana', 'bia'])
  s.pause = batchOf([entry('ana', 'listening'), entry('bia', 'listening')])
  s.answer = () => ok({ result: { state: 'stopped', proven: false } })
  openStopAgents(host)
  assert.match(find('progress')!.textContent, /0 de 2 confirmaram que pararam/)
  find('progress')!.click()
  find('late:ana')!.click()
  s.busy.clear()
  await s.tell()
  assert.match(view().textContent, /1 de 2 confirmou que parou/)
  assert.ok(view().textContent.includes(`Receberam a ordem de parar · 1${ORDERED_NOTE}anaConfirmaram que pararam · 1bia`))
  shade()
  assert.equal(s.watchers.size, 0)
})

test('an interrupt answered after the look came in is newer than it, even with nothing drawn in between', async () => {
  const { s, host } = stage(['ana'])
  const seen = (x: 'working' | 'stopped'): PauseBatch => batchOf([entry('ana', 'stopped-silent', { seen: x })], { id: 'p-look' })
  s.pause = seen('working')
  s.answer = () => { s.pause = seen('stopped'); s.busy.clear(); return ok({ result: { state: 'stopped', proven: false } }) }
  openStopAgents(host)
  find('progress')!.click()
  find('late:ana')!.click()
  await settle()
  assert.match(view().textContent, /0 de 1 confirmou que parou/)
  shade()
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
