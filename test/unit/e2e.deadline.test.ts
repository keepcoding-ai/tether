import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deadline, waitUntil } from '../e2e/deadline.ts'

const never = (): Promise<never> => new Promise(() => {})

test('deadline: a promise that never settles fails at the deadline, naming what it waited for', async () => {
  const t0 = Date.now()
  await assert.rejects(deadline(never(), 80, 'keyboard.press Escape'), /keyboard\.press Escape: no answer in 80 ms/)
  assert.ok(Date.now() - t0 < 1000, 'it did not wait for ever')
})

test('deadline: a promise that settles in time passes its result and its rejection through', async () => {
  assert.equal(await deadline(Promise.resolve(7), 1000, 'x'), 7)
  await assert.rejects(deadline(Promise.reject(new Error('boom')), 1000, 'x'), /boom/)
})

test('waitUntil: a condition that never comes fails and says which condition it was', async () => {
  const t0 = Date.now()
  await assert.rejects(waitUntil(async () => 1 + 1 === 3, 250), /condition not met in 250 ms: async \(\) => 1 \+ 1 === 3/)
  assert.ok(Date.now() - t0 < 2000)
  await assert.rejects(waitUntil(() => false, 150, 'the palette closes'), /the palette closes/)
})

test('waitUntil: a check that hangs counts against the same deadline', async () => {
  const t0 = Date.now()
  await assert.rejects(waitUntil(never, 150, 'the page answers'), /the page answers/)
  assert.ok(Date.now() - t0 < 2500)
})

test('waitUntil: returns as soon as the condition is true', async () => {
  let n = 0
  await waitUntil(() => ++n >= 3, 5000)
  assert.equal(n, 3)
})
