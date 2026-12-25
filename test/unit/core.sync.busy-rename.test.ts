// Windows refuses the rename over a file that another process has open for reading (EPERM/EBUSY/EACCES), for a moment. The
// sync writes sync-state.json while tetherd (`isSent`) and the app (the waiting panes) read it: the write tries again.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'

test('a state file held by a reader for a moment is written all the same', async (t) => {
  const real = fs.renameSync
  let refusals = 2
  let refused = 0
  t.mock.method(fs, 'renameSync', (from: string, to: string) => {
    if (basename(to) === 'sync-state.json' && refused < refusals) { refused++; throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' }) }
    real(from, to)
  })
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  // Imported after the mock: the atomic writer keeps the rename it saw when it was loaded.
  const { requestImport, STATE_FILE } = await import('../../src/core/sync/engine.ts')
  const home = fs.mkdtempSync(join(tmpdir(), 'tether-sync-busy-'))
  t.after(() => { fs.rmSync(home, { recursive: true, force: true }) })
  requestImport(home)
  assert.equal(refused, refusals, 'the rename was refused')
  assert.equal((JSON.parse(fs.readFileSync(join(home, STATE_FILE), 'utf8')) as { needsImport?: boolean }).needsImport, true)
  assert.deepEqual(fs.readdirSync(home), [STATE_FILE], 'no temporary file left')
})
