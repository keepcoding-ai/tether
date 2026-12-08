// The member's menu and action bar as a surface (extensions/channels/renderer/member-menu.ts, texts.ts memberBarEntries): Calar and
// Tirar are the preset pins, the owner is never offered "Tirar" in the bar (its dialog stays in the menu), and the surface is global.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MEMBER_SURFACE_ID, memberSurface } from '../../extensions/channels/renderer/member-menu.ts'
import { MEMBER_MENU_ROW_ID, memberBarEntries, memberMenu } from '../../extensions/channels/renderer/texts.ts'

const input = { name: 'Ana', owner: false, muted: false, fromDesk: false }
const idsOf = (list: ReturnType<typeof memberBarEntries>): string[] => list.map(e => (e === 'sep' || 'heading' in e ? '' : MEMBER_MENU_ROW_ID[e.id]))

test('the bar offers Falar com, Calar and Tirar; mute and remove are pinned as icons by default', () => {
  const entries = memberBarEntries(input)
  assert.deepEqual(idsOf(entries), ['channels.talk', 'channels.mute', 'channels.remove'])
  assert.deepEqual(entries.flatMap(e => (e === 'sep' || 'heading' in e ? [] : [[e.id, e.pin]])), [['talk', undefined], ['mute', 'icon'], ['remove', 'icon']])
})

test('a muted member offers "Devolver a voz" under the same slot id', () => {
  assert.deepEqual(idsOf(memberBarEntries({ ...input, muted: true })), ['channels.talk', 'channels.mute', 'channels.remove'])
})

test('the owner has no Tirar in the bar, but keeps it in the menu', () => {
  assert.deepEqual(idsOf(memberBarEntries({ ...input, owner: true })), ['channels.talk', 'channels.mute'])
  assert.ok(memberMenu({ ...input, owner: true }).some(e => e !== 'sep' && !('heading' in e) && e.id === 'remove'))
})

test('the surface is the extension\'s one `member` surface, with or without the strip', () => {
  assert.equal(MEMBER_SURFACE_ID, 'ext:channels:member')
  assert.equal(memberSurface(true).strip, undefined)
  assert.equal(memberSurface(false).strip, false)
  assert.equal(memberSurface(true).preset, true)
})

test('Ensurdecer is a row of the menu, available to pin but not pinned by default, and it toggles under one id', () => {
  const on = { ...input, canDeafen: true }
  // The bar's default is unchanged: only Calar and Tirar are pinned icons; the new row has no pin.
  const entries = memberBarEntries(on)
  assert.deepEqual(idsOf(entries), ['channels.talk', 'channels.mute', 'channels.deafen', 'channels.remove'])
  assert.deepEqual(entries.flatMap(e => (e === 'sep' || 'heading' in e ? [] : [[e.id, e.pin]])), [['talk', undefined], ['mute', 'icon'], ['deafen', undefined], ['remove', 'icon']])
  const back = memberBarEntries({ ...on, deafened: true })
  assert.deepEqual(idsOf(back), ['channels.talk', 'channels.mute', 'channels.deafen', 'channels.remove'])
  assert.ok(back.some(e => e !== 'sep' && !('heading' in e) && e.id === 'undeafen'))
  // The owner may be deafened (only Tirar is kept out of his bar); a host that cannot deafen (the remote) has no row.
  assert.ok(idsOf(memberBarEntries({ ...on, owner: true })).includes('channels.deafen'))
  assert.ok(!idsOf(memberBarEntries(input)).includes('channels.deafen'))
  // Deaf implies muted: the heading says only "surdo".
  const head = (m: Parameters<typeof memberMenu>[0]): string => (memberMenu(m)[0] as { heading: string }).heading
  assert.equal(head({ ...on, muted: true, deafened: true }), 'Ana · surdo')
  assert.equal(head({ ...on, muted: true }), 'Ana · calado')
})
