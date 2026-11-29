// The scopes of a paired device in the registry's writer (extensions/remote/daemon/service.ts): the one-time migration of
// the devices paired before a scope family existed, written when the service loads the registry and carried to the portal by
// its init. Bench homes of their own, a fake portal; never the person's tether.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { agentExecutor } from '../../src/agents/agent-exec.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import type { FromPortal, PortalDevice, ToPortal } from '../../src/remoted/ipc.ts'
import { KEY_FILES } from '../../src/remoted/keyfiles.ts'
import { ensureKeys } from '../../extensions/remote/daemon/keys.ts'
import type { PortalChild } from '../../extensions/remote/daemon/portal.ts'
import { RemoteService } from '../../extensions/remote/daemon/service.ts'
import type { DeviceEntry } from '../../extensions/remote/rules.ts'
import { removeHome } from './daemon.helpers.ts'
import { benchHome } from './remoted.helpers.ts'

const nodeIo: DaemonIo = {
  readText: (p) => readFile(p, 'utf8'),
  tryReadText: (p) => readFile(p, 'utf8').catch(() => undefined),
  writeTextAtomic: async (p, t) => { await mkdir(dirname(p), { recursive: true }); await writeFile(`${p}.tmp`, t); await rename(`${p}.tmp`, p) },
  appendText: (p, t) => appendFile(p, t),
  rename: (a, b) => rename(a, b),
  rm: (p) => rm(p, { recursive: true, force: true }),
  mkdirp: async (p) => { await mkdir(p, { recursive: true }) },
  stat: async (p) => { const s = await stat(p); return { size: s.size, mtimeMs: s.mtimeMs, isFile: s.isFile(), isDirectory: s.isDirectory() } },
  readdir: async (p) => (await readdir(p, { withFileTypes: true })).map((d) => ({ name: d.name, isFile: d.isFile(), isDirectory: d.isDirectory() })),
  exists: (p) => stat(p).then(() => true, () => false),
}

const OLD = ['attention', 'channels', 'regency:read', 'peek:terminal:read', 'peek:browser']
const A = 'ab'.repeat(16)
const B = 'cd'.repeat(16)
const C = 'ef'.repeat(16)
const entry = (deviceId: string, o: Partial<DeviceEntry> = {}): DeviceEntry => ({
  deviceId, pubD: '04' + '11'.repeat(64), name: 'Telefone', access: 'code', state: 'active', scopes: [...OLD],
  createdAt: '2026-11-01T00:00:00.000Z', maxVerUsed: 1,
  tickets: [{ ticketId: deviceId, exp: Math.floor(Date.now() / 1000) + 3600, keyId: deviceId.slice(0, 16) }], usedKeyIds: [], denied: [], ...o,
})

/** A registry written by an earlier version, in a private <home>/remote/. */
async function seed(home: string, devices: DeviceEntry[]): Promise<void> {
  const dir = join(home, 'remote')
  await agentExecutor().run('ensurePrivateDir', [dir])
  // The house's keys already there: without them the service would draw a new identity and drop every device.
  const keys = await ensureKeys({}, Math.floor(Date.now() / 1000))
  for (const [f, t] of Object.entries(keys)) await writeFile(join(dir, KEY_FILES[f as keyof typeof KEY_FILES]), t!)
  await writeFile(join(dir, 'devices.json'), JSON.stringify({ v: 1, devices }, null, 2) + '\n')
}

/** The service with a fake portal: what it sends, and the hand that answers as the portal. */
function bench(home: string): { svc: RemoteService; toPortal: ToPortal[]; portal: () => (m: FromPortal) => void; logs: string[] } {
  const toPortal: ToPortal[] = []
  const logs: string[] = []
  let onMessage: ((m: FromPortal) => void) | undefined
  const fake: PortalChild = { pid: 4250, send: (m) => toPortal.push(m), kill: async () => {} }
  const svc = new RemoteService({
    home, io: nodeIo, log: (m) => logs.push(m), env: {}, executor: agentExecutor(),
    spawn: async (o) => { onMessage = o.onMessage; return fake },
  })
  return { svc, toPortal, logs, portal: () => onMessage! }
}

const registry = (home: string): { v: number; devices: (DeviceEntry & Record<string, unknown>)[] } =>
  JSON.parse(readFileSync(join(home, 'remote', 'devices.json'), 'utf8')) as { v: number; devices: (DeviceEntry & Record<string, unknown>)[] }

describe('the scope migration runs when the service loads the registry', () => {
  const home = benchHome()
  after(async () => { await removeHome(home) })

  test('old devices are migrated and written once; the portal\'s init carries the migrated scopes; unknown fields stay', async () => {
    await seed(home, [
      { ...entry(A), futureField: 'kept' } as DeviceEntry,
      entry(B, { scopes: ['attention'] }),
      entry(C, { scopeMigrations: ['person-tab'] }),
    ])
    const { svc, toPortal, portal, logs } = bench(home)
    await svc.handle('device.list', {}, { client: 'cli', conn: 1 })
    let reg = registry(home)
    assert.equal(reg.v, 1)
    const by = (id: string): DeviceEntry & Record<string, unknown> => reg.devices.find((d) => d.deviceId === id)!
    assert.deepEqual([by(A).scopes, by(A).scopeMigrations, by(A).futureField], [[...OLD, 'peek:browser:person'], ['person-tab'], 'kept'])
    assert.deepEqual([by(B).scopes, by(B).scopeMigrations], [['attention'], ['person-tab']])
    assert.deepEqual([by(C).scopes, by(C).scopeMigrations], [OLD, ['person-tab']], 'marked without the scope: stays without')
    assert.ok(logs.some((l) => /scopes of 2 devices migrated/.test(l)), logs.join('\n'))

    await svc.handle('remote.on', { relayUrl: 'ws://localhost:9/v1/house' }, { client: 'app', conn: 1 })
    portal()({ t: 'want-init' })
    const init = toPortal.find((m) => m.t === 'init') as { devices: PortalDevice[] } | undefined
    assert.deepEqual(init?.devices.find((d) => d.deviceId === A)?.scopes, [...OLD, 'peek:browser:person'])
    assert.deepEqual(init?.devices.find((d) => d.deviceId === C)?.scopes, OLD)
    await svc.handle('remote.off', {}, { client: 'cli', conn: 1 })

    // A second load (tetherd starting again) changes nothing and writes nothing.
    const before = readFileSync(join(home, 'remote', 'devices.json'), 'utf8')
    const again = bench(home)
    await again.svc.handle('device.list', {}, { client: 'cli', conn: 1 })
    assert.equal(readFileSync(join(home, 'remote', 'devices.json'), 'utf8'), before)
    assert.ok(!again.logs.some((l) => /migrated/.test(l)))
    reg = registry(home)
    assert.equal(reg.devices.length, 3)
  })
})
