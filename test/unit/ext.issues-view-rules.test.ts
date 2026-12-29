// What the issue's screen shows (extensions/issues/renderer/view-rules.ts): the light form and its boundaries, the sections and
// their order, the header's line, the properties and every text. Documents come from the daemon's own rules (issues-screen-fixture).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { askQuestion, DELIVERABLE_STATE_NAME } from '../../extensions/issues/item-rules.ts'
import {
  firstWaiting, formOf, headerOf, heldRow, isLongAnswer, LIGHT_MAX_ATTACHMENTS, passlistOf, takenOf, withHeld, valuesThatFit, questionRow, isLight, layoutOf, plural, propsOf, rowOf, suggestionText, tabCount, whenText, DELIVERABLE_STATE_NAME as VIEW_DELIVERABLE, STAGE_NAME,
} from '../../extensions/issues/renderer/view-rules.ts'
import type { IssueDocument } from '../../extensions/issues/schema.ts'
import { ANA, PERSON, Scene } from './issues-screen-fixture.ts'

const RITA = { id: 'r1', name: 'Rita' }
const NOW = Date.parse('2026-12-12T12:00:00.000Z')
const keys = (doc: IssueDocument): string[] => layoutOf(doc).sections.map((s) => s.key)

describe('a question held where it was, answered while the person wrote', () => {
  test('it stays in its place among the open ones; the count is still the daemon\'s; held is nothing, the layout is the same one', () => {
    const scene = new Scene('a\n  b')
    for (const q of ['um?', 'dois?', 'tres?']) scene.ask(q)
    const [q1, q2, q3] = scene.items.questions.map((q) => q.id) as [string, string, string]
    scene.resolve(q1, 'x')
    scene.resolve(q2, 'y')
    const doc = scene.document()
    const layout = layoutOf(doc)
    assert.equal(withHeld(layout, doc.questions, new Map()), layout)
    const needs = withHeld(layout, doc.questions, new Map([[q2, {}]])).sections[0]!
    assert.deepEqual(needs.groups.map((g) => [g.kind, g.ids, g.label]), [['open', [q2, q3], undefined], ['answered', [q1], '1 respondida']])
    assert.equal(needs.count, 1)
    scene.resolve(q3, 'z')
    const all = withHeld(layoutOf(scene.document()), scene.items.questions, new Map([[q2, {}]])).sections[0]!
    assert.deepEqual([all.count, all.summary], [0, ''], '"tudo respondido" is not said over a text of hers')
  })

  test('the words: who, herself in another tab, no answer, nobody named; the row keeps no second copy of the answer', () => {
    assert.deepEqual(takenOf({ answer: 'x', resolvedBy: 'a1', resolvedByName: 'ana' }), { line: 'respondida por ana enquanto você escrevia', answer: 'x' })
    assert.deepEqual(takenOf({ answer: 'x', resolvedBy: 'user', resolvedByName: 'Guga' }), { line: 'respondida por você noutra guia', answer: 'x' })
    assert.deepEqual(takenOf({ resolvedBy: 'a1' }), { line: 'resolvida por alguém enquanto você escrevia' })
    const scene = new Scene()
    scene.ask('um?')
    const id = scene.items.questions[0]!.id
    scene.resolve(id, 'x')
    const row = heldRow(rowOf(scene.document(), id)!, { taken: { line: 'l', answer: 'x' } })
    assert.deepEqual([row.kind === 'question' && row.open, 'answer' in row, (row as { taken?: unknown }).taken], [true, false, { line: 'l', answer: 'x' }])
  })

  test('a long answer: by its length or its lines', () => {
    assert.deepEqual([isLongAnswer('a'.repeat(120)), isLongAnswer('a'.repeat(121)), isLongAnswer('a\nb\nc'), isLongAnswer('a\nb\nc\nd')], [false, true, false, true])
  })
})

