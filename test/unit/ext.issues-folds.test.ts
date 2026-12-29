// Everything with content on the issue's tab folds: the defaults (fold-rules.ts), what a folded section still says, a line that folds and
// opens, the text being written that lives through it, and all of it at once. Over the fake DOM and the real client; what the CSS hides
// (`.shut`) and the look are proven only in the app.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { doc, setupActs, tick, type ActsRig, type FNode } from './issues-acts-rig.ts'
import { addDeliverables, askQuestion } from '../../extensions/issues/item-rules.ts'
import { byKey, foldTree, isShut, setAll, type FoldLine } from '../../extensions/issues/renderer/fold-rules.ts'
import { Sections } from '../../extensions/issues/renderer/sections.ts'
import { layoutOf } from '../../extensions/issues/renderer/view-rules.ts'
import { Scene } from './issues-screen-fixture.ts'

const VISION = '## Visão\n\nAnotar sem perder o fio.\n\n- v1: Abro de qualquer guia\n- v2: Acho depois\n'

/** d1 delivered with a passlist in part, d2 to do with a whole passlist, one question open and one answered, a task done and one with a reason. */
function scene(): Scene {
  const s = new Scene('a\nb')
  s.description = VISION
  s.act((d, st) => askQuestion(d, { question: 'Qual planta?', why: 'a tinta acaba', options: ['a nova', 'a velha'] }, st))
  s.act((d, st) => askQuestion(d, { question: 'Quantos andares?' }, st))
  s.resolve(s.items.questions[1]!.id, 'dois')
  s.act((d, st) => addDeliverables(d, [{ text: 'Planta lida', description: 'o arquivo', why: 'v1' }], st))
  s.deliverables({ text: 'Maquete', passlist: ['tem escala', 'tem porta'] })
  s.item({ add: { section: 'yours', text: 'Ver o orçamento', why: 'vence logo' } } as never)
  s.deliver(s.items.deliverables[0]!.id)
  return s
}
const ids = (s: Scene) => ({ q: s.items.questions[0]!.id, answered: s.items.questions[1]!.id, waiting: s.items.deliverables[0]!.id, todo: s.items.deliverables[1]!.id, task: s.items.yours[0]!.id })
const shut = (e: FNode): boolean => e.classList.contains('shut')
const section = (r: ActsRig, key: string): FNode => { const s = r.el.querySelectorAll('.is-sec').find((e) => e.dataset.sec === key); assert.ok(s, key); return s }
const headOf = (r: ActsRig, key: string): FNode => r.by(section(r, key), '.is-sh')
const allOf = (r: ActsRig, key: string): FNode => r.by(section(r, key), '.is-all')
const listOf = (r: ActsRig): Sections => (r.pane as unknown as { sections: Sections }).sections
const seen = (e: FNode): boolean => { for (let n: FNode | undefined = e; n; n = n.parent as FNode | undefined) if (n.hidden) return false; return true }

describe('the defaults', () => {
  const tree = (s: Scene, blocks = false): Map<string, FoldLine> => { const d = s.document(); return byKey(foldTree(d, layoutOf(d), blocks).values()) }

  test('a question is open; a deliverable only while it waits; its passlist unless whole; an answered group and a topic folded', () => {
    const s = scene(), i = ids(s), t = tree(s)
    const at = (key: string): boolean => { const l = t.get(key); assert.ok(l, key); return isShut(l, {}) }
    assert.deepEqual([at(`i:${i.q}`), at(`i:${i.waiting}`), at(`i:${i.todo}`), at(`p:${i.todo}`), at(`i:${i.task}`)], [false, false, true, false, false])
    assert.deepEqual([at('g:needs.answered'), at(`i:${i.answered}`), at('i:v1')], [true, false, true])
    assert.equal(t.has('i:v2'), false, 'no deliverable serves it: nothing to open')
  })

  test('what has no content does not fold; a block alone counts only where it can be opened', () => {
    const s = new Scene('a')
    s.item({ add: { section: 'yours', text: 'ligar' } } as never)
    const id = s.items.yours[0]!.id
    assert.equal(tree(s).has(`i:${id}`), false)
    s.items = { ...s.items, yours: s.items.yours.map((y) => ({ ...y, block: true })) } as never
    assert.equal(tree(s).has(`i:${id}`), false)
    const line = tree(s, true).get(`i:${id}`)!
    assert.deepEqual([line.shut, line.block], [true, true])
  })

  test('something being written keeps a line open until she folds it herself', () => {
    const line: FoldLine = { key: 'i:d1', shut: true }
    assert.equal(isShut(line, {}, true), false)
    assert.equal(isShut(line, { 'i:d1': true }, true), true)
  })

  test('all at once reaches the lines inside others', () => {
    const folds = {}
    setAll([{ key: 'g:x.y', shut: true, kids: [{ key: 'i:1', shut: false }] }], true, folds)
    assert.deepEqual(folds, { 'g:x.y': false, 'i:1': false })
  })
})

