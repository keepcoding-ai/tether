// When an impediment is to be reviewed (extensions/issues/hold-watch.ts): what the clock follows of an issue, what is due at a given
// moment, how a call is written on the record and when it goes away, and what the agents read. Pure: no clock, no disk.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { DAY_MS, dueCalls, nextCallAt, ownerLine, toLine, watchOf, writeCalls, type Call, type CallWorld } from '../../extensions/issues/hold-watch.ts'
import { endHolds } from '../../extensions/issues/hold-rules.ts'
import { reviewedBy, whenWords } from '../../extensions/issues/hold-view.ts'
import { applyItem, askQuestion, deliver, passCheck, returnDeliverable } from '../../extensions/issues/item-rules.ts'
import { applyOutline } from '../../extensions/issues/outline-rules.ts'
import { derivePlan } from '../../extensions/issues/plan-walk.ts'
import { parseIssueRef, type IssueFinder, type Stamp } from '../../extensions/issues/rules.ts'
import { emptyItems, ItemsDoc, type HoldArgs, type Watch } from '../../extensions/issues/schema.ts'

const OTHER = 'i_other64'
const find: IssueFinder = (ref) => { const r = parseIssueRef(ref); return r.id === OTHER || r.number === 64 ? { id: OTHER, number: 64, closed: false } : undefined }
const T0 = Date.parse('2026-12-12T10:00:00.000Z')
const iso = (ms: number): string => new Date(ms).toISOString()
const HOUR = 3_600_000
const at = (ms: number, by = 'a1', byName = 'ana'): Stamp => ({ by, byName, at: iso(ms), find })
const TETHER = (ms: number): Stamp => at(ms, 'user', 'tether')
const DISK: HoldArgs = { reason: 'falta espaço.', plan: 'apago', wait: { resource: 'disk', free: 20 }, review: '2h' }
const ISSUE: HoldArgs = { reason: 'depende da outra', plan: 'sigo depois', wait: { issue: '#64' }, review: '1d' }

const planned = (outline: string): ItemsDoc => applyOutline(emptyItems(at(T0)), { outline }, at(T0)).doc
const block = (doc: ItemsDoc, id: string, hold: HoldArgs, ms = T0): ItemsDoc => applyItem(doc, { ids: [id], state: 'blocked', hold }, at(ms), 'i_ab12cd3').doc
const watch = (doc: ItemsDoc, started: string | false | undefined = iso(T0)): Watch => watchOf({ started }, doc, derivePlan(doc.plan))!
const world = (now: number, over: Partial<CallWorld> = {}): CallWorld => ({ now, born: T0 - 9 * DAY_MS, closedAt: () => undefined, reachable: true, ...over })
const PEOPLE = { owner: 'ana', to: { to: 'user', toName: 'Guga' } }
const call = (doc: ItemsDoc, calls: Call[], ms: number, people: Parameters<typeof writeCalls>[2] = PEOPLE) => writeCalls(doc, calls, people, TETHER(ms))
/** Calls at `ms` for whatever is due then. */
const callDue = (doc: ItemsDoc, ms: number, over: Partial<CallWorld> = {}) => call(doc, dueCalls(watch(doc), world(ms, over)), ms)
/** A step blocked in a file older than the impediments. */
const bare = (doc: ItemsDoc, id: string): ItemsDoc => ({ ...doc, plan: doc.plan.map((i) => (i.id === id ? { ...i, state: 'blocked' as const } : i)) })

