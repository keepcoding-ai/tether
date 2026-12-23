// The app's side of the health proof: which executable runs from a versioned install and when the file is written.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { HEALTH_STEPS, HealthProof, installedVersion, isProven, unadopted, VERIFY_TIMEOUT_MS, type HealthChecks } from '../../src/update/health.ts'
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
  test('only <root>/versions/<v>/<exe> beside a current.json is a versioned install', async () => {
    const { root, exe } = setup()
    assert.deepEqual(await installedVersion(exe), { root, version: '0.2.0' })
    assert.equal(await installedVersion(join(root, 'tether.exe')), undefined)
    assert.equal(await installedVersion(join(root, 'versions', 'latest', 'tether.exe')), undefined)
    assert.equal(await installedVersion(setup(false).exe), undefined)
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

  test('only a live run named after a slot, and not running on it, is left to adopt', () => {
    const slots = [
      { slotId: 'a', status: 'running', ptyHost: true },
      { slotId: 'b', status: 'starting' },
      { slotId: 'c', status: 'exited' },
      { slotId: 'd', status: 'running' },
    ] as const
    const runs = [{ name: 'a' }, { name: 'b' }, { name: 'c', exit: { code: 0 } }, { name: 'd' }, { name: 'tether-probe' }]
    assert.deepEqual(unadopted(runs, slots), ['b', 'd'])
    assert.deepEqual(unadopted([], slots), [])
  })

  const clock = () => {
    let time = 0
    return { now: () => time, sleep: async (ms: number) => { time += ms } }
  }

  test('the panes are waited for, then the probe runs, and the file is written', async () => {
    const { root, exe } = setup()
    const proof = new HealthProof(exe)
    await proof.mark('window')
    await proof.mark('daemon')
    let lists = 0
    let probes = 0
    const checks: HealthChecks = {
      hostRuns: async () => [{ name: 'a' }],
      slots: async () => [{ slotId: 'a', ...(++lists < 3 ? { status: 'starting' as const } : { status: 'running' as const, ptyHost: true as const }) }],
      probe: async () => { assert.equal(lists, 3); probes++ },
    }
    const time = clock()
    await Promise.all([proof.verify(checks, time), proof.verify(checks, time)])
    assert.deepEqual([lists, probes], [3, 1])
    assert.equal(await isProven(root, '0.2.0'), true)
    await proof.verify(checks, time)
    assert.equal(lists, 3)
  })

  test('a pane never adopted, or a probe that fails, leaves no file', async () => {
    for (const [status, probes] of [['starting', 0], ['running', 121]] as const) {
      const { root, exe } = setup()
      const logs: string[] = []
      const proof = new HealthProof(exe, m => logs.push(m))
      await proof.mark('window')
      await proof.mark('daemon')
      let tried = 0
      const time = clock()
      await proof.verify({
        hostRuns: async () => [{ name: 'a' }],
        slots: async () => [{ slotId: 'a', status, ptyHost: true }],
        probe: async () => { tried++; throw new Error('sem terminal') },
      }, time)
      assert.equal(tried, probes)
      assert.ok(time.now() >= VERIFY_TIMEOUT_MS)
      assert.equal(await isProven(root, '0.2.0'), false)
      assert.match(logs.at(-1)!, status === 'starting' ? /não adotados: a/ : /sem terminal/)
    }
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
