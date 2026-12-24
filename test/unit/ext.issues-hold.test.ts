// The impediment of a blocked plan step (extensions/issues/hold-rules.ts and hold-view.ts): what blocking asks for, how it changes,
// how it goes away without losing its history, how an old blocked step reads, and which one the summary shows.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { endHolds } from '../../extensions/issues/hold-rules.ts'
import { dueWords, everyWords, holdOf, holdWords, impededBy, NO_REASON, stepsByQuestion,stepsWords, whenWords } from '../../extensions/issues/hold-view.ts'
import { applyItem, askQuestion, deliver, passCheck, resolveQuestion, returnDeliverable } from '../../extensions/issues/item-rules.ts'
import { applyOutline } from '../../extensions/issues/outline-rules.ts'
import type { ActResult } from '../../extensions/issues/plan-rules.ts'
import { derivePlan } from '../../extensions/issues/plan-walk.ts'
import { closeIssue, IssueError, noticesOf, openIssue, parseIssueRef, summaryOf, type IssueFinder, type Stamp } from '../../extensions/issues/rules.ts'
import { emptyItems, ItemsDoc, Summary, type HoldArgs, type Issue } from '../../extensions/issues/schema.ts'

const SELF = 'i_ab12cd3'
const OTHERS = [{ id: SELF, number: 12, closed: false }, { id: 'i_other64', number: 64, closed: false }, { id: 'i_done065', number: 65, closed: true }]
const find: IssueFinder = (ref) => { const r = parseIssueRef(ref); return OTHERS.find((o) => o.id === r.id || o.number === r.number) }
const AT = '2026-12-12T10:00:00.000Z'
const ANA: Stamp = { by: 'a1', byName: 'ana', at: AT, find }
const LATER: Stamp = { by: 'b1', byName: 'bia', at: '2026-12-12T11:00:00.000Z', find }
const GUGA: Stamp = { by: 'user', byName: 'Guga', at: AT, find }
const DISK: HoldArgs = { reason: 'falta espaço', plan: 'apago os builds velhos', wait: { resource: 'disk', free: 20 } }

const planned = (outline: string): ItemsDoc => applyOutline(emptyItems(ANA), { outline }, ANA).doc
const block = (doc: ItemsDoc, id: string, hold?: HoldArgs, stamp = ANA) => applyItem(doc, { ids: [id], state: 'blocked', ...(hold ? { hold } : {}) }, stamp, SELF)
const change = (doc: ItemsDoc, id: string, hold: HoldArgs, stamp = LATER) => applyItem(doc, { ids: [id], hold }, stamp, SELF)
const step = (doc: ItemsDoc, id = 'p1') => doc.plan.find((i) => i.id === id)!
/** Passes each check of a deliverable and delivers it. */
const give = (doc: ItemsDoc, id: string, stamp: Stamp): ActResult => deliver(doc.deliverables.find((d) => d.id === id)!.passlist.reduce((now, c) => passCheck(now, { check: c.id }, stamp).doc, doc), { item: id }, stamp)
/** The message of the refusal, checked to have the code. */
function refusal(run: () => unknown, code = 'bad-hold'): string {
  try { run() } catch (e) {
    assert.ok(e instanceof IssueError, String(e))
    assert.equal(e.code, code, e.message)
    return e.message
  }
  return assert.fail('it was accepted')
}

