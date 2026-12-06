import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_UI, normalizeUi, type UiSettings } from '../../app/shared/ui-settings.ts'
import { applyMark, applyMovePin, applyMoveStar, applyPin, connectMenuState, seedMenuSurface, getMenuState, menuStateChange, onMenuStateChange, resetMenuState, type MenuStateChange } from '../../app/renderer/menu-state.ts'

/** A fake `window.tether` that behaves like main: setUi normalizes and echoes through onUi. */
function fake(stored: unknown) {
  let ui = normalizeUi(stored)
  let listener: (u: UiSettings) => void = () => {}
  const writes: UiSettings[] = []
  return {
    writes,
    push: (raw: unknown) => { ui = normalizeUi(raw); listener(ui) },
    api: {
      getUi: async () => ui,
      setUi: (u: UiSettings) => { writes.push(u); ui = normalizeUi(u); listener(ui) },
      onUi: (l: (u: UiSettings) => void) => { listener = l; return () => {} },
    },
  }
}

test('menu state: absent reads as the empty document', async () => {
  resetMenuState()
  assert.deepEqual(DEFAULT_UI.menus, { version: 1, menus: {} })
  await connectMenuState(fake({}).api)
  assert.deepEqual(getMenuState(), { version: 1, menus: {} })
})

test('menu state: invalid reads as the empty document, without throwing', async () => {
  for (const bad of [null, 'x', { version: 2, menus: {} }, { version: 1, menus: { tab: { hidden: [1] } } }]) {
    resetMenuState()
    await connectMenuState(fake({ menus: bad }).api)
    assert.deepEqual(getMenuState(), { version: 1, menus: {} })
  }
})

test('menu state: applyMark and applyPin write the minimal document through setUi', async () => {
  resetMenuState()
  const f = fake({ zoom: 120 })
  await connectMenuState(f.api)
  await applyMark('tab', 'tab.rename', 'hide')
  assert.deepEqual(f.writes.at(-1)!.menus, { version: 1, menus: { tab: { hidden: ['tab.rename'] } } })
  assert.equal(f.writes.at(-1)!.zoom, 120, 'the other preferences ride along')
  await applyPin('tab', 'tab.close', { mode: 'risk' })
  assert.deepEqual(f.writes.at(-1)!.menus.menus?.tab?.pins, [{ id: 'tab.close', mode: 'risk' }])
  assert.deepEqual(getMenuState().menus.tab?.hidden, ['tab.rename'])
})

test('menu state: moves reorder the lists', async () => {
  resetMenuState()
  const f = fake({})
  await connectMenuState(f.api)
  for (const id of ['a', 'b', 'c']) await applyMark('tab', id, 'star')
  await applyMoveStar('tab', 'c', 'a')
  assert.deepEqual(getMenuState().menus.tab?.starred, ['c', 'a', 'b'])
  for (const id of ['x', 'y']) await applyMark('tab', id, 'pin')
  await applyMovePin('tab', 'y', 'x', 'left')
  assert.deepEqual(getMenuState().menus.tab?.pins?.map(p => [p.id, p.side]), [['y', 'left'], ['x', 'right']])
})

test('menu state: listeners hear a write here and a change from outside, not an unrelated one', async () => {
  resetMenuState()
  const f = fake({})
  await connectMenuState(f.api)
  let heard = 0
  const off = onMenuStateChange(() => { heard++ })
  await applyMark('tab', 'a', 'star')
  assert.equal(heard, 1)
  f.push({ menus: { version: 1, menus: { tab: { hidden: ['z'] } } } }) // the file edited by hand
  assert.equal(heard, 2)
  assert.deepEqual(getMenuState().menus.tab?.hidden, ['z'])
  f.push({ menus: { version: 1, menus: { tab: { hidden: ['z'] } } }, zoom: 150 })
  assert.equal(heard, 2)
  off()
  await applyMark('tab', 'b', 'star')
  assert.equal(heard, 2)
})

