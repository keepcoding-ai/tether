// The rules of questions, the person's items and deliverables (extensions/issues/item-rules.ts): who may do what, the round of a
// delivery, the rework it puts in the plan, and the verb `item` over every section.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { addDeliverables, applyItem, approve, askQuestion, deliver, passCheck, resolveQuestion, returnDeliverable } from '../../extensions/issues/item-rules.ts'
import { applyOutline, formatOutline } from '../../extensions/issues/outline-rules.ts'
import { derivePlan } from '../../extensions/issues/plan-walk.ts'
import { IssueError, LIMITS } from '../../extensions/issues/rules.ts'
import { emptyItems, ItemsDoc, type ItemArgs } from '../../extensions/issues/schema.ts'

const ANA = { by: 'a1', byName: 'ana', at: '2026-12-12T10:00:00.000Z' }
const BIA = { by: 'b1', byName: 'bia', at: '2026-12-12T10:30:00.000Z' }
const GUGA = { by: 'user', byName: 'Guga', at: '2026-12-12T11:00:00.000Z' }
const code = (c: string, words?: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === c && (words === undefined || words.test(e.message))
const empty = emptyItems(ANA)
/** Every check of the deliverable `id` passed, one call each. */
const passAll = (doc: ItemsDoc, id: string): ItemsDoc => doc.deliverables.find((d) => d.id === id)!.passlist.reduce((now, c) => passCheck(now, { check: c.id }, ANA).doc, doc)
const give = (doc: ItemsDoc, id: string, stamp = ANA) => deliver(passAll(doc, id), { item: id }, stamp)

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
    return addDeliverables(doc, [{ text: 'PDF', milestone: 'p1', passlist: ['abra'] }, { text: 'Deck', passlist: ['role'] }], ANA).doc // d5 (c6) under M, d7 (c8) loose
  })()
  const delivered = give(base, 'd5').doc

  test('a planned one that passed is delivered; the line says its name and how many checks; the person does not deliver', () => {
    const d = delivered.deliverables[0]!
    assert.deepEqual([d.state, d.round, d.deliveredAt, d.deliveredByName], ['delivered', 1, ANA.at, 'ana'])
    assert.equal(give(base, 'd5').entries[0]!.text, 'entregou "PDF". Passou em 1 verificação')
    assert.throws(() => deliver(passAll(base, 'd5'), { item: 'd5' }, GUGA), code('agent-only'))
    assert.throws(() => deliver(passAll(base, 'd5'), { item: 'd5', milestone: 'p99' }, ANA), code('no-item', /p99/))
  })

  test('delivery is refused with no passlist, or with checks to pass, naming each one', () => {
    const bare = addDeliverables(empty, [{ text: 'Nada' }], ANA).doc
    assert.throws(() => deliver(bare, { item: 'd1' }, ANA), code('bad-state', /d1 "Nada" não tem passlist.*section: "passlist", under: "d1".*`pass`/))
    const two = addDeliverables(empty, [{ text: 'PDF', passlist: ['abre', 'tem capa', 'tem índice'] }], ANA).doc
    assert.throws(() => deliver(passCheck(two, { check: 'c3' }, ANA).doc, { item: 'd1' }, ANA), code('bad-state', /2 verificações por passar: c2 "abre"; c4 "tem índice"/))
  })

  test('checks pass one by one, by an agent, while the piece is planned or returned; passed: false takes the mark off', () => {
    const doc = addDeliverables(empty, [{ text: 'PDF', passlist: ['abre', 'tem capa'] }], ANA).doc
    const one = passCheck(doc, { check: 'c2' }, BIA)
    ItemsDoc.parse(one.doc)
    assert.deepEqual(one.doc.deliverables[0]!.passlist, [{ id: 'c2', text: 'abre', passed: { at: BIA.at, by: 'b1', byName: 'bia' } }, { id: 'c3', text: 'tem capa' }])
    assert.deepEqual(one.entries.map((e) => [e.act, e.item, e.text]), [['pass', 'd1', 'passou c2 "abre" em "PDF"']])
    assert.equal(passCheck(one.doc, { check: 'c2' }, ANA).doc, one.doc, 'already so')
    assert.deepEqual(passCheck(one.doc, { check: 'c2', passed: false }, ANA).doc.deliverables[0]!.passlist, doc.deliverables[0]!.passlist)
    assert.throws(() => passCheck(doc, { check: 'c2' }, GUGA), code('agent-only'))
    assert.throws(() => passCheck(doc, { check: 'c9' }, ANA), code('no-item', /c9/))
    const sent = give(doc, 'd1').doc
    assert.throws(() => passCheck(sent, { check: 'c2', passed: false }, ANA), code('bad-state', /espera aval/))
    assert.throws(() => passCheck(applyItem(doc, { ids: ['d1'], state: 'parked' }, ANA).doc, { check: 'c2' }, ANA), code('bad-state', /deixada de lado/))
  })

  test('a returned one loses every mark and is passed again before a new delivery', () => {
    const returned = returnDeliverable(delivered, { item: 'd5', note: 'x' }, GUGA, 'user').doc
    assert.deepEqual(returned.deliverables[0]!.passlist, [{ id: 'c6', text: 'abra' }])
    assert.throws(() => deliver(returned, { item: 'd5' }, ANA), code('bad-state', /c6 "abra"/))
    assert.equal(give(returned, 'd5').entries[0]!.text, 'entregou "PDF", rodada 2. Passou em 1 verificação')
  })

  test('the wrong transition names the state, who put it there and the verb that fits', () => {
    assert.throws(() => deliver(delivered, { item: 'd5' }, BIA), code('bad-state', /d5 "PDF" espera aval, por ana.*`approve` ou `return`/))
    assert.throws(() => approve(delivered, { items: ['d5', 'd7'] }, GUGA, 'user'), code('bad-state', /d7 "Deck" está por entregar.*`deliver`/))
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
    assert.deepEqual([r.doc.plan[3]!.id, r.doc.plan[3]!.redo, r.doc.deliverables[0]!.state, r.doc.deliverables[0]!.note], ['p9', 'd5', 'returned', 'falta a capa'])
    assert.deepEqual(r.changed.map((c) => [c.id, (c as { prev?: string }).prev]), [['p9', 'p3'], ['d5', undefined]])
    assert.equal(r.entries.length, 1)
  })

  test('an agent must say why; the person need not; without a milestone it goes to the first level', () => {
    assert.throws(() => returnDeliverable(delivered, { item: 'd5' }, BIA, 'b1'), code('no-note', /d5/))
    const r = returnDeliverable(give(base, 'd7').doc, { item: 'd7' }, GUGA, 'user')
    assert.deepEqual([r.doc.plan.at(-1)!.text, r.doc.plan.at(-1)!.parent, 'why' in r.doc.plan.at(-1)!], ['Refazer: Deck', undefined, false])
  })

  test('delivering again finishes the rework and raises the round; keeps what the person asked, and approving clears it', () => {
    const returned = returnDeliverable(delivered, { item: 'd5', note: 'x' }, GUGA, 'user').doc
    const second = give(returned, 'd5', BIA).doc
    ItemsDoc.parse(second)
    const d = second.deliverables[0]!
    assert.deepEqual([d.state, d.round, d.deliveredByName, 'note' in d, 'decidedAt' in d], ['delivered', 2, 'bia', true, false])
    assert.deepEqual([d.note, d.decidedBy, d.decidedByName], ['x', 'user', 'Guga'])
    const ok = approve(second, { items: ['d5'] }, GUGA, 'user').doc.deliverables[0]!
    assert.deepEqual(['note' in ok, ok.decidedByName], [false, 'Guga'])
    assert.equal(second.plan[3]!.state, 'done')
    assert.equal(derivePlan(second.plan).nodes[0]!.state, 'done')
    const third = give(returnDeliverable(second, { item: 'd5' }, GUGA, 'user').doc, 'd5').doc
    assert.deepEqual([third.deliverables[0]!.round, third.plan.filter((i) => i.redo === 'd5').map((i) => i.state)], [3, ['done', 'done']])
  })

  test('a rework the agent broke into steps is finished by its steps, but for the parked ones', () => {
    let doc = returnDeliverable(delivered, { item: 'd5' }, GUGA, 'user').doc
    doc = applyOutline(doc, { outline: '> capa\n- índice', under: 'p9' }, ANA).doc
    doc = give(doc, 'd5').doc
    assert.equal(formatOutline(doc.plan), 'M\n  x a\n  x b\n  Refazer: PDF\n    x capa\n    - índice\nN')
    assert.equal(derivePlan(doc.plan).nodes[3]!.state, 'done')
  })

  test('an approved one may be returned; a long name, a full plan and a milestone at the last level never stop a return', () => {
    const approved = approve(delivered, { items: ['d5'] }, GUGA, 'user').doc
    assert.equal(returnDeliverable(approved, { item: 'd5' }, GUGA, 'user').doc.deliverables[0]!.state, 'returned')
    const lines = ['1', '  2', '    3', '      4', '        5', '          6', ...Array.from({ length: LIMITS.plan - 6 }, (_, i) => `i${i}`)]
    const listed = addDeliverables(applyOutline(empty, { outline: lines.join('\n') }, ANA).doc, [{ text: 'x'.repeat(LIMITS.text), passlist: ['h'], milestone: 'p6' }], ANA).doc
    const full = give(listed, `d${LIMITS.plan + 1}`).doc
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
    return applyItem(d, { add: { section: 'deliverables', text: 'PDF', passlist: ['h'], milestone: 'p1' } }, ANA).doc // d4 (c5)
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
    refused({ ids: ['p1'], description: 'x' }, /p1 \(plano\) não aceita description/)
    refused({ ids: ['y3'], move: { under: '' } }, /y3.*move/)
    refused({ add: { section: 'yours', text: 'x', description: 'y' } }, /add.*description/)
    refused({ add: { section: 'yours', text: 'x' }, ids: ['y3'] }, /tire ids/)
    refused({ ids: ['y3'], remove: true, text: 'x' }, /tire text/)
    refused({ ids: ['y3'] }, /sem nada a mudar/)
    refused({}, /faltam ids/)
    assert.throws(() => applyItem(doc, { ids: ['x3'], text: 'a' }, ANA), code('no-item', /"x3"/))
  })

  test('a deliverable has three parts, apart: name, description and passlist', () => {
    const made = applyItem(empty, { add: { section: 'deliverables', text: 'PDF', description: 'o relatório\nem duas páginas', passlist: ['abre', ' tem\ncapa '] } }, ANA).doc
    ItemsDoc.parse(made)
    const d = made.deliverables[0]!
    assert.deepEqual([d.text, d.description, d.passlist, 'why' in d, made.next], ['PDF', 'o relatório\nem duas páginas', [{ id: 'c2', text: 'abre' }, { id: 'c3', text: 'tem capa' }], false, 4])
    assert.deepEqual(addDeliverables(empty, [{ text: 'PDF' }], ANA).doc.deliverables[0]!.passlist, [])
  })

  test('a check is added, changed and removed without touching the others; a new text loses the mark', () => {
    let d = addDeliverables(empty, [{ text: 'PDF', passlist: ['abre', 'tem capa'] }], ANA).doc
    d = passAll(d, 'd1')
    const marked = d.deliverables[0]!.passlist
    const added = applyItem(d, { add: { section: 'passlist', under: 'd1', text: 'tem índice' } }, BIA)
    assert.deepEqual(added.doc.deliverables[0]!.passlist, [...marked, { id: 'c4', text: 'tem índice' }])
    assert.deepEqual([added.entries[0]!.item, added.changed.map((c) => c.id)], ['d1', ['d1']])
    const changed = applyItem(added.doc, { ids: ['c3'], text: 'tem capa azul' }, ANA).doc
    ItemsDoc.parse(changed)
    assert.deepEqual(changed.deliverables[0]!.passlist, [marked[0], { id: 'c3', text: 'tem capa azul' }, { id: 'c4', text: 'tem índice' }])
    assert.equal(applyItem(d, { ids: ['c3'], text: 'tem capa' }, ANA).doc, d, 'the same text keeps the mark')
    assert.deepEqual(applyItem(changed, { ids: ['c2', 'c4'], remove: true }, ANA).doc.deliverables[0]!.passlist, [{ id: 'c3', text: 'tem capa azul' }])
    assert.equal(applyItem(changed, { ids: ['d1'], description: 'nova' }, ANA).doc.deliverables[0]!.description, 'nova')
  })

  test('the passlist is the agent\'s, changes only while the piece is to be delivered or set aside, and has a limit', () => {
    const d = addDeliverables(empty, [{ text: 'PDF', passlist: ['abre'] }], ANA).doc
    const add: ItemArgs = { add: { section: 'passlist', under: 'd1', text: 'x' } }
    const all = [add, { ids: ['c2'], text: 'y' }, { ids: ['c2'], remove: true as const }]
    for (const args of all) assert.throws(() => applyItem(d, args, GUGA), code('agent-only'))
    assert.throws(() => applyItem(empty, { add: { section: 'deliverables', text: 'x', passlist: ['y'] } }, GUGA), code('agent-only'))
    const sent = give(d, 'd1').doc
    for (const doc of [sent, approve(sent, { items: ['d1'] }, GUGA, 'user').doc]) for (const args of all) assert.throws(() => applyItem(doc, args, ANA), code('bad-state', /passlist só muda/))
    for (const doc of [returnDeliverable(sent, { item: 'd1' }, GUGA, 'user').doc, applyItem(d, { ids: ['d1'], state: 'parked' }, ANA).doc]) assert.equal(applyItem(doc, add, ANA).doc.deliverables[0]!.passlist.length, 2)
    const lots = (n: number) => Array.from({ length: n }, (_, i) => `v${i}`)
    assert.throws(() => addDeliverables(empty, [{ text: 'x', passlist: lots(LIMITS.checks + 1) }], ANA), code('too-many', /21.*20/))
    assert.throws(() => applyItem(addDeliverables(empty, [{ text: 'x', passlist: lots(LIMITS.checks) }], ANA).doc, add, ANA), code('too-many'))
    assert.throws(() => addDeliverables(empty, [{ text: 'x', passlist: ['y'.repeat(LIMITS.text + 1)] }], ANA), code('long-text'))
    assert.throws(() => applyItem(d, { ids: ['c2', 'd1'], remove: true }, ANA), code('bad-arg', /c2/))
    assert.throws(() => applyItem(d, { ids: ['c2'], state: 'parked' }, ANA), code('bad-arg', /state/))
    assert.throws(() => applyItem(d, { add: { section: 'passlist', text: 'x' } }, ANA), code('bad-arg', /under/))
  })

  test('a parked one that would come back delivered keeps its passlist; one parked after a return does not', () => {
    const sent = give(addDeliverables(empty, [{ text: 'PDF', passlist: ['abre'] }], ANA).doc, 'd1').doc
    const all: ItemArgs[] = [{ add: { section: 'passlist', under: 'd1', text: 'x' } }, { ids: ['c2'], text: 'y' }, { ids: ['c2'], remove: true }]
    const parked = applyItem(sent, { ids: ['d1'], state: 'parked' }, ANA).doc
    for (const args of all) assert.throws(() => applyItem(parked, args, ANA), code('bad-state', /passlist só muda/))
    const back = returnDeliverable(sent, { item: 'd1' }, GUGA, 'user').doc
    const parkedBack = applyItem(back, { ids: ['d1'], state: 'parked' }, ANA).doc
    for (const args of all) assert.doesNotThrow(() => applyItem(parkedBack, args, ANA))
  })

  test('the milestone of a deliverable changes and clears', () => {
    const d = applyItem(doc, { ids: ['d4'], milestone: '' }, ANA).doc.deliverables[0]!
    assert.equal('milestone' in d, false)
    assert.throws(() => applyItem(doc, { ids: ['d4'], milestone: 'd4' }, ANA), code('no-item'))
  })

  test('what was resolved or approved stays; the rest goes, in one act', () => {
    const r = applyItem(doc, { ids: ['p1', 'q2', 'y3', 'd4'], remove: true }, ANA)
    ItemsDoc.parse(r.doc)
    assert.deepEqual([[...r.removed].sort(), r.changed, r.doc.next], [['d4', 'p1', 'q2', 'y3'], [], 6])
    assert.throws(() => applyItem(resolveQuestion(doc, { item: 'q2' }, GUGA).doc, { ids: ['y3', 'q2'], remove: true }, ANA), code('settled', /q2/))
    const approved = approve(give(doc, 'd4').doc, { items: ['d4'] }, GUGA, 'user').doc
    assert.throws(() => applyItem(approved, { ids: ['d4'], remove: true }, ANA), code('settled', /d4.*`return`/))
  })

  test('the rework of a removed deliverable stays as an ordinary item', () => {
    const returned = returnDeliverable(give(doc, 'd4').doc, { item: 'd4' }, GUGA, 'user').doc
    const r = applyItem(returned, { ids: ['d4'], remove: true }, ANA)
    assert.deepEqual([r.changed.map((c) => c.id), r.doc.plan.some((i) => i.redo)], [['p6'], false])
  })

  test('each list other than the plan has its limit', () => {
    const full = addDeliverables(empty, Array.from({ length: LIMITS.list }, (_, i) => ({ text: `d${i}` })), ANA).doc
    assert.throws(() => applyItem(full, { add: { section: 'deliverables', text: 'x' } }, ANA), code('too-many', /500/))
  })
})