describe('isLight: the boundaries', () => {
  const flat = (n: number): Scene => new Scene(Array.from({ length: n }, (_, i) => `t${i + 1}`).join('\n'))

  test('plan + deliverables + yours: five is light, six is not', () => {
    assert.equal(isLight(flat(5).document()), true)
    assert.equal(isLight(flat(6).document()), false)
  })

  test('the three lists count together', () => {
    const scene = flat(3)
    scene.deliverables({ text: 'a' })
    scene.item({ add: { section: 'yours', text: 'b' } }, PERSON)
    assert.equal(isLight(scene.document()), true, '3 + 1 + 1')
    scene.item({ add: { section: 'yours', text: 'c' } }, PERSON)
    assert.equal(isLight(scene.document()), false, '3 + 1 + 2')
  })

  test('open questions: one is light, two are not; a resolved one does not count', () => {
    const scene = new Scene('a')
    scene.ask('Primeira?')
    assert.equal(isLight(scene.document()), true)
    scene.ask('Segunda?')
    assert.equal(isLight(scene.document()), false)
    scene.resolve('q3')
    assert.equal(isLight(scene.document()), true, 'one left open')
  })

  test('one plan item with a child is enough to leave the light form', () => {
    assert.equal(isLight(new Scene('M\n  a').document()), false)
    assert.equal(isLight(new Scene('M').document()), true)
  })

  test('an empty issue is light', () => assert.equal(isLight(new Scene().document()), true))

  const files = (n: number): NonNullable<IssueDocument['attachments']> => Array.from({ length: n }, (_, i) => ({ name: `f${i + 1}.pdf`, size: 1, at: '2026-12-12T12:00:00.000Z' }))
  const rule = { id: 'r1', text: 'Sempre testar', at: '2026-12-12T12:00:00.000Z', by: 'a1', byName: 'Ana', updated: '2026-12-12T12:00:00.000Z' }

  test('attachments: one and two stay light, three bring the parts', () => {
    const doc = new Scene('a').document()
    assert.equal(LIGHT_MAX_ATTACHMENTS, 2)
    assert.equal(isLight({ ...doc, attachments: files(1) }), true)
    assert.equal(isLight({ ...doc, attachments: files(2) }), true, 'two')
    assert.equal(isLight({ ...doc, attachments: files(3) }), false, 'three')
    assert.equal(isLight({ ...doc, attachments: [] }), true)
  })

  test('workflow: no rules is light; rules, a deviation or a model applied are not', () => {
    const doc = new Scene('a').document()
    assert.equal(isLight({ ...doc, workflow: [] }), true, 'a workflow without rules')
    assert.equal(isLight({ ...doc, workflow: [rule] }), false, 'with rules')
    assert.equal(isLight({ ...doc, wf: { from: 'w_abcdefg' } }), false, 'a model applied')
  })

  test('the form given to the header and to the layout is the one that is used', () => {
    const doc = new Scene('a').document()
    assert.equal(headerOf(doc, NOW).light, true)
    assert.equal(headerOf(doc, NOW, false).light, false)
    assert.equal(layoutOf(doc).light, true)
    assert.equal(layoutOf(doc, undefined, false).light, false)
  })
})

describe('formOf: the form holds while something is open for writing', () => {
  const small = new Scene('a').document()
  const big = new Scene('a\nb\nc\nd\ne\nf').document()

  test('nothing open: the document decides; nothing drawn yet: the document decides', () => {
    assert.equal(formOf(small, false, false), true)
    assert.equal(formOf(big, true, false), false)
    assert.equal(formOf(big, undefined, true), false, 'first drawing')
  })

  test('open: the form drawn stays, light to full and full to light', () => {
    assert.equal(formOf(big, true, true), true, 'the content grew, the light form stays')
    assert.equal(formOf(small, false, true), false, 'the content shrank, the full form stays')
  })
})

/** Two open questions take any issue out of the light form, so the summaries and counts are there to read. */
const full = (scene: Scene): Scene => { scene.ask('Uma?'); scene.ask('Outra?'); return scene }
const section = (scene: Scene, key: string) => layoutOf(scene.document()).sections.find((s) => s.key === key)!

describe('layoutOf: the three states of the newborn screen', () => {
  const emptyOf = (scene: Scene) => layoutOf(scene.document()).empty!
  const TEXTS = ['', 'um texto', '## Visão\n\nUma frase.\n\n- um tópico', '## Visão\n\nUma frase.\n\n## Outra\n\num texto']
  test('no owner: one line and the choice, whatever is written; what she wants is asked by the vision', () => {
    for (const text of TEXTS) {
      const scene = new Scene('', { owner: null })
      scene.description = text
      assert.deepEqual(emptyOf(scene), { line: 'Acabou de nascer. Escolha quem vai dirigir.', choose: true }, text)
    }
  })
  test('with an owner: no gesture, the line says who runs it and what comes, whatever is written', () => {
    for (const text of TEXTS) {
      const scene = new Scene('')
      scene.description = text
      assert.deepEqual(emptyOf(scene), { line: 'ana dirige. Perguntas, plano e entregas aparecem aqui assim que chegarem.', choose: false, owner: 'ana' }, text)
    }
  })
  test('a closed issue holds no form', () => {
    const scene = new Scene('', { owner: null })
    scene.close()
    const e = emptyOf(scene)
    assert.deepEqual(e.choose, false)
  })
})

