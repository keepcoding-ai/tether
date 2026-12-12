// What the issue's screen shows (extensions/issues/renderer/view-rules.ts): the light form and its boundaries, the sections and
// their order, the header's line, the properties and every text. Documents come from the daemon's own rules (issues-screen-fixture).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { DELIVERABLE_STATE_NAME } from '../../extensions/issues/item-rules.ts'
import { derivePlan, PLAN_STATE_NAME } from '../../extensions/issues/plan-rules.ts'
import {
  derivePlanView, headerOf, isLight, layoutOf, plural, propsOf, rowOf, tabCount, whenText, DELIVERABLE_STATE_NAME as VIEW_DELIVERABLE, PLAN_STATE_NAME as VIEW_PLAN, STAGE_NAME,
} from '../../extensions/issues/renderer/view-rules.ts'
import type { IssueDocument, PlanItem } from '../../extensions/issues/schema.ts'
import { ANA, bigOutline, PERSON, Scene } from './issues-screen-fixture.ts'

const RITA = { id: 'r1', name: 'Rita' }
const keys = (doc: IssueDocument): string[] => layoutOf(doc).sections.map((s) => s.key)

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
})

/** Two open questions take any issue out of the light form, so the summaries and counts are there to read. */
const full = (scene: Scene): Scene => { scene.ask('Uma?'); scene.ask('Outra?'); return scene }
const section = (scene: Scene, key: string) => layoutOf(scene.document()).sections.find((s) => s.key === key)!

describe('layoutOf: sections, order, emptiness', () => {
  test('a section with nothing to say does not exist; an empty issue says it was just born', () => {
    const empty = layoutOf(new Scene().document())
    assert.deepEqual(empty.sections, [])
    assert.match(empty.empty!, /Acabou de nascer\. Conte a ana o que você quer/)
    assert.match(layoutOf(new Scene('', { owner: null }).document()).empty!, /Escolha um dono/)
    const onlyPlan = layoutOf(new Scene('M\n  a').document())
    assert.deepEqual(onlyPlan.sections.map((s) => s.key), ['plan'])
    assert.equal(onlyPlan.empty, undefined)
  })

  test('order: precisa de você, entregáveis, plano, seus', () => {
    const scene = new Scene('M\n  a')
    scene.item({ add: { section: 'yours', text: 'ligar' } }, PERSON)
    scene.deliverables({ text: 'planta' })
    scene.ask('Qual?')
    assert.deepEqual(keys(scene.document()), ['needs', 'deliv', 'plan', 'yours'])
    assert.deepEqual(layoutOf(scene.document()).sections.map((s) => s.title), ['precisa de você', 'entregáveis', 'plano', 'seus'])
  })

  test('the light form brings the same sections without counts, summaries or asides', () => {
    const scene = new Scene('a\nb')
    scene.ask('Qual?')
    scene.deliverables({ text: 'planta' })
    const light = layoutOf(scene.document())
    assert.equal(light.light, true)
    for (const s of light.sections) { assert.equal(s.count, undefined); assert.equal(s.summary, undefined); assert.equal(s.aside, undefined) }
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
    assert.equal(needs.groups[1]!.peek, 'a última: Qual prazo? resolvida')
    assert.equal(needs.count, 1)
    assert.equal(needs.summary, '')
    scene.resolve('q5', 'azul')
    const done = layoutOf(scene.document()).sections[0]!
    assert.equal(done.summary, 'tudo respondido')
    assert.equal(done.count, 0)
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
    assert.equal(deliv.aside, '1 com Rita')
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
    assert.equal(section(full(new Scene('x a\n! b\n- c\n. d')), 'plan').summary, '1 de 3 feitos, 1 travado, 1 parado')
    assert.equal(section(full(new Scene('x a')), 'plan').summary, '1 de 1 feito')
  })

  test('plan summary with milestones: marcos done of the first level, blocked ones named', () => {
    const scene = new Scene('A\n  x a\n  x b\nB\n  ! c\nC\n  . d\nD\n  - e')
    assert.equal(layoutOf(scene.document()).sections[0]!.summary, '1 de 3 marcos feitos, 1 travado')
    assert.equal(layoutOf(new Scene('A\n  x a').document()).sections[0]!.summary, '1 de 1 marco feito')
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
    if (row.kind === 'question') { assert.equal(row.open, true); assert.deepEqual(row.acts, [{ id: 'resolve', label: 'Resolver' }]) }
    scene.resolve('q2', '1:50')
    row = rowOf(scene.document(), 'q2')!
    if (row.kind === 'question') { assert.equal(row.open, false); assert.equal(row.answer, '1:50'); assert.deepEqual(row.acts, []) }
  })

  test('a deliverable waiting: Aprovar (the main act when it is for the person) and Devolver; round and how', () => {
    const scene = new Scene('a')
    scene.deliverables({ text: 'Planta', how: 'abra o PDF' })
    scene.deliver('d2')
    scene.returnIt('d2', 'falta a cozinha')
    scene.deliver('d2')
    const row = rowOf(scene.document(), 'd2')!
    assert.equal(row.kind, 'deliverable')
    if (row.kind !== 'deliverable') return
    assert.deepEqual(row.acts, [{ id: 'approve', label: 'Aprovar', primary: true }, { id: 'return', label: 'Devolver' }])
    assert.equal(row.round, '2ª vez')
    assert.equal(row.howLabel, 'Como conferir:')
    assert.equal(row.state, 'delivered')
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
    assert.deepEqual(rowOf(scene.document(), 'p1'), { kind: 'plan', id: 'p1', text: 'a', state: 'blocked', word: 'travado' })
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
    const head = headerOf(scene.document())
    assert.equal(head.light, false)
    assert.deepEqual(head.parts, [
      { kind: 'with-you', text: 'com você: 2 perguntas, 1 entrega', count: 3 },
      { kind: 'doing', who: 'ana', text: 'a', more: 1, title: 'ana faz: a' },
    ])
  })

  test('when the issue is for an agent, it "confere" and nothing waits for the person', () => {
    const scene = new Scene('M\n  a\n  b', { to: RITA })
    scene.deliverables({ text: 'A' }, { text: 'B' })
    scene.deliver('d4')
    scene.deliver('d5')
    const head = headerOf(scene.document())
    assert.deepEqual(head.parts, [{ kind: 'checking', who: 'Rita', text: 'Rita confere 2 entregas' }])
  })

  test('nothing in course, and the light form: no line at all', () => {
    assert.deepEqual(headerOf(new Scene('M\n  a').document()).parts, [{ kind: 'idle', text: 'Nada em curso.' }])
    const light = new Scene('a')
    light.ask('Qual?')
    const head = headerOf(light.document())
    assert.equal(head.light, true)
    assert.deepEqual(head.parts, [])
  })

  test('closed: the strip with its way back, the line with whose aval', () => {
    const scene = new Scene('M\n  a')
    scene.close()
    const head = headerOf(scene.document())
    assert.deepEqual(head.strip, { text: 'Encerrada. Tudo continua aqui.', act: { id: 'reopen', label: 'Reabrir' } })
    assert.deepEqual(head.parts, [{ kind: 'closed', text: 'Encerrada', aval: 'com o seu aval' }])
    const other = new Scene('M\n  a', { to: RITA })
    other.close()
    assert.equal((headerOf(other.document()).parts[0] as { aval: string }).aval, 'com o aval de Rita')
  })

  test('the description sign exists only with a description', () => {
    const scene = new Scene('a')
    assert.equal(headerOf(scene.document()).hasDescription, false)
    scene.set({ description: true })
    assert.equal(headerOf(scene.document()).hasDescription, true)
    assert.equal(headerOf(scene.document()).title, 'Levantar a planta')
  })
})

