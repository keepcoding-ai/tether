// The pure rules of the pad's multi-select and batch acts: the range, what each act reaches, the counts of the bar, the group toggle,
// the words, and the plan that undoes exactly one batch.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Summary } from '../../extensions/issues/schema.ts'
import {
  applies, BATCH_ACTS, chosenWords, doneWords, oneWords, groupAllChosen, groupToggle, rangeIds, reachOf, reachTitle, reachWords, undoPlan,
} from '../../extensions/issues/renderer/pad-batch-rules.ts'

type S = Pick<Summary, 'id' | 'stage' | 'pause' | 'desk'>
const at = '2026-12-12T10:00:00.000Z'
const open = (id: string, o: Partial<S> = {}): S => ({ id, stage: 'doing', pause: undefined, desk: undefined, ...o }) as S
const paused = (id: string, kind: 'suspended' | 'hibernated', extra: Record<string, unknown> = {}): S =>
  open(id, { pause: { kind, by: 'a1', byName: 'Ana', at, ...extra } as S['pause'] })
const shut = (id: string): S => open(id, { stage: 'closed' })

test('range: both ends in, either direction; an end that is not in the list takes only the last press', () => {
  const order = ['a', 'b', 'c', 'd', 'e']
  assert.deepEqual(rangeIds(order, 'b', 'd'), ['b', 'c', 'd'])
  assert.deepEqual(rangeIds(order, 'd', 'b'), ['b', 'c', 'd'])
  assert.deepEqual(rangeIds(order, undefined, 'c'), ['c'])
  assert.deepEqual(rangeIds(order, 'zz', 'c'), ['c'])
  assert.deepEqual(rangeIds(order, 'a', 'zz'), [])
  assert.deepEqual(rangeIds(order, 'c', 'c'), ['c'])
})

test('which acts apply: a pause only where it is not already, close only open, reopen only closed, resume only paused', () => {
  assert.equal(applies('resume', open('1')), false)
  assert.equal(applies('resume', paused('1', 'suspended')), true)
  assert.equal(applies('resume', shut('1')), false)
  assert.equal(applies('suspend', open('1')), true)
  assert.equal(applies('suspend', paused('1', 'suspended')), false)
  assert.equal(applies('suspend', paused('1', 'hibernated')), true)
  assert.equal(applies('hibernate', paused('1', 'hibernated')), false)
  assert.equal(applies('hibernate', paused('1', 'suspended')), true)
  assert.equal(applies('close', open('1')), true)
  assert.equal(applies('close', shut('1')), false)
  assert.equal(applies('reopen', shut('1')), true)
  assert.equal(applies('reopen', open('1')), false)
  assert.equal(applies('desk', open('1', { desk: 'd1' }), 'd1'), false)
  assert.equal(applies('desk', open('1', { desk: 'd1' }), 'd2'), true)
  assert.equal(applies('desk', open('1'), ''), false)
  assert.equal(applies('desk', shut('1'), 'd2'), false)
})

test('the counts of the bar: "c/n" only when the act reaches some of them, and the title says the others stay', () => {
  const chosen = [open('1'), open('2'), paused('3', 'suspended'), shut('4')]
  const r = reachOf('suspend', chosen)
  assert.deepEqual(r, { c: 2, n: 4 })
  assert.equal(reachWords(r), '2/4')
  assert.equal(reachTitle('suspend', r), 'Vale para 2 das 4. As outras ficam como estão.')
  const all = reachOf('close', [open('1'), open('2')])
  assert.equal(reachWords(all), '')
  assert.equal(reachTitle('close', all), 'Fechar: vale para as 2.')
  const none = reachOf('reopen', [open('1'), open('2')])
  assert.equal(reachWords(none), '')
  assert.match(reachTitle('reopen', none), /nenhuma das 2/)
  assert.equal(BATCH_ACTS.length, 6)
})

test('the bar says how many are chosen and how many are out of view', () => {
  assert.deepEqual(chosenWords(1, 0), { head: '1 escolhida', out: '' })
  assert.deepEqual(chosenWords(5, 2), { head: '5 escolhidas', out: '2 fora da vista' })
})

