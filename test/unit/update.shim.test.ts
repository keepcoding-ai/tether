// TETHER_CLI in a versioned install (src/update/shim.ts): a path outside versions/ that runs the current version's CLI, so a
// pane born before an update still has it after cleanup.ts removed the version it was born in.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { cliScript } from '../../src/core/tab-env.ts'
import { removeOldVersions } from '../../src/update/cleanup.ts'
import { versionDir, writeCurrent } from '../../src/update/layout.ts'
import { installedCodeVersion, stableCliScript } from '../../src/update/shim.ts'

const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true, maxRetries: 10 }) })

const cliOf = (root: string, version: string): string => join(versionDir(root, version), 'resources', 'app.asar.unpacked', 'bin', 'tether.mjs')

/** An install whose CLIs say their version and arguments, and exit with 7. */
async function install(versions: string[], current: string): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'tether shim ção-'))
  roots.push(root)
  for (const v of versions) {
    mkdirSync(join(cliOf(root, v), '..'), { recursive: true })
    writeFileSync(cliOf(root, v), `process.stdout.write(JSON.stringify(['${v}', ...process.argv.slice(2)])); process.exitCode = 7\n`)
  }
  await writeCurrent(root, { current, confirmed: current, bad: [] })
  return root
}

const run = (cli: string, ...args: string[]): { out: unknown; status: number | null } => {
  const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
  return { out: r.stdout ? JSON.parse(r.stdout) as unknown : r.stderr, status: r.status }
}

test('the pane keeps its CLI after updates and after the version it was born in is removed', async () => {
  const root = await install(['0.1.0'], '0.1.0')
  const cli = stableCliScript(cliOf(root, '0.1.0'))
  assert.equal(cli, join(root, 'bin', 'tether.mjs'))
  assert.deepEqual(run(cli, 'focus', 'a b'), { out: ['0.1.0', 'focus', 'a b'], status: 7 })

  for (const v of ['0.2.0', '0.3.0']) {
    mkdirSync(join(cliOf(root, v), '..'), { recursive: true })
    writeFileSync(cliOf(root, v), `process.stdout.write(JSON.stringify(['${v}', ...process.argv.slice(2)]))\n`)
  }
  await writeCurrent(root, { current: '0.3.0', previous: '0.2.0', confirmed: '0.3.0', bad: [] })
  assert.deepEqual(await removeOldVersions({ root, running: [], commandLines: async () => [] }), ['0.1.0'])
  assert.equal(existsSync(versionDir(root, '0.1.0')), false)
  assert.deepEqual(run(cli, 'usage'), { out: ['0.3.0', 'usage'], status: 0 })
})

test('a current version with no CLI falls back to the previous one', async () => {
  const root = await install(['0.1.0'], '0.1.0')
  const cli = stableCliScript(cliOf(root, '0.1.0'))
  await writeCurrent(root, { current: '0.2.0', previous: '0.1.0', bad: [] })
  assert.deepEqual(run(cli).out, ['0.1.0'])
})

test('an outdated stand-in is rewritten', async () => {
  const root = await install(['0.1.0'], '0.1.0')
  mkdirSync(join(root, 'bin'))
  writeFileSync(join(root, 'bin', 'tether.mjs'), 'old\n')
  assert.notEqual(readFileSync(stableCliScript(cliOf(root, '0.1.0')), 'utf8'), 'old\n')
})

test('outside a versioned install the script itself is the path', async () => {
  const root = await install(['0.1.0'], '0.1.0')
  const loose = join(root, 'elsewhere', 'bin', 'tether.mjs')
  assert.equal(installedCodeVersion(cliOf(root, '0.1.0')), '0.1.0')
  assert.equal(installedCodeVersion(loose), undefined)
  assert.equal(stableCliScript(loose), loose)
  const bare = mkdtempSync(join(tmpdir(), 'tether-shim-bare-'))
  roots.push(bare)
  assert.equal(stableCliScript(cliOf(bare, '0.1.0')), cliOf(bare, '0.1.0')) // no current.json: not an install
  assert.equal(existsSync(join(bare, 'bin')), false)
  assert.equal(cliScript(), join(import.meta.dirname, '..', '..', 'bin', 'tether.mjs'))
})
