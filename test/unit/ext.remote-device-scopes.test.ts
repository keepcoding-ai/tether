// The scopes of a paired device in the registry's writer (extensions/remote/daemon/service.ts): the one-time migration of
// the devices paired before a scope family existed, written when the service loads the registry and carried to the portal by
// its init. Bench homes of their own, a fake portal; never the person's tether.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { agentExecutor } from '../../src/agents/agent-exec.ts'
import { DaemonClient, DaemonError } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DoorError } from '../../src/daemon/door/port.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { manifest } from '../../extensions/remote/manifest.ts'
import { activateWith } from '../../extensions/remote/daemon.ts'
import type { FromPortal, PortalDevice, ToPortal } from '../../src/remoted/ipc.ts'
import { KEY_FILES } from '../../src/remoted/keyfiles.ts'
import { ensureKeys } from '../../extensions/remote/daemon/keys.ts'
import type { PortalChild } from '../../extensions/remote/daemon/portal.ts'
import { RemoteService } from '../../extensions/remote/daemon/service.ts'
import { devicesModel, type DeviceEntry, type DeviceView, type RemoteStatusInput } from '../../extensions/remote/rules.ts'
import { removeHome, uniquePipe } from './daemon.helpers.ts'
import { benchHome, until } from './remoted.helpers.ts'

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
  readTail: fsIo.readTail,
  realpath: fsIo.realpath,
  readRange: fsIo.readRange,
  holders: fsIo.holders,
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
  const fake: PortalChild = {
    pid: 4250, kill: async () => {},
    send: (m) => {
      toPortal.push(m)
      // The status the screen reads asks the portal: it answers at once.
      if (m.t === 'cmd' && m.cmd === 'status') queueMicrotask(() => onMessage?.({ t: 'reply', id: m.id, ok: true, result: { link: 'up', sessions: 0, houseFingerprint: 'f', live: [] } }))
    },
  }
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
    assert.deepEqual([by(A).scopes, by(A).scopeMigrations, by(A).futureField], [[...OLD, 'peek:browser:person', 'chats', 'direct', 'items'], ['person-tab', 'chats', 'direct', 'items'], 'kept'])
    assert.deepEqual([by(B).scopes, by(B).scopeMigrations], [['attention'], ['person-tab', 'chats', 'direct', 'items']])
    assert.deepEqual([by(C).scopes, by(C).scopeMigrations], [[...OLD, 'chats', 'direct', 'items'], ['person-tab', 'chats', 'direct', 'items']], 'marked without the person\'s tab: stays without it, and gets the chats (M2) and the items by regency:read and the Direto by peek:terminal:read')
    assert.ok(logs.some((l) => /scopes of 3 devices migrated/.test(l)), logs.join('\n'))

    await svc.handle('remote.on', { relayUrl: 'ws://localhost:9/v1/house' }, { client: 'app', conn: 1 })
    portal()({ t: 'want-init' })
    const init = toPortal.find((m) => m.t === 'init') as { devices: PortalDevice[] } | undefined
    assert.deepEqual(init?.devices.find((d) => d.deviceId === A)?.scopes, [...OLD, 'peek:browser:person', 'chats', 'direct', 'items'])
    assert.deepEqual(init?.devices.find((d) => d.deviceId === C)?.scopes, [...OLD, 'chats', 'direct', 'items'])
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

