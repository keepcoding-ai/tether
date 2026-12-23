// The expanded card of the kanban: how much of the plan has gone, with the numbers and words of the issue's screen.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { buildCard, cardPlan, cardSig, cardView, planWords } from '../../extensions/boards/renderer/card.ts'
import type { Summary } from '../../extensions/issues/schema.ts'
import { FakeElement, page } from './support/channel-dom.ts'

Object.assign(globalThis, { document: page })
Object.assign(page, { createElementNS: (_ns: string, tag: string) => new FakeElement(tag) })

const NOW = new Date(2026, 11, 22, 15).getTime()
const sum = (o: Partial<Summary> = {}): Summary => ({
  id: 'i_aaaaaaa', number: 16, title: 'Telas de entrada', stage: 'doing', owner: 's_a', ownerName: 'Nilo', to: 'user', toName: 'Você',
  openedBy: 's_a', openedByName: 'Nilo', tags: ['visual', 'busca'], created: '2026-12-01T10:00:00.000Z', updated: new Date(2026, 11, 22, 9).toISOString(),
  withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0, counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }, ...o,
})
const el = (s: Summary): FakeElement => buildCard(cardView(s, NOW)) as unknown as FakeElement

describe('the compact card', () => {
  const compact = (s: Summary): FakeElement => buildCard(cardView(s, NOW, undefined, false, true)) as unknown as FakeElement
  const full = sum({ now: 'medir a troca', milestones: { done: 3, doing: 1, blocked: 0, all: 7 } })
  const parts = (c: FakeElement): string => c.children.map((x) => x.className.trim() || x.tagName).join()

  test('no tags; the number and the bar stay in the foot', () => {
    const c = compact(full)
    assert.equal(parts(c), 'H4,bd-cn,bd-cf')
    assert.equal(c.querySelector('.bd-ctg'), null)
    assert.equal(c.querySelector('.pa-n')!.textContent, '3/7')
    assert.equal(c.querySelector('.pa-bar') !== null, true)
    assert.equal(parts(el(full)), 'H4,bd-cn,bd-cf', 'the expanded card is as it was')
    assert.equal(el(full).querySelector('.bd-ctg') !== null, true)
  })
  test('what waits for the person takes the place of "now"', () => {
    const waiting = { ...full, questions: 2 }
    assert.equal(parts(compact(waiting)), 'H4,bd-cm,bd-cf')
    assert.equal(parts(el(waiting)), 'H4,bd-cm,bd-cn,bd-cf')
  })
  test('the signature changes on a flip', () => {
    assert.notEqual(cardSig(cardView(full, NOW)), cardSig(cardView(full, NOW, undefined, false, true)))
  })
})

describe('the plan on the card', () => {
  test('with milestones: the bar and "3/7", between the owner and the tags, said in words', () => {
    const s = sum({ milestones: { done: 3, doing: 1, blocked: 1, all: 7 }, counts: { planned: 20, doing: 2, blocked: 4, done: 9, parked: 1 } })
    assert.deepEqual(cardView(s, NOW).plan, { done: 3, doing: 1, blocked: 1, all: 7, ms: true })
    const foot = el(s).querySelector('.bd-cf')!
    assert.deepEqual(foot.children.map((c) => c.className || c.tagName), ['bd-who', 'bd-pl', 'bd-ctg', 'TIME'])
    const plan = foot.querySelector('.bd-pl')!
    assert.equal(plan.textContent, '3/7')
    assert.equal(plan.title, '3 de 7 marcos feitos, 1 impedido')
    assert.equal(plan.getAttribute('aria-label'), '3 de 7 marcos feitos, 1 impedido')
    assert.equal(plan.getAttribute('role'), 'img')
    assert.deepEqual(plan.querySelectorAll('i').map((i) => `${i.className}:${Math.round(parseFloat(String(i.style.width)))}`), ['done:43', 'doing:14', 'blocked:14'])
  })
  test('without milestones: only the number, from the leaves, parked ones left out', () => {
    const s = sum({ counts: { planned: 2, doing: 1, blocked: 1, done: 3, parked: 5 } })
    const plan = el(s).querySelector('.bd-pl')!
    assert.equal(plan.textContent, '3/7')
    assert.equal(plan.querySelector('.pa-bar'), null)
    assert.equal(plan.title, '3 de 7 feitos')
  })
  test('the words for one', () => {
    assert.equal(planWords(cardPlan(sum({ milestones: { done: 0, doing: 0, blocked: 0, all: 1 } }))), '0 de 1 marco feito')
    assert.equal(planWords(cardPlan(sum({ counts: { planned: 1, doing: 0, blocked: 0, done: 0, parked: 0 } }))), '0 de 1 feito')
  })
  test('no plan: nothing', () => {
    assert.equal(el(sum()).querySelector('.bd-pl'), null)
  })
  test('the blocked line counts what the number counts', () => {
    const counts = { planned: 0, doing: 0, blocked: 4, done: 0, parked: 0 }
    assert.deepEqual(cardView(sum({ counts }), NOW).now, { kind: 'blocked', text: '4 impedidos' })
    assert.deepEqual(cardView(sum({ counts, milestones: { done: 0, doing: 0, blocked: 1, all: 2 } }), NOW).now, { kind: 'blocked', text: '1 impedido' })
    assert.equal(cardView(sum({ counts, milestones: { done: 0, doing: 2, blocked: 0, all: 2 } }), NOW).now, undefined)
  })
  test('the signature changes when the plan changes', () => {
    const a = sum({ milestones: { done: 3, doing: 1, blocked: 0, all: 7 } })
    const b = sum({ milestones: { done: 4, doing: 0, blocked: 0, all: 7 } })
    assert.notEqual(cardSig(cardView(a, NOW)), cardSig(cardView(b, NOW)))
  })
})