describe('what is due', () => {
  test('the deadline, not before it; then again after the same interval, counted from the last call', () => {
    const doc = block(planned('a'), 'p1', DISK)
    assert.equal(nextCallAt(watch(doc), world(T0)), T0 + 2 * HOUR)
    assert.deepEqual(dueCalls(watch(doc), world(T0 + 2 * HOUR - 1)), [])
    assert.deepEqual(dueCalls(watch(doc), world(T0 + 2 * HOUR)), [{ id: 'p1', why: 'due' }])
    // Called late, at 5 h: the next one is at 7 h.
    const { result } = callDue(doc, T0 + 5 * HOUR)
    ItemsDoc.parse(result.doc)
    assert.deepEqual(result.doc.plan[0]!.hold!.woke, { why: 'due', at: iso(T0 + 5 * HOUR), n: 1 })
    assert.deepEqual(dueCalls(watch(result.doc), world(T0 + 5 * HOUR)), [])
    assert.equal(nextCallAt(watch(result.doc), world(T0 + 5 * HOUR)), T0 + 7 * HOUR)
    assert.deepEqual(dueCalls(watch(result.doc), world(T0 + 7 * HOUR)), [{ id: 'p1', why: 'due', again: true }])
  })

  test('the awaited issue closed: at once, even after a call for the deadline, and once; reopened before the call, nothing', () => {
    const doc = block(planned('a'), 'p1', ISSUE)
    const closed = { closedAt: (id: string) => (id === OTHER ? iso(T0 + HOUR) : undefined) }
    assert.deepEqual(dueCalls(watch(doc), world(T0 + HOUR, closed)), [{ id: 'p1', why: 'issue' }])
    assert.deepEqual(dueCalls(watch(doc), world(T0 + HOUR)), [])
    const late = callDue(doc, T0 + DAY_MS).result.doc
    const after = { closedAt: () => iso(T0 + DAY_MS + HOUR) }
    const told = callDue(late, T0 + DAY_MS + HOUR, after).result.doc
    assert.deepEqual(told.plan[0]!.hold!.woke, { why: 'issue', at: iso(T0 + DAY_MS + HOUR), n: 2 })
    assert.deepEqual(dueCalls(watch(told), world(T0 + DAY_MS + 2 * HOUR, after)), [])
  })

  test('an owner who only moves the deadline after the closing is not called again for that closing', () => {
    const doc = block(planned('a'), 'p1', ISSUE)
    const closed = { closedAt: () => iso(T0 + HOUR) }
    const told = callDue(doc, T0 + HOUR, closed).result.doc
    const moved = applyItem(told, { ids: ['p1'], hold: { review: '3h' } }, at(T0 + 2 * HOUR), 'i_ab12cd3').doc
    assert.equal(moved.plan[0]!.hold!.woke, undefined)
    assert.deepEqual(dueCalls(watch(moved), world(T0 + 3 * HOUR, closed)), [])
    assert.equal(nextCallAt(watch(moved), world(T0 + 3 * HOUR, closed)), T0 + 5 * HOUR)
  })

  test('a resource that fits calls once; the calls after it go by the interval and keep the reason', () => {
    const doc = block(planned('a'), 'p1', DISK)
    const fits = new Map([['p1', 31.26]])
    assert.deepEqual(dueCalls(watch(doc), world(T0 + 1), fits), [{ id: 'p1', why: 'resource', free: 31.26 }])
    const told = call(doc, dueCalls(watch(doc), world(T0 + 1), fits), T0).result.doc
    assert.deepEqual(told.plan[0]!.hold!.woke, { why: 'resource', at: iso(T0), n: 1, free: 31.26 })
    assert.equal(callDue(told, T0 + 2 * HOUR).result.doc.plan[0]!.hold!.woke!.free, 31.26, 'the calls after it keep what was found')
    assert.deepEqual(dueCalls(watch(told), world(T0 + 1), fits), [])
    assert.deepEqual(dueCalls(watch(told), world(T0 + 2 * HOUR), fits), [{ id: 'p1', why: 'resource', again: true }])
  })

  test('with no owner to call, one call goes on the record and no other', () => {
    const doc = block(planned('a'), 'p1', DISK)
    const alone = { reachable: false }
    const told = callDue(doc, T0 + 2 * HOUR, alone).result.doc
    assert.equal(nextCallAt(watch(told), world(T0 + 9 * DAY_MS, alone)), undefined)
    assert.equal(nextCallAt(watch(told), world(T0 + 9 * DAY_MS)), T0 + 4 * HOUR, 'an owner came: he is called')
  })

  test('a call dated further ahead than its interval was written by a clock since set back: it is made again now', () => {
    const doc = callDue(block(planned('a'), 'p1', DISK), T0 + 9 * DAY_MS).result.doc
    assert.equal(dueCalls(watch(doc), world(T0 + 3 * HOUR)).length, 1)
    assert.deepEqual(dueCalls(watch(doc), world(T0 + 9 * DAY_MS - HOUR)), [], 'a small step back only waits')
  })
})

