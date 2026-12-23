// The launcher going back to the previous version hands tetherd back too: after the failed app is gone and before the
// previous one opens. handBackDaemon touches only the tetherd of a home whose apply is of this install.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { handBackDaemon, handoffPath } from '../../src/update/handoff.ts'
import { writeCurrent, type Current } from '../../src/update/layout.ts'
import { launch, type LauncherDeps } from '../../src/update/launcher.ts'
import { updateStatePath, writeUpdateState } from '../../src/update/state.ts'

const folders: string[] = []
after(() => { for (const f of folders) rmSync(f, { recursive: true, force: true }) })

async function install(current: Partial<Current> = {}): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'tether-back-'))
  folders.push(root)
  for (const v of ['0.1.0', '0.2.0']) mkdirSync(join(root, 'versions', v), { recursive: true })
  await writeCurrent(root, { current: '0.2.0', previous: '0.1.0', confirmed: '0.1.0', bad: [], ...current })
  return root
}

function world(root: string, over: Partial<LauncherDeps> = {}) {
  let time = 0
  const events: string[] = []
  const deps: LauncherDeps = {
    root,
    now: () => time,
    sleep: async ms => { time += ms },
    handoff: async (failed, to) => { events.push(`handoff ${failed} to ${to}`) },
    spawn: folder => {
      const version = basename(folder)
      events.push(`open ${version}`)
      let end!: () => void
      const exited = new Promise<void>(resolve => { end = resolve })
      return { exited, kill: () => { events.push(`kill ${version}`); end() }, release: () => {} }
    },
    ...over,
  }
  return { deps, events }
}

describe('update launcher handoff', () => {
  test('a version with no proof is killed, hands tetherd back and only then the previous one opens', async () => {
    const w = world(await install())
    assert.equal((await launch(w.deps)).result, 'reverted')
    assert.deepEqual(w.events, ['open 0.2.0', 'kill 0.2.0', 'handoff 0.2.0 to 0.1.0', 'open 0.1.0'])
  })

  test('the same after two opens nobody judged; a tetherd that does not hand over does not stop the way back', async () => {
    const logs: string[] = []
    const w = world(await install({ attempts: 2 }), { handoff: async () => { throw new Error('painéis dentro do tetherd') }, log: m => logs.push(m) })
    assert.equal((await launch(w.deps)).result, 'reverted')
    assert.deepEqual(w.events, ['open 0.1.0'])
    assert.ok(logs.some(m => m.includes('não passou o bastão')))
  })

  test('nothing to go back to, nothing handed over', async () => {
    const w = world(await install({ previous: undefined, attempts: 2 }))
    assert.equal((await launch(w.deps)).result, 'unproven')
    assert.deepEqual(w.events, ['open 0.2.0'])
  })

  test('a launcher of another folder leaves the tetherd of this home alone', async () => {
    const root = await install()
    const home = join(root, 'home')
    await handBackDaemon(home, root, '0.1.0')
    await writeUpdateState(updateStatePath(home), {
      v: 1, channel: 'stable', url: 'u', current: '0.1.0', result: { kind: 'unknown' },
      apply: { root: join(root, 'other'), from: '0.1.0', version: '0.2.0', asset: { name: 'a', url: 'u', size: 1, sha256: 'c'.repeat(64) }, mode: 'now', step: 'relaunching', at: '' },
    })
    await handBackDaemon(home, root, '0.1.0')
    assert.equal(existsSync(handoffPath(home)), false)
  })
})
