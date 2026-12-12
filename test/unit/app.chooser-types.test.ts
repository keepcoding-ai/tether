// The chooser's type rail (app/renderer/chooser-types.ts): the prefix ↔ type mapping, the one type state and its four
// keyboard doors (prefix in the empty field, Backspace, Ctrl+↑/↓, "?"), the live hint shown only after a click and gone
// on typing, the chip, which items each type lists, the "em breve" placeholders, and the Esc ladder with the type.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { Profile } from '../../src/daemon/protocol.ts'
import { ALL_TYPE, CHOOSER_TYPES, chipOf, cycleType, INITIAL_TYPE, isSoon, prefixOf, scopeItems, scopeOfItem, setType, teachText, typed, typeKey, typeOf, typeOfPrefix, TYPE_CYCLE } from '../../app/renderer/chooser-types.ts'
import { chooserItemOf, chooserItems, contributeChooser, EMPTY_ITEM, escLayer, profileItem } from '../../app/renderer/chooser-rules.ts'
import { manifest as noteManifest } from '../../extensions/note/manifest.ts'
import { registerAgentUi } from '../../app/renderer/agent-ui.ts'
import { claudeUi } from '../../extensions/claude/ui.ts'

registerAgentUi(claudeUi)

const noteChooser = noteManifest.contributes!.chooser!
const withdraw = contributeChooser(noteChooser)
const NOTE_NEW = chooserItemOf(noteChooser.items[0]!)

const PROFILES: Profile[] = [
  { id: 'claude', name: 'Claude', agent: 'claude', args: [], default: true },
  { id: 'bash', name: 'Git Bash', agent: 'shell', args: ['--login'] },
] as Profile[]

describe('prefix and type', () => {
  test('the prefixes of the prototype, one per type, in the rail order', () => {
    assert.deepEqual(CHOOSER_TYPES.map(t => [t.prefix, t.label]), [['>', 'Perfis'], ['~', 'Notas'], ['@', 'Navegador'], ['/', 'Arquivos'], ['#', 'Canais'], [':', 'Telas']])
    assert.equal(new Set(CHOOSER_TYPES.map(t => t.prefix)).size, CHOOSER_TYPES.length)
    for (const t of CHOOSER_TYPES) {
      assert.equal(typeOfPrefix(t.prefix)?.scope, t.scope)
      assert.equal(prefixOf(t.scope), t.prefix)
      assert.equal(typeOf(t.scope)?.label, t.label)
    }
    assert.equal(typeOfPrefix('a'), undefined)
    assert.equal(prefixOf('all'), '')
    assert.equal(ALL_TYPE.label, 'Tudo')
  })

  test('every type opens something today; none says "em breve"', () => {
    assert.deepEqual(CHOOSER_TYPES.filter(t => t.ready).map(t => t.scope), ['profile', 'note', 'web', 'file', 'channel', 'screen'])
    assert.equal(isSoon('web'), false)
    assert.equal(isSoon('screen'), false)
    assert.equal(isSoon('profile'), false)
    assert.equal(isSoon('all'), false)
  })

  test('Ctrl+↑/↓ walks Tudo and the types as a ring', () => {
    assert.equal(TYPE_CYCLE[0], 'all')
    assert.equal(cycleType('all', 1), 'profile')
    assert.equal(cycleType('all', -1), 'screen')
    assert.equal(cycleType('screen', 1), 'all')
  })
})

describe('the one state', () => {
  test('a click teaches the prefix; the keyboard never does; Tudo never does', () => {
    assert.deepEqual(setType('file', 'click'), { scope: 'file', teach: 'file' })
    assert.deepEqual(setType('file', 'key'), { scope: 'file', teach: undefined })
    assert.deepEqual(setType('all', 'click'), { scope: 'all', teach: undefined })
    assert.equal(teachText(setType('file', 'click')), 'Sem o mouse: digite / no campo vazio e chega em Arquivos.')
    assert.equal(teachText(setType('channel', 'click')), 'Sem o mouse: digite # no campo vazio e chega em Canais.')
    assert.equal(teachText(setType('file', 'key')), undefined)
    assert.equal(teachText(INITIAL_TYPE), undefined)
  })

  test('typing takes the hint away and keeps the type', () => {
    const s = typed(setType('note', 'click'))
    assert.deepEqual(s, { scope: 'note', teach: undefined })
    assert.equal(teachText(s), undefined)
    const k = setType('note', 'key')
    assert.equal(typed(k), k)
  })

  test('the chip shows prefix and name; Tudo has no chip', () => {
    assert.deepEqual(chipOf('profile'), { prefix: '>', label: 'Perfis' })
    assert.deepEqual(chipOf('note'), { prefix: '~', label: 'Notas' })
    assert.equal(chipOf('all'), undefined)
  })
})

