// The words on the screen are Portuguese: the issue's tab (an issue in each moment, items in each state, the bar's properties and the
// ⋯ menu), the pad, a speech's quote, the strip and the picker. The test mounts the screens over the fake DOM and fails when one of the
// model's English keys shows up as a WORD in a text, a title or an aria-label. The table itself (extensions/issues/words.ts) is checked too.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { FNode } from './issues-pane-rig.ts'
import { setupActs, tick, type ActsRig } from './issues-acts-rig.ts'
import { blocking } from './issues-hold-fixture.ts'
import { ISSUE_ID, PERSON, Scene, stampOf } from './issues-screen-fixture.ts'
import { addDeliverables, deliver, approve } from '../../extensions/issues/item-rules.ts'
import { pauseIssue } from '../../extensions/issues/rules.ts'
import { MOMENTS, BYS, FILTER_WORD, stateWord, stateOf, chipName } from '../../extensions/issues/renderer/pad-rules.ts'
import { itemFacts, quoteView } from '../../extensions/issues/renderer/quote-rules.ts'
import { headerOf, layoutOf, propsOf, rowOf } from '../../extensions/issues/renderer/view-rules.ts'
import { COLUMN_NAME, DELIVERABLE_STATE_NAME, PAUSE_MANY, PAUSE_NAME, PROP_LABEL, SECTION_TITLE, STAGE_MANY, STAGE_NAME, STATE_WORD, blockedIssuesCount, deliveryState, issueNo, issueSpoken, issueTitled, planStateCount } from '../../extensions/issues/words.ts'
import { PLAN_STATE_NAME } from '../../extensions/issues/plan-walk.ts'
import type { Summary } from '../../extensions/issues/schema.ts'

/** The model's English keys, which the person must never read as words. */
const ENGLISH = new Set([
  'needs-you', 'needs', 'deliverables', 'deliverable', 'plan', 'yours', 'attachments', 'planning', 'impeded', 'doing', 'presenting', 'closed', 'suspended', 'hibernated',
  'planned', 'blocked', 'done', 'parked', 'delivered', 'approved', 'returned', 'state', 'owner', 'to', 'channel', 'opened-by', 'tags', 'tag', 'opened', 'changed',
  'priority', 'desk', 'depends-on', 'stage', 'reopen',
])
/** The English words in a text (a word is a run of letters and hyphens; the model's own keys never reach the person). */
export const englishIn = (text: string): string[] => (text.toLowerCase().match(/[\p{L}][\p{L}-]*/gu) ?? []).filter((w) => ENGLISH.has(w))

/** The texts, titles and aria-labels under a node. */
function shown(root: FNode): string[] {
  const out: string[] = []
  for (const n of root.all()) {
    if (n.isText) { out.push(n.data); continue }
    if (n.title) out.push(n.title)
    const aria = n.getAttribute('aria-label')
    if (aria) out.push(aria)
    if (n.placeholder) out.push(n.placeholder)
  }
  return out
}
const leaks = (texts: readonly string[]): string[] => texts.flatMap((t) => englishIn(t).map((w) => `${w} in “${t}”`))

/** Opens the ⋯ menu of the tab and gives every label and hint in it, the submenus' too. */
function menuTexts(r: ActsRig): string[] {
  r.el.querySelector('.is-more')?.fire('click')
  const out: string[] = []
  const walk = (rows: readonly unknown[]): void => {
    for (const row of rows) {
      if (row === 'sep' || typeof row !== 'object' || row === null) continue
      const x = row as { label?: string; hint?: string; children?: unknown[] }
      if (x.label) out.push(x.label)
      if (x.hint) out.push(x.hint)
      if (x.children) walk(x.children)
    }
  }
  for (const m of r.menus) walk(m.rows)
  return out
}

/** The id of the n-th item of a list. */
const idOf = (s: Scene, list: 'plan' | 'questions' | 'yours' | 'deliverables', n: number): string => s.items[list][n]!.id

