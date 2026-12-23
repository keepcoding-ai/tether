// The app's side of the health proof: which executable runs from a versioned install and when the file is written.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { HEALTH_STEPS, HealthProof, installedVersion, isProven } from '../../src/update/health.ts'
import { healthPath } from '../../src/update/layout.ts'

const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

function setup(current = true): { root: string; exe: string } {
  const root = mkdtempSync(join(tmpdir(), 'tether-health-'))
  roots.push(root)
  mkdirSync(join(root, 'versions', '0.2.0'), { recursive: true })
  if (current) writeFileSync(join(root, 'current.json'), '{"current":"0.2.0"}')
  return { root, exe: join(root, 'versions', '0.2.0', 'tether.exe') }
}

describe('update health', () => {
  test('only <root>/versions/<v>/<exe> beside a current.json is a versioned install', () => {
    const { root, exe } = setup()
    assert.deepEqual(installedVersion(exe), { root, version: '0.2.0' })
    assert.equal(installedVersion(join(root, 'tether.exe')), undefined)
    assert.equal(installedVersion(join(root, 'versions', 'latest', 'tether.exe')), undefined)
    assert.equal(installedVersion(setup(false).exe), undefined)
  })

  test('the file is written when the last of the four steps comes, not before', async () => {
    const { root, exe } = setup()
    const proof = new HealthProof(exe)
    for (const step of HEALTH_STEPS.slice(0, -1)) {
      await proof.mark(step)
      await proof.mark(step)
      assert.equal(await isProven(root, '0.2.0'), false, step)
    }
    await proof.mark(HEALTH_STEPS.at(-1)!)
    assert.equal(await isProven(root, '0.2.0'), true)
    const written = readFileSync(healthPath(root, '0.2.0'), 'utf8')
    await proof.mark('daemon')
    assert.equal(readFileSync(healthPath(root, '0.2.0'), 'utf8'), written)
  })

  test('a normal install gets no file', async () => {
    const { root, exe } = setup(false)
    const proof = new HealthProof(exe)
    for (const step of HEALTH_STEPS) await proof.mark(step)
    assert.equal(existsSync(join(root, 'health')), false)
  })

  test('a proof that does not read, or names another version, is none', async () => {
    const { root } = setup()
    mkdirSync(join(root, 'health'))
    for (const text of ['', '{"version":"0.2', 'null', '{"version":"0.1.0"}']) {
      writeFileSync(healthPath(root, '0.2.0'), text)
      assert.equal(await isProven(root, '0.2.0'), false, text)
    }
  })
})
