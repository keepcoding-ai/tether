// efforts.learn.claude proves the words reached the agent by looking for a mark in the transcript. The mark must be
// part of the task (a task rewritten without the mark made the e2e wait 90 s for text that was delivered), and the
// core's typing must hand a long one-line task to the terminal whole: text, then Enter in a separate write.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { defaultTyping } from '../../src/daemon/door/typing.ts'
import { TASK, TASK_MARK } from '../e2e/learn-task.ts'

describe('efforts.learn task', () => {
  test('the transcript mark is a piece of the task, as typed', () => {
    assert.ok(TASK_MARK.length >= 20)
    assert.ok(TASK.includes(TASK_MARK), `mark "${TASK_MARK}" is not in the task`)
  })

  test('the core types a long one-line task whole (no paste brackets), then Enter apart', () => {
    const chunks = defaultTyping.submit(TASK)
    assert.deepEqual(chunks.map((c) => c.data), [TASK, '\r'])
    assert.ok((chunks[1]!.waitMs ?? 0) >= 150)
  })
})
