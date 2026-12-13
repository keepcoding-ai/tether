// The channel tab's bar follows the house rule of every bar: each icon it shows is a PIN of a row of its "⋯", with a stable id,
// so the person finds every icon in the menu and may unpin any. The rows come from channelMenu (texts.ts) with their `pin`
// preset; the bar resolves them as the app's action bar does (bar-menu-rows.ts barRowsOf + barStrip), its own rows (the
// pinned ones) before the tab menu.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { barRowsOf, barStrip } from '../../app/renderer/bar-menu-rows.ts'
import type { ContextMenuEntry, ContextMenuItem } from '../../app/renderer/ext-api.ts'
import type { ChannelSummary, MemberInfo } from '../../extensions/channels/daemon/requests.ts'
import type { MembersAnswer } from '../../extensions/channels/renderer/view-model.ts'
import { CHANNEL_MENU_ROW_ID, channelMenu, type ChannelMenuEntry, type ChannelMenuView } from '../../extensions/channels/renderer/texts.ts'

const SURFACE = 'ext:channels:pane-bar'
const run = (): void => {}
const sum = (over: Partial<ChannelSummary> & { id: string; name: string }): ChannelSummary => ({
  title: over.name, owner: { kind: 'user' }, members: 2, seenByUser: 0, createdAt: '2026-11-23T10:00:00Z', ...over,
})
const member = (id: string): MemberInfo => ({ id, name: id, muted: false, since: '', by: 'user', alive: true, path: 'inside' }) as MemberInfo
const ans = (c: ChannelSummary, n: number): MembersAnswer => ({ channel: c, members: Array.from({ length: n }, (_, i) => member(`m${i}`)), removed: [] })

const OPEN = sum({ id: 'c1', name: 'conferencia' })
const CLOSED = sum({ id: 'c2', name: 'revisao', closed: { at: '2026-11-22T10:00:00Z', by: 'user' } as ChannelSummary['closed'] })
const DESK = sum({ id: 'desk_d1', name: 'obra', desk: 'd1', owner: { kind: 'agent', id: 'a1', name: 'Atrium' } })

/** The app's view of a tab: it can flip and reserve, it knows the search and the pinned speeches. */
const APP_VIEW: ChannelMenuView = { flip: true, findOpen: false, reserve: {} }

/** channelMenu's rows as the pane hands them (channel-pane.ts menuRows' rowOf): the stable id, the pin preset and its place. */
function rowsOf(entries: ChannelMenuEntry[]): ContextMenuEntry[] {
  return entries.flatMap((e): ContextMenuEntry[] => {
    if (e === 'sep') return ['sep']
    if ('heading' in e) return []
    return [{ id: CHANNEL_MENU_ROW_ID[e.id], icon: e.icon, label: e.label, run, ...(e.disabled ? { disabled: true } : {}), ...(e.checked !== undefined ? { checked: e.checked } : {}),
      ...(e.pin ? { pin: e.pin } : {}), ...(e.pinAt !== undefined ? { pinAt: e.pinAt } : {}), ...(e.tip ? { tip: e.tip } : {}) }]
  })
}

/** The bar's rows as channel-pane.ts builds them: its pinned rows (`barRows`), then the tab menu (the channel's rows and Espiar). */
function barRows(entries: ChannelMenuEntry[]): ContextMenuEntry[] {
  const rows = rowsOf(entries)
  const own = rows.filter((r): r is ContextMenuItem => r !== 'sep' && r.pin !== undefined)
  const peek: ContextMenuItem = { id: 'tab.peek', icon: 'eye', label: 'Espiar', pin: 'icon', run }
  return barRowsOf({ entries: () => own, tabRows: () => [...rows, 'sep', peek] })
}

const itemIds = (rows: readonly ContextMenuEntry[]): Set<string> => {
  const out = new Set<string>()
  const walk = (list: readonly ContextMenuEntry[]): void => { for (const r of list) if (r !== 'sep') { if (r.id) out.add(r.id); if (Array.isArray(r.children)) walk(r.children as ContextMenuEntry[]) } }
  walk(rows)
  return out
}

