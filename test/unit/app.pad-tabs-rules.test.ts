// The order a pad's bar with tabs gives up room in (app/renderer/pad-tabs-rules.ts): tabs at their least width before
// any pin gives way, pins before any tab leaves, inactive tabs from the end to the start, then the "+", then the active
// tab; and the same back when the room returns.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PAD_TAB_MIN, PAD_TAB_TINY, padPinsRoom, padTabsPlan, type PadTabsWidths } from '../../app/renderer/pad-tabs-rules.ts'

const W: PadTabsWidths = { min: 84, more: 40, plus: 30 }
const TABS = ['a', 'b', 'c', 'd']

test('the constants are the model\'s: 84 px a tab, 44 px the active one at its last', () => {
  assert.equal(PAD_TAB_MIN, 84)
  assert.equal(PAD_TAB_TINY, 44)
})

test('pins: no room is taken from them while the tabs are wider than their least', () => {
  // bar 600, fixed end 60: four tabs at 84 and the "+" need 366, so the pins may take up to 174.
  assert.equal(padPinsRoom(600, 60, 4, W), 174)
  // Narrower, the pins' room goes down px by px with every tab still counted at its least: they give way before a tab leaves.
  assert.equal(padPinsRoom(500, 60, 4, W), 74)
  assert.equal(padPinsRoom(426, 60, 4, W), 0)
  assert.equal(padPinsRoom(300, 60, 4, W), 0, 'never negative')
  assert.equal(padPinsRoom(300, 60, 0, W), 240, 'no tab: no "+" either, the pins have the rest')
})

test('tabs: all stay while they fit at their least width beside the "+"', () => {
  const p = padTabsPlan(TABS, 'a', 4 * 84 + 30, W)
  assert.deepEqual(p, { visible: TABS, hidden: [], plus: true, activeShrinks: false })
})

test('tabs: the inactive ones leave from the end to the start, one at a time', () => {
  const steps: string[][] = []
  for (let room = 4 * 84 + 30; room >= 0; room--) {
    const p = padTabsPlan(TABS, 'a', room, W)
    if (JSON.stringify(steps[steps.length - 1]) !== JSON.stringify(p.hidden)) steps.push(p.hidden)
  }
  assert.deepEqual(steps, [[], ['d'], ['c', 'd'], ['b', 'c', 'd']])
})

test('tabs: the active one never leaves, wherever it is in the strip', () => {
  for (const active of TABS) {
    for (let room = 400; room >= 0; room -= 7) {
      const p = padTabsPlan(TABS, active, room, W)
      assert.ok(p.visible.includes(active), `${active} at ${room}`)
      assert.deepEqual([...p.visible, ...p.hidden].sort(), TABS, 'every tab is in the bar or in the "+N"')
      assert.deepEqual(p.visible, TABS.filter(t => p.visible.includes(t)), 'the strip\'s order is kept')
    }
  }
  // The last tab active: the ones before it leave from the end, it stays.
  assert.deepEqual(padTabsPlan(TABS, 'd', 2 * 84 + 40 + 30, W).visible, ['a', 'd'])
  assert.deepEqual(padTabsPlan(TABS, 'd', 84 + 40 + 30, W).visible, ['d'])
  assert.deepEqual(padTabsPlan(TABS, 'c', 3 * 84 + 40 + 30, W).hidden, ['d'])
  assert.deepEqual(padTabsPlan(TABS, 'c', 2 * 84 + 40 + 30, W).hidden, ['b', 'd'])
})

test('the whole order: tabs out, then the "+", then the active tab shrinks; and back in reverse', () => {
  const key = (room: number): string => {
    const p = padTabsPlan(TABS, 'b', room, W)
    return `${p.hidden.length}${p.plus ? '+' : '-'}${p.activeShrinks ? 's' : ''}`
  }
  const down: string[] = []
  for (let room = 500; room >= 0; room--) { const k = key(room); if (down[down.length - 1] !== k) down.push(k) }
  assert.deepEqual(down, ['0+', '1+', '2+', '3+', '3-', '3-s'])
  const up: string[] = []
  for (let room = 0; room <= 500; room++) { const k = key(room); if (up[up.length - 1] !== k) up.push(k) }
  assert.deepEqual(up, [...down].reverse(), 'widening gives back in the reverse order')
  // The thresholds: the "+" leaves only when the active tab and the "+N" no longer fit beside it.
  assert.equal(key(84 + 40 + 30), '3+')
  assert.equal(key(84 + 40 + 30 - 1), '3-')
  assert.equal(key(84 + 40), '3-')
  assert.equal(key(84 + 40 - 1), '3-s')
})

test('one tab: no "+N" is counted; the "+" leaves, then the tab shrinks', () => {
  assert.deepEqual(padTabsPlan(['a'], 'a', 84 + 30, W), { visible: ['a'], hidden: [], plus: true, activeShrinks: false })
  assert.deepEqual(padTabsPlan(['a'], 'a', 84 + 29, W), { visible: ['a'], hidden: [], plus: false, activeShrinks: false })
  assert.deepEqual(padTabsPlan(['a'], 'a', 83, W), { visible: ['a'], hidden: [], plus: false, activeShrinks: true })
})

test('no tab: nothing to plan, the "+" stays; no active tab: the first one is kept', () => {
  assert.deepEqual(padTabsPlan([], undefined, 0, W), { visible: [], hidden: [], plus: true, activeShrinks: false })
  assert.deepEqual(padTabsPlan(TABS, undefined, 84 + 40 + 30, W).visible, ['a'])
  assert.deepEqual(padTabsPlan(TABS, 'gone', 84 + 40 + 30, W).visible, ['a'])
})
