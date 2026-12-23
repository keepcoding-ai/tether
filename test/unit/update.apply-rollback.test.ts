// Going back on request (rollback), who holds the wait, and resume() telling a revert apart from a `done` written before the
// health proof.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { holders, Updater, type UpdaterDeps } from '../../src/update/apply.ts'
import { readCurrent, versionDir, writeCurrent, type Current } from '../../src/update/layout.ts'
import { readUpdateState, updateStatePath, writeUpdateState, type UpdateApply } from '../../src/update/state.ts'

const folders: string[] = []
after(() => { for (const f of folders) rmSync(f, { recursive: true, force: true }) })

async function world(installed: Current, apply?: Partial<UpdateApply>, over: Partial<UpdaterDeps> = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'tether-rollback-'))
  folders.push(folder)
  const root = join(folder, 'install')
  const home = join(folder, 'home')
  for (const v of ['0.1.0', '0.2.0']) mkdirSync(versionDir(root, v), { recursive: true })
  await writeCurrent(root, installed)
  const path = updateStatePath(home)
  await writeUpdateState(path, {
    v: 1, channel: 'stable', url: 'u', current: installed.current, result: { kind: 'none' },
    ...(apply ? { apply: { root, from: '0.1.0', version: '0.2.0', mode: 'now', step: 'done', at: 'x', ...apply } } : {}),
  })
  const calls: string[] = []
  const seen: UpdateApply[] = []
  const updater = new Updater({
    root, home, current: installed.current, nodeAsset: false,
    busy: () => false,
    holdDaemon: held => { calls.push(`hold ${held}`) },
    handoff: async to => { calls.push(`handoff ${to}`) },
    relaunch: async () => { calls.push('relaunch') },
    stage: async () => { calls.push('stage') },
    sleep: async () => {},
    onChange: r => { seen.push(r) },
    ...over,
  })
  return { root, path, calls, seen, updater, record: async () => (await readUpdateState(path))?.apply }
}

const onNew: Current = { current: '0.2.0', previous: '0.1.0', confirmed: '0.2.0', bad: [] }

describe('rollback', () => {
  test('switches to previous through the handoff and the relaunch, downloading nothing and marking nothing bad', async () => {
    const w = await world(onNew)
    const record = await w.updater.rollback({ by: 'person', mode: 'now' })
    assert.deepEqual([record.kind, record.version, record.step], ['rollback', '0.1.0', 'relaunching'])
    assert.deepEqual(w.calls, ['hold true', 'handoff 0.1.0', 'relaunch'])
    const now = (await readCurrent(w.root))!
    assert.deepEqual([now.current, now.previous, now.bad], ['0.1.0', '0.2.0', []])
  })

  test('only the person asks, and there has to be somewhere to go', async () => {
    const w = await world({ current: '0.2.0', bad: [] })
    await assert.rejects(w.updater.rollback({ by: 'person' }), { code: 'no-previous' })
    await assert.rejects(w.updater.rollback({ by: 'agent' } as never), { code: 'not-asked' })
  })

  test('waits saying who holds it, and an apply meanwhile is refused', async () => {
    let asked = 0
    const w = await world(onNew, undefined, { busy: () => ++asked < 3 ? ['Nina', 'Teo'] : [] })
    const running = w.updater.rollback({ by: 'person' })
    await assert.rejects(w.updater.apply({ by: 'person' }), { code: 'busy' })
    await running
    assert.deepEqual(w.seen.filter(r => r.waiting).map(r => r.waiting), [['Nina', 'Teo']])
    assert.equal(w.seen.at(-1)!.waiting, undefined)
  })
})

describe('resume after the launcher went back', () => {
  const back: Current = { current: '0.1.0', confirmed: '0.1.0', bad: ['0.2.0'], failure: { version: '0.2.0', reason: 'timeout', at: 'y' } }

  test('a `done` record of a version now bad becomes reverted, and stays so', async () => {
    const w = await world(back, {})
    await w.updater.resume()
    assert.deepEqual([(await w.record())!.step, (await w.record())!.error!.code], ['failed', 'reverted'])
    await w.updater.resume()
    assert.equal((await w.record())!.error!.code, 'reverted')
    assert.deepEqual(w.calls, [])
  })

  test('a `done` record of a version that is fine is left alone', async () => {
    const w = await world({ current: '0.1.0', previous: '0.2.0', confirmed: '0.1.0', bad: [] }, {})
    await w.updater.resume()
    assert.equal((await w.record())!.step, 'done')
  })
})

test('holders names who is waited for', () => {
  const slots = [
    { slotId: 'a', kind: 'claude', status: 'running', turn: 'busy', name: 'Nina', ptyHost: true },
    { slotId: 'b', kind: 'shell', status: 'running' },
    { slotId: 'c', kind: 'claude', status: 'running', ptyHost: true },
  ] as unknown as SlotState[]
  assert.deepEqual(holders(slots), ['Nina', 'um terminal'])
})
