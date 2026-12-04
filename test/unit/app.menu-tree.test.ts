// The context menu of a surface (app/renderer/menu-tree.ts): the caller's rows resolved against the marks and given back
// in the order strip, quick rows, body, settings ("Ocultos ›", "Ações rápidas…"), close.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { menuTree, type MenuTreeOps, type TreeEntry } from '../../app/renderer/menu-tree.ts'
import { stateFor, type MenuStateDocInput } from '../../app/shared/actions/index.ts'

interface Item { id?: string; dynamic?: boolean; label: string; icon?: string; children?: TreeEntry<Item>[] }

const ops: MenuTreeOps<Item> = {
  closeKind: i => (i.id === 'tab.close' ? 'last' : i.id === 'pane.close' ? 'close' : undefined),
  hiddenRow: (children, count) => ({ id: 'menu.hidden', label: `Ocultos ${count}`, children }),
  quickActionsRow: () => ({ id: 'menu.quick-actions', label: 'Ações rápidas…' }),
}

/** The rows as text: a label, '---' for a separator, '# x' for a heading, 'Label > [ … ]' for a submenu. */
function show(rows: readonly TreeEntry<Item>[]): string[] {
  return rows.map(e => (e === 'sep' ? '---' : 'heading' in e ? `# ${e.heading}` : e.children ? `${e.label} > [${show(e.children).join(', ')}]` : e.label))
}

const menu: TreeEntry<Item>[] = [
  { heading: 'Guia' },
  { id: 'tab.rename', label: 'Renomear', icon: 'pencil' },
  { id: 'tab.peek', label: 'Espiar' },
  'sep',
  { id: 'group:Novo', label: 'Novo', icon: 'plus', children: [{ id: 'new.note', label: 'Nota' }, 'sep', { heading: 'Web' }, { id: 'new.browser', label: 'Navegador' }] },
  { id: 'group:Dormir', label: 'Dormir', children: [{ id: 'sleep.hibernate', label: 'Hibernar' }, { id: 'sleep.suspend', label: 'Suspender' }] },
  'sep',
  { id: 'tab.close', label: 'Fechar', icon: 'x' },
  'sep',
  { heading: 'Explorador' },
  { id: 'pad.toggle', label: 'Fechar Explorador' },
]

const of = (doc: MenuStateDocInput) => menuTree(menu, stateFor(doc, 'tab'), ops)
const EMPTY: MenuStateDocInput = { version: 1, menus: {} }

test('with no marks the body is the input in its order, then "Ações rápidas…" and the close last', () => {
  const t = of(EMPTY)
  assert.deepEqual(t.strip, [])
  assert.deepEqual(show(t.rows), [
    '# Guia', 'Renomear', 'Espiar', '---',
    'Novo > [Nota, ---, # Web, Navegador]', 'Dormir > [Hibernar, Suspender]', '---',
    '# Explorador', 'Fechar Explorador', '---',
    'Ações rápidas…', '---',
    'Fechar',
  ])
})

test('the rows come back as the caller\'s own objects', () => {
  const t = of(EMPTY)
  assert.equal(t.rows[1], menu[1])
})

test('a starred action goes to the quick rows on top; a hidden one under "Ocultos ›", before "Ações rápidas…"', () => {
  const t = of({ version: 1, menus: { tab: { starred: ['sleep.suspend'], hidden: ['tab.peek', 'group:Novo'] } } })
  assert.deepEqual(show(t.rows), [
    'Suspender', '---',
    '# Guia', 'Renomear', '---',
    'Hibernar', '---',
    '# Explorador', 'Fechar Explorador', '---',
    'Ocultos 3 > [# Guia, Espiar, ---, # Novo, Nota, ---, Navegador]', 'Ações rápidas…', '---',
    'Fechar',
  ])
})

test('the marks of the surface "*" hold when the surface writes none', () => {
  const t = menuTree(menu, stateFor({ version: 1, menus: { '*': { hidden: ['tab.rename'] } } }, 'tab'), ops)
  assert.ok(show(t.rows).some(r => r.startsWith('Ocultos 1')))
})

