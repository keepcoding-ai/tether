// The rules of questions, the person's items and deliverables (extensions/issues/item-rules.ts): who may do what, the round of a
// delivery, the rework it puts in the plan, and the verb `item` over every section.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { addDeliverables, applyItem, approve, askQuestion, deliver, resolveQuestion, returnDeliverable } from '../../extensions/issues/item-rules.ts'
import { applyOutline, formatOutline } from '../../extensions/issues/outline-rules.ts'
import { derivePlan } from '../../extensions/issues/plan-walk.ts'
import { IssueError, LIMITS } from '../../extensions/issues/rules.ts'
import { emptyItems, ItemsDoc, type ItemArgs } from '../../extensions/issues/schema.ts'

const ANA = { by: 'a1', byName: 'ana', at: '2026-12-12T10:00:00.000Z' }
const BIA = { by: 'b1', byName: 'bia', at: '2026-12-12T10:30:00.000Z' }
const GUGA = { by: 'user', byName: 'Guga', at: '2026-12-12T11:00:00.000Z' }
const code = (c: string, words?: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === c && (words === undefined || words.test(e.message))
const empty = emptyItems(ANA)

describe('questions', () => {
  test('asked with detail, suggestion and options; resolved with the answer; reopened without it', () => {
    const asked = askQuestion(empty, { question: ' Qual\nbanco? ', detail: 'a\nb', suggestion: 'sqlite', options: ['sqlite', 'pg'] }, ANA).doc
    assert.deepEqual(asked.questions[0], {
      id: 'q1', text: 'Qual banco?', at: ANA.at, by: 'a1', byName: 'ana', updated: ANA.at, updatedBy: 'a1', updatedByName: 'ana', detail: 'a\nb', suggestion: 'sqlite', options: ['sqlite', 'pg'], state: 'open',
    })
    const done = resolveQuestion(asked, { item: 'q1', answer: 'pg' }, GUGA).doc
    assert.deepEqual([done.questions[0]!.state, done.questions[0]!.answer, done.questions[0]!.resolvedByName], ['resolved', 'pg', 'Guga'])
    assert.throws(() => resolveQuestion(done, { item: 'q1', answer: 'x' }, ANA), code('bad-state', /Guga.*"pg".*reopen/))
    const again = resolveQuestion(done, { item: 'q1', reopen: true }, BIA).doc
    ItemsDoc.parse(again)
    assert.deepEqual(['answer' in again.questions[0]!, 'resolvedAt' in again.questions[0]!], [false, false])
    assert.throws(() => resolveQuestion(again, { item: 'q1', reopen: true }, BIA), code('bad-state', /em aberto, de ana/))
    assert.throws(() => resolveQuestion(done, { item: 'q1', reopen: true, answer: 'x' }, BIA), code('bad-arg'))
  })
  test('the person answers again a resolved question in one act and one entry; an agent is refused with the same words; open or empty is refused', () => {
    const asked = askQuestion(empty, { question: 'Qual banco?' }, ANA).doc
    const done = resolveQuestion(asked, { item: 'q1', answer: 'pg' }, BIA).doc
    const r = resolveQuestion(done, { item: 'q1', answer: ' sqlite,\nque já está aqui ', reopen: true }, GUGA)
    ItemsDoc.parse(r.doc)
    const q = r.doc.questions[0]!
    assert.deepEqual([q.state, q.answer, q.resolvedBy, q.resolvedByName, q.resolvedAt], ['resolved', 'sqlite,\nque já está aqui', 'user', 'Guga', GUGA.at])
    assert.equal(r.doc.rev, done.rev + 1, 'one write')
    assert.deepEqual(r.entries.map((e) => [e.act, e.item, e.text]), [['resolve', 'q1', 'respondeu de novo a pergunta "Qual banco?", no lugar da resposta de bia: sqlite,\nque já está aqui']])
    assert.match(resolveQuestion(r.doc, { item: 'q1', answer: 'pg', reopen: true }, GUGA).entries[0]!.text, /no lugar da resposta anterior: pg$/)
    assert.throws(() => resolveQuestion(done, { item: 'q1', answer: 'x', reopen: true }, ANA), code('bad-arg', /^q1: answer e reopen juntos se contradizem; reabra primeiro e responda depois$/))
    assert.throws(() => resolveQuestion(asked, { item: 'q1', answer: 'x', reopen: true }, GUGA), code('bad-state', /em aberto/))
    assert.throws(() => resolveQuestion(done, { item: 'q1', answer: '  ', reopen: true }, GUGA), code('empty-text'))
  })
  test('anyone resolves, the answer is optional; nine options are too many; a wrong id is named', () => {
    const asked = askQuestion(empty, { question: 'q?' }, GUGA).doc
    assert.equal('answer' in resolveQuestion(asked, { item: 'q1' }, BIA).doc.questions[0]!, false)
    assert.throws(() => askQuestion(empty, { question: 'q?', options: 'abcdefghi'.split('') }, ANA), code('too-many', /9.*8/))
    assert.throws(() => askQuestion(empty, { question: ' ' }, ANA), code('empty-text'))
    assert.throws(() => resolveQuestion(asked, { item: 'q7' }, ANA), code('no-item', /q7/))
    assert.throws(() => resolveQuestion(asked, { item: 'p1' }, ANA), code('no-item'))
  })
})

describe('deliver, approve, return', () => {
  const base = ((): ItemsDoc => {
    const doc = applyOutline(empty, { outline: 'M\n  x a\n  x b\nN' }, ANA).doc
    return addDeliverables(doc, [{ text: 'PDF', milestone: 'p1' }, { text: 'Deck' }], ANA).doc // d5 under M, d6 loose
  })()
  const delivered = deliver(base, { item: 'd5', how: 'abra' }, ANA).doc

  test('planned is delivered, or something new is born delivered; the person does not deliver', () => {
    const d = delivered.deliverables[0]!
    assert.deepEqual([d.state, d.round, d.how, d.deliveredAt, d.deliveredByName], ['delivered', 1, 'abra', ANA.at, 'ana'])
    const fresh = deliver(base, { text: 'Novo', how: 'rode', milestone: 'p4' }, BIA).doc.deliverables[2]!
    assert.deepEqual([fresh.id, fresh.state, fresh.round, fresh.milestone], ['d7', 'delivered', 1, 'p4'])
    assert.throws(() => deliver(base, { item: 'd5' }, GUGA), code('agent-only'))
    assert.throws(() => deliver(base, { item: 'd5', text: 'x' }, ANA), code('bad-arg'))
    assert.throws(() => deliver(base, {}, ANA), code('bad-arg'))
    assert.throws(() => deliver(base, { text: 'x' }, ANA), code('bad-arg', /how/))
    assert.throws(() => deliver(base, { text: 'x', how: 'y', milestone: 'p9' }, ANA), code('no-item', /p9/))
  })

  test('the wrong transition names the state, who put it there and the verb that fits', () => {
    assert.throws(() => deliver(delivered, { item: 'd5' }, BIA), code('bad-state', /d5 "PDF" espera aval, por ana.*`approve` ou `return`/))
    assert.throws(() => approve(delivered, { items: ['d5', 'd6'] }, GUGA, 'user'), code('bad-state', /d6 "Deck" está por entregar.*`deliver`/))
    assert.throws(() => returnDeliverable(base, { item: 'd5' }, GUGA, 'user'), code('bad-state', /`deliver`/))
    const approved = approve(delivered, { items: ['d5'] }, GUGA, 'user').doc
    assert.throws(() => approve(approved, { items: ['d5'] }, GUGA, 'user'), code('bad-state', /aprovada, por Guga.*`return`/))
  })

  test('the person always decides; an agent when the issue is for it; another one only saying who did', () => {
    assert.equal(approve(delivered, { items: ['d5'] }, GUGA, 'b1').doc.deliverables[0]!.decidedByName, 'Guga')
    assert.equal(approve(delivered, { items: ['d5'] }, BIA, 'b1').doc.deliverables[0]!.state, 'approved')
    assert.throws(() => approve(delivered, { items: ['d5'] }, BIA, 'user'), code('not-to', /said/))
    assert.throws(() => approve(delivered, { items: ['d5'], said: ' ' }, BIA, 'user'), code('not-to'))
    const r = approve(delivered, { items: ['d5'], said: 'Guga, no canal 7' }, BIA, 'user')
    assert.deepEqual([r.doc.deliverables[0]!.decidedBy, r.entries[0]!.text], ['b1', 'aprovou "PDF" (Guga, no canal 7)'])
    assert.throws(() => returnDeliverable(delivered, { item: 'd5', note: 'x' }, BIA, 'user'), code('not-to'))
    assert.match(returnDeliverable(delivered, { item: 'd5', note: 'x', said: 'Guga' }, BIA, 'user').entries[0]!.text, /x \(Guga\)$/)
  })

  test('returning puts the rework under the milestone, being done, in the same act', () => {
    const r = returnDeliverable(delivered, { item: 'd5', note: 'falta a capa' }, GUGA, 'user')
    ItemsDoc.parse(r.doc)
    assert.equal(r.doc.rev, delivered.rev + 1)
    assert.equal(formatOutline(r.doc.plan), 'M\n  x a\n  x b\n  > Refazer: PDF | falta a capa\nN')
    assert.deepEqual([r.doc.plan[3]!.id, r.doc.plan[3]!.redo, r.doc.deliverables[0]!.state, r.doc.deliverables[0]!.note], ['p7', 'd5', 'returned', 'falta a capa'])
    assert.deepEqual(r.changed.map((c) => [c.id, (c as { prev?: string }).prev]), [['p7', 'p3'], ['d5', undefined]])
    assert.equal(r.entries.length, 1)
  })

  test('an agent must say why; the person need not; without a milestone it goes to the first level', () => {
    assert.throws(() => returnDeliverable(delivered, { item: 'd5' }, BIA, 'b1'), code('no-note', /d5/))
    const r = returnDeliverable(deliver(base, { item: 'd6' }, ANA).doc, { item: 'd6' }, GUGA, 'user')
    assert.deepEqual([r.doc.plan.at(-1)!.text, r.doc.plan.at(-1)!.parent, 'why' in r.doc.plan.at(-1)!], ['Refazer: Deck', undefined, false])
  })

  test('delivering again finishes the rework and raises the round; keeps what the person asked, and approving clears it', () => {
    const returned = returnDeliverable(delivered, { item: 'd5', note: 'x' }, GUGA, 'user').doc
    const second = deliver(returned, { item: 'd5' }, BIA).doc
    ItemsDoc.parse(second)
    const d = second.deliverables[0]!
    assert.deepEqual([d.state, d.round, d.how, d.deliveredByName, 'note' in d, 'decidedAt' in d], ['delivered', 2, 'abra', 'bia', true, false])
    assert.deepEqual([d.note, d.decidedBy, d.decidedByName], ['x', 'user', 'Guga'])
    const ok = approve(second, { items: ['d5'] }, GUGA, 'user').doc.deliverables[0]!
    assert.deepEqual(['note' in ok, ok.decidedByName], [false, 'Guga'])
    assert.equal(second.plan[3]!.state, 'done')
    assert.equal(derivePlan(second.plan).nodes[0]!.state, 'done')
    const third = deliver(returnDeliverable(second, { item: 'd5' }, GUGA, 'user').doc, { item: 'd5' }, ANA).doc
    assert.deepEqual([third.deliverables[0]!.round, third.plan.filter((i) => i.redo === 'd5').map((i) => i.state)], [3, ['done', 'done']])
  })

  test('a rework the agent broke into steps is finished by its steps, but for the parked ones', () => {
    let doc = returnDeliverable(delivered, { item: 'd5' }, GUGA, 'user').doc
    doc = applyOutline(doc, { outline: '> capa\n- índice', under: 'p7' }, ANA).doc
    doc = deliver(doc, { item: 'd5' }, ANA).doc
    assert.equal(formatOutline(doc.plan), 'M\n  x a\n  x b\n  Refazer: PDF\n    x capa\n    - índice\nN')
    assert.equal(derivePlan(doc.plan).nodes[3]!.state, 'done')
  })

  test('an approved one may be returned; a long name, a full plan and a milestone at the last level never stop a return', () => {
    const approved = approve(delivered, { items: ['d5'] }, GUGA, 'user').doc
    assert.equal(returnDeliverable(approved, { item: 'd5' }, GUGA, 'user').doc.deliverables[0]!.state, 'returned')
    const lines = ['1', '  2', '    3', '      4', '        5', '          6', ...Array.from({ length: LIMITS.plan - 6 }, (_, i) => `i${i}`)]
    const full = deliver(applyOutline(empty, { outline: lines.join('\n') }, ANA).doc, { text: 'x'.repeat(LIMITS.text), how: 'h', milestone: 'p6' }, ANA).doc
    const { plan } = returnDeliverable(full, { item: `d${LIMITS.plan + 1}` }, GUGA, 'user').doc
    assert.deepEqual([plan.length, plan.at(-1)!.parent, plan.at(-1)!.text.length], [LIMITS.plan + 1, undefined, LIMITS.text])
  })

  test('parked, it comes back to where it was; approved, it is not parked', () => {
    const returned = returnDeliverable(delivered, { item: 'd5', note: 'x' }, GUGA, 'user').doc
    for (const doc of [base, delivered, returned]) {
      const parked = applyItem(doc, { ids: ['d5'], state: 'parked' }, ANA).doc
      assert.equal(parked.deliverables[0]!.state, 'parked')
      assert.throws(() => deliver(parked, { item: 'd5' }, ANA), code('bad-state', /deixada de lado.*state planned/))
      assert.equal(applyItem(parked, { ids: ['d5'], state: 'planned' }, ANA).doc.deliverables[0]!.state, doc.deliverables[0]!.state)
    }
    assert.throws(() => applyItem(approve(delivered, { items: ['d5'] }, GUGA, 'user').doc, { ids: ['d5'], state: 'parked' }, ANA), code('bad-state', /aprovada/))
    assert.throws(() => applyItem(delivered, { ids: ['d5'], state: 'done' }, ANA), code('bad-state', /`approve` ou `return`/))
    assert.throws(() => applyItem(delivered, { ids: ['d5'], state: 'planned' }, ANA), code('bad-state'))
  })
})

describe('the verb item', () => {
  const doc = ((): ItemsDoc => {
    let d = applyOutline(empty, { outline: 'a' }, ANA).doc // p1
    d = askQuestion(d, { question: 'q?' }, ANA).doc // q2
    d = applyItem(d, { add: { section: 'yours', text: 'pagar', why: 'vence' } }, GUGA).doc // y3
    return applyItem(d, { add: { section: 'deliverables', text: 'PDF', how: 'h', milestone: 'p1' } }, GUGA).doc // d4
  })()

  test('anyone adds, edits and marks what is the person\'s', () => {
    for (const who of [ANA, GUGA]) {
      const r = applyItem(doc, { ids: ['y3'], done: true, text: 'pagar já', why: '' }, who)
      assert.deepEqual([r.doc.yours[0]!.done, r.doc.yours[0]!.text, 'why' in r.doc.yours[0]!], [true, 'pagar já', false])
      assert.deepEqual(r.entries.map((e) => e.act), ['edit', 'state'])
    }
    assert.equal(applyItem(doc, { ids: ['y3'], done: false }, ANA).doc, doc)
  })

  test('items of several sections in one act; a field that does not fit one of them refuses all', () => {
    const r = applyItem(doc, { ids: ['p1', 'd4'], state: 'parked' }, ANA)
    assert.deepEqual(r.changed.map((c) => c.id), ['p1', 'd4'])
    const refused = (args: ItemArgs, words: RegExp): void => assert.throws(() => applyItem(doc, args, ANA), code('bad-arg', words))
    refused({ ids: ['p1', 'y3'], state: 'done' }, /y3.*state.*done true/)
    refused({ ids: ['q2'], state: 'done' }, /q2.*`resolve`/)
    refused({ ids: ['p1'], done: true }, /p1.*state done/)
    refused({ ids: ['p1'], how: 'x' }, /p1 \(plano\) não aceita how/)
    refused({ ids: ['y3'], move: { under: '' } }, /y3.*move/)
    refused({ add: { section: 'yours', text: 'x', how: 'y' } }, /add.*how/)
    refused({ add: { section: 'yours', text: 'x' }, ids: ['y3'] }, /tire ids/)
    refused({ ids: ['y3'], remove: true, text: 'x' }, /tire text/)
    refused({ ids: ['y3'] }, /sem nada a mudar/)
    refused({}, /faltam ids/)
    assert.throws(() => applyItem(doc, { ids: ['x3'], text: 'a' }, ANA), code('no-item', /"x3"/))
  })

  test('how and milestone of a deliverable change and clear', () => {
    const d = applyItem(doc, { ids: ['d4'], how: '', milestone: '' }, ANA).doc.deliverables[0]!
    assert.deepEqual(['how' in d, 'milestone' in d], [false, false])
    assert.throws(() => applyItem(doc, { ids: ['d4'], milestone: 'd4' }, ANA), code('no-item'))
  })

  test('what was resolved or approved stays; the rest goes, in one act', () => {
    const r = applyItem(doc, { ids: ['p1', 'q2', 'y3', 'd4'], remove: true }, ANA)
    ItemsDoc.parse(r.doc)
    assert.deepEqual([[...r.removed].sort(), r.changed, r.doc.next], [['d4', 'p1', 'q2', 'y3'], [], 5])
    assert.throws(() => applyItem(resolveQuestion(doc, { item: 'q2' }, GUGA).doc, { ids: ['y3', 'q2'], remove: true }, ANA), code('settled', /q2/))
    const approved = approve(deliver(doc, { item: 'd4' }, ANA).doc, { items: ['d4'] }, GUGA, 'user').doc
    assert.throws(() => applyItem(approved, { ids: ['d4'], remove: true }, ANA), code('settled', /d4.*`return`/))
  })

  test('the rework of a removed deliverable stays as an ordinary item', () => {
    const returned = returnDeliverable(deliver(doc, { item: 'd4' }, ANA).doc, { item: 'd4' }, GUGA, 'user').doc
    const r = applyItem(returned, { ids: ['d4'], remove: true }, ANA)
    assert.deepEqual([r.changed.map((c) => c.id), r.doc.plan.some((i) => i.redo)], [['p5'], false])
  })

  test('each list other than the plan has its limit', () => {
    const full = addDeliverables(empty, Array.from({ length: LIMITS.list }, (_, i) => ({ text: `d${i}` })), ANA).doc
    assert.throws(() => deliver(full, { text: 'x', how: 'y' }, ANA), code('too-many', /500/))
  })
})