describe('propsOf and the words', () => {
  test('state, owner, para on the bar; the rest in the table; one with no value is not there', () => {
    const props = propsOf(new Scene('a').document().summary)
    assert.deepEqual(props.map((p) => p.key), ['state', 'owner', 'to', 'openedBy', 'opened', 'changed'])
    assert.deepEqual(props.filter((p) => p.main).map((p) => p.label), ['estado', 'dono', 'para'])
    assert.deepEqual(props[2]!.value, { kind: 'agent', id: 'user', name: 'você' })
    assert.deepEqual(props[1]!.value, { kind: 'agent', id: 'a1', name: 'ana' })
    assert.equal((props[0]!.value as { word: string }).word, 'planejando')
    const noOwner = propsOf(new Scene('a', { owner: null }).document().summary)
    assert.equal(noOwner.some((p) => p.key === 'owner'), false)
    const scene = new Scene('a')
    scene.set({ tags: ['obra', 'planta'] })
    assert.deepEqual(propsOf(scene.document().summary).find((p) => p.key === 'tags')!.value, { kind: 'tags', tags: ['obra', 'planta'] })
  })

  test('the stage words are the daemon\'s own', () => {
    assert.deepEqual(STAGE_NAME, { planning: 'planejando', doing: 'fazendo', presenting: 'apresentando', closed: 'fechada' })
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

  test('the state words are the daemon\'s (they cannot drift apart)', () => {
    assert.deepEqual(VIEW_PLAN, PLAN_STATE_NAME)
    assert.deepEqual(VIEW_DELIVERABLE, DELIVERABLE_STATE_NAME)
  })
})

describe('derivePlanView is the daemon\'s derivePlan (the renderer cannot load zod, so the walk is kept twice and compared)', () => {
  const same = (plan: readonly PlanItem[]): void => {
    const mine = derivePlanView(plan)
    const theirs = derivePlan(plan)
    assert.deepEqual(mine.nodes.map((n) => [n.item.id, n.depth, n.kids, n.end, n.state]), theirs.nodes.map((n) => [n.item.id, n.depth, n.kids, n.end, n.state]))
    assert.deepEqual(mine.counts, theirs.counts)
    assert.deepEqual([...mine.at], [...theirs.at])
  }

  test('hand made plans: groups, parking, groups of groups', () => {
    same(new Scene('A\n  x a\n  x b\nB\n  ! c\n  > d\nC\n  . e\n  - f\nD\n  - g\nE\n  M\n    x h\n    . i\n  x j\n- F\n  . k').document().plan)
    same(new Scene().document().plan)
  })

  test('a big plan, and a random one', () => {
    same(new Scene(bigOutline(10, 20)).document().plan)
    let seed = 7
    const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
    const marks = ['', 'x ', '> ', '! ', '. ', '- ']
    for (let round = 0; round < 25; round++) {
      const lines: string[] = []
      let depth = 0
      for (let i = 0; i < 30; i++) {
        depth = Math.min(rnd(depth + 2), 5)
        lines.push(`${'  '.repeat(depth)}${marks[rnd(marks.length)]}item${i}`)
      }
      // The outline refuses a line deeper than one level below the one before it.
      const fixed = lines.map((l, i) => {
        const d = (l.length - l.trimStart().length) / 2
        const before = i === 0 ? -1 : (lines[i - 1]!.length - lines[i - 1]!.trimStart().length) / 2
        return `${'  '.repeat(Math.min(d, before + 1))}${l.trimStart()}`
      })
      let scene: Scene
      try { scene = new Scene(fixed.join('\n')) } catch { continue }
      same(scene.document().plan)
    }
  })
})

test('ANA is who the fixture opens issues for (the bar reads her name)', () => assert.equal(ANA.name, 'ana'))