describe('the keyboard doors', () => {
  const all = INITIAL_TYPE
  const notes = setType('note', 'key')

  test('a prefix in the empty field picks its type; with text it is just a character', () => {
    assert.deepEqual(typeKey(all, { key: '~' }, true), { set: 'note' })
    assert.deepEqual(typeKey(all, { key: '>', shiftKey: true }, true), { set: 'profile' })
    assert.deepEqual(typeKey(notes, { key: '#' }, true), { set: 'channel' })
    assert.equal(typeKey(all, { key: '~' }, false), undefined)
    assert.equal(typeKey(notes, { key: '~' }, true), undefined, 'the type already chosen: the key goes on')
    assert.equal(typeKey(all, { key: 'a' }, true), undefined)
    assert.equal(typeKey(all, { key: '/', altKey: true }, true), undefined)
  })

  test('Backspace on the empty field takes the chip away; on Tudo or with text it edits', () => {
    assert.deepEqual(typeKey(notes, { key: 'Backspace' }, true), { set: 'all' })
    assert.equal(typeKey(notes, { key: 'Backspace' }, false), undefined)
    assert.equal(typeKey(all, { key: 'Backspace' }, true), undefined)
  })

  test('Ctrl+↑/↓ changes the type even with text; plain arrows move the list', () => {
    assert.deepEqual(typeKey(all, { key: 'ArrowDown', ctrlKey: true }, true), { set: 'profile' })
    assert.deepEqual(typeKey(notes, { key: 'ArrowUp', ctrlKey: true }, false), { set: 'profile' })
    assert.equal(typeKey(all, { key: 'ArrowDown' }, true), undefined)
  })

  test('"?" in the empty field opens the cheat sheet; with text it is a character', () => {
    assert.deepEqual(typeKey(all, { key: '?', shiftKey: true }, true), { cheat: true })
    assert.equal(typeKey(all, { key: '?' }, false), undefined)
  })
})

describe('what each type lists', () => {
  const items = chooserItems(PROFILES, { empty: true })

  test('Perfis lists the profiles, Notas the note items, Tudo everything; the empty pane only in Tudo', () => {
    assert.equal(scopeOfItem(profileItem(PROFILES[0]!)), 'profile')
    assert.equal(scopeOfItem(NOTE_NEW), 'note')
    assert.equal(scopeOfItem(EMPTY_ITEM), 'all')
    assert.deepEqual(scopeItems(items, 'profile').map(i => i.id), ['claude', 'bash'])
    assert.ok(scopeItems(items, 'note').every(i => i.group === 'note') && scopeItems(items, 'note').length === noteChooser.items.length)
    assert.equal(scopeItems(items, 'all').length, items.length)
    assert.deepEqual(scopeItems(items, 'web'), [])
  })
})

describe('Esc with the type', () => {
  test('cheat sheet, then text, then the folder list, then the type, then cancel', () => {
    assert.equal(escLayer({ query: 'x', recentsOpen: true, cheat: true, typed: true }), 'close-cheat')
    assert.equal(escLayer({ query: 'x', recentsOpen: true, typed: true }), 'clear')
    assert.equal(escLayer({ query: '', recentsOpen: true, typed: true }), 'close-recents')
    assert.equal(escLayer({ query: '', recentsOpen: false, typed: true }), 'clear-type')
    assert.equal(escLayer({ query: '', recentsOpen: false }), 'cancel')
  })
})

test('teardown: the note items withdrawn', () => { withdraw() })
