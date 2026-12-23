// The agent tab's menu in groups (app/renderer/tab-menu-groups.ts): the order of the root, what a group of one item or of none
// becomes, where an extension's row with no group goes.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { groupedPaneMenu, groupedTabMenu, withSubmenuBeforeLast, type PaneMenuOps, type TabMenuGroup, type TabMenuOps } from '../../app/renderer/tab-menu-groups.ts'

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

// A pane type's menu (note, channel, browser…) in the same groups: its own rows with no group stay in the root, in their order.
describe('groupedPaneMenu', () => {
  interface Row extends Item { id?: string; danger?: boolean }
  const row = (id: string, label: string, extra: Partial<Row> = {}): Row => ({ id, label, ...extra })
  const paneOps: PaneMenuOps<E> = {
    ...ops,
    identityOf: e => {
      const id = e !== 'sep' && 'label' in e ? (e as Row).id : undefined
      return id === 'pane.rename' ? 'rename' : id === 'tab.peek' ? 'peek' : id === 'pane.move' ? 'move' : undefined
    },
    isLink: e => e !== 'sep' && 'label' in e && (e as Row).id === 'pane.copy-link',
    isLast: e => e !== 'sep' && 'label' in e && ((e as Row).id === 'tab.close' || (e as Row).danger === true),
  }
  // The floor the core appends to every type's rows: the peek before it, then the link and the close.
  const floor: E[] = [row('tab.peek', 'Espiar'), SEP, row('pane.copy-link', 'Copiar link do painel'), row('tab.close', 'Fechar')]

  test('a type\'s rows with no group go under the identity rows, in their order; never loose on top nor in a submenu named for the type', () => {
    const rows: E[] = [head('Dono: X · 1 membro'), row('channels.join', 'Chamar agente…'), row('channels.mute', 'Calar agente…'), SEP,
      row('channels.move', 'Mover do canal'), row('pane.move', 'Mover…'), SEP, row('channels.close', 'Encerrar canal…', { danger: true }), SEP, ...floor]
    const out = groupedPaneMenu({ top: [], rows, providers: [] }, paneOps)
    assert.deepEqual(show(out), [
      '# Dono: X · 1 membro',
      'Espiar', 'Mover…', 'Chamar agente…', 'Calar agente…', 'Mover do canal', '—',
      'Copiar link do painel', '—',
      'Encerrar canal…', 'Fechar',
    ])
  })

  test('the identity rows come in their order (rename, peek, move) wherever the type put them', () => {
    const rows: E[] = [row('pane.move', 'Mover…'), row('x.a', 'A'), row('pane.rename', 'Renomear…'), ...floor]
    assert.deepEqual(show(groupedPaneMenu({ top: [], rows, providers: [] }, paneOps)).slice(0, 5), ['Renomear…', 'Espiar', 'Mover…', 'A', '—'])
  })

  test('a type\'s row with a group goes to that group\'s submenu; the link joins "Pasta e link" unless it asks for another group', () => {
    const rows: E[] = [item('Nova nota', 'new'), item('Novo painel…', 'new'), item('Minimapa'), item('Abrir pasta da nota', 'folder'), SEP, ...floor]
    const out = groupedPaneMenu({ top: [item('Dar para agente…')], rows, providers: [{ name: 'Regência', rows: [item('Falar com X', 'agent'), item('Ver guias de X', 'agent')] }] }, paneOps)
    assert.deepEqual(show(out), [
      'Dar para agente…', '—',
      'Agente[Falar com X, Ver guias de X]', '—',
      'Espiar', 'Minimapa', '—',
      'Novo[Nova nota, Novo painel…]', 'Pasta e link[Abrir pasta da nota, —, Copiar link do painel]', '—',
      'Fechar',
    ])
  })

  test('a group with one item shows it in the line; an empty one is gone', () => {
    const rows: E[] = [item('Minimapa'), ...floor]
    assert.deepEqual(show(groupedPaneMenu({ top: [], rows, providers: [] }, paneOps)), ['Espiar', 'Minimapa', '—', 'Copiar link do painel', '—', 'Fechar'])
  })

  test('"Agente" comes first, as in the agent tab: one item in the line at its place, the headings over it', () => {
    const rows: E[] = [head('Dono: X · 2 membros'), item('Chamar agente…', 'agent'), row('channels.to-end', 'Ir para o fim'), item('Abrir enquete…', 'new'), ...floor]
    assert.deepEqual(show(groupedPaneMenu({ top: [], rows, providers: [] }, paneOps)), [
      '# Dono: X · 2 membros', 'Chamar agente…', '—', 'Espiar', 'Ir para o fim', '—', 'Abrir enquete…', 'Copiar link do painel', '—', 'Fechar',
    ])
  })

  test('a link row that asks for a group goes there', () => {
    const link = { ...row('note.copy-link', 'Copiar link do painel'), group: 'settings' as const }
    const ops2: PaneMenuOps<E> = { ...paneOps, isLink: e => e !== 'sep' && 'label' in e && (e as Row).label === 'Copiar link do painel' }
    const out = groupedPaneMenu({ top: [], rows: [link, item('Outra', 'settings'), row('tab.close', 'Fechar')], providers: [] }, ops2)
    assert.deepEqual(show(out), ['Ajustes[Copiar link do painel, Outra]', '—', 'Fechar'])
  })

  test('a type\'s row that is a submenu already stays in the root with its rows, under the identity rows', () => {
    const own: Item = { label: 'Codificação', children: [item('UTF-8'), item('Latin-1')] }
    assert.deepEqual(show(groupedPaneMenu({ top: [], rows: [item('A'), own, ...floor], providers: [] }, paneOps)).slice(0, 3), ['Espiar', 'A', 'Codificação[UTF-8, Latin-1]'])
  })
  test('the type\'s leading headings go over the first block below them, with no separator under them and none before them', () => {
    const rows: E[] = [head('Dono: X · 0 membros'), head('encerrado'), SEP, row('channels.toEnd', 'Ir para o fim'), SEP, ...floor]
    assert.deepEqual(show(groupedPaneMenu({ top: [], rows, providers: [] }, paneOps)), ['# Dono: X · 0 membros', '# encerrado', 'Espiar', 'Ir para o fim', '—', 'Copiar link do painel', '—', 'Fechar'])
    // No row of its own: the headings go over the identity rows.
    assert.deepEqual(show(groupedPaneMenu({ top: [], rows: [head('Só título'), ...floor], providers: [] }, paneOps)), ['# Só título', 'Espiar', '—', 'Copiar link do painel', '—', 'Fechar'])
  })
})

