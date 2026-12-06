import { test } from 'node:test'
import assert from 'node:assert/strict'
import { systemNewTabOf } from '../../app/renderer/system-new-tab-rules.ts'

test('systemNewTabOf: a system desk that declared a hook diverts the "+"', () => {
  const run = () => {}
  assert.equal(systemNewTabOf('browser', new Map([['browser', run]])), run)
})

test('systemNewTabOf: other desks and no desk keep the generic empty pane', () => {
  const hooks = new Map([['browser', () => {}]])
  assert.equal(systemNewTabOf('queue-1', hooks), undefined)
  assert.equal(systemNewTabOf(undefined, hooks), undefined)
})
