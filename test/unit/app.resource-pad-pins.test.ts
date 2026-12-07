// The person's pins on a management pad's row bar (app/renderer/resource-pad-pins.ts): read from the menu-state document of the
// row surface (`ext:<extension>:row`), only when the person wrote some; the pad hears about its surface alone; the surface is
// noted for the quick-actions screen with the pad's own actions, never the red one.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyPin, connectMenuState, resetMenuState } from '../../app/renderer/menu-state.ts'
import { createRowPins, rowSurfaceId } from '../../app/renderer/resource-pad-pins.ts'
import { CLOSE_ACTION, rowBar, type RowAction } from '../../app/renderer/resource-pad-rules.ts'
import { resetSurfaces, surfaceCatalog } from '../../app/renderer/surface-catalog.ts'
import { normalizeUi, type UiSettings } from '../../app/shared/ui-settings.ts'

function fake(stored: unknown) {
  let ui = normalizeUi(stored)
  let listener: (u: UiSettings) => void = () => {}
  return {
    api: {
      getUi: async () => ui,
      setUi: (u: UiSettings) => { ui = normalizeUi(u); listener(ui) },
      onUi: (l: (u: UiSettings) => void) => { listener = l; return () => {} },
    },
  }
}
const act = (id: string, slot: RowAction['slot']): RowAction => ({ id, slot, icon: 'x', tip: id })

test('pins: none written reads as undefined (every action shows); written ones are the ids; only this surface wakes the pad', async () => {
  resetMenuState()
  resetSurfaces()
  await connectMenuState(fake({}).api)
  let woke = 0
  const pins = createRowPins('processes', 'Processos: linha', () => { woke++ })
  assert.equal(rowSurfaceId('processes'), 'ext:processes:row')
  assert.equal(pins.pinned(), undefined)
  await applyPin('tab', 'tab.close', { mode: 'risk' })
  assert.equal(woke, 0, 'another surface does not wake it')
  await applyPin('ext:processes:row', 'output', {})
  assert.equal(woke, 1)
  assert.deepEqual(pins.pinned(), ['output'])
  const bar = rowBar([CLOSE_ACTION, act('start', 'state'), act('output', 'own')], { pinned: pins.pinned() })
  assert.deepEqual(bar.icons.map(a => a.id), [CLOSE_ACTION.id, 'output'], 'the red one always, the others only when pinned')
  assert.deepEqual(bar.more.map(a => a.id), ['start'])
  pins.dispose()
  await applyPin('ext:processes:row', 'start', {})
  assert.equal(woke, 1, 'disposed: it hears nothing')
})

test('pins: the surface is noted with the pad\'s own actions, never the red one', () => {
  resetSurfaces()
  const pins = createRowPins('computer', 'Computador: linha', () => {})
  pins.note([CLOSE_ACTION, act('replay', 'own')])
  const c = surfaceCatalog('ext:computer:row')!
  assert.equal(c.label, 'Computador: linha')
  assert.deepEqual(c.actions.map(a => a.id), ['replay'])
  assert.deepEqual(c.preset?.map(p => p.id), ['replay'])
  pins.dispose()
})
