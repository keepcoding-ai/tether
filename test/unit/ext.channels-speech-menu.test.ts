// The speech's menu and hover bar as a surface of the app's menu system (extensions/channels/renderer/speech-menu.ts): the stable
// ids, the preset (the bar as it always was), the rows that are her own only and the one that is never pinned, and what the
// tree makes of them (app/renderer/menu-tree.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { ContextMenuItem, ContextMenuRow } from '../../app/renderer/ext-api.ts'
import { menuTree, type MenuTreeOps } from '../../app/renderer/menu-tree.ts'
import { presetPins, setMark, stateFor, type MenuStateDocInput } from '../../app/shared/actions/index.ts'
import { manifest } from '../../extensions/channels/manifest.ts'
import { reactionKey } from '../../extensions/channels/rules.ts'
import { FIVE } from '../../extensions/channels/renderer/reactions.ts'
import { SPEECH_ID, SPEECH_SURFACE_ID, speechRows, speechSurface, type SpeechActs, type SpeechMenuInput } from '../../extensions/channels/renderer/speech-menu.ts'

const input = (over: Partial<SpeechMenuInput> = {}): SpeechMenuInput => ({
  who: 'Ana', mine: new Set(), reactKey: 'R', ref: 'geral#7', canReact: true, canReply: true, canPin: true, pinned: false, own: false, answered: false, nested: true, ...over,
})
const calls: string[] = []
const acts: SpeechActs = {
  react: e => calls.push(`react ${e}`), reactOther: () => calls.push('other'), reply: () => calls.push('reply'), copyLink: () => calls.push('link'),
  pin: on => calls.push(`pin ${on}`), copyText: () => calls.push('text'), copyMarkdown: () => calls.push('md'), edit: () => calls.push('edit'), fix: () => calls.push('fix'), remove: () => calls.push('remove'), share: id => calls.push(`share ${id}`),
}
const rows = (over: Partial<SpeechMenuInput> = {}): ContextMenuRow[] => speechRows(input(over), acts)
const items = (list: readonly ContextMenuRow[]): ContextMenuItem[] => list.filter((r): r is ContextMenuItem => r !== 'sep' && !('heading' in r))
const ids = (list: readonly ContextMenuRow[]): string[] => items(list).flatMap(i => [i.id!, ...items(i.children ?? []).map(c => c.id!)])
const labels = (list: readonly ContextMenuRow[]): string[] => items(list).map(i => i.label)
const KEYS = FIVE.map(f => reactionKey(f.emoji))

const ops: MenuTreeOps<ContextMenuItem> = {
  closeKind: () => undefined,
  hiddenRow: children => ({ id: 'menu.hidden', icon: '', label: 'Ocultos', children, run: () => {} }),
  quickActionsRow: () => ({ id: 'menu.quick-actions', icon: '', label: 'Ações rápidas…', run: () => {} }),
}
const EMPTY: MenuStateDocInput = { version: 1, menus: {} }
const treeOf = (list: ContextMenuRow[], doc: MenuStateDocInput = EMPTY) => menuTree<ContextMenuItem>(list, stateFor(doc, SPEECH_SURFACE_ID, presetPins(list)), ops)

test('the surface is the extension\'s own: ext:channels:speech, with the strip for the right button and without it for the bar', () => {
  assert.equal(SPEECH_SURFACE_ID, `ext:${manifest.id}:speech`)
  assert.deepEqual(speechSurface(true), { menu: 'speech', preset: true, label: 'Canais: fala' })
  assert.deepEqual(speechSurface(false), { menu: 'speech', preset: true, label: 'Canais: fala', strip: false })
})

test('the menu of another person\'s speech: Reagir ›, Responder, Copiar link, Fixar mensagem, Copiar texto, Copiar como markdown', () => {
  const r = rows()
  assert.deepEqual(labels(r), ['Reagir', 'Responder', 'Copiar link', 'Fixar mensagem', 'Copiar texto', 'Copiar como markdown'])
  const group = items(r)[0]!
  assert.equal(group.id, SPEECH_ID.reactGroup)
  assert.equal(group.id, 'group:Reagir')
  assert.deepEqual(items(group.children!).map(i => i.id), [...KEYS.map(k => `channels.react:${k}`), 'channels.react-other'])
  assert.deepEqual((group.children![0] as { heading: string }).heading, 'Reagir à fala de Ana')
  assert.equal(items(r).find(i => i.id === SPEECH_ID.copyLink)!.hint, 'geral#7', 'the link\'s hint shows the address it copies')
  assert.equal(items(group.children!).at(-1)!.hint, 'R', 'the picker\'s key is written beside "Outro emoji…"')
})

