// A group shown as an accordion (app/renderer/group-view-rules.ts): the grid of the vertical and horizontal views, the
// content right after the open bar, and the saved views read with tolerance.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accordionPlan, GROUP_VIEW_CHOICES, panesCount, readGroupViews } from '../../app/renderer/group-view-rules.ts'

test('vertical: the group bar on top, a 24px row per bar, the content right after the open one', () => {
  const p = accordionPlan('vertical', ['a', 'b', 'c'], 'b')
  assert.equal(p.rows, 'var(--dv-tabs-and-actions-container-height, 30px) 24px 24px minmax(0, 1fr) 24px')
  assert.equal(p.tabs.get('a'), '2 / 1 / 3 / -1')
  assert.equal(p.tabs.get('b'), '3 / 1 / 4 / -1')
  assert.equal(p.content, '4 / 1 / 5 / -1')
  assert.equal(p.tabs.get('c'), '5 / 1 / 6 / -1')
  assert.equal(p.count, '1 / 1 / 2 / 2')
  assert.equal(p.actions, '1 / 5 / 2 / 6')
})

test('vertical: with no open pane among the bars, the content goes after the last one', () => {
  const p = accordionPlan('vertical', ['a', 'b'], undefined)
  assert.equal(p.content, '4 / 1 / 5 / -1')
  assert.equal(p.rows.split(' minmax')[0]!.split(' 24px').length - 1, 2)
})

test('horizontal: 24px columns around the open column, which holds its tab, the buttons and the content', () => {
  const p = accordionPlan('horizontal', ['a', 'b', 'c', 'd'], 'b')
  assert.equal(p.columns, '24px auto auto auto minmax(0, 1fr) auto 24px 24px')
  assert.equal(p.tabs.get('a'), '1 / 1 / 3 / 2')
  assert.equal(p.tabs.get('b'), '1 / 2 / 2 / 3')
  assert.equal(p.moon, '1 / 3 / 2 / 4')
  assert.equal(p.actions, '1 / 6 / 2 / 7')
  assert.equal(p.content, '2 / 2 / 3 / 7')
  assert.equal(p.tabs.get('c'), '1 / 7 / 3 / 8')
  assert.equal(p.tabs.get('d'), '1 / 8 / 3 / 9')
  assert.equal(p.count, undefined)
})

test('horizontal: the first pane open has no column before it', () => {
  const p = accordionPlan('horizontal', ['a', 'b'], 'a')
  assert.equal(p.columns, 'auto auto auto minmax(0, 1fr) auto 24px')
  assert.equal(p.tabs.get('a'), '1 / 1 / 2 / 2')
  assert.equal(p.tabs.get('b'), '1 / 6 / 3 / 7')
})

test('the saved views: well-formed keys and accordions only', () => {
  assert.deepEqual(readGroupViews({ 'frame-1/1': 'vertical', 'frame-2/3': 'horizontal', 'frame-1/2': 'tabs', 'bad': 'vertical', 'frame-1/': 'vertical', 'frame-3/1': 7 }), { 'frame-1/1': 'vertical', 'frame-2/3': 'horizontal' })
  assert.deepEqual(readGroupViews(undefined), {})
  assert.deepEqual(readGroupViews(['frame-1/1']), {})
})

test('the menu: tabs first (the default), then the two accordions; the count says panes', () => {
  assert.deepEqual(GROUP_VIEW_CHOICES.map(c => c.label), ['Guias', 'Sanfona vertical', 'Sanfona horizontal'])
  assert.equal(panesCount(1), '1 painel')
  assert.equal(panesCount(6), '6 painéis')
})