/** An issue with an item in each state of the plan, a question, a task of the person, deliverables in each state and a channel. */
function full(): Scene {
  const s = new Scene('um\ndois\ntres\nquatro\ncinco')
  s.item({ ids: [idOf(s, 'plan', 0)], state: 'done' })
  s.item({ ids: [idOf(s, 'plan', 1)], state: 'doing' })
  s.item({ ...blocking(idOf(s, 'plan', 2)), why: 'falta a chave' })
  s.item({ ids: [idOf(s, 'plan', 3)], state: 'parked' })
  s.ask('Qual planta?')
  s.item({ add: { section: 'yours', text: 'Ver o orçamento' } })
  s.deliverables({ text: 'Planta lida' }, { text: 'Corte feito' }, { text: 'Laudo' }, { text: 'Foto' })
  s.act((d, st) => deliver(d, { item: idOf(s, 'deliverables', 1), how: 'abra o arquivo' }, st))
  s.act((d, st) => deliver(d, { item: idOf(s, 'deliverables', 2), how: 'abra' }, st))
  s.act((d, st) => approve(d, { items: [idOf(s, 'deliverables', 2)] }, st, s.issue.to), PERSON)
  s.issue.tags = ['obra', 'urgente']
  s.issue.channel = 'c_1'
  s.issue.desk = 'd_obra'
  return s
}

describe('the number of an issue', () => {
  test('one place writes it: alone, before a title, and as a screen reader says it', () => {
    assert.equal(issueNo(16), '#16')
    assert.equal(issueTitled({ number: 16, title: 'Planta' }), '#16 Planta')
    assert.equal(issueSpoken({ number: 16, title: 'Planta' }), 'issue 16: Planta')
  })
})

describe('the table of words', () => {
  test('one table holds the words, and the tables of the other files come from it', () => {
    assert.deepEqual(STAGE_NAME, { planning: 'planejando', impeded: 'impedida', doing: 'andando', presenting: 'apresentando', closed: 'encerrada' })
    assert.deepEqual(STAGE_MANY.closed, 'encerradas')
    assert.deepEqual(COLUMN_NAME, { planning: 'planejando', impeded: 'impedida', doing: 'andando', presenting: 'apresentando', closed: 'encerradas' })
    assert.deepEqual(STATE_WORD, { planned: 'a fazer', doing: 'fazendo', blocked: 'impedido', done: 'feito', parked: 'deixado de lado' })
    assert.deepEqual(PLAN_STATE_NAME, STATE_WORD)
    assert.deepEqual(SECTION_TITLE, { hold: 'O que impede', vision: 'Visão', needs: 'Precisa de você', deliv: 'Entregas', plan: 'Plano', yours: 'Suas tarefas', attachments: 'Anexos', workflow: 'Workflow' })
    assert.deepEqual(DELIVERABLE_STATE_NAME, { planned: 'por entregar', delivered: 'espera aval', approved: 'aprovada', returned: 'devolvida', parked: 'deixada de lado' })
    assert.equal(PROP_LABEL.openedBy, 'aberta por')
    assert.deepEqual(PAUSE_NAME, { suspended: 'suspensa', hibernated: 'hibernada' })
    assert.deepEqual(PAUSE_MANY, { suspended: 'suspensas', hibernated: 'hibernadas' })
  })

  test('the words agree in gender and number', () => {
    assert.equal(planStateCount('blocked', 2), '2 impedidos')
    assert.equal(planStateCount('blocked', 1), '1 impedido')
    assert.equal(planStateCount('parked', 3), '3 deixados de lado')
    assert.equal(`1 entrega ${deliveryState('approved', 1)}`, '1 entrega aprovada')
    assert.equal(`2 entregas ${deliveryState('approved', 2)}`, '2 entregas aprovadas')
    assert.equal(deliveryState('delivered', 2), 'esperam aval')
  })

  test('no value of the table is an English key', () => {
    const all = [...Object.values(STAGE_NAME), ...Object.values(STAGE_MANY), ...Object.values(STATE_WORD), ...Object.values(SECTION_TITLE), ...Object.values(PROP_LABEL), ...Object.values(DELIVERABLE_STATE_NAME)]
    assert.deepEqual(leaks(all), [])
  })
})