test('menu state: a change says which surfaces it touched (its own entry; every surface for "*" or the document around)', async () => {
  resetMenuState()
  const f = fake({ menus: { version: 1, menus: { tab: { starred: ['a'] }, pad: { hidden: ['x'] } } } })
  await connectMenuState(f.api)
  const heard: MenuStateChange[] = []
  const off = onMenuStateChange(c => { heard.push(c) })
  await applyPin('tab', 'b', {})
  assert.equal(heard.length, 1)
  assert.equal(heard[0]!.touches('tab'), true)
  assert.equal(heard[0]!.touches('pad'), false, 'another surface is untouched')
  assert.equal(heard[0]!.touches('panel-status'), false)
  await applyMark('*', 'z', 'hide')
  assert.equal(heard.length, 2)
  assert.equal(heard[1]!.touches('pad'), true, 'the shared entry touches every surface')
  assert.equal(heard[1]!.touches('anything'), true)
  off()
  const doc = (menus: object): unknown => ({ version: 1, menus })
  assert.equal(menuStateChange(doc({ tab: { starred: ['a'] } }), doc({ tab: { starred: ['a'] } })), undefined, 'the same document is no change')
  assert.equal(menuStateChange(doc({ tab: { starred: ['a'] } }), doc({ tab: { starred: ['a'] }, pad: {} }))?.touches('pad'), true, 'a new surface entry touches it')
  assert.equal(menuStateChange(doc({ tab: { starred: ['a'] }, pad: {} }), doc({ tab: { starred: ['a'] } }))?.touches('tab'), false, 'a removed entry touches only it')
  assert.equal(menuStateChange(undefined, doc({ tab: { starred: ['a'] } }))?.touches('tab'), true)
})

test('menu state: a seeded surface stays seeded after the person clears every mark (the seed runs once)', async () => {
  resetMenuState()
  const ids = ['pad.dock', 'pad.toggle']
  const f = fake({ menus: { version: 1, menus: { 'pad:a': { pins: [{ id: 'pad.dock' }], starred: ['pad.dock'] } } } })
  await connectMenuState(f.api)
  await seedMenuSurface('pad-icon', ids, 'pad:')
  assert.deepEqual(getMenuState().menus['pad-icon']?.starred, ['pad.dock'])
  await applyMark('pad-icon', 'pad.dock', 'pin')
  await applyMark('pad-icon', 'pad.dock', 'star')
  assert.equal(getMenuState().menus['pad-icon'], undefined, 'nothing marked')
  await seedMenuSurface('pad-icon', ids, 'pad:')
  assert.equal(getMenuState().menus['pad-icon'], undefined, 'the seed did not come back')
  // survives a reload of the stored document
  resetMenuState()
  await connectMenuState(fake(f.writes.at(-1)).api)
  await seedMenuSurface('pad-icon', ids, 'pad:')
  assert.equal(getMenuState().menus['pad-icon'], undefined, 'still cleared after reload')
})

test('menu state: echoes of older writes do not undo the next click (two marks, or a mark right after the seed)', async () => {
  resetMenuState()
  // Main echoes each write a moment later, in order: the echoes are held until the test lets them through.
  let ui = normalizeUi({})
  let listener: (u: UiSettings) => void = () => {}
  const echoes: UiSettings[] = []
  const api = {
    getUi: async () => ui,
    setUi: (u: UiSettings) => { ui = normalizeUi(u); echoes.push(ui) },
    onUi: (l: (u: UiSettings) => void) => { listener = l; return () => {} },
  }
  await connectMenuState(api)
  await applyMark('pad-icon', 'pad.dock', 'pin') // pinned
  await applyMark('pad-icon', 'pad.dock', 'star') // starred
  assert.deepEqual(getMenuState().menus['pad-icon']?.pins?.map(p => p.id), ['pad.dock'])
  listener(echoes[0]!) // the first echo lands after the second click
  assert.deepEqual(getMenuState().menus['pad-icon']?.starred, ['pad.dock'], 'the old echo does not take the star away')
  await applyMark('pad-icon', 'pad.dock', 'pin') // unpinned, starting from the latest
  listener(echoes[1]!)
  listener(echoes[2]!)
  assert.deepEqual(getMenuState().menus['pad-icon']?.pins ?? [], [])
  assert.deepEqual(getMenuState().menus['pad-icon']?.starred, ['pad.dock'])
  assert.deepEqual(ui.menus.menus?.['pad-icon'], { starred: ['pad.dock'] }, 'what main holds')
  // A write from outside still wins.
  listener(normalizeUi({ menus: { version: 1, menus: { tab: { hidden: ['x'] } } } }))
  assert.deepEqual(getMenuState().menus.tab?.hidden, ['x'])
  assert.equal(getMenuState().menus['pad-icon'], undefined)
})
