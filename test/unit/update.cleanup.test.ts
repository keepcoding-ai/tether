// The removal of old versions (src/update/cleanup.ts) over a versioned install in a temp folder. Only the last tests look at
// the machine's real processes: they start a node from a version's folder.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { processCommandLines, removeOldVersions } from '../../src/update/cleanup.ts'
import { lockPath, partPath, readCurrent, stagingDir, trashDir, versionDir, versionsDir, writeCurrent, type Current } from '../../src/update/layout.ts'
import { acquireUpdateLock } from '../../src/update/stage.ts'

const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true, maxRetries: 10 }) })

async function setup(current: Partial<Current>, versions: string[]): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'tether-cleanup-'))
  roots.push(root)
  for (const v of versions) {
    mkdirSync(join(versionDir(root, v), 'resources'), { recursive: true })
    writeFileSync(join(versionDir(root, v), 'resources', 'idle.js'), 'process.stdout.write("up"); setInterval(() => {}, 1000)\n')
  }
  await writeCurrent(root, { current: '0.3.0', previous: '0.2.0', confirmed: '0.3.0', bad: [], ...current })
  return root
}

const left = (root: string): string[] => readdirSync(versionsDir(root)).sort()
const trashed = (root: string): string[] => existsSync(trashDir(root)) ? readdirSync(trashDir(root)).filter(n => n.startsWith('removed-')) : []
const nobody = async (): Promise<string[]> => []