describe('device.scopes: the person sets what one device may do', () => {
  const home = benchHome()
  after(async () => { await removeHome(home) })
  const app = { client: 'app', conn: 1 } as const
  const audit = (): Record<string, string>[] => {
    try { return readFileSync(join(home, 'remote', 'audit.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, string>) } catch { return [] }
  }

  test('on and off, written, sent to the portal at once, reflected in the list and in the row; refusals change nothing', async () => {
    await seed(home, [entry(A, { scopes: [...OLD, 'peek:browser:person'], scopeMigrations: ['person-tab'] }), entry(B, { state: 'revoked' })])
    const { svc, toPortal, portal } = bench(home)
    await svc.handle('remote.on', { relayUrl: 'ws://localhost:9/v1/house' }, app)
    portal()({ t: 'want-init' })
    portal()({ t: 'ready', pid: 4250 })
    const upserts = (): PortalDevice[] => toPortal.flatMap((m) => m.t === 'device' ? [m.device] : [])

    // Off: "ver o navegador" goes, and the "Você" tab with it, though the list still named it.
    const off = await svc.handle('device.scopes', { device: A, scopes: ['attention', 'channels', 'peek:browser:person'] }, app) as { device: DeviceView }
    assert.deepEqual(off.device.scopes, ['attention', 'channels'])
    assert.deepEqual(registry(home).devices.find((d) => d.deviceId === A)!.scopes, ['attention', 'channels'])
    assert.deepEqual(upserts().at(-1)?.scopes, ['attention', 'channels'], 'the portal goes by it on the next request')
    assert.equal(upserts().at(-1)?.deviceId, A)

    // On again, with the "Você" tab: the hierarchy holds, and the migration marker never brings anything back by itself.
    await svc.handle('device.scopes', { device: A, scopes: ['peek:browser', 'peek:browser:person', 'attention'] }, app)
    assert.deepEqual(upserts().at(-1)?.scopes, ['attention', 'peek:browser', 'peek:browser:person'])
    const listed = (await svc.handle('device.list', {}, app)) as { devices: DeviceView[] }
    assert.deepEqual(listed.devices.find((d) => d.id === A)?.scopes, ['attention', 'peek:browser', 'peek:browser:person'])
    const st = await svc.handle('remote.status', {}, app) as RemoteStatusInput
    const row = devicesModel(st, Date.now()).rows.find((r) => r.id === A)!
    assert.deepEqual(row.scopes.filter((s) => s.on).map((s) => s.id), ['attention', 'peek:browser', 'peek:browser:person'])

    // Refused: an unknown scope (nothing dropped in silence), a device that does not exist, a revoked one, a prefix, bad shape.
    const sent = upserts().length
    const before = readFileSync(join(home, 'remote', 'devices.json'), 'utf8')
    const bad = (e: unknown, re: RegExp): boolean => e instanceof DoorError && e.code === 'bad-request' && re.test(e.message)
    await assert.rejects(svc.handle('device.scopes', { device: A, scopes: ['attention', 'admin'] }, app), (e) => bad(e, /escopo desconhecido/))
    await assert.rejects(svc.handle('device.scopes', { device: C, scopes: ['attention'] }, app), (e) => bad(e, /nenhum aparelho/))
    await assert.rejects(svc.handle('device.scopes', { device: B, scopes: ['attention'] }, app), (e) => bad(e, /nenhum aparelho/))
    await assert.rejects(svc.handle('device.scopes', { device: A.slice(0, 8), scopes: ['attention'] }, app), (e) => bad(e, /nenhum aparelho/))
    await assert.rejects(svc.handle('device.scopes', { device: A, scopes: 'attention' }, app), (e) => bad(e, /escopos inválidos/))
    // Not from the CLI nor a remote (the door says so before anything is read).
    for (const client of ['cli', 'test', 'remote'] as const) {
      await assert.rejects(svc.handle('device.scopes', { device: A, scopes: [] }, { client, conn: 2 }), (e) => e instanceof DoorError && e.code === 'door-denied', client)
    }
    assert.equal(readFileSync(join(home, 'remote', 'devices.json'), 'utf8'), before)
    assert.equal(upserts().length, sent)

    await svc.handle('remote.off', {}, app)
    await until(() => audit().some((l) => l.act === 'remote.off') || undefined, 5_000, 'audit written')
    const lines = audit().filter((l) => l.act === 'device.scopes')
    assert.deepEqual(lines.filter((l) => l.result === 'by:app').map((l) => [l.device, l.target]), [[A, 'scopes:3'], [A, 'scopes:601']])
    assert.ok(lines.some((l) => l.result === 'refused:door-denied' && l.target === 'cli'))
    assert.doesNotMatch(JSON.stringify(lines), /admin|attention/, 'never the argument')
  })
})

describe('device.scopes on the pipe: neither the CLI nor a remote without the portal\'s credential reach it', () => {
  const home = benchHome()
  const pipe = uniquePipe(home)
  let daemon: Daemon
  let host: DaemonExtensionHost
  before(async () => {
    const door = new DoorHost({ log: () => {} })
    host = new DaemonExtensionHost({ home, log: () => {}, door, extensions: [{ manifest, activate: (api) => activateWith(api, { env: {} }).disposables }] })
    host.activate()
    daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, door })
    host.emitStarted()
  })
  after(async () => { host?.dispose(); await daemon?.close(); await removeHome(home) })

  test('cli, test and remote are refused at the door; the app passes it (and finds no device)', async () => {
    const args = { device: A, scopes: ['attention'] }
    for (const kind of ['cli', 'test', 'remote'] as const) {
      const c = await DaemonClient.open(pipe, kind, { home })
      await assert.rejects(c.request({ t: 'ext-request', ext: 'remote', name: 'device.scopes', args }), (e: unknown) => e instanceof DaemonError && e.code === 'door-denied', kind)
      c.close()
    }
    const c = await DaemonClient.open(pipe, 'app', { home })
    await assert.rejects(c.request({ t: 'ext-request', ext: 'remote', name: 'device.scopes', args }), (e: unknown) => e instanceof DaemonError && e.code === 'bad-request')
    c.close()
  })
})
