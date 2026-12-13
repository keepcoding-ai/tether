// What the members' box brings back from the old members' column (pure rules): the member's menu on a row of the box (the core
// picker's `rowMenu`, opened by "⋯", Shift+F10 and the menu key), the "não ouve" warning beside the count of members (what the
// narrow strip said) and the agents with no desk under "Sem mesa".
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isRowMenuKey, leavingRows } from '../../app/renderer/door/picker-rules.ts'
import type { ContextMenuRow } from '../../app/renderer/ext-api.ts'
import { agentBoxItem, agentsPage, membersArgs, noDeskRow, type BoxAgent } from '../../extensions/channels/renderer/members-box.ts'
import { membersPage, pageArgsOf } from '../../extensions/channels/daemon/members-page.ts'
import { MEMBER_MENU_ROW_ID, memberItem, memberMenu } from '../../extensions/channels/renderer/texts.ts'
import { foldAria, foldOf, hearWarn, type MembersAnswer } from '../../extensions/channels/renderer/view-model.ts'
import type { ChannelSummary, MemberInfo } from '../../extensions/channels/daemon/requests.ts'

const summary = (extra: Partial<ChannelSummary> = {}): ChannelSummary => ({
  id: 'c1', name: 'obra', title: 'Obra', owner: { kind: 'agent', id: 'a1', name: 'Atrium' }, members: 3, seenByUser: 0, createdAt: '2026-12-12T10:00:00.000Z', ...extra,
})
const member = (id: string, name: string, extra: Partial<MemberInfo> = {}): MemberInfo =>
  ({ id, name, muted: false, since: '2026-12-12T10:00:00.000Z', by: 'user', alive: true, path: 'inside', ...extra })

test('item 1: a member\'s row in the box opens the member\'s menu, with the same stable ids, by "⋯", Shift+F10 and the menu key', () => {
  const ids = (m: Parameters<typeof memberMenu>[0]): string[] => memberMenu(m).flatMap(e => (e === 'sep' || 'heading' in e ? [] : [MEMBER_MENU_ROW_ID[e.id]]))
  // A member with a pane, in a channel that can be given, in the app (it can deafen).
  assert.deepEqual(ids({ name: 'conferente', owner: false, muted: false, fromDesk: false, canDeafen: true, give: true }),
    ['channels.go-tab', 'channels.peek-tab', 'channels.identity', 'channels.talk', 'channels.give-member', 'channels.mute', 'channels.deafen', 'channels.remove'])
  // Muted and deafened: the toggles keep their ids ("Devolver a voz", "Devolver a audição").
  const back = memberMenu({ name: 'conferente', owner: false, muted: true, deafened: true, fromDesk: false, canDeafen: true })
  assert.deepEqual(back.flatMap(e => (e === 'sep' || 'heading' in e ? [] : [e.id])), ['go', 'peek', 'identity', 'talk', 'unmute', 'undeafen', 'remove'])
  // No desk: "Espiar" is the way, no "Ir".
  assert.equal(ids({ name: 'solto', owner: false, muted: false, fromDesk: false, noDesk: true }).includes('channels.go-tab'), false)

  // The keys that open the row's menu in the box.
  const key = (k: string, mods: Partial<{ shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }> = {}) =>
    isRowMenuKey({ key: k, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...mods })
  assert.equal(key('F10', { shiftKey: true }), true)
  assert.equal(key('ContextMenu'), true)
  assert.equal(key('F10'), false)
  assert.equal(key('F10', { shiftKey: true, ctrlKey: true }), false)
  assert.equal(key('Enter'), false)

  // A chosen row leaves the box first, then runs (a submenu's rows too); headings and separators stay.
  const log: string[] = []
  const rows: ContextMenuRow[] = [{ heading: 'conferente' }, { id: 'channels.mute', icon: 'speaker-slash', label: 'Calar', run: () => { log.push('mute') } }, 'sep',
    { id: 'channels.identity', icon: 'tag', label: 'Identidade', run: () => { log.push('never') }, children: [{ id: 'pane.rename', icon: 'pencil', label: 'Renomear…', run: () => { log.push('rename') } }] }]
  const out = leavingRows(rows, run => { log.push('leave'); run() })
  assert.deepEqual(out[0], { heading: 'conferente' })
  assert.equal(out[2], 'sep')
  ;(out[1] as { run(): void }).run()
  ;((out[3] as { children: readonly ContextMenuRow[] }).children[0] as { run(): void }).run()
  assert.deepEqual(log, ['leave', 'mute', 'leave', 'rename'])
})

