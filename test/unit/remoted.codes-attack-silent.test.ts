// An agent on this machine must not give itself the authenticator code in silence. The pipe believes the word `app` of a
// hello, so the guard of the panes refuses these requests to whoever says it runs in one (src/daemon/asker-guard.ts), and a
// process that hides it still cannot do it unseen: a native notice says each step, as a pairing does (src/remoted/notice.ts).
// A real tetherd on a test home and pipe, the real extension with a fake portal, throwaway keys.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { activateWith } from '../../extensions/remote/daemon.ts'
import type { PortalChild } from '../../extensions/remote/daemon/portal.ts'
import { manifest } from '../../extensions/remote/manifest.ts'
import type { DeviceEntry } from '../../extensions/remote/rules.ts'
import '../../src/agents/load.ts'
import { agentExecutor } from '../../src/agents/agent-exec.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { importTotpKey, totpCode, totpStep } from '../../src/remote/totp.ts'
import { keyOfUri } from './remote.authenticator-app.ts'
import { removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

const PHONE = 'ab'.repeat(16)
const phone: DeviceEntry = {
  deviceId: PHONE, pubD: '04' + '11'.repeat(64), name: 'Safari (iPhone)', access: 'qr', state: 'active', scopes: ['attention'], ways: ['lock'],
  createdAt: '2026-11-01T00:00:00.000Z', maxVerUsed: 1, tickets: [{ ticketId: PHONE, exp: Math.floor(Date.now() / 1000) + 3600, keyId: PHONE.slice(0, 16) }], usedKeyIds: [], denied: [],
}

describe('the power of the code, asked for by an agent of this machine', () => {
  const home = tempHome()
  const notices: string[] = []
  const envBefore: Record<string, string | undefined> = {}
  let door: DoorHost, daemon: Daemon
  const clients: DaemonClient[] = []
  before(async () => {
    const mine = { TETHER_HOME: home, TETHER_PIPE: uniquePipe(home) }
    for (const k of ['TETHER_SLOT_ID', 'TETHER_SLOT_KEY', ...Object.keys(mine)]) { envBefore[k] = process.env[k]; delete process.env[k] }
    Object.assign(process.env, mine)
    mkdirSync(home, { recursive: true })
    await agentExecutor().run('ensurePrivateDir', [join(home, 'remote')])
    await writeFile(join(home, 'remote', 'devices.json'), JSON.stringify({ v: 1, devices: [phone] }))
    const fake: PortalChild = { pid: 1, kill: async () => {}, send: () => {} }
    door = new DoorHost({ log: () => {} })
    const host = new DaemonExtensionHost({
      home, log: () => {}, door, profileStore: { profiles: () => [] },
      extensions: [{ manifest, activate: (api) => activateWith(api, { spawn: async () => fake, notice: (t) => { notices.push(t) } }).disposables }],
    })
    host.activate()
    daemon = await startDaemon({ home, pipe: mine.TETHER_PIPE, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, door, onSlot: host.emitSlot, log: () => {} })
    host.emitStarted()
  })
  after(async () => {
    for (const c of clients) c.close()
    await daemon?.close().catch(() => {})
    await door?.mcp.close()
    for (const [k, v] of Object.entries(envBefore)) if (v === undefined) delete process.env[k]; else process.env[k] = v
    await removeHome(home)
  })
  const open = async (how: Partial<Parameters<typeof DaemonClient.open>[2]> = {}): Promise<DaemonClient> => {
    const c = await DaemonClient.open(daemon.pipe, 'app', { home, ...how })
    clients.push(c)
    return c
  }
  const ask = async <T>(c: DaemonClient, name: string, args?: Record<string, unknown>): Promise<T> =>
    (await c.request({ t: 'ext-request', ext: 'remote', name, ...(args ? { args } : {}) })).result as T
  const take = async (c: DaemonClient): Promise<void> => {
    const { uri } = await ask<{ uri: string }>(c, 'code.new')
    const code = await totpCode(await importTotpKey(keyOfUri(uri).secret), totpStep(Date.now()))
    assert.deepEqual(await ask(c, 'code.confirm', { code }), { confirmed: true })
    await ask(c, 'device.ways', { device: PHONE, ways: ['lock', 'code'] })
  }

  test('a background process of an agent that calls itself the app is refused', async () => {
    const c = await open({ asker: { agentProcess: true } })
    for (const name of ['code.new', 'device.ways', 'device.scopes']) {
      await assert.rejects(ask(c, name, { device: PHONE, ways: ['lock', 'code'], scopes: ['attention'] }), (e: { code?: string }) => e.code === 'door-denied', name)
    }
  })

  test('whoever does it, the person is told on the machine: a key put in use, and a device that gains a way', async () => {
    const seen = notices.length
    await take(await open())
    assert.ok(notices.length >= seen + 2, `native notices after the key and the way: ${JSON.stringify(notices.slice(seen))}`)
  })
})
