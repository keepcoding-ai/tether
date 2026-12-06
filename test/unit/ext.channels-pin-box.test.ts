// The pinned speeches' box, pure rules: day sections, filter, avatar, and the arrows' walk.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { dayLabel, filterPins, groupByDay, hueOfName, initialOf, moveRow, timeLabel } from '../../extensions/channels/renderer/pin-box-rules.ts'
import type { PinView } from '../../extensions/channels/rules.ts'

const NOW = new Date(2026, 11, 6, 15, 0)
const local = (d: number, h: number, m = 0): string => new Date(2026, 11, d, h, m).toISOString()
const pin = (seq: number, author: string, text: string, at: string): PinView => ({ seq, author, text, at })

describe('dayLabel and timeLabel', () => {
  test('Hoje, Ontem and dd/mm in local time', () => {
    assert.equal(dayLabel(local(6, 9), NOW), 'Hoje')
    assert.equal(dayLabel(local(5, 23, 59), NOW), 'Ontem')
    assert.equal(dayLabel(local(1, 8), NOW), '01/12')
    assert.equal(dayLabel(new Date(2026, 10, 30).toISOString(), NOW), '30/11')
    assert.equal(dayLabel('nope', NOW), '')
  })
  test('yesterday across a month edge', () => {
    assert.equal(dayLabel(new Date(2026, 10, 30, 12).toISOString(), new Date(2026, 11, 1, 8)), 'Ontem')
  })
  test('HH:MM', () => {
    assert.equal(timeLabel(local(6, 9, 5)), '09:05')
    assert.equal(timeLabel('x'), '')
  })
})

describe('groupByDay', () => {
  const pins = [pin(1, 'a', 'velha', local(1, 10)), pin(2, 'b', 'ontem', local(5, 18)), pin(3, 'c', 'cedo', local(6, 9)), pin(4, 'd', 'tarde', local(6, 10))]
  test('newest day first, newest speech first inside', () => {
    const g = groupByDay(pins, NOW)
    assert.deepEqual(g.map(d => d.heading), ['Hoje', 'Ontem', '01/12'])
    assert.deepEqual(g[0]!.pins.map(p => p.seq), [4, 3])
  })
  test('empty and no-time pins', () => {
    assert.deepEqual(groupByDay([], NOW), [])
    const g = groupByDay([pin(9, 'x', 't', ''), pin(8, 'y', 't', local(6, 1))], NOW)
    assert.deepEqual(g.map(d => d.heading), ['Hoje', ''])
  })
})

describe('filterPins', () => {
  const pins = [pin(1, 'Kai-Admin', 'EVOLUTION_API_URL pública', local(6, 1)), pin(2, 'Você', 'Decisão: o passo 3 sobe por ssh', local(6, 2))]
  test('empty query keeps all', () => assert.equal(filterPins(pins, '  ').length, 2))
  test('by text, accents and case do not count', () => {
    assert.deepEqual(filterPins(pins, 'DECISAO').map(p => p.seq), [2])
    assert.deepEqual(filterPins(pins, 'publica').map(p => p.seq), [1])
  })
  test('by author', () => {
    assert.deepEqual(filterPins(pins, 'voce').map(p => p.seq), [2])
    assert.deepEqual(filterPins(pins, 'kai').map(p => p.seq), [1])
  })
  test('every word must hold, across author and text', () => {
    assert.deepEqual(filterPins(pins, 'kai url').map(p => p.seq), [1])
    assert.deepEqual(filterPins(pins, 'kai ssh'), [])
  })
})

describe('avatar and arrows', () => {
  test('letter and hue are stable', () => {
    assert.equal(initialOf(' kai'), 'K')
    assert.equal(initialOf(''), '?')
    assert.equal(hueOfName('kai'), hueOfName('kai'))
    assert.ok(hueOfName('Você') >= 0 && hueOfName('Você') < 360)
  })
  test('moveRow stops at the ends', () => {
    assert.equal(moveRow(-1, 3, 1), 0)
    assert.equal(moveRow(-1, 3, -1), 2)
    assert.equal(moveRow(2, 3, 1), 2)
    assert.equal(moveRow(0, 3, -1), 0)
    assert.equal(moveRow(1, 3, 1), 2)
    assert.equal(moveRow(0, 0, 1), -1)
  })
})
