// The screen's document rules (extensions/issues/renderer/doc-rules.ts): an event applied to the document, by `rev` for the items
// and by `updated` for the summary. The events come from the daemon's own rules (issues-screen-fixture.ts), so what is applied is
// what the daemon sends, and the result must be the document the daemon holds.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { applyEvent, reconcile, sectionOfId } from '../../extensions/issues/renderer/doc-rules.ts'
import type { IssueDocument } from '../../extensions/issues/schema.ts'
import { ANA, bigOutline, ISSUE_ID, PERSON, Scene } from './issues-screen-fixture.ts'

/** The document applied event by event must equal the one the daemon holds (the summary included). */
const same = (got: IssueDocument, scene: Scene): void => assert.deepEqual(got, scene.document())

describe('applyEvent: the next write', () => {
  test('a state change of a leaf: one id, the rest of the plan is the same objects, the other lists the same arrays', () => {
    const scene = new Scene('Marco\n  a\n  b\n  c')
    const before = scene.document()
    const e = scene.item({ ids: ['p3'], state: 'doing' })
    const r = applyEvent(before, e)
    assert.deepEqual(r.ids, ['p3'])
    assert.equal(r.summary, true)
    assert.equal(r.reread, false)
    same(r.doc, scene)
    for (const id of ['p1', 'p2', 'p4']) assert.equal(r.doc.plan.find((p) => p.id === id), before.plan.find((p) => p.id === id), `${id} keeps its identity`)
    assert.equal(r.doc.questions, before.questions)
    assert.equal(r.doc.yours, before.yours)
    assert.equal(r.doc.deliverables, before.deliverables)
  })

  test('one item in a document of 2,000 gives back only that id, and every other plan item is the same object', () => {
    const scene = new Scene(bigOutline(40, 49))
    const before = scene.document()
    assert.equal(before.plan.length, 2000)
    const e = scene.item({ ids: ['p1500'], state: 'doing' })
    const r = applyEvent(before, e)
    assert.deepEqual(r.ids, ['p1500'])
    let kept = 0
    for (const [i, p] of r.doc.plan.entries()) if (p === before.plan[i]) kept++
    assert.equal(kept, 1999)
    assert.notEqual(r.doc.plan.find((p) => p.id === 'p1500'), before.plan.find((p) => p.id === 'p1500'))
    same(r.doc, scene)
  })

  test('questions, yours, deliverables: new ones are added at the end, changed ones replaced in place', () => {
    const scene = new Scene('M\n  a')
    let doc = scene.document()
    const run = (e: ReturnType<Scene['ask']>): void => { doc = applyEvent(doc, e).doc; same(doc, scene) }
    run(scene.ask('Qual escala?'))
    run(scene.ask('Qual prazo?'))
    run(scene.deliverables({ text: 'Planta baixa', passlist: ['abre no leitor de PDF'] }))
    run(scene.item({ add: { section: 'yours', text: 'Ligar para o síndico' } }, PERSON))
    const before = doc
    const e = scene.resolve('q4', 'sexta')
    const r = applyEvent(before, e)
    assert.deepEqual(r.ids, ['q4'])
    assert.equal(r.doc.questions[0], before.questions[0])
    assert.equal(r.doc.questions[1]!.state, 'resolved')
    assert.equal(r.doc.deliverables, before.deliverables)
    same(r.doc, scene)
  })

  test('the deliverable goes round: delivered, returned (the rework enters the plan in the same write), delivered again, approved', () => {
    const scene = new Scene('M\n  a')
    let doc = scene.document()
    const run = (e: ReturnType<Scene['ask']>): string[] => { const r = applyEvent(doc, e); doc = r.doc; same(doc, scene); return r.ids }
    run(scene.deliverables({ text: 'Planta' }))
    assert.deepEqual(run(scene.deliver('d3')), ['d3'])
    const ids = run(scene.returnIt('d3', 'falta a cozinha'))
    assert.ok(ids.includes('d3') && ids.includes('p4'), `the return touches the deliverable and the rework: ${ids.join(',')}`)
    run(scene.deliver('d3'))
    assert.deepEqual(run(scene.approve('d3')), ['d3'])
  })

  test('a removed item leaves the list and is named; the plan around it is left alone', () => {
    const scene = new Scene('M\n  a\n  b')
    const before = scene.document()
    const e = scene.item({ ids: ['p2'], remove: true })
    const r = applyEvent(before, e)
    assert.deepEqual(r.ids, ['p2'])
    assert.equal(r.doc.plan[0], before.plan[0])
    assert.equal(r.doc.plan[1], before.plan[2])
    same(r.doc, scene)
  })
})

