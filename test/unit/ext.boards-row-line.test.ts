// The rows of the board's list and the lines of its panel: the plan they show (the card's), the count of "Parou", and the header's
// columns. The page is a stand-in: widths and layout are not proven here.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { COLUMNS, ListView, buildRow, rowView } from '../../extensions/boards/renderer/list-view.ts'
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
    assert.equal(COLUMNS.map((c) => c.label).join(), 'issue,momento,plano,agora,rever até,dono,etiquetas,mesa,mexida')
    assert.equal(row(sum(1)).querySelector('.bd-l-m')!.parentElement!.children.map((c) => c.className.split(' ')[0]).join(), 'bd-gr,bd-ck,bd-l-t,bd-l-m,bd-l-p,bd-l-y,bd-l-v,bd-l-o,bd-l-g,bd-l-d,bd-l-w')
  })
  test('milestones get the bar, tasks only the number, no plan leaves the cell empty', () => {
    assert.equal(planOf(row(sum(1, { milestones }))), '3 de 7 marcos feitos, 2 impedidos|3/7|1')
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
  test('"Andando agora" counts the impeded milestones, the number the plan shows; leaves when no milestone is impeded', () => {
    const counts = { planned: 0, doing: 1, blocked: 5, done: 0, parked: 0 }
    const text = (s: Summary): string => lines([{ ...s, now: 'medir' }])(s.id).querySelector('.bd-mk')!.textContent
    assert.equal(text(sum(1, { counts, milestones })), '2 impedidos')
    assert.equal(text(sum(2, { counts })), '5 impedidos')
    assert.equal(text(sum(3, { counts, milestones: { ...milestones, blocked: 0 } })), '5 impedidos')
  })
})

