// The context menu of a surface (app/renderer/menu-tree.ts): the caller's rows resolved against the marks and given back
// in the order strip, quick rows, body, settings ("Ocultos ›", "Ações rápidas…"), close.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { menuTree, type MenuTreeOps, type TreeEntry } from '../../app/renderer/menu-tree.ts'
import { stateFor, type MenuStateDocInput } from '../../app/shared/actions/index.ts'

interface Item { id?: string; dynamic?: boolean; label: string; icon?: string; checked?: boolean; disabled?: boolean; children?: TreeEntry<Item>[] }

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

test('a pinned toggle reaches the strip with its on state, and a pinned disabled row keeps its place there', () => {
  const rows: TreeEntry<Item>[] = [
    { id: 'pad.pause', label: 'Pausar', icon: 'pause', checked: true },
    { id: 'pad.collapse', label: 'Recolher tudo', icon: 'minus', disabled: true },
    { id: 'pad.refresh', label: 'Atualizar', icon: 'arrow' , checked: false },
  ]
  const pins = { version: 1 as const, menus: { tab: { pins: [{ id: 'pad.pause' }, { id: 'pad.collapse' }, { id: 'pad.refresh' }] } } }
  const t = menuTree(rows, stateFor(pins, 'tab'), ops)
  assert.deepEqual(t.strip.map(p => [p.id, p.item.checked, p.item.disabled]), [
    ['pad.pause', true, undefined],
    ['pad.collapse', undefined, true],
    ['pad.refresh', false, undefined],
  ])
  // The same rows enabled: the strip is the same, in the same order.
  const enabled = menuTree(rows.map(r => (r === 'sep' || 'heading' in r ? r : { ...r, disabled: undefined })), stateFor(pins, 'tab'), ops)
  assert.deepEqual(enabled.strip.map(p => p.id), t.strip.map(p => p.id))
  // And the menu keeps the disabled row in its place too.
  assert.deepEqual(show(t.rows).slice(0, 3), ['Pausar', 'Recolher tudo', 'Atualizar'])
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

// ---- the levels (menu manifesto, "Níveis de customização") ----

const ALL_MARKED: MenuStateDocInput = { version: 1, menus: { tab: { pins: [{ id: 'tab.rename' }], starred: ['sleep.suspend'], hidden: ['tab.peek'] } } }
const at = (rows: readonly TreeEntry<Item>[], id: string): Item => {
  for (const e of rows) {
    if (e === 'sep' || 'heading' in e) continue
    if (e.id === id) return e
    const inner = e.children ? at(e.children, id) : undefined
    if (inner) return inner
  }
  return undefined as unknown as Item
}

test('level fixo: the written marks are ignored, no row takes a mark, no "Ocultos ›" nor "Ações rápidas…"', () => {
  const t = menuTree(menu, stateFor(ALL_MARKED, 'tab'), ops, { level: 'fixo' })
  assert.deepEqual(t.strip, [])
  assert.deepEqual(show(t.rows), [
    '# Guia', 'Renomear', 'Espiar', '---',
    'Novo > [Nota, ---, # Web, Navegador]', 'Dormir > [Hibernar, Suspender]', '---',
    '# Explorador', 'Fechar Explorador', '---',
    'Fechar',
  ])
  for (const id of ['tab.rename', 'group:Novo', 'new.note', 'tab.close']) assert.equal(t.marksOf(at(t.rows, id)), undefined, id)
  assert.deepEqual(t.customization.marks, { hide: false, star: false, pin: false })
  assert.equal(t.customization.editor, false)
})

test('levels marcar and ajustar: the three marks and the strip, no "Ações rápidas…"; completo adds it', () => {
  for (const level of ['marcar', 'ajustar'] as const) {
    const t = menuTree(menu, stateFor(ALL_MARKED, 'tab'), ops, { level })
    assert.deepEqual(t.strip.map(p => p.id), ['tab.rename'], level)
    assert.deepEqual(show(t.rows), [
      'Suspender', '---',
      '# Guia', 'Renomear', '---',
      'Novo > [Nota, ---, # Web, Navegador]', 'Hibernar', '---',
      '# Explorador', 'Fechar Explorador', '---',
      'Ocultos 1 > [# Guia, Espiar]', '---',
      'Fechar',
    ], level)
    assert.deepEqual(t.marksOf(at(t.rows, 'tab.rename'))?.marks, ['hide', 'pin', 'star'], level)
    assert.deepEqual(t.marksOf(at(t.rows, 'tab.close'))?.marks, ['pin'], level)
    assert.equal(t.customization.editor, false, level)
  }
  assert.equal(menuTree(menu, stateFor(ALL_MARKED, 'ajustar'), ops, { level: 'ajustar' }).customization.pinStyle, true, 'ajustar carries the pin style (M4)')
  const full = menuTree(menu, stateFor(ALL_MARKED, 'tab'), ops, { level: 'completo' })
  assert.ok(show(full.rows).includes('Ações rápidas…'))
  assert.equal(full.customization.editor, true)
  // With no level said, a surface's menu is completo.
  assert.deepEqual(show(menuTree(menu, stateFor(ALL_MARKED, 'tab'), ops).rows), show(full.rows))
})

test('level key by key: only the hide is on, so stars and pins written are ignored and rows take the hide alone', () => {
  const t = menuTree(menu, stateFor(ALL_MARKED, 'tab'), ops, { level: { marks: { hide: true } } })
  assert.deepEqual(t.strip, [])
  assert.equal(show(t.rows)[0], '# Guia', 'no quick rows')
  assert.ok(show(t.rows).includes('Ocultos 1 > [# Guia, Espiar]'))
  assert.deepEqual(t.marksOf(at(t.rows, 'tab.rename'))?.marks, ['hide'])
  assert.equal(t.marksOf(at(t.rows, 'tab.close')), undefined, 'the close takes only the pin, which is off')
})

// ---- submenus an extension gives ----

test('an empty submenu stays where it was given (drawn disabled by the drawer), taking no mark; a one-item group is a loose row', () => {
  const rows: TreeEntry<Item>[] = [
    { id: 'a', label: 'A' },
    { id: 'group:Vazio', label: 'Vazio', children: [] },
    { id: 'group:SoTitulo', label: 'Só título', children: [{ heading: 'Nada' }, 'sep'] },
    { id: 'group:Um', label: 'Um', children: [{ id: 'one', label: 'Único' }] },
    { id: 'b', label: 'B' },
  ]
  const t = menuTree(rows, stateFor(EMPTY, 's'), ops)
  assert.deepEqual(show(t.rows), ['A', 'Vazio > []', 'Só título > [# Nada, ---]', 'Único', 'B', '---', 'Ações rápidas…'])
  assert.equal(t.marksOf(t.rows[1] as Item), undefined)
  assert.equal(t.rows[1], rows[1], 'the caller\'s own row')
})

// ---- a hidden group inside "Ocultos ›" ----

test('a hidden group: inside "Ocultos ›" its name is a row with the group\'s marks (to undo the hide), over its members', () => {
  const withTitle: MenuTreeOps<Item> = { ...ops, hiddenGroupRow: g => ({ ...g, label: `[${g.label}]` }) }
  const t = menuTree(menu, stateFor({ version: 1, menus: { tab: { hidden: ['group:Dormir'] } } }, 'tab'), withTitle)
  const hidden = t.rows.find(e => e !== 'sep' && !('heading' in e) && e.id === 'menu.hidden') as Item
  assert.deepEqual(show(hidden.children!), ['[Dormir]', 'Hibernar', 'Suspender'])
  const title = hidden.children![0] as Item
  assert.equal(title.children, undefined, 'not a submenu: the drawer opens one level')
  assert.deepEqual(t.marksOf(title), { id: 'group:Dormir', marks: ['hide', 'pin', 'star'] })
  // Without the op it is a heading, as before; at level fixo nothing is hidden at all.
  assert.deepEqual(show((of({ version: 1, menus: { tab: { hidden: ['group:Dormir'] } } }).rows.find(e => e !== 'sep' && !('heading' in e) && e.id === 'menu.hidden') as Item).children!), ['# Dormir', 'Hibernar', 'Suspender'])
})

test('rows that stay with the close join its block: "Ações rápidas…" comes before the danger rows and the close', () => {
  const last: MenuTreeOps<Item & { danger?: boolean }> = {
    ...ops,
    // A type's close row by its own id (as isCloseRow recognizes it through `sameAs`).
    closeKind: i => (i.id === 'x.close-pane' ? 'close' : undefined),
    staysLast: i => i.danger === true,
  }
  const rows = [{ id: 'x.read', label: 'Ler' }, 'sep', { id: 'x.end', label: 'Encerrar…', danger: true }, { id: 'x.close-pane', label: 'Fechar painel' }] as TreeEntry<Item & { danger?: boolean }>[]
  assert.deepEqual(show(menuTree(rows, stateFor(EMPTY, 'tab'), last).rows), ['Ler', '---', 'Ações rápidas…', '---', 'Encerrar…', 'Fechar painel'])
  // With no danger row, or with a row that does not stay last beside the close, the order is the one of before.
  assert.deepEqual(show(menuTree(rows.filter((_, i) => i !== 2), stateFor(EMPTY, 'tab'), last).rows), ['Ler', '---', 'Ações rápidas…', '---', 'Fechar painel'])
  const mixed = [{ id: 'x.read', label: 'Ler' }, { id: 'x.end', label: 'Encerrar…', danger: true }, { id: 'x.close-pane', label: 'Fechar painel' }] as TreeEntry<Item & { danger?: boolean }>[]
  assert.deepEqual(show(menuTree(mixed, stateFor(EMPTY, 'tab'), last).rows), ['Ler', 'Encerrar…', '---', 'Ações rápidas…', '---', 'Fechar painel'])
})

test('headings in a row all stay over the row that follows them (a channel\'s owner line and its kind line)', () => {
  const t = menuTree([{ heading: 'Dono: X · 2 membros' }, { heading: 'encerrado' }, { id: 'c.end', label: 'Ir para o fim' }, 'sep', { id: 'tab.close', label: 'Fechar' }], stateFor(EMPTY, 'tab'), ops)
  assert.deepEqual(show(t.rows), ['# Dono: X · 2 membros', '# encerrado', 'Ir para o fim', '---', 'Ações rápidas…', '---', 'Fechar'])
})
