// The reading helpers of the channel pane (extensions/channels/renderer/reading-rules.ts) and the "Novas mensagens" row.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { firstUnreadSeq, isFarUp, jumpPill, speechAsMarkdown } from '../../extensions/channels/renderer/reading-rules.ts'
import { rowsOf } from '../../extensions/channels/renderer/view-model.ts'

const L = (seq: number, id: string, role: string, kind = 'message') => ({ seq, kind, from: { seat: id, id, role } }) as never
const SAY = (seq: number, id = 'a1', role = 'member', kind = 'message') => ({ seq, at: '2026-12-06T10:00:00', kind, from: { seat: id, id, name: id, role }, body: `fala ${seq}` }) as never

test('the line goes before the first unread speech of another member, never before hers or a notice', () => {
  const lines = [L(1, 'a1', 'member'), L(2, 'user', 'moderator'), L(3, 'tether', 'system', 'notice'), L(4, 'a1', 'member'), L(5, 'a2', 'owner')]
  assert.equal(firstUnreadSeq(lines, 1), 4)
  assert.equal(firstUnreadSeq(lines, 0), 1)
  assert.equal(firstUnreadSeq(lines, 5), undefined)
  assert.equal(firstUnreadSeq([L(2, 'user', 'moderator'), L(3, 'a1', 'member', 'reaction')], 0), undefined)
  assert.equal(firstUnreadSeq([L(7, 'a1', 'member', 'poll')], 3), 7)
  assert.equal(firstUnreadSeq([], 0), undefined)
})

test('rowsOf draws one "new" row right before that speech, after the day line, and none without newFrom', () => {
  const lines = [SAY(1), SAY(2), SAY(3)]
  const kinds = (newFrom?: number) => rowsOf(lines, { now: new Date('2026-12-06T12:00:00'), ...(newFrom !== undefined ? { newFrom } : {}) }).map(r => (r.kind === 'new' ? `new${r.seq}` : r.kind === 'say' ? `say${r.seq}` : r.kind))
  assert.deepEqual(kinds(), ['day', 'say1', 'say2', 'say3'])
  assert.deepEqual(kinds(2), ['day', 'say1', 'new2', 'say2', 'say3'])
  assert.deepEqual(kinds(1), ['day', 'new1', 'say1', 'say2', 'say3'])
})

test('the row after the line starts a new run (it is not "continued")', () => {
  const rows = rowsOf([SAY(1), SAY(2)], { now: new Date('2026-12-06T12:00:00'), newFrom: 2 })
  const second = rows.find(r => r.kind === 'say' && r.seq === 2)
  assert.equal(second?.kind === 'say' && second.continued, false)
})

test('the jump pill: hidden at the end, the count while scrolled up with unread, only the arrow when far above', () => {
  assert.deepEqual(jumpPill(true, 3, true), { show: false, count: 0 })
  assert.deepEqual(jumpPill(false, 3, false), { show: true, count: 3 })
  assert.deepEqual(jumpPill(false, 0, true), { show: true, count: 0 })
  assert.deepEqual(jumpPill(false, 0, false), { show: false, count: 0 })
})

test('far above the end means more than two screens below the view', () => {
  assert.equal(isFarUp(0, 500, 1400), false)
  assert.equal(isFarUp(0, 500, 1501), true)
  assert.equal(isFarUp(1000, 500, 1500), false)
  assert.equal(isFarUp(0, 0, 9000), false)
})

test('a speech as markdown: author, time, blank line, the body untouched', () => {
  const at = new Date(2026, 11, 6, 14, 5).toISOString()
  assert.equal(speechAsMarkdown({ body: 'olá\n- um\n- dois', at }, 'Knot'), '**Knot** · 14:05\n\nolá\n- um\n- dois')
  assert.equal(speechAsMarkdown({ body: 'x', at: 'não é data' }, 'Você'), '**Você**\n\nx')
})