describe('layoutOf: sections, order, emptiness', () => {
  test('a section with nothing to say does not exist; an empty issue says it was just born', () => {
    const empty = layoutOf(new Scene().document())
    assert.deepEqual(empty.sections, [])
    assert.deepEqual(empty.empty, { line: 'ana dirige. Perguntas, plano e entregas aparecem aqui assim que chegarem.', choose: false, owner: 'ana' })
    const onlyPlan = layoutOf(new Scene('M\n  a').document())
    assert.deepEqual(onlyPlan.sections.map((s) => s.key), ['plan'])
    assert.equal(onlyPlan.empty, undefined)
  })

  test('order: needs-you, deliverables, plan, yours', () => {
    const scene = new Scene('M\n  a')
    scene.item({ add: { section: 'yours', text: 'ligar' } }, PERSON)
    scene.deliverables({ text: 'planta' })
    scene.ask('Qual?')
    assert.deepEqual(keys(scene.document()), ['needs', 'deliv', 'plan', 'yours'])
    assert.deepEqual(layoutOf(scene.document()).sections.map((s) => s.title), ['Precisa de você', 'Entregáveis', 'Plano', 'Suas tarefas'])
  })

  test('the light form brings the same sections, with their counts and summaries', () => {
    const scene = new Scene('a\nb')
    scene.ask('Qual?')
    scene.deliverables({ text: 'planta' })
    const light = layoutOf(scene.document())
    assert.equal(light.light, true)
    assert.equal(light.sections[0]!.count, 1)
    assert.ok(light.sections[1]!.summary)
    assert.ok(light.sections[2]!.summary)
    scene.ask('Outra?')
    const full = layoutOf(scene.document())
    assert.equal(full.light, false)
    assert.equal(full.sections[0]!.count, 2)
  })

  test('questions: open ones first, the answered folded with the last answer in view', () => {
    const scene = new Scene('M\n  a')
    scene.ask('Qual escala?')
    scene.ask('Qual prazo?')
    scene.ask('Qual cor?')
    scene.resolve('q3', '1:50')
    scene.resolve('q4')
    const needs = layoutOf(scene.document()).sections[0]!
    assert.deepEqual(needs.groups.map((g) => [g.kind, g.ids]), [['open', ['q5']], ['answered', ['q3', 'q4']]])
    assert.equal(needs.groups[1]!.folded, true)
    assert.equal(needs.groups[1]!.label, '2 respondidas')
    assert.equal(needs.groups[1]!.peek, 'a última: Qual prazo?')
    assert.equal(needs.groups[1]!.answer, 'resolvida')
    assert.equal(needs.count, 1)
    assert.equal(needs.summary, '')
    scene.resolve('q5', 'azul')
    const done = layoutOf(scene.document()).sections[0]!
    assert.equal(done.summary, 'tudo respondido')
    assert.equal(done.count, 0)
  })

  test('counts beside the titles drop to 0 while the issue is paused, and stay when open', () => {
    const scene = new Scene('M\n  a')
    scene.ask('Qual escala?')
    const doc = scene.document()
    const counts = (d: IssueDocument): Array<number | undefined> => layoutOf(d).sections.filter((x) => x.key === 'needs' || x.key === 'deliv').map((x) => x.count)
    assert.equal(counts(doc)[0], 1)
    for (const kind of ['suspended', 'hibernated'] as const) {
      const paused: IssueDocument = { ...doc, summary: { ...doc.summary, pause: { kind, by: 'x', byName: 'X', at: doc.summary.updated } } }
      assert.deepEqual(counts(paused).filter((n) => n !== 0), [], kind)
    }
  })

  test('a question row carries its why, so the person reads why it is asked', () => {
    const scene = new Scene('a')
    scene.act((d, s) => askQuestion(d, { question: 'Qual planta?', why: 'a obra muda com ela' }, s))
    const q = scene.document().questions[0]!
    const row = questionRow(q)
    assert.equal(row.kind === 'question' ? row.why : undefined, 'a obra muda com ela')
  })

  test('a waiting delivery names its file while the file is an attachment of the issue; not waiting, or the file gone, it names none', () => {
    const scene = new Scene('M\n  a', { to: PERSON })
    scene.attachments = [{ name: 'menu.png', size: 10, at: '2026-12-12T10:00:00.000Z' }]
    scene.deliverables({ text: 'O menu' }, { text: 'O submenu' }, { text: 'Sem arquivo' })
    const ids = scene.items.deliverables.map((d) => d.id)
    scene.deliver(ids[0]!, 'menu.png')
    scene.deliver(ids[1]!, 'velho.png')
    scene.deliver(ids[2]!)
    const [one, two, three] = scene.items.deliverables.map((d) => rowOf(scene.document(), d.id))
    assert.ok(one?.kind === 'deliverable' && two?.kind === 'deliverable' && three?.kind === 'deliverable')
    assert.deepEqual([one.file, two.file, three.file], ['menu.png', undefined, undefined])
    scene.attachments = []
    const left = rowOf(scene.document(), scene.items.deliverables[0]!.id)
    assert.ok(left?.kind === 'deliverable')
    assert.equal(left.file, undefined, 'taken out of the issue')
  })

  test('a returned deliverable says its note without a doubled stop, and its checks start again; one not waiting says its state', () => {
    const scene = new Scene('M\n  a', { to: PERSON })
    scene.deliverables({ text: 'A', passlist: ['abre na guia'] }, { text: 'B' })
    const [a, b] = scene.items.deliverables.map((d) => d.id) as [string, string]
    scene.deliver(a)
    scene.returnIt(a, 'falta a guia estreita.')
    const back = rowOf(scene.document(), a)
    assert.ok(back?.kind === 'deliverable')
    assert.equal(back.note, 'Devolvida: “falta a guia estreita.” Voltou para o plano.')
    assert.deepEqual([back.passlist?.count, back.passlist?.checks[0]!.mark], ['0 de 1', 'wait'])
    const next = rowOf(scene.document(), b)
    assert.ok(next?.kind === 'deliverable')
    assert.equal(next.word, 'a fazer')
  })

  test('a redelivered one says who asked for the redo: "Você pediu: <nota>" for the person, the name for an agent', () => {
    const scene = new Scene('M\n  a', { to: PERSON })
    scene.deliverables({ text: 'A' })
    scene.deliver('d3')
    const doc = scene.document()
    const d = doc.deliverables.find((x) => x.id === 'd3')!
    Object.assign(d, { round: 2, note: 'falta a guia estreita', decidedBy: PERSON.id })
    const said = (): string | undefined => { const r = rowOf(doc, 'd3'); return r?.kind === 'deliverable' ? r.note : undefined }
    const round = (): string | undefined => { const r = rowOf(doc, 'd3'); return r?.kind === 'deliverable' ? r.round : undefined }
    assert.equal(said(), 'Você pediu: falta a guia estreita')
    assert.equal(round(), '2ª vez')
    Object.assign(d, { decidedBy: 'a9', decidedByName: 'Rita' })
    assert.equal(said(), 'Rita pediu: falta a guia estreita')
  })

  test('deliverables: waiting, coming, returned, approved folded; the summary and the aside', () => {
    const scene = new Scene('M\n  a', { to: RITA })
    scene.deliverables({ text: 'A' }, { text: 'B' }, { text: 'C' }, { text: 'D', milestone: 'p1' })
    scene.deliver('d3')
    scene.deliver('d4')
    scene.approve('d3')
    scene.returnIt('d4', 'falta')
    scene.deliver('d5')
    const deliv = layoutOf(scene.document()).sections.find((s) => s.key === 'deliv')!
    assert.deepEqual(deliv.groups.map((g) => g.kind), ['waiting', 'coming', 'returned', 'approved'])
    assert.deepEqual(deliv.groups[0]!.ids, ['d5'])
    assert.equal(deliv.groups[3]!.label, '1 aprovada')
    assert.equal(deliv.groups[3]!.peek, 'A')
    assert.equal(deliv.summary, '1 de 4 aprovadas')
    assert.deepEqual(deliv.aside, { text: '1 com', id: RITA.id, name: 'Rita' })
    assert.equal(deliv.count, 0, 'it is Rita who checks, not the person')
  })

  test('deliverables for the person: the waiting ones are the badge, with no aside', () => {
    const scene = full(new Scene('a'))
    scene.deliverables({ text: 'A' }, { text: 'B' })
    scene.deliver('d4')
    scene.deliver('d5')
    const deliv = section(scene, 'deliv')
    assert.equal(deliv.count, 2)
    assert.equal(deliv.aside, undefined)
    assert.equal(tabCount(scene.document().summary), 4, 'two questions and two deliveries')
  })

  test('plan summary in the flat form: done of live, with blocked and parked', () => {
    assert.equal(section(full(new Scene('x a\n! b\n- c\n. d')), 'plan').summary, '1 de 3 feitos, 1 impedido, 1 deixado de lado')
    assert.equal(section(full(new Scene('x a')), 'plan').summary, '1 de 1 feito')
  })

  test('plan summary with milestones: marcos done of the first level, blocked ones named', () => {
    const scene = new Scene('A\n  x a\n  x b\nB\n  ! c\nC\n  . d\nD\n  - e')
    assert.equal(layoutOf(scene.document()).sections[0]!.summary, '1 de 3 marcos feitos, 1 impedido')
    assert.equal(layoutOf(new Scene('A\n  x a').document()).sections[0]!.summary, '1 de 1 marco feito')
  })

  test('the blocked number counts the deepest blocked items; the bar counts milestones', () => {
    const plan = layoutOf(new Scene('A\n  ! a\n  ! b\n  ! e\nB\n  G\n    ! c\n  . d\n! E\n- F\n  ! f').document()).sections[0]!
    // a, b, e, c and the childless milestone E: not the group G over c, nothing under the parked F.
    assert.equal(plan.summary, '0 de 3 marcos feitos, 5 impedidos')
    assert.deepEqual(plan.bar, { done: 0, doing: 0, blocked: 3, all: 3 })
    // A blocked milestone with nothing blocked inside is itself what is stuck.
    assert.equal(layoutOf(new Scene('A\n  x a\n! B').document()).sections[0]!.summary, '1 de 2 marcos feitos, 1 impedido')
  })

  test('the summary carries the same milestone count as the plan section', () => {
    const doc = new Scene('A\n  x a\nB\n  ! c\nC\n  . d\nD\n  - e').document()
    const bar = layoutOf(doc).sections.find((s) => s.key === 'plan')!.bar
    assert.deepEqual(bar, { done: 1, doing: 0, blocked: 1, all: 3 })
    assert.deepEqual(doc.summary.milestones, bar)
  })

  test('yours: how many are left', () => {
    const scene = full(new Scene())
    scene.item({ add: { section: 'yours', text: 'a' } }, PERSON)
    scene.item({ add: { section: 'yours', text: 'b' } }, PERSON)
    assert.equal(section(scene, 'yours').summary, '2 por fazer')
    scene.item({ ids: ['y3', 'y4'], done: true }, PERSON)
    assert.equal(section(scene, 'yours').summary, 'tudo feito')
  })

  test('a closed issue has no badge on the questions', () => {
    const scene = new Scene('M\n  a')
    scene.ask('Qual?')
    scene.close()
    assert.equal(layoutOf(scene.document()).sections[0]!.count, 0)
  })
})

