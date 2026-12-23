// The files of <home>/remote/ that hold a key or say whom the house trusts (#60): each is born private and is used only while the
// file itself is the user's and closed to others. The folder does not vouch for them: whoever opened it before it was restricted
// still reaches what is in it. A refusal never counts as a missing file, which would draw a new identity and unpair every device,
// and what the previous versions wrote keeps working. Homes open to Everyone; without a second account, "another account" is an
// entry of the ACL. The portal is the real process, with its stderr on the null device.
import assert from 'node:assert/strict'
import { execFileSync, fork, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, closeSync, existsSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { agentExecutor } from '../../src/agents/agent-exec.ts'
import { keyDaclProblem } from '../../src/core/private-dir-core.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { pipeKeyPath } from '../../src/daemon/pipe-key.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { PORTAL_EXIT, type FromPortal, type ToPortal } from '../../src/remoted/ipc.ts'
import { KEY_FILES } from '../../src/remoted/keyfiles.ts'
import { ensureKeys } from '../../extensions/remote/daemon/keys.ts'
import { portalEnv, portalMain, type PortalChild } from '../../extensions/remote/daemon/portal.ts'
import { RemoteService } from '../../extensions/remote/daemon/service.ts'
import { removeHome, uniquePipe, waitUntil } from './daemon.helpers.ts'
import { benchHome } from './remoted.helpers.ts'

const win = process.platform === 'win32'
const system32 = (exe: string): string => `${process.env.SystemRoot}\\System32\\${exe}`
const icacls = (...args: string[]): void => { execFileSync(system32('icacls.exe'), [...args, '/q'], { windowsHide: true }) }
const ME = win ? /"(S-1-[0-9-]+)"/.exec(execFileSync(system32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }))![1]! : ''
const EVERYONE = '*S-1-1-0'
const APP = { client: 'app', conn: 1 } as const
const OWN = 'ws://localhost:9/v1/house'
const DEVICE = 'ab'.repeat(16)

const homes: string[] = []
afterEach(async () => { for (const h of homes.splice(0)) await removeHome(h) })

/** A home every account can write. */
function openHome(): string {
  const home = benchHome()
  homes.push(home)
  if (win) icacls(home, '/grant', `${EVERYONE}:(OI)(CI)(F)`)
  else chmodSync(home, 0o777)
  return home
}

/** Lets another account write the file (the folder stays private). */
function openFile(path: string): void {
  if (win) icacls(path, '/grant', `${EVERYONE}:(M)`)
  else chmodSync(path, 0o666)
}
function closeFile(path: string): void {
  if (win) icacls(path, '/remove:g', EVERYONE)
  else chmodSync(path, 0o600)
}

async function sddlOf(path: string): Promise<string> {
  const dir = await mkdtemp(join(homes[0]!, 'acl-'))
  try {
    icacls(path, '/save', join(dir, 'acl'))
    return (await readFile(join(dir, 'acl'))).toString('utf16le').split(/\r?\n/).find((l) => l.startsWith('D:'))!.trim()
  } finally { await rm(dir, { recursive: true, force: true }) }
}

const file = (home: string, name: string): string => join(home, 'remote', name)
const NAMES = [...Object.values(KEY_FILES), 'devices.json', 'config.json']
const texts = (home: string): Record<string, string> => Object.fromEntries(NAMES.map((n) => [n, readFileSync(file(home, n), 'utf8')]))

/** <home>/remote/ as a previous version left it: a private folder, and plain files that carry its entries (0644 elsewhere). */
async function legacy(home: string): Promise<Record<string, string>> {
  await agentExecutor().run('ensurePrivateDir', [join(home, 'remote')])
  const keys = await ensureKeys({}, Math.floor(Date.now() / 1000))
  for (const [k, t] of Object.entries(keys)) writeFileSync(file(home, KEY_FILES[k as keyof typeof KEY_FILES]), t as string)
  writeFileSync(file(home, 'devices.json'), JSON.stringify({ v: 1, devices: [{
    deviceId: DEVICE, pubD: '04' + '11'.repeat(64), name: 'Telefone', access: 'code', state: 'active', scopes: ['attention'],
    scopeMigrations: ['person-tab', 'chats', 'direct', 'items'], createdAt: '2026-11-01T00:00:00.000Z', maxVerUsed: 1,
    tickets: [{ ticketId: DEVICE, exp: Math.floor(Date.now() / 1000) + 3600, keyId: 'ab'.repeat(8) }], usedKeyIds: [], denied: [],
  }] }))
  writeFileSync(file(home, 'config.json'), JSON.stringify({ v: 2, mode: 'own', last: 'own', relayUrl: OWN, houseName: 'tether' }))
  if (!win) for (const n of NAMES) chmodSync(file(home, n), 0o644)
  return texts(home)
}

