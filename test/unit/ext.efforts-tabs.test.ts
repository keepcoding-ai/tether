import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WORKBENCH_FIXED_TIP, effortTab, effortTabMenu, effortTabView, workbenchTab, workbenchTabView } from '../../extensions/efforts/renderer/tabs.ts'

test('workbenchTabView: a fixed title, and the pin only while the Regency hosts it', () => {
  assert.deepEqual(workbenchTabView(false), { icon: 'squares-four', title: 'Bancada' })
  assert.deepEqual(workbenchTabView(true), { icon: 'squares-four', title: 'Bancada', fixed: { tip: WORKBENCH_FIXED_TIP } })
})

test('workbenchTab: docked is read on every describe', () => {
  let docked = false
  const spec = workbenchTab({ docked: () => docked, onDidChangeDock: () => ({ dispose() {} }), close: () => {} })
  const pane = { id: 'workbench', title: undefined, params: {} }
  assert.equal(spec.describe?.(pane).fixed, undefined)
  docked = true
  assert.equal(spec.describe?.(pane).fixed?.tip, WORKBENCH_FIXED_TIP)
})

test('effortTabView: the pane title wins; "Frente" when it is missing or empty', () => {
  assert.deepEqual(effortTabView('Levantar a planta'), { icon: 'flag', title: 'Levantar a planta' })
  assert.equal(effortTabView(undefined).title, 'Frente')
  assert.equal(effortTabView('').title, 'Frente')
})

test('the × closes the pane through the host', () => {
  const closed: string[] = []
  workbenchTab({ docked: () => false, onDidChangeDock: () => ({ dispose() {} }), close: id => closed.push(id) }).close?.run('a')
  effortTab({ close: id => closed.push(id) }).close?.run('b')
  assert.deepEqual(closed, ['a', 'b'])
  assert.equal(effortTab({ close: () => {} }).close?.label, 'Fechar painel')
})

test('the effort tab menu has "Mover…" (the core move flow) and choosing it calls the host', () => {
  const calls: string[] = []
  const rows = effortTabMenu({ copyPath: () => calls.push('path'), move: () => calls.push('move') })
  const items = rows.filter((r): r is Exclude<typeof r, 'sep'> => r !== 'sep')
  const move = items.find(r => r.label === 'Mover…')
  assert.equal(move?.sameAs, 'pane.move')
  move?.run()
  items.find(r => r.label === 'Copiar caminho')?.run()
  assert.deepEqual(calls, ['move', 'path'])
})
