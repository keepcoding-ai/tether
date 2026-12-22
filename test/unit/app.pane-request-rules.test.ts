// The rules of the pane requests (app/renderer/pane-request-rules.ts): order, carousel, folding, and in sight versus corner.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  chipOf, cornerRequests, deadlineText, isCollapsed, PaneRequestBoard, requestCount, shownRequest, stepRequest,
  type OpenRequest, type PaneRequest,
} from '../../app/renderer/pane-request-rules.ts'

const req = (id: string, more: Partial<PaneRequest> = {}): PaneRequest => ({ id, text: id, actions: [{ id: 'ok', label: 'OK', primary: true, run() {} }], ...more })
const ids = (list: readonly OpenRequest[]): string[] => list.map(r => r.request.id)
const boardOf = (...requests: PaneRequest[]): PaneRequestBoard => { const b = new PaneRequestBoard(); b.set('x', 'p', requests); return b }

describe('order', () => {
  test('the shortest deadline first, then the oldest', () => {
    assert.deepEqual(ids(boardOf(req('old'), req('late', { deadline: 900 }), req('new'), req('soon', { deadline: 100 })).of('p')), ['soon', 'late', 'old', 'new'])
  })
  test('what waits for the person comes before what only informs, even an older one with a deadline', () => {
    assert.deepEqual(ids(boardOf(req('state', { tone: 'info', deadline: 1 }), req('ask')).of('p')), ['ask', 'state'])
  })
  test('an update keeps its place; two owners with the same id live together', () => {
    const b = boardOf(req('a'), req('b'))
    b.set('y', 'p', [req('a')])
    b.set('x', 'p', [req('a', { text: 'again' }), req('b')])
    assert.deepEqual(b.of('p').map(r => [r.owner, r.request.text]), [['x', 'again'], ['x', 'b'], ['y', 'a']])
  })
})

describe('board', () => {
  test('only what is drawn counts as a change; the newest run is kept anyway', () => {
    const b = boardOf(req('a'))
    let ran = 0
    assert.equal(b.set('x', 'p', [req('a', { actions: [{ id: 'ok', label: 'OK', primary: true, run() { ran++ } }] })]), false)
    b.of('p')[0]!.request.actions[0]!.run()
    assert.equal(ran, 1)
    assert.equal(b.set('x', 'p', [req('a', { deadline: 5 })]), true)
    assert.equal(b.set('x', 'p', []), true)
    assert.equal(b.set('x', 'p', []), false)
    assert.deepEqual(b.of('p'), [])
  })
  test('an owner that goes takes only its own', () => {
    const b = boardOf(req('a'))
    b.set('y', 'p', [req('b')])
    b.set('y', 'q', [req('c')])
    assert.deepEqual(b.removeOwner('y'), ['p', 'q'])
    assert.deepEqual([ids(b.of('p')), ids(b.of('q'))], [['a'], []])
  })
})

describe('carousel', () => {
  const b = boardOf(req('a'), req('b'), req('c'))
  const list = b.of('p')
  const key = (i: number): string => list[i]!.key
  test('the first shows until the person steps; the arrows stop at the ends', () => {
    assert.equal(shownRequest(list, undefined)?.key, key(0))
    assert.equal(stepRequest(list, key(0), 1), key(1))
    assert.equal(stepRequest(list, key(0), -1), key(0))
    assert.equal(stepRequest(list, key(2), 1), key(2))
    assert.equal(requestCount(list, key(1)), '2/3')
    assert.equal(requestCount(list.slice(0, 1), key(0)), undefined)
  })
  test('a shorter deadline that arrives takes the front, unless the person chose one; a chosen one that left gives it back', () => {
    const c = boardOf(req('a'), req('b'))
    const picked = c.of('p')[1]!.key
    c.set('y', 'p', [req('soon', { deadline: 1 })])
    assert.equal(shownRequest(c.of('p'), undefined)?.request.id, 'soon')
    assert.equal(shownRequest(c.of('p'), picked)?.request.id, 'b')
    c.set('x', 'p', [req('a')])
    assert.equal(shownRequest(c.of('p'), picked)?.request.id, 'soon')
  })
  test('collapsing folds what is open; a request that arrives later opens the card again', () => {
    const collapsed = new Set(list.map(r => r.key))
    assert.equal(isCollapsed(list, collapsed), true)
    b.set('y', 'p', [req('new')])
    assert.equal(isCollapsed(b.of('p'), collapsed), false)
    assert.equal(isCollapsed([], collapsed), false)
  })
})

describe('in sight versus corner', () => {
  const list = boardOf(req('a'), req('state', { tone: 'info' }), req('b')).of('p')
  test('in sight nothing goes to the corner; out of sight only what waits for the person', () => {
    assert.deepEqual(ids(cornerRequests(list, true)), [])
    assert.deepEqual(ids(cornerRequests(list, false)), ['a', 'b'])
  })
  test('the chip counts what waits, else what informs', () => {
    assert.deepEqual(chipOf(list), { text: '2 pedidos', tone: 'ask' })
    assert.deepEqual(chipOf(list.filter(r => r.request.tone === 'info')), { text: '1 aviso', tone: 'info' })
  })
})

test('the countdown: seconds, then minutes, never below zero', () => {
  assert.equal(deadlineText(14_000, 100), '14 s')
  assert.equal(deadlineText(1_800_000, 0), '30 min')
  assert.equal(deadlineText(0, 5000), '0 s')
})