describe('the issue tab', () => {
  test('an issue in each moment says no English word, in the bar, the sections, the rows and the menu', async () => {
    const moments: [string, (s: Scene) => void][] = [
      ['planning', () => {}],
      ['doing', (s) => { s.item({ ids: ['p2'], state: 'doing' }) }],
      ['presenting', (s) => { s.act((d, st) => addDeliverables(d, [{ text: 'Laudo' }], st)); s.act((d, st) => deliver(d, { item: idOf(s, 'deliverables', 0), how: 'abra' }, st)) }],
      ['closed', (s) => { s.close() }],
      ['suspended', (s) => { s.issue = pauseIssue(s.issue, 'suspended', { reason: 'espera o contrato' }, stampOf(40)).issue }],
      ['hibernated', (s) => { s.issue = pauseIssue(s.issue, 'hibernated', { reason: 'só no mês que vem' }, stampOf(40)).issue }],
    ]
    for (const [name, make] of moments) {
      const scene = full()
      make(scene)
      const r = await setupActs(scene)
      const texts = [...shown(r.el), ...menuTexts(r)]
      assert.ok(texts.join(' ').length > 100, `${name}: the screen has words`)
      assert.deepEqual(leaks(texts), [], `moment ${name}`)
    }
  })

  test('the light form (a small issue) and one with nothing in it say none either', async () => {
    const seen = new Scene('a')
    seen.description = '## Visão\n\nUma frase.\n\n- v1: um tópico\n\nmais texto'
    seen.deliverables({ text: 'Planta lida' })
    for (const scene of [new Scene('a\nb'), new Scene(''), seen]) {
      scene.ask('Qual?')
      const r = await setupActs(scene)
      assert.deepEqual(leaks(shown(r.el)), [])
    }
  })

  test('a vision an agent changed, or took away, says none, with its before open and folded', async () => {
    for (const description of ['## Visão\n\nOutra.\n\n- v2: novo', '']) {
      const scene = full()
      scene.description = description
      const read = scene.document.bind(scene)
      scene.document = () => ({ ...read(), visionChange: { by: 'a1', byName: 'ana', at: '2026-12-12T10:00:00.000Z', why: 'a obra mudou', before: '## Visão\n\nUma.\n\n- v1: um\n\nresto' } })
      const r = await setupActs(scene)
      r.el.querySelectorAll('[data-vc]').find((b) => b.dataset.vc === 'see')!.fire('click')
      const open = shown(r.el)
      assert.ok(open.includes('antes: ') && open.includes('saiu'))
      r.el.querySelectorAll('.is-sh').find((h) => h.dataset.sec === 'vision')!.fire('click')
      assert.deepEqual(leaks([...open, ...shown(r.el)]), [])
    }
  })

  test('the bar, the rows and the sections come from the table, state by state', () => {
    const scene = full()
    const document = scene.document()
    const props = propsOf(document.summary, undefined, () => 'Obra', '3 regras')
    assert.deepEqual(props.map((p) => p.label), ['momento', 'dono', 'para', 'canal', 'aberta por', 'etiquetas', 'aberta em', 'mudou em', 'workflow', 'mesa'])
    assert.deepEqual(leaks([...props.flatMap((p) => [p.label, p.tip ?? '', ...(p.value.kind === 'state' ? [p.value.word, p.value.tip] : [])])]), [])
    const layout = layoutOf(document)
    assert.deepEqual(layout.sections.map((s) => s.title), ['Precisa de você', 'Entregas', 'Plano', 'Suas tarefas'])
    assert.deepEqual(leaks(layout.sections.flatMap((s) => [s.title, s.summary ?? '', s.aside?.text ?? ''])), [])
    const ids = [...[0, 1, 2, 3].map((n) => idOf(scene, 'plan', n)), ...[0, 1, 2].map((n) => idOf(scene, 'deliverables', n))]
    const words = ids.map((id) => { const row = rowOf(document, id); return row && 'word' in row ? row.word : '?' })
    assert.deepEqual(words, ['', '', 'impedido', 'deixado de lado', 'a fazer', '', 'aprovada'])
    assert.equal(headerOf(document, Date.parse('2026-12-12T12:00:00.000Z')).parts.length > 0, true)
  })

  test('the plan and delivery counts say "feitos", "impedidos" and "aprovadas"', () => {
    const summaries = layoutOf(full().document()).sections.map((s) => s.summary)
    assert.match(summaries[1] ?? '', /^1 de 4 aprovadas$/)
    assert.match(summaries[2] ?? '', /feitos?, 1 impedido/)
  })
})