// The pad's rows, when a pane's "⋯" is also the menu of the pad that holds it, fold into one submenu of the root.
describe('withSubmenuBeforeLast', () => {
  const isLast = (e: E): boolean => e !== 'sep' && 'label' in e && e.label.startsWith('Fechar')
  const pad: Item = { label: 'Prancheta global', children: [item('Fechar Prancheta global'), SEP, item('Mover para a barra esquerda')] }

  test('the submenu goes in a block of its own, before the close block', () => {
    const menu: E[] = [item('A'), SEP, item('Espiar'), SEP, item('Fechar')]
    assert.deepEqual(show(withSubmenuBeforeLast(menu, pad, 'sep', isLast)), ['A', '—', 'Espiar', '—', 'Prancheta global[Fechar Prancheta global, —, Mover para a barra esquerda]', '—', 'Fechar'])
  })

  test('the agent tab\'s grouped menu keeps every row where it was, the pad block added before its close', () => {
    const slot = groupedTabMenu({ ...core, top: [], providers: [] }, ops)
    const out = withSubmenuBeforeLast(slot, pad, 'sep', isLast)
    assert.deepEqual(show(out), [...show(slot).slice(0, -1), show([pad])[0], '—', 'Fechar painel…'])
  })

  test('a menu with no close block gets the submenu at its end', () => {
    assert.deepEqual(show(withSubmenuBeforeLast([item('A')], pad, 'sep', isLast)), ['A', '—', show([pad])[0]!])
  })
})

