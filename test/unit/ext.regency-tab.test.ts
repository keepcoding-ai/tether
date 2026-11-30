import { test } from 'node:test'
import assert from 'node:assert/strict'
import { REGENCY_FIXED_TIP, regencyTab, regencyTabView } from '../../extensions/regency/renderer/tab.ts'

test('regencyTabView: fixed (a pin, no x), with icon, title and tooltip', () => {
  const v = regencyTabView()
  assert.equal(v.icon, 'tree-view')
  assert.equal(v.title, 'Regência')
  assert.deepEqual(v.fixed, { tip: REGENCY_FIXED_TIP })
  assert.equal(REGENCY_FIXED_TIP, 'Guia fixa da Regência')
  assert.match(v.tooltip ?? '', /^Regência\nQuem espera você/)
})

test('regencyTab: always fixed, and it has no close of its own', () => {
  const spec = regencyTab()
  const pane = { id: 'regency:main', title: undefined, params: {} }
  assert.ok(spec.describe?.(pane).fixed)
  assert.equal(spec.close, undefined)
})
