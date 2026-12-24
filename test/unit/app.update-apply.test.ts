// Main's wiring of apply, over a versioned install in a temp folder with a fake ipc: only the app window asks, the busy
// predicate reads tetherd's list, the handoff and the restart run through what main gives, and the next start resumes.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { wireUpdateApply, type UpdateApplyDeps } from '../../app/main/update-apply.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { pickAsset } from '../../src/update/asset.ts'
import { appExe } from '../../src/update/launch-command.ts'
import { versionDir, writeCurrent } from '../../src/update/layout.ts'
import { readUpdateState, updateStatePath, writeUpdateState } from '../../src/update/state.ts'

const folders: string[] = []
after(() => { for (const f of folders) rmSync(f, { recursive: true, force: true }) })

const asset = (name: string) => ({ name, url: 'https://example.invalid/a.zip', size: 1, sha256: 'd'.repeat(64) })
const ASSETS = ['win', 'mac', 'linux'].flatMap(os => [asset(`tether-0.2.0-${os}-${process.arch}.zip`), asset(`tether-0.2.0-${os}-${process.arch}-node.zip`)])

async function world(over: Partial<UpdateApplyDeps> = {}, { node = false } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'tether-wiring-'))
  folders.push(folder)
  const root = join(folder, 'install')
  const home = join(folder, 'home')
  const resources = join(versionDir(root, '0.1.0'), 'resources')
  mkdirSync(node ? join(resources, 'node') : resources, { recursive: true })
  await writeCurrent(root, { current: '0.1.0', confirmed: '0.1.0', bad: [] })
  await writeUpdateState(updateStatePath(home), { v: 1, channel: 'stable', url: 'u', current: '0.1.0', result: { kind: 'available', version: '0.2.0', assets: ASSETS } })
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const calls: string[] = []
  const window = {}
  const slots: Partial<SlotState>[] = []
  const deps: UpdateApplyDeps = {
    home, pipe: 'unused', execPath: join(versionDir(root, '0.1.0'), appExe()), resourcesPath: resources,
    ipc: { handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => { handlers.set(channel, listener) } } as never,
    window: () => window,
    slots: async () => slots as SlotState[],
    holdDaemon: held => { calls.push(`hold ${held}`) },
    handoff: async to => { calls.push(`handoff ${to}`) },
    restart: async () => { calls.push('restart') },
    stage: async o => { calls.push(`stage ${o.asset.name}`); mkdirSync(versionDir(o.root, o.version), { recursive: true }) },
    log: () => {},
    ...over,
  }
  const wired = wireUpdateApply(deps)
  const from = (sender: unknown, channel: string, ...args: unknown[]): Promise<unknown> => Promise.resolve(handlers.get(channel)!({ sender }, ...args))
  /** From the app window. */
  const invoke = (channel: string, ...args: unknown[]): Promise<unknown> => from(window, channel, ...args)
  return { root, home, calls, slots, from, invoke, wired }
}

describe('update apply wiring', () => {
  test('only the app window asks; "agora" stages the zip of the install, passes the baton and restarts', async () => {
    const w = await world({}, { node: true })
    assert.deepEqual(await w.from({}, 'update:apply', 'now'), { ok: false, code: 'not-asked', message: 'só a pessoa pede a atualização' })
    assert.equal(await w.from({}, 'update:cancel'), false)
    const reply = await w.invoke('update:apply', 'now') as { ok: boolean; apply: { step: string } }
    assert.deepEqual([reply.ok, reply.apply.step], [true, 'relaunching'])
    assert.deepEqual(w.calls, [`stage ${pickAsset(ASSETS, { node: true })!.name}`, 'hold true', 'handoff 0.2.0', 'restart'])
    assert.equal(((await w.invoke('update:apply-state')) as { step: string }).step, 'relaunching')
  })

  test('the default waits for a pane inside tetherd, and can be cancelled', async () => {
    let listed = 0
    const w = await world({ slots: async () => { listed++; return [{ kind: 'shell', status: 'running' }] as SlotState[] } })
    const running = w.invoke('update:apply')
    while (listed === 0) await new Promise(resolve => { setImmediate(resolve) })
    assert.equal(await w.invoke('update:cancel'), true)
    assert.equal(((await running) as { apply: { step: string; mode: string } }).apply.step, 'cancelled')
    assert.equal(w.calls.length, 1)
  })

  test('a refusal and an install without versions come back with a reason', async () => {
    const w = await world()
    await writeCurrent(w.root, { current: '0.1.0', bad: ['0.2.0'] })
    assert.equal(((await w.invoke('update:apply', 'now')) as { code: string }).code, 'bad')
    const loose = await world({ execPath: join(w.home, appExe()) })
    assert.equal(((await loose.invoke('update:apply')) as { code: string }).code, 'not-installed')
  })

  test('at start an interrupted apply goes on', async () => {
    const w = await world()
    const state = (await readUpdateState(updateStatePath(w.home)))!
    await writeUpdateState(updateStatePath(w.home), { ...state, apply: { root: w.root, from: '0.1.0', version: '0.2.0', asset: ASSETS[0]!, mode: 'now', step: 'handoff', at: '' } })
    await w.wired.resume()
    assert.deepEqual(w.calls, ['hold false', `stage ${ASSETS[0]!.name}`, 'hold true', 'handoff 0.2.0', 'restart'])
  })

  test('at a normal start the old versions go once tetherd answers, though it does not yet', async () => {
    let listed = 0
    const w = await world({
      slots: async () => { if (++listed < 3) throw new Error('sem conexão com o tetherd'); return [] },
      confirmPollMs: 5,
      commandLines: async () => [],
    })
    mkdirSync(versionDir(w.root, '0.0.8'), { recursive: true })
    await w.wired.resume()
    for (let left = 400; left > 0 && existsSync(versionDir(w.root, '0.0.8')); left--) await new Promise(resolve => { setTimeout(resolve, 5) })
    assert.equal(existsSync(versionDir(w.root, '0.0.8')), false)
  })
})
