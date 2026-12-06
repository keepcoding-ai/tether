// The quick-actions screen's pure parts: the catalog a menu leaves (menu-tree.ts menuCatalog), the registry of the surfaces
// seen (surface-catalog.ts), and the screen's model (extensions/quick-actions/rules.ts): names, rows with their marks, search,
// and the two columns.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { menuCatalog, type TreeEntry } from '../../app/renderer/menu-tree.ts'
import { MAX_SURFACES, noteSurface, openQuickActionsScreen, registeredSurfaces, setQuickActionsOpener, onSurfaceNoted, resetSurfaces, seenSurfaces, surfaceCatalog, type SurfaceCatalog } from '../../app/renderer/surface-catalog.ts'
import { customizationOf, setMark, setPin, type MenuStateDocInput } from '../../app/shared/actions/index.ts'
import { filterRows, listedSurfaces, screenColumns, screenRows, surfaceName } from '../../extensions/quick-actions/rules.ts'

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

test('surfaceName: the label the declaration gave; with none, a generic name that is never the id', () => {
  assert.equal(surfaceName({ ...catalog(), label: 'Menu da guia' }), 'Menu da guia')
  assert.equal(surfaceName({ ...catalog('completo', 'ext:foo:x') }), 'Menu sem nome')
  resetSurfaces()
  noteSurface(catalog('completo', 'tab'))
  noteSurface(catalog('completo', 'desk'))
  assert.equal(surfaceCatalog('tab')!.label, 'Menu da guia', 'the core string surfaces carry their name')
  assert.equal(surfaceCatalog('desk')!.label, 'Menu da mesa')
  noteSurface({ ...catalog('completo', 'pad:x.y'), label: 'Prancheta: Contexto' })
  noteSurface(catalog('completo', 'pad:x.y'))
  assert.equal(surfaceCatalog('pad:x.y')!.label, 'Prancheta: Contexto', 'a note without a label keeps the one given before')
})

test('listedSurfaces: only surfaces with something to configure, "Menu da guia" first, the rest as registered', () => {
  resetSurfaces()
  noteSurface({ ...catalog('completo', 'ext:note:note-strip'), label: 'Faixa da nota' })
  noteSurface({ ...catalog('completo', 'peek:card'), label: 'Visão rápida: cartão', actions: [], groups: [] })
  noteSurface({ ...catalog('fixo', 'app-menu'), label: 'Menu do app' })
  noteSurface(catalog('completo', 'tab'))
  noteSurface({ ...catalog('completo', 'ext:note:note-strip'), label: 'Faixa da nota' })
  const list = listedSurfaces(registeredSurfaces(), surfaceCatalog, empty)
  assert.deepEqual(list.map(l => l.label), ['Menu da guia', 'Faixa da nota'])
})

// The surfaces the app declares, by id: each is declared in the source with its plain name beside it.
const DECLARED: Record<string, string> = {
  'peek:card': 'Visão rápida: cartão',
  'peek:quick-view': 'Visão rápida: painel',
  'app-menu': 'Menu do app',
  'pane-header': 'Cabeçalho do painel',
  'panel-status': 'Barra de status do painel',
  'ext:note:note-strip': 'Faixa da nota',
  'ext:note:html-preview': 'Prévia HTML',
  'ext:note:image-preview': 'Prévia de imagem',
  'ext:processes:row': 'Processos: linha',
  'ext:browser:bar': 'Navegador: ações',
  'ext:browser:nav': 'Navegador: navegação',
}

test('every known surface is declared with a plain name, and no name shows an id', () => {
  const root = new URL('../../', import.meta.url)
  const files = ['app/renderer/peek.ts', 'app/renderer/main.ts', 'app/renderer/tab-strip.ts', 'app/renderer/panel.ts', 'app/renderer/note-strip.ts',
    'app/renderer/html-preview-panel.ts', 'app/renderer/image-preview-panel.ts', 'app/renderer/sidebars.ts', 'extensions/processes/renderer.ts', 'extensions/browser/renderer.ts', 'extensions/note/renderer.ts']
  const source = files.map(f => readFileSync(new URL(f, root), 'utf8')).join(' ')
  for (const [id, name] of Object.entries(DECLARED)) {
    assert.ok(source.includes(`'${name}'`), `${id}: the name "${name}" is declared in the source`)
    assert.ok(!/\S[:.\-]\S/.test(name) && !name.startsWith('ext:'), `${name} shows no id`)
  }
  // The pads are named by their title, and the browser's own bars by BAR_NAMES.
  assert.ok(source.includes('label: `Prancheta: ${pad.title}`'), 'pads: "Prancheta: <title>"')
  assert.ok(source.includes("label: `Prancheta: ${sidebars?.padDescriptorTitle(id)"), 'pad menus: "Prancheta: <title>"')
  assert.ok(!/\S[:.\-]\S/.test('Prancheta: Contexto') && !/\S[:.\-]\S/.test(surfaceName(catalog('completo', 'ext:x:y'))), 'the fallback shows no id')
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
  const c: SurfaceCatalog = { ...catalog(), preset: [{ id: 'tab.rename', side: 'right', menuSide: 'left', mode: 'primary', text: true }] }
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
