import { test } from 'node:test'
import assert from 'node:assert/strict'
import { seedSurface, type MenuStateDocInput } from '../../app/shared/actions/index.ts'

const IDS = ['pad.toggle', 'pad.move-to-other-side', 'pad.dock']

test('seedSurface: the union of the core marks of the sources, the sources kept', () => {
  const doc: MenuStateDocInput = { version: 1, menus: {
    'pad:a': { pins: [{ id: 'pad.toggle', mode: 'primary' }, { id: 'files.new' }], starred: ['pad.dock'] },
    'pad:b': { pins: [{ id: 'pad.toggle' }, { id: 'pad.move-to-other-side', text: true }], hidden: ['pad.dock', 'files.open'] },
    tab: { pins: [{ id: 'pad.toggle' }] },
  } }
  const next = seedSurface(doc, 'pad-icon', ['pad:a', 'pad:b'], IDS)
  assert.deepEqual(next.menus!['pad-icon'], {
    pins: [{ id: 'pad.toggle', mode: 'primary' }, { id: 'pad.move-to-other-side', text: true }],
    starred: ['pad.dock'],
    hidden: ['pad.dock'],
  })
  assert.deepEqual(next.menus!['pad:a'], doc.menus!['pad:a'])
  assert.deepEqual(next.menus!['pad:b'], doc.menus!['pad:b'])
})

test('seedSurface: an existing entry or nothing to take changes nothing', () => {
  const had: MenuStateDocInput = { version: 1, menus: { 'pad-icon': { starred: ['x'] }, 'pad:a': { pins: [{ id: 'pad.toggle' }] } } }
  assert.equal(seedSurface(had, 'pad-icon', ['pad:a'], IDS), had)
  const none: MenuStateDocInput = { version: 1, menus: { 'pad:a': { pins: [{ id: 'files.new' }] } } }
  assert.equal(seedSurface(none, 'pad-icon', ['pad:a'], IDS), none)
})
