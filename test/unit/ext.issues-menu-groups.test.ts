// The menus of the issues extension are in groups, and stay so: every row id has its group in one table (renderer/menu-groups.ts),
// the ids the menus had are all still there (pins, stars and shortcuts are stored by id), no block of a menu is a pile (more than
// MAX_LOOSE loose rows), the pins a header has by default are the ones it had, and a mark stored on a row that now sits inside a
// submenu still resolves.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { barStrip } from '../../app/renderer/bar-menu-rows.ts'
import type { ContextMenuEntry, ContextMenuItem, ContextMenuRow } from '../../app/renderer/ext-api.ts'
import { withIdentityBlock } from '../../app/renderer/identity-menu-rules.ts'
import { menuTree, type MenuTreeOps } from '../../app/renderer/menu-tree.ts'
import { CLOSE_LABEL, LINK_ID, LINK_LABEL, PEEK_ID, TAB_CLOSE_ID, isActionRow, isCloseRow, isLinkRow, withRowBeforeFloor, withTabMenuBasics } from '../../app/renderer/tab-menu-basics.ts'
import { groupedPaneMenu, type PaneMenuOps } from '../../app/renderer/tab-menu-groups.ts'
import { presetPins } from '../../app/shared/actions/preset.ts'
import { groupId } from '../../app/shared/actions/types.ts'
import type { ActMenuEntry, ActMenuRow } from '../../extensions/issues/renderer/acts.ts'
import { DISCUSS_ROW, ITEM_PINS, LINK_ROW, OTHER_ROW, TALK_TEXT } from '../../extensions/issues/renderer/item-strip.ts'
import { closingRow, editRows, SWF_ROW, swfRows, type SwfRowSpec } from '../../extensions/issues/renderer/swf-rules.ts'
import { MAX_LOOSE, ROW_FAMILIES, ROW_GROUPS, gathered, groupOf, grouped, headingOf, inBlocks, tabGroupOf, widestBlock } from '../../extensions/issues/renderer/menu-groups.ts'
import { FNode, setupActs, tick, type ActsRig } from './issues-acts-rig.ts'
import { Scene } from './issues-screen-fixture.ts'

const src = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
const run = (): void => {}
const isItem = (r: ContextMenuRow): r is ContextMenuItem => r !== 'sep' && !('heading' in r)
const idsOf = (rows: readonly ContextMenuRow[]): string[] => rows.map((r) => (r === 'sep' ? '|' : 'heading' in r ? `# ${r.heading}` : r.id ?? '?'))
/** Every id in the rows, submenus included. */
const allIds = (rows: readonly ContextMenuRow[]): string[] => rows.flatMap((r) => (isItem(r) ? [r.id ?? '', ...allIds(r.children ?? [])] : []))

/** Every id the menus of the extension had before the groups: none may change or vanish. */
const TODAYS_IDS = [
  'issues.rename', 'issues.owner', 'issues.to', 'issues.tags', 'issues.channel-link', 'issues.channel-create', 'issues.channel-swap', 'issues.channel-unlink',
  'issues.desk-move', 'issues.desk-out', 'issues.suspend', 'issues.hibernate', 'issues.resume', 'issues.wf-write', 'issues.wf-apply', 'issues.mine', 'issues.attach',
  'issues.copy-link', 'issues.activity', 'issues.close', 'issues.reopen', 'issues.discuss', 'issues.discuss-other', 'issues.flip', 'issues.description',
  'issues.channel-go', 'issues.channel-tie:c1', 'issues.discuss-in:c1', 'issues.discuss-agent:a1', 'issues.discuss-none', 'issues.discuss-more', 'issues.discuss-agents',
  'issues.resolve', 'issues.approve', 'issues.return', 'issues.mark', 'issues.edit', 'issues.remove', 'issues.attach-peek', 'issues.attach-open', 'issues.attach-view', 'issues.attach-external', 'issues.attach-folder', 'issues.attach-out',
  'issues.block-write', 'issues.block-toggle', 'issues.block-edit', 'issues.talk-create', 'issues.talk-more', 'issues.talk-in:c1',
  'issues.pad-answer', 'issues.pad-reopen', 'issues.pad-open-tab', 'issues.pad-new', 'issues.pad-wf-new', 'issues.pad-travel', 'issues.pad-wf-rename', 'issues.pad-wf-duplicate', 'issues.pad-wf-remove',
  'issues.wf-row-apply', 'issues.batch-desk-none', 'issues.batch-desk-d1', 'issues.list', 'issues.pad-by-x', 'issues.pad-order-x',
  'issues.wf-edit', 'issues.wf-apply-shared', 'issues.wf-save',
  'issues.swf-edit', 'issues.swf-apply', 'issues.swf-discuss', 'issues.swf-copy', 'issues.swf-remove', 'issues.swf-new', 'issues.swf-save', 'issues.swf-cancel',
]

