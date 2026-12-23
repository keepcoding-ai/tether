// The launcher over a versioned install in a temp folder: the proof, the way back and what a dead launcher leaves. The app is
// a fake process on a fake clock; only the entry's own test starts a node, on versions that hold no executable.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { HEALTH_TIMEOUT_MS, launch, type LauncherDeps } from '../../src/update/launcher.ts'
import { currentPath, healthPath, LayoutError, lockPath, readCurrent, writeCurrent, type Current } from '../../src/update/layout.ts'
import { acquireUpdateLock } from '../../src/update/stage.ts'

const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

async function setup(current?: Partial<Current>, versions = ['0.1.0', '0.2.0']): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'tether-launcher-'))
  roots.push(root)
  for (const v of versions) mkdirSync(join(root, 'versions', v), { recursive: true })
  if (current) await writeCurrent(root, { current: '0.2.0', bad: [], ...current })
  return root
}

const UPDATED: Partial<Current> = { current: '0.2.0', previous: '0.1.0', confirmed: '0.1.0' }

/** When, after its start, a version writes its proof and when its process ends; never, when left out. */
interface Behaviour { proves?: number; exits?: number; code?: number | null; throws?: boolean }
interface Fake { version: string; born: number; released: boolean; killed: boolean; end: (code?: number | null) => void }

function prove(root: string, version: string): void {
  mkdirSync(dirname(healthPath(root, version)), { recursive: true })
  writeFileSync(healthPath(root, version), JSON.stringify({ version }))
}

function world(root: string, behaviours: Record<string, Behaviour> = {}) {
  let time = 0
  const apps: Fake[] = []
  const logs: string[] = []
  const told: string[] = []
  const tick = (): void => {
    for (const app of apps) {
      const { proves, exits, code = 1 } = behaviours[app.version] ?? {}
      if (proves !== undefined && time - app.born >= proves) prove(root, app.version)
      if (exits !== undefined && time - app.born >= exits) app.end(code)
    }
  }
  const deps: LauncherDeps = {
    root,
    now: () => time,
    sleep: async ms => { time += ms; tick() },
    log: m => logs.push(m),
    spawn: (folder, unwritable) => {
      if (unwritable) told.push(basename(folder))
      const version = basename(folder)
      assert.equal(folder, join(root, 'versions', version))
      if (behaviours[version]?.throws) throw new Error('spawn ENOENT')
      let end!: Fake['end']
      const exited = new Promise<number | null | undefined>(resolve => { end = resolve })
      const app: Fake = { version, born: time, released: false, killed: false, end }
      apps.push(app)
      return { exited, kill: () => { app.killed = true; end() }, release: () => { app.released = true } }
    },
  }
  return { deps, apps, logs, told, spawned: () => apps.map(a => a.version), elapsed: () => time }
}

const state = async (root: string): Promise<Current> => (await readCurrent(root))!
/** A launcher that dies while it watches: the machine went down, or someone ended it. */
const dying = (deps: LauncherDeps): LauncherDeps => ({ ...deps, sleep: async () => { throw new Error('launcher died') } })

