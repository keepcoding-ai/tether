// The tab's flip between the issue and its channel: the pure rules (flip-rules.ts). Counts and values, never time.
import { barRowsOf, barStrip } from '../../app/renderer/bar-menu-rows.ts'
import { PEEK_ID } from '../../app/renderer/tab-menu-basics.ts'
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { chipView, effectiveView, FLIP_WORD, flipChannel, flipRow, flipTips, headTabRows, otherView, viewOf, wishAfter } from '../../extensions/issues/renderer/flip-rules.ts'

const list = [{ id: 'c_a', name: 'obra' }, { id: 'c_b', name: 'velho', closed: true }]

describe('flip rules', () => {
  test('a saved tab wants the channel only when it says so', () => {
    assert.equal(viewOf({ view: 'channel' }), 'channel')
    assert.equal(viewOf({ view: 'outro' }), 'issue')
    assert.equal(viewOf({}), 'issue')
    assert.equal(viewOf(undefined), 'issue')
  })

  test('the flip is offered only for an open channel the directory knows', () => {
    assert.equal(flipChannel('c_a', list)?.name, 'obra')
    assert.equal(flipChannel('c_b', list), undefined, 'closed')
    assert.equal(flipChannel('c_x', list), undefined, 'unknown (or the channels are off)')
    assert.equal(flipChannel(undefined, list), undefined, 'not tied')
  })

  test('the view in force is the wish while the flip is offered, else the issue', () => {
    assert.equal(effectiveView('channel', true), 'channel')
    assert.equal(effectiveView('channel', false), 'issue')
    assert.equal(effectiveView('issue', true), 'issue')
  })

  test('the chip stands for the channel only while the saved tab wants it and the issue still takes the flip', () => {
    assert.equal(chipView({ view: 'channel' }, { channel: 'c_a' }, list), 'channel')
    assert.equal(chipView({ view: 'channel' }, { channel: 'c_b' }, list), 'issue', 'the channel closed')
    assert.equal(chipView({ view: 'channel' }, {}, list), 'issue', 'the issue left the channel')
    assert.equal(chipView({ view: 'channel' }, undefined, []), 'channel', 'not read yet: the wish is believed')
    assert.equal(chipView({ view: 'channel' }, { channel: 'c_a' }, []), 'channel', 'the channels were not read yet')
    assert.equal(chipView({}, { channel: 'c_a' }, list), 'issue')
  })

  test('Espiar is a row of the ⋯ and no button of the header, until the person pins it', () => {
    const run = (): void => {}
    const rows = barRowsOf({ entries: () => [], tabRows: () => headTabRows([{ id: 'pane.rename', icon: 'x', label: 'Renomear…', run }, 'sep', { id: PEEK_ID, icon: 'eye', label: 'Espiar', pin: 'icon', run }]) })
    assert.ok(rows.some((r) => r !== 'sep' && r.id === PEEK_ID))
    assert.deepEqual(barStrip(rows, { version: 1 }, 's').strip, [])
    assert.deepEqual(barStrip(rows, { version: 1, menus: { s: { pins: [{ id: PEEK_ID }] } } }, 's').strip.map((p) => p.id), [PEEK_ID])
  })

  test('swapping or untying the channel takes the wish back to the issue; a first reading keeps a restored wish', () => {
    assert.equal(wishAfter('channel', false, undefined, 'c_a'), 'channel')
    assert.equal(wishAfter('channel', true, 'c_a', 'c_a'), 'channel')
    assert.equal(wishAfter('channel', true, 'c_a', 'c_b'), 'issue')
    assert.equal(wishAfter('channel', true, 'c_a', undefined), 'issue')
    assert.equal(wishAfter('channel', true, undefined, 'c_a'), 'issue')
  })

  test('the words and the ⋯ row say where the flip goes, with one stable id', () => {
    assert.deepEqual(FLIP_WORD, { issue: 'issue', channel: 'canal' })
    assert.deepEqual(flipTips('obra'), { issue: 'Ver a issue', channel: 'Ver o canal #obra' })
    assert.equal(flipRow('issue').label, 'Alternar para o canal')
    assert.equal(flipRow('channel').label, 'Alternar para a issue')
    assert.equal(flipRow('issue').id, flipRow('channel').id)
    assert.equal(otherView('issue'), 'channel')
    assert.equal(otherView('channel'), 'issue')
  })
})