test('item 2: the count of members warns who does not hear now; not on a closed channel, nor on a deafened one (its strip says it)', () => {
  const answer = (extra: Partial<MembersAnswer> = {}): MembersAnswer => ({
    channel: summary(), removed: [],
    members: [member('a1', 'Atrium'), member('s1', 'surdo', { path: 'wait' }), member('b2', 'conferente')], ...extra,
  })
  const w = hearWarn(answer())!
  assert.equal(w.count, 1)
  assert.equal(w.label, '1 não ouve')
  assert.deepEqual(w.names, ['surdo'])
  assert.match(w.title, /^1 não ouve agora: surdo\./)
  // The count's accessible name says what the old strip's did, folded.
  assert.match(foldAria(foldOf(answer()), false), /1 não ouve agora\. Mostrar membros$/)
  const two = hearWarn(answer({ members: [member('z', 'zeta', { path: 'wait' }), member('a', 'alfa', { path: 'wait' })] }))!
  assert.equal(two.label, '2 não ouvem')
  assert.deepEqual(two.names, ['alfa', 'zeta'])
  // Nobody waiting, a closed channel, a deafened channel (a reserve nobody hears): no warning.
  assert.equal(hearWarn(answer({ members: [member('a1', 'Atrium')] })), undefined)
  assert.equal(hearWarn(answer({ channel: summary({ closed: { at: '2026-12-12T11:00:00.000Z', by: 'user' } as ChannelSummary['closed'] }) })), undefined)
  assert.equal(hearWarn(answer({ channel: summary({ reserved: { since: '2026-12-12T11:00:00.000Z', heard: [] } }) })), undefined)
  // A reserve with agents who hear is not "surdo": the warning stays (its band is the header's).
  assert.equal(hearWarn(answer({ channel: summary({ reserved: { since: '2026-12-12T11:00:00.000Z', heard: ['b2'] } }) }))?.count, 1)
})

test('item 3: the agents with no desk go last, under "Sem mesa", marked "sem mesa", in the local pages and in the daemon\'s', () => {
  // A row: the heading and the mark; a row with a place is left alone.
  const row = memberItem(member('n', 'solto'), undefined)
  assert.deepEqual([noDeskRow(row, true).group, noDeskRow(row, true).detail], ['Sem mesa', 'sem mesa'])
  assert.equal(noDeskRow(row, false), row)
  assert.equal(noDeskRow({ value: 'n', label: 'solto', detail: 'calado' }, true).detail, 'sem mesa · calado')

  // The box with the pack off (every agent): the loose ones after the others, one run, marked.
  const agents: BoxAgent[] = [
    { id: 'n', name: 'aaa solto', kind: 'claude', noDesk: true },
    { id: 'c', name: 'conferente', kind: 'claude', desk: 'd1', state: 'idle' },
    { id: 'o', name: 'ocioso', kind: 'soul', noDesk: true },
  ]
  const page = agentsPage(agents, { query: '', tags: [] })
  assert.deepEqual(page.items.map(a => a.id), ['c', 'n', 'o'])
  const items = page.items.map(a => agentBoxItem(a, a.id === 'c'))
  assert.deepEqual(items.map(i => i.group), [undefined, 'Sem mesa', 'Sem mesa'])
  assert.match(items[1]!.detail!, /sem mesa/)
  assert.equal(items[0]!.detail, 'no canal')

  // The daemon's pages of members: the ids the app lists last go after the others, and the cursor walks across the two parts.
  const args = membersArgs('c1', { query: '', tags: [] }, 2, ['n', 'o'])
  assert.deepEqual(args.last, ['n', 'o'])
  const paged = pageArgsOf(args)!
  const all = [{ id: 'n', name: 'aaa solto' }, { id: 'c', name: 'conferente' }, { id: 'o', name: 'ocioso' }, { id: 'b', name: 'beta' }]
  const p1 = membersPage(all, paged, () => ({}))
  assert.deepEqual(p1.items.map(m => m.id), ['b', 'c'])
  const p2 = membersPage(all, { ...paged, cursor: p1.next! }, () => ({}))
  assert.deepEqual(p2.items.map(m => m.id), ['n', 'o'])
  assert.equal(p2.next, undefined)
  // Without `last`, the order is the names' alone, as before.
  assert.deepEqual(membersPage(all, { limit: 10 }, () => ({})).items.map(m => m.id), ['n', 'b', 'c', 'o'])
})
