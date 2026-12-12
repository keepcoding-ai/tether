// The floor of every tab's menu (app/renderer/tab-menu-basics.ts): whatever a pane type draws, the menu has the link and a close.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CLOSE_LABEL, LINK_ID, LINK_LABEL, TAB_CLOSE_ID, isCloseLabel, isCloseRow, isLinkRow, withRowBeforeFloor, withTabMenuBasics } from '../../app/renderer/tab-menu-basics.ts'

type Item = { label: string }
type E = Item | 'sep'
const SEP = 'sep' as E
const basics: { link: Item; close: Item } = { link: { label: LINK_LABEL }, close: { label: CLOSE_LABEL } }
const labels = (es: E[]): string[] => es.map(e => (e === 'sep' ? '—' : e.label))

/** The menus the registered pane types draw today, reduced to labels (the core's empty/slot menus have their own). */
const TYPE_MENUS: Record<string, E[]> = {
  'sem menu (Extensões, prévia da pesquisa)': [],
  configurações: [{ label: 'Abrir settings.json' }, SEP, { label: 'Mover…' }, SEP, { label: 'Fechar painel…' }],
  atalhos: [{ label: 'Mover…' }],
  navegador: [{ label: 'Recarregar' }, SEP, { label: LINK_LABEL }, { label: 'Mover…' }, SEP, { label: 'Fechar guia' }],
  processo: [{ label: LINK_LABEL }, { label: 'Mover…' }],
  nota: [{ label: 'Revelar no explorador' }, { label: 'Fechar' }],
}

describe('withTabMenuBasics', () => {
  for (const [name, menu] of Object.entries(TYPE_MENUS)) {
    test(`${name}: the menu closes the pane and copies its link`, () => {
      const out = withTabMenuBasics(menu, SEP, basics)
      assert.ok(labels(out).some(isCloseLabel), labels(out).join(', '))
      assert.ok(labels(out).includes(LINK_LABEL))
      assert.equal(labels(out).filter(isCloseLabel).length, 1, 'never two closes')
      assert.equal(labels(out).filter(l => l === LINK_LABEL).length, 1, 'never two links')
    })
  }
  test('a type without a menu gets just the floor, no leading separator', () => {
    assert.deepEqual(labels(withTabMenuBasics([], SEP, basics)), [LINK_LABEL, CLOSE_LABEL])
  })
  test('what is missing goes after a separator, the type\'s entries untouched', () => {
    assert.deepEqual(labels(withTabMenuBasics([{ label: 'Mover…' }], SEP, basics)), ['Mover…', '—', LINK_LABEL, CLOSE_LABEL])
  })
  test('withRowBeforeFloor: the row joins the group before the close, so no row comes after the floor', () => {
    const row: Item = { label: 'Espiar' }
    for (const [name, menu] of Object.entries(TYPE_MENUS)) {
      const out = labels(withTabMenuBasics(withRowBeforeFloor(menu, SEP, row), SEP, basics))
      assert.equal(out.filter(l => l === 'Espiar').length, 1, name)
      const closeAt = out.findIndex(isCloseLabel)
      assert.ok(out.indexOf('Espiar') < closeAt, `${name}: ${out.join(', ')}`)
    }
    assert.deepEqual(labels(withRowBeforeFloor([{ label: 'Mover…' }, SEP, { label: 'Fechar nota' }], SEP, row)), ['Mover…', 'Espiar', '—', 'Fechar nota'])
    assert.deepEqual(labels(withRowBeforeFloor([], SEP, row)), ['Espiar'])
  })
  test('close labels', () => {
    for (const l of ['Fechar', 'Fechar painel…', 'Fechar guia']) assert.ok(isCloseLabel(l))
    for (const l of ['Fecharia', 'Abrir', 'Não fechar']) assert.ok(!isCloseLabel(l))
  })
})

/** An extension's rows as it declares them today: an id of its own, and the core action it stands for. */
type Row = { id?: string; sameAs?: string; label: string }
const ids = (es: (Row | 'sep')[]): string[] => es.map(e => (e === 'sep' ? '—' : e.id ?? e.label))