describe('applyEvent: the plan keeps its order', () => {
  test('every act on a plan rebuilds the plan the daemon holds: add under a parent, move a branch with its children, remove', () => {
    const scene = new Scene('M1\n  a\n  b\nM2\n  c\n    d\n  e\nM3')
    let doc = scene.document()
    const run = (e: ReturnType<Scene['ask']>): void => { doc = applyEvent(doc, e).doc; same(doc, scene) }
    run(scene.outline('novo\n  filho', 'p1'))
    run(scene.item({ ids: ['p5'], move: { under: 'p8' } })) // c (and d) go under M3
    run(scene.item({ ids: ['p5'], move: { under: '', before: 'p1' } })) // c becomes the first at the first level, still with d
    run(scene.item({ ids: ['p7'], move: { after: 'p3', under: 'p1' } }))
    run(scene.item({ ids: ['p2'], state: 'parked' }))
    run(scene.item({ ids: ['p3'], state: 'done' }))
  })

  test('a branch that moves carries its children, which are not in the event and keep their identity', () => {
    const scene = new Scene('M1\n  a\nM2\n  c\n    d')
    const before = scene.document()
    const e = scene.item({ ids: ['p4'], move: { under: 'p1' } })
    assert.deepEqual((e.items ?? []).map((i) => i.id), ['p4'])
    const r = applyEvent(before, e)
    assert.deepEqual(r.ids, ['p4'])
    assert.equal(r.doc.plan.find((p) => p.id === 'p5'), before.plan.find((p) => p.id === 'p5'))
    same(r.doc, scene)
  })

  test('an item whose parent or sibling the document lacks cannot be placed: read again, nothing half applied', () => {
    const scene = new Scene('M\n  a')
    const before = scene.document()
    const e = scene.item({ ids: ['p2'], state: 'doing' })
    const broken = { ...e, items: [{ ...e.items![0]!, prev: 'p99' } as never] }
    const r = applyEvent(before, broken)
    assert.equal(r.reread, true)
    assert.equal(r.doc, before)
    assert.deepEqual(r.ids, [])
  })
})

describe('applyEvent: old, repeated, out of order', () => {
  test('the same event twice: the second changes nothing and is the same object', () => {
    const scene = new Scene('M\n  a')
    const base = scene.document()
    const e = scene.item({ ids: ['p2'], state: 'done' })
    const once = applyEvent(base, e)
    assert.equal(once.reread, false)
    const twice = applyEvent(once.doc, e)
    assert.equal(twice.doc, once.doc)
    assert.deepEqual(twice.ids, [])
    assert.equal(twice.summary, false)
    assert.equal(twice.reread, false)
  })

  test('an event late by one write is old: items left out, nothing goes back in time', () => {
    const scene = new Scene('M\n  a\n  b')
    const base = scene.document()
    const e1 = scene.item({ ids: ['p2'], state: 'done' })
    const e2 = scene.item({ ids: ['p3'], state: 'doing' })
    const at2 = applyEvent(applyEvent(base, e1).doc, e2).doc
    const late = applyEvent(at2, e1)
    assert.equal(late.doc, at2)
    assert.deepEqual(late.ids, [])
    same(at2, scene)
  })

  test('out of order: the later event first is a gap (read again, document untouched); the earlier one after a reading is old', () => {
    const scene = new Scene('M\n  a\n  b')
    const base = scene.document()
    const e1 = scene.item({ ids: ['p2'], state: 'done' })
    const e2 = scene.item({ ids: ['p3'], state: 'doing' })
    const skipped = applyEvent(base, e2)
    assert.equal(skipped.reread, true)
    assert.equal(skipped.doc, base)
    assert.deepEqual(skipped.ids, [])
    assert.equal(skipped.summary, false)
    // The reading brings the document at the second write; the first event arrives after it.
    const read = scene.document()
    const late = applyEvent(read, e1)
    assert.equal(late.doc, read)
    assert.equal(late.reread, false)
  })

  test('a write missed in between, seen only by a summary event of a newer rev, is a gap too', () => {
    const scene = new Scene('M\n  a')
    const base = scene.document()
    scene.item({ ids: ['p2'], state: 'done' })
    const closed = scene.close() // carries rev 1, no items
    const r = applyEvent(base, closed)
    assert.equal(r.reread, true)
    assert.equal(r.doc, base)
  })
})