describe('update cleanup', () => {
  test('removes what is not current, previous, pending or running, and keeps the bad marks', async () => {
    const root = await setup({ pending: '0.4.0', bad: ['0.0.9'] }, ['0.0.9', '0.1.0', '0.1.1', '0.2.0', '0.3.0', '0.4.0'])
    const gone = await removeOldVersions({ root, running: ['0.1.1'], commandLines: nobody })
    assert.deepEqual(gone?.sort(), ['0.0.9', '0.1.0'])
    assert.deepEqual(left(root), ['0.1.1', '0.2.0', '0.3.0', '0.4.0'])
    assert.deepEqual(trashed(root), [])
    assert.deepEqual((await readCurrent(root))?.bad, ['0.0.9'])
    assert.equal(existsSync(lockPath(root)), false)
  })

  test('a newer version waiting to be applied stays; a newer one that failed goes', async () => {
    const root = await setup({ bad: ['0.5.0'] }, ['0.2.0', '0.3.0', '0.4.0', '0.5.0'])
    assert.deepEqual(await removeOldVersions({ root, running: [], commandLines: nobody }), ['0.5.0'])
    assert.deepEqual(left(root), ['0.2.0', '0.3.0', '0.4.0'])
  })

  test('nothing goes before the current version is confirmed', async () => {
    const root = await setup({ confirmed: '0.2.0' }, ['0.1.0', '0.2.0', '0.3.0'])
    assert.deepEqual(await removeOldVersions({ root, running: [], commandLines: nobody }), [])
    assert.deepEqual(left(root), ['0.1.0', '0.2.0', '0.3.0'])
  })

  test('a version a process runs from stays, and so does everything when processes cannot be listed', async () => {
    const root = await setup({}, ['0.0.9', '0.1.0', '0.2.0', '0.3.0'])
    const logs: string[] = []
    assert.deepEqual(await removeOldVersions({ root, running: [], commandLines: async () => { throw new Error('no list') }, log: m => logs.push(m) }), [])
    assert.equal(left(root).length, 4)
    assert.match(logs.join('\n'), /no list/)
    const line = `"C:\\node.exe" "${join(versionDir(root, '0.1.0'), 'resources', 'idle.js')}"`
    assert.deepEqual(await removeOldVersions({ root, running: [], commandLines: async () => [line] }), ['0.0.9'])
    assert.deepEqual(left(root), ['0.1.0', '0.2.0', '0.3.0'])
  })

  test('a version a live pane was born in stays until the pane ends', async () => {
    const root = await setup({}, ['0.1.0', '0.2.0', '0.3.0'])
    for (const pane of [{ status: 'running' as const, pid: 7 }, { status: 'starting' as const }]) {
      assert.deepEqual(await removeOldVersions({ root, running: [], commandLines: nobody, panes: async () => [{ ...pane, bornVersion: '0.1.0' }] }), [])
    }
    assert.equal(left(root).length, 3)
    assert.deepEqual(await removeOldVersions({ root, running: [], commandLines: nobody, panes: async () => [{ status: 'exited', bornVersion: '0.1.0' }] }), ['0.1.0'])
    assert.deepEqual(left(root), ['0.2.0', '0.3.0'])
  })

  test('a live pane with no birth version keeps every folder, and so does a list that fails', async () => {
    const root = await setup({}, ['0.1.0', '0.2.0', '0.3.0'])
    assert.deepEqual(await removeOldVersions({ root, running: [], commandLines: nobody, panes: async () => [{ status: 'running', pid: 7 }] }), [])
    assert.deepEqual(await removeOldVersions({ root, running: [], commandLines: nobody, panes: async () => { throw new Error('no daemon') } }), [])
    assert.equal(left(root).length, 3)
    assert.deepEqual(await removeOldVersions({ root, running: [], commandLines: nobody, panes: async () => [{ status: 'exited' }] }), ['0.1.0'])
  })

  test('with an update holding the lock it says to try later', async () => {
    const root = await setup({}, ['0.1.0', '0.2.0', '0.3.0'])
    const release = await acquireUpdateLock(root)
    try { assert.equal(await removeOldVersions({ root, running: [], commandLines: nobody }), undefined) } finally { await release() }
    assert.equal(left(root).length, 3)
  })

  test('what an earlier try set aside and did not delete goes on the next', async () => {
    const root = await setup({}, ['0.2.0', '0.3.0'])
    mkdirSync(join(trashDir(root), 'removed-0.1.0.1-1', 'resources'), { recursive: true })
    assert.deepEqual(await removeOldVersions({ root, running: [], commandLines: nobody }), [])
    assert.deepEqual(trashed(root), [])
  })

  test('the downloads of the current version go at once, the others after seven days', async () => {
    const root = await setup({}, ['0.2.0', '0.3.0'])
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
    mkdirSync(trashDir(root), { recursive: true })
    const file = (path: string, aged = false): void => {
      writeFileSync(path, 'x')
      if (aged) utimesSync(path, old, old)
    }
    file(partPath(root, '0.3.0'))
    file(join(trashDir(root), '0.3.0.part.1-1-1'))
    file(partPath(root, '0.1.0'), true)
    file(join(trashDir(root), '0.1.1.part.1-1-2'), true)
    file(partPath(root, '0.4.0'))
    file(join(trashDir(root), '0.2.0.part.1-1-3'))
    await removeOldVersions({ root, running: [], commandLines: nobody })
    assert.deepEqual(readdirSync(stagingDir(root)).sort(), ['0.4.0.part', 'trash'])
    assert.deepEqual(readdirSync(trashDir(root)), ['0.2.0.part.1-1-3'])
  })

  test('before the current version is confirmed its download stays', async () => {
    const root = await setup({ confirmed: '0.2.0' }, ['0.2.0', '0.3.0'])
    mkdirSync(stagingDir(root), { recursive: true })
    writeFileSync(partPath(root, '0.3.0'), 'x')
    await removeOldVersions({ root, running: [], commandLines: nobody })
    assert.equal(existsSync(partPath(root, '0.3.0')), true)
  })

  test('a real process started from a version folder keeps it, until it ends', async () => {
    const root = await setup({}, ['0.1.0', '0.2.0', '0.3.0'])
    const script = join(versionDir(root, '0.1.0'), 'resources', 'idle.js')
    const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'ignore'] })
    try {
      await once(child.stdout!, 'data')
      assert.ok((await processCommandLines()).some(l => l.includes(script)))
      assert.deepEqual(await removeOldVersions({ root, running: [] }), [])
      assert.equal(existsSync(script), true)
    } finally {
      const ended = once(child, 'exit')
      child.kill()
      await ended
    }
    assert.deepEqual(await removeOldVersions({ root, running: [] }), ['0.1.0'])
    assert.equal(existsSync(versionDir(root, '0.1.0')), false)
  })

  test('a folder held open by the system stays whole', { skip: process.platform !== 'win32' }, async () => {
    const root = await setup({}, ['0.1.0', '0.2.0', '0.3.0'])
    const folder = join(versionDir(root, '0.1.0'), 'resources')
    // The command line says nothing of the folder: only its working directory holds it.
    const child = spawn(process.execPath, ['-e', 'process.stdout.write("up"); setInterval(() => {}, 1000)'], { cwd: folder, stdio: ['ignore', 'pipe', 'ignore'] })
    try {
      await once(child.stdout!, 'data')
      assert.deepEqual(await removeOldVersions({ root, running: [], commandLines: nobody }), [])
      assert.equal(existsSync(join(folder, 'idle.js')), true)
    } finally {
      const ended = once(child, 'exit')
      child.kill()
      await ended
    }
  })
})
