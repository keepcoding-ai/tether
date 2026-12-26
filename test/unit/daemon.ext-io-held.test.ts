// `api.io` over a file another process has open: Windows refuses the rename meanwhile, and both facades wait for it.
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { createExecutorIo, fsIo } from '../../src/daemon/ext-io.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { hold } from './held-file.ts'

const windows = { skip: process.platform !== 'win32' && 'only Windows refuses it' }
const executor = createExecutor({ mode: 'inline' })
let root: string
before(() => { root = mkdtempSync(join(tmpdir(), 'tether-io-held-')) })
after(async () => { await executor.close(); rmSync(root, { recursive: true, force: true }) })

for (const [name, io] of [['fsIo', fsIo], ['the executor', createExecutorIo(executor)]] as const) {
  test(`${name}: writeTextAtomic goes through once a file held for a moment is let go; held for ever it fails, with the old text and no temp`, windows, async () => {
    const dir = mkdtempSync(join(root, 'd-'))
    const file = join(dir, 'a.json')
    writeFileSync(file, 'old')
    const probe = join(root, 'probe')
    const refused = (): void => { writeFileSync(probe, 'x'); assert.throws(() => { renameSync(probe, file) }, { code: 'EPERM' }) }

    const always = await hold(file, 'Delete')
    try {
      refused()
      await assert.rejects(io.writeTextAtomic(file, 'new'), { code: 'EPERM' })
    } finally { await always.release() }
    assert.deepEqual([readFileSync(file, 'utf8'), readdirSync(dir)], ['old', ['a.json']])

    const moment = await hold(file, 'Delete', 200)
    refused()
    await io.writeTextAtomic(file, 'new')
    await moment.release()
    assert.deepEqual([readFileSync(file, 'utf8'), readdirSync(dir)], ['new', ['a.json']])
  })
}