test('the strip holds the pins in the state\'s order; a group pin carries its submenu row', () => {
  const t = of({ version: 1, menus: { tab: { pins: [{ id: 'group:Dormir' }, { id: 'tab.rename', text: true }, { id: 'tab.peek' }, { id: 'gone.action' }] } } })
  assert.deepEqual(t.strip.map(p => [p.id, p.isGroup, p.hasIcon, p.text]), [
    ['group:Dormir', true, false, true],
    ['tab.rename', false, true, true],
    ['tab.peek', false, false, true],
  ])
  assert.deepEqual(show([t.strip[0]!.item]), ['Dormir > [Hibernar, Suspender]'])
  // A pin takes the action from nowhere.
  assert.ok(show(t.rows).includes('Espiar'))
})

test('the close is never hidden nor starred, and stays the last row', () => {
  const t = of({ version: 1, menus: { tab: { starred: ['tab.close'], hidden: ['tab.close'] } } })
  assert.equal(show(t.rows).at(-1), 'Fechar')
  assert.ok(!show(t.rows).some(r => r.startsWith('Ocultos')))
})

test('rows without an id or with a taken id keep their place and take no mark', () => {
  const rows: TreeEntry<Item>[] = [{ label: 'A' }, { id: 'x', label: 'B' }, { id: 'x', label: 'C' }, { id: 'y', dynamic: true, label: 'D' }]
  const t = menuTree(rows, stateFor({ version: 1, menus: { s: { hidden: ['x', 'y', 'menu.row#0'] } } }, 's'), ops)
  assert.deepEqual(show(t.rows), ['A', 'C', 'D', '---', 'Ocultos 1 > [B]', 'Ações rápidas…'])
})

test('marksOf: an action takes the three marks, the close rows only the pin, the tree\'s own rows none', () => {
  const t = of(EMPTY)
  const byLabel = (label: string) => t.rows.find(e => e !== 'sep' && !('heading' in e) && e.label === label) as Item
  assert.deepEqual(t.marksOf(byLabel('Renomear')), { id: 'tab.rename', marks: ['hide', 'pin', 'star'] })
  assert.deepEqual(t.marksOf(byLabel('Fechar'))?.marks, ['pin'])
  assert.equal(t.marksOf(byLabel('Ações rápidas…')), undefined)
})

test('marksOf: a group\'s submenu row takes the marks under its group id, and so do its members', () => {
  const t = of({ version: 1, menus: { tab: { starred: ['group:Dormir'] } } })
  const dormir = t.rows[0] as Item
  assert.equal(dormir.label, 'Dormir')
  assert.deepEqual(t.marksOf(dormir), { id: 'group:Dormir', marks: ['hide', 'pin', 'star'] })
  const member = dormir.children![0] as Item
  assert.equal(t.marksOf(member)?.id, 'sleep.hibernate')
})

test('marksOf: a row without an id, with a taken id or dynamic takes no mark; a second group of the same name neither', () => {
  const rows: TreeEntry<Item>[] = [
    { label: 'A' }, { id: 'x', label: 'B' }, { id: 'x', label: 'C' }, { id: 'y', dynamic: true, label: 'D' },
    { label: 'G', children: [{ id: 'g1', label: 'G1' }, { id: 'g2', label: 'G2' }] },
    { label: 'G', children: [{ id: 'g3', label: 'G3' }, { id: 'g4', label: 'G4' }] },
  ]
  const t = menuTree(rows, stateFor(EMPTY, 's'), ops)
  const at = (label: string) => t.rows.find(e => e !== 'sep' && !('heading' in e) && e.label === label) as Item
  assert.equal(t.marksOf(at('A')), undefined)
  assert.equal(t.marksOf(at('B'))?.id, 'x')
  assert.equal(t.marksOf(at('C')), undefined)
  assert.equal(t.marksOf(at('D')), undefined)
  const groups = t.rows.filter(e => e !== 'sep' && !('heading' in e) && e.label === 'G') as Item[]
  assert.deepEqual(groups.map(g => t.marksOf(g)?.id), ['group:G', undefined])
})
