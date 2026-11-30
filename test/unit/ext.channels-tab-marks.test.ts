// The marks of a channel's tab, decided from the numbers: none, only the ring, only the counter, both, 100 or more.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { channelTabMarks } from '../../extensions/channels/renderer/channel-tab-rules.ts'
import { countLabel } from '../../app/renderer/seal-rules.ts'

const n = (unread: number, toMe: number, asks = 0, owed = 0) => ({ unread, toMe, asks, owed })

test('channelTabMarks: nothing waits, no mark', () => {
  assert.deepEqual(channelTabMarks(n(0, 0)), [])
})

test('channelTabMarks: lines not for the person are only the quiet ring, with the count in its tip', () => {
  assert.deepEqual(channelTabMarks(n(1, 0)), [{ kind: 'unread', tip: '1 fala nova' }])
  assert.deepEqual(channelTabMarks(n(3, 0)), [{ kind: 'unread', tip: '3 falas novas' }])
})

test('channelTabMarks: lines for the person are only the counter (they are not also in the ring)', () => {
  assert.deepEqual(channelTabMarks(n(2, 2)), [{ kind: 'count', count: 2, tip: '2 novas para você' }])
  assert.deepEqual(channelTabMarks(n(1, 1)), [{ kind: 'count', count: 1, tip: '1 nova para você' }])
})

test('channelTabMarks: reactions that ask and polls owed count too, and speak in the tip when no line is for her', () => {
  const [count] = channelTabMarks(n(0, 0, 1, 2))
  assert.equal(count?.kind, 'count')
  assert.equal(count?.kind === 'count' && count.count, 3)
  assert.equal(count?.kind === 'count' && count.tip, '1 reação pede você · 2 enquetes esperam o seu voto')
  const withLine = channelTabMarks(n(1, 1, 1, 0))
  assert.deepEqual(withLine, [{ kind: 'count', count: 2, tip: '1 nova para você' }])
})

test('channelTabMarks: both marks when lines for everyone and a call for her wait together', () => {
  assert.deepEqual(channelTabMarks(n(5, 2, 1, 0)), [
    { kind: 'unread', tip: '3 falas novas' },
    { kind: 'count', count: 3, tip: '2 novas para você' },
  ])
})

test('channelTabMarks: 100 or more keeps the real number; the core caps the text at "99+" like the old counter', () => {
  const [count] = channelTabMarks(n(150, 150))
  assert.equal(count?.kind === 'count' && count.count, 150)
  assert.equal(countLabel(99), '99')
  assert.equal(countLabel(100), '99+')
  assert.equal(countLabel(150), '99+')
})
