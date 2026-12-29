import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addItem, ASK_ANSWER_REQUEST, ASK_ITEMS_EVENT, carouselLabel, DEFAULT_NOTICE_MS, emptyAskState, noticeOfToast, outcomeOf,
  removeItem, stepCarousel, tick, TOAST_ACTION_ID, ttlOf, visibleEntry, visibleIndex, type AskItem, type AskState,
} from '../../app/shared/ask-rules.ts'

const notice = (id: string, ttlMs?: number | null): AskItem => ({ id, kind: 'notice', title: id, ...(ttlMs !== undefined ? { ttlMs } : {}) })
const question = (id: string, extra: Partial<AskItem> = {}): AskItem => ({ id, kind: 'question', title: id, ...extra })
const ids = (s: AskState): string[] => s.entries.map(e => e.item.id)
const all = (...items: AskItem[]): AskState => items.reduce((s, i) => addItem(s, i), emptyAskState())

test('ask-rules: the wire names commit 2 will use', () => {
  assert.equal(ASK_ITEMS_EVENT, 'ask:items')
  assert.equal(ASK_ANSWER_REQUEST, 'ask:answer')
})

test('order: questions first, then notices that expire, then notices that never do; arrival inside each', () => {
  const s = all(notice('never1', null), notice('n1'), question('q1'), notice('n2', 3000), question('q2'), notice('never2', null))
  assert.deepEqual(ids(s), ['q1', 'q2', 'n1', 'n2', 'never1', 'never2'])
  assert.equal(s.visibleId, 'never1', 'a new arrival never pulls the card in view from under the person')
})

test('front: it covers the card in view, which comes back when it leaves by its time or by hand; twice over, one at a time', () => {
  const s = stepCarousel(all(question('q1'), question('q2'), question('q3')), 1)
  const one = addItem(s, notice('a', 1000), { front: true })
  assert.equal(one.visibleId, 'a')
  assert.equal(tick(one, 1000, false).state.visibleId, 'q2')
  assert.equal(removeItem(one, 'a').visibleId, 'q2')
  const two = addItem(one, notice('b'), { front: true })
  assert.equal(removeItem(two, 'b').visibleId, 'a')
  assert.equal(removeItem(removeItem(two, 'a'), 'b').visibleId, 'q2', 'what it covered left first: the one under that')
  assert.equal(removeItem(removeItem(one, 'q2'), 'a').visibleId, 'q3', 'the covered one is no longer open: the one at its place')
  assert.equal(addItem(emptyAskState(), notice('a'), { front: true }).visibleId, 'a')
})

test('ttl: a notice takes 8 s by default, its own time, or never; a question never expires', () => {
  assert.equal(ttlOf(notice('a')), DEFAULT_NOTICE_MS)
  assert.equal(DEFAULT_NOTICE_MS, 8000)
  assert.equal(ttlOf(notice('a', 5000)), 5000)
  assert.equal(ttlOf(notice('a', null)), null)
  assert.equal(ttlOf(question('q', { ttlMs: 1000 })), null)
})

test('visible-only timer: three 5 s notices arriving together take 5 s each, one after the other', () => {
  let s = all(notice('a', 5000), notice('b', 5000), notice('c', 5000))
  let r = tick(s, 4000, false)
  s = r.state
  assert.deepEqual(r.expired, [])
  assert.deepEqual(s.entries.map(e => e.leftMs), [1000, 5000, 5000], 'only the card in view spends time')
  r = tick(s, 1000, false)
  assert.deepEqual(r.expired, ['a'])
  s = r.state
  assert.equal(s.visibleId, 'b')
  assert.equal(visibleEntry(s)!.leftMs, 5000, 'the next one starts with its whole time')
  r = tick(s, 5000, false)
  assert.deepEqual(r.expired, ['b'])
  r = tick(r.state, 5000, false)
  assert.deepEqual(r.expired, ['c'])
  assert.equal(r.state.entries.length, 0)
  assert.equal(r.state.visibleId, undefined)
})

test('visible-only timer: held (pointer, focus, the box) stops the clock; a notice out of view keeps its time', () => {
  let s = all(notice('a', 5000), notice('b', 5000))
  s = tick(s, 3000, true).state
  assert.equal(visibleEntry(s)!.leftMs, 5000)
  s = stepCarousel(s, 1)
  s = tick(s, 2000, false).state
  assert.deepEqual(s.entries.map(e => e.leftMs), [5000, 3000])
})

