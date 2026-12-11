// The drawer's rules (app/renderer/drawer-rules.ts), pure: the Esc rule a card over the window keeps (the peek card's), the
// folder of the default shell, the attention count; and its chords. Going to the drawer and back is app.drawer-desk.test.ts.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { countAttention, DOUBLE_ESC_MS, escAction, type EscInput } from '../../app/renderer/drawer-rules.ts'
import { quickCwd } from '../../app/renderer/drawer-cwd-rules.ts'
import { shortcutHint, shortcutOf } from '../../app/renderer/shortcuts.ts'

// The drawer is a desk now (Esc there is the programs'); the rule is the one a card over the window keeps (the peek card's).
describe('Esc inside a card over the window', () => {
  const base: EscInput = { open: true, blocked: false, focus: { in: 'chrome' }, now: 1000, lastEsc: undefined }
  const shell = (programOwnsScreen = false): EscInput['focus'] => ({ in: 'terminal', kind: 'shell', programOwnsScreen })

  test('on the card chrome (header, buttons) one Esc closes', () => {
    assert.equal(escAction(base), 'close')
  })

  test('closed card, or a dialog / menu / field up: not the card\'s', () => {
    assert.equal(escAction({ ...base, open: false }), 'pass')
    assert.equal(escAction({ ...base, blocked: true }), 'pass')
    assert.equal(escAction({ ...base, blocked: true, focus: shell() }), 'pass')
  })

  test('an agent keeps every Esc, however many (Claude interrupts and rewinds with it)', () => {
    for (const kind of ['claude', 'soul'] as const) {
      const focus: EscInput['focus'] = { in: 'terminal', kind, programOwnsScreen: false }
      assert.equal(escAction({ ...base, focus }), 'pass')
      assert.equal(escAction({ ...base, focus, lastEsc: 990 }), 'pass', 'not even a quick second one')
    }
  })

  test('a shell at its prompt: the first Esc reaches the shell, a second one within the window closes', () => {
    assert.equal(escAction({ ...base, focus: shell() }), 'arm')
    assert.equal(escAction({ ...base, focus: shell(), lastEsc: 1000 - DOUBLE_ESC_MS }), 'close', 'at the edge of the window')
    assert.equal(escAction({ ...base, focus: shell(), lastEsc: 1000 - DOUBLE_ESC_MS - 1 }), 'arm', 'too slow: it is a first one again')
  })

  test('a shell running vim/less/htop (alternate screen or mouse mode) keeps its Esc', () => {
    assert.equal(escAction({ ...base, focus: shell(true) }), 'pass')
    assert.equal(escAction({ ...base, focus: shell(true), lastEsc: 999 }), 'pass')
  })
})

describe('the default shell of an empty drawer', () => {
  test("folder: the pane you came from, else the most recent one, else the profile's", () => {
    const habits = { desk: { folders: [], profiles: [] }, global: { folders: ['D:/c'], profiles: [] } }
    const none = { desk: { folders: [], profiles: [] }, global: { folders: [], profiles: [] } }
    assert.equal(quickCwd({ paneCwd: 'D:/a', profileCwd: 'D:/b', habits }), 'D:/a')
    assert.equal(quickCwd({ profileCwd: 'D:/b', habits }), 'D:/c')
    assert.equal(quickCwd({ profileCwd: 'D:/b', habits: none }), 'D:/b')
    assert.equal(quickCwd({ paneCwd: '  ', profileCwd: '', habits }), 'D:/c')
    assert.equal(quickCwd({ habits: none }), undefined)
  })
})

describe('attention of the drawer\'s panes', () => {
  test('counts the panes that finished and the ones that wait', () => {
    assert.deepEqual(countAttention([]), { done: 0, waiting: 0 })
    assert.deepEqual(countAttention(['done', undefined, 'waiting', 'done']), { done: 2, waiting: 1 })
  })
})

describe('the drawer chords', () => {
  const ev = (code: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) => ({ code, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, altKey: !!mods.alt, metaKey: false })

  test('Ctrl+` toggles, and Ctrl+Shift+G is the alias; the hint shows the backquote', () => {
    assert.equal(shortcutOf(ev('Backquote', { ctrl: true })), 'drawer.toggle')
    assert.equal(shortcutOf(ev('KeyG', { ctrl: true, shift: true })), 'drawer.toggle')
    assert.equal(shortcutHint('drawer.toggle'), 'Ctrl+`')
  })

  test('a bare backquote, Alt or Win variants are the terminal\'s', () => {
    assert.equal(shortcutOf(ev('Backquote')), undefined)
    assert.equal(shortcutOf(ev('Backquote', { ctrl: true, alt: true })), undefined)
    assert.equal(shortcutOf({ ...ev('Backquote', { ctrl: true }), metaKey: true }), undefined)
  })
})
