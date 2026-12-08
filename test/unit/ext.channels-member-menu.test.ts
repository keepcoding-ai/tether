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