describe('a line', () => {
  test('a press folds it and another opens it: the same elements, only the class and the words of the end change, the keyboard stays', async () => {
    const s = scene(), i = ids(s)
    const r = await setupActs(s)
    const row = r.row(i.waiting), head = r.head(i.waiting), body = r.by(row, '.is-ds')
    assert.deepEqual([shut(row), head.getAttribute('aria-expanded')], [false, 'true'])
    head.focus()
    head.fire('click')
    assert.deepEqual([shut(row), head.getAttribute('aria-expanded'), head.title], [true, 'false', 'Planta lida'])
    assert.ok(row.querySelector('.is-ds') === body, 'nothing is taken out')
    assert.ok(doc.activeElement === head)
    head.fire('click')
    assert.deepEqual([shut(row), head.title], [false, ''])
    assert.ok(r.row(i.waiting) === row && r.head(i.waiting) === head)
  })

  test('the count of the passlist shows only folded; the passlist folds by its own head', async () => {
    const s = scene(), i = ids(s)
    const r = await setupActs(s)
    const row = r.row(i.todo)
    assert.equal(shut(row), true)
    assert.match(r.by(row, '.is-ie').textContent, /0 de 2/)
    r.head(i.todo).fire('click')
    assert.doesNotMatch(r.by(row, '.is-ie').textContent, /0 de 2/)
    const pass = r.by(row, '.is-dph')
    assert.equal(shut(r.by(row, '.is-dp')), false)
    pass.fire('click')
    assert.deepEqual([shut(r.by(row, '.is-dp')), pass.getAttribute('aria-expanded'), shut(row)], [true, 'false', false])
  })

  test('what waits for her says so, folded or open; a task with nothing under it is no button', async () => {
    const s = scene(), i = ids(s)
    s.item({ add: { section: 'yours', text: 'ligar' } } as never)
    const r = await setupActs(s)
    for (const id of [i.q, i.waiting]) {
      assert.match(r.by(r.row(id), '.is-ie').textContent, /com você/)
      r.head(id).fire('click')
      assert.match(r.by(r.row(id), '.is-ie').textContent, /com você/)
    }
    const plain = r.head(s.items.yours[1]!.id)
    assert.deepEqual([plain.tag, plain.getAttribute('aria-expanded')], ['div', null])
  })

  test('the text being written lives through the fold of its line and of its section, and an event meanwhile', async () => {
    const s = scene(), i = ids(s)
    const r = await setupActs(s)
    r.row(i.q).querySelectorAll('[data-act]').find((b) => b.dataset.act === 'resolve')!.fire('click')
    r.push(i.q, 'metade')
    const input = r.input(i.q)
    r.head(i.q).fire('click')
    assert.equal(shut(r.row(i.q)), true)
    headOf(r, 'needs').fire('click')
    r.daemon.emit(s.item({ add: { section: 'yours', text: 'outra' } } as never))
    await tick()
    assert.ok(r.input(i.q) === input && input.value === 'metade')
    headOf(r, 'needs').fire('click')
    r.head(i.q).fire('click')
    assert.ok(r.input(i.q) === input && input.value === 'metade' && !shut(r.row(i.q)))
    assert.equal(r.pane.hasDraft(), true)
  })

  test('unfold opens the line and what is around it, once; a link does the same', async () => {
    const s = scene(), i = ids(s)
    const r = await setupActs(s)
    headOf(r, 'deliv').fire('click')
    assert.equal(listOf(r).unfold(i.todo), true)
    assert.deepEqual([seen(r.row(i.todo)), shut(r.row(i.todo))], [true, false])
    assert.equal(listOf(r).unfold(i.todo), false, 'already open')
    r.head(i.todo).fire('click')
    r.pane.reveal(i.todo)
    assert.equal(shut(r.row(i.todo)), false)
  })
})

describe('a folded section', () => {
  test('says in one line what it holds, and that line opens it with the keyboard on the head', async () => {
    const r = await setupActs(scene())
    const needs = section(r, 'needs'), line = r.by(needs, '.is-sl')
    assert.equal(line.hidden, true)
    headOf(r, 'needs').fire('click')
    assert.equal(line.hidden, false)
    assert.match(line.textContent, /Qual planta\?/)
    assert.equal(allOf(r, 'needs').disabled, true, 'nothing to fold in sight')
    line.fire('click')
    assert.deepEqual([line.hidden, headOf(r, 'needs').getAttribute('aria-expanded')], [true, 'true'])
    assert.ok(doc.activeElement === headOf(r, 'needs'))
  })

  test('a small issue has the counts and the summaries of a big one', async () => {
    const s = new Scene('a\nb')
    s.ask('Qual?')
    const r = await setupActs(s)
    assert.equal(r.pane.snapshot().light, true)
    assert.equal(r.by(section(r, 'needs'), '.is-cnt').textContent, '1')
    assert.ok(r.by(headOf(r, 'plan'), '.is-sum').textContent.length > 0)
  })
})

describe('all at once', () => {
  test('the button of a section: something open, it folds every line; nothing open, it opens them, passlists too; the others stay', async () => {
    const s = scene(), i = ids(s)
    const r = await setupActs(s)
    const all = allOf(r, 'deliv')
    assert.equal(all.title, 'Recolher tudo em Entregáveis')
    all.fire('click')
    assert.deepEqual([shut(r.row(i.waiting)), shut(r.row(i.todo)), shut(r.row(i.q)), all.title], [true, true, false, 'Expandir tudo em Entregáveis'])
    all.fire('click')
    assert.deepEqual([shut(r.row(i.waiting)), shut(r.row(i.todo)), shut(r.by(r.row(i.todo), '.is-dp'))], [false, false, false])
  })

  test('the whole list: every section and every line, one way and the other', async () => {
    const s = scene(), i = ids(s)
    const r = await setupActs(s), list = listOf(r)
    assert.deepEqual([list.hasFolds(), list.anyOpen()], [true, true])
    list.foldAll(false)
    assert.equal(list.anyOpen(), false)
    assert.deepEqual(r.el.querySelectorAll('.is-sh').map((h) => h.getAttribute('aria-expanded')), r.el.querySelectorAll('.is-sh').map(() => 'false'))
    list.foldAll(true)
    assert.equal(list.anyOpen(), true)
    for (const id of [i.q, i.answered, i.waiting, i.todo, 'v1']) assert.deepEqual([seen(r.row(id)), shut(r.row(id))], [true, false], id)
  })
})
