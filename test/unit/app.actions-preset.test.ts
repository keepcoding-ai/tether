// The app's preset of pins (app/shared/actions/preset.ts): the rows' `pin` read as pins, the layer under the person's.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { groupId, presetPins, setMark, setPin, stateFor, type MenuStateDocInput } from '../../app/shared/actions/index.ts'
import { menuTree, type TreeEntry } from '../../app/renderer/menu-tree.ts'

const empty: MenuStateDocInput = { version: 1 }

test('preset: highlight is primary with text, primary a text, icon the icon alone; on the right, highlight first, then texts, then icons', () => {
  const rows = [
    { id: 'a', label: 'A', pin: 'icon' as const },
    'sep',
    { id: 'b', label: 'B', pin: 'primary' as const },
    { heading: 'H' },
    { id: 'c', label: 'C', pin: 'highlight' as const },
    { id: 'd', label: 'D' },
  ]
  assert.deepEqual(presetPins(rows), [
    { id: 'c', side: 'right', menuSide: 'left', mode: 'primary', text: true },
    { id: 'b', side: 'right', menuSide: 'left', mode: 'none', text: true },
    { id: 'a', side: 'right', menuSide: 'left', mode: 'none', text: false },
  ])
})

test('preset: one highlight only (a second is a text); a row without an id takes no pin; a submenu row pins as its group', () => {
  const rows = [
    { id: 'x', label: 'X', pin: 'highlight' as const },
    { id: 'y', label: 'Y', pin: 'highlight' as const },
    { label: 'Sem id', pin: 'icon' as const },
    { id: 'whatever', label: 'Novo', pin: 'icon' as const, children: [{ id: 'n1', label: 'N1', pin: 'primary' as const }] },
  ]
  assert.deepEqual(presetPins(rows).map(p => [p.id, p.mode, p.text]), [
    ['x', 'primary', true], ['y', 'none', true], ['n1', 'none', true], [groupId('Novo'), 'none', false],
  ])
})

test('stateFor: written pins come first, then the preset pins never unpinned', () => {
  const preset = [{ id: 'p' }, { id: 'r' }]
  const ids = (d: MenuStateDocInput) => stateFor(d, 'bar', preset).pins.map(p => p.id)
  assert.deepEqual(ids(empty), ['p', 'r'])
  assert.deepEqual(ids({ version: 1, menus: { bar: { pins: [] } } }), ['p', 'r'], 'an empty written list no longer hides a preset pin the person never took off')
  assert.deepEqual(ids({ version: 1, menus: { bar: { pins: [{ id: 'q' }] } } }), ['q', 'p', 'r'], 'a written pin plus the preset pins never touched, in preset order')
  assert.deepEqual(ids({ version: 1, menus: { bar: { pins: [{ id: 'r' }, { id: 'q' }] } } }), ['r', 'q', 'p'], 'a preset id already written is not repeated')
  assert.deepEqual(ids({ version: 1, menus: { bar: { pins: [{ id: 'q' }], unpinned: ['p'] } } }), ['q', 'r'], 'an unpinned preset pin stays out')
  assert.deepEqual(ids({ version: 1, menus: { bar: { unpinned: ['p', 'r'] } } }), [], 'no pins written: the preset minus unpinned')
  assert.deepEqual(ids({ version: 1, menus: { '*': { pins: [{ id: 'q' }], unpinned: ['p'] } } }), ['q', 'r'], "the person's '*' counts, with the preset pins it did not unpin")
  assert.deepEqual(ids({ version: 1, menus: { '*': { unpinned: ['p'] }, bar: { unpinned: [] } } }), ['p', 'r'], "the surface's own unpinned list, even empty, replaces the one of '*'")
})