test('every row has a stable id, none twice, and they are the ids the marks are kept under', () => {
  const all = ids(rows({ own: true }))
  assert.equal(new Set(all).size, all.length)
  assert.deepEqual(all, [
    'group:Reagir', ...KEYS.map(k => `channels.react:${k}`), 'channels.react-other',
    'channels.reply', 'channels.copy-ref', 'channels.pin', 'channels.copy-text', 'channels.copy-markdown', 'channels.edit', 'channels.remove-speech',
  ])
})

test('the reactions the person gave are checked', () => {
  const group = items(rows({ mine: new Set([KEYS[1]!]) }))[0]!
  assert.deepEqual(items(group.children!).slice(0, 5).map(i => i.checked), [false, true, false, false, false])
})

test('the preset pins: the five reactions, Responder, Copiar link, as icons on the right (the bar as it always was)', () => {
  const pins = presetPins(rows())
  assert.deepEqual(pins.map(p => p.id), [...KEYS.map(k => `channels.react:${k}`), 'channels.reply', 'channels.copy-ref'])
  assert.ok(pins.every(p => p.side === 'right' && p.mode === 'none' && !p.text))
})

test('the pinned reactions draw as glyph pins with no text, and the group stays in the menu with them', () => {
  const list = rows()
  const t = treeOf(list)
  assert.deepEqual(t.strip.map(p => p.id), [...KEYS.map(k => `channels.react:${k}`), 'channels.reply', 'channels.copy-ref'])
  assert.ok(t.strip.slice(0, 5).every(p => p.hasIcon && !p.text && p.item.glyph !== undefined), 'a glyph counts as an icon: the pin shows the emoji alone')
  assert.deepEqual(t.strip.slice(0, 5).map(p => p.item.glyph), FIVE.map(f => f.emoji))
  const body = t.rows.filter((e): e is ContextMenuItem => e !== 'sep' && !('heading' in e))
  assert.equal(body[0]!.id, 'group:Reagir')
  assert.equal(items(body[0]!.children!).length, 6, 'the reactions are in the submenu though pinned')
})

test('her own speech adds Editar and Apagar; another person\'s has neither', () => {
  assert.deepEqual(labels(rows({ own: true })).slice(-2), ['Editar', 'Apagar'])
  assert.ok(!ids(rows()).includes('channels.edit') && !ids(rows()).includes('channels.remove-speech'))
})

test('answered, "Editar" is "Corrigir": the same slot, so one mark holds for both', () => {
  const fix = items(rows({ own: true, answered: true })).find(i => i.id === 'channels.fix')!
  const edit = items(rows({ own: true })).find(i => i.id === 'channels.edit')!
  assert.equal(fix.label, 'Corrigir')
  assert.equal(fix.slot, 'channels.edit')
  assert.equal(edit.slot, 'channels.edit')
})

test('Fixar mensagem and Desafixar are one toggle: two faces of a slot', () => {
  const pin = items(rows()).find(i => i.id === 'channels.pin')!
  const unpin = items(rows({ pinned: true })).find(i => i.id === 'channels.unpin')!
  assert.equal(pin.label, 'Fixar mensagem')
  assert.equal(unpin.label, 'Desafixar')
  assert.equal(pin.slot, unpin.slot)
  pin.run(); unpin.run()
  assert.deepEqual(calls.slice(-2), ['pin true', 'pin false'])
  assert.ok(!ids(rows({ canPin: false })).includes('channels.pin'), 'a speech that cannot be pinned has no row')
})

test('Apagar is a risk that is never pinned: it takes no mark, even when the state names it', () => {
  const list = rows({ own: true })
  const remove = items(list).find(i => i.id === 'channels.remove-speech')!
  assert.equal(remove.danger, true)
  assert.equal(remove.dynamic, true)
  assert.equal(remove.pin, undefined, 'no preset pin')
  const doc = { version: 1 as const, menus: { [SPEECH_SURFACE_ID]: { pins: [{ id: 'channels.remove-speech' }, { id: 'channels.reply' }], unpinned: presetPins(list).map(p => p.id), starred: ['channels.remove-speech'], hidden: ['channels.remove-speech'] } } }
  const t = treeOf(list, doc)
  assert.deepEqual(t.strip.map(p => p.id), ['channels.reply'])
  assert.equal(t.marksOf(remove), undefined)
  assert.ok(items(t.rows).some(i => i.id === 'channels.remove-speech'), 'it stays in the menu, in its place')
})

