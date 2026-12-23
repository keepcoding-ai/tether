// Apply over a versioned install in a temp folder, with staging, the handoff and the relaunch faked: the order of the steps,
// "quando pararem" and "Atualizar agora", what a failure undoes and what the next start resumes.
import assert from 'node:assert/strict'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { ApplyError, mustWait, Updater, type UpdaterDeps } from '../../src/update/apply.ts'
import { handoffPath, writeHandoff } from '../../src/update/handoff.ts'
import { lockPath, readCurrent, versionDir, writeCurrent, type Current } from '../../src/update/layout.ts'
import { StageError } from '../../src/update/stage.ts'
import { readUpdateState, updateStatePath, writeUpdateState, type UpdateState } from '../../src/update/state.ts'

const folders: string[] = []
after(() => { for (const f of folders) rmSync(f, { recursive: true, force: true }) })

const ASSET = { name: `tether-0.2.0-${process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux'}-${process.arch}.zip`, url: 'https://example.invalid/a.zip', size: 1, sha256: 'b'.repeat(64) }

interface World { root: string; home: string; calls: string[]; deps: UpdaterDeps; state(): Promise<UpdateState>; current(): Promise<Current> }

async function world(over: Partial<UpdaterDeps> = {}, current: Partial<Current> = {}): Promise<World> {
  const folder = mkdtempSync(join(tmpdir(), 'tether-apply-'))
  folders.push(folder)
  const root = join(folder, 'install')
  const home = join(folder, 'home')
  mkdirSync(versionDir(root, '0.1.0'), { recursive: true })
  await writeCurrent(root, { current: '0.1.0', confirmed: '0.1.0', bad: [], ...current })
  await writeUpdateState(updateStatePath(home), {
    v: 1, channel: 'stable', url: 'https://example.invalid/stable.json', current: '0.1.0',
    result: { kind: 'available', version: '0.2.0', assets: [ASSET] },
  })
  const calls: string[] = []
  const step = async (): Promise<string> => (await readUpdateState(updateStatePath(home)))?.apply?.step ?? '-'
  const deps: UpdaterDeps = {
    root, home, current: '0.1.0', nodeAsset: false,
    busy: () => false,
    stage: async o => { calls.push(`stage ${o.version} @${await step()}`); mkdirSync(versionDir(o.root, o.version), { recursive: true }) },
    holdDaemon: held => { calls.push(`hold ${held}`) },
    handoff: async to => { calls.push(`handoff ${to} @${await step()} current=${(await readCurrent(root))!.current}`) },
    relaunch: async () => { calls.push(`relaunch @${await step()} current=${(await readCurrent(root))!.current} lock=${existsSync(lockPath(root))}`) },
    sleep: () => new Promise(resolve => { setImmediate(resolve) }),
    ...over,
  }
  return { root, home, calls, deps, state: async () => (await readUpdateState(updateStatePath(home)))!, current: async () => (await readCurrent(root))! }
}

const until = async (ready: () => boolean): Promise<void> => { while (!ready()) await new Promise(resolve => { setImmediate(resolve) }) }

