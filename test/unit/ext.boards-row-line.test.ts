// The rows of the board's list and the lines of its panel: the plan they show (the card's), the count of "Parou", and the header's
// columns. The page is a stand-in: widths and layout are not proven here.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { COLUMNS, buildRow, rowView } from '../../extensions/boards/renderer/list-view.ts'
import { PanelView } from '../../extensions/boards/renderer/panel-view.ts'
import { panelOf } from '../../extensions/boards/view-rules.ts'
import type { Summary } from '../../extensions/issues/schema.ts'
import { FakeElement, page } from './support/channel-dom.ts'

Object.assign(globalThis, { document: page })
Object.assign(page, { createElementNS: (_ns: string, tag: string) => new FakeElement(tag) })
page.body = new FakeElement('body')

const NOW = new Date(2026, 11, 22, 15).getTime()
const sum = (n: number, extra: Partial<Summary> = {}): Summary => ({
  id: `i_${n}`, number: n, title: `Issue ${n}`, stage: 'doing', ownerName: 'Ana', to: 'user', toName: 'Você', openedBy: 's', openedByName: 'Ana', tags: [],
  created: '2026-12-01T10:00:00.000Z', updated: new Date(2026, 11, 22, 9).toISOString(), withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0,
  counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }, ...extra,
})
const milestones = { done: 3, doing: 1, blocked: 2, all: 7 }
const tasks = { planned: 2, doing: 0, blocked: 0, done: 1, parked: 4 }
const row = (s: Summary): FakeElement => buildRow(rowView(s, NOW, false)) as unknown as FakeElement
const planOf = (node: FakeElement): string => {
  const p = node.querySelector('.bd-pl')
  return p ? `${p.title}|${p.querySelector('.pa-n')!.textContent}|${p.querySelectorAll('.pa-bar').length}` : ''
}

describe('the plan on a row', () => {
  test('its own column, with no order of its own, between the moment and "agora"', () => {
    assert.equal(COLUMNS.map((c) => c.label).join(), 'issue,momento,plano,agora,dono,etiquetas,mesa,mexida')
    assert.equal(row(sum(1)).querySelector('.bd-l-m')!.parentElement!.children.map((c) => c.className.split(' ')[0]).join(), 'bd-gr,bd-ck,bd-l-t,bd-l-m,bd-l-p,bd-l-y,bd-l-o,bd-l-g,bd-l-d,bd-l-w,bd-rm')
  })
  test('milestones get the bar, tasks only the number, no plan leaves the cell empty', () => {
    assert.equal(planOf(row(sum(1, { milestones }))), '3 de 7 marcos feitos, 2 travados|3/7|1')
    assert.equal(planOf(row(sum(2, { counts: tasks }))), '1 de 3 feitos|1/3|0')
    assert.equal(row(sum(3)).querySelector('.bd-l-p')!.childElementCount, 0)
  })
})

describe('the plan on a line of the panel', () => {
  const lines = (items: Summary[]): (id: string) => FakeElement => {
    const view = new PanelView()
    view.paint(panelOf(items, ['doing'], NOW), ['doing'], {}, NOW)
    const root = view.element as unknown as FakeElement
    return (id) => root.querySelector(`[data-open="${id}"]`)!
  }
  test('closes the second line; nothing with no plan', () => {
    const at = lines([sum(1, { milestones: { done: 1, doing: 1, blocked: 0, all: 2 } }), sum(2, { counts: tasks }), sum(3)])
    assert.equal(at('i_1').querySelector('.bd-pr-x')!.lastElementChild!.className, 'bd-pl')
    assert.equal(planOf(at('i_1')), '1 de 2 marcos feitos|1/2|1')
    assert.equal(planOf(at('i_2')), '1 de 3 feitos|1/3|0')
    assert.equal(planOf(at('i_3')), '')
  })
  test('"Parou" counts the blocked milestones, the number the plan shows; leaves when no milestone is blocked', () => {
    const counts = { planned: 0, doing: 1, blocked: 5, done: 0, parked: 0 }
    const text = (s: Summary): string => lines([s])(s.id).querySelector('.bd-pr-x')!.children[1]!.textContent
    assert.equal(text(sum(1, { counts, milestones })), '2 travados')
    assert.equal(text(sum(2, { counts })), '5 travados')
    assert.equal(text(sum(3, { counts, milestones: { ...milestones, blocked: 0 } })), '5 travados')
  })
})
