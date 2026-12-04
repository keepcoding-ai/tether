// The quick-actions screen's pure parts: the catalog a menu leaves (menu-tree.ts menuCatalog), the registry of the surfaces
// seen (surface-catalog.ts), and the screen's model (extensions/quick-actions/rules.ts): names, rows with their marks, search,
// and the two columns.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { menuCatalog, type TreeEntry } from '../../app/renderer/menu-tree.ts'
import { MAX_SURFACES, noteSurface, openQuickActionsScreen, setQuickActionsOpener, onSurfaceNoted, resetSurfaces, seenSurfaces, surfaceCatalog, type SurfaceCatalog } from '../../app/renderer/surface-catalog.ts'
import { customizationOf, setMark, setPin, type MenuStateDocInput } from '../../app/shared/actions/index.ts'
import { filterRows, screenColumns, screenRows, surfaceName } from '../../extensions/quick-actions/rules.ts'

interface Item { id?: string; dynamic?: boolean; label: string; icon?: string; children?: TreeEntry<Item>[] }

const closeKind = (i: Item) => (i.id === 'tab.close' ? 'last' as const : i.id === 'pane.close' ? 'close' as const : undefined)

const menu: TreeEntry<Item>[] = [
  { heading: 'Guia' },
  { id: 'tab.rename', label: 'Renomear', icon: 'pencil' },
  { id: 'tab.wake:p1', dynamic: true, label: 'Despertar Ana' },
  'sep',
  { id: 'group:Novo', label: 'Novo', icon: 'plus', children: [{ id: 'new.note', label: 'Nota' }, 'sep', { id: 'new.browser', label: 'Navegador' }] },
  { id: 'pane.close', label: 'Fechar painel…' },
  { id: 'tab.close', label: 'Fechar', icon: 'x' },
]

const catalog = (level: Parameters<typeof customizationOf>[0] = 'completo', id = 'tab'): SurfaceCatalog => ({ id, ...menuCatalog(menu, closeKind), customization: customizationOf(level) })
const empty: MenuStateDocInput = { version: 1, menus: {} }

test('menuCatalog: the actions and groups as the tree reads them, as plain data', () => {
  const c = menuCatalog(menu, closeKind)
  assert.deepEqual(c.groups, [{ id: 'group:Novo', label: 'Novo', icon: 'plus' }])
  assert.deepEqual(c.actions, [
    { id: 'tab.rename', label: 'Renomear', icon: 'pencil' },
    { id: 'tab.wake:p1', label: 'Despertar Ana', dynamic: true },
    { id: 'new.note', label: 'Nota', group: 'group:Novo' },
    { id: 'new.browser', label: 'Navegador', group: 'group:Novo' },
    { id: 'pane.close', label: 'Fechar painel…', close: true },
    { id: 'tab.close', label: 'Fechar', icon: 'x', closeLast: true },
  ])
})

test('menuCatalog: a second group of the same name is fixed; a row without id is dynamic', () => {
  const c = menuCatalog<Item>([
    { label: 'A', children: [{ id: 'a1', label: 'a1' }, { id: 'a2', label: 'a2' }] },
    { label: 'A', children: [{ id: 'b1', label: 'b1' }, { id: 'b2', label: 'b2' }] },
    { label: 'Sem id' },
  ], () => undefined)
  assert.equal(c.groups[0]!.fixed, undefined)
  assert.equal(c.groups[1]!.fixed, true)
  assert.equal(c.actions.at(-1)!.dynamic, true)
})

test('registry: unseen is undefined; noted is kept, most recent last; a same note does not call back', () => {
  resetSurfaces()
  assert.equal(surfaceCatalog('tab'), undefined)
  let calls = 0
  onSurfaceNoted(() => { calls++ })
  noteSurface(catalog('completo', 'tab'))
  noteSurface(catalog('completo', 'desk'))
  noteSurface(catalog('completo', 'tab'))
  assert.equal(calls, 2)
  assert.deepEqual(seenSurfaces(), ['desk', 'tab'])
  assert.equal(surfaceCatalog('tab')!.actions.length, 6)
  resetSurfaces()
})

test('registry: bounded, the surface seen longest ago leaves first', () => {
  resetSurfaces()
  for (let i = 0; i <= MAX_SURFACES; i++) noteSurface(catalog('completo', `pad:p${i}`))
  assert.equal(seenSurfaces().length, MAX_SURFACES)
  assert.equal(surfaceCatalog('pad:p0'), undefined)
  assert.ok(surfaceCatalog(`pad:p${MAX_SURFACES}`))
  resetSurfaces()
})