describe('rows', () => {
  test('a question: its parts, the act, and the resolved one with its answer', () => {
    const scene = new Scene('a')
    scene.ask('Qual escala?')
    let row = rowOf(scene.document(), 'q2')!
    assert.equal(row.kind, 'question')
    if (row.kind === 'question') { assert.equal(row.open, true); assert.deepEqual(row.acts, [{ id: 'resolve', label: 'Resolver' }, { id: 'talk', label: 'Conversar' }]) }
    scene.resolve('q2', '1:50')
    row = rowOf(scene.document(), 'q2')!
    if (row.kind === 'question') { assert.equal(row.open, false); assert.equal(row.answer, '1:50'); assert.deepEqual(row.acts, []) }
  })

  test('a deliverable waiting: Aprovar (the main act when it is for the person) and Devolver; round, description and passlist', () => {
    const scene = new Scene('a')
    scene.deliverables({ text: 'Planta', description: 'O PDF da casa' })
    scene.deliver('d2')
    scene.returnIt('d2', 'falta a cozinha')
    scene.deliver('d2')
    const row = rowOf(scene.document(), 'd2')!
    assert.equal(row.kind, 'deliverable')
    if (row.kind !== 'deliverable') return
    assert.deepEqual(row.acts, [{ id: 'approve', label: 'Aprovar', primary: true }, { id: 'return', label: 'Devolver' }, { id: 'talk', label: 'Conversar' }])
    assert.equal(row.round, '2ª vez')
    assert.equal(row.description, 'O PDF da casa')
    assert.deepEqual(row.passlist?.of, { passed: 1, all: 1 })
    assert.equal(row.state, 'delivered')
  })

  test('the passlist: how many passed and the mark of each check, in every state', () => {
    const scene = new Scene('a')
    scene.deliverables({ text: 'Planta', passlist: ['tem escala', 'tem a cozinha', 'cabe em A3'] })
    const { id, passlist } = scene.items.deliverables[0]!
    const said = (): unknown[] => { const r = rowOf(scene.document(), id); assert.ok(r?.kind === 'deliverable'); return [r.state, r.passlist!.count, r.passlist!.checks.map((c) => c.mark).join(' '), r.passlist!.hint] }
    assert.deepEqual(said(), ['planned', '0 de 3', 'wait wait wait', undefined])
    scene.pass(passlist[1]!.id)
    assert.deepEqual(said(), ['planned', '1 de 3', 'wait pass wait', undefined])
    scene.pass(passlist[1]!.id, false)
    assert.deepEqual(said(), ['planned', '0 de 3', 'wait wait wait', undefined])
    scene.deliver(id)
    assert.deepEqual(said(), ['delivered', '3 de 3', 'pass pass pass', undefined])
    scene.returnIt(id, 'refaça')
    assert.deepEqual(said(), ['returned', '0 de 3', 'wait wait wait', undefined])
    scene.deliver(id)
    scene.approve(id)
    assert.deepEqual(said(), ['approved', '3 de 3', 'pass pass pass', undefined])
  })

  test('delivered or approved with no mark at all: from before the passlist, said so; one mark is enough to count', () => {
    const hint = 'Entregue antes de a passlist existir. As verificações vieram do texto antigo, sem registro de passagem.'
    const old = (state: 'delivered' | 'approved' | 'planned' | 'returned', marks = 0, n = 3) =>
      passlistOf({ state, passlist: Array.from({ length: n }, (_, i) => ({ id: `c${i + 1}`, text: `t${i}`, ...(i < marks ? { passed: { at: '2026-12-12T10:00:00.000Z', by: 'a1', byName: 'ana' } } : {}) })) })!
    for (const state of ['delivered', 'approved'] as const) {
      const v = old(state)
      assert.deepEqual([v.count, v.of, v.hint, v.checks.map((c) => c.mark)], ['3 verificações', undefined, hint, ['none', 'none', 'none']], state)
      assert.deepEqual([old(state, 1).count, old(state, 1).hint, old(state, 1).checks.map((c) => c.mark)], ['1 de 3', undefined, ['pass', 'wait', 'wait']], state)
    }
    for (const state of ['planned', 'returned'] as const) assert.deepEqual([old(state).count, old(state).hint], ['0 de 3', undefined], state)
    assert.deepEqual([old('approved', 0, 1).count, old('approved', 0, 1).hint], ['1 verificação', 'Entregue antes de a passlist existir. A verificação veio do texto antigo, sem registro de passagem.'])
  })

  test('no description and no passlist: the row has neither', () => {
    const scene = new Scene('a')
    scene.deliverables({ text: 'Planta' })
    const row = rowOf(scene.document(), scene.items.deliverables[0]!.id)!
    assert.deepEqual(['description' in row, 'passlist' in row], [false, false])
  })

  test('a deliverable not delivered goes as its milestone goes; a finished milestone is still "fazendo"', () => {
    const scene = new Scene('M\n  a\n  b')
    scene.deliverables({ text: 'Planta', milestone: 'p1' })
    const word = (): string => (rowOf(scene.document(), 'd4') as { word: string }).word
    assert.equal(word(), 'a fazer')
    scene.item({ ids: ['p2'], state: 'doing' })
    assert.equal(word(), 'fazendo')
    scene.item({ ids: ['p2', 'p3'], state: 'done' })
    assert.equal(word(), 'fazendo')
  })

  test('the returned one says it went back to the plan; the approved one has no act', () => {
    const scene = new Scene('a')
    scene.deliverables({ text: 'A' }, { text: 'B' })
    scene.deliver('d2')
    scene.deliver('d3')
    scene.returnIt('d2', 'refaça')
    scene.approve('d3')
    const returned = rowOf(scene.document(), 'd2')!
    if (returned.kind === 'deliverable') assert.equal(returned.note, 'Devolvida: “refaça”. Voltou para o plano.')
    const approved = rowOf(scene.document(), 'd3')!
    if (approved.kind === 'deliverable') assert.deepEqual(approved.acts, [])
  })

  test('plan and yours rows; an id nobody has is nothing', () => {
    const scene = new Scene('! a')
    scene.item({ add: { section: 'yours', text: 'ligar' } }, PERSON)
    assert.deepEqual(rowOf(scene.document(), 'p1'), { kind: 'plan', id: 'p1', text: 'a', state: 'blocked', word: 'impedido' })
    assert.deepEqual(rowOf(scene.document(), 'y2'), { kind: 'yours', id: 'y2', text: 'ligar', done: false })
    assert.equal(rowOf(scene.document(), 'p9'), undefined)
    assert.equal(rowOf(scene.document(), 'zz'), undefined)
  })
})

