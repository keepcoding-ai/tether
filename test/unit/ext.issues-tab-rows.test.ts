// The "Guia ›" submenu of an issue's row in the pad (renderer/tab-rows.ts): what the tab can do, minus what the menu has below it.
// Rule of exclusion: nothing of the tab becomes unreachable, a row another extension adds included. Compares ids only.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { ContextMenuEntry, ContextMenuItem, ContextMenuRow } from '../../app/renderer/ext-api.ts'
import { withIdentityBlock } from '../../app/renderer/identity-menu-rules.ts'
import { CLOSE_LABEL, LINK_ID, LINK_LABEL, PEEK_ID, TAB_CLOSE_ID, isActionRow, isCloseRow, isLinkRow, withRowBeforeFloor, withTabMenuBasics } from '../../app/renderer/tab-menu-basics.ts'
import { groupedPaneMenu, type PaneMenuOps } from '../../app/renderer/tab-menu-groups.ts'
import { groupId } from '../../app/shared/actions/types.ts'
import { gathered, grouped } from '../../extensions/issues/renderer/menu-groups.ts'
import { tabRows } from '../../extensions/issues/renderer/tab-rows.ts'
import { setupActs, tick } from './issues-acts-rig.ts'
import { Scene } from './issues-screen-fixture.ts'

const run = (): void => {}
const SEP = 'sep' as const
const isItem = (r: ContextMenuRow): r is ContextMenuItem => r !== 'sep' && !('heading' in r)
const row = (id: string, label: string, more: Partial<ContextMenuItem> = {}): ContextMenuItem => ({ id, icon: 'dot', label, run, ...more })
const idsOf = (rows: readonly ContextMenuRow[]): string[] => rows.map((r) => (r === 'sep' ? '|' : 'heading' in r ? `# ${r.heading}` : r.id ?? '?'))
const allIds = (rows: readonly ContextMenuRow[]): string[] => rows.flatMap((r) => (isItem(r) ? [r.id ?? '', ...allIds(r.children ?? [])] : []))

/** The core's tab menu of an issue as main.ts builds it (the floor, the groups, the identity block), plus what other extensions add as loose rows. */
function coreMenu(own: readonly ContextMenuRow[], others: readonly ContextMenuItem[] = []): ContextMenuEntry[] {
  const peek = row(PEEK_ID, 'Espiar', { pin: 'icon' })
  const emblem = row('tab.emblem', 'Emblema…')
  const link = row(LINK_ID, LINK_LABEL, { pin: 'icon' })
  const close = row(TAB_CLOSE_ID, CLOSE_LABEL, { pin: 'primary' })
  const e = (r: ContextMenuRow): ContextMenuItem | undefined => (isItem(r) ? r : undefined)
  const ops: PaneMenuOps<ContextMenuRow> = {
    sep: SEP, isSep: (r) => r === SEP, isHeading: (r) => r !== SEP && 'heading' in r, isSubmenu: (r) => !!e(r)?.children,
    groupOf: (r) => e(r)?.group,
    submenu: (label, icon, children) => ({ id: groupId(label), icon, label, run, children: children as ContextMenuItem['children'] }),
    identityOf: (r) => { const i = e(r); return !i ? undefined : isActionRow(i, 'pane.rename', 'Renomear…') ? 'rename' : isActionRow(i, PEEK_ID, 'Espiar') ? 'peek' : isActionRow(i, 'pane.move', 'Mover…') ? 'move' : undefined },
    isLink: (r) => { const i = e(r); return !!i && isLinkRow(i) },
    isLast: (r) => { const i = e(r); return !!i && (isCloseRow(i) || i.danger === true) },
  }
  const typed = withTabMenuBasics<ContextMenuRow>(withRowBeforeFloor<ContextMenuRow>([...own], SEP, peek), SEP, { link, close })
  const rows = groupedPaneMenu<ContextMenuRow>({ top: [], rows: typed, providers: others.length ? [{ name: 'Outra', rows: [...others] }] : [], keepSeparators: true }, ops)
  const kind = (r: ContextMenuRow): 'rename' | 'emblem' | undefined => { const i = e(r); return !i ? undefined : isActionRow(i, 'pane.rename', 'Renomear…') ? 'rename' : i.id === 'tab.emblem' ? 'emblem' : undefined }
  return withIdentityBlock<ContextMenuRow>(rows, [emblem], SEP, kind, (r) => e(r)?.id === PEEK_ID).filter((r): r is ContextMenuEntry => r === 'sep' || !('heading' in r))
}

/** The real issue's rows (open, no channel, no desk), the pad's menu and the tab's. */
async function realMenus(others: readonly ContextMenuItem[] = []): Promise<{ tab: ContextMenuEntry[]; below: ContextMenuRow[] }> {
  const r = await setupActs(new Scene('a\nb'), { host: { move: run, files: { pickFile: () => Promise.resolve(null), pathOf: () => '', open: run, openFolder: () => Promise.resolve({ ok: true as const }) } } })
  await tick()
  const withTab = r.pane.menuRows().map((x) => grouped(x as ContextMenuRow))
  const padOwn = r.pane.menuRows({ tab: false }) as ContextMenuRow[]
  const extra: ContextMenuRow[] = [row('issues.pad-open-tab', 'Abrir em guia'), SEP]
  return { tab: coreMenu(withTab as ContextMenuRow[], others), below: [...extra, ...gathered(padOwn)] }
}