describe('groupedPaneMenu with keepSeparators (PaneType.keepsMenuSeparators)', () => {
  interface Row extends Item { id?: string; danger?: boolean }
  const row = (id: string, label: string, extra: Partial<Row> = {}): Row => ({ id, label, ...extra })
  const paneOps: PaneMenuOps<E> = {
    ...ops,
    identityOf: e => {
      const id = e !== 'sep' && 'label' in e ? (e as Row).id : undefined
      return id === 'pane.rename' ? 'rename' : id === 'tab.peek' ? 'peek' : id === 'pane.move' ? 'move' : undefined
    },
    isLink: e => e !== 'sep' && 'label' in e && (e as Row).id === 'pane.copy-link',
    isLast: e => e !== 'sep' && 'label' in e && ((e as Row).id === 'tab.close' || (e as Row).danger === true),
  }
  const floor: E[] = [row('tab.peek', 'Espiar'), SEP, row('pane.copy-link', 'Copiar link do painel'), row('tab.close', 'Fechar')]
  const own = (...parts: E[]): E[] => [row('pane.rename', 'Renomear…'), row('pane.move', 'Mover…'), ...parts, ...floor]
  const withFlag = (rows: E[]): string[] => show(groupedPaneMenu({ top: [], rows, providers: [], keepSeparators: true }, paneOps))
  const without = (rows: E[]): string[] => show(groupedPaneMenu({ top: [], rows, providers: [] }, paneOps))

  test('without the flag the rows with no group are one block, the separators between them gone (as before)', () => {
    const rows = own(SEP, item('Discutir'), SEP, item('Etiquetas da issue…'), item('Pessoas'))
    assert.deepEqual(without(rows), ['Renomear…', 'Espiar', 'Mover…', 'Discutir', 'Etiquetas da issue…', 'Pessoas', '—', 'Copiar link do painel', '—', 'Fechar'])
    // the flag says "false" the same: nothing changes
    assert.deepEqual(show(groupedPaneMenu({ top: [], rows, providers: [], keepSeparators: false }, paneOps)), without(rows))
  })

  test('with the flag the separators stay: blocks under the identity, the groups and the close after them, in the same order', () => {
    const rows = own(SEP, item('Discutir'), SEP, item('Etiquetas da issue…'), item('Pessoas'), SEP, item('Nova tarefa', 'new'), item('Anexar', 'new'), row('x.close', 'Fechar a issue', { danger: true }))
    assert.deepEqual(withFlag(rows), [
      'Renomear…', 'Espiar', 'Mover…', '—', 'Discutir', '—', 'Etiquetas da issue…', 'Pessoas', '—',
      'Novo[Nova tarefa, Anexar]', 'Copiar link do painel', '—', 'Fechar a issue', 'Fechar',
    ])
  })

  test('no separator leads, trails or doubles, also when state empties a whole block', () => {
    // The type wrote a separator around each block unconditionally; a state left the middle block empty.
    const rows = own(SEP, item('Discutir'), SEP, SEP, SEP, item('Pessoas'), SEP)
    const lines = withFlag(rows)
    assert.deepEqual(lines.slice(0, 7), ['Renomear…', 'Espiar', 'Mover…', '—', 'Discutir', '—', 'Pessoas'])
    for (const l of [withFlag(own(SEP, SEP)), withFlag(own()), lines]) {
      assert.notEqual(l[0], '—')
      assert.notEqual(l[l.length - 1], '—')
      assert.ok(!l.some((x, i) => x === '—' && l[i - 1] === '—'))
    }
    // No identity row at all and a block that opens with a separator: it does not lead.
    const bare = withFlag([SEP, item('A'), SEP, item('B'), ...floor])
    assert.equal(bare[0], 'Espiar')
    assert.notEqual(bare[bare.length - 1], '—')
  })

  test('the close row stays the very last, with the type\'s danger row before it', () => {
    const lines = withFlag(own(SEP, item('A'), SEP, item('B'), row('x.close', 'Fechar a issue', { danger: true })))
    assert.deepEqual(lines.slice(-2), ['Fechar a issue', 'Fechar'])
    assert.equal(lines[lines.length - 1], 'Fechar')
  })
})