describe('headerOf', () => {
  test('"com você" and "<dono> faz": the questions and the deliveries of the person, the leaf being done and how many more', () => {
    const scene = new Scene('M\n  > a\n  > b\n  c')
    scene.ask('Qual?')
    scene.ask('Outra?')
    scene.deliverables({ text: 'A' })
    scene.deliver('d7')
    const head = headerOf(scene.document(), NOW)
    assert.equal(head.light, false)
    assert.deepEqual(head.parts, [
      { kind: 'with-you', text: 'com você: 2 perguntas, 1 entrega', count: 3 },
      { kind: 'doing', who: 'ana', whoId: 'a1', text: 'a', more: 1, title: 'ana faz: a' },
    ])
  })

  test('when the issue is for an agent, it "confere" and nothing waits for the person', () => {
    const scene = new Scene('M\n  a\n  b', { to: RITA })
    scene.deliverables({ text: 'A' }, { text: 'B' })
    scene.deliver('d4')
    scene.deliver('d5')
    const head = headerOf(scene.document(), NOW)
    // Nobody works on it: the turn says who it waits for, once.
    assert.deepEqual([head.turn?.words, head.parts], ['espera Rita', []])
    scene.item({ ids: ['p2'], state: 'doing' })
    const going = headerOf(scene.document(), NOW)
    assert.equal(going.turn, undefined)
    assert.deepEqual(going.parts.find((p) => p.kind === 'checking'), { kind: 'checking', who: 'Rita', whoId: RITA.id, text: 'Rita confere 2 entregas' })
  })

  test('nothing in course, and the light form: no line at all', () => {
    assert.deepEqual(headerOf(new Scene('M\n  a').document(), NOW).parts, [{ kind: 'idle', text: 'Nada em curso.' }])
    const light = new Scene('a')
    light.ask('Qual?')
    const head = headerOf(light.document(), NOW)
    assert.equal(head.light, true)
    assert.deepEqual(head.parts, [])
  })

  test('closed: the strip with its way back, the line with whose aval', () => {
    const scene = new Scene('M\n  a')
    scene.close()
    const head = headerOf(scene.document(), NOW)
    assert.deepEqual(head.strip, { icon: 'check-circle', text: 'Encerrada. Tudo continua aqui.', act: { id: 'reopen', label: 'Reabrir' } })
    assert.deepEqual(head.parts, [{ kind: 'closed', who: 'ana', whoId: 'a1', aval: 'com o seu aval' }])
    const other = new Scene('M\n  a', { to: RITA })
    other.close()
    assert.equal((headerOf(other.document(), NOW).parts[0] as { aval: string }).aval, 'com o aval de Rita')
  })

  test('paused: the line says who paused it, the strip why, since when and the way back', () => {
    const at = '2026-12-09T12:00:00.000Z'
    const scene = new Scene('M\n  > a')
    scene.issue.pause = { kind: 'suspended', reason: 'espera o contrato', by: 'user', byName: 'Guga', at }
    const head = headerOf(scene.document(), NOW)
    assert.deepEqual([head.turn?.icon, head.turn?.words, head.parts], ['pause', 'suspensa por você', []])
    assert.deepEqual(head.strip, { icon: 'pause-circle', text: 'Suspensa. O dono parou onde estava.', more: 'espera o contrato · há 3 dias', act: { id: 'resume', label: 'Retomar' } })
    scene.issue.pause = { kind: 'hibernated', by: 'a1', byName: 'ana', at }
    const asleep = headerOf(scene.document(), NOW)
    assert.deepEqual(asleep.parts.map((p) => p.kind), ['with-you'], 'an agent\'s pause she has not seen still waits for her')
    assert.equal(asleep.strip?.icon, 'moon')
    assert.equal(asleep.strip?.more, 'há 3 dias')
    const light = new Scene('a')
    light.issue.pause = { kind: 'suspended', by: 'user', byName: 'Guga', at }
    assert.deepEqual(headerOf(light.document(), NOW).parts, [])
    assert.equal(headerOf(light.document(), NOW).strip?.act.id, 'resume', 'the light form has the strip too')
  })

  test('firstWaiting: the first open question, then the first delivery she checks; nothing when it is for an agent', () => {
    const scene = new Scene('M\n  a')
    assert.equal(firstWaiting(scene.document()), undefined)
    scene.deliverables({ text: 'A' })
    const d = scene.items.deliverables[0]!.id
    scene.deliver(d)
    assert.equal(firstWaiting(scene.document()), d)
    scene.ask('Primeira?')
    scene.ask('Segunda?')
    assert.equal(firstWaiting(scene.document()), scene.items.questions[0]!.id)
    scene.resolve(scene.items.questions[0]!.id, 'sim')
    assert.equal(firstWaiting(scene.document()), scene.items.questions[1]!.id)
    const other = new Scene('M\n  a', { to: RITA })
    other.deliverables({ text: 'A' })
    other.deliver(other.items.deliverables[0]!.id)
    assert.equal(firstWaiting(other.document()), undefined)
  })

  test('the description sign exists only with a description', () => {
    const scene = new Scene('a')
    assert.equal(headerOf(scene.document(), NOW).hasDescription, false)
    scene.set({ description: true })
    assert.equal(headerOf(scene.document(), NOW).hasDescription, true)
    assert.equal(headerOf(scene.document(), NOW).title, 'Levantar a planta')
  })
})

