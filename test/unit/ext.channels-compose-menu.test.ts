// The menu (the bar's own "⋯") of the channel's box (extensions/channels/renderer/compose-menu.ts): what the "+" offered before (the file picker)
// stays, in "Anexar"; "Conversa" holds Emoji and Enquete, pinned by default (Emoji as an icon, Enquete with its text) so they stand
// on the "para" row; the surface is the extension's own `compose` surface.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { presetPins } from '../../app/shared/actions/preset.ts'
import { COMPOSE_ACTION, COMPOSE_ID, COMPOSE_SURFACE_ID, composeRows, composeSurface, type ComposeMenuInput } from '../../extensions/channels/renderer/compose-menu.ts'
const CLIP_TITLE = 'Anexar arquivo · também: arraste para a guia ou cole com Ctrl+V'

const on: ComposeMenuInput = { attach: CLIP_TITLE, poll: true, enabled: true, editing: false }
const ran: string[] = []
const acts = { attach: () => ran.push('attach'), emoji: () => ran.push('emoji'), poll: () => ran.push('poll') }
type Row = ReturnType<typeof composeRows>[number]
const items = (rows: Row[]) => rows.filter((r): r is Exclude<Row, 'sep' | { heading: string }> => r !== 'sep' && !('heading' in r))
const shape = (rows: Row[]): string[] => rows.map(r => (r === 'sep' ? '-' : 'heading' in r ? `# ${r.heading}` : r.id ?? ''))

test('the menu has Anexar (the file the "+" picked before) and Conversa (Emoji, Enquete)', () => {
  assert.deepEqual(shape(composeRows(on, acts)), ['# Anexar', COMPOSE_ID.attach, '# Conversa', COMPOSE_ID.emoji, COMPOSE_ID.poll])
  const attach = items(composeRows(on, acts)).find(r => r.id === COMPOSE_ID.attach)!
  assert.equal(attach.label, 'Arquivo ou imagem')
  assert.equal(attach.tip, CLIP_TITLE, 'the paste and drop hint of the old clip stays on the row')
})

test('Emoji and Enquete are pinned by default: Emoji as an icon, Enquete with its text, on the right, Emoji first', () => {
  const pins = presetPins(composeRows(on, acts))
  assert.deepEqual(pins.map(p => [p.id, p.text, p.side]), [[COMPOSE_ID.emoji, false, 'right'], [COMPOSE_ID.poll, true, 'right']])
  assert.equal(items(composeRows(on, acts)).find(r => r.id === COMPOSE_ID.attach)!.pin, undefined, 'files stay in the menu only')
})

test('each row runs its own act', () => {
  ran.length = 0
  for (const r of items(composeRows(on, acts))) r.run()
  assert.deepEqual(ran, ['attach', 'emoji', 'poll'])
})

test('without files or poll the rows go; off or editing they wait (the emoji still writes while editing)', () => {
  assert.deepEqual(shape(composeRows({ ...on, attach: undefined, poll: false }, acts)), ['# Conversa', COMPOSE_ID.emoji])
  const editing = items(composeRows({ ...on, editing: true }, acts))
  assert.deepEqual(editing.map(r => [r.id, r.disabled === true]), [[COMPOSE_ID.attach, true], [COMPOSE_ID.emoji, false], [COMPOSE_ID.poll, true]])
  assert.ok(items(composeRows({ ...on, enabled: false }, acts)).every(r => r.disabled === true))
})

test('the surface is the extension\'s one `compose` surface; every row has a data-action hook', () => {
  assert.equal(COMPOSE_SURFACE_ID, 'ext:channels:compose')
  assert.equal(composeSurface(false).strip, false)
  assert.equal(composeSurface(true).strip, undefined)
  assert.equal(composeSurface(false).preset, true)
  for (const id of Object.values(COMPOSE_ID)) assert.ok(COMPOSE_ACTION[id])
})
