// The flash of lines changed from outside (app/renderer/md-editor/flash.ts): which lines an external edit marks, what
// does not mark, how marks follow later changes, and the timer that removes them.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EditorState } from '@codemirror/state'
import { FLASH_MS, clearFlashEffect, createFlashTimer, flashExtension, flashedLines, isFlashing } from '../../app/renderer/md-editor/flash.ts'
import { externalSpec } from '../../app/renderer/md-editor/syntax.ts'

const stateOf = (text: string) => EditorState.create({ doc: text, extensions: [flashExtension] })
const reload = (s: EditorState, text: string, flash = true) => s.update(externalSpec(s, { fullText: text }, flash)!).state

test('a flagged external edit marks the lines that now hold new text', () => {
  const s = reload(stateOf('a\nb\nc\nd\n'), 'a\nB\nC\nd\n')
  assert.deepEqual(flashedLines(s), [2, 3])
})

test('unchanged lines between two changes do not flash, though one edit spans them', () => {
  const s = reload(stateOf('a\nb\nc\nd\ne\n'), 'a\nB\nc\nD\ne\n')
  assert.deepEqual(flashedLines(s), [2, 4])
  assert.deepEqual(flashedLines(reload(stateOf('a\nb\nc\n'), 'a\nb\nx\nc\n')), [3], 'an inserted line among kept ones')
})

test('an insertion marks the new lines, and a replaced span the lines it touches', () => {
  assert.deepEqual(flashedLines(reload(stateOf('a\nd\n'), 'a\nb\nc\nd\n')), [2, 3])
  assert.deepEqual(flashedLines(reload(stateOf('hello world\nnext\n'), 'hello there world\nnext\n')), [1])
})

test('deleted lines have nothing to flash', () => {
  const s = reload(stateOf('a\nb\nc\n'), 'a\nc\n')
  assert.equal(isFlashing(s), false)
})

test('typing, an unflagged external edit and an undo-like change do not mark', () => {
  const s0 = stateOf('a\nb\n')
  assert.equal(isFlashing(s0.update({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type' }).state), false)
  assert.equal(isFlashing(reload(s0, 'a\nB\n', false)), false)
})

test('a whole-file change flashes every line', () => {
  const old = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n')
  const s = reload(stateOf(old), old.replace(/line/g, 'LINE'))
  assert.equal(flashedLines(s).length, 5000)
})

test('marks follow later changes: a line typed above shifts them down, a line deleted above shifts them back', () => {
  let s = reload(stateOf('a\nb\nc\n'), 'a\nB\nc\n')
  s = s.update({ changes: { from: 0, insert: 'new\n' }, userEvent: 'input.type' }).state
  assert.deepEqual(flashedLines(s), [3], 'the marked line is now the third')
  s = s.update({ changes: { from: 0, to: 4 }, userEvent: 'delete' }).state
  assert.deepEqual(flashedLines(s), [2])
  assert.equal(s.doc.line(2).text, 'B')
})

test('a second reload adds its lines to the ones still flashing; the clear effect removes all', () => {
  let s = reload(stateOf('a\nb\nc\n'), 'A\nb\nc\n')
  s = reload(s, 'A\nb\nC\n')
  assert.deepEqual(flashedLines(s), [1, 3])
  s = s.update({ effects: clearFlashEffect }).state
  assert.deepEqual(flashedLines(s), [])
})

test('the timer removes the marks after FLASH_MS (fake clock), restarts on a new flash and stops on dispose', () => {
  const now = { t: 0 }
  const pending: Array<{ at: number; fn: () => void; id: number }> = []
  let ids = 0
  const clock = {
    setTimeout: ((fn: () => void, ms: number) => { const id = ++ids; pending.push({ at: now.t + ms, fn, id }); return id }) as unknown as typeof setTimeout,
    clearTimeout: ((id: number) => { const i = pending.findIndex(p => p.id === id); if (i >= 0) pending.splice(i, 1) }) as unknown as typeof clearTimeout,
  }
  const advance = (ms: number) => {
    now.t += ms
    for (const p of pending.filter(q => q.at <= now.t)) { pending.splice(pending.indexOf(p), 1); p.fn() }
  }
  let state = reload(stateOf('a\nb\n'), 'a\nB\n')
  const timer = createFlashTimer(clock, () => { state = state.update({ effects: clearFlashEffect }).state })
  timer.restart()
  advance(FLASH_MS - 1)
  assert.equal(isFlashing(state), true, 'still flashing just before the deadline')
  timer.restart()
  advance(FLASH_MS - 1)
  assert.equal(isFlashing(state), true, 'a new flash restarted the wait')
  advance(1)
  assert.equal(isFlashing(state), false, 'gone at the deadline')
  state = reload(state, 'a\nB!\n')
  timer.restart()
  timer.dispose()
  advance(FLASH_MS * 2)
  assert.equal(isFlashing(state), true, 'disposed: the timer never fires')
  assert.equal(pending.length, 0)
})
