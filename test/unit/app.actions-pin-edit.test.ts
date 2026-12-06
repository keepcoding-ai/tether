// Editing a pin where it stands (app/shared/actions/pin-edit.ts): the rows of the pin's menu by level, and where a drag lands.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { customizationOf, movePin, pinDropAt, pinMenuRows, stateFor, type MenuStateDocInput, type PinMenuRow, type PinSpot } from '../../app/shared/actions/index.ts'

const look = { mode: 'risk' as const, text: true, side: 'left' as const }
const ids = (rows: PinMenuRow[]): string[] => rows.map(r => (r === 'sep' ? '-' : r.id))

test('pin menu: fixo has none, marcar only "Desafixar", ajustar and completo everything with "Desafixar" last', () => {
  assert.deepEqual(pinMenuRows(customizationOf('fixo'), look, true), [])
  assert.deepEqual(ids(pinMenuRows(customizationOf('marcar'), look, true)), ['pin.unpin'])
  const full = ['pin.mode.none', 'pin.mode.secondary', 'pin.mode.primary', 'pin.mode.risk', 'pin.mode.accent', '-', 'pin.text', '-', 'pin.side.left', 'pin.side.right', '-', 'pin.unpin']
  assert.deepEqual(ids(pinMenuRows(customizationOf('ajustar'), look, true)), full)
  assert.deepEqual(ids(pinMenuRows(customizationOf('completo'), look, true)), full)
})

test('pin menu: the current mode, text and side read checked; text is disabled (and on) without an icon', () => {
  const rows = pinMenuRows(customizationOf('ajustar'), look, true).filter(r => r !== 'sep')
  const checked = rows.filter(r => 'checked' in r && r.checked).map(r => r.id)
  assert.deepEqual(checked, ['pin.mode.risk', 'pin.text', 'pin.side.left'])
  const text = (hasIcon: boolean) => pinMenuRows(customizationOf('ajustar'), { ...look, text: false }, hasIcon).find(r => r !== 'sep' && r.id === 'pin.text')
  assert.deepEqual(text(true), { id: 'pin.text', kind: 'text', label: 'Mostrar texto', checked: false, disabled: false })
  assert.deepEqual(text(false), { id: 'pin.text', kind: 'text', label: 'Mostrar texto', checked: true, disabled: true })
})

// A bar: L1 L2 [gap 100..200] R1 R2, each pin 20 wide.
const bar: PinSpot[] = [
  { id: 'L1', side: 'left', left: 0, right: 20 },
  { id: 'L2', side: 'left', left: 22, right: 42 },
  { id: 'R1', side: 'right', left: 210, right: 230 },
  { id: 'R2', side: 'right', left: 232, right: 252 },
]
const gap = { left: 100, right: 200 }

test('pin menu: the side rows read and act on the field asked (side for the bar, menuSide for the menu strip)', () => {
  const pin = { mode: 'none' as const, text: false, side: 'right' as const, menuSide: 'left' as const }
  const checked = (rows: PinMenuRow[]): string[] => rows.flatMap(r => (r !== 'sep' && r.kind === 'side' && r.checked ? [r.id] : []))
  assert.deepEqual(checked(pinMenuRows(customizationOf('completo'), pin, true)), ['pin.side.right'])
  assert.deepEqual(checked(pinMenuRows(customizationOf('completo'), pin, true, 'menuSide')), ['pin.side.left'])
  // A pin without menuSide (an older caller) reads left in the strip.
  const { menuSide: _m, ...old } = pin
  assert.deepEqual(checked(pinMenuRows(customizationOf('completo'), old, true, 'menuSide')), ['pin.side.left'])
})

test('drop on a bar: beside the pin under the pointer, on its side', () => {
  assert.deepEqual(pinDropAt(bar, 'R2', 5, gap), { beforeId: 'L1', side: 'left', mark: { id: 'L1', edge: 'before' } })
  assert.deepEqual(pinDropAt(bar, 'R2', 15, gap), { beforeId: 'L2', side: 'left', mark: { id: 'L1', edge: 'after' } })
  // After the last pin of a side: the end of the list (the side keeps its own order).
  assert.deepEqual(pinDropAt(bar, 'R1', 40, gap), { beforeId: null, side: 'left', mark: { id: 'L2', edge: 'after' } })
  assert.deepEqual(pinDropAt(bar, 'L1', 250, gap), { beforeId: null, side: 'right', mark: { id: 'R2', edge: 'after' } })
  assert.deepEqual(pinDropAt(bar, 'L1', 211, gap), { beforeId: 'R1', side: 'right', mark: { id: 'R1', edge: 'before' } })
  // Off every pin and off the gap: the nearest pin.
  assert.deepEqual(pinDropAt(bar, 'R1', 60, gap), { beforeId: null, side: 'left', mark: { id: 'L2', edge: 'after' } })
  assert.deepEqual(pinDropAt(bar, 'L1', 400, gap), { beforeId: null, side: 'right', mark: { id: 'R2', edge: 'after' } })
})