describe('update launcher', () => {
  test('a proof in time confirms the version and leaves it running', async () => {
    const root = await setup(UPDATED)
    const w = world(root, { '0.2.0': { proves: 3000 } })
    assert.deepEqual(await launch(w.deps), { version: '0.2.0', result: 'confirmed' })
    assert.deepEqual(await state(root), { current: '0.2.0', previous: '0.1.0', confirmed: '0.2.0', attempts: 0, bad: [] })
    assert.deepEqual(w.spawned(), ['0.2.0'])
    assert.deepEqual([w.apps[0]!.released, w.apps[0]!.killed], [true, false])
    assert.equal(existsSync(lockPath(root)), false)
  })

  test('a confirmed version is opened and not watched', async () => {
    const root = await setup({ previous: '0.1.0', confirmed: '0.2.0' })
    const before = readFileSync(currentPath(root), 'utf8')
    const w = world(root)
    assert.deepEqual(await launch(w.deps), { version: '0.2.0', result: 'opened' })
    assert.equal(w.elapsed(), 0)
    assert.equal(readFileSync(currentPath(root), 'utf8'), before)
  })

  test('no proof in time: the app is ended, the version marked bad and the previous one opened', async () => {
    const root = await setup(UPDATED)
    const w = world(root)
    assert.deepEqual(await launch(w.deps), { version: '0.1.0', result: 'reverted' })
    assert.ok(w.elapsed() >= HEALTH_TIMEOUT_MS)
    const { failure, ...rest } = await state(root)
    assert.deepEqual(rest, { current: '0.1.0', confirmed: '0.1.0', attempts: 0, bad: ['0.2.0'] })
    assert.deepEqual([failure?.version, failure?.reason], ['0.2.0', 'timeout'])
    assert.deepEqual(w.spawned(), ['0.2.0', '0.1.0'])
    assert.deepEqual([w.apps[0]!.killed, w.apps[1]!.killed, w.apps[1]!.released], [true, false, true])
  })

  test('an app that ends, or does not start, before its proof is reverted at once', async () => {
    for (const behaviour of [{ exits: 1000 }, { throws: true }]) {
      const root = await setup(UPDATED)
      const w = world(root, { '0.2.0': behaviour })
      assert.deepEqual(await launch(w.deps), { version: '0.1.0', result: 'reverted' })
      assert.ok(w.elapsed() < HEALTH_TIMEOUT_MS)
      assert.deepEqual((await state(root)).bad, ['0.2.0'])
      assert.equal((await state(root)).failure?.reason, 'exit')
      assert.equal(w.apps.some(a => a.killed), false)
    }
  })

  test('a clean quit before the proof counts nothing and reverts nothing', async () => {
    const root = await setup({ ...UPDATED, attempts: 1 })
    for (let i = 0; i < 3; i++) {
      const w = world(root, { '0.2.0': { exits: 1000, code: 0 } })
      assert.deepEqual(await launch(w.deps), { version: '0.2.0', result: 'closed' })
      assert.deepEqual(await state(root), { ...UPDATED, attempts: 1, bad: [] })
      assert.deepEqual(w.spawned(), ['0.2.0'])
    }
  })

  test('a process ended by a signal is a failure', async () => {
    const root = await setup(UPDATED)
    assert.deepEqual(await launch(world(root, { '0.2.0': { exits: 1000, code: null } }).deps), { version: '0.1.0', result: 'reverted' })
  })

  test('a proof written just before the app ends counts', async () => {
    const root = await setup(UPDATED)
    const w = world(root, { '0.2.0': { proves: 500, exits: 500 } })
    assert.deepEqual(await launch(w.deps), { version: '0.2.0', result: 'confirmed' })
  })

  test('two opens left unjudged, then the third goes back without opening the version', async () => {
    const root = await setup(UPDATED)
    for (const attempts of [1, 2]) {
      await assert.rejects(launch(dying(world(root).deps)), /launcher died/)
      assert.equal((await state(root)).attempts, attempts)
      assert.equal((await state(root)).current, '0.2.0')
    }
    const w = world(root)
    assert.deepEqual(await launch(w.deps), { version: '0.1.0', result: 'reverted' })
    assert.deepEqual(w.spawned(), ['0.1.0'])
    assert.deepEqual((await state(root)).bad, ['0.2.0'])
    assert.equal((await state(root)).failure?.reason, 'unconfirmed')
  })

  test('a proof the dead launcher did not see confirms at the next open', async () => {
    const root = await setup({ ...UPDATED, attempts: 2 })
    prove(root, '0.2.0')
    const w = world(root)
    assert.deepEqual(await launch(w.deps), { version: '0.2.0', result: 'opened' })
    assert.deepEqual(await state(root), { current: '0.2.0', previous: '0.1.0', confirmed: '0.2.0', attempts: 0, bad: [] })
  })

  test('a proof from before the first watched open does not count', async () => {
    const root = await setup(UPDATED)
    prove(root, '0.2.0')
    assert.deepEqual(await launch(world(root).deps), { version: '0.1.0', result: 'reverted' })
    assert.equal(existsSync(healthPath(root, '0.2.0')), false)
  })

  test('with no previous to go back to, the version stays open and the failure is recorded', async () => {
    for (const current of [{}, { previous: '0.0.9' }, { previous: '0.1.0', bad: ['0.1.0'] }]) {
      for (const behaviour of [{}, { exits: 1000 }]) {
        const root = await setup(current)
        const w = world(root, { '0.2.0': behaviour })
        assert.deepEqual(await launch(w.deps), { version: '0.2.0', result: 'unproven' })
        const after = await state(root)
        assert.equal(after.current, '0.2.0')
        assert.deepEqual(after.bad, current.bad ?? [])
        assert.equal(after.failure?.version, '0.2.0')
        assert.deepEqual(w.spawned(), ['0.2.0'])
        assert.deepEqual([w.apps[0]!.killed, w.apps[0]!.released], [false, true])
      }
    }
  })

  test('with no previous, after two opens it is just opened', async () => {
    const root = await setup({ attempts: 2 })
    const w = world(root)
    assert.deepEqual(await launch(w.deps), { version: '0.2.0', result: 'unproven' })
    assert.equal(w.elapsed(), 0)
    assert.equal((await state(root)).failure?.reason, 'unconfirmed')
    assert.deepEqual(w.spawned(), ['0.2.0'])
  })

  test('a current.json with no attempts nor confirmed is read and put on probation', async () => {
    const root = await setup()
    writeFileSync(currentPath(root), '{"current":"0.2.0","previous":"0.1.0"}')
    assert.deepEqual(await launch(world(root, { '0.2.0': { proves: 1000 } }).deps), { version: '0.2.0', result: 'confirmed' })
    assert.deepEqual(await state(root), { current: '0.2.0', previous: '0.1.0', confirmed: '0.2.0', attempts: 0, bad: [] })
  })

  test('the temp files of an interrupted write change nothing', async () => {
    const root = await setup(UPDATED)
    for (const pid of [1, process.pid]) writeFileSync(`${currentPath(root)}.${pid}.tmp`, '{"current":"0.')
    assert.deepEqual(await launch(world(root).deps), { version: '0.1.0', result: 'reverted' })
    assert.equal((await state(root)).current, '0.1.0')
    assert.equal(readdirSync(root).includes(`current.json.${process.pid}.tmp`), false)
  })

  test('the switch left in pending is made before the open', async () => {
    const root = await setup({ current: '0.1.0', confirmed: '0.1.0', pending: '0.2.0' })
    const w = world(root, { '0.2.0': { proves: 1000 } })
    assert.deepEqual(await launch(w.deps), { version: '0.2.0', result: 'confirmed' })
    assert.deepEqual(await state(root), { current: '0.2.0', previous: '0.1.0', confirmed: '0.2.0', attempts: 0, bad: [] })
  })

  test('a pending version that failed here, or is not there, is dropped', async () => {
    for (const over of [{ pending: '0.2.0', bad: ['0.2.0'] }, { pending: '0.9.0' }]) {
      const root = await setup({ current: '0.1.0', confirmed: '0.1.0', ...over })
      const w = world(root)
      assert.deepEqual(await launch(w.deps), { version: '0.1.0', result: 'opened' })
      assert.equal((await state(root)).pending, undefined)
      assert.equal(w.logs.length, 1)
    }
  })

  test('a second open while the version is watched opens it and counts nothing', async () => {
    const root = await setup(UPDATED)
    const first = world(root, { '0.2.0': { proves: 1000 } })
    const second = world(root)
    let other: Awaited<ReturnType<typeof launch>> | undefined
    const sleep = first.deps.sleep!
    await launch({ ...first.deps, sleep: async ms => {
      other ??= await launch(second.deps)
      assert.equal((await state(root)).attempts, 1)
      await sleep(ms)
    } })
    assert.deepEqual(other, { version: '0.2.0', result: 'opened' })
    assert.deepEqual(second.spawned(), ['0.2.0'])
    assert.equal((await state(root)).confirmed, '0.2.0')
  })

  test('with the update lock taken nothing is written', async () => {
    const root = await setup({ current: '0.1.0', pending: '0.2.0', attempts: 2 })
    const before = readFileSync(currentPath(root), 'utf8')
    const release = await acquireUpdateLock(root)
    assert.deepEqual(await launch(world(root).deps), { version: '0.1.0', result: 'opened' })
    assert.equal(readFileSync(currentPath(root), 'utf8'), before)
    await release()
  })

  test('a current.json that cannot be written: the last confirmed version opens and is told so', async () => {
    for (const over of [UPDATED, { current: '0.1.0', confirmed: '0.1.0', pending: '0.2.0' }]) {
      const root = await setup(over)
      const before = readFileSync(currentPath(root), 'utf8')
      mkdirSync(`${currentPath(root)}.${process.pid}.tmp`) // the temp file of the write cannot be made
      const w = world(root)
      assert.deepEqual(await launch(w.deps), { version: '0.1.0', result: 'unwritable' })
      assert.deepEqual([w.spawned(), w.told, w.apps[0]!.released], [['0.1.0'], ['0.1.0'], true])
      assert.equal(readFileSync(currentPath(root), 'utf8'), before)
      assert.equal(existsSync(lockPath(root)), false)
    }
  })

  test('a lock that cannot be made opens the confirmed version too', async () => {
    const root = await setup(UPDATED)
    writeFileSync(join(root, 'staging'), 'a file where the folder goes')
    const w = world(root)
    assert.deepEqual(await launch(w.deps), { version: '0.1.0', result: 'unwritable' })
    assert.deepEqual(w.told, ['0.1.0'])
  })

  test('a failed version that cannot be recorded is ended and the confirmed one opened', async () => {
    const root = await setup(UPDATED)
    const w = world(root)
    const sleep = w.deps.sleep!
    const result = await launch({ ...w.deps, sleep: async ms => {
      mkdirSync(`${currentPath(root)}.${process.pid}.tmp`, { recursive: true })
      await sleep(ms)
    } })
    assert.deepEqual(result, { version: '0.1.0', result: 'unwritable' })
    assert.deepEqual([w.spawned(), w.told, w.apps[0]!.killed], [['0.2.0', '0.1.0'], ['0.1.0'], true])
  })

  test('a proven version that cannot be recorded stays open', async () => {
    const root = await setup(UPDATED)
    const w = world(root, { '0.2.0': { proves: 1000 } })
    const sleep = w.deps.sleep!
    const result = await launch({ ...w.deps, sleep: async ms => {
      mkdirSync(`${currentPath(root)}.${process.pid}.tmp`, { recursive: true })
      await sleep(ms)
    } })
    assert.deepEqual(result, { version: '0.2.0', result: 'confirmed' })
    assert.deepEqual([w.spawned(), w.apps[0]!.released], [['0.2.0'], true])
  })

  test('with no current.json there is nothing to open, and the lock is left free', async () => {
    const root = await setup()
    await assert.rejects(launch(world(root).deps), (e: unknown) => e instanceof LayoutError && e.code === 'missing')
    assert.equal(existsSync(lockPath(root)), false)
  })

  test('the entry reverts a version whose executable is not there', async () => {
    const root = await setup(UPDATED)
    const entry = join(import.meta.dirname, '../../src/update/launcher-main.ts')
    assert.equal(spawnSync(process.execPath, [entry]).status, 2)
    assert.equal(spawnSync(process.execPath, [entry, root], { timeout: 30_000 }).status, 0)
    assert.equal((await state(root)).current, '0.1.0')
    assert.deepEqual((await state(root)).bad, ['0.2.0'])
    assert.match(readFileSync(join(root, 'launcher.log'), 'utf8'), /de volta para a 0\.1\.0/)
  })
})