describe('applyEvent: what only ISSUE.md writes (set, close, reopen)', () => {
  test('the summary changes by `updated`, `rev` does not move, the lists are the same arrays', () => {
    const scene = new Scene('M\n  a')
    const before = scene.document()
    const e = scene.set({ title: 'Outro título' })
    assert.equal(e.rev, before.rev)
    const r = applyEvent(before, e)
    assert.equal(r.doc.summary.title, 'Outro título')
    assert.equal(r.doc.rev, before.rev)
    assert.equal(r.summary, true)
    assert.deepEqual(r.ids, [])
    assert.equal(r.doc.plan, before.plan)
    same(r.doc, scene)
  })

  test('close and reopen: stage and counts follow the summary', () => {
    const scene = new Scene('M\n  a')
    let doc = scene.document()
    doc = applyEvent(doc, scene.close()).doc
    assert.equal(doc.summary.stage, 'closed')
    assert.ok(doc.summary.closedAt)
    same(doc, scene)
  })

  test('an older summary (a late close/set event) is ignored; an equal one too', () => {
    const scene = new Scene('M\n  a')
    const base = scene.document()
    const first = scene.set({ title: 'Primeiro' })
    const second = scene.set({ title: 'Segundo' })
    const at2 = applyEvent(base, second).doc
    const late = applyEvent(at2, first)
    assert.equal(late.doc, at2)
    assert.equal(late.summary, false)
    assert.equal(applyEvent(at2, second).doc, at2)
  })

  test('an items write after an ISSUE.md write: the summary of the later event wins whichever arrives first', () => {
    const scene = new Scene('M\n  a')
    const base = scene.document()
    const setEvent = scene.set({ title: 'Novo' })
    const itemsEvent = scene.item({ ids: ['p2'], state: 'done' })
    const inOrder = applyEvent(applyEvent(base, setEvent).doc, itemsEvent).doc
    const swapped = applyEvent(applyEvent(base, itemsEvent).doc, setEvent).doc
    same(inOrder, scene)
    same(swapped, scene)
  })

  test('description: read again, but only when the event is newer than the document; the title is applied at once', () => {
    const scene = new Scene('M\n  a')
    const base = scene.document()
    const e = scene.set({ title: 'Com corpo novo', description: true })
    assert.equal(e.description, true)
    const r = applyEvent(base, e)
    assert.equal(r.reread, true)
    assert.equal(r.doc.summary.title, 'Com corpo novo')
    // After the reading the same event comes again (it waited for it): the document already holds it.
    const read = scene.document()
    const again = applyEvent(read, e)
    assert.equal(again.reread, false)
    assert.equal(again.doc, read)
  })
})

describe('applyEvent: gone, and the ids', () => {
  test('an event without summary says the issue is gone, and touches nothing', () => {
    const scene = new Scene('M\n  a')
    const base = scene.document()
    const r = applyEvent(base, scene.gone())
    assert.equal(r.gone, true)
    assert.equal(r.doc, base)
  })

  test('sectionOfId names the section of an id, and nothing for what is no id', () => {
    assert.equal(sectionOfId('q3'), 'questions')
    assert.equal(sectionOfId('p10'), 'plan')
    assert.equal(sectionOfId('y1'), 'yours')
    assert.equal(sectionOfId('d2'), 'deliverables')
    assert.equal(sectionOfId('x1'), undefined)
    assert.equal(sectionOfId('p0'), undefined)
  })

  test('an item of an unknown kind makes the event unusable: read again', () => {
    const scene = new Scene('M\n  a')
    const base = scene.document()
    const e = scene.item({ ids: ['p2'], state: 'done' })
    const r = applyEvent(base, { ...e, items: [{ ...e.items![0]!, id: 'z9' } as never] })
    assert.equal(r.reread, true)
    assert.equal(r.doc, base)
  })
})

describe('reconcile: a reading over the document on screen', () => {
  test('what did not change keeps its object and the lists the same array; the ids are the rows that differ', () => {
    const scene = new Scene('M\n  a\n  b')
    scene.ask('Qual?')
    const old = scene.document()
    const copy = JSON.parse(JSON.stringify(scene.document())) as IssueDocument
    scene.item({ ids: ['p3'], state: 'blocked' })
    const fresh = JSON.parse(JSON.stringify(scene.document())) as IssueDocument
    const r = reconcile(old, fresh)
    assert.deepEqual(r.ids.sort(), ['p3'])
    assert.equal(r.doc.plan[0], old.plan[0])
    assert.equal(r.doc.plan[1], old.plan[1])
    assert.equal(r.doc.questions, old.questions)
    assert.equal(r.summary, true)
    assert.deepEqual(reconcile(old, copy).ids, [])
    assert.equal(reconcile(old, copy).doc.plan, old.plan)
    assert.equal(reconcile(old, copy).doc.summary, old.summary)
  })

  test('items that are new, gone or moved are named', () => {
    const scene = new Scene('M1\n  a\n  b\nM2')
    const old = scene.document()
    scene.item({ ids: ['p3'], remove: true })
    scene.outline('c', 'p1')
    scene.item({ ids: ['p2'], move: { under: 'p4' } })
    const r = reconcile(old, JSON.parse(JSON.stringify(scene.document())) as IssueDocument)
    for (const id of ['p3', 'p2', 'p5']) assert.ok(r.ids.includes(id), `${id} is named: ${r.ids.join(',')}`)
    assert.deepEqual(r.doc.plan.map((p) => p.id), scene.document().plan.map((p) => p.id))
  })
})

test('the fixture is honest: an issue id and an owner come out as the daemon makes them', () => {
  const scene = new Scene('M\n  a')
  assert.equal(scene.document().summary.id, ISSUE_ID)
  assert.equal(scene.document().summary.owner, ANA.id)
})
