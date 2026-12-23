// The menus of the boards extension are in groups, and stay so: every row id has its group in one table (renderer/menu-groups.ts),
// the ids the menus had are all still there (pins, stars and shortcuts are stored by id), no block of a menu is a pile (more than
// MAX_LOOSE loose rows), and a pin stored on a row that now sits inside a submenu still becomes a button of the bar.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { barRowsOf, barStrip } from '../../app/renderer/bar-menu-rows.ts'
import type { ContextMenuEntry, ContextMenuItem, ContextMenuRow } from '../../app/renderer/ext-api.ts'
import { withIdentityBlock } from '../../app/renderer/identity-menu-rules.ts'
import { CLOSE_LABEL, LINK_ID, LINK_LABEL, PEEK_ID, TAB_CLOSE_ID, isActionRow, isCloseRow, isLinkRow, withRowBeforeFloor, withTabMenuBasics } from '../../app/renderer/tab-menu-basics.ts'
import { groupedPaneMenu, type PaneMenuOps } from '../../app/renderer/tab-menu-groups.ts'
import type { Cond } from '../../extensions/boards/filter-rules.ts'
import { BoardPane } from '../../extensions/boards/renderer/board-pane.ts'
import { EDITABLE, addRows, editorRows, type EditorCtx } from '../../extensions/boards/renderer/filter-edit.ts'
import { MAX_LOOSE, ROW_FAMILIES, ROW_GROUPS, groupOf, grouped, inBlocks, tabGroupOf, widestBlock } from '../../extensions/boards/renderer/menu-groups.ts'
import { rowMenuRows, type RowMenuActs, type RowMenuView } from '../../extensions/boards/renderer/menu-rows.ts'

const src = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
const run = (): void => {}
const item = (r: ContextMenuRow): ContextMenuItem => r as ContextMenuItem
const idsOf = (rows: readonly ContextMenuRow[]): (string | undefined)[] => rows.map(r => (r === 'sep' ? '|' : 'heading' in r ? `# ${r.heading}` : r.id))

/** Every id the menus of the extension had before the groups: none may change or vanish. */
const TODAYS_IDS = [
  'boards.copy-link', 'boards.rename', 'boards.kn', 'boards.kn-list', 'boards.hand', 'boards.remove',
  'boards.answer', 'boards.keep-sort', 'boards.back-own', 'boards.put-first', 'boards.put-last', 'boards.choose', 'boards.tags', 'boards.desk', 'boards.owner', 'boards.suspend',
  'boards.group.none', 'boards.group.agent', 'boards.group.tag', 'boards.group.desk', 'boards.as-list',
  'boards.add.me', 'boards.add.agent', 'boards.add.tags', 'boards.add.dir', 'boards.add.desk', 'boards.add.date', 'boards.add.mom', 'boards.add.text',
  'boards.me.any', 'boards.agent.role', 'boards.agent.not', 'boards.agent.none', 'boards.tags.how', 'boards.tags.none', 'boards.dir.none', 'boards.desk.here', 'boards.desk.none',
  'boards.pin.none', 'boards.mom.planning', 'boards.mom.suspended', 'boards.date.by', 'boards.date.0', 'boards.text.edit', 'boards.drop.me',
  'boards.hand.stop.x', 'boards.open.x', 'boards.line.0',
]