test('surfaceName: the known surfaces in Portuguese, the others by their parts', () => {
  assert.equal(surfaceName('tab'), 'Menu da guia')
  assert.equal(surfaceName('desk'), 'Menu da mesa')
  assert.equal(surfaceName('pad:abc'), 'Prancheta abc')
  assert.equal(surfaceName('ext:browser:pad-tab'), 'browser: ações da guia')
  assert.equal(surfaceName('ext:foo:x'), 'foo: x')
})

test('screenRows: group before its members; dynamic without marks; close only the pin', () => {
  const rows = screenRows(catalog(), empty)
  assert.deepEqual(rows.map(r => r.id), ['tab.rename', 'tab.wake:p1', 'group:Novo', 'new.note', 'new.browser', 'pane.close', 'tab.close'])
  const allowed = (id: string) => Object.entries(rows.find(r => r.id === id)!.marks).filter(([, c]) => c.allowed).map(([m]) => m)
  assert.deepEqual(allowed('tab.rename'), ['hide', 'star', 'pin'])
  assert.deepEqual(allowed('group:Novo'), ['hide', 'star', 'pin'])
  assert.deepEqual(allowed('tab.wake:p1'), [])
  assert.deepEqual(allowed('tab.close'), ['pin'])
  assert.equal(rows.find(r => r.id === 'new.note')!.inGroup, 'group:Novo')
})

test('screenRows: the marks written show on; the level turns the toggles off', () => {
  let doc = setMark(empty, 'tab', 'tab.rename', 'star')
  doc = setMark(doc, 'tab', 'new.note', 'hide')
  const rows = screenRows(catalog(), doc)
  assert.equal(rows.find(r => r.id === 'tab.rename')!.marks.star.on, true)
  assert.equal(rows.find(r => r.id === 'new.note')!.marks.hide.on, true)
  const fixo = screenRows(catalog('fixo'), doc)
  assert.ok(fixo.every(r => !r.marks.hide.allowed && !r.marks.star.allowed && !r.marks.pin.allowed))
  assert.equal(fixo.find(r => r.id === 'tab.rename')!.marks.star.on, true)
})

test('filterRows: accent-blind by label; a member brings its group; a group keeps its members', () => {
  const rows = screenRows(catalog(), empty)
  assert.deepEqual(filterRows(rows, 'navega').map(r => r.id), ['group:Novo', 'new.browser'])
  assert.deepEqual(filterRows(rows, 'novo').map(r => r.id), ['group:Novo', 'new.note', 'new.browser'])
  assert.deepEqual(filterRows(rows, 'fechar').map(r => r.id), ['pane.close', 'tab.close'])
  assert.equal(filterRows(rows, '  ').length, rows.length)
  assert.deepEqual(filterRows(rows, 'zzz'), [])
})

test('screenColumns: pins with their look in order; quick rows as written, without what the base refuses', () => {
  let doc = setPin(empty, 'tab', 'tab.close', { mode: 'risk', side: 'left' })
  doc = setMark(doc, 'tab', 'group:Novo', 'pin')
  doc = setMark(doc, 'tab', 'tab.wake:p1', 'pin')
  doc = setMark(doc, 'tab', 'new.browser', 'star')
  doc = setMark(doc, 'tab', 'tab.rename', 'star')
  doc = setMark(doc, 'tab', 'tab.close', 'star')
  const cols = screenColumns(catalog(), doc)
  assert.deepEqual(cols.strip.map(p => [p.id, p.mode, p.side, p.text, p.isGroup]), [
    ['tab.close', 'risk', 'left', false, false],
    ['group:Novo', 'none', 'right', false, true],
  ])
  assert.deepEqual(cols.starred.map(s => s.id), ['new.browser', 'tab.rename'])
  assert.equal(cols.starred[1]!.label, 'Renomear')
  assert.deepEqual(screenColumns(catalog('fixo'), doc), { strip: [], starred: [] })
})

test('screenColumns: the preset counts while the person wrote no pins', () => {
  const c: SurfaceCatalog = { ...catalog(), preset: [{ id: 'tab.rename', side: 'right', mode: 'primary', text: true }] }
  assert.deepEqual(screenColumns(c, empty).strip.map(p => [p.id, p.mode, p.text]), [['tab.rename', 'primary', true]])
  assert.equal(screenRows(c, empty).find(r => r.id === 'tab.rename')!.marks.pin.on, true)
})

test('opener: the doors reach the screen only while its extension set the opener', () => {
  assert.equal(openQuickActionsScreen('tab'), false)
  const opened: string[] = []
  setQuickActionsOpener(s => { opened.push(s) })
  assert.equal(openQuickActionsScreen('pad:x'), true)
  setQuickActionsOpener(undefined)
  assert.equal(openQuickActionsScreen('tab'), false)
  assert.deepEqual(opened, ['pad:x'])
})