describe('an extension\'s own form of a core action (sameAs)', () => {
  const note: (Row | 'sep')[] = [
    { id: 'note.rename', sameAs: 'pane.rename', label: 'Renomear…' },
    { id: 'note.copy-link', sameAs: 'pane.copy-link', label: LINK_LABEL },
    'sep',
    { id: 'note.close', sameAs: 'pane.close', label: 'Fechar nota' },
  ]
  test('the note\'s link and close are the floor\'s: the core adds neither', () => {
    const basics = { link: { id: LINK_ID, label: LINK_LABEL }, close: { id: TAB_CLOSE_ID, label: CLOSE_LABEL } }
    assert.deepEqual(ids(withTabMenuBasics(note, 'sep', basics)), ['note.rename', 'note.copy-link', '—', 'note.close'])
  })
  test('a row added before the floor goes before the note\'s close', () => {
    assert.deepEqual(ids(withRowBeforeFloor(note, 'sep', { id: 'tab.peek', label: 'Espiar' })), ['note.rename', 'note.copy-link', 'tab.peek', '—', 'note.close'])
  })
  test('the id alone is not the core action, whatever the wording; sameAs is', () => {
    assert.equal(isLinkRow({ id: 'note.copy-link', label: LINK_LABEL }), false)
    assert.equal(isCloseRow({ id: 'note.close', label: 'Fechar nota' }), false)
    assert.equal(isCloseRow({ id: 'x.close', sameAs: 'pane.close', label: 'Encerrar' }), true)
    assert.equal(isLinkRow({ id: 'x.link', sameAs: 'pane.close', label: LINK_LABEL }), false)
  })
})

/**
 * Every row an extension builds that runs a core pane action (`ui.panes.copyLink`, `move`, `startRename`, `close`) declares
 * the action it stands for: with an id of its own and no `sameAs`, the core would add its own row beside it (two links,
 * two closes) and lose the close's place at the end. Read from the source, one row literal per line.
 */
test('extension rows that run a core pane action declare sameAs', () => {
  const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
  const want: Record<string, string> = { copyLink: 'pane.copy-link', move: 'pane.move', startRename: 'pane.rename', close: 'pane.close' }
  const files: string[] = []
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist') continue
      const p = join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.ts$/.test(e.name) && !/\.(test|d)\.ts$/.test(e.name)) files.push(p)
    }
  }
  walk(join(root, 'extensions'))
  const row = /\{\s*id:\s*[^,]+,([^{}]*?)label:[^{}]*?run:\s*\(\)\s*=>\s*\{?\s*(?:void\s+)?ui\.panes\.(copyLink|move|startRename|close)\(/g
  const bad: string[] = []
  let seen = 0
  for (const f of files) {
    const src = readFileSync(f, 'utf8')
    for (const m of src.matchAll(row)) {
      seen++
      const same = /sameAs:\s*'([^']+)'/.exec(m[0])?.[1] ?? /a\.id === 'close' \? \{ sameAs: '([^']+)'/.exec(m[0])?.[1]
      if (same !== want[m[2]!]) bad.push(`${relative(root, f)}: ${m[0].slice(0, 80)}… wants sameAs: '${want[m[2]!]}'`)
    }
  }
  assert.ok(seen >= 10, `the scan finds the rows (${seen})`)
  assert.deepEqual(bad, [])
})

describe('clique do meio na guia', () => {
  test('só o botão 1 na própria guia fecha; o conteúdo e os outros botões não', async () => {
    const { middleClosesTab } = await import('../../app/renderer/pane-tab-rules.ts')
    assert.equal(middleClosesTab(1, true), true)
    assert.equal(middleClosesTab(1, false), false)
    assert.equal(middleClosesTab(0, true), false)
    assert.equal(middleClosesTab(2, true), false)
  })
  test('findTabCloseRow acha o Fechar do menu, inclusive em submenu, e ignora o desabilitado', async () => {
    const { findTabCloseRow } = await import('../../app/renderer/tab-menu-basics.ts')
    const close = { id: TAB_CLOSE_ID, label: CLOSE_LABEL }
    assert.equal(findTabCloseRow([{ label: 'Mover…' }, 'sep', close]), close)
    assert.equal(findTabCloseRow([{ label: 'Mais', children: [close] }]), close)
    assert.equal(findTabCloseRow([{ ...close, disabled: true }]), undefined)
    assert.equal(findTabCloseRow([{ label: 'Mover…' }]), undefined)
  })
})

describe('clique do meio na guia', () => {
  test('só o botão 1 na própria guia fecha; o conteúdo e os outros botões não', async () => {
    const { middleClosesTab } = await import('../../app/renderer/pane-tab-rules.ts')
    assert.equal(middleClosesTab(1, true), true)
    assert.equal(middleClosesTab(1, false), false)
    assert.equal(middleClosesTab(0, true), false)
    assert.equal(middleClosesTab(2, true), false)
  })
  test('findTabCloseRow acha o Fechar do menu, inclusive em submenu, e ignora o desabilitado', async () => {
    const { findTabCloseRow } = await import('../../app/renderer/tab-menu-basics.ts')
    const close = { id: TAB_CLOSE_ID, label: CLOSE_LABEL }
    assert.equal(findTabCloseRow([{ label: 'Mover…' }, 'sep', close]), close)
    assert.equal(findTabCloseRow([{ label: 'Mais', children: [close] }]), close)
    assert.equal(findTabCloseRow([{ ...close, disabled: true }]), undefined)
    assert.equal(findTabCloseRow([{ label: 'Mover…' }]), undefined)
  })
})
