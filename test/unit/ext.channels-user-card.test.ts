// Who a user is beside its name (extensions/channels/renderer/user-rules.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { userTag } from '../../extensions/channels/renderer/user-rules.ts'

test('the tag says the type and the id, cut at 8 only when longer than 20', () => {
  assert.equal(userTag({ type: 'human', id: 'gugac' }), 'humano · gugac')
  assert.equal(userTag({ type: 'soul', id: '3f9a1c20-aaaa-bbbb' }), 'soul · 3f9a1c20-aaaa-bbbb')
  assert.equal(userTag({ type: 'agent', id: '12345678901234567890' }), 'agente · 12345678901234567890')
  assert.equal(userTag({ type: 'agent', id: '123456789012345678901' }), 'agente · 12345678…')
})
