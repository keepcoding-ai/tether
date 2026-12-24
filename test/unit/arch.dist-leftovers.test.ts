// The Electron of node_modules is the dist the packages are made of: what it leaves behind (debug.log) must not be shipped.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const ROOT = join(import.meta.dirname, '../..')

test('the afterPack electron-builder.yml names takes debug.log out and nothing else', async () => {
  const hook = /^afterPack: (\S+)\r?$/m.exec(readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8'))?.[1]
  assert.ok(hook, 'electron-builder.yml names no afterPack')
  const { default: afterPack } = await import(pathToFileURL(join(ROOT, hook)).href) as { default: (context: { appOutDir: string }) => Promise<void> }
  const appOutDir = mkdtempSync(join(tmpdir(), 'tether-after-pack-'))
  try {
    for (const name of ['debug.log', 'tether.exe']) writeFileSync(join(appOutDir, name), 'x')
    await afterPack({ appOutDir })
    assert.equal(existsSync(join(appOutDir, 'debug.log')), false)
    assert.equal(existsSync(join(appOutDir, 'tether.exe')), true)
    await afterPack({ appOutDir }) // a dist without it is fine
  } finally { rmSync(appOutDir, { recursive: true, force: true }) }
})