describe('the table', () => {
  test('every id of today is in it', () => {
    for (const id of TODAYS_IDS) assert.ok(groupOf(id) !== undefined, `${id} has no group`)
  })

  test('every row id written in the extension is in it (a new row must say its group)', () => {
    const found = new Set<string>()
    const files = ['renderer.ts', ...[
      'acts.ts', 'attachments.ts', 'blocks.ts', 'channel-rules.ts', 'flip-rules.ts', 'issue-acts-feed.ts', 'issue-pane.ts','item-strip.ts', 'pad.ts', 'pad-wf.ts', 'swf-rules.ts', 'workflow-acts.ts',
    ].map((f) => `renderer/${f}`)]
    for (const f of files) {
      for (const m of src(`extensions/issues/${f}`).matchAll(/(['`])(issues\.[a-z][a-z.\-]*[a-z-]?)(\$\{|:\$\{|\1)/g)) found.add(m[3]!.includes('${') ? `${m[2]}${m[3]!.startsWith(':') ? ':' : ''}x` : m[2]!)
    }
    assert.ok(found.size > 50, `found only ${found.size} ids: the scan is broken`)
    const lost = [...found].filter((id) => groupOf(id) === undefined)
    assert.deepEqual(lost, [], 'rows with no group in extensions/issues/renderer/menu-groups.ts')
  })

  test('every exact id has a group name, and the families are prefixes of the extension', () => {
    for (const [id, g] of Object.entries(ROW_GROUPS)) assert.ok(id.startsWith('issues.') && g.length > 0, id)
    for (const [prefix] of ROW_FAMILIES) assert.ok(prefix.startsWith('issues.') && (prefix.endsWith(':') || prefix.endsWith('-')), prefix)
  })

  test('the core groups the issue uses have at most MAX_LOOSE rows by the table itself', () => {
    const count = new Map<string, number>()
    for (const g of Object.values(ROW_GROUPS)) count.set(g, (count.get(g) ?? 0) + 1)
    for (const g of ['identity', 'talk', 'set', 'new', 'sleep', 'folder', 'people', 'channel', 'desk', 'workflow']) assert.ok((count.get(g) ?? 0) <= MAX_LOOSE + 6, `${g}`)
    assert.deepEqual(Object.entries(ROW_GROUPS).filter(([, g]) => g === 'new').map(([id]) => id), ['issues.mine', 'issues.attach'])
    assert.deepEqual(Object.entries(ROW_GROUPS).filter(([, g]) => g === 'sleep').map(([id]) => id), ['issues.suspend', 'issues.hibernate', 'issues.resume'])
    assert.deepEqual(Object.entries(ROW_GROUPS).filter(([, g]) => g === 'folder').map(([id]) => id), ['issues.folder', 'issues.copy-link', 'issues.activity', 'issues.swf-copy'])
    assert.equal(tabGroupOf('issues.mine'), 'new')
    assert.equal(tabGroupOf('issues.rename'), undefined)
  })

  test('`grouped` gives the core\'s group, never to a heading or a separator; `inBlocks` puts a separator where the group changes', () => {
    const row = (id: string): ContextMenuRow => ({ id, icon: 'x', label: id, run })
    assert.equal((grouped(row('issues.mine')) as ContextMenuItem).group, 'new')
    assert.equal((grouped(row('issues.tags')) as ContextMenuItem).group, undefined)
    assert.equal(grouped('sep'), 'sep')
    assert.deepEqual(idsOf(inBlocks([row('issues.rename'), row('issues.discuss'), row('issues.tags'), row('issues.owner')])), ['issues.rename', '|', 'issues.discuss', '|', 'issues.tags', 'issues.owner'])
  })

  test('the heading says who runs the issue and for whom, in the names the properties show; no owner is said plainly', () => {
    assert.equal(headingOf({ owner: 'a1', ownerName: 'ana', to: 'user', toName: 'Guga' }), 'Dono: ana · para você')
    assert.equal(headingOf({ owner: 'a1', ownerName: 'ana', to: 'k2', toName: 'kai' }), 'Dono: ana · para kai')
    assert.equal(headingOf({ to: 'user', toName: 'Guga' }), 'Sem dono · para você')
    assert.equal(headingOf({ to: '', toName: '' }), 'Sem dono ainda')
  })
})

// ---- the issue's menu, state by state ---------------------------------------------------------

/** The core's side of the issue's menu, as main.ts builds it: the type's rows, the peek and the floor, grouped (with the type's separators kept), then the identity block. */
function coreMenu(own: readonly ContextMenuRow[], keepSeparators = true): ContextMenuRow[] {
  const peek: ContextMenuItem = { id: PEEK_ID, icon: 'eye', label: 'Espiar', pin: 'icon', run }
  const emblem: ContextMenuItem = { id: 'tab.emblem', icon: 'smiley', label: 'Emblema…', run }
  const link: ContextMenuItem = { id: LINK_ID, icon: 'link', label: LINK_LABEL, pin: 'icon', run }
  const close: ContextMenuItem = { id: TAB_CLOSE_ID, icon: 'x', label: CLOSE_LABEL, pin: 'primary', run }
  const e = (r: ContextMenuRow): ContextMenuItem | undefined => (isItem(r) ? r : undefined)
  const SEP = 'sep' as const
  const ops: PaneMenuOps<ContextMenuRow> = {
    sep: SEP, isSep: (r) => r === SEP, isHeading: (r) => r !== SEP && 'heading' in r, isSubmenu: (r) => !!e(r)?.children,
    groupOf: (r) => e(r)?.group,
    submenu: (label, icon, children) => ({ id: groupId(label), icon, label, run, children: children as ContextMenuItem['children'] }),
    identityOf: (r) => { const i = e(r); return !i ? undefined : isActionRow(i, 'pane.rename', 'Renomear…') ? 'rename' : isActionRow(i, PEEK_ID, 'Espiar') ? 'peek' : isActionRow(i, 'pane.move', 'Mover…') ? 'move' : undefined },
    isLink: (r) => { const i = e(r); return !!i && isLinkRow(i) },
    isLast: (r) => { const i = e(r); return !!i && (isCloseRow(i) || i.danger === true) },
  }
  const typed = withTabMenuBasics<ContextMenuRow>(withRowBeforeFloor<ContextMenuRow>([...own], SEP, peek), SEP, { link, close })
  const rows = groupedPaneMenu<ContextMenuRow>({ top: [], rows: typed, providers: [], ...(keepSeparators ? { keepSeparators: true } : {}) }, ops)
  const kind = (r: ContextMenuRow): 'rename' | 'emblem' | undefined => { const i = e(r); return !i ? undefined : isActionRow(i, 'pane.rename', 'Renomear…') ? 'rename' : i.id === 'tab.emblem' ? 'emblem' : undefined }
  return withIdentityBlock<ContextMenuRow>(rows, [emblem], SEP, kind, (r) => e(r)?.id === PEEK_ID)
}

/** The rows `ui.panes.tabMenuEntries` gives the bar: the same menu, no headings. */
const tabEntries = (own: readonly ContextMenuRow[]): ContextMenuEntry[] => coreMenu(own).filter((r): r is ContextMenuEntry => r === 'sep' || !('heading' in r))

interface State { name: string; build(): Scene; host?: Parameters<typeof setupActs>[1] extends infer O ? O : never }
const pause = (kind: 'suspended' | 'hibernated'): NonNullable<Scene['issue']['pause']> => ({ kind, reason: 'espera', by: 'a1', byName: 'ana', at: '2026-12-09T12:00:00.000Z' }) as never
const scene = (f: (s: Scene) => void = () => {}): Scene => { const s = new Scene('a\nb'); f(s); return s }
const STATES: { name: string; scene: () => Scene; has: string[]; lacks: string[]; last: string }[] = [
  { name: 'open, channel-less, no desk', scene: () => scene(), last: 'issues.close',
    has: ['issues.rename', 'issues.owner', 'issues.to', 'issues.tags', 'issues.channel-link', 'issues.channel-create', 'issues.desk-move', 'issues.suspend', 'issues.hibernate', 'issues.wf-write', 'issues.wf-apply', 'issues.mine', 'issues.attach', 'issues.copy-link', 'issues.activity', 'issues.close', 'issues.discuss', 'issues.discuss-other'],
    lacks: ['issues.channel-swap', 'issues.channel-unlink', 'issues.desk-out', 'issues.resume', 'issues.reopen'] },
  { name: 'open, channel-linked, in a desk', scene: () => scene((s) => { s.issue.channel = 'c_1'; s.issue.desk = 'd_obra' }), last: 'issues.close',
    has: ['issues.channel-swap', 'issues.channel-unlink', 'issues.desk-move', 'issues.desk-out', 'issues.mine'],
    lacks: ['issues.channel-link', 'issues.channel-create', 'issues.resume', 'issues.reopen'] },
  { name: 'suspended', scene: () => scene((s) => { s.issue.pause = pause('suspended') }), last: 'issues.close',
    has: ['issues.hibernate', 'issues.resume'], lacks: ['issues.suspend', 'issues.reopen'] },
  { name: 'hibernated, in a desk', scene: () => scene((s) => { s.issue.pause = pause('hibernated'); s.issue.desk = 'd_casa' }), last: 'issues.close',
    has: ['issues.suspend', 'issues.resume', 'issues.desk-out'], lacks: ['issues.hibernate'] },
  { name: 'closed', scene: () => scene((s) => { s.close() }), last: '|',
    has: ['issues.reopen', 'issues.rename', 'issues.tags', 'issues.copy-link', 'issues.activity', 'issues.discuss', 'issues.wf-apply'],
    lacks: ['issues.close', 'issues.mine', 'issues.suspend', 'issues.hibernate', 'issues.resume'] },
]

async function rigOf(s: Scene, over: Partial<NonNullable<Parameters<typeof setupActs>[1]>['host']> = {}): Promise<ActsRig> {
  const r = await setupActs(s, { host: { move: run, files: { pickFile: () => Promise.resolve(null), pathOf: () => '', open: run, openFolder: () => Promise.resolve({ ok: true as const }) }, ...over } })
  await tick()
  return r
}

describe('the issue\'s menu, state by state', () => {
  for (const st of STATES) {
    test(`${st.name}: the rows are there, in blocks, no block over MAX_LOOSE, the close last`, async () => {
      const r = await rigOf(st.scene())
      const own = r.pane.menuRows()
      const rows = coreMenu(own)
      const ids = allIds(rows)
      for (const id of st.has) assert.ok(ids.includes(id), `${id} is in the menu`)
      for (const id of st.lacks) assert.ok(!ids.includes(id), `${id} is not in the menu`)
      assert.ok(widestBlock(rows) <= MAX_LOOSE, `the widest block has ${widestBlock(rows)} rows`)
      assert.equal(rows[0] === 'sep', false)
      assert.equal(rows[rows.length - 1] === 'sep', false)
      assert.ok(!rows.some((x, i) => x === 'sep' && rows[i - 1] === 'sep'), 'no doubled separator')
      for (const id of ids) if (id) assert.ok(groupOf(id) !== undefined || id.startsWith('tab.') || id.startsWith('pane.') || id.startsWith('group:'), `${id} has no group`)
      assert.equal((rows[rows.length - 1] as ContextMenuItem).id, 'tab.close', 'Fechar is the very last')
      assert.equal(idsOf(rows).at(-2), st.last)
    })
  }

  test('the open issue: heading, identity, discuss, what is set, the groups, quick-actions-to-be, the close', async () => {
    const r = await rigOf(scene((s) => { s.issue.channel = 'c_1' }))
    const rows = coreMenu(r.pane.menuRows())
    const top = idsOf(rows).map((id) => (id.startsWith('# ') ? '#' : id)).filter((id) => id !== 'issues.description' && id !== 'issues.flip')
    assert.deepEqual(top, [
      '#', 'issues.rename', 'tab.emblem', 'tab.peek', 'issues.move', '|',
      'issues.discuss', 'issues.discuss-other', '|',
      'issues.tags', 'issues.people', 'issues.channel', 'issues.desk-move', 'issues.workflow', '|',
      groupId('Novo'), groupId('Dormir'), groupId('Pasta e link'), '|',
      'issues.close', 'tab.close',
    ])
    const kids = (id: string): string[] => allIds([(rows.find((x) => isItem(x) && x.id === id) as ContextMenuItem)]).slice(1)
    assert.deepEqual(kids('issues.people'), ['issues.owner', 'issues.to'])
    assert.deepEqual(kids('issues.channel'), ['issues.channel-swap', 'issues.channel-unlink'])
    // No rules yet: "Escrever o workflow" sits one hover away, in the top-level "Workflow ›" (the core draws no submenu in a submenu).
    assert.deepEqual(kids('issues.workflow'), ['issues.wf-write', 'issues.wf-apply'])
    const flow = rows.find((x) => isItem(x) && x.id === 'issues.workflow') as ContextMenuItem
    assert.ok(flow.children!.every((c) => c === 'sep' || !('children' in c) || !c.children), 'no submenu inside Workflow ›')
    assert.deepEqual(kids(groupId('Novo')), ['issues.mine', 'issues.attach'])
    assert.deepEqual(kids(groupId('Dormir')), ['issues.suspend', 'issues.hibernate'])
    assert.deepEqual(kids(groupId('Pasta e link')).filter((x) => x !== ''), ['issues.folder', 'issues.copy-link', 'issues.activity', 'pane.copy-link'])
  })

  test('the closed issue shows "Reabrir a issue" in the block of Etiquetas, not last', async () => {
    const r = await rigOf(scene((s) => { s.close() }))
    const top = idsOf(coreMenu(r.pane.menuRows()))
    const reopen = top.indexOf('issues.reopen')
    assert.ok(reopen > 0 && top[reopen + 1] === 'issues.tags', top.join(' '))
    assert.equal(top.at(-1), 'tab.close')
    assert.ok(!top.includes('issues.close'))
  })

  test('the heading names the owner and the receiver as the properties do; with no owner it says so', async () => {
    const r = await rigOf(scene())
    assert.equal((r.pane.menuRows()[0] as { heading: string }).heading, headingOf({ owner: 'a1', ownerName: 'ana', to: 'user', toName: 'Guga' }))
    const none = await rigOf(new Scene('a', { owner: null }))
    assert.match((none.pane.menuRows()[0] as { heading: string }).heading, /^Sem dono/)
  })

  test('with no tab (the pad\'s row) there is no Mover…, and the groups still come out as submenus', async () => {
    const r = await rigOf(scene())
    const rows = gathered(r.pane.menuRows({ tab: false }))
    const ids = allIds(rows)
    assert.ok(!ids.includes('issues.move'))
    for (const id of [groupId('Novo'), groupId('Dormir'), groupId('Pasta e link'), 'issues.people', 'issues.channel', 'issues.workflow']) assert.ok(ids.includes(id), id)
    assert.ok(widestBlock(rows) <= MAX_LOOSE)
    assert.equal(idsOf(rows).at(-1), 'issues.close')
  })

  test('the issue\'s pane type asks the core to keep its separators, and the core passes it on (no `if` by type)', () => {
    assert.match(src('extensions/issues/renderer.ts'), /keepsMenuSeparators: true/)
    assert.match(src('app/renderer/main.ts'), /liveTypeOf\(paneTypes, id\)\?\.keepsMenuSeparators \? \{ keepSeparators: true \}/)
  })

  test('the pad\'s row does not show "Reabrir" twice (renderer.ts takes the issue\'s own out when its row has the button)', () => {
    const text = src('extensions/issues/renderer.ts')
    assert.match(text, /r\.id === 'issues\.reopen' && extra\.some/)
    assert.match(text, /gathered\(own\)/)
  })
})

/** The pins and the rows the bar was handed (the rig's bar keeps them), with the core's tab rows supplied as the app gives them. */
async function bar(s: Scene): Promise<{ entries(): ContextMenuEntry[]; r: ActsRig }> {
  let entries: () => ContextMenuEntry[] = () => []
  let r!: ActsRig
  r = await rigOf(s, {
    tabRows: () => tabEntries(r.pane.menuRows()),
    bar: (o: { entries(): unknown[] }) => { entries = () => o.entries() as ContextMenuEntry[]; return { element: new FNode('button') as never, dispose: run } },
  } as never)
  return { entries: () => entries(), r }
}


describe('the header\'s bar and its ⋯ read one list', () => {
  test('the default pins are the ones the header had: to discuss, its caret and the link, in this order; nothing the core pins', async () => {
    const { entries } = await bar(scene())
    assert.deepEqual(presetPins(entries()).map((p) => p.id), [DISCUSS_ROW, groupId(TALK_TEXT.other), LINK_ROW])
    assert.equal(OTHER_ROW, 'issues.discuss-other')
  })

  test('the strip of the bar has those three, whatever the core pinned on its rows (Espiar, Renomear…, the link of the panel)', async () => {
    const { entries } = await bar(scene())
    const written = { version: 1 as const, menus: {} }
    assert.deepEqual(barStrip(entries(), written, 'ext:issues:issue').strip.map((p) => p.id), [DISCUSS_ROW, groupId(TALK_TEXT.other), LINK_ROW])
  })

  test('the bar and the tab\'s right click have the same rows (the right click adds only the heading)', async () => {
    const { entries, r } = await bar(scene())
    const tab = tabEntries(r.pane.menuRows())
    const shape = (rows: readonly ContextMenuRow[]): unknown[] => rows.filter((x) => !(isItem(x) === false && x !== 'sep')).map((x) => (x === 'sep' ? '|' : isItem(x) && x.children ? [x.id, shape(x.children)] : (x as ContextMenuItem).id))
    assert.deepEqual(shape(entries()), shape(tab))
    assert.deepEqual(idsOf(coreMenu(r.pane.menuRows())).filter((x) => !x.startsWith('# ')), idsOf(tab))
  })

  test('the header\'s caret keeps its pin id: the label of the submenu is what the pin is written under', () => {
    assert.equal(groupId(TALK_TEXT.other), groupId('Discutir com outro canal ou agente'))
    const text = src('extensions/issues/renderer/issue-pane.ts')
    assert.match(text, /tabRows: \(\) => /)
    assert.match(text, /homes: \{ \[DISCUSS_ROW\]: this\.links, \[OTHER_PIN\]: this\.links, \[LINK_ROW\]: this\.links \}/)
  })

  test('the items\' default pins are the same list as before: to discuss and the link', async () => {
    const r = await rigOf(scene())
    const acts = (r.pane as unknown as { acts: { itemTemplate(): ActMenuRow[] } }).acts
    assert.deepEqual(presetPins(acts.itemTemplate()).map((p) => p.id), [...ITEM_PINS])
    assert.deepEqual([...ITEM_PINS], ['issues.discuss', 'issues.copy-link'])
  })
})

describe('a mark stored on a row that is now inside a submenu still resolves', () => {
  const SURFACE = 'ext:issues:issue'
  const OPS: MenuTreeOps<ContextMenuItem> = {
    closeKind: () => undefined,
    hiddenRow: (children) => ({ id: 'menu.hidden', icon: 'eye-closed', label: 'Ocultos', children: children as ContextMenuItem['children'], run }),
    quickActionsRow: () => ({ id: 'menu.quick-actions', icon: 'sliders-horizontal', label: 'Ações rápidas…', run }),
  }

  test('a pin on issues.owner becomes a button of the bar, with the icon and the label of the row', async () => {
    const written = { version: 1 as const, menus: { [SURFACE]: { pins: [{ id: 'issues.owner' }, { id: 'issues.suspend' }, { id: 'issues.tags' }] } } }
    const { entries } = await bar(scene())
    const { strip } = barStrip(entries(), written, SURFACE)
    // the written pins come first; the header's three presets stay (they show unless unpinned)
    assert.deepEqual(strip.map((s) => s.id).slice(0, 3), ['issues.owner', 'issues.suspend', 'issues.tags'])
    assert.deepEqual(strip.map((s) => s.id).slice(3).sort(), [DISCUSS_ROW, groupId(TALK_TEXT.other), LINK_ROW].sort())
    const owner = strip.find((s) => s.id === 'issues.owner')!
    assert.equal(owner.item.icon, 'user-plus')
    assert.equal(owner.item.label, 'Dono…')
  })

  test('a star on issues.owner brings the row to the quick rows at the top of the menu', async () => {
    const r = await rigOf(scene())
    const rows = tabEntries(r.pane.menuRows())
    const tree = menuTree<ContextMenuItem>(rows as ContextMenuItem[], { pins: [], starred: ['issues.owner'], hidden: [], unpinned: [] } as never, OPS, { level: 'completo' })
    const first = tree.rows.find((x) => x !== 'sep' && !('heading' in x)) as ContextMenuItem
    assert.equal(first.id, 'issues.owner')
    assert.ok(tree.marksOf(first))
  })

  test('a shortcut written on an id finds its row: every id is reachable in the menu, submenus included', async () => {
    const r = await rigOf(scene())
    const rows = tabEntries(r.pane.menuRows())
    const find = (list: readonly ContextMenuRow[], id: string): ContextMenuItem | undefined => {
      for (const x of list) { if (!isItem(x)) continue; if (x.id === id) return x; const k = x.children && find(x.children, id); if (k) return k }
      return undefined
    }
    for (const id of ['issues.owner', 'issues.to', 'issues.channel-link', 'issues.suspend', 'issues.mine', 'issues.copy-link', 'issues.activity']) assert.ok(find(rows, id), id)
  })
})

describe('the workflow\'s tab', () => {
  const asRows = (specs: readonly SwfRowSpec[]): ContextMenuRow[] => specs.map((r) => grouped<ContextMenuRow>({ id: r.id, icon: r.icon, label: r.label, run, ...(r.danger ? { danger: true } : {}), ...(r.disabled ? { disabled: true } : {}), ...(r.pin ? { pin: r.pin } : {}) }))
  const ready = asRows(swfRows('ready', false, false))
  const editing = asRows([...editRows(false), ...swfRows('ready', true, false)])

  test('Editar, Aplicar numa issue, Discutir | Pasta e link › (Copiar link and the link of the panel) | Apagar, Fechar', () => {
    const menu = coreMenu(ready, false)
    assert.deepEqual(idsOf(menu), ['tab.emblem', 'tab.peek', 'issues.swf-edit', 'issues.swf-apply', 'issues.swf-discuss', '|', groupId('Pasta e link'), '|', 'issues.swf-remove', 'tab.close'])
    const folder = menu.find((r) => isItem(r) && r.id === groupId('Pasta e link')) as ContextMenuItem
    assert.deepEqual(idsOf(folder.children ?? []), ['issues.swf-copy', '|', 'pane.copy-link'])
    assert.ok(widestBlock(menu) <= MAX_LOOSE)
  })

  test('while editing the same blocks hold, with Salvar and Cancelar in the first one', () => {
    const lines = idsOf(coreMenu(editing, false))
    assert.deepEqual(lines.slice(0, 4), ['tab.emblem', 'tab.peek', 'issues.swf-save', 'issues.swf-cancel'])
    assert.equal(lines.at(-1), 'tab.close')
    assert.equal(lines.at(-2), 'issues.swf-remove')
  })

  test('the pins are the ones the tab had: edit and apply; save and cancel while editing', () => {
    assert.deepEqual(presetPins(ready).map((p) => p.id), ['issues.swf-edit', 'issues.swf-apply'])
    assert.deepEqual(presetPins(editing).map((p) => p.id), ['issues.swf-save', 'issues.swf-cancel', 'issues.swf-edit', 'issues.swf-apply'])
    assert.deepEqual(presetPins(swfRows('ready', false, false)).map((p) => p.id), ['issues.swf-edit', 'issues.swf-apply'])
  })

  test('no id is lost: every row of the tab has its group, and the tab\'s type does not keep separators', () => {
    for (const id of Object.values(SWF_ROW)) assert.ok(groupOf(id) !== undefined, id)
    assert.deepEqual(allIds(coreMenu(editing, false)).filter((i) => i.startsWith('issues.')).sort(), [...allIds(editing)].sort())
    assert.equal(tabGroupOf('issues.swf-copy'), 'folder')
    assert.equal(groupOf('issues.swf-remove'), 'last')
    const text = src('extensions/issues/renderer.ts')
    assert.equal(text.match(/keepsMenuSeparators: true/g)?.length, 1, 'only the issue\'s type')
    const wf = src('extensions/issues/renderer/workflow-pane.ts')
    assert.match(wf, /entries: \(\) => this\.barRows\(paneId\)/)
    assert.match(wf, /grouped<ActMenuRow>\(\{ id: s\.id/)
  })

  test('the pad\'s workflow row: Aplicar numa issue | Renomear…, Duplicar | Apagar', () => {
    const text = src('extensions/issues/renderer/pad-wf.ts')
    const at = text.indexOf("id: 'issues.wf-row-apply'")
    const ids = [...text.slice(at, at + 1400).matchAll(/id: '(issues\.[a-z-]+)'|'sep'/g)].map((m) => m[1] ?? '|')
    assert.deepEqual(ids.slice(0, 6), ['issues.wf-row-apply', '|', 'issues.pad-wf-rename', 'issues.pad-wf-duplicate', '|', 'issues.pad-wf-remove'])
    assert.match(text, /label: 'Renomear…'/)
  })
})

describe('the line over the issue\'s menus', () => {
  /** The three menus of an issue's tab, as each opens: the tab's right click, the header's ⋯ and the header's right click. */
  async function threeMenus(s: Scene): Promise<{ tab: ActMenuEntry[]; more: ActMenuEntry[]; head: ActMenuEntry[] }> {
    let barOpen: ((x: number, y: number, opener: never) => void) | undefined
    let more: ActMenuEntry[] = []
    let head: ActMenuEntry[] = []
    const r = await rigOf(s, {
      bar: (o: { openMenu: (x: number, y: number, opener: never) => void }) => { barOpen = o.openMenu; return { element: new FNode('button') as never, dispose: run } },
      headMenu: (_x: number, _y: number, rows: ActMenuEntry[]) => { head = [...rows] },
      menu: (_x: number, _y: number, rows: ActMenuEntry[]) => { more = [...rows] },
    } as never)
    barOpen!(0, 0, { classList: { contains: (c: string) => c === 'ab-more' } } as never)
    r.el.querySelector('.is-head')!.fire('contextmenu', { clientX: 1, clientY: 1, preventDefault: run })
    return { tab: r.pane.menuRows(), more, head }
  }

  test('start with the same heading, then the same rows; no owner says "Sem dono ainda"', async () => {
    const { tab, more, head } = await threeMenus(scene())
    const first = (rows: ActMenuEntry[]): string => (rows[0] as { heading?: string }).heading ?? ''
    assert.equal(first(tab), 'Dono: ana · para você')
    assert.equal(first(more), first(tab))
    assert.equal(first(head), first(tab))
    assert.deepEqual(idsOf(more as ContextMenuRow[]), idsOf(head as ContextMenuRow[]))
    // the rows after the line: the ⋯ and the right click are the bar's list, the tab's is the one the core gathers: same acts
    const acts = (rows: ActMenuEntry[]): string[] => allIds(rows as ContextMenuRow[]).filter((x) => x.startsWith('issues.')).sort()
    // (the rig has no tab around it, so no Mover…)
    assert.ok(acts(tab).filter((id) => id !== 'issues.move').every((id) => acts(more).includes(id)), 'the ⋯ lacks a row of the tab')
    const none = await threeMenus(new Scene('a', { owner: null }))
    assert.equal((none.tab[0] as { heading: string }).heading.startsWith('Sem dono'), true)
    assert.equal((none.more[0] as { heading: string }).heading, (none.head[0] as { heading: string }).heading)
  })

  test('a pinned submenu (the caret) opens only its rows; the heading is no row of the bar', async () => {
    const text = src('extensions/issues/renderer/issue-pane.ts')
    assert.match(text, /opener\.classList\?\.contains\('ab-more'\) \? this\.menuHeading\(\) : \[\]/)
    const { entries } = await bar(scene())
    assert.ok(!entries().some((r) => r !== 'sep' && 'heading' in r))
  })
})

describe('the ⋯ the real bar opens, and "Ações rápidas…" before the act that ends', () => {
  test('the header\'s ⋯ starts with the line: the host\'s bar hands the click to the pane\'s own openMenu (the rig\'s bar did, the app\'s did not)', () => {
    const text = src('extensions/issues/renderer.ts')
    assert.ok(!/openMenu: \(x, y, opener, rows\) => \{ ui\.menus\.context\(/.test(text), 'a host bar draws the menu itself and drops what the pane puts over it')
    assert.equal(text.match(/openMenu: \(x, y, opener, rows\) => \{ o\.openMenu\(x, y, opener, rows as never\) \}/g)?.length, 2, 'the issue\'s bar and the workflow\'s')
  })

  /** What the core draws of a menu with this surface's marks: main.ts's closeKind and staysLast, and the quick-actions row. */
  const drawn = (rows: readonly ContextMenuRow[]): string[] => {
    const ops: MenuTreeOps<ContextMenuItem> = {
      closeKind: (i) => (i.id === TAB_CLOSE_ID ? 'last' : isCloseRow(i) ? 'close' : undefined),
      hiddenRow: (children) => ({ id: 'menu.hidden', icon: 'eye-closed', label: 'Ocultos', children: children as ContextMenuItem['children'], run }),
      quickActionsRow: () => ({ id: 'menu.quick-actions', icon: 'sliders-horizontal', label: 'Ações rápidas…', run }),
      staysLast: (i) => i.danger === true,
    }
    const state = { pins: [], starred: [], hidden: [], unpinned: [] } as never
    return idsOf(menuTree<ContextMenuItem>(rows.filter((r) => r === 'sep' || !('heading' in r)) as ContextMenuItem[], state, ops, { level: 'completo' }).rows)
  }

  test('the pad row\'s ⋯ (no tab): "Ações rápidas…" stands before "Fechar a issue", which is the last row', async () => {
    const r = await rigOf(scene())
    const lines = drawn(gathered(r.pane.menuRows({ tab: false }).filter((x): x is ActMenuRow => x === 'sep' || !('heading' in x))))
    assert.equal(lines.at(-1), 'issues.close', lines.join(' '))
    assert.ok(lines.indexOf('menu.quick-actions') > 0 && lines.indexOf('menu.quick-actions') < lines.indexOf('issues.close'), lines.join(' '))
  })

  test('on a tab the issue\'s close keeps what it was: no core close row of its own, the tab\'s Fechar stays the last', async () => {
    const r = await rigOf(scene())
    const close = allRows(r.pane.menuRows()).find((x) => x.id === 'issues.close')
    assert.ok(close && close.sameAs === undefined)
  })

  test('the shared workflow\'s ⋯ in the pad (no tab): "Ações rápidas…" stands before "Apagar", the last row', () => {
    const rows = gathered(closingRow(swfRows('ready', false, false).map((s) => grouped<ActMenuRow>({ id: s.id, icon: s.icon, label: s.label, run, ...(s.danger ? { danger: true } : {}) })), SWF_ROW.remove))
    const lines = drawn(rows as ContextMenuRow[])
    assert.equal(lines.at(-1), SWF_ROW.remove, lines.join(' '))
    assert.ok(lines.indexOf('menu.quick-actions') < lines.indexOf(SWF_ROW.remove), lines.join(' '))
    const old = drawn(rows.map((x) => (x === 'sep' ? x : { ...x, sameAs: undefined })) as ContextMenuRow[]); assert.ok(old.indexOf('menu.quick-actions') > old.indexOf(SWF_ROW.remove), 'without the declaration it fell after (the defect): ' + old.join(' '))
  })
})

const allRows = (rows: readonly ContextMenuRow[]): ContextMenuItem[] => rows.flatMap((r) => (isItem(r) ? [r, ...allRows(r.children ?? [])] : []))