const CASES: Array<{ name: string; entries: ChannelMenuEntry[]; pins: string[] }> = [
  { name: 'open, with members', entries: channelMenu(OPEN, ans(OPEN, 2), APP_VIEW), pins: ['channels.reserve', 'channels.join', 'channels.members', 'channels.to-end', 'channels.find', 'tab.peek'] },
  { name: 'open, with pinned speeches', entries: channelMenu(OPEN, ans(OPEN, 2), { ...APP_VIEW, pins: 3 }), pins: ['channels.pins', 'channels.reserve', 'channels.join', 'channels.members', 'channels.to-end', 'channels.find', 'tab.peek'] },
  { name: 'open, nobody in it', entries: channelMenu(OPEN, ans(OPEN, 0), APP_VIEW), pins: ['channels.reserve', 'channels.join', 'channels.members', 'channels.to-end', 'channels.find', 'tab.peek'] },
  { name: 'closed', entries: channelMenu(CLOSED, ans(CLOSED, 1), { ...APP_VIEW, reserve: { why: 'closed' } }), pins: ['channels.reserve', 'channels.reopen', 'channels.members', 'channels.to-end', 'channels.find', 'tab.peek'] },
  { name: 'a desk\'s channel', entries: channelMenu(DESK, ans(DESK, 1), APP_VIEW), pins: ['channels.reserve', 'channels.join', 'channels.members', 'channels.to-end', 'channels.find', 'tab.peek'] },
  { name: 'a desk\'s closed channel (no join, no reopen)', entries: channelMenu({ ...DESK, closed: CLOSED.closed }, ans({ ...DESK, closed: CLOSED.closed }, 0), APP_VIEW), pins: ['channels.reserve', 'channels.members', 'channels.to-end', 'channels.find', 'tab.peek'] },
]

for (const c of CASES) {
  test(`${c.name}: every icon of the bar is an item of the "⋯" with the same id, in the bar's fixed order`, () => {
    const rows = barRows(c.entries)
    const strip = barStrip(rows, { version: 1 }, SURFACE).strip
    const menu = itemIds(rows)
    for (const p of strip) assert.ok(menu.has(p.id), `the pin ${p.id} has its row in the "⋯"`)
    assert.deepEqual(strip.map(p => p.id), c.pins)
    assert.ok(strip.some(p => p.id === 'channels.members'), 'Membros is pinned by default')
  })

  test(`${c.name}: each pinned row can be unpinned (the person's pins without it: not drawn)`, () => {
    const rows = barRows(c.entries)
    const preset = barStrip(rows, { version: 1 }, SURFACE).strip.map(p => p.id)
    for (const id of preset) {
      const kept = preset.filter(x => x !== id)
      const written = { version: 1 as const, menus: { [SURFACE]: { pins: kept.map(x => ({ id: x })), unpinned: [id] } } }
      const strip = barStrip(rows, written, SURFACE).strip.map(p => p.id)
      assert.ok(!strip.includes(id), `${id} unpinned is not drawn`)
      assert.deepEqual(strip.sort(), [...kept].sort())
    }
  })
}

test('the accent: "Chamar agente…" (or "Reabrir canal") is the bar\'s highlight; the lock is disabled with its cause as the tip', () => {
  const open = barStrip(barRows(channelMenu(OPEN, ans(OPEN, 2), APP_VIEW)), { version: 1 }, SURFACE).strip
  const join = open.find(p => p.id === 'channels.join')!
  assert.deepEqual([join.mode, join.text], ['primary', true])
  const closed = barStrip(barRows(channelMenu(CLOSED, ans(CLOSED, 1), { ...APP_VIEW, reserve: { why: 'closed' } })), { version: 1 }, SURFACE).strip
  const reopen = closed.find(p => p.id === 'channels.reopen')!
  assert.deepEqual([reopen.mode, reopen.text], ['primary', true])
  const lock = closed.find(p => p.id === 'channels.reserve')!
  assert.equal(lock.item.disabled, true)
  assert.match(lock.item.tip ?? '', /encerrado/)
})

test('the search row is checked while the search is open; the pinned speeches\' row says how many', () => {
  const rows = rowsOf(channelMenu(OPEN, ans(OPEN, 2), { ...APP_VIEW, findOpen: true, pins: 2 })) as ContextMenuItem[]
  assert.equal(rows.find(r => r.id === 'channels.find')!.checked, true)
  assert.match(rows.find(r => r.id === 'channels.pins')!.label, /\(2\)/)
})

test('channel-pane.ts: in the app\'s tab the bar is only the action bar; the view\'s own buttons are drawn only where there is none', () => {
  const src = readFileSync(new URL('../../extensions/channels/renderer/channel-pane.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const start = src.indexOf('    private buildBar(): void {')
  assert.ok(start >= 0, 'buildBar is where the bar is built')
  const body = src.slice(start, src.indexOf('\n    }\n', start))
  const tabBranch = body.match(/\n {6}if \(tabBar\) \{\n([\s\S]*?)\n {6}\}\n/)
  assert.ok(tabBranch, 'buildBar has the branch of the app\'s tab (`if (tabBar) { … return }`)')
  const before = body.slice(0, tabBranch.index)
  const branch = tabBranch[1]!
  const madeButton = /actionBtn\(|primaryBtn\(|el\('button'/
  assert.doesNotMatch(before, madeButton, 'no hand-made button before the tab bar is known')
  assert.doesNotMatch(branch, madeButton, 'no hand-made button next to the tab bar')
  assert.match(branch, /this\.bar\.append\(tabBar\.element\)/)
  assert.match(branch, /\breturn\b/, 'the app\'s tab stops there: the hand-made buttons are the fallback only')
})
