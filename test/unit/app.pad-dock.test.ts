// A pad's dock row (app/renderer/pad-dock.ts): its faces, the flip it asks for, and its place as the bar's last pin.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { flippedMode, PAD_DOCK_ID, padDockRow } from '../../app/renderer/pad-dock.ts'
import { presetPins } from '../../app/shared/actions/preset.ts'

test('docked: the docked icon, "Deixar flutuar", and the click asks to float', () => {
  let asked: string | undefined
  const r = padDockRow('sticky', m => { asked = m })
  assert.equal(r.id, PAD_DOCK_ID)
  assert.equal(r.icon, 'pad-docked')
  assert.equal(r.label, 'Deixar flutuar')
  assert.equal(r.tip, 'Fixo: clique para deixar flutuar')
  assert.equal(r.pin, 'icon')
  r.run()
  assert.equal(asked, 'float')
})

test('floating: the floating icon, "Fixar ao lado", and the click asks to dock', () => {
  let asked: string | undefined
  const r = padDockRow('float', m => { asked = m })
  assert.equal(r.id, PAD_DOCK_ID, 'the same id in both faces: the marks follow it')
  assert.equal(r.icon, 'pad-floating')
  assert.equal(r.label, 'Fixar ao lado')
  assert.equal(r.tip, 'Flutuando: clique para fixar')
  r.run()
  assert.equal(asked, 'sticky')
})

test('flippedMode swaps the two modes', () => {
  assert.equal(flippedMode('sticky'), 'float')
  assert.equal(flippedMode('float'), 'sticky')
})

test('in a pad bar\'s rows (core, view, dock), the dock row is the last pin, after the view\'s texts and icons', () => {
  const rows = [
    { id: 'pad.toggle', label: 'Fechar', icon: 'x' }, 'sep',
    { id: 'view.a', label: 'A', icon: 'eye', pin: 'icon' as const },
    { id: 'view.b', label: 'B', icon: 'eye', pin: 'primary' as const },
    'sep', padDockRow('sticky', () => {}),
  ]
  const pins = presetPins(rows)
  assert.deepEqual(pins.map(p => p.id), ['view.b', 'view.a', PAD_DOCK_ID])
  assert.equal(pins.at(-1)!.side, 'right')
  assert.equal(pins.at(-1)!.text, false, 'the icon alone')
})

test('in a frames pad\'s bar, the dock row inside the pad\'s group is pinned after the group', () => {
  const group = { id: 'group:pad:x', label: 'Prancheta', icon: 'push-pin', pin: 'icon' as const, children: [{ id: 'pad.toggle', label: 'Fechar', icon: 'x' }, 'sep', padDockRow('float', () => {})] }
  const rows = [{ id: 'pane.details', label: 'Detalhes', icon: 'rows', pin: 'icon' as const }, 'sep', group]
  assert.deepEqual(presetPins(rows).map(p => p.id), ['pane.details', 'group:pad:x', PAD_DOCK_ID])
})

test('both faces are icons of icons.ts', () => {
  const src = readFileSync(join(import.meta.dirname, '..', '..', 'app', 'renderer', 'icons.ts'), 'utf8')
  for (const name of ['pad-docked', 'pad-floating']) assert.match(src, new RegExp(`^\\s+'${name}': \\w+,$`, 'm'))
})