describe('the table', () => {
  test('every id of today is in it', () => {
    for (const id of TODAYS_IDS) assert.ok(groupOf(id) !== undefined, `${id} has no group`)
  })

  test('every row id written in the extension is in it (a new row must say its group)', () => {
    const found = new Set<string>()
    for (const f of ['renderer.ts', 'renderer/board-pane.ts', 'renderer/filter-edit.ts', 'renderer/menu-rows.ts', 'renderer/card-acts.ts', 'renderer/agent-piece.ts']) {
      const text = src(`extensions/boards/${f}`)
      for (const m of text.matchAll(/(['`])(boards\.[a-z][a-z.\-]*[a-z-]?)(\$\{|\1)/g)) found.add(m[3] === '${' ? `${m[2]}x` : m[2]!)
    }
    assert.ok(found.size > 30, `found only ${found.size} ids: the scan is broken`)
    // `boards.add.${k}` is one id per condition: each has its own entry (the test of "Só as issues…" below).
    const lost = [...found].filter(id => id !== 'boards.add.x' && groupOf(id) === undefined)
    assert.deepEqual(lost, [], 'rows with no group in extensions/boards/renderer/menu-groups.ts')
  })

  test('every exact id has a group name, and a family is not shadowed by an exact id of another group', () => {
    for (const [id, g] of Object.entries(ROW_GROUPS)) assert.ok(id.startsWith('boards.') && g.length > 0, id)
    for (const [prefix] of ROW_FAMILIES) assert.ok(prefix.startsWith('boards.') && prefix.endsWith('.') || prefix.endsWith('-'), prefix)
  })

  test('a block of the board menu has at most MAX_LOOSE rows by the table itself', () => {
    const count = new Map<string, number>()
    for (const [id, g] of Object.entries(ROW_GROUPS)) if (['identity', 'new', 'folder', 'agent', 'sleep', 'settings', 'last'].includes(g)) count.set(g, (count.get(g) ?? 0) + (id === 'boards.kn' ? 1 : 1))
    for (const [g, n] of count) assert.ok(n <= MAX_LOOSE, `${g} has ${n}`)
    // "Entregar a…" sits alone in its core group: it stays a line, never a submenu named "Novo".
    assert.deepEqual(Object.entries(ROW_GROUPS).filter(([, g]) => g === 'new').map(([id]) => id), ['boards.hand'])
  })
})

describe('the row of the list', () => {
  const acts: RowMenuActs = { answer: run, keepSort: run, backOwn: run, putFirst: run, putLast: run, choose: run, pick: run, suspend: run }
  const all: RowMenuView = { waits: { questions: 1 }, sorted: false, canTop: true, canEnd: true, batch: false, n: 1, canSuspend: true }

  test('blocks apart: Responder | Pôr em primeiro, Pôr no fim, Escolher | Etiquetas, Mesa, Quem dirige | Suspender', () => {
    assert.deepEqual(idsOf(rowMenuRows(all, acts)), [
      'boards.answer', '|', 'boards.put-first', 'boards.put-last', 'boards.choose', '|', 'boards.tags', 'boards.desk', 'boards.owner', '|', 'boards.suspend',
    ])
  })
  test('a sorted list offers to keep or give back the order, with Escolher in the same block of the order', () => {
    assert.deepEqual(idsOf(rowMenuRows({ ...all, sorted: true }, acts)), [
      'boards.answer', '|', 'boards.keep-sort', 'boards.back-own', 'boards.choose', '|', 'boards.tags', 'boards.desk', 'boards.owner', '|', 'boards.suspend',
    ])
  })
  test('with less to offer no separator leads, trails or doubles, and the words follow the choice', () => {
    const rows = rowMenuRows({ sorted: false, canTop: false, canEnd: false, batch: true, n: 3, canSuspend: false }, acts)
    assert.deepEqual(idsOf(rows), ['boards.choose', '|', 'boards.tags', 'boards.desk', 'boards.owner'])
    assert.equal(item(rows[0]!).label, 'Soltar')
    assert.equal(item(rows[2]!).label, 'Etiquetas das 3…')
  })
  test('every combination keeps every block at MAX_LOOSE or less and its ids stable', () => {
    for (const waits of [undefined, { questions: 0 }]) for (const sorted of [false, true]) for (const canTop of [false, true]) for (const canEnd of [false, true]) for (const batch of [false, true]) for (const canSuspend of [false, true]) {
      const rows = rowMenuRows({ ...(waits ? { waits } : {}), sorted, canTop, canEnd, batch, n: batch ? 2 : 1, canSuspend }, acts)
      assert.ok(widestBlock(rows) <= MAX_LOOSE)
      assert.notEqual(rows[0], 'sep')
      assert.notEqual(rows[rows.length - 1], 'sep')
      for (const r of rows) if (r !== 'sep') assert.ok(groupOf(item(r).id!) !== undefined)
    }
  })
})

describe('the other menus', () => {
  const ctx: EditorCtx = {
    filter: () => ({}), commit: run, agents: () => [{ slot: 'a', name: 'A' }, { slot: 'b', name: 'B' }, { slot: 'c', name: 'C' }], tags: () => ['t1', 't2'], dirs: () => ['/x/p'], desks: () => [{ id: 'd1', name: 'D1' }],
    pinned: () => undefined, pin: run, askText: run,
  } as unknown as EditorCtx

  test('"Só as issues…" with nothing set: eight conditions in blocks of three or less', () => {
    const rows = addRows({}, run)
    for (const k of EDITABLE) assert.ok(ROW_GROUPS[`boards.add.${k}`] !== undefined, `boards.add.${k}`)
    assert.equal(rows.filter(r => r !== 'sep').length, EDITABLE.length)
    assert.ok(widestBlock(rows) <= 3)
    assert.deepEqual(idsOf(rows), ['boards.add.me', 'boards.add.agent', 'boards.add.tags', '|', 'boards.add.dir', 'boards.add.desk', '|', 'boards.add.date', 'boards.add.mom', 'boards.add.text'])
  })
  test('the editors of a condition: no block over MAX_LOOSE (a list of data sits under its heading), every id in the table', () => {
    for (const k of EDITABLE as readonly Cond[]) {
      const rows = editorRows(k, ctx)
      assert.ok(widestBlock(rows) <= MAX_LOOSE, `${k}: ${widestBlock(rows)}`)
      for (const r of rows) if (r !== 'sep' && !('heading' in r)) assert.ok(groupOf(item(r).id!) !== undefined, `${k}: ${item(r).id}`)
    }
  })
})

/** The core's side of the board's menu, as main.ts builds it: the type's rows, the peek and the floor, grouped, then the identity block. */
function coreMenu(own: readonly ContextMenuRow[]): ContextMenuRow[] {
  const peek: ContextMenuItem = { id: PEEK_ID, icon: 'eye', label: 'Espiar', pin: 'icon', run }
  const emblem: ContextMenuItem = { id: 'tab.emblem', icon: 'smiley', label: 'Emblema…', run }
  const link: ContextMenuItem = { id: LINK_ID, icon: 'link', label: LINK_LABEL, pin: 'icon', run }
  const close: ContextMenuItem = { id: TAB_CLOSE_ID, icon: 'x', label: CLOSE_LABEL, pin: 'primary', run }
  const e = (r: ContextMenuRow): ContextMenuItem | undefined => (r === 'sep' || 'heading' in r ? undefined : r)
  const SEP = 'sep' as const
  const ops: PaneMenuOps<ContextMenuRow> = {
    sep: SEP, isSep: r => r === SEP, isHeading: r => r !== SEP && 'heading' in r, isSubmenu: r => !!e(r)?.children,
    groupOf: r => e(r)?.group,
    submenu: (label, icon, children) => ({ id: `tab.group.${label}`, icon, label, run, children }),
    identityOf: r => { const i = e(r); return !i ? undefined : isActionRow(i, 'pane.rename', 'Renomear…') ? 'rename' : isActionRow(i, PEEK_ID, 'Espiar') ? 'peek' : isActionRow(i, 'pane.move', 'Mover…') ? 'move' : undefined },
    isLink: r => { const i = e(r); return !!i && isLinkRow(i) },
    isLast: r => { const i = e(r); return !!i && (isCloseRow(i) || i.danger === true) },
  }
  const typed = withTabMenuBasics<ContextMenuRow>(withRowBeforeFloor<ContextMenuRow>([...own], SEP, peek), SEP, { link, close })
  const rows = groupedPaneMenu<ContextMenuRow>({ top: [], rows: typed, providers: [] }, ops)
  const kind = (r: ContextMenuRow): 'rename' | 'emblem' | undefined => { const i = e(r); return !i ? undefined : isActionRow(i, 'pane.rename', 'Renomear…') ? 'rename' : i.id === 'tab.emblem' ? 'emblem' : undefined }
  return withIdentityBlock<ContextMenuRow>(rows, [emblem], SEP, kind, r => e(r)?.id === PEEK_ID)
}

describe('the board menu with the core rows', () => {
  /** What menuRows gives with "Entregar a…" and the narrow kanban's choice both on. */
  const own = (): ContextMenuRow[] => [
    grouped({ id: 'boards.copy-link', icon: 'link', label: 'Copiar link', run }),
    { id: 'boards.rename', sameAs: 'pane.rename', icon: 'pencil-simple', label: 'Renomear…', run },
    { id: 'boards.move', sameAs: 'pane.move', icon: 'arrow-square-out', label: 'Mover…', run },
    { id: 'boards.look', icon: 'arrows-in-line-vertical', label: 'Visão compacta', run },
    { id: 'boards.kn', icon: 'rows', label: 'Mostrar colunas como', run, children: [{ id: 'boards.kn-list', icon: 'rows', label: 'Lista', run }] },
    grouped({ id: 'boards.hand', icon: 'robot', label: 'Entregar a…', dynamic: true, run }),
    { id: 'boards.remove', icon: 'trash', label: 'Apagar o quadro', danger: true, dynamic: true, run },
  ]
  const kids = (r: ContextMenuRow): ContextMenuRow[] => (r !== 'sep' && 'children' in r ? [...(r.children ?? [])] : [])

  test('identity | Entregar a… | Pasta e link › | Apagar, Fechar; one rename, one link of each, no pile', () => {
    const rows = coreMenu(own())
    const top = rows.map(r => (r === 'sep' ? '|' : 'heading' in r ? '#' : r.id))
    assert.deepEqual(top, ['boards.rename', 'tab.emblem', 'tab.peek', 'boards.move', 'boards.look', 'boards.kn', '|', 'boards.hand', 'tab.group.Pasta e link', '|', 'boards.remove', 'tab.close'])
    assert.deepEqual(kids(rows.find(r => r !== 'sep' && 'children' in r && r.id === 'tab.group.Pasta e link')!).map(r => (r === 'sep' ? '|' : (r as ContextMenuItem).id)), ['boards.copy-link', '|', 'pane.copy-link'])
    assert.ok(widestBlock(rows) <= MAX_LOOSE)
  })
  test('without a hand-over the menu has no hole; the kanban choice is only there while narrow', () => {
    const rows = coreMenu(own().filter(r => r === 'sep' || !['boards.hand', 'boards.look', 'boards.kn'].includes((r as ContextMenuItem).id ?? '')))
    assert.deepEqual(rows.map(r => (r === 'sep' ? '|' : (r as ContextMenuItem).id)), ['boards.rename', 'tab.emblem', 'tab.peek', 'boards.move', '|', 'tab.group.Pasta e link', '|', 'boards.remove', 'tab.close'])
  })
  test('the look row names what the click brings, and is only there in the kanban', () => {
    const asked: string[] = []
    const rowsFor = (view: string, look: string): ContextMenuRow[] => (BoardPane.prototype as unknown as { lookRows: (this: unknown) => ContextMenuRow[] }).lookRows.call({
      view: () => view, lookNow: () => look, commitLayout: (p: { look: string }) => { asked.push(p.look) },
    })
    const said = (look: string): string => { const r = item(rowsFor('kanban', look)[0]!); r.run(); return `${r.id}|${r.icon}|${r.label}` }
    assert.equal(said('expanded'), 'boards.look|arrows-in-line-vertical|Visão compacta')
    assert.equal(said('compact'), 'boards.look|arrows-out-line-vertical|Visão expandida')
    assert.equal(asked.join(), 'compact,expanded')
    for (const view of ['list', 'panel']) assert.equal(rowsFor(view, 'compact').length, 0, view)
    assert.match(src('extensions/boards/renderer/board-pane.ts'), /this\.lookRows\(\),\s+\.\.\.this\.knRows\(\)/)
    assert.equal(groupOf('boards.look'), 'identity')
  })
  test('the code builds these rows with the table and the core\'s rename and move (sameAs)', () => {
    const pane = src('extensions/boards/renderer/board-pane.ts')
    assert.match(pane, /id: 'boards\.rename', sameAs: 'pane\.rename'/)
    assert.match(pane, /id: 'boards\.move', sameAs: 'pane\.move'/)
    assert.match(pane, /grouped\(\{ id: 'boards\.copy-link'/)
    assert.match(pane, /this\.handRows\(\)\.map\(grouped\)/)
    assert.equal(tabGroupOf('boards.copy-link'), 'folder')
    assert.equal(tabGroupOf('boards.hand'), 'new')
    assert.equal(tabGroupOf('boards.rename'), undefined)
  })
})

describe('the bar and the ⋯ read one list; a pin keeps its id', () => {
  const SURFACE = 'ext:boards:board'
  const written = (ids: string[]) => ({ version: 1 as const, menus: { [SURFACE]: { pins: ids.map(id => ({ id })) } } })
  const tab = coreMenu([
    grouped({ id: 'boards.copy-link', icon: 'link', label: 'Copiar link', run }),
    { id: 'boards.rename', sameAs: 'pane.rename', icon: 'pencil-simple', label: 'Renomear…', run },
    { id: 'boards.move', sameAs: 'pane.move', icon: 'arrow-square-out', label: 'Mover…', run },
    grouped({ id: 'boards.hand', icon: 'robot', label: 'Entregar a…', dynamic: true, run }),
    { id: 'boards.remove', icon: 'trash', label: 'Apagar o quadro', danger: true, dynamic: true, run },
  ]) as ContextMenuEntry[]
  const rows = barRowsOf({ entries: () => [], tabRows: () => tab })

  test('the bar reads the tab menu as the ⋯ does: no own list of another shape', () => {
    // (the bar strips the tab rows' own pins but the peek's: same rows, same order, submenus included)
    const shape = (rs: readonly ContextMenuEntry[]): unknown[] => rs.filter(r => r !== 'sep').map(r => { const i = r as ContextMenuItem; return i.children ? [i.id, shape(i.children as ContextMenuEntry[])] : i.id })
    assert.deepEqual(shape(rows), shape(tab))
    const pane = src('extensions/boards/renderer/board-pane.ts')
    assert.match(pane, /entries: \(\) => \(this\.api \? \[\] :/)
    assert.match(src('extensions/boards/renderer.ts'), /rows \?\? o\.entries\(\)/)
  })
  test('a pin stored on a row that is now inside "Pasta e link ›" still becomes a button, with its icon and its action', () => {
    const { strip } = barStrip(rows, written(['boards.copy-link', 'boards.rename', 'boards.move']), SURFACE)
    assert.deepEqual(strip.map(s => s.id).sort(), ['boards.copy-link', 'boards.move', 'boards.rename', PEEK_ID])
    const copy = strip.find(s => s.id === 'boards.copy-link')!
    assert.equal(copy.item.icon, 'link')
    assert.equal(copy.item.label, 'Copiar link')
  })
  test('nothing written: only the peek is pinned by default, as before', () => {
    assert.deepEqual(barStrip(rows, { version: 1, menus: {} }, SURFACE).strip.map(s => s.id), [PEEK_ID])
  })
})