describe('stopped with nothing on the record', () => {
  const stoppedOf = (doc: ItemsDoc, started?: string | false) => watch(doc, started).stopped
  test('started, nobody working, nothing that brings it back: a day after it stopped, then daily', () => {
    const doc = planned('a\nb')
    assert.deepEqual(stoppedOf(doc), { since: iso(T0) })
    assert.equal(nextCallAt(watch(doc), world(T0)), T0 + DAY_MS)
    const { result, made } = callDue(doc, T0 + DAY_MS)
    ItemsDoc.parse(result.doc)
    assert.deepEqual(result.doc.stopped, { why: 'due', at: iso(T0 + DAY_MS), n: 1 })
    assert.deepEqual(made[0]!.first, { id: 'p1', text: 'a', bare: false })
    assert.deepEqual([result.doc.updated, result.doc.updatedBy, result.doc.rev], [doc.updated, 'a1', doc.rev + 1], 'the last change stays')
    assert.equal(nextCallAt(watch(result.doc), world(T0 + DAY_MS)), T0 + 2 * DAY_MS)
  })

  test('an old issue counts its day from when the clock first ran here', () => {
    assert.equal(nextCallAt(watch(planned('a')), world(T0 + 90 * DAY_MS, { born: T0 + 90 * DAY_MS })), T0 + 91 * DAY_MS)
  })

  test('not started, doing, a question open, a delivery waiting or returned, an impediment: not stopped', () => {
    const doc = planned('a')
    assert.equal(stoppedOf(doc, false), undefined)
    assert.equal(stoppedOf(applyItem(doc, { ids: ['p1'], state: 'doing' }, at(T0)).doc), undefined)
    assert.equal(stoppedOf(askQuestion(doc, { question: 'qual?' }, at(T0)).doc), undefined)
    const made = applyItem(doc, { add: { section: 'deliverables', text: 'a tela', passlist: ['abra'] } }, at(T0)).doc
    const delivered = deliver(passCheck(made, { check: 'c3' }, at(T0)).doc, { item: 'd2' }, at(T0)).doc
    assert.equal(stoppedOf(delivered), undefined)
    assert.equal(stoppedOf(returnDeliverable(delivered, { item: 'd2', note: 'falta' }, at(T0, 'user', 'Guga'), 'user').doc), undefined)
    assert.equal(stoppedOf(block(doc, 'p1', DISK)), undefined)
  })

  test('an old step blocked with no impediment is one, whatever else moves; its calls last until it is explained', () => {
    const doc = applyItem(bare(planned('a\nb'), 'p1'), { ids: ['p2'], state: 'doing' }, at(T0 + HOUR)).doc
    assert.deepEqual(stoppedOf(doc), { since: iso(T0) })
    const { result, made } = callDue(doc, T0 + DAY_MS)
    assert.deepEqual(made[0]!.first, { id: 'p1', text: 'a', bare: true })
    const worked = applyItem(result.doc, { ids: ['p2'], state: 'done' }, at(T0 + DAY_MS + 1)).doc
    assert.equal(worked.stopped?.n, 1, 'work on another step does not call again at once')
    assert.equal(block(worked, 'p1', DISK, T0 + DAY_MS + 2).stopped, undefined)
  })

  test('any act on the items starts the day again', () => {
    const told = callDue(planned('a\nb'), T0 + DAY_MS).result.doc
    const worked = applyItem(told, { ids: ['p1'], text: 'outro' }, at(T0 + DAY_MS + HOUR)).doc
    assert.equal(worked.stopped, undefined)
    assert.equal(nextCallAt(watch(worked), world(T0 + DAY_MS + HOUR)), T0 + 2 * DAY_MS + HOUR)
  })
})

describe('the record of a call', () => {
  test('one entry each, signed by the tether; the step, its state and its last change stay; the second one says there was no answer', () => {
    const doc = block(block(planned('a\nb'), 'p1', DISK), 'p2', { ...DISK, review: '1h' })
    const first = callDue(doc, T0 + 2 * HOUR)
    assert.deepEqual(first.result.entries.map((e) => [e.act, e.item, e.byName, e.forPerson]), [['call', 'p1', 'tether', undefined], ['call', 'p2', 'tether', undefined]])
    assert.match(first.result.entries[0]!.text, /^chamou ana para rever o impedimento de "a": o prazo para rever venceu em /)
    assert.deepEqual(first.result.doc.plan.map((i) => [i.state, i.updated, i.updatedBy]), [['blocked', iso(T0), 'a1'], ['blocked', iso(T0), 'a1']])
    assert.deepEqual(first.result.changed.map((i) => i.id), ['p1', 'p2'], 'the screen gets them')
    const second = callDue(first.result.doc, T0 + 3 * HOUR)
    assert.deepEqual(second.result.entries.map((e) => [e.item, e.text, e.forPerson]), [['p2', 'chamou ana para rever o impedimento de "b": o impedimento continua como estava desde a última chamada (chamada 2); ana não respondeu à chamada anterior', true]])
    assert.equal(callDue(second.result.doc, T0 + 4 * HOUR).result.entries.find((e) => e.item === 'p2')!.forPerson, undefined, 'from the third on, only the owner')
  })

  test('gone when the impediment changes, by the owner or the deadline by the person, and when the step leaves blocked', () => {
    const told = callDue(block(planned('a'), 'p1', DISK), T0 + 2 * HOUR).result.doc
    const now = T0 + 3 * HOUR
    const holdNow = (doc: ItemsDoc) => doc.plan[0]!.hold
    assert.equal(holdNow(applyItem(told, { ids: ['p1'], hold: { reason: 'outro' } }, at(now)).doc)!.woke, undefined)
    assert.equal(holdNow(applyItem(told, { ids: ['p1'], hold: { review: '2h' } }, at(now, 'user', 'Guga')).doc)!.woke, undefined)
    assert.equal(holdNow(applyItem(told, { ids: ['p1'], state: 'doing' }, at(now)).doc), undefined)
    assert.equal(holdNow(endHolds(told, at(now)).doc), undefined)
    assert.equal(holdNow(applyItem(told, { ids: ['p1'], text: 'x' }, at(now)).doc)!.woke?.n, 1, 'the text of the step is not its impediment')
  })
})