test('mutate with the preset: unpinning a preset pin records it; pinning again clears it', () => {
  const preset = [{ id: 'p', mode: 'primary' as const, text: true }, { id: 'q' }]
  const off = setMark(empty, 'bar', 'p', 'pin', preset)
  assert.deepEqual(off.menus, { bar: { pins: [{ id: 'q' }], unpinned: ['p'] } }, 'unpinning a preset pin keeps the rest of the preset and records the id')
  assert.deepEqual(stateFor(setMark(off, 'bar', 'x', 'pin', preset), 'bar', preset).pins.map(p => p.id), ['q', 'x'], 'other pins written: p stays unpinned')
  const on = setMark(off, 'bar', 'p', 'pin', preset)
  assert.deepEqual(on.menus?.bar?.pins, [{ id: 'q' }, { id: 'p' }], 'pinned again: at the end, with no look')
  assert.equal(on.menus?.bar?.unpinned, undefined, 'and no longer unpinned')
  const plain = setMark(setMark(empty, 'bar', 'x', 'pin', preset), 'bar', 'x', 'pin', preset)
  assert.deepEqual(plain.menus, {}, 'a non-preset pin put on and taken off leaves nothing')
  const restyled = setPin(empty, 'bar', 'q', { side: 'left' }, preset)
  assert.deepEqual(restyled.menus?.bar?.pins, [{ id: 'p', mode: 'primary', text: true }, { id: 'q', side: 'left' }])
  assert.deepEqual(setPin(restyled, 'bar', 'q', { side: 'right' }, preset).menus, {}, 'back to the preset: nothing written')
  const none = setMark(setMark(empty, 'bar', 'p', 'pin', preset), 'bar', 'q', 'pin', preset)
  assert.deepEqual(none.menus, { bar: { pins: [], unpinned: ['p', 'q'] } }, 'every preset pin taken off: the empty list and both ids')
  assert.deepEqual(stateFor(none, 'bar', preset).pins, [])
})

test('mutate through "*": unpinning a preset pin there reaches the surfaces that inherit; a surface can override', () => {
  const preset = [{ id: 'p' }, { id: 'q' }]
  const star = setMark(setMark(empty, '*', 'x', 'pin', preset), '*', 'p', 'pin', preset)
  assert.deepEqual(star.menus, { '*': { pins: [{ id: 'q' }, { id: 'x' }], unpinned: ['p'] } })
  assert.deepEqual(stateFor(star, 'bar', preset).pins.map(p => p.id), ['q', 'x'])
  const back = setMark(star, 'bar', 'p', 'pin', preset)
  assert.deepEqual(stateFor(back, 'bar', preset).pins.map(p => p.id), ['q', 'x', 'p'], 'a surface re-pins it')
  assert.deepEqual(stateFor(back, 'other', preset).pins.map(p => p.id), ['q', 'x'], 'other surfaces still inherit the unpin')
  const again = setMark(star, '*', 'p', 'pin', preset)
  assert.equal(again.menus?.['*']?.unpinned, undefined, "pinned again on '*': cleared")
})

test('menu-tree strip carries the look of each pin (mode and side) for the one drawer of pins', () => {
  interface I { id?: string; label: string; icon?: string; pin?: 'highlight' | 'primary' | 'icon'; children?: readonly TreeEntry<I>[] }
  const rows: TreeEntry<I>[] = [{ id: 'a', label: 'A', icon: 'x', pin: 'highlight' }, { id: 'b', label: 'B', pin: 'icon' }]
  const ops = { closeKind: () => undefined, hiddenRow: (children: TreeEntry<I>[]): I => ({ label: 'Ocultos', children }), quickActionsRow: (): I => ({ label: 'Ações rápidas…' }) }
  const tree = menuTree<I>(rows, stateFor(empty, 'bar', presetPins(rows)), ops)
  assert.deepEqual(tree.strip.map(p => [p.id, p.mode, p.side, p.text, p.hasIcon]), [['a', 'primary', 'right', true, true], ['b', 'none', 'right', true, false]], 'no icon: always text')
})

test('preset: pinAt orders a surface\'s own pins (Emoji icon before Enquete text); rows without pinAt keep the level order', () => {
  const rows = [
    { id: 'emoji', label: 'Emoji', pin: 'icon' as const, pinAt: 1 },
    { id: 'poll', label: 'Enquete', pin: 'primary' as const, pinAt: 2 },
  ]
  assert.deepEqual(presetPins(rows).map(p => [p.id, p.text]), [['emoji', false], ['poll', true]])
})

test('preset: the note bar default order is unchanged (text first, then icons, as its rows are declared)', () => {
  const rows = [
    { id: 'note.strip-toc', label: 'Sumário', pin: 'icon' as const },
    { id: 'note.strip-language', label: 'Linguagem', pin: 'primary' as const },
    { id: 'note.strip-prefs', label: 'Preferências', pin: 'icon' as const },
  ]
  assert.deepEqual(presetPins(rows).map(p => p.id), ['note.strip-language', 'note.strip-toc', 'note.strip-prefs'])
})
