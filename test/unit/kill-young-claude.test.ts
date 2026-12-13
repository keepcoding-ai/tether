// The e2e cleanup never kills a Claude younger than MIN_AGENT_AGE_MS (a boot strike writes fullscreenAutoDisabled into the
// real ~/.claude.json), and the fullscreen canary counts only a mark written during its own run.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { claudesUnder, youngClaudeWaitMs, type TreeProc } from '../kill.ts'
import { markFromThisRun } from '../e2e/fullscreen-canary.ts'
import { MIN_AGENT_AGE_MS } from '../../src/daemon/protocol.ts'

test('youngClaudeWaitMs: no Claude, no wait; waits only for the youngest; capped at the minimum age', () => {
  assert.equal(youngClaudeWaitMs([]), 0)
  assert.equal(youngClaudeWaitMs([MIN_AGENT_AGE_MS + 5000, MIN_AGENT_AGE_MS]), 0)
  assert.equal(youngClaudeWaitMs([60_000, 3_000]), MIN_AGENT_AGE_MS - 3_000)
  assert.equal(youngClaudeWaitMs([0]), MIN_AGENT_AGE_MS)
  assert.equal(youngClaudeWaitMs([-500]), MIN_AGENT_AGE_MS)
})

test('claudesUnder: only descendants of the root, claude images or node running claude', () => {
  const p = (pid: number, ppid: number, name: string, cmd = name, ageMs = 1000): TreeProc => ({ pid, ppid, name, cmd, ageMs })
  const procs = [
    p(10, 1, 'tether-ptyd.exe'),
    p(11, 10, 'conpty.exe'), p(12, 11, 'claude.exe'), p(13, 11, 'node.exe', 'node C:/x/@anthropic-ai/claude-code/cli.js'),
    p(14, 11, 'node.exe', 'node server.js'), p(15, 12, 'bash.exe'),
    p(20, 1, 'claude.exe'), // the person's own Claude, outside the tree
  ]
  assert.deepEqual(claudesUnder(10, procs).map((c) => c.pid).sort(), [12, 13])
  assert.deepEqual(claudesUnder(99, procs), [])
})

test('markFromThisRun: only a mark written during the run counts', () => {
  const startMs = Date.parse('2026-12-13T10:00:00Z')
  const old = { at: '2026-12-12T10:00:00Z' }
  assert.equal(markFromThisRun(undefined, { startMs, markAtStart: undefined }), false)
  assert.equal(markFromThisRun(old, { startMs, markAtStart: old }), false, 'older mark predates the run')
  assert.equal(markFromThisRun({ at: '2026-12-13T10:00:05Z' }, { startMs, markAtStart: old }), true, 'restamped during the run')
  assert.equal(markFromThisRun(old, { startMs, markAtStart: undefined }), true, 'appeared during the run')
  assert.equal(markFromThisRun({ at: 'garbage' }, { startMs, markAtStart: old }), true, 'unreadable time counts')
  assert.equal(markFromThisRun({ at: startMs - 60_000 }, { startMs, markAtStart: { at: startMs - 60_000 } }), false, 'numeric ms before the run')
  assert.equal(markFromThisRun({ at: startMs + 5_000 }, { startMs, markAtStart: old }), true, 'numeric ms after the run')
  assert.equal(markFromThisRun({ at: '2026-12-12T10:00:00Z' }, { startMs, markAtStart: old }), false, 'ISO string before the run')
})
