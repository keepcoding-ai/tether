// Every row of the core's tab menus has a stable id, the menus never repeat one, and the core tells its rows apart by id.
//   A. the rows main.ts builds for an agent/terminal tab and for the empty tab each declare an `id` (read with TypeScript's
//      parser: main.ts needs a DOM and can not be loaded here), and no id names two rows of the same menu;
//   B. the group submenus of the agent tab's menu are 'group:<Label>';
//   C. an extension's row keeps its id, and gets a derived one ('<ext>.<slug>') when it has none, warned about once;
//   D. tab-menu-basics finds the link and the close by id, and by label only for a row without an id of its own.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { groupId } from '../../app/shared/actions/types.ts'
import type { ContextMenuItem, ContextMenuRow } from '../../app/renderer/ext-api.ts'
import { DERIVED_ID, derivedRowId, dynamicRowId, hasDerivedId, slugOfLabel, withExtRowIds } from '../../app/renderer/menu-row-ids.ts'
import { GROUP_SUBMENUS, groupedTabMenu, type TabMenuOps } from '../../app/renderer/tab-menu-groups.ts'
import { LINK_ID, LINK_LABEL, TAB_CLOSE_ID, isActionRow, isCloseRow, isLinkRow, withRowBeforeFloor, withTabMenuBasics } from '../../app/renderer/tab-menu-basics.ts'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const MAIN = ts.createSourceFile('main.ts', readFileSync(resolve(ROOT, 'app/renderer/main.ts'), 'utf8'), ts.ScriptTarget.Latest, true)

/** The constants of main.ts and of the modules it takes the ids from. */
const CONSTANTS: Record<string, string> = { LINK_ID, TAB_CLOSE_ID, PEEK_ID: 'tab.peek' }

function fn(name: string): ts.FunctionDeclaration {
  let found: ts.FunctionDeclaration | undefined
  MAIN.forEachChild(n => { if (ts.isFunctionDeclaration(n) && n.name?.text === name) found = n })
  assert.ok(found, `main.ts has no function ${name}`)
  return found
}

/** The values an id expression can take: a literal, a constant, both arms of a `?:`, a template's fixed prefix + '*'. */
function idValues(e: ts.Expression): string[] {
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return [e.text]
  if (ts.isIdentifier(e)) { const v = CONSTANTS[e.text]; assert.ok(v, `unknown id constant ${e.text}`); return [v] }
  if (ts.isConditionalExpression(e)) return [...idValues(e.whenTrue), ...idValues(e.whenFalse)]
  if (ts.isTemplateExpression(e)) return [`${e.head.text}*`]
  if (ts.isParenthesizedExpression(e)) return idValues(e.expression)
  assert.fail(`an id that is not a literal: ${e.getText(MAIN)}`)
}

/** The menu rows (object literals with a `label` and a `run`) written inside `node`, with the ids each can take. */
function rowsIn(node: ts.Node): { text: string; ids: string[] | undefined }[] {
  const out: { text: string; ids: string[] | undefined }[] = []
  const visit = (n: ts.Node): void => {
    if (ts.isObjectLiteralExpression(n)) {
      const prop = (name: string) => n.properties.find(p => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === name) as ts.PropertyAssignment | undefined
      if (prop('label') && (prop('run') || n.properties.some(p => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === 'run'))) {
        const id = prop('id')
        out.push({ text: n.getText(MAIN).slice(0, 80), ids: id ? idValues(id.initializer) : undefined })
      }
    }
    n.forEachChild(visit)
  }
  visit(node)
  return out
}

/** One row per producer: a helper that answers one row (in any of its branches) counts once. */
function menuIds(rowFns: string[], helperFns: string[]): { missing: string[]; ids: string[][] } {
  const rows = rowFns.flatMap(f => rowsIn(fn(f)))
  const helpers = helperFns.map(f => rowsIn(fn(f)))
  const missing = [...rows, ...helpers.flat()].filter(r => !r.ids).map(r => r.text)
  const ids = [...rows.map(r => r.ids ?? []), ...helpers.map(h => [...new Set(h.flatMap(r => r.ids ?? []))])]
  return { missing, ids }
}

/** Ids that two different rows can take. */
function repeated(ids: string[][]): string[] {
  const seen = new Map<string, number>()
  ids.forEach((values, row) => {
    for (const v of new Set(values)) seen.set(v, seen.has(v) && seen.get(v) !== row ? -1 : row)
  })
  return [...seen].filter(([, n]) => n === -1).map(([v]) => v)
}

