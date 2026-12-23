// Taking tetherd back on a rollback: which command line is a tetherd of the failed version, and a hung one (a pipe that takes
// the connection and never answers) being stopped by the pid of tetherd.pid only when that is confirmed. No process is killed:
// the kill is injected.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { handoffPath, refusedByHandoff } from '../../src/update/handoff.ts'
import { handBackDaemon, isTetherdOf, processCommandLine, type HandBackOptions } from '../../src/update/rollback.ts'
import { updateStatePath, writeUpdateState } from '../../src/update/state.ts'
import { uniquePipe } from './daemon.helpers.ts'

const folders: string[] = []
const sockets: Socket[] = []
const server = createServer(socket => { sockets.push(socket) })
after(() => {
  for (const s of sockets) s.destroy()
  server.close()
  for (const f of folders) rmSync(f, { recursive: true, force: true })
})

const script = (root: string, version: string, host = 'daemon'): string => join(root, 'versions', version, 'resources', 'app.asar.unpacked', 'src', host, 'main.ts')

async function install(applyRoot?: string): Promise<{ root: string; home: string }> {
  const root = mkdtempSync(join(tmpdir(), 'tether-rollback-'))
  folders.push(root)
  const home = join(root, 'home')
  mkdirSync(home)
  writeFileSync(join(home, 'tetherd.pid'), '4242\n')
  await writeUpdateState(updateStatePath(home), {
    v: 1, channel: 'stable', url: 'u', current: '0.1.0', result: { kind: 'unknown' },
    apply: { root: applyRoot ?? root, from: '0.1.0', version: '0.2.0', asset: { name: 'a', url: 'u', size: 1, sha256: 'c'.repeat(64) }, mode: 'now', step: 'relaunching', at: '' },
  })
  return { root, home }
}

describe('update rollback', () => {
  test('only the tetherd of that version of that install is recognised', async () => {
    const root = join(tmpdir(), 'inst')
    assert.equal(isTetherdOf(`"C:\\home\\bin\\tetherd.exe" "${script(root, '0.2.0')}"`, root, '0.2.0'), true)
    for (const line of [script(root, '0.1.0'), script(root, '0.2.0', 'ptyd'), script(root, '0.2.0', 'procd'), script(join(root, 'x'), '0.2.0'), 'notepad.exe']) {
      assert.equal(isTetherdOf(`node "${line}"`, root, '0.2.0'), false, line)
    }
    assert.match((await processCommandLine(process.pid))!, /node/i)
  })

  test('a hung tetherd is stopped by its pid only when the command line confirms it, and the note stays for the way back', async () => {
    const pipe = uniquePipe(tmpdir())
    await new Promise<void>(resolve => { server.listen(pipe, resolve) })
    for (const confirmed of [true, false]) {
      const { root, home } = await install()
      let alive = true
      const killed: number[] = []
      const logs: string[] = []
      const options: HandBackOptions = {
        home, root, failed: '0.2.0', to: '0.1.0', pipe, timeoutMs: 500, log: m => logs.push(m),
        commandLine: async () => `tetherd.exe "${script(root, confirmed ? '0.2.0' : '0.1.0')}"`,
        alive: () => alive,
        kill: pid => { killed.push(pid); alive = false },
      }
      if (confirmed) {
        await handBackDaemon(options)
        assert.deepEqual(killed, [4242])
        assert.equal(await refusedByHandoff(home, script(root, '0.2.0')), '0.1.0')
      } else {
        await assert.rejects(handBackDaemon(options), /não passou o bastão|sem resposta/)
        assert.deepEqual(killed, [])
        assert.equal(existsSync(handoffPath(home)), false)
      }
      assert.ok(logs.some(m => m.includes('4242')))
    }
  })

  test('a launcher of another folder leaves the tetherd of this home alone', async () => {
    const { root, home } = await install(join(tmpdir(), 'other'))
    await handBackDaemon({ home, root, failed: '0.2.0', to: '0.1.0', kill: () => assert.fail('killed') })
    assert.equal(existsSync(handoffPath(home)), false)
  })
})
