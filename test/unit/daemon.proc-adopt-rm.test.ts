// `proc rm` of an adopted process: it leaves the board for the reserve and its identity file goes with the adoption
// (tether no longer tracks the pid), while the outside process keeps running untouched.
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { after, test } from 'node:test'
import { procAdoptPath } from '../../src/core/paths.ts'
import { HostClient } from '../../src/procd/client.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

const homes: string[] = []
const daemons: Daemon[] = []
const kids: ChildProcess[] = []
after(async () => {
  for (const k of kids) { try { k.kill() } catch { /* gone */ } }
  for (const d of daemons) await d.close()
  for (const h of homes) await removeHome(h)
})

test('rm of an adopted process removes the adoption file and leaves the process running', async () => {
  const home = tempHome()
  homes.push(home)
  const daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, connectProcHost: () => HostClient.open(uniquePipe(home)), procHostReconnectMs: 100 })
  daemons.push(daemon)
  const kid = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true })
  kids.push(kid)
  const pid = kid.pid!
  const rec = await Recorder.connect(daemon.pipe)
  const by = { as: 'kai', user: 'guga' }
  const adopted = await rec.client.request({ t: 'proc-adopt', name: 'keep', pid, recipe: { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: home }, by })
  assert.equal(adopted.proc!.external, true, JSON.stringify(adopted))
  assert.ok(existsSync(procAdoptPath(home, 'keep')), 'the adoption wrote its identity file')

  const rm = await rec.client.request({ t: 'proc-forget', name: 'keep', by })
  assert.match(rm.note ?? '', /segue rodando/)
  const list = (await rec.client.request({ t: 'proc-list' })).procs!
  assert.equal(list.find((p) => p.name === 'keep'), undefined, 'off the board')
  assert.equal(existsSync(procAdoptPath(home, 'keep')), false, 'the adoption file is gone')
  assert.doesNotThrow(() => process.kill(pid, 0), 'the outside process was not touched')
})
