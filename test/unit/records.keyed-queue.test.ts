import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createKeyedQueue } from '../../app/shared/records/keyed-queue.ts'

const tick = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

test('same key runs in order, one at a time', async () => {
  const q = createKeyedQueue()
  const log: string[] = []
  const a = q('k', async () => { log.push('a1'); await tick(15); log.push('a2') })
  const b = q('k', async () => { log.push('b1') })
  await Promise.all([a, b])
  assert.deepEqual(log, ['a1', 'a2', 'b1'])
})

test('different keys do not wait for each other', async () => {
  const q = createKeyedQueue()
  const log: string[] = []
  const a = q('x', async () => { await tick(20); log.push('x') })
  const b = q('y', async () => { log.push('y') })
  await Promise.all([a, b])
  assert.deepEqual(log, ['y', 'x'])
})

test('a failure rejects its own task and the chain goes on', async () => {
  const q = createKeyedQueue()
  const bad = q('k', async () => { throw new Error('boom') })
  const ok = q('k', async () => 7)
  await assert.rejects(bad, /boom/)
  assert.equal(await ok, 7)
})