describe('the "Guia" submenu of an issue\'s row', () => {
  test('today the tab keeps Emblema, Espiar, Mover, the pane\'s link and Fechar; the issue\'s own acts are left out', async () => {
    const { tab, below } = await realMenus()
    const out = tabRows(tab, below)
    assert.deepEqual(idsOf(out), ['tab.emblem', PEEK_ID, 'issues.move', LINK_ID, '|', TAB_CLOSE_ID])
  })

  test('nothing is lost: every id of the tab\'s menu is in the submenu or in the rows below', async () => {
    const other = row('other.thing', 'Coisa de outra extensão')
    const { tab, below } = await realMenus([other])
    const out = tabRows(tab, below)
    const have = new Set([...allIds(out), ...allIds(below)])
    const submenus = new Set(allIds(tab).filter((id) => tab.some((r) => isItem(r) && r.id === id && r.children)))
    const lost = allIds(tab).filter((id) => !have.has(id) && !submenus.has(id))
    // The tab's own "Renomear…" is the issue's rename (same act): the row below stands for it.
    assert.deepEqual(lost.filter((id) => id !== 'issues.rename'), [])
    assert.ok(allIds(out).includes('other.thing'), 'a row of an unknown extension is kept')
  })
})

describe('the rule', () => {
  test('submenus of the tab are flattened into the line, and their own children are dropped', () => {
    const tab: ContextMenuRow[] = [row('x.group', 'Grupo', { children: [row('x.a', 'A'), row('x.b', 'B', { children: [row('x.deep', 'Fundo')] })] }), row('tab.close', 'Fechar')]
    assert.deepEqual(idsOf(tabRows(tab, [])), ['x.a', 'x.deep', '|', 'tab.close'])
  })

  test('a row already below is left out by id, at any depth', () => {
    const tab: ContextMenuRow[] = [row('a.one', 'Um'), row('a.two', 'Dois')]
    const below: ContextMenuRow[] = [row('x.group', 'Grupo', { children: [row('a.one', 'Um')] })]
    assert.deepEqual(idsOf(tabRows(tab, below)), ['a.two'])
  })

  test('the same core act is left out whatever the ids', () => {
    const tab: ContextMenuRow[] = [row('pane.rename', 'Renomear…'), row('issues.move', 'Mover…', { sameAs: 'pane.move' }), row('pane.copy-link', 'Copiar link do painel')]
    const below: ContextMenuRow[] = [row('issues.rename', 'Renomear…', { sameAs: 'pane.rename' }), row('pane.move', 'Mover…'), row('issues.copy-link', 'Copiar link')]
    assert.deepEqual(idsOf(tabRows(tab, below)), ['pane.copy-link'])
  })

  test('the issue\'s own close is not the tab\'s: Fechar stays', () => {
    const tab: ContextMenuRow[] = [row(TAB_CLOSE_ID, 'Fechar')]
    assert.deepEqual(idsOf(tabRows(tab, [row('issues.close', 'Fechar issue', { danger: true })])), [TAB_CLOSE_ID])
  })

  test('order: identity, peek, move, link, unknown rows, then the close after a separator; pins are dropped, the rest stays', () => {
    const tab: ContextMenuRow[] = [
      row(TAB_CLOSE_ID, 'Fechar', { pin: 'primary', danger: true }), 'sep', row('z.late', 'Tarde', { hint: 'Ctrl+Z', pinAt: 3 }),
      row(LINK_ID, LINK_LABEL, { pin: 'icon' }), row('pane.move', 'Mover…'), row(PEEK_ID, 'Espiar', { pin: 'icon' }), row('tab.emblem', 'Emblema…'), 'sep', row('y.other', 'Outra'),
    ]
    const out = tabRows(tab, [])
    assert.deepEqual(idsOf(out), ['tab.emblem', PEEK_ID, 'pane.move', LINK_ID, 'z.late', 'y.other', '|', TAB_CLOSE_ID])
    const items = out.filter(isItem)
    assert.deepEqual(items.map((r) => r.pin ?? '-'), items.map(() => '-'))
    assert.deepEqual(items.map((r) => r.pinAt ?? 0), items.map(() => 0))
    assert.equal(items.find((r) => r.id === 'z.late')?.hint, 'Ctrl+Z')
    assert.equal(items.find((r) => r.id === TAB_CLOSE_ID)?.danger, true)
  })

  test('no leading, trailing or double separators, even when only the close is left', () => {
    assert.deepEqual(idsOf(tabRows([row(TAB_CLOSE_ID, 'Fechar')], [])), [TAB_CLOSE_ID])
    assert.deepEqual(idsOf(tabRows([row('a.one', 'Um'), 'sep', 'sep', row('a.two', 'Dois'), 'sep'], [])), ['a.one', 'a.two'])
  })

  test('no tab gives no rows', () => {
    assert.deepEqual(tabRows([], [row('a.one', 'Um')]), [])
  })
})
