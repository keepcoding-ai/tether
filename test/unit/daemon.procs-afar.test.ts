// RR6 B-2: a background process whose output a device watches (the `remote` connection's `proc-attach`) carries `afar: {}` in
// its state, the way a slot does; tetherd derives it from its own connections, and only then publishes the `proc` event again.
// Proved on a bench tetherd with an in-process host (never the person's tether):
// - remote attaches → the state has `afar`; detaches → it goes;
// - the remote connection drops → it goes;
// - an `app` client attaching never lights it, and publishes nothing;
// - two remotes, one leaves → still lit;
// - a forgotten process takes its watchers with it: a new process of the same name is not "seen from afar".
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, describe, test } from 'node:test'
import { DaemonClient } from '../../src/daemon/client.ts'
import { setPortalCredential } from '../../src/daemon/handshake.ts'
import type { ProcState } from '../../src/daemon/procs.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { hostStore } from '../../src/procd/run-store.ts'
import { removeHome, sleep, uniquePipe } from './daemon.helpers.ts'
import { benchHome, until } from './remoted.helpers.ts'

const SERVE = 'setInterval(() => console.log("tick"), 200)'

describe('tetherd: a process watched from afar (RR6 B-2)', () => {
  const home = benchHome('tether-procs-afar-')
  const hostPipe = uniquePipe(home)
  const pipe = uniquePipe(home)
  const cred = randomBytes(32)
  let host: ProcHost
  let daemon: Daemon
  let app: DaemonClient
  const heard: ProcState[] = []
  const remotes: DaemonClient[] = []
  const recipe = { command: 'node', args: ['-e', SERVE], cwd: home }
  const openRemote = async (): Promise<DaemonClient> => {
    const r = await DaemonClient.open(pipe, 'remote', { home, cred: cred.toString('hex') })
    remotes.push(r)
    return r
  }
  /** The last state of `name` the app heard. */
  const last = (name: string): ProcState | undefined => heard.filter((p) => p.name === name).at(-1)
  const lit = (name: string) => until(() => last(name)?.afar !== undefined || undefined, 5_000, `${name} seen from afar`)
  const unlit = (name: string) => until(() => (last(name) !== undefined && last(name)!.afar === undefined) || undefined, 5_000, `${name} no longer seen from afar`)
  const listed = async (name: string) => (await app.request({ t: 'proc-list' })).procs!.find((p) => p.name === name)

  before(async () => {
    host = new ProcHost({ home, pipe: hostPipe, store: hostStore })
    await host.listen()
    daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, connectProcHost: () => HostClient.open(hostPipe), procHostReconnectMs: 300 })
    setPortalCredential(home, cred)
    app = await DaemonClient.open(pipe, 'app')
    app.on('proc', (p) => heard.push(p))
    await app.request({ t: 'proc-start', name: 'web', recipe })
    await until(() => last('web')?.status === 'running' || undefined, 5_000, 'web running')
  })
  after(async () => {
    for (const r of remotes) r.close()
    app?.close()
    setPortalCredential(home, undefined)
    await daemon?.close()
    await host?.close()
    await removeHome(home)
  })

  test('an app client attaching never lights the mark, and publishes nothing', async () => {
    const n = heard.length
    await app.request({ t: 'proc-attach', name: 'web' })
    await sleep(300)
    assert.equal(heard.length, n, 'no proc event for an attach that changes nothing')
    assert.equal((await listed('web'))!.afar, undefined)
    await app.request({ t: 'proc-detach', name: 'web' })
    await sleep(300)
    assert.equal(heard.length, n, 'nor for its detach')
  })

  test('remote attaches → afar: {}; detaches → gone', async () => {
    const r = await openRemote()
    await r.request({ t: 'proc-attach', name: 'web' })
    await lit('web')
    assert.deepEqual(last('web')!.afar, {})
    assert.deepEqual((await listed('web'))!.afar, {}, 'the list says it too')
    await r.request({ t: 'proc-detach', name: 'web' })
    await unlit('web')
    assert.equal((await listed('web'))!.afar, undefined)
  })

  test('the remote connection drops → gone', async () => {
    const r = await openRemote()
    await r.request({ t: 'proc-attach', name: 'web' })
    await lit('web')
    r.close()
    await unlit('web')
  })

  test('two remotes, one leaves → still lit; the other leaves → gone', async () => {
    const a = await openRemote()
    const b = await openRemote()
    await a.request({ t: 'proc-attach', name: 'web' })
    await lit('web')
    const n = heard.length
    await b.request({ t: 'proc-attach', name: 'web' })
    await sleep(300)
    assert.equal(heard.length, n, 'a second watcher from afar changes nothing to publish')
    a.close()
    await sleep(300)
    assert.deepEqual((await listed('web'))!.afar, {}, 'still watched from afar by b')
    assert.notEqual(last('web')!.afar, undefined)
    await b.request({ t: 'proc-detach', name: 'web' })
    await unlit('web')
  })

  test('a forgotten process takes its watchers: a new one of the same name is not seen from afar', async () => {
    const r = await openRemote()
    await r.request({ t: 'proc-attach', name: 'web' })
    await lit('web')
    await app.request({ t: 'proc-stop', name: 'web' })
    await app.request({ t: 'proc-forget', name: 'web' })
    heard.length = 0
    await app.request({ t: 'proc-start', name: 'web', recipe })
    await until(() => last('web')?.status === 'running' || undefined, 5_000, 'web running again')
    assert.equal(last('web')!.afar, undefined)
    assert.equal((await listed('web'))!.afar, undefined)
  })
})