test('the person\'s marks work on the surface: unpin a reaction, pin Copiar texto', () => {
  const list = rows()
  const unpinned = setMark(EMPTY, SPEECH_SURFACE_ID, `channels.react:${KEYS[0]}`, 'pin', presetPins(list))
  assert.ok(!treeOf(list, unpinned).strip.some(p => p.id === `channels.react:${KEYS[0]}`))
  const pinned = setMark(EMPTY, SPEECH_SURFACE_ID, 'channels.copy-text', 'pin', presetPins(list))
  assert.ok(treeOf(list, pinned).strip.some(p => p.id === 'channels.copy-text'))
})

test('a closed channel or a view that only reads keeps the three copies', () => {
  assert.deepEqual(labels(rows({ canReact: false, own: true, canPin: false })), ['Copiar link', 'Copiar texto', 'Copiar como markdown'])
})

test('removed from the channel she takes no part in it and still commands it: the pin and the share stay', () => {
  const list = ids(rows({ canReact: false, canPin: true, shareWith: [{ id: 'a1', name: 'Ana' }] }))
  assert.ok(list.includes('channels.pin'))
  assert.ok(labels(rows({ canReact: false, canPin: true, shareWith: [{ id: 'a1', name: 'Ana' }] })).includes('Compartilhar com…'))
  assert.ok(!list.includes('channels.reply'))
})

test('a host with no submenus gets the reactions in the line, the emoji in the label, no glyph', () => {
  const r = rows({ nested: false })
  assert.ok(items(r).every(i => i.children === undefined && i.glyph === undefined))
  assert.deepEqual((r[0] as { heading: string }).heading, 'Reagir à fala de Ana')
  assert.equal(items(r)[0]!.label, `${FIVE[0]!.emoji}  ${FIVE[0]!.label}`)
  assert.equal(r[1 + 6], 'sep', 'a separator closes the reactions')
  assert.ok(ids(r).includes('channels.reply') && ids(r).includes('channels.copy-ref'))
})

test('the rows run what the pane gave them', () => {
  calls.length = 0
  const r = rows({ own: true })
  const group = items(r)[0]!
  items(group.children!)[1]!.run()
  items(group.children!).at(-1)!.run()
  for (const id of ['channels.reply', 'channels.copy-ref', 'channels.copy-text', 'channels.copy-markdown', 'channels.edit', 'channels.remove-speech']) items(r).find(i => i.id === id)!.run()
  assert.deepEqual(calls, [`react ${FIVE[1]!.emoji}`, 'other', 'reply', 'link', 'text', 'md', 'edit', 'remove'])
})

test('"Outro emoji…" wears the smiley icon, a name the core icon registry knows', () => {
  const group = items(rows()).find(i => i.id === SPEECH_ID.reactGroup)!
  const other = items(group.children ?? []).find(i => i.id === SPEECH_ID.reactOther)!
  assert.equal(other.icon, 'smiley')
  const registry = readFileSync(new URL('../../app/renderer/icons.ts', import.meta.url), 'utf8')
  assert.match(registry, /^\s+smiley,$/m)
})

test('Compartilhar com…: a submenu of the members in the app menu, each row shares with that member, never pinned', () => {
  const list = rows({ shareWith: [{ id: 'B', name: 'bravo' }, { id: 'C', name: 'charlie' }] })
  const group = items(list).find(i => i.id === SPEECH_ID.shareGroup)
  assert.ok(group, 'the group is there')
  const members = items(group.children ?? [])
  assert.deepEqual(members.map(m => m.label), ['bravo', 'charlie'])
  assert.ok(members.every(m => m.dynamic === true && m.pin === undefined))
  calls.length = 0
  members[1]!.run()
  assert.deepEqual(calls, ['share C'])
  assert.equal(items(rows({ shareWith: [] })).some(i => i.id === SPEECH_ID.shareGroup), false, 'no member: no group')
  assert.equal(items(rows({ shareWith: [{ id: 'B', name: 'bravo' }], nested: false })).some(i => i.id === SPEECH_ID.shareGroup), false, 'a host without submenus: none')
})