test('the group head: "escolher grupo" takes the ones not chosen, "soltar grupo" lets all go', () => {
  const ids = ['a', 'b', 'c']
  assert.equal(groupAllChosen([], new Set()), false)
  assert.equal(groupAllChosen(ids, new Set(['a', 'b'])), false)
  assert.equal(groupAllChosen(ids, new Set(['a', 'b', 'c', 'z'])), true)
  assert.deepEqual(groupToggle(ids, new Set(['a'])), { add: ['b', 'c'], drop: [] })
  assert.deepEqual(groupToggle(ids, new Set(['a', 'b', 'c'])), { add: [], drop: ['a', 'b', 'c'] })
})

test('the note counts what was done, in the feminine plural of the verb', () => {
  assert.equal(doneWords('suspend', 3), '3 suspensas')
  assert.equal(doneWords('suspend', 1), '1 suspensa')
  assert.equal(doneWords('close', 2), '2 fechadas')
  assert.equal(doneWords('desk', 4), '4 levadas')
})

test('undo plan: reverses only the issues the act reached, each to what it was', () => {
  const before = [open('1'), paused('2', 'hibernated', { reason: 'sem demanda', back: { phrase: 'quando o cliente voltar' } }), paused('3', 'suspended')]
  assert.deepEqual(undoPlan('suspend', before), [
    { id: '1', act: 'resume' },
    { id: '2', act: 'hibernate', ask: { reason: 'sem demanda', back: { phrase: 'quando o cliente voltar' } } },
  ])
  assert.deepEqual(undoPlan('resume', [paused('3', 'suspended'), open('1')]), [{ id: '3', act: 'suspend', ask: {} }])
  assert.deepEqual(undoPlan('close', [open('1'), shut('2')]), [{ id: '1', act: 'reopen' }])
  assert.deepEqual(undoPlan('reopen', [open('1'), shut('2')]), [{ id: '2', act: 'close' }])
  assert.deepEqual(undoPlan('desk', [open('1', { desk: 'd1' }), open('2'), open('3', { desk: 'd2' })], 'd2'), [
    { id: '1', act: 'desk', desk: 'd1' },
    { id: '2', act: 'desk', desk: '' },
  ])
})

test('the note of an act on one row, as the drawing words it', () => {
  assert.equal(oneWords('close', 'Rota nova'), '“Rota nova” fechada')
  assert.equal(oneWords('close', 'Rota nova', { lost: 1 }), '“Rota nova” fechada; 1 pedido sai da fila')
  assert.equal(oneWords('close', 'Rota nova', { lost: 3 }), '“Rota nova” fechada; 3 pedidos saem da fila')
  assert.equal(oneWords('suspend', 'Rota nova', { lost: 3 }), '“Rota nova” suspensa')
  assert.equal(oneWords('hibernate', 'Rota nova'), '“Rota nova” hibernada')
  assert.equal(oneWords('resume', 'Rota nova'), '“Rota nova” retomada')
  assert.equal(oneWords('reopen', 'Rota nova'), '“Rota nova” reaberta')
  assert.equal(oneWords('desk', 'Rota nova', { desk: 'Casa' }), '“Rota nova” em ※Casa')
  assert.equal(oneWords('desk', 'Rota nova', { desk: 'Gaveta', drawer: true }), '“Rota nova” em Gaveta')
  assert.equal(oneWords('desk', 'Rota nova', { desk: '' }), '“Rota nova” fora de mesa')
})

test('undo of one row: the one-item plan puts that issue back as it was', () => {
  assert.deepEqual(undoPlan('close', [open('1')]), [{ id: '1', act: 'reopen' }])
  assert.deepEqual(undoPlan('reopen', [shut('1')]), [{ id: '1', act: 'close' }])
  assert.deepEqual(undoPlan('desk', [open('1', { desk: 'd1' })], ''), [{ id: '1', act: 'desk', desk: 'd1' }])
  assert.deepEqual(undoPlan('hibernate', [paused('1', 'suspended', { reason: 'x' })]), [{ id: '1', act: 'suspend', ask: { reason: 'x' } }])
})
