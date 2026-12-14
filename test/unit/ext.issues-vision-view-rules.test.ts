// What the screen says of the vision, as data: the counts, the topics by the number of their id, what a deliverable serves, and the
// description without the block. Every case is a text a person or an agent could have written.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { addDeliverables } from '../../extensions/issues/item-rules.ts'
import { itemFacts, kindOf, quoteView } from '../../extensions/issues/renderer/quote-rules.ts'
import { deliverableState, headerOf, isLight, layoutOf, rowOf } from '../../extensions/issues/renderer/view-rules.ts'
import { servesOf, visionOf, visionView } from '../../extensions/issues/renderer/vision-view-rules.ts'
import { derivePlan } from '../../extensions/issues/plan-walk.ts'
import type { IssueDocument } from '../../extensions/issues/schema.ts'
import { Scene } from './issues-screen-fixture.ts'

const VISION = '## Visão\n\nAnotar sem perder o que eu fazia.\n\n- v1: Abro de qualquer guia\n- v3: Acho depois\n- v4: Funciona no celular\n'
const scene = (description: string, whys: (string | undefined)[], outline = ''): Scene => {
  const s = new Scene(outline)
  s.description = description
  whys.forEach((why, i) => { s.act((d, st) => addDeliverables(d, [{ text: `Entrega ${i + 1}`, ...(why ? { why } : {}) }], st)) })
  return s
}
const view = (d: IssueDocument, open: string[] = []) => visionView(visionOf(d.description).vision!, d.deliverables, new Set(open), (x) => deliverableState(x, derivePlan(d.plan)))
const deliv = (d: IssueDocument) => layoutOf(d).sections.find((s) => s.key === 'deliv')
const serves = (d: IssueDocument, n: number) => { const r = rowOf(d, d.deliverables[n]!.id); assert.ok(r?.kind === 'deliverable'); return r.serves }

describe('the vision as the screen reads it', () => {
  test('the topics go by the number of their id, with their deliverables counted; only an open one lists them', () => {
    const d = scene(VISION, ['v1', 'v1, v3 | porque sim', 'v9 | saiu']).document()
    const v = view(d, ['v1', 'v4'])
    assert.equal(v.phrase, 'Anotar sem perder o que eu fazia.')
    assert.equal(v.summary, '3 tópicos, 1 sem entrega')
    assert.deepEqual(v.topics.map((t) => [t.n, t.count, t.served]), [['1', '2 entregas', true], ['3', '1 entrega', true], ['4', 'sem entrega', false]])
    assert.deepEqual(v.topics[0]!.open?.map((x) => [x.text, x.word]), [['Entrega 1', 'a fazer'], ['Entrega 2', 'a fazer']])
    assert.equal(v.topics[1]!.open, undefined)
    assert.deepEqual(v.topics[2]!.open, [])
  })

  test('every topic served: the counts say nothing of what lacks; one topic is singular; no topics, no counts', () => {
    assert.equal(view(scene('## Visão\n\nA frase.\n\n- v1: um', ['v1']).document()).summary, '1 tópico')
    assert.equal(view(scene('## Visão\n\nA frase.', []).document()).summary, '')
  })

  test('no block, or one with nothing in it, is no vision; the body is the description without the block', () => {
    assert.equal(visionOf('# Título\ntexto').vision, undefined)
    assert.equal(visionOf('# Título\ntexto').body, '# Título\ntexto')
    assert.equal(visionOf('## Visão\n\n').vision, undefined)
    assert.equal(visionOf(`${VISION}\n## O resto\n\nfica`).body, '## O resto\n\nfica')
  })
})

describe('what a deliverable says of the vision', () => {
  test('its topics and the rest of its reason; only a topic that left, or none, is outside', () => {
    const d = scene(VISION, ['v3, v1 | dá para usar já', 'v9 | era do tópico que saiu', undefined]).document()
    assert.deepEqual(serves(d, 0), { topics: [{ id: 'v1', n: '1', text: 'Abro de qualquer guia' }, { id: 'v3', n: '3', text: 'Acho depois' }], reason: 'dá para usar já' })
    assert.deepEqual(serves(d, 1), { topics: [], reason: 'era do tópico que saiu' })
    assert.deepEqual(serves(d, 2), { topics: [] })
    // The same three again make the issue big enough to have counts.
    const big = scene(VISION, ['v1', 'v9', undefined, 'v1', 'v1', 'v1']).document()
    assert.equal(deliv(big)?.summary, '0 de 6 aprovadas, 2 fora da visão')
  })

  test('without a vision, or with one that has no topics, there is no line and no count', () => {
    for (const text of ['', '## Visão\n\nSó a frase.']) {
      const d = scene(text, ['v1 | motivo', undefined, 'x', 'y', 'z', 'w']).document()
      assert.equal(serves(d, 0), undefined)
      assert.equal(deliv(d)?.summary, '0 de 6 aprovadas')
    }
    assert.equal(servesOf(visionOf(''), 'v1'), undefined)
  })

  test('the topics of a deliverable come in the order of the vision, not of the why', () => {
    const read = visionOf('## Visão\n\nFrase.\n\n- v1: a\n- v2: b\n- v3: c\n')
    assert.deepEqual(servesOf(read, 'v3, v2')?.topics.map((t) => t.n), ['2', '3'])
  })
})

describe('around the vision', () => {
  test('it does not count for the light form, and alone it is no description', () => {
    const d = scene(VISION, ['v1']).document()
    assert.equal(isLight(d), true)
    assert.equal(headerOf(d, 0).hasDescription, false)
    assert.equal(headerOf(scene(`${VISION}\n## Mais\n\ntexto`, []).document(), 0).hasDescription, true)
  })

  test('a topic is quoted by its id: its words, how many deliverables it has, and the part it is in', () => {
    const d = scene(VISION, ['v1']).document()
    assert.equal(kindOf('v1'), 'topic')
    assert.deepEqual(itemFacts(d, 'v1'), { kind: 'topic', part: 'Visão', text: 'Abro de qualquer guia', state: '1 entrega' })
    assert.deepEqual(quoteView(d, 'v4'), { head: '#1 · v4', text: 'Funciona no celular', state: 'sem entrega', tip: 'Funciona no celular' })
    assert.equal(itemFacts(d, 'v2'), undefined)
  })
})
