// The baton between two tetherds, with a terminal-pane host running in this process: the first one leaves without stopping
// anything, the second adopts the same pane (same pid). A pane inside tetherd refuses it. And the gate that keeps a tetherd
// of another version from starting in between. Temp home, own pipes: no tetherd of the machine is touched.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import '../../src/agents/load.ts'
import { DaemonClient, DaemonError, pingDaemon } from '../../src/daemon/client.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { clearHandoff, codeVersion, HANDOFF_TTL_MS, handoffPath, refusedByHandoff, requestHandoff, writeHandoff } from '../../src/update/handoff.ts'
import { pidAlive, Recorder, removeHome, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

describe('update handoff', () => {
  const home = tempHome()
  const cwd = join(home, 'work')
  const hostPipe = uniquePipe(home)
  let host: ProcHost
  let daemon: Daemon
  let left = 0
  const connectPanelHost = (launch: boolean): Promise<HostClient | undefined> => (launch ? HostClient.open(hostPipe) : HostClient.tryOpen(hostPipe))
  const boot = (panelHost: boolean): Promise<Daemon> => startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, panelHost, connectPanelHost, onShutdown: () => { left++ } })
  /** The daemon runs in this process: its end is its pipe going quiet, not its pid. */
  const alive = async (): Promise<boolean> => (await pingDaemon(daemon.pipe, home)) !== undefined

  before(async () => {
    mkdirSync(cwd)
    mkdirSync(join(home, 'host'))
    host = new ProcHost({ home: join(home, 'host'), pipe: hostPipe, persist: false })
    await host.listen()
  })
  after(async () => {
    await daemon?.close()
    await host?.close()
    await removeHome(home)
  })

  test('the hosted pane survives the handoff and the next tetherd adopts it', async () => {
    daemon = await boot(true)
    const first = await Recorder.connect(daemon.pipe)
    const { slot } = await first.client.request({ t: 'create', kind: 'shell', cwd, start: true })
    const { slotId, pid } = slot!
    assert.equal(slot!.ptyHost, true)

    assert.equal(await requestHandoff({ home, pipe: daemon.pipe, to: '0.2.0', alive }), 'handed')
    first.close()
    await waitUntil(() => left === 1, 10_000, 'the old tetherd leaving')
    assert.equal(pidAlive(pid!), true, 'the pane was not touched')
    assert.equal(existsSync(handoffPath(home)), true)

    daemon = await boot(true)
    const second = await Recorder.connect(daemon.pipe)
    const listed = (await second.client.request({ t: 'list' })).slots!.find(s => s.slotId === slotId)!
    assert.deepEqual([listed.status, listed.pid, listed.ptyHost], ['running', pid, true])
    await second.client.request({ t: 'stop', slotId })
    second.close()
    await daemon.close()
  })

  test('a pane inside tetherd refuses the handoff, which leaves nothing behind', async () => {
    daemon = await boot(false)
    const client = await DaemonClient.open(daemon.pipe, 'cli', { home })
    const { slot } = await client.request({ t: 'create', kind: 'shell', cwd, start: true })
    await assert.rejects(requestHandoff({ home, pipe: daemon.pipe, to: '0.2.0', alive }), (e: unknown) => e instanceof DaemonError && e.code === 'handoff-refused')
    assert.equal(existsSync(handoffPath(home)), false)
    const listed = (await client.request({ t: 'list' })).slots!.find(s => s.slotId === slot!.slotId)!
    assert.deepEqual([listed.status, listed.ptyHost], ['running', undefined], 'the pane runs on, inside tetherd')
    await assert.rejects(client.request({ t: 'handoff', to: '../x' }), (e: unknown) => e instanceof DaemonError && e.code === 'bad-request')
    await client.request({ t: 'stop', slotId: slot!.slotId })
    client.close()
    await daemon.close()
  })

  test('with no tetherd there is nothing to hand over', async () => {
    assert.equal(await requestHandoff({ home, pipe: uniquePipe(home), to: '0.2.0' }), 'none')
    await clearHandoff(home)
  })

  test('while the note is fresh only the awaited version starts; code run from the source always does', async () => {
    const code = (v: string): string => join('C:', 'x', 'versions', v, 'resources', 'app.asar.unpacked', 'src', 'daemon')
    assert.deepEqual([codeVersion(code('0.1.0')), codeVersion(join(home, 'src', 'daemon'))], ['0.1.0', undefined])
    const now = Date.now()
    assert.equal(await refusedByHandoff(home, code('0.1.0'), now), undefined)
    await writeHandoff(home, '0.2.0', now)
    assert.equal(await refusedByHandoff(home, code('0.1.0'), now), '0.2.0')
    assert.equal(await refusedByHandoff(home, code('0.2.0'), now), undefined)
    assert.equal(await refusedByHandoff(home, join(home, 'src', 'daemon'), now), undefined)
    assert.equal(await refusedByHandoff(home, code('0.1.0'), now + HANDOFF_TTL_MS), undefined)
    await clearHandoff(home)
  })
})
