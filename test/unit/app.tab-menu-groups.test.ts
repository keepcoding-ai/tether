// The agent tab's menu in groups (app/renderer/tab-menu-groups.ts): the order of the root, what a group of one item or of none
// becomes, where an extension's row with no group goes.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { groupedTabMenu, type TabMenuGroup, type TabMenuOps } from '../../app/renderer/tab-menu-groups.ts'

interface Item { label: string; group?: TabMenuGroup; children?: E[] }
interface Heading { heading: string }
type E = Item | Heading | 'sep'

const ops: TabMenuOps<E> = {
  sep: 'sep',
  isSep: e => e === 'sep',
  isHeading: e => e !== 'sep' && 'heading' in e,
  isSubmenu: e => e !== 'sep' && 'children' in e && !!e.children,
  groupOf: e => (e !== 'sep' && 'label' in e ? e.group : undefined),
  submenu: (label, _icon, children) => ({ label, children }),
}
const item = (label: string, group?: TabMenuGroup): Item => ({ label, ...(group ? { group } : {}) })
const SEP: E = 'sep'
const head =(heading: string): Heading => ({ heading })

/** A menu as text: a submenu is `Label[a, b]`, a separator `—`, a heading `# text`. */
function show(rows: readonly E[]): string[] {
  return rows.map(e => e === 'sep' ? '—' : 'heading' in e ? `# ${e.heading}` : e.children ? `${e.label}[${show(e.children).join(', ')}]` : e.label)
}

const core = {
  identity: [item('Renomear…'), item('Espiar'), item('Mover…')],
  core: {
    new: [item('Novo painel…'), item('Duplicar à direita')],
    sleep: [item('Suspender guia'), item('Hibernar guia')],
    folder: [item('Copiar link do painel'), item('Copiar pasta'), item('Abrir pasta no Explorer')],
    settings: [item('Trocar perfil…'), item('Mostrar barra de status')],
  },
  close: [item('Fechar painel…')],
}

describe('groupedTabMenu', () => {
  test('the root: top rows, Agente, identity, the groups, close; blocks apart by a separator', () => {
    const out = groupedTabMenu({
      ...core,
      top: [item('Pausar X em tudo')],
      providers: [{ name: 'Regência', rows: [item('Falar com X', 'agent'), item('Ver guias de X', 'agent')] }],
    }, ops)
    assert.deepEqual(show(out), [
      'Pausar X em tudo', '—',
      'Agente[Falar com X, Ver guias de X]', '—',
      'Renomear…', 'Espiar', 'Mover…', '—',
      'Novo[Novo painel…, Duplicar à direita]', 'Dormir[Suspender guia, Hibernar guia]',
      'Pasta e link[Copiar link do painel, Copiar pasta, Abrir pasta no Explorer]', 'Ajustes[Trocar perfil…, Mostrar barra de status]', '—',
      'Fechar painel…',
    ])
  })

  test('a group with one item shows the item in the line, no submenu of one', () => {
    const out = groupedTabMenu({
      ...core,
      core: { ...core.core, sleep: [item('Hibernar guia')] },
      top: [],
      providers: [{ name: 'Regência', rows: [item('Falar com X', 'agent')] }],
    }, ops)
    const lines = show(out)
    assert.ok(lines.includes('Hibernar guia'))
    assert.ok(lines.includes('Falar com X'))
    assert.ok(!lines.some(l => l.startsWith('Dormir') || l.startsWith('Agente')))
  })

  test('a group with no item is gone, and so is the block that held only it', () => {
    const out = groupedTabMenu({ ...core, core: { new: core.core.new }, top: [], providers: [] }, ops)
    assert.deepEqual(show(out), ['Renomear…', 'Espiar', 'Mover…', '—', 'Novo[Novo painel…, Duplicar à direita]', '—', 'Fechar painel…'])
  })

  test('an extension row asking for a group joins the core rows of that group, after a separator', () => {
    const out = groupedTabMenu({ ...core, top: [], providers: [{ name: 'Mesas', rows: [item('Nova mesa para ele', 'new')] }] }, ops)
    assert.ok(show(out).includes('Novo[Novo painel…, Duplicar à direita, —, Nova mesa para ele]'))
  })

  test('a row with no group goes to a submenu named for its extension', () => {
    const out = groupedTabMenu({
      ...core, top: [],
      providers: [
        { name: 'Notas', rows: [item('Abrir nota'), item('Nova nota')] },
        { name: 'Canais', rows: [item('Entrar no canal'), item('Sair do canal')] },
      ],
    }, ops)
    const lines = show(out)
    assert.deepEqual(lines.slice(-4), ['Notas[Abrir nota, Nova nota]', 'Canais[Entrar no canal, Sair do canal]', '—', 'Fechar painel…'])
  })

  test('an extension with a single row with no group shows it in the line', () => {
    const out = groupedTabMenu({ ...core, top: [], providers: [{ name: 'Notas', rows: [item('Abrir nota')] }] }, ops)
    assert.deepEqual(show(out).slice(-3), ['Abrir nota', '—', 'Fechar painel…'])
  })

  test('a heading and a separator inside a group are rows of its submenu; those left trailing are dropped', () => {
    const out = groupedTabMenu({
      ...core, top: [],
      providers: [{ name: 'Regência', rows: [head('O que é de X'), item('Ver guias', 'agent'), SEP, item('Pausar', 'agent'), SEP, head('sobra')] }],
    }, ops)
    assert.equal(show(out)[0], 'Agente[# O que é de X, Ver guias, —, Pausar]')
  })

  test('a heading ahead of a single item does not make a submenu', () => {
    const out = groupedTabMenu({ ...core, top: [], providers: [{ name: 'Regência', rows: [head('O que é de X'), item('Ver guias', 'agent')] }] }, ops)
    assert.equal(show(out)[0], 'Ver guias')
  })

  test('a row that is a submenu already stays in the root, after the groups (the menu has one level)', () => {
    const own: Item = { label: 'Mais', children: [item('a'), item('b')] }
    const out = groupedTabMenu({ ...core, top: [], providers: [{ name: 'Notas', rows: [item('Abrir nota'), own] }] }, ops)
    const lines = show(out)
    assert.ok(lines.includes('Mais[a, b]'))
    assert.ok(lines.includes('Abrir nota'))
  })

  test('no extension at all: the core alone, a separator never leads, trails or doubles', () => {
    const out = groupedTabMenu({ ...core, top: [], providers: [] }, ops)
    const lines = show(out)
    assert.notEqual(lines[0], '—')
    assert.notEqual(lines[lines.length - 1], '—')
    assert.ok(!lines.some((l, i) => l === '—' && lines[i + 1] === '—'))
  })
})