test('a question never expires, and a notice that never expires stays', () => {
  let s = all(question('q'), notice('forever', null))
  const r = tick(s, 10 * 60_000, false)
  assert.deepEqual(r.expired, [])
  s = stepCarousel(r.state, 1)
  assert.deepEqual(tick(s, 10 * 60_000, false).expired, [])
  assert.equal(outcomeOf(question('q'), 'expired'), undefined)
  assert.equal(outcomeOf(notice('forever', null), 'expired'), undefined)
  assert.deepEqual(outcomeOf(notice('n'), 'expired'), { id: 'n', outcome: 'expired' })
})

test('carousel: ‹ › stop at the ends; the label reads n/m; removing the card in view shows the one at its place', () => {
  let s = all(question('q1'), question('q2'), question('q3'))
  assert.equal(carouselLabel(s), '1/3')
  s = stepCarousel(s, -1)
  assert.equal(visibleIndex(s), 0)
  s = stepCarousel(stepCarousel(stepCarousel(s, 1), 1), 1)
  assert.equal(carouselLabel(s), '3/3')
  s = removeItem(s, 'q3')
  assert.equal(s.visibleId, 'q2', 'the last one left: the one before shows')
  s = stepCarousel(s, -1)
  s = removeItem(s, 'q1')
  assert.equal(s.visibleId, 'q2')
  assert.equal(carouselLabel(s), undefined, 'one card: no arrows')
  assert.equal(removeItem(s, 'nope'), s)
})

test('outcomes: Recusar is declined (a question only); answered carries the action, the option and the changed values', () => {
  const q = question('q', {
    options: [{ id: 'develop', label: 'develop' }, { id: 'main', label: 'main' }],
    actions: [{ id: 'open', label: 'Abrir o PR', primary: true }],
    advanced: { details: 'x', options: [{ id: 'note', label: 'Recado', type: 'text', value: '' }, { id: 'e2e', label: 'e2e', type: 'check', value: false }] },
  })
  assert.deepEqual(outcomeOf(q, 'declined', { values: { note: 'agora não', e2e: false } }), { id: 'q', outcome: 'declined', values: { note: 'agora não' } })
  assert.equal(outcomeOf(notice('n'), 'declined'), undefined)
  assert.deepEqual(outcomeOf(q, 'answered', { actionId: 'open', optionId: 'main', values: { note: '', e2e: true } }),
    { id: 'q', outcome: 'answered', actionId: 'open', optionId: 'main', values: { e2e: true } })
  assert.equal(outcomeOf(q, 'answered', { actionId: 'nope' }), undefined)
  assert.deepEqual(outcomeOf(q, 'replied', { actionId: 'open', optionId: 'main', text: ' faz de outro jeito ', values: { note: 'n', e2e: false } }),
    { id: 'q', outcome: 'replied', text: 'faz de outro jeito', values: { note: 'n' } }, 'the text, never an action or an option')
  assert.equal(outcomeOf(q, 'replied', { text: ' ' }), undefined)
  assert.equal(outcomeOf(notice('n'), 'replied', { text: 'oi' }), undefined, 'a notice asks nothing')
  assert.deepEqual(outcomeOf(notice('n'), 'dismissed'), { id: 'n', outcome: 'dismissed' })
})

test('the toast shim maps to a notice of the tether itself: text, at most one action, its time', () => {
  assert.deepEqual(noticeOfToast('toast-1', { text: '1 guia fechada' }), { id: 'toast-1', kind: 'notice', title: '1 guia fechada' })
  const n = noticeOfToast('toast-2', { text: 'Arquivado', ms: 4000, action: { label: 'Desfazer' } })
  assert.deepEqual(n, { id: 'toast-2', kind: 'notice', title: 'Arquivado', ttlMs: 4000, actions: [{ id: TOAST_ACTION_ID, label: 'Desfazer' }] })
  assert.equal(n.agent, undefined)
  assert.equal(ttlOf(noticeOfToast('t', { text: 'x' })), DEFAULT_NOTICE_MS)
  assert.deepEqual(outcomeOf(n, 'answered', { actionId: TOAST_ACTION_ID }), { id: 'toast-2', outcome: 'answered', actionId: TOAST_ACTION_ID })
})