describe('the pad, the quote, the strip and the picker', () => {
  const summary = (over: Partial<Summary> = {}): Summary => ({ ...full().document().summary, ...over })

  test('the pad names its moments, its groupings, its filters and each issue state in Portuguese', () => {
    assert.deepEqual(leaks([...MOMENTS.map((m) => m[1]), ...BYS.map((b) => b[1]), ...Object.values(FILTER_WORD)]), [])
    assert.deepEqual(BYS.map((b) => b[1]), ['momento', 'mesa', 'dono', 'etiqueta'])
    assert.deepEqual(MOMENTS.map((m) => m[1]), ['Esperam você', 'Andando', 'Impedidas', 'Apresentando', 'Paradas', 'Planejando', 'Suspensas', 'Hibernadas'])
    const stages = ['planning', 'impeded', 'doing', 'presenting', 'closed'] as const
    const shownStates = [
      ...stages.map((stage) => stateOf(summary({ stage, pause: undefined, closedAt: stage === 'closed' ? '2026-12-12T10:00:00.000Z' : undefined }))),
      stateOf(summary({ pause: { kind: 'suspended', by: 'a1', byName: 'ana', at: '2026-12-12T10:00:00.000Z' } })),
      stateOf(summary({ pause: { kind: 'hibernated', by: 'a1', byName: 'ana', at: '2026-12-12T10:00:00.000Z' } })),
      stateOf(summary({ stage: 'doing', pause: undefined, counts: { planned: 0, doing: 0, blocked: 2, done: 0, parked: 0 } })),
    ]
    assert.deepEqual(shownStates.map(stateWord), ['planejando', 'impedida', 'andando', 'apresentando', 'encerrada', 'suspensa', 'hibernada', 'com passo impedido'])
    assert.deepEqual(leaks(shownStates.map(stateWord)), [])
    assert.equal(chipName({ k: 'blocked', v: '' }, { desk: () => '', owner: (id) => id }), 'impedidas')
  })

  test('a quote says each item\'s state, and the issue\'s moment, in Portuguese', () => {
    const scene = full()
    const document = scene.document()
    const [p3, d1, d3] = [idOf(scene, 'plan', 2), idOf(scene, 'deliverables', 0), idOf(scene, 'deliverables', 2)]
    const ids = [undefined, idOf(scene, 'questions', 0), ...[0, 1, 2, 3].map((n) => idOf(scene, 'plan', n)), idOf(scene, 'yours', 0), ...[0, 1, 2, 3].map((n) => idOf(scene, 'deliverables', n))]
    const lines = ids.flatMap((id) => { const v = quoteView(document, id); const f = itemFacts(document, id); return [v?.state ?? '', v?.head ?? '', f?.part ?? '', f?.state ?? ''] })
    assert.deepEqual(leaks(lines), [])
    assert.equal(quoteView(document, p3)?.state, 'impedido')
    assert.equal(quoteView(document, d3)?.state, 'aprovada')
    assert.equal(itemFacts(document, d1)?.part, 'Entregas')
    assert.equal(itemFacts(document, idOf(scene, 'questions', 0))?.part, 'Precisa de você')
    assert.equal(itemFacts(document)?.state, 'andando')
  })
})

void ISSUE_ID
void tick

test('the pad group counts blocked ISSUES in the feminine, in Portuguese', () => {
  assert.deepEqual([blockedIssuesCount(1), blockedIssuesCount(2)], ['1 impedida', '2 impedidas'])
  assert.ok(!/blocked/.test(blockedIssuesCount(3)))
})