describe('what the agents read', () => {
  const NAMED = { number: 12, title: 'Deploy' }
  test('the owner: issue, step, reason, what happened, and the calls that go on or change it', () => {
    const doc = block(planned('migrar'), 'p1', DISK)
    const { made } = call(doc, [{ id: 'p1', why: 'resource', free: 31.26 }], T0)
    assert.equal(ownerLine(NAMED, made[0]!), '#12 "Deploy" p1: o espaço livre no disco chegou a 31,2 GB, e este passo esperava 20. O passo "migrar" está impedido por este motivo: falta espaço. '
      + 'Para pô-lo para andar: issues_item {"issue":"#12","ids":["p1"],"state":"doing"}. Se ainda não dá, mude o impedimento: issues_item {"issue":"#12","ids":["p1"],"hold":{"review":"2h"}} (cabem também reason, plan e wait).')
    assert.match(ownerLine(NAMED, call(block(planned('a'), 'p1', ISSUE), [{ id: 'p1', why: 'issue' }], T0).made[0]!), /p1: a #64, que este passo esperava, fechou\. .*"hold":\{"review":"1d"\}/)
  })

  test('the owner of a stopped issue: the step to put to go, or how the impediment is written, taken by the rules', () => {
    const line = ownerLine(NAMED, callDue(planned('a'), T0 + DAY_MS).made[0]!)
    assert.match(line, /^#12 "Deploy": a issue está parada há um dia ou mais, .* O próximo passo é p1 "a"\. Para andar: issues_item \{"issue":"#12","ids":\["p1"\],"state":"doing"\}/)
    const example = /escreva o impedimento: issues_item (\{.*\})\.$/.exec(line)![1]!
    const { issue: _no, ...args } = JSON.parse(example) as { issue: string; ids: string[]; state: 'blocked'; hold: HoldArgs }
    assert.equal(applyItem(planned('a'), args, at(T0)).doc.plan[0]!.state, 'blocked')
    assert.match(ownerLine(NAMED, callDue(bare(planned('a'), 'p1'), T0 + DAY_MS).made[0]!), /O passo p1 "a" está impedido, sem o impedimento escrito/)
    const over = applyItem(planned('a'), { ids: ['p1'], state: 'done' }, at(T0)).doc
    assert.match(ownerLine(NAMED, callDue(over, T0 + DAY_MS).made[0]!), /Não há passo do plano por fazer: .*issues_close/)
  })

  test('read says in one line what makes each impediment be reviewed, the last check and the calls made', () => {
    const names = { issue: () => 64, question: () => 'qual?' }
    const hold = block(planned('a'), 'p1', DISK).plan[0]!.hold!
    const says = (wait: typeof hold.wait): string => reviewedBy({ ...hold, wait }, names)
    assert.equal(says({ date: true }), 'o tether chama o dono no prazo')
    assert.equal(says({ issue: OTHER, number: 64 }), 'o tether chama o dono quando a #64 fechar, ou no prazo')
    assert.equal(says({ question: 'q2' }), 'o tether chama o dono quando q2 for respondida, ou no prazo')
    assert.equal(says({ resource: 'internet' }), 'o tether chama o dono quando a internet voltar, que ele mesmo checa a cada 2 minutos, ou no prazo')
    assert.equal(reviewedBy({ ...hold, woke: { why: 'due', at: iso(T0), n: 2 } }, names, { resource: 'disk', at: iso(T0), free: 3.99 }),
      `o tether chama o dono quando houver 20 GB livres, que ele mesmo checa a cada 2 minutos (última checagem ${whenWords(iso(T0))}: 3,9 GB livres), ou no prazo; já chamou 2 vezes, a última em ${whenWords(iso(T0))}, e chama de novo a cada 2 horas`)
  })

  test('whom the issue is for: the owner did not answer, or there is none', () => {
    const { made } = call(block(planned('a'), 'p1', DISK), [{ id: 'p1', why: 'due' }], T0 + 2 * HOUR)
    assert.match(toLine(NAMED, made[0]!, 'ana'), /, e ana, o dono, não respondeu à chamada anterior e foi chamado de novo\. O passo "a" .* → issues_read \{"issue":"#12","item":"p1"\}$/)
    assert.match(toLine(NAMED, made[0]!, undefined), /, e a issue não tem dono que o tether possa chamar\./)
  })
})