test('drop on a bar: the gap\'s left half ends the left side, its right half starts the right one', () => {
  assert.deepEqual(pinDropAt(bar, 'R2', 120, gap), { beforeId: null, side: 'left', mark: { gap: 'left' } })
  assert.deepEqual(pinDropAt(bar, 'L1', 180, gap), { beforeId: 'R1', side: 'right', mark: { gap: 'right' } })
  // The dragged pin is not its own landmark.
  assert.deepEqual(pinDropAt(bar, 'R1', 180, gap), { beforeId: 'R2', side: 'right', mark: { gap: 'right' } })
  // A bar whose right side is empty: the end.
  assert.deepEqual(pinDropAt(bar.slice(0, 2), 'L1', 180, gap), { beforeId: null, side: 'right', mark: { gap: 'right' } })
})

test('drop on a strip (no gap): reorders and never names a side; alone, nowhere to go', () => {
  const strip: PinSpot[] = [{ id: 'a', side: 'right', left: 0, right: 30 }, { id: 'b', side: 'left', left: 32, right: 62 }, { id: 'c', side: 'right', left: 64, right: 94 }]
  assert.deepEqual(pinDropAt(strip, 'c', 2), { beforeId: 'a', mark: { id: 'a', edge: 'before' } })
  // After 'a' comes 'b', whatever its side: the strip shows no sides.
  assert.deepEqual(pinDropAt(strip, 'c', 28), { beforeId: 'b', mark: { id: 'a', edge: 'after' } })
  assert.deepEqual(pinDropAt(strip, 'a', 90), { beforeId: null, mark: { id: 'c', edge: 'after' } })
  assert.equal(pinDropAt([strip[0]!], 'a', 10), undefined)
})

test('drop on a menu strip: its spacer is the bar\'s gap, also when a side is empty', () => {
  // Left empty: the spacer runs from the strip's start to the first right pin (the ⚙ is not a pin).
  const onlyRight: PinSpot[] = [{ id: 'R1', side: 'right', left: 150, right: 180 }, { id: 'R2', side: 'right', left: 182, right: 212 }]
  const sp = { left: 0, right: 148 }
  assert.deepEqual(pinDropAt(onlyRight, 'R2', 20, sp), { beforeId: null, side: 'left', mark: { gap: 'left' } })
  assert.deepEqual(pinDropAt(onlyRight, 'R2', 120, sp), { beforeId: 'R1', side: 'right', mark: { gap: 'right' } })
  // Right empty: the spacer runs from the last left pin to the ⚙; its right half still makes the pin right, at the end.
  const onlyLeft: PinSpot[] = [{ id: 'L1', side: 'left', left: 0, right: 30 }, { id: 'L2', side: 'left', left: 32, right: 62 }]
  const sp2 = { left: 64, right: 200 }
  assert.deepEqual(pinDropAt(onlyLeft, 'L1', 190, sp2), { beforeId: null, side: 'right', mark: { gap: 'right' } })
  assert.deepEqual(pinDropAt(onlyLeft, 'L1', 70, sp2), { beforeId: null, side: 'left', mark: { gap: 'left' } })
  // Among the left pins: left, in the drop's order.
  assert.deepEqual(pinDropAt(onlyLeft, 'L2', 5, sp2), { beforeId: 'L1', side: 'left', mark: { id: 'L1', edge: 'before' } })
})

test('a drop written by movePin lands where pinDropAt said, in the side\'s own order', () => {
  // Stored order mixes the sides: R1 L1 R2 L2. The bar draws L1 L2 | R1 R2.
  const doc: MenuStateDocInput = { version: 1, menus: { s: { pins: [{ id: 'R1' }, { id: 'L1', side: 'left' }, { id: 'R2' }, { id: 'L2', side: 'left' }] } } }
  const drawn = (d: MenuStateDocInput) => { const p = stateFor(d, 's').pins; return [p.filter(x => x.side === 'left').map(x => x.id), p.filter(x => x.side === 'right').map(x => x.id)] }
  // R2 dropped on the gap's left half: last of the left side.
  let d = pinDropAt(bar, 'R2', 120, gap)!
  assert.deepEqual(drawn(movePin(doc, 's', 'R2', d.beforeId, d.side)), [['L1', 'L2', 'R2'], ['R1']])
  // L1 dropped on the gap's right half: first of the right side.
  d = pinDropAt(bar, 'L1', 180, gap)!
  assert.deepEqual(drawn(movePin(doc, 's', 'L1', d.beforeId, d.side)), [['L2'], ['L1', 'R1', 'R2']])
  // R2 before R1.
  d = pinDropAt(bar, 'R2', 212, gap)!
  assert.deepEqual(drawn(movePin(doc, 's', 'R2', d.beforeId, d.side)), [['L1', 'L2'], ['R2', 'R1']])
})