describe('propsOf and the words', () => {
  test('state, owner, to and channel on the folded bar; the rest in the table, in the drawing\'s order; one with no value is not there', () => {
    const props = propsOf(new Scene('a').document().summary)
    assert.deepEqual(props.map((p) => p.key), ['state', 'owner', 'to', 'channel', 'openedBy', 'opened', 'changed'])
    assert.deepEqual(props.filter((p) => p.main).map((p) => p.label), ['momento', 'dono', 'para', 'canal'])
    assert.deepEqual(props[2]!.value, { kind: 'agent', id: 'user', name: 'você' })
    assert.deepEqual(props[1]!.value, { kind: 'agent', id: 'a1', name: 'ana' })
    assert.equal((props[0]!.value as { word: string }).word, 'planejando')
    const full = new Scene('a')
    full.set({ tags: ['obra'] })
    full.issue.desk = 'd1'
    assert.deepEqual(propsOf(full.document().summary, undefined, () => 'Obra', '3 regras, 1 desvio').map((p) => p.label), ['momento', 'dono', 'para', 'canal', 'aberta por', 'etiquetas', 'aberta em', 'mudou em', 'workflow', 'mesa'])
    const noOwner = propsOf(new Scene('a', { owner: null }).document().summary)
    assert.equal(noOwner.some((p) => p.key === 'owner'), false)
    const scene = new Scene('a')
    scene.set({ tags: ['obra', 'planta'] })
    assert.deepEqual(propsOf(scene.document().summary).find((p) => p.key === 'tags')!.value, { kind: 'tags', tags: ['obra', 'planta'] })
  })

  test('a suggestion is labelled once, however whoever asked wrote it', () => {
    assert.equal(suggestionText('pode, com confirmação'), 'Sugestão: pode, com confirmação')
    for (const own of ['Sugestão: pode', 'sugestão: pode', 'SUGESTÃO : pode']) assert.equal(suggestionText(own), own)
    assert.equal(suggestionText('Sugestão do time: pode'), 'Sugestão: Sugestão do time: pode', 'only the label itself counts')
  })

  test('valuesThatFit: whole values, from the last to the first; the "+N" takes its place; the first always stays', () => {
    const w = [50, 100, 60, 90]
    assert.equal(valuesThatFit(w, 339, 13, 20), 4, 'exactly all: 300 and three gaps')
    assert.equal(valuesThatFit(w, 338, 13, 20), 3)
    assert.equal(valuesThatFit(w, 269, 13, 20), 3, '236, a gap and the +N')
    assert.equal(valuesThatFit(w, 268, 13, 20), 2)
    assert.equal(valuesThatFit(w, 10, 13, 20), 1)
  })

  test('valuesThatFit: the first `keep` values stay whatever the room (the state and the owner)', () => {
    const w = [90, 160, 60, 90]
    assert.equal(valuesThatFit(w, 340, 13, 20, 2), 2)
    assert.equal(valuesThatFit(w, 150, 13, 20, 2), 2)
    assert.equal(valuesThatFit(w.slice(0, 2), 150, 13, 20, 2), 2)
    assert.equal(valuesThatFit(w, 999, 13, 20, 2), 4)
  })

  test('the stage words are Portuguese (words.ts)', () => {
    assert.deepEqual(STAGE_NAME, { planning: 'planejando', impeded: 'impedida', doing: 'andando', presenting: 'apresentando', closed: 'encerrada' })
  })

  test('whenText: hoje, ontem, the day and month, another year', () => {
    const now = new Date(2026, 11, 12, 15, 0).getTime()
    const at = (y: number, m: number, d: number, h: number, mi: number): string => new Date(y, m, d, h, mi).toISOString()
    assert.equal(whenText(at(2026, 11, 12, 14, 10), now), 'hoje, 14:10')
    assert.equal(whenText(at(2026, 11, 11, 9, 5), now), 'ontem, 09:05')
    assert.equal(whenText(at(2026, 10, 3, 12, 31), now), '3 nov, 12:31')
    assert.equal(whenText(at(2025, 11, 12, 8, 0), now), '12 dez 2025, 08:00')
    assert.equal(whenText('lixo', now), 'lixo')
  })

  test('plural', () => {
    assert.equal(plural(1, 'pergunta', 'perguntas'), '1 pergunta')
    assert.equal(plural(0, 'pergunta', 'perguntas'), '0 perguntas')
    assert.equal(plural(3, 'pergunta', 'perguntas'), '3 perguntas')
  })

  test('the screen and the daemon say the deliverable states with the same words', () => {
    assert.deepEqual(VIEW_DELIVERABLE, { planned: 'por entregar', delivered: 'espera aval', approved: 'aprovada', returned: 'devolvida', parked: 'deixada de lado' })
    assert.deepEqual(VIEW_DELIVERABLE, DELIVERABLE_STATE_NAME)
  })
})

test('ANA is who the fixture opens issues for (the bar reads her name)', () => assert.equal(ANA.name, 'ana'))