describe('an impeded issue in the list and in the panel', () => {
  const at = (day: number, h: number): string => new Date(2026, 11, day, h).toISOString()
  const you = sum(57, { stage: 'impeded', questions: 1, withYou: 1, hold: { item: 'p4', text: 'a', reason: 'Some sozinho?', turn: 'you', question: 'q2', review: at(22, 18) } })
  const other = sum(61, { stage: 'impeded', milestones, hold: { item: 'p2', text: 'a', reason: 'Falta o ícone', turn: 'issue', issue: 'i_64', number: 64, review: at(23, 10) } })
  const late = sum(62, { stage: 'impeded', ownerName: 'Faísca', owner: 's_f', hold: { item: 'p2', text: 'a', reason: 'Falta o ícone', turn: 'issue', issue: 'i_64', number: 64, review: at(22, 12) } })
  const none = sum(66, { stage: 'impeded' })
  const doing = sum(42, { now: 'medir', counts: { planned: 0, doing: 1, blocked: 1, done: 0, parked: 0 } })

  test('the row: the moment, the turn with its reason under "agora", the deadline in its column', () => {
    const cells = (s: Summary): string[] => { const r = row(s); return ['.bd-lmt', '.bd-l-y', '.bd-l-v'].map((c) => r.querySelector(c)!.textContent) }
    assert.deepEqual(cells(you), ['impedida', 'espera vocêSome sozinho?', 'rever até hoje, 18:00'])
    assert.deepEqual(cells(other), ['impedida', 'espera a #64Falta o ícone', 'rever até amanhã, 10:00'])
    assert.deepEqual(cells(late), ['impedida', 'espera FaíscaO prazo de revisão venceu às 12:00', 'venceu às 12:00'])
    assert.deepEqual(cells(none), ['impedida', 'espera um donoSem motivo', ''])
    assert.deepEqual(cells(doing), ['andando', 'medir1 impedido', ''])
    assert.equal(row(late).querySelector('.bd-l-v')!.firstElementChild!.className, 'late')
    assert.equal(row(other).querySelector('.bd-tu')!.querySelector('.wy')!.title, 'Falta o ícone\nrever até amanhã, 10:00')
    assert.deepEqual([other, doing].map((s) => row(s).className), ['bd-lr bd-im', 'bd-lr'])
  })

  test('with nothing on the record, the hour the owner will be asked, in the row and in the panel; once it passes or the owner was asked, none', () => {
    const asks = (ask: Summary['ask'], o: Partial<Summary> = {}): Summary => sum(66, { stage: 'impeded', owner: 's_c', ownerName: 'Compasso', ask, ...o })
    const cell = (s: Summary): string => row(s).querySelector('.bd-l-v')!.textContent
    const coming = asks({ at: at(22, 18) })
    assert.equal(cell(coming), 'rever até hoje, 18:00')
    assert.equal(cell(asks({ at: at(22, 12) })), '', 'never "venceu"')
    assert.equal(cell(asks({ at: at(22, 12), calls: 1 }, { stopped: { calls: 1 } })), '')
    assert.equal(cell({ ...other, ask: { at: at(22, 18) } }), 'rever até amanhã, 10:00', 'the impediment\'s own deadline first')
    assert.equal(cell({ ...coming, hold: { item: 'p1', text: 'a', reason: 'sem motivo registrado', turn: 'owner' } }), 'rever até hoje, 18:00', 'an old step with no impediment written')
    const view = new PanelView()
    view.paint(panelOf([coming], ['impeded'], NOW), ['impeded'], {}, NOW)
    assert.equal((view.element as unknown as FakeElement).querySelector('[data-open="i_66"]')!.querySelector('.bd-l-v')!.textContent, 'rever até hoje, 18:00')
  })

  test('the panel: "Impedidas" without the one that waits for the person, which is under "Espera por você" alone', () => {
    const view = new PanelView()
    view.paint(panelOf([you, other, late, none, doing], ['impeded', 'doing'], NOW), ['impeded', 'doing'], {}, NOW)
    assert.deepEqual(view.rowsOf(), { 's-me': ['i_57'], 's-stop': [], 's-imp': ['i_61', 'i_62', 'i_66'], 's-go': ['i_42'] })
    const root = view.element as unknown as FakeElement
    const line = (id: string): string[] => root.querySelector(`[data-open="${id}"]`)!.querySelector('.bd-pr-x')!.children.map((x) => `${x.className}|${x.textContent}`)
    assert.deepEqual(line('i_57'), ['bd-tu you|espera vocêSome sozinho?', 'bd-l-v|rever até hoje, 18:00'])
    assert.deepEqual(line('i_61'), ['bd-tu issue|espera a #64Falta o ícone', 'bd-l-v|rever até amanhã, 10:00', 'bd-pl|3/7'])
    assert.deepEqual(line('i_62'), ['bd-tu owner|espera FaíscaO prazo de revisão venceu às 12:00', 'bd-l-v|venceu às 12:00'])
    assert.deepEqual(line('i_66'), ['bd-tu owner|espera um donoSem motivo'])
    assert.deepEqual(line('i_42').slice(1), ['|medir', 'bd-mk|1 impedido', 'bd-pl|0/2'])
  })

  test('the panel: an owner called twice puts the issue under "Espera por você", with that for a reason', () => {
    const silent = { ...late, hold: { ...late.hold!, calls: 2 } }
    const view = new PanelView()
    view.paint(panelOf([silent, other, { ...silent, id: 'i_63', questions: 1, withYou: 1 }], ['impeded'], NOW), ['impeded'], {}, NOW)
    assert.deepEqual([view.rowsOf()['s-me'], view.rowsOf()['s-imp'], view.numbers().me], [['i_62', 'i_63'], ['i_61'], 2])
    const words = (id: string): string[] => (view.element as unknown as FakeElement).querySelector(`[data-open="${id}"]`)!.querySelector('.bd-pr-x')!.children.map((x) => x.textContent)
    assert.deepEqual(words('i_62'), ['espera vocêFaísca não respondeu a 2 chamadas', 'venceu às 12:00'])
    assert.deepEqual(words('i_63'), ['espera vocêFaísca não respondeu a 2 chamadas', '+1', 'venceu às 12:00'], 'her question is counted beside it')
  })

  test('the list has the column of the deadline only while a row has one', () => {
    const view = new ListView()
    const paint = (items: Summary[]): boolean => {
      view.paint({ items, now: NOW, grouping: 'none', shut: new Set(), order: undefined, fresh: new Set(), tidy: false, empty: '', deskName: (id) => id })
      return (view.element as unknown as FakeElement).classList.contains('bd-dues')
    }
    assert.deepEqual([paint([doing, none]), paint([doing, other]), paint([doing])], [false, true, false])
  })
})
