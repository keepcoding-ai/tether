// What a pane says when its conversation stayed on the other machine (app/renderer/elsewhere-rules.ts). Pure: no DOM.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { elsewhereNotice } from '../../app/renderer/elsewhere-rules.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

const slot = (over: Partial<SlotState> = {}): SlotState => ({ slotId: 'a', kind: 'claude', cwd: '/w', status: 'exited', ...over })

test('a marked agent guide says the conversation stayed on the other machine and that waking opens a new one', () => {
  const n = elsewhereNotice(slot({ conversationElsewhere: true }))!
  assert.match(n.asleep, /ficou na outra máquina/)
  assert.match(n.exited, /ficou na outra máquina/)
  assert.match(n.running, /ficou na outra máquina/)
  assert.match(n.start, /conversa nova/)
  for (const t of Object.values(n)) assert.doesNotMatch(t, /salva|de onde parou/)
})

test('no notice without the mark, nor on a shell', () => {
  assert.equal(elsewhereNotice(slot()), undefined)
  assert.equal(elsewhereNotice(slot({ kind: 'shell', conversationElsewhere: true })), undefined)
})