describe('A. the core\'s tab menus: every row has an id, none repeated', () => {
  test('agent and terminal tab (slotMenuRows and its helpers)', () => {
    const { missing, ids } = menuIds(['slotMenuRows'], ['restartMenuEntry', 'suspendMenuEntry', 'noSuspendMenuEntry', 'hibernateMenuEntry', 'unreadMenuEntry'])
    assert.deepEqual(missing, [])
    assert.ok(ids.length >= 18, `rows found: ${ids.length}`)
    assert.deepEqual(repeated(ids), [])
    assert.ok(ids.flat().includes('pane.close') && ids.flat().includes('pane.copy-link') && ids.flat().includes('tab.peek'))
  })
  test('a toggle row keeps one id in both states, so its mark survives the turn', () => {
    assert.deepEqual(menuIds([], ['noSuspendMenuEntry']).ids, [['pane.no-suspend']])
    assert.deepEqual(menuIds([], ['unreadMenuEntry']).ids, [['pane.mark-unread']])
  })
  test('empty tab (emptyMenuEntries)', () => {
    const { missing, ids } = menuIds(['emptyMenuEntries'], [])
    assert.deepEqual(missing, [])
    assert.equal(ids.length, 5)
    assert.deepEqual(repeated(ids), [])
    assert.ok(ids.flat().includes(TAB_CLOSE_ID))
  })
  test('the floor a pane type\'s menu gets (typeMenuEntries): peek, link, close', () => {
    const { missing, ids } = menuIds(['typeMenuEntries'], [])
    assert.deepEqual(missing, [])
    assert.deepEqual(ids.flat().sort(), [LINK_ID, TAB_CLOSE_ID, 'tab.peek'].sort())
  })
  test('desk, pad, link and border menus', () => {
    for (const f of ['deskMenuEntries', 'padCoreItems', 'linkMenuEntries', 'onEdge']) {
      const { missing, ids } = menuIds([f], [])
      assert.deepEqual(missing, [], f)
      assert.ok(ids.length > 0, f)
    }
  })
  test('the extensions\' rows go through the id derivation', () => {
    assert.match(fn('fromExtMenu').getText(MAIN), /withExtRowIds\(/)
  })
})

describe('B. the group submenus', () => {
  type Row = { id?: string; label: string; group?: 'agent' | 'new' | 'sleep' | 'folder' | 'settings'; children?: Row[] } | 'sep'
  const ops: TabMenuOps<Row> = {
    sep: 'sep',
    isSep: e => e === 'sep',
    isHeading: () => false,
    isSubmenu: e => e !== 'sep' && !!e.children,
    groupOf: e => (e === 'sep' ? undefined : e.group),
    // The same submenu main.ts's TAB_MENU_OPS builds.
    submenu: (label, _icon, children) => ({ id: groupId(label), label, children }),
  }
  const r = (id: string): Row => ({ id, label: id })
  test('each group with more than one row is a submenu "group:<Label>", and no id repeats in the tree', () => {
    const menu = groupedTabMenu<Row>({
      top: [],
      identity: [r('pane.rename'), r('tab.peek'), r('pane.move')],
      core: { new: [r('pane.new'), r('frame.new')], sleep: [r('pane.suspend'), r('pane.hibernate')], folder: [r(LINK_ID), r('pane.copy-folder')], settings: [r('pane.switch-profile'), r('pane.details')] },
      providers: [{ name: 'Canais', rows: [{ id: 'channels.a', label: 'A' }, { id: 'channels.b', label: 'B' }] }],
      close: [r('pane.close')],
    }, ops)
    const subs = menu.filter((e): e is Exclude<Row, 'sep'> => e !== 'sep' && !!e.children).map(e => e.id)
    assert.deepEqual(subs, ['group:Novo', 'group:Dormir', 'group:Pasta e link', 'group:Ajustes', 'group:Canais'])
    assert.equal(groupId(GROUP_SUBMENUS.settings.label), 'group:Ajustes')
    const all = menu.flatMap(e => (e === 'sep' ? [] : [e, ...(e.children ?? [])])).filter(e => e !== 'sep').map(e => (e as { id?: string }).id)
    assert.ok(all.every(Boolean))
    assert.equal(new Set(all).size, all.length)
  })
})

describe('C. an extension\'s rows', () => {
  const item = (label: string, id?: string): ContextMenuItem => ({ ...(id ? { id } : {}), icon: 'x', label, run: () => {} })
  test('the slug: lowercase, no accents, hyphens', () => {
    assert.equal(slugOfLabel('Copiar link do painel'), 'copiar-link-do-painel')
    assert.equal(slugOfLabel('Revelar no Explorador…'), 'revelar-no-explorador')
    assert.equal(slugOfLabel('Ação: mover à direita'), 'acao-mover-a-direita')
    assert.equal(derivedRowId('note', 'Fechar nota'), 'note.fechar-nota')
  })
  test('an id is kept; a missing one is derived, marked, and warned about once per id', () => {
    const warnings: string[] = []
    const warn = (m: string): void => { warnings.push(m) }
    const rows: ContextMenuRow[] = [item('Recarregar', 'browser.reload'), 'sep', { heading: 'Mais' }, item('Abrir à direita'), { ...item('Mais'), children: [item('Sub ação')] }]
    const out = withExtRowIds(rows, 'ext-a', warn)
    const ids = out.map(r => (r === 'sep' || 'heading' in r ? r : r.id))
    assert.deepEqual(ids, ['browser.reload', 'sep', { heading: 'Mais' }, 'ext-a.abrir-a-direita', 'ext-a.mais'])
    assert.equal(out[0], rows[0], 'a row with an id is passed as is')
    assert.equal(((out[4] as ContextMenuItem).children![0] as ContextMenuItem).id, 'ext-a.sub-acao')
    assert.ok(hasDerivedId(out[3] as object) && !hasDerivedId(out[0] as object))
    assert.ok(hasDerivedId({ ...(out[3] as object) }), 'the mark survives a spread (the core copies rows so)')
    assert.equal(warnings.length, 3)
    withExtRowIds(rows, 'ext-a', warn)
    assert.equal(warnings.length, 3, 'opening the menu again warns no more')
    assert.equal(typeof DERIVED_ID, 'symbol')
  })
})

describe('D. tab-menu-basics finds rows by id', () => {
  type E = { id?: string; label: string } | 'sep'
  const SEP: E = 'sep'
  const basics = { link: { id: LINK_ID, label: LINK_LABEL }, close: { id: TAB_CLOSE_ID, label: 'Fechar' } }
  test('a core row with an id is matched by id, whatever its label', () => {
    assert.ok(isCloseRow({ id: 'pane.close', label: 'Encerrar' }))
    assert.ok(isLinkRow({ id: LINK_ID, label: 'Link' }))
    assert.ok(!isCloseRow({ id: 'desk.close', label: 'Fechar mesa…' }), 'an id of its own: the label is not read')
    assert.ok(!isActionRow({ id: 'pad.toggle', label: 'Fechar Explorador' }, TAB_CLOSE_ID, 'Fechar'))
  })
  test('a row without an id, or with a derived one, falls back to the label', () => {
    assert.ok(isCloseRow({ label: 'Fechar guia' }))
    const [derived] = withExtRowIds([{ icon: 'x', label: 'Fechar guia', run: () => {} }], 'browser', () => {})
    assert.ok(isCloseRow(derived as { label: string }))
    const [derivedLink] = withExtRowIds([{ icon: 'link', label: LINK_LABEL, run: () => {} }], 'browser', () => {})
    assert.ok(isLinkRow(derivedLink as { label: string }))
  })
  test('the floor counts rows with core ids and does not add them twice', () => {
    const menu: E[] = [{ id: 'pane.move', label: 'Mover…' }, SEP, { id: 'pane.close', label: 'Fechar painel…' }]
    const out = withTabMenuBasics(menu, SEP, basics)
    assert.deepEqual(out.map(e => (e === 'sep' ? '—' : e.id)), ['pane.move', '—', 'pane.close', '—', LINK_ID])
    const peeked = withRowBeforeFloor(menu, SEP, { id: 'tab.peek', label: 'Espiar' })
    assert.deepEqual(peeked.map(e => (e === 'sep' ? '—' : e.id)), ['pane.move', 'tab.peek', '—', 'pane.close'])
  })
})
describe('E. the rows of a list of live objects', () => {
  test('the id is <action>:<object id>', () => {
    assert.equal(dynamicRowId('tab.wake', 'p1'), 'tab.wake:p1')
  })
  test('main.ts: the hidden and sleeping tabs, the sleeping desks and the "+N" desks each get one, marked dynamic', () => {
    const found: { action: string; dynamic: boolean }[] = []
    const visit = (n: ts.Node): void => {
      if (ts.isObjectLiteralExpression(n)) {
        const prop = (name: string) => n.properties.find(p => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === name) as ts.PropertyAssignment | undefined
        const id = prop('id')?.initializer
        if (id && ts.isCallExpression(id) && id.expression.getText(MAIN) === 'dynamicRowId') {
          const first = id.arguments[0]
          found.push({ action: first && ts.isStringLiteral(first) ? first.text : '?', dynamic: prop('dynamic')?.initializer.kind === ts.SyntaxKind.TrueKeyword })
        }
      }
      n.forEachChild(visit)
    }
    visit(MAIN)
    assert.deepEqual(found.map(f => f.action).sort(), ['desk.go', 'desk.wake', 'tab.go', 'tab.wake', 'tab.wake'])
    assert.ok(found.every(f => f.dynamic), 'every such row is dynamic')
  })
})
