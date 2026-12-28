// FAILS TODAY. What the person does on the machine while the portal starts must hold once it is up. The portal takes `init` with
// a listener that leaves with it (src/remoted/main.ts askInit) and listens again only after it read its keys, reached tetherd
// and listed the slots: what the extension says in between is lost. A way taken from a device then goes on opening it from
// afar, while "Aparelhos" says it only reads. The real portal process, a tetherd on a test home and pipe, a relay of this
// process, throwaway keys, notices to a file.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { activateWith } from '../../extensions/remote/daemon.ts'
import { spawnPortal } from '../../extensions/remote/daemon/portal.ts'
import type { RemoteService } from '../../extensions/remote/daemon/service.ts'
import { manifest } from '../../extensions/remote/manifest.ts'
import type { DeviceView, RemoteRequest } from '../../extensions/remote/rules.ts'
import '../../src/agents/load.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { toHex } from '../../src/remote/bytes.ts'
import { OP_CODES, PRESENCE, RES_STATUS } from '../../src/remote/index.ts'
import type { ToPortal } from '../../src/remoted/ipc.ts'
import { ORIGIN, present, registerAndUnlock, type SoftAuthenticator } from './remoted.authenticator.ts'
import { removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'
import { FakeRelay, TestDevice, until } from './remoted.helpers.ts'

interface Status { portal?: unknown; devices: DeviceView[] }

describe('what the person changes while the portal starts', () => {
  const home = tempHome()
  const envBefore: Record<string, string | undefined> = {}
  const events: string[] = []
  let door: DoorHost, daemon: Daemon, relay: FakeRelay, svc: RemoteService
  let device: TestDevice, auth: SoftAuthenticator, id: string
  /** Run once, as soon as the portal was given its `init`. */
  let onInit: (() => void) | undefined
  const app = <T>(name: RemoteRequest, args: Record<string, unknown> = {}): Promise<T> => svc.handle(name, args, { client: 'app', conn: 1 }) as Promise<T>
  const up = async (): Promise<void> => {
    const seen = relay.houseAuths
    await app('remote.on', { relay: 'own', relayUrl: relay.url, webUrl: ORIGIN })
    await until(() => (relay.linkUp && relay.houseAuths > seen) || undefined, 30_000, 'the portal at the relay')
  }

  before(async () => {
    const mine = { TETHER_HOME: home, TETHER_PIPE: uniquePipe(home) }
    for (const k of ['TETHER_SLOT_ID', 'TETHER_SLOT_KEY', ...Object.keys(mine)]) { envBefore[k] = process.env[k]; delete process.env[k] }
    Object.assign(process.env, mine)
    mkdirSync(home, { recursive: true })
    const env = { ...process.env, TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_NOTICE: join(home, 'notices.txt') }
    relay = await FakeRelay.start()
    door = new DoorHost({ log: () => {} })
    const host = new DaemonExtensionHost({
      home, log: () => {}, door, profileStore: { profiles: () => [] },
      extensions: [{ manifest, activate: (api) => {
        const w = activateWith(api, { env, notice: () => {}, spawn: async (o) => {
          const child = await spawnPortal({ ...o, onMessage: (m) => { if (m.t === 'ready') events.push('ready'); o.onMessage(m) } })
          return { ...child, pid: child.pid, send: (m: ToPortal) => {
            child.send(m)
            events.push(m.t)
            if (m.t === 'init') { const go = onInit; onInit = undefined; go?.() }
          } }
        } })
        svc = w.service
        return w.disposables
      } }],
    })
    host.activate()
    daemon = await startDaemon({ home, pipe: mine.TETHER_PIPE, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, door, onSlot: host.emitSlot, log: () => {} })
    host.emitStarted()

    await up()
    device = await TestDevice.make(relay)
    const begun = await app<{ pairId: string; code: string }>('pair.begin')
    const { sas, done } = await device.pair(begun.code, { name: 'Navegador (Windows)' })
    const digits = await sas
    for (let i = 0; i < 100 && (await app<{ state: string }>('pair.state', { pairId: begun.pairId })).state !== 'waiting-sas'; i++) await new Promise((r) => setTimeout(r, 50))
    await app('pair.sas', { pairId: begun.pairId, digits })
    const fresh = await done
    assert.ok(!('failed' in fresh), JSON.stringify(fresh))
    id = toHex(device.result!.deviceId)
    auth = await registerAndUnlock(fresh, device.kD.pub)
    fresh.leg.close()
  })
  after(async () => {
    await app('remote.off').catch(() => {})
    await daemon?.close().catch(() => {})
    await door?.mcp.close()
    await relay?.close()
    for (const [k, v] of Object.entries(envBefore)) if (v === undefined) delete process.env[k]; else process.env[k] = v
    await removeHome(home)
  })

  test('a way taken from a device in that moment does not open it from afar', async () => {
    await app('remote.off')
    let taken: Promise<unknown> | undefined
    onInit = () => { taken = app('device.ways', { device: id, ways: [] }) }
    events.length = 0
    await up()
    await taken
    assert.deepEqual((await app<Status>('remote.status')).devices.find((d) => d.id === id)!.ways, [], 'the screen says it only reads')
    const s = await device.connect()
    assert.ok(!('failed' in s), JSON.stringify(s))
    try {
      const ways = (await s.request(OP_CODES['uv.ways'])).body
      const opened = ((await s.request(0x0001)).body.presence === PRESENCE.noCredential) ? undefined : (await present(s, auth)).status
      assert.deepEqual([ways, opened === RES_STATUS.ok], [{ lock: { state: 'off' }, code: { state: 'off' } }, false], `what the portal was told, in order: ${events.join(' ')}`)
    } finally { s.leg.close() }
  })

  test('a device revoked in that moment gets no session (the same loss, older than the code)', async () => {
    await app('remote.off')
    let gone: Promise<unknown> | undefined
    onInit = () => { gone = app('device.revoke', { device: id }) }
    events.length = 0
    await up()
    await gone
    assert.equal((await app<Status>('remote.status')).devices.find((d) => d.id === id)?.state, 'revoked')
    const s = await device.connect()
    if (!('failed' in s)) s.leg.close()
    assert.ok('failed' in s, `a revoked device is in; what the portal was told, in order: ${events.join(' ')}`)
  })
})
