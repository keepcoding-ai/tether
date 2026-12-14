// The member's menu and action bar as a surface (extensions/channels/renderer/member-menu.ts, texts.ts memberMenu): the bar takes its
// pins from the rows of the menu itself (one list), Calar and Tirar are the preset pins, and the surface is global.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MEMBER_IN_PLACE, MEMBER_SURFACE_ID, memberSurface } from '../../extensions/channels/renderer/member-menu.ts'
import { MEMBER_MENU_ROW_ID, memberMenu } from '../../extensions/channels/renderer/texts.ts'

const input = { name: 'Ana', owner: false, muted: false, fromDesk: false }
type Row = Exclude<ReturnType<typeof memberMenu>[number], 'sep' | { heading: string }>
const rowsOf = (m: Parameters<typeof memberMenu>[0]): Row[] => memberMenu(m).filter((e): e is Row => e !== 'sep' && !('heading' in e))
const idsOf = (m: Parameters<typeof memberMenu>[0]): string[] => rowsOf(m).map(e => MEMBER_MENU_ROW_ID[e.id])
const pinned = (m: Parameters<typeof memberMenu>[0]): string[] => rowsOf(m).filter(e => e.pin !== undefined).map(e => MEMBER_MENU_ROW_ID[e.id])

test('mute and remove are pinned as icons by default, the same two for every member', () => {
  for (const m of [input, { ...input, muted: true }, { ...input, owner: true }, { ...input, canDeafen: true, deafened: true }, { ...input, noDesk: true }]) {
    assert.deepEqual(pinned(m), ['channels.mute', 'channels.remove'])
    assert.ok(rowsOf(m).every(e => e.pin === undefined || e.pin === 'icon'))
  }
})

test('the surface is the extension\'s one `member` surface, with or without the strip', () => {
  assert.equal(MEMBER_SURFACE_ID, 'ext:channels:member')
  assert.equal(memberSurface(true).strip, undefined)
  assert.equal(memberSurface(false).strip, false)
  assert.equal(memberSurface(true).preset, true)
})

test('Ensurdecer is a row of the menu, available to pin but not pinned by default, and it toggles under one id', () => {
  const on = { ...input, canDeafen: true }
  assert.ok(idsOf(on).includes('channels.deafen'))
  assert.deepEqual(idsOf({ ...on, deafened: true }), idsOf(on))
  assert.ok(rowsOf({ ...on, deafened: true }).some(e => e.id === 'undeafen'))
  // A host that cannot deafen (the remote) has no row.
  assert.ok(!idsOf(input).includes('channels.deafen'))
  // Deaf implies muted: the heading says only "surdo".
  const head = (m: Parameters<typeof memberMenu>[0]): string => (memberMenu(m)[0] as { heading: string }).heading
  assert.equal(head({ ...on, muted: true, deafened: true }), 'Ana · surdo')
  assert.equal(head({ ...on, muted: true }), 'Ana · calado')
})

test('only the toggles act with the members\' box open: what opens something, or takes the row away, closes it first', () => {
  assert.deepEqual(idsOf({ ...input, canDeafen: true, give: true }).filter(id => MEMBER_IN_PLACE.has(id)), ['channels.mute', 'channels.deafen'])
})