interface Bench { svc: RemoteService; logs: string[]; spawned: () => number }
function bench(home: string): Bench {
  const logs: string[] = []
  let spawned = 0
  const fake: PortalChild = { pid: 4400, send: () => {}, kill: async () => {} }
  const svc = new RemoteService({
    home, io: fsIo, log: (m) => logs.push(m), env: {}, executor: agentExecutor(), notice: () => {},
    spawn: async () => { spawned++; return fake },
  })
  return { svc, logs, spawned: () => spawned }
}
interface Status { on: boolean; portal: { state: string; reason?: string }; devices: { id: string }[] }
const status = async (b: Bench): Promise<Status> => await b.svc.handle('remote.status', {}, APP) as Status

/** The real portal, as the extension starts it, against a real tetherd; only its credential is unknown to it. */
async function runPortal(home: string): Promise<{ code: number | null; reason: string }> {
  const pipe = uniquePipe(home)
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0 })
  try {
    const said: FromPortal[] = []
    const child = fork(portalMain(), [], { env: portalEnv(process.env, home, pipe), stdio: ['pipe', 'ignore', 'ignore', 'ipc'], serialization: 'json' })
    child.on('message', (m) => {
      said.push(m as FromPortal)
      if ((m as FromPortal).t === 'want-init') child.send({ t: 'init', relayUrl: OWN, houseName: 'tether', devices: [], deny: [] } satisfies ToPortal)
    })
    child.stdin!.end(`${randomBytes(32).toString('hex')}\n`)
    const code = await new Promise<number | null>((r) => child.on('exit', r))
    return { code, reason: said.map((m) => (m.t === 'fatal' ? m.reason : '')).join('') }
  } finally { await daemon.close() }
}