describe('update apply', () => {
  // Windows refuses a rename over an open file: a start-up read held state.json and the record stayed in "relaunching".
  test('state.json held open for longer than the usual retries is still written', async () => {
    const w = await world()
    const path = updateStatePath(w.home)
    const held = openSync(path, 'r')
    const release = setTimeout(() => closeSync(held), 1_500)
    try {
      await writeUpdateState(path, { ...await w.state(), current: '0.2.0' })
    } finally { clearTimeout(release); try { closeSync(held) } catch { /* already */ } }
    assert.equal((await w.state()).current, '0.2.0')
  })

  test('stages, passes the baton, switches and relaunches, each step on disk and the lock free for the launcher', async () => {
    const w = await world()
    const done = await new Updater(w.deps).apply({ by: 'person', mode: 'now' })
    assert.equal(done.step, 'relaunching')
    assert.deepEqual(w.calls, [
      'stage 0.2.0 @staging', 'hold true', 'handoff 0.2.0 @handoff current=0.1.0', 'relaunch @relaunching current=0.2.0 lock=false',
    ])
    assert.deepEqual(await w.current(), { current: '0.2.0', previous: '0.1.0', confirmed: '0.1.0', bad: [] })
    assert.equal((await w.state()).apply?.step, 'relaunching')
  })

  test('nothing applies without the person asking, nor without a newer version, a package or a good version', async () => {
    const w = await world()
    await assert.rejects(new Updater(w.deps).apply({ by: 'agent' } as never), (e: unknown) => e instanceof ApplyError && e.code === 'not-asked')
    await assert.rejects(new Updater({ ...w.deps, nodeAsset: true }).apply({ by: 'person' }), (e: unknown) => e instanceof ApplyError && e.code === 'no-asset')
    await assert.rejects(new Updater({ ...w.deps, current: '0.0.9' }).apply({ by: 'person' }), (e: unknown) => e instanceof ApplyError && e.code === 'nothing')
    await writeCurrent(w.root, { current: '0.1.0', bad: ['0.2.0'] })
    await assert.rejects(new Updater(w.deps).apply({ by: 'person' }), (e: unknown) => e instanceof ApplyError && e.code === 'bad')
    assert.deepEqual(w.calls, [])
  })

  test('"quando pararem" is the default: the version is staged and the baton waits for the agents', async () => {
    let busy = true
    let asked = 0
    const w = await world({ busy: () => { asked++; if (asked === 2) throw new Error('sem tetherd'); return busy } })
    const running = new Updater(w.deps).apply({ by: 'person' })
    await until(() => asked > 4) // a failed answer counts as busy
    assert.deepEqual(w.calls, ['stage 0.2.0 @staging'])
    assert.equal((await w.state()).apply?.step, 'waiting')
    busy = false
    assert.equal((await running).step, 'relaunching')
    assert.equal((await w.state()).apply?.mode, 'when-idle')
  })

  test('"Atualizar agora" ends the wait of the one in course', async () => {
    let asked = 0
    const w = await world({ busy: () => { asked++; return true } })
    const updater = new Updater(w.deps)
    const waiting = updater.apply({ by: 'person' })
    await until(() => asked > 0)
    assert.equal(updater.apply({ by: 'person', mode: 'now' }), waiting)
    assert.equal((await waiting).step, 'relaunching')
    assert.equal((await w.state()).apply?.mode, 'now')
  })

  test('a cancel while it waits touches nothing', async () => {
    let asked = 0
    const w = await world({ busy: () => { asked++; return true } })
    const updater = new Updater(w.deps)
    const waiting = updater.apply({ by: 'person' })
    await until(() => asked > 0)
    assert.equal(updater.cancel(), true)
    assert.equal((await waiting).step, 'cancelled')
    assert.equal(updater.cancel(), false)
    assert.deepEqual(w.calls, ['stage 0.2.0 @staging'])
    assert.equal((await w.current()).current, '0.1.0')
  })

  test('a failed download leaves everything as it was', async () => {
    const w = await world({ stage: async () => { throw new StageError('disk', 'faltam 10 MB') } })
    const out = await new Updater(w.deps).apply({ by: 'person', mode: 'now' })
    assert.deepEqual([out.step, out.error], ['failed', { code: 'disk', message: 'faltam 10 MB' }])
    assert.deepEqual(w.calls, [])
  })

  test('a refused handoff or a launcher that does not start undoes the switch and lets the tetherd come back', async () => {
    for (const broken of ['handoff', 'relaunch'] as const) {
      const w = await world()
      const fail = async (): Promise<void> => { await writeHandoff(w.home, '0.2.0'); throw new Error(`${broken} falhou`) }
      const before = await w.current()
      const out = await new Updater({ ...w.deps, [broken]: fail }).apply({ by: 'person', mode: 'now' })
      assert.equal(out.step, 'failed')
      assert.deepEqual(await w.current(), before)
      assert.equal(w.calls.at(-1), 'hold false')
      assert.equal(existsSync(handoffPath(w.home)), false)
      assert.equal(existsSync(lockPath(w.root)), false)
    }
  })

  test('the new version closes the record; a rolled back one is failed', async () => {
    const w = await world()
    await new Updater(w.deps).apply({ by: 'person', mode: 'now' })
    assert.equal((await new Updater({ ...w.deps, current: '0.2.0' }).resume())?.step, 'done')
    assert.equal((await w.state()).apply?.step, 'done')

    const back = await world()
    await new Updater(back.deps).apply({ by: 'person', mode: 'now' })
    await writeCurrent(back.root, { current: '0.1.0', confirmed: '0.1.0', bad: ['0.2.0'] })
    back.calls.length = 0
    const out = await new Updater(back.deps).resume()
    assert.deepEqual([out?.step, out?.error?.code], ['failed', 'reverted'])
    assert.deepEqual(back.calls, [])
  })

  test('an apply interrupted at any step goes on at the next start', async () => {
    for (const step of ['staging', 'waiting', 'handoff', 'switching'] as const) {
      const w = await world()
      const state = await w.state()
      if (step === 'switching') {
        mkdirSync(versionDir(w.root, '0.2.0'), { recursive: true })
        await writeCurrent(w.root, { current: '0.2.0', previous: '0.1.0', confirmed: '0.1.0', bad: [] })
      }
      await writeUpdateState(updateStatePath(w.home), { ...state, apply: { root: w.root, from: '0.1.0', version: '0.2.0', asset: ASSET, mode: 'now', step, at: new Date().toISOString() } })
      assert.equal((await new Updater(w.deps).resume())?.step, 'relaunching', step)
      assert.deepEqual(await w.current(), { current: '0.2.0', previous: '0.1.0', confirmed: '0.1.0', bad: [] }, step)
    }
  })

  // Killed after the baton: the note names the version that did not come, and this one's tetherd refused to start under it.
  test('resuming drops the note a dead apply left and lets the tetherd come back before it waits', async () => {
    const w = await world()
    const state = await w.state()
    await writeUpdateState(updateStatePath(w.home), { ...state, apply: { root: w.root, from: '0.1.0', version: '0.2.0', asset: ASSET, mode: 'when-idle', step: 'handoff', at: new Date().toISOString() } })
    await writeHandoff(w.home, '0.2.0')
    let atTheWait: { note: boolean; calls: string[] } | undefined
    const busy = (): boolean => { atTheWait ??= { note: existsSync(handoffPath(w.home)), calls: [...w.calls] }; return false }
    assert.equal((await new Updater({ ...w.deps, busy }).resume())?.step, 'relaunching')
    assert.equal(atTheWait!.note, false)
    assert.ok(atTheWait!.calls.includes('hold false'), atTheWait!.calls.join(', '))
  })

  test('where the launcher could not write, an interrupted apply fails instead of relaunching', async () => {
    const w = await world({ unwritable: true })
    const state = await w.state()
    await writeUpdateState(updateStatePath(w.home), { ...state, apply: { root: w.root, from: '0.1.0', version: '0.2.0', asset: ASSET, mode: 'now', step: 'relaunching', at: '' } })
    const record = await new Updater(w.deps).resume()
    assert.deepEqual([record?.step, record?.error?.code], ['failed', 'unwritable'])
    assert.deepEqual(w.calls, [])
  })

  test('a finished or foreign record resumes nothing', async () => {
    const w = await world()
    assert.equal(await new Updater(w.deps).resume(), undefined)
    const state = await w.state()
    const apply = { root: join(w.root, 'other'), from: '0.1.0', version: '0.2.0', asset: ASSET, mode: 'now', step: 'waiting', at: '' } as const
    for (const record of [apply, { ...apply, root: w.root, step: 'failed' } as const]) {
      await writeUpdateState(updateStatePath(w.home), { ...state, apply: record })
      assert.deepEqual(await new Updater(w.deps).resume(), record)
    }
    assert.deepEqual(w.calls, [])
  })

  test('what is waited for: an agent with work in course, or any live pane inside tetherd', () => {
    assert.equal(mustWait([
      { kind: 'shell', status: 'starting', turn: 'busy', ptyHost: true }, { kind: 'shell', status: 'running', ptyHost: true },
      { kind: 'claude', status: 'running', ptyHost: true }, { kind: 'claude', status: 'exited' },
    ]), false)
    for (const s of [
      { kind: 'claude', status: 'running', turn: 'busy', ptyHost: true }, { kind: 'claude', status: 'starting', ptyHost: true },
      { kind: 'claude', status: 'queued' }, { kind: 'shell', status: 'running' }, { kind: 'claude', status: 'running' },
    ] as const) assert.equal(mustWait([s]), true, JSON.stringify(s))
  })

  test('a handoff refused for a pane inside tetherd: "quando pararem" waits, "agora" says why', async () => {
    const refused = Object.assign(new Error('1 painel(is) rodando dentro do tetherd'), { code: 'handoff-refused' })
    let tries = 0
    const w = await world({ handoff: async () => { if (++tries < 3) throw refused } })
    assert.equal((await new Updater(w.deps).apply({ by: 'person' })).step, 'relaunching')
    assert.equal(tries, 3)

    const now = await world({ handoff: async () => { throw refused } })
    const out = await new Updater(now.deps).apply({ by: 'person', mode: 'now' })
    assert.deepEqual([out.step, out.error], ['failed', { code: 'handoff-refused', message: refused.message }])
    assert.equal((await now.current()).current, '0.1.0')
  })
})
