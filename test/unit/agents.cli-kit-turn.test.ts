// Agent CLI kit, end of turn and typing: a CLI without hooks declares the screen heuristic (idle/BEL) in one line, and its
// typing keeps a wait between text and Enter (codex needs >= 170 ms); the core default stays 150 ms.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cliTyping, turnByReport, turnByScreen } from '../../src/agents/cli-kit/index.ts'
import { AttentionState } from '../../src/daemon/attention.ts'
import { defaultTyping, ENTER, PASTE_END, PASTE_START } from '../../src/daemon/door/typing.ts'
import { codexTyping } from '../../extensions/codex/typing.ts'

test('turnByScreen: idle and BEL on, the core default typing', () => {
  const t = turnByScreen()
  assert.deepEqual(t.attention, { idle: true, bel: true })
  assert.deepEqual(t.typing!.submit('oi'), defaultTyping.submit('oi'))
  assert.deepEqual(t.typing!.submit('a\nb'), defaultTyping.submit('a\nb'))
})

test('turnByScreen: tunables reach the attention, the delay reaches the typing', () => {
  const t = turnByScreen({ enterDelayMs: 300, pasteEnterDelayMs: 400, idleMs: 6000, burstBytes: 64, bel: false })
  assert.deepEqual(t.attention, { idle: true, bel: false, idleMs: 6000, burstBytes: 64 })
  assert.deepEqual(t.typing!.submit('oi'), [{ data: 'oi' }, { data: ENTER, waitMs: 300 }])
  assert.deepEqual(t.typing!.submit('a\r\nb'), [{ data: `${PASTE_START}a\rb${PASTE_END}` }, { data: ENTER, waitMs: 400 }])
})

test('the codex typing can be declared with the kit (same chunks on a non-Windows platform)', () => {
  const kit = cliTyping({ enterDelayMs: 300, pasteEnterDelayMs: 400 })
  for (const text of ['oi', 'a\nb\nc']) assert.deepEqual(kit.submit(text), codexTyping('linux').submit(text))
})

test('turnByReport: heuristics off, as claude', () => {
  assert.deepEqual(turnByReport().attention, { idle: false, bel: false })
})

test('the screen heuristic really reads a quiet turn as done and a bare BEL as waiting', () => {
  const { attention } = turnByScreen({ idleMs: 100, burstBytes: 4 })
  const a = new AttentionState(attention)
  a.input('go\r')
  a.output('working...', 0)
  const due = a.dueAt()
  assert.equal(due, 100)
  assert.equal(a.poll(due!), true)
  assert.equal(a.value, 'done')
  const b = new AttentionState(attention)
  b.output('\x07', 0)
  assert.equal(b.value, 'waiting')
})