describe('blocking a step', () => {
  test('the record: reason, way, plan, wait, deadline and who; the file takes it', () => {
    const r = block(planned('a'), 'p1', { ...DISK, review: '30m' })
    ItemsDoc.parse(r.doc)
    assert.deepEqual(step(r.doc).hold, {
      reason: 'falta espaço', way: 'agent', plan: 'apago os builds velhos', wait: { resource: 'disk', free: 20 }, review: '2026-12-12T10:30:00.000Z', every: 30, by: 'a1', byName: 'ana', at: AT,
    })
    assert.deepEqual(r.entries.map((e) => [e.act, e.item, e.text]), [['state', 'p1', `marcou "a" como impedido: falta espaço; espera 20 GB livres no disco; rever até ${whenWords('2026-12-12T10:30:00.000Z')}`]])
  })

  test('with nothing, one refusal names everything and shows how; nothing changes', () => {
    const doc = planned('a')
    assert.equal(refusal(() => block(doc, 'p1')), 'p1 "a" não foi impedido: impedir um passo pede motivo, saída e prazo para rever. '
      + 'Falta: reason (o motivo, em uma linha); plan (como você vai resolver; só se dispensa quando wait é uma pergunta desta issue, para quem ela é); '
      + 'wait (o que se espera, um só: {"issue":"#64"}, {"question":"q3"}, {"resource":"disk","free":20}, {"resource":"internet"} ou {"date":true}). '
      + 'Exemplo: issues_item {"issue":"#12","ids":["p1"],"state":"blocked","hold":{"reason":"falta espaço no disco","plan":"apago os builds velhos e sigo","wait":{"resource":"disk","free":20},"review":"2h"}}. Nada foi gravado.')
    assert.equal(step(doc).state, 'planned')
  })

  test('what is missing and what does not fit come together', () => {
    const doc = planned('a')
    const all = refusal(() => block(doc, 'p1', { reason: ' ', wait: { resource: 'disk' }, review: 'amanhã' }))
    for (const words of [/Falta: reason/, /plan \(/, /wait\.free \(/, /Não serve: review: veio "amanhã"/]) assert.match(all, words)
    assert.match(refusal(() => block(doc, 'p1', { ...DISK, wait: { date: true } })), /Falta: review \(/, 'a date has no deadline to suggest')
    assert.match(refusal(() => block(doc, 'p1', { ...DISK, wait: { date: true, resource: 'internet' } })), /vieram resource e date/)
    assert.match(refusal(() => block(doc, 'p1', { ...DISK, wait: { resource: 'internet', free: 3 } })), /wait\.free: só vale/)
    assert.match(refusal(() => block(doc, 'p1', { ...DISK, wait: { resource: 'memory', free: 0 } })), /wait\.free: veio 0/)
    assert.match(refusal(() => block(doc, 'p1', { ...DISK, reason: 'x'.repeat(501) })), /Não serve: reason: tem 501/)
  })

  test('the ways out: a question with no plan is for whom the issue is for; with a plan, and any other wait, it is the agent\'s', () => {
    const doc = askQuestion(planned('a'), { question: 'Qual cor?' }, ANA).doc
    const way = (hold: HoldArgs): string => step(block(doc, 'p1', hold).doc).hold!.way
    assert.equal(way({ reason: 'r', wait: { question: 'q2' } }), 'to')
    assert.equal(way({ reason: 'r', plan: 'a Bia responde', wait: { question: 'q2' } }), 'agent')
    assert.equal(way({ reason: 'r', plan: 'sigo depois', wait: { issue: '#64' } }), 'agent')
    assert.match(refusal(() => block(doc, 'p1', { reason: 'r', wait: { issue: '#64' } })), /Falta: plan/)
  })

  test('the deadline: suggested by what it waits for, or given as a duration, a day or a moment', () => {
    const doc = askQuestion(planned('a'), { question: 'Qual?' }, ANA).doc
    const due = (hold: HoldArgs): [string, number] => { const h = step(block(doc, 'p1', { reason: 'r', plan: 'p', ...hold }).doc).hold!; return [h.review, h.every] }
    const DAY = ['2026-12-13T10:00:00.000Z', 1440]
    assert.deepEqual(due({ wait: { question: 'q2' } }), DAY)
    assert.deepEqual(due({ wait: { issue: 64 } }), DAY)
    assert.deepEqual(due({ wait: { resource: 'internet' } }), ['2026-12-12T12:00:00.000Z', 120])
    const date = (review: string): [string, number] => due({ wait: { date: true }, review })
    assert.deepEqual(date('1d'), DAY)
    assert.deepEqual(date(' 2 h '), ['2026-12-12T12:00:00.000Z', 120])
    assert.deepEqual(date('1m'), ['2026-12-12T10:01:00.000Z', 1])
    assert.deepEqual(date('2026-12-13'), ['2026-12-13T00:00:00.000Z', 840])
    assert.deepEqual(date('2026-12-12T10:00:00-01:00'), ['2026-12-12T11:00:00.000Z', 60])
    assert.equal(date('30d')[1], 43_200)
    const bad = (review: string, words: RegExp): void => assert.match(refusal(() => date(review)), words, review)
    bad('2026-12-11', /já passou/)
    bad('0m', /menos de 1 minuto/)
    bad('2026-12-12T10:00:30Z', /menos de 1 minuto/)
    bad('31d', /passa de 30 dias/)
    bad('logo', /veio "logo"/)
    bad('', /o prazo se muda, não se tira/)
  })

  test('what it points to is checked: the other issue and the question, open and there', () => {
    const doc = resolveQuestion(askQuestion(planned('a'), { question: 'Qual?' }, ANA).doc, { item: 'q2', answer: 'x' }, GUGA).doc
    const wait = (w: NonNullable<HoldArgs['wait']>): string => refusal(() => block(doc, 'p1', { reason: 'r', plan: 'p', wait: w }))
    assert.match(wait({ issue: '#99' }), /não existe a issue #99/)
    assert.match(wait({ issue: 12 }), /#12 é esta mesma issue/)
    assert.match(wait({ issue: 'i_done065' }), /#65 já está encerrada/)
    assert.match(wait({ issue: 'xx' }), /não é uma referência de issue/)
    assert.match(wait({ question: 'q9' }), /q9 não é uma pergunta desta issue/)
    assert.match(wait({ question: 'q2' }), /q2 já foi respondida/)
    assert.deepEqual(step(block(doc, 'p1', { reason: 'r', plan: 'p', wait: { issue: 'tether://issue/i_other64' } }).doc).hold!.wait, { issue: 'i_other64', number: 64 })
  })

  test('one step at a time, only a leaf, only with `blocked`, only by an agent; a step is not born blocked', () => {
    const doc = planned('M\n  a\n  b')
    assert.match(refusal(() => applyItem(doc, { ids: ['p2', 'p3'], state: 'blocked', hold: DISK }, ANA)), /um por vez/)
    refusal(() => block(doc, 'p1', DISK), 'group-state')
    refusal(() => change(doc, 'p1', DISK), 'group-state')
    assert.match(refusal(() => change(doc, 'p2', DISK), 'bad-state'), /a fazer.*state blocked/)
    refusal(() => applyItem(doc, { ids: ['p2'], state: 'doing', hold: DISK }, ANA), 'bad-arg')
    refusal(() => block(doc, 'p2', DISK, GUGA), 'agent-only')
    assert.match(refusal(() => applyItem(doc, { add: { section: 'plan', text: 'c', state: 'blocked' } }, ANA)), /não nasce impedido.*issues_item/)
  })
})

describe('a question that holds a step', () => {
  const ask = (doc: ItemsDoc, a: Partial<Parameters<typeof askQuestion>[1]> = {}, stamp = ANA) => askQuestion(doc, { question: 'Qual cor?', holds: 'p1', ...a }, stamp, SELF)
  const held = (doc: ItemsDoc, q = 'q2'): string[] => (stepsByQuestion(doc.plan).get(q) ?? []).map((s) => s.id)

  test('one write asks and blocks: the way is whom the issue is for, the reason is the question\'s text, the deadline is suggested', () => {
    const doc = planned('a')
    const r = ask(doc)
    ItemsDoc.parse(r.doc)
    assert.equal(r.doc.rev, doc.rev + 1)
    assert.deepEqual(step(r.doc).hold, { reason: 'Qual cor?', way: 'to', wait: { question: 'q2' }, review: '2026-12-13T10:00:00.000Z', every: 1440, by: 'a1', byName: 'ana', at: AT })
    assert.deepEqual(r.entries.map((e) => [e.act, e.item, e.waits]), [['add', 'q2', undefined], ['state', 'p1', 'q2']])
    const said = step(ask(doc, { reason: 'a marca mudou', review: '2h' }).doc).hold!
    assert.deepEqual([said.reason, said.every], ['a marca mudou', 120])
  })

  test('a step already impeded changes to wait for it, and the activity says so; the agent\'s plan leaves', () => {
    const doc = block(planned('a'), 'p1', DISK).doc
    const r = ask(doc, {}, LATER)
    const { hold } = step(r.doc)
    assert.deepEqual([hold!.way, hold!.plan, hold!.wait, hold!.reason, hold!.review, hold!.byName], ['to', undefined, { question: 'q2' }, 'Qual cor?', step(doc).hold!.review, 'ana'])
    assert.match(r.entries[1]!.text, /^mudou o impedimento de "a" \(motivo, saída, espera\): Qual cor\?; espera a resposta de q2 "Qual cor\?"/)
    assert.equal(r.entries[1]!.waits, 'q2')
  })

  test('refused, nothing is written, the question included', () => {
    const doc = planned('M\n  a\n  x b')
    const no = (a: Parameters<typeof ask>[1], c: string, stamp = ANA): string => refusal(() => ask(doc, a, stamp), c)
    no({ holds: 'p1' }, 'group-state')
    assert.match(no({ holds: 'p3' }, 'bad-state'), /p3 "b" está feito.*Nada foi gravado/)
    assert.match(no({ holds: 'p2', review: '40d' }, 'bad-hold'), /Não serve: review: o prazo passa de 30 dias.*Exemplo: issues_ask \{"issue":"#12","question":"Qual cor\?","holds":"p2"/)
    assert.match(no({ holds: 'p2', reason: ' ' }, 'bad-hold'), /Falta: reason/)
    no({ holds: 'p9' }, 'no-item')
    no({ holds: 'd1' }, 'no-item')
    no({ holds: 'p2' }, 'agent-only', GUGA)
    assert.match(no({ holds: undefined, reason: 'x' }, 'bad-arg'), /reason só vale com holds/)
    assert.match(no({ holds: undefined, reason: 'x', review: '1d' }, 'bad-arg'), /reason e review só valem com holds/)
    assert.deepEqual([doc.questions, doc.next], [[], 4])
  })

  test('the tie reads from both ends, stays after the answer and goes when the step leaves', () => {
    const doc = ask(planned('a\nb')).doc
    assert.deepEqual(stepsByQuestion(doc.plan).size, 1)
    const both = block(doc, 'p2', { reason: 'r', wait: { question: 'q3' } }).doc
    assert.deepEqual(held(both, 'q3'), ['p1', 'p2'])
    assert.equal(stepsWords(stepsByQuestion(both.plan).get('q3')!), 'os passos p1 "a" e p2 "b"')
    const answered = resolveQuestion(doc, { item: 'q3', answer: 'azul' }, GUGA).doc
    assert.deepEqual([held(answered, 'q3'), step(answered).state], [['p1'], 'blocked'], 'only the owner moves it')
    assert.deepEqual(held(applyItem(answered, { ids: ['p1'], state: 'doing' }, ANA).doc, 'q3'), [])
    assert.deepEqual(held(change(doc, 'p1', DISK).doc, 'q3'), [])
  })

  test('an open question that holds a step does not leave; with the step, or once it waits for something else, it does', () => {
    const { doc } = ask(planned('a'))
    const remove = (d: ItemsDoc, ...ids: string[]) => applyItem(d, { ids, remove: true }, ANA)
    assert.equal(refusal(() => remove(doc, 'q2')), 'q2 "Qual cor?" não sai, porque segura o passo p1 "a"; mude antes o impedimento desse passo com `item` e hold (outra espera), ou ponha esse passo em planned ou doing. Nada foi gravado.')
    assert.deepEqual(remove(doc, 'q2', 'p1').removed.sort(), ['p1', 'q2'])
    assert.deepEqual(remove(change(doc, 'p1', DISK).doc, 'q2').removed, ['q2'])
  })

  test('only a new wait for a question is marked: not a change that keeps it, nor another wait', () => {
    const { doc } = ask(planned('a'))
    const waits = (r: { entries: { waits?: string }[] }): (string | undefined)[] => r.entries.map((e) => e.waits)
    assert.deepEqual(waits(change(doc, 'p1', { review: '3h' })), [undefined])
    assert.deepEqual(waits(change(doc, 'p1', { reason: 'outro', wait: { question: 'q2' } })), [undefined])
    assert.deepEqual(waits(change(doc, 'p1', DISK)), [undefined])
    assert.deepEqual(waits(change(change(doc, 'p1', DISK).doc, 'p1', { plan: '', wait: { question: 'q2' } })), ['q2'])
  })
})

describe('ending every impediment', () => {
  test('each blocked step goes back to planned with its history, in a parked branch too; the questions stay', () => {
    let doc = askQuestion(planned('M\n  a\n  b\nold'), { question: 'Qual?', holds: 'p2' }, ANA).doc
    doc = block(doc, 'p3', DISK).doc
    doc = { ...doc, plan: doc.plan.map((i) => (i.id === 'p4' ? { ...i, state: 'blocked' as const } : i)) }
    doc = applyItem(doc, { ids: ['p1'], state: 'parked' }, ANA).doc
    const r = endHolds(doc, LATER)
    ItemsDoc.parse(r.doc)
    assert.deepEqual(r.doc.plan.map((i) => [i.state, 'hold' in i]), [['parked', false], ['planned', false], ['planned', false], ['planned', false]])
    assert.deepEqual(r.doc.questions.map((q) => q.state), ['open'])
    assert.deepEqual(r.entries.map((e) => e.item), ['p2', 'p3', 'p4'])
    assert.match(r.entries[1]!.text, /^marcou "b" como a fazer; estava \S+: falta espaço; espera 20 GB livres no disco/)
    assert.match(r.entries[2]!.text, new RegExp(NO_REASON))
    assert.equal(endHolds(planned('a'), LATER).entries.length, 0)
  })
})

describe('changing an impediment', () => {
  const held = (): ItemsDoc => block(planned('a'), 'p1', DISK).doc

  test('only what is said changes; who set it and since when stay; the entry names what changed', () => {
    const doc = held()
    const r = change(doc, 'p1', { review: '3h' })
    assert.deepEqual(step(r.doc).hold, { ...step(doc).hold, review: '2026-12-12T14:00:00.000Z', every: 180 })
    assert.deepEqual([r.entries.length, r.entries[0]!.act], [1, 'edit'])
    assert.match(r.entries[0]!.text, /^mudou o impedimento de "a" \(prazo\): falta espaço; espera 20 GB/)
    const both = change(doc, 'p1', { reason: 'falta memória', wait: { resource: 'memory', free: 4 } })
    assert.match(both.entries[0]!.text, /\(motivo, espera\): falta memória; espera 4 GB livres de memória/)
    assert.equal(step(both.doc).hold!.review, step(doc).hold!.review)
    assert.equal(change(doc, 'p1', { reason: ' falta  espaço ' }).doc, doc, 'the same again is no act')
    assert.equal(block(doc, 'p1').doc, doc, 'blocked again, with nothing to say')
    assert.equal(step(block(doc, 'p1', { plan: 'outro' }, LATER).doc).hold!.plan, 'outro')
  })

  test('the person moves the deadline of one step, and nothing else: the owner is told', () => {
    const doc = held(), person: Stamp = { ...GUGA, at: LATER.at }
    const r = change(doc, 'p1', { review: '3h' }, person)
    assert.deepEqual(step(r.doc).hold, { ...step(doc).hold, review: '2026-12-12T14:00:00.000Z', every: 180 })
    const told = noticesOf({ number: 12, title: 'Deploy', owner: 'a1', to: 'user' }, r.entries)
    assert.deepEqual(told.map((n) => n.slot), ['a1'])
    assert.match(told[0]!.line, /^#12 "Deploy" p1: Guga mudou o impedimento de "a" \(prazo\): falta espaço; .*; rever até 12\/12\/2026 \d\d:00 → issues_read/)
    assert.deepEqual(noticesOf({ number: 12, title: 'Deploy', owner: 'a1', to: 'user' }, change(doc, 'p1', { review: '3h' }).entries), [], 'an agent\'s own change is told to nobody')
    assert.match(refusal(() => change(doc, 'p1', { review: ' ' }, person)), /o prazo se muda, não se tira/)

    const two = block(planned('a\nb'), 'p1', DISK).doc
    const no = (args: Parameters<typeof applyItem>[1], d = two): string => refusal(() => applyItem(d, args, person, SELF), 'agent-only')
    for (const hold of [{ reason: 'x' }, { plan: 'x' }, { wait: { resource: 'internet' } }, { review: '3h', reason: 'x' }, {}] satisfies HoldArgs[]) no({ ids: ['p1'], hold })
    no({ ids: ['p1'], hold: { review: '3h' }, text: 'x' })
    no({ ids: ['p1'], hold: { review: '3h' }, state: 'blocked' })
    no({ ids: ['p1'], hold: { review: '3h' }, move: { to: 'end' } as never })
    no({ ids: ['p1'], hold: { review: '3h' }, remove: true })
    no({ ids: ['p1', 'p2'], hold: { review: '3h' } })
    no({ ids: ['p2'], hold: { review: '3h' } })
    no({ ids: ['p1'], hold: { review: '3h' } }, { ...two, plan: two.plan.map(({ hold: _, ...i }) => i) })
  })

  test('a new wait keeps a deadline still to come, and gets a new suggestion when the kept one has passed', () => {
    const doc = held() // review 12:00, 2 h
    const late: Stamp = { ...LATER, at: '2026-12-12T15:00:00.000Z' }
    const due = (hold: HoldArgs, stamp: Stamp): [string, number] => { const h = step(change(doc, 'p1', hold, stamp).doc).hold!; return [h.review, h.every] }
    assert.deepEqual(due({ wait: { issue: 64 } }, LATER), ['2026-12-12T12:00:00.000Z', 120], 'still to come')
    assert.deepEqual(due({ wait: { issue: 64 } }, late), ['2026-12-13T15:00:00.000Z', 1440], 'passed: the suggestion of the new wait')
    assert.deepEqual(due({ wait: { issue: 64 }, review: '3h' }, late), ['2026-12-12T18:00:00.000Z', 180], 'what is said wins')
    assert.deepEqual(due({ reason: 'outro' }, late), ['2026-12-12T12:00:00.000Z', 120], 'the wait is the same')
    assert.equal(change(doc, 'p1', { wait: DISK.wait }, late).doc, doc, 'the same wait again is no act')
    assert.match(refusal(() => change(doc, 'p1', { wait: { date: true } }, late)), /Falta: review \(/, 'a date has none to suggest')
    const asked = askQuestion(doc, { question: 'Qual?', holds: 'p1' }, late, SELF).doc
    assert.equal(step(asked).hold!.review, '2026-12-13T15:00:00.000Z', 'a question asked over it too')
  })

  test('a finished step takes no impediment, in the words of issues_ask', () => {
    const doc = planned('x a')
    assert.equal(refusal(() => block(doc, 'p1', DISK), 'bad-state'), 'p1 "a" está feito, e um impedimento não segura o que já terminou; diga outro passo. Nada foi gravado.')
    assert.equal(refusal(() => block(doc, 'p1'), 'bad-state'), refusal(() => block(doc, 'p1', DISK), 'bad-state'))
    assert.equal(refusal(() => askQuestion(doc, { question: 'Qual?', holds: 'p1' }, ANA, SELF), 'bad-state'), 'holds: p1 "a" está feito, e uma pergunta não segura o que já terminou; diga outro passo ou pergunte sem holds. Nada foi gravado.')
  })

  test('what would leave it incomplete is refused: the deadline, the reason, the plan of what the agent solves', () => {
    const doc = held()
    assert.match(refusal(() => change(doc, 'p1', { review: ' ' })), /^o impedimento de p1 "a" não mudou\. Não serve: review: o prazo se muda, não se tira/)
    assert.match(refusal(() => change(doc, 'p1', { reason: '' })), /Falta: reason/)
    assert.match(refusal(() => change(doc, 'p1', { plan: '' })), /Falta: plan/)
    const asked = askQuestion(doc, { question: 'Posso apagar?' }, ANA).doc
    assert.equal(step(change(asked, 'p1', { plan: '', wait: { question: 'q2' } }).doc).hold!.way, 'to')
  })
})

describe('leaving `blocked`', () => {
  const WAS = /; estava impedido: falta espaço; espera 20 GB livres no disco; rever até /

  test('any other state takes it away and the entry says what it was', () => {
    for (const state of ['planned', 'doing', 'done', 'parked'] as const) {
      const r = applyItem(block(planned('a'), 'p1', DISK).doc, { ids: ['p1'], state }, LATER)
      assert.equal('hold' in step(r.doc), false, state)
      assert.match(r.entries[0]!.text, WAS)
    }
  })

  test('so do removing it, giving it steps, and the delivery that finishes a rework', () => {
    const doc = block(planned('M\n  a'), 'p2', DISK).doc
    const gone = applyItem(doc, { ids: ['p2'], remove: true }, LATER)
    assert.match(gone.entries[0]!.text, WAS)
    assert.equal(step(gone.doc).state, 'planned', 'the group is a leaf again, not blocked without a reason')
    const grown = applyOutline(doc, { outline: 'b', under: 'p2' }, LATER)
    assert.deepEqual(['hold' in step(grown.doc, 'p2'), step(grown.doc, 'p2').state], [false, 'planned'])
    assert.match(grown.entries[0]!.text, /fez de "a" um grupo; estava impedido: falta espaço/)
    const made = applyItem(emptyItems(ANA), { add: { section: 'deliverables', text: 'PDF', passlist: ['abra'] } }, ANA).doc
    let back = returnDeliverable(give(made, 'd1', ANA).doc, { item: 'd1', note: 'capa' }, GUGA, 'user').doc
    back = block(back, 'p3', DISK).doc
    const sent = give(back, 'd1', LATER)
    assert.deepEqual([step(sent.doc, 'p3').state, 'hold' in step(sent.doc, 'p3')], ['done', false])
    assert.ok(sent.entries.some((e) => WAS.test(e.text)))
  })

  test('returning a deliverable whose milestone was held keeps the return as the first entry', () => {
    let doc = block(planned('M'), 'p1', DISK).doc
    doc = applyItem(doc, { add: { section: 'deliverables', text: 'PDF', passlist: ['abra'], milestone: 'p1' } }, ANA).doc
    doc = give(doc, 'd2', ANA).doc
    const r = returnDeliverable(doc, { item: 'd2', note: 'capa' }, GUGA, 'user')
    assert.deepEqual(r.entries.map((e) => e.act), ['return', 'state'])
  })

  test('parking the group above keeps it: it comes back with the branch', () => {
    const doc = applyItem(block(planned('M\n  a'), 'p2', DISK).doc, { ids: ['p1'], state: 'parked' }, LATER).doc
    assert.ok(step(doc, 'p2').hold)
  })
})

describe('reading', () => {
  test('holdOf: the impediment; an old blocked step gives its `why`, or says there is no reason; any other has none', () => {
    const { hold } = step(block(planned('a'), 'p1', DISK).doc)
    assert.deepEqual(holdOf({ state: 'blocked', hold: hold! }), { reason: 'falta espaço', hold })
    assert.deepEqual(holdOf({ state: 'blocked', why: 'espera a Bia' }), { reason: 'espera a Bia' })
    assert.deepEqual(holdOf({ state: 'blocked' }), { reason: NO_REASON })
    assert.equal(holdOf({ state: 'doing', why: 'x' }), undefined)
  })

  test('the words of each wait and of an interval', () => {
    const base = step(block(planned('a'), 'p1', DISK).doc).hold!
    const names = { issue: (id: string) => (id === 'i_other64' ? 64 : undefined), question: () => 'Qual cor?' }
    const says = (wait: typeof base.wait): string => holdWords({ ...base, reason: 'falta algo.', wait }, names)
    assert.match(says({ issue: 'i_other64', number: 64 }),/^falta algo; espera a #64 fechar; rever até \d\d\/\d\d\/2026 \d\d:\d\d$/)
    assert.match(says({ question: 'q3' }), /espera a resposta de q3 "Qual cor\?"/)
    assert.match(says({ resource: 'internet' }), /espera a internet voltar/)
    assert.match(says({ date: true }), /espera a data marcada/)
    assert.deepEqual([1, 30, 60, 90, 180, 1440, 43_200].map(everyWords), ['1 minuto', '30 minutos', '1 hora', '90 minutos', '3 horas', '1 dia', '30 dias'])
  })

  test('the file refuses a record that is not whole', () => {
    const doc = block(planned('a'), 'p1', DISK).doc
    const broken = (over: object): boolean => ItemsDoc.safeParse({ ...doc, plan: [{ ...doc.plan[0], hold: { ...doc.plan[0]!.hold, ...over } }] }).success
    assert.equal(broken({}), true)
    for (const over of [{ plan: undefined }, { review: undefined }, { wait: {} }, { wait: { date: true, resource: 'internet' } }, { wait: { resource: 'disk' } }, { wait: { issue: 'i_other64' } }, { wait: { date: true, number: 64 } }, { way: 'to' }, { fired: 1 }]) assert.equal(broken(over), false, JSON.stringify(over))
  })
})

describe('why the issue is impeded', () => {
  const NILO = { id: 's9', name: 'Nilo' }, BIA = { id: 'b1', name: 'bia' }
  const make = (over: Partial<Issue> = {}, to = { id: 'user', name: 'Guga' }): Issue => ({ ...openIssue({ id: SELF, number: 12, title: 'Deploy', person: { id: 'user', name: 'Guga' }, owner: NILO, to }, ANA).issue, started: AT, ...over })
  const NOW = Date.parse(AT)
  const why = (doc: ItemsDoc, i = make(), now = NOW) => impededBy(summaryOf(i, doc, derivePlan(doc.plan)), now)
  const paused = (by: Stamp, reason?: string): Pick<Issue, 'pause'> =>({ pause: { kind: 'suspended', by: by.by, byName: by.byName, at: AT, ...(reason ? { reason } : {}) } })
  const plan = 'p'

  test('the impediment comes first: another issue by its number, the machine by what it lacks, the owner, whom the issue is for', () => {
    const held = (hold: HoldArgs, i?: Issue) => why(block(askQuestion(planned('a'), { question: 'Qual?' }, ANA).doc, 'p1', { reason: 'falta algo', plan, ...hold }).doc, i)
    assert.deepEqual(held({ wait: { issue: 64 } }), { turn: 'issue', from: 'hold', words: 'espera a #64', issue: { id: 'i_other64', number: 64 }, reason: 'falta algo' })
    for (const [resource, short] of [['memory', 'Sem memória'], ['disk', 'Sem espaço no disco'], ['internet', 'Sem internet']] as const) {
      assert.deepEqual(held({ wait: { resource, ...(resource === 'internet' ? {} : { free: 4 }) } }), { turn: 'machine', from: 'hold', words: 'espera a máquina', reason: `${short}: confere a cada 2 min`, short })
    }
    assert.deepEqual(held({ wait: { date: true }, review: '1d' }), { turn: 'owner', from: 'hold', words: 'espera Nilo', who: 's9', reason: 'falta algo' })
    assert.deepEqual(held({ wait: { question: 'q2' } }), { turn: 'you', from: 'hold', words: 'espera você', reason: 'falta algo' })
    assert.deepEqual(held({ wait: { question: 'q2' } }, make({}, BIA)), { turn: 'to', from: 'hold', words: 'espera bia', who: 'b1', reason: 'falta algo' })
    assert.deepEqual(held({ wait: { date: true }, review: '1d' }, make(paused(GUGA, 'férias'))), { turn: 'paused', from: 'pause', words: 'suspensa por você', reason: 'férias' }, 'the pause speaks before it')
  })

  test('the deadline passed: the owner\'s turn, with the hour, and the day when it was not today; a question the person still owes stays hers', () => {
    const due = (days: number): number => new Date(2026, 11, 20 + days, 12, 0).getTime()
    const doc = block(askQuestion(planned('a'), { question: 'Qual?' }, ANA).doc, 'p1', { reason: 'falta algo', plan, wait: { issue: 64 }, review: new Date(due(0)).toISOString() }).doc
    const late = (reason: string) => ({ turn: 'owner', from: 'hold', words: 'espera Nilo', who: 's9', reason, short: 'Prazo vencido', late: true })
    assert.equal(why(doc, make(), due(0) - 1)!.turn, 'issue')
    assert.deepEqual(why(doc, make(), due(0)), late('O prazo de revisão venceu às 12:00'))
    assert.deepEqual(why(doc, make(), due(1)), late('O prazo de revisão venceu ontem às 12:00'))
    assert.deepEqual(why(doc, make(), due(3)), late('O prazo de revisão venceu em 20 dez às 12:00'))
    const asked = change(doc, 'p1', { wait: { question: 'q2' } }).doc
    assert.deepEqual(why(asked, make(), due(1)), { turn: 'you', from: 'hold', words: 'espera você', reason: 'falta algo' })
    assert.equal(why(asked, make({}, BIA), due(1))!.words, 'espera Nilo', 'a question that is another agent\'s')
  })

  describe('the calls', () => {
    /** The step blocked for `wait` and called `n` times, the last one for `why`. */
    const called = (wait: HoldArgs['wait'], n: number, reason: 'issue' | 'resource' | 'due', free?: number): ItemsDoc => {
      const doc = block(askQuestion(planned('a'), { question: 'Qual?' }, ANA).doc, 'p1', { reason: 'falta algo', plan, wait, review: '1d' }).doc
      const out = { ...doc, plan: doc.plan.map((i) => ({ ...i, hold: { ...i.hold!, woke: { why: reason, at: AT, n, ...(free === undefined ? {} : { free }) } } })) }
      ItemsDoc.parse(out)
      return out
    }
    const LATE_AT = NOW + 2 * 86_400_000

    test('the first one because what it waited for came: the owner\'s turn, and the reason is what came', () => {
      const owner = (reason: string) => ({ turn: 'owner', from: 'hold', words: 'espera Nilo', who: 's9', reason })
      assert.deepEqual(why(called({ issue: 64 }, 1, 'issue')), owner('A #64 fechou'))
      assert.deepEqual(why(called({ resource: 'memory', free: 4 }, 1, 'resource', 7.04)), owner('Coube: 7 GB livres'))
      assert.deepEqual(why(called({ resource: 'internet' }, 1, 'resource')), owner('A internet voltou'))
      assert.deepEqual(why(called({ issue: 64 }, 1, 'issue'), make(), LATE_AT), owner('A #64 fechou'), 'the deadline after it changes nothing')
      assert.equal(why(called({ issue: 64 }, 1, 'due'), make(), LATE_AT)!.short, 'Prazo vencido')
    })

    test('from the second one on: whom the issue is for, by whatever the calls were', () => {
      const says = { from: 'silence', reason: 'Nilo não respondeu a 2 chamadas', short: 'Nilo não respondeu' }
      assert.deepEqual(why(called({ issue: 64 }, 2, 'due'), make(), LATE_AT), { turn: 'you', words: 'espera você', ...says })
      assert.deepEqual(why(called({ resource: 'memory', free: 4 }, 2, 'resource', 7)), { turn: 'you', words: 'espera você', ...says })
      assert.deepEqual(why(called({ issue: 64 }, 2, 'due'), make({}, BIA), LATE_AT), { turn: 'to', words: 'espera bia', who: 'b1', ...says })
      assert.equal(why(called({ issue: 64 }, 5, 'due'))!.reason, 'Nilo não respondeu a 5 chamadas')
    })

    test('paused, the pause; what the person still has to answer, the question; with no agent for owner, nobody was silent', () => {
      assert.equal(why(called({ issue: 64 }, 3, 'due'), make(paused(GUGA)))!.from, 'pause')
      assert.deepEqual(why(called({ question: 'q2' }, 3, 'due'), make(), LATE_AT), { turn: 'you', from: 'hold', words: 'espera você', reason: 'falta algo' })
      assert.equal(why(called({ issue: 64 }, 2, 'issue'), make({ owner: undefined, ownerName: undefined }))!.reason, 'A #64 fechou')
    })

    test('an issue that stopped, and an old step: the same rule', () => {
      const stopped = (n: number): ItemsDoc => ({ ...planned('a'), stopped: { why: 'due', at: AT, n } })
      assert.equal(why(stopped(1))!.from, 'nothing')
      assert.deepEqual(why(stopped(2)), { turn: 'you', from: 'silence', words: 'espera você', reason: 'Nilo não respondeu a 2 chamadas', short: 'Nilo não respondeu' })
      const old = stopped(2)
      assert.equal(why({ ...old, plan: old.plan.map((i) => ({ ...i, state: 'blocked' as const })) })!.from, 'silence')
    })
  })

  test('the deadline in short words', () => {
    const now = new Date(2026, 11, 20, 14, 28).getTime()
    const says = (...at: [number, number, number, number, number]) => dueWords(new Date(...at).toISOString(), now)
    assert.deepEqual([says(2026, 11, 20, 18, 0), says(2026, 11, 21, 10, 0), says(2026, 11, 30, 9, 5), says(2027, 0, 2, 9, 0)].map((d) => [d.text, d.late]),
      [['hoje, 18:00', false], ['amanhã, 10:00', false], ['30 dez, 09:05', false], ['2 jan 2027, 09:00', false]])
    assert.deepEqual([says(2026, 11, 20, 12, 0), says(2026, 11, 19, 12, 0), says(2026, 11, 9, 12, 0)].map((d) => [d.text, d.late]), [['venceu às 12:00', true], ['venceu ontem', true], ['venceu em 9 dez', true]])
  })

  test('then an open question, then what was delivered, then nothing on the record; the pause comes before them all', () => {
    const asked = askQuestion(planned('a'), { question: 'Qual cor?' }, ANA).doc
    assert.deepEqual(why(asked), { turn: 'you', from: 'question', words: 'espera você', reason: 'Qual cor?' })
    assert.deepEqual(why(asked, make({}, BIA)), { turn: 'to', from: 'question', words: 'espera bia', who: 'b1', reason: 'Qual cor?' })
    assert.equal(why(asked, make(paused(GUGA)))!.from, 'pause')
    const s = summaryOf(make(), planned('a'), derivePlan(planned('a').plan))
    assert.deepEqual(impededBy({ ...s, delivered: 1 }, NOW), { turn: 'you', from: 'delivery', words: 'espera você', reason: '1 entrega para conferir' })
    assert.deepEqual(impededBy({ ...s, delivered: 2, to: 'b1', toName: 'bia' }, NOW), { turn: 'to', from: 'delivery', words: 'espera bia', who: 'b1', reason: '2 entregas para conferir' })
    assert.equal(impededBy({ ...s, delivered: 1, questions: 1 }, NOW)!.from, 'question')
    assert.equal(impededBy({ ...s, delivered: 1, ...paused(GUGA) }, NOW)!.from, 'pause')
    assert.deepEqual(why(planned('a'), make(paused(GUGA))), { turn: 'paused', from: 'pause', words: 'suspensa por você', reason: 'Sem motivo' })
    assert.deepEqual(why(planned('a'), make(paused(ANA, 'urgência'))), { turn: 'paused', from: 'pause', words: 'suspensa por ana', who: 'a1', reason: 'urgência' })
    const nothing = (reason: string) => ({ turn: 'owner', from: 'nothing', words: 'espera Nilo', who: 's9', reason, short: 'Sem motivo' })
    assert.deepEqual(why(planned('a')), nothing('Sem motivo: o tether vai perguntar'))
    assert.deepEqual(why({ ...planned('a'), stopped: { why: 'due', at: AT, n: 1 } }), nothing('Sem motivo: o tether já perguntou'))
    assert.equal(why({ ...planned('a'), stopped: { why: 'due', at: AT, n: 3, nobody: true } })!.reason, 'Sem motivo', 'the time came with nobody to ask')
    assert.deepEqual(why(planned('a'), make({ owner: undefined, ownerName: undefined })), { turn: 'owner', from: 'nothing', words: 'espera um dono', reason: 'Sem motivo' })
  })

  test('an old blocked step with no reason says the short one; any other moment says nothing', () => {
    const old = planned('a')
    assert.equal(why({ ...old, plan: old.plan.map((i) => ({ ...i, state: 'blocked' as const })) })!.short, 'Sem motivo')
    assert.equal(why(planned('> a')), undefined)
    assert.equal(why(planned('a'), make({ started: false })), undefined)
    assert.equal(why(planned('a'), make({ closedAt: AT })), undefined)
  })
})

describe('the one the summary shows', () => {
  const issue = (to = { id: 'user', name: 'Guga' }): Issue => openIssue({ id: SELF, number: 12, title: 'Deploy', person: { id: 'user', name: 'Guga' }, to }, ANA).issue
  const shown = (doc: ItemsDoc, i = issue()): Summary['hold'] => { const s = summaryOf(i, doc, derivePlan(doc.plan)); Summary.strict().parse(s); return s.hold }

  test('its shape, whose turn it is, and the turn that goes back to the owner once the question is answered', () => {
    const doc = block(askQuestion(planned('a'), { question: 'Qual?' }, ANA).doc, 'p1', { reason: 'r', wait: { question: 'q2' } }).doc
    assert.deepEqual(shown(doc), { item: 'p1', text: 'a', reason: 'r', turn: 'you', question: 'q2', review: '2026-12-13T10:00:00.000Z' })
    assert.equal(shown(doc, issue({ id: 'b1', name: 'bia' }))!.turn, 'to')
    const answered = resolveQuestion(doc, { item: 'q2' }, GUGA).doc
    assert.equal(shown(answered)!.turn, 'owner')
    assert.equal(shown(resolveQuestion(answered, { item: 'q2', reopen: true }, ANA).doc)!.turn, 'you', 'opened again, it is waited for again')
    assert.equal(shown(doc, closeIssue(issue(), undefined, GUGA).issue), undefined)
    assert.equal(shown(planned('a')), undefined)
  })

  test('of several: you, owner, issue, machine; then the nearest deadline, and none at all last', () => {
    let doc = askQuestion(planned('m1\nm2\ni\nd\nq\nold'), { question: 'Qual?' }, ANA).doc
    const plan = 'p'
    doc = block(doc, 'p1', { ...DISK, review: '5h' }).doc
    doc = block(doc, 'p2', { ...DISK, review: '1h' }).doc
    doc = block(doc, 'p3', { reason: 'r', plan, wait: { issue: 64 } }).doc
    doc = block(doc, 'p4', { reason: 'r', plan, wait: { date: true }, review: '9d' }).doc
    doc = block(doc, 'p5', { reason: 'r', wait: { question: 'q7' } }).doc
    doc = { ...doc, plan: doc.plan.map((i) => (i.id === 'p6' ? { ...i, state: 'blocked' as const } : i)) }
    const order: [string, string][] = []
    for (let s = shown(doc); s; s = shown(doc)) {
      order.push([s.item, s.turn])
      doc = applyItem(doc, { ids: [s.item], state: 'done' }, LATER).doc
    }
    assert.deepEqual(order, [['p5', 'you'], ['p4', 'owner'], ['p6', 'owner'], ['p3', 'issue'], ['p2', 'machine'], ['p1', 'machine']])
  })

  test('it carries the calls with no answer, and the one whose owner does not answer comes first', () => {
    let doc = block(planned('a\nb'), 'p1', { reason: 'r', plan: 'p', wait: { date: true }, review: '1d' }).doc
    doc = block(doc, 'p2', { ...DISK, review: '9d' }).doc
    doc = { ...doc, plan: doc.plan.map((i) => (i.id === 'p2' ? { ...i, hold: { ...i.hold!, woke: { why: 'resource', at: AT, n: 2, free: 31 } } } : i)) }
    const { review: _review, ...first } = shown(doc)!
    assert.deepEqual(first, { item: 'p2', text: 'b', reason: 'falta espaço', turn: 'machine', resource: 'disk', calls: 2, came: true, free: 31 })
    const stopped = summaryOf(issue(), { ...planned('a'), stopped: { why: 'due', at: AT, n: 1 } }, derivePlan([]))
    assert.deepEqual([stopped.stopped, stopped.hold], [{ calls: 1 }, undefined])
  })

  test('an old step with no impediment: its reason, the owner\'s turn, no deadline; inside a parked branch, nothing', () => {
    const old = (outline: string): ItemsDoc => { const d = planned(outline); return { ...d, plan: d.plan.map((i, n) => (n === d.plan.length - 1 ? { ...i, state: 'blocked' as const } : i)) } }
    assert.deepEqual(shown(old('a')), { item: 'p1', text: 'a', reason: NO_REASON, turn: 'owner' })
    assert.equal(shown(old('- M\n  a')), undefined)
  })
})
