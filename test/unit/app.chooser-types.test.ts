// The chooser's type rail (app/renderer/chooser-types.ts): the prefix ↔ type mapping, the one type state and its four
// keyboard doors (prefix in the empty field, Backspace, Ctrl+↑/↓, "?"), the live hint shown only after a click and gone
// on typing, the chip, which items each type lists, the "em breve" placeholders, and the Esc ladder with the type.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { Profile } from '../../src/daemon/protocol.ts'
import { ALL_TYPE, BOARD_TYPE, CHOOSER_TYPES, chipOf, cycleType, digitsAreText, INITIAL_TYPE, ISSUE_TYPE, isSoon, prefixOf, presentTypes, typeCycle, scopeItems, scopeOfItem, setType, teachText, typed, typeKey, typeOf, typeOfPrefix, TYPE_CYCLE } from '../../app/renderer/chooser-types.ts'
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

describe('the issue type, present only while a source for it is registered', () => {
  const none = presentTypes(() => false)
  const withIssue = presentTypes(scope => scope === 'issue')

  test('no issue source: the rail, the ring, the prefixes and the hint are the fixed ones', () => {
    assert.equal(none, CHOOSER_TYPES)
    assert.deepEqual(typeCycle(none), TYPE_CYCLE)
    assert.equal(typeOfPrefix('!', none), undefined)
    assert.equal(typeKey(INITIAL_TYPE, { key: '!', shiftKey: true }, true, none), undefined, '! is a plain character')
    assert.equal(typeKey(INITIAL_TYPE, { key: '!' }, true), undefined, 'default: the fixed types')
    assert.equal(cycleType('screen', 1, none), 'all')
    assert.equal(cycleType('all', -1, none), 'screen')
  })

  test('the issue type: label Issues, icon flag, prefix !, free of the other prefixes', () => {
    assert.deepEqual([ISSUE_TYPE.scope, ISSUE_TYPE.label, ISSUE_TYPE.icon, ISSUE_TYPE.prefix], ['issue', 'Issues', 'flag', '!'])
    assert.ok(!CHOOSER_TYPES.some(t => t.prefix === ISSUE_TYPE.prefix))
    assert.deepEqual(withIssue.map(t => t.scope), [...CHOOSER_TYPES.map(t => t.scope), 'issue'])
    assert.equal(prefixOf('issue'), '!')
    assert.equal(teachText(setType('issue', 'click')), 'Sem o mouse: digite ! no campo vazio e chega em Issues.')
    assert.deepEqual(chipOf('issue'), { prefix: '!', label: 'Issues' })
  })

  test('with the source: ! picks the type, Ctrl+↑/↓ and the ring pass through it', () => {
    assert.deepEqual(typeKey(INITIAL_TYPE, { key: '!', shiftKey: true }, true, withIssue), { set: 'issue' })
    assert.equal(typeKey(INITIAL_TYPE, { key: '!' }, false, withIssue), undefined, 'with text it is a character')
    assert.equal(typeKey(setType('issue', 'key'), { key: '!' }, true, withIssue), undefined, 'already chosen')
    assert.deepEqual(typeCycle(withIssue), ['all', 'profile', 'note', 'web', 'file', 'channel', 'screen', 'issue'])
    assert.equal(cycleType('screen', 1, withIssue), 'issue')
    assert.equal(cycleType('issue', 1, withIssue), 'all')
    assert.equal(cycleType('all', -1, withIssue), 'issue')
    assert.deepEqual(typeKey(setType('screen', 'key'), { key: 'ArrowDown', ctrlKey: true }, false, withIssue), { set: 'issue' })
    assert.equal(typeOfPrefix('!', withIssue)?.scope, 'issue')
  })

  test('registering and withdrawing is read at each opening: the next call sees it, nothing is scanned or timed', () => {
    const sources = new Set<string>()
    const now = () => presentTypes(scope => sources.has(scope))
    assert.equal(now(), CHOOSER_TYPES)
    sources.add('issue')
    assert.equal(now().at(-1)?.scope, 'issue')
    sources.delete('issue')
    assert.equal(now(), CHOOSER_TYPES)
  })

  test('the rows of an issue source belong to Issues', () => {
    assert.equal(scopeOfItem({ ...EMPTY_ITEM, id: 'src:issue:7', kind: 'src:issue', group: 'src:issue:Abertas' }), 'issue')
  })
})

describe('the board type, present only while a source for it is registered', () => {
  const withBoard = presentTypes(scope => scope === 'board')
  const both = presentTypes(scope => scope === 'board' || scope === 'issue')

  test('label Quadros, icon columns, prefix *, free of the other prefixes', () => {
    assert.deepEqual([BOARD_TYPE.scope, BOARD_TYPE.label, BOARD_TYPE.icon, BOARD_TYPE.prefix], ['board', 'Quadros', 'columns', '*'])
    assert.ok(![...CHOOSER_TYPES, ISSUE_TYPE].some(t => t.prefix === BOARD_TYPE.prefix))
    assert.equal(prefixOf('board'), '*')
    assert.equal(teachText(setType('board', 'click')), 'Sem o mouse: digite * no campo vazio e chega em Quadros.')
    assert.deepEqual(chipOf('board'), { prefix: '*', label: 'Quadros' })
  })

  test('without a source it is absent; with it the rail, the ring and the prefix include it, after issue', () => {
    assert.equal(presentTypes(() => false), CHOOSER_TYPES)
    assert.equal(typeOfPrefix('*', CHOOSER_TYPES), undefined)
    assert.deepEqual(withBoard.map(t => t.scope), [...CHOOSER_TYPES.map(t => t.scope), 'board'])
    assert.deepEqual(both.map(t => t.scope), [...CHOOSER_TYPES.map(t => t.scope), 'issue', 'board'])
    assert.deepEqual(typeKey(INITIAL_TYPE, { key: '*' }, true, withBoard), { set: 'board' })
    assert.equal(typeKey(INITIAL_TYPE, { key: '*' }, false, withBoard), undefined)
    assert.equal(cycleType('screen', 1, withBoard), 'board')
    assert.equal(cycleType('board', 1, withBoard), 'all')
    assert.equal(cycleType('issue', 1, both), 'board')
  })

  test('the rows of a board source belong to Quadros', () => {
    assert.equal(scopeOfItem({ ...EMPTY_ITEM, id: 'src:board:b_1', kind: 'src:board', group: 'src:board:Quadros' }), 'board')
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

describe('a number after the prefix', () => {
  test('a row that names the whole text ("#16") is listed in Canais too; digits are text only there', () => {
    const issue = { ...EMPTY_ITEM, id: 'src:issue:i_1', kind: 'src:issue', group: 'src:issue:Issues', name: '#16 Faixa', exact: ['#16', '16'] }
    for (const q of ['16', '#16', ' 16 ']) assert.deepEqual(scopeItems([issue], 'channel', q), [issue], q)
    for (const q of ['', '1', '161', 'faixa']) assert.deepEqual(scopeItems([issue], 'channel', q), [], q)
    assert.deepEqual(scopeItems([issue], 'file', '16'), [], 'another prefix names nothing')
    assert.deepEqual(TYPE_CYCLE.filter(digitsAreText), ['channel'])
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