describe('the files of <home>/remote/', () => {
  test('are born with the user and SYSTEM alone, and leave no staged file', async () => {
    const home = openHome()
    const b = bench(home)
    await b.svc.handle('remote.on', { relayUrl: OWN }, APP)
    await b.svc.dispose()
    for (const n of NAMES) {
      if (!win) { assert.equal(statSync(file(home, n)).mode & 0o777, 0o600, n); continue }
      const sddl = await sddlOf(file(home, n))
      assert.equal(keyDaclProblem(sddl, ME), undefined, `${n}: ${sddl}`)
      assert.deepEqual([...sddl.matchAll(/;([^;()]+)\)/g)].map((m) => m[1]).sort(), [ME, 'SY'].sort(), n)
    }
    assert.deepEqual(readdirSync(join(home, 'remote')).filter((n) => /\.(new|tmp)$/.test(n)), [])
  })

  test('of a previous version still serve: same keys, same device', async () => {
    const home = openHome()
    const before = await legacy(home)
    const b = bench(home)
    await b.svc.started()
    assert.equal(b.spawned(), 1, b.logs.join('\n'))
    assert.deepEqual((await status(b)).devices.map((d) => d.id), [DEVICE])
    assert.deepEqual(texts(home), before)
    await b.svc.dispose()
    assert.equal((await runPortal(home)).code, PORTAL_EXIT.badCredential, 'the portal took the keys and went on to tetherd')
  })

  for (const name of Object.values(KEY_FILES)) {
    test(`${name} that another account can write is refused, with the reason, and nothing is drawn in its place`, async () => {
      const home = openHome()
      const before = await legacy(home)
      openFile(file(home, name))
      if (win) { // elsewhere the 0700 folder does keep others out, and the file is restricted instead
        const b = bench(home)
        await b.svc.started()
        const st = await status(b)
        assert.equal(b.spawned(), 0)
        assert.equal(st.portal.state, 'refused')
        assert.match(st.portal.reason!, new RegExp(`recusei .*${name.replace('.', '\\.')}: o arquivo está aberto a outras contas \\(Todos\\)`))
        await assert.rejects(b.svc.handle('remote.on', { relayUrl: OWN }, APP), /aberto a outras contas/)
        assert.deepEqual(texts(home)['devices.json'], before['devices.json'])
        for (const n of Object.values(KEY_FILES)) assert.equal(texts(home)[n], before[n], n)
        await b.svc.dispose()
      }
      const r = await runPortal(home)
      assert.equal(r.code, PORTAL_EXIT.keys)
      assert.match(r.reason, /não usei as chaves da casa: recusei .*aberto a outras contas/)
      const secret = (JSON.parse(before[KEY_FILES.house]!) as { pkcs8: string }).pkcs8
      assert.ok(!r.reason.includes(secret))
    })
  }

  test('a key someone still holds open to write is refused, and serves once it is let go', { skip: !win && 'Windows sharing' }, async () => {
    const home = openHome()
    const before = await legacy(home)
    const fd = openSync(file(home, KEY_FILES.house), 'r+')
    const b = bench(home)
    try {
      await b.svc.started()
      assert.match((await status(b)).portal.reason!, /house\.key: outro programa está com o arquivo aberto/)
    } finally { closeSync(fd) }
    await b.svc.handle('remote.on', {}, APP)
    assert.equal(b.spawned(), 1)
    assert.equal(texts(home)[KEY_FILES.house], before[KEY_FILES.house])
    assert.deepEqual((await status(b)).devices.map((d) => d.id), [DEVICE])
    await b.svc.dispose()
  })

  for (const name of ['devices.json', 'config.json']) {
    test(`${name} that another account can write: no portal, nothing written over it; put right, it serves again`, { skip: !win && 'Windows ACLs' }, async () => {
      const home = openHome()
      const before = await legacy(home)
      openFile(file(home, name))
      const b = bench(home)
      await b.svc.started()
      assert.equal(b.spawned(), 0)
      assert.match((await status(b)).portal.reason!, /aberto a outras contas/)
      for (const act of ['remote.on', 'remote.off'] as const) await assert.rejects(b.svc.handle(act, act === 'remote.on' ? { relayUrl: OWN } : {}, APP), /aberto a outras contas/)
      assert.deepEqual(texts(home), before)
      closeFile(file(home, name))
      assert.deepEqual((await status(b)).devices.map((d) => d.id), [DEVICE])
      await b.svc.handle('remote.on', {}, APP)
      assert.equal(b.spawned(), 1)
      assert.equal(texts(home)['devices.json'], before['devices.json'])
      await b.svc.dispose()
    })
  }

  test('a registry larger than a key file is still read', async () => {
    const home = openHome()
    await legacy(home)
    const reg = JSON.parse(readFileSync(file(home, 'devices.json'), 'utf8')) as { devices: Record<string, unknown>[] }
    reg.devices[0]!.later = 'x'.repeat(200_000)
    writeFileSync(file(home, 'devices.json'), JSON.stringify(reg))
    const b = bench(home)
    assert.deepEqual((await status(b)).devices.map((d) => d.id), [DEVICE])
    await b.svc.dispose()
  })
})

test('a tetherd with its stderr nowhere, whose worker wrote its key, leaves with its own exit code', async () => {
  const home = openHome()
  const pipe = uniquePipe(home) // its own, named in the child's environment: the default is the person's tether
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('TETHER_')))
  const child = spawn(process.execPath, [fileURLToPath(new URL('../../src/daemon/main.ts', import.meta.url))], {
    env: { ...env, TETHER_HOME: home, TETHER_PIPE: pipe, TETHER_EXECUTOR: 'worker' }, stdio: 'ignore', windowsHide: true,
  })
  const left = new Promise((r) => child.on('exit', r))
  try {
    await waitUntil(() => existsSync(pipeKeyPath(home)), 60_000, 'tetherd wrote its key')
    const client = await DaemonClient.open(pipe, 'cli', { home })
    await client.request({ t: 'shutdown' })
    client.close()
    assert.equal(await left, 0)
  } finally { child.kill() }
})
