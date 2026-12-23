// The zip an install updates from, and what the checker keeps in state.json for apply to find it: the manifest's assets, and
// the apply record it must not overwrite.
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { pickAsset } from '../../src/update/asset.ts'
import { UpdateChecker } from '../../src/update/checker.ts'
import type { Asset } from '../../src/update/manifest.ts'
import { readUpdateState, updateStatePath, updateUpdateState, type UpdateApply } from '../../src/update/state.ts'

const asset = (name: string): Asset => ({ name, url: `https://example.invalid/${name}`, size: 10, sha256: 'a'.repeat(64) })
const ASSETS = ['tether-0.2.0-win-x64.exe', 'tether-0.2.0-win-x64-node.exe', 'tether-0.2.0-win-x64-node.zip', 'tether-0.2.0-win-x64.zip'].map(asset)

const homes: string[] = []
after(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }) })

describe('update asset', () => {
  const pick = (node: boolean, assets = ASSETS, arch = 'x64'): string | undefined => pickAsset(assets, { node, platform: 'win32', arch })?.name

  test('the zip of the system, the -node one only for an install that carries node', () => {
    assert.equal(pick(false), 'tether-0.2.0-win-x64.zip')
    assert.equal(pick(true), 'tether-0.2.0-win-x64-node.zip')
  })

  test('no fallback to the other variant, to an installer or to another architecture', () => {
    assert.equal(pick(true, ASSETS.filter(a => !a.name.endsWith('-node.zip'))), undefined)
    assert.equal(pick(false, ASSETS.filter(a => !a.name.endsWith('x64.zip'))), undefined)
    assert.equal(pick(false, ASSETS, 'arm64'), undefined)
    assert.equal(pick(false, []), undefined)
  })
})

test('the checker records the assets and keeps the apply record', async () => {
  const home = mkdtempSync(join(tmpdir(), 'tether-update-asset-'))
  homes.push(home)
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const bytes = Buffer.from(JSON.stringify({ sequence: 1, version: '0.2.0', assets: ASSETS }))
  const signature = sign(null, bytes, privateKey).toString('base64')
  const checker = new UpdateChecker({
    home, current: '0.1.0', channel: () => 'stable', url: () => 'https://example.invalid/stable.json', fromSource: false,
    publicKeys: [publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')],
    fetch: async url => ({ ok: true, status: 200, arrayBuffer: async () => new Uint8Array(url.endsWith('.sig') ? Buffer.from(signature) : bytes).buffer }),
  })
  await checker.checkNow()
  const path = updateStatePath(home)
  assert.deepEqual((await readUpdateState(path))?.result.assets, ASSETS)

  const apply: UpdateApply = { root: home, from: '0.1.0', version: '0.2.0', asset: ASSETS[3]!, mode: 'when-idle', step: 'waiting', at: new Date().toISOString() }
  await updateUpdateState(path, before => before && { ...before, apply })
  await checker.checkNow()
  assert.deepEqual((await readUpdateState(path))?.apply, apply)
})
