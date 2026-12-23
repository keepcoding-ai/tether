// What the window's fault list reads: one registry folder written by Electron main and by tetherd.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFaultStore } from '../../src/core/faults-store.ts'
import { faultsDir } from '../../src/core/faults-capture.ts'

test('the list of one process shows what the others recorded, the most recent first', async () => {
  const dir = faultsDir(mkdtempSync(join(tmpdir(), 'faults-list-')))
  let at = Date.parse('2026-01-01T10:00:00Z')
  const now = (): number => (at += 1000)
  const main = createFaultStore({ dir, now, env: {} })
  const daemon = createFaultStore({ dir, now, env: {} })
  assert.deepEqual(await main.list(), [])
  await main.record({ kind: 'uncaught', source: 'main', message: 'first' })
  await daemon.record({ kind: 'error', source: 'daemon', message: 'second' })
  assert.deepEqual((await main.list()).map(f => f.source), ['daemon', 'main'])
})
