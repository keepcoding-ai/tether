// A full deny list at the relay (fio-spec 6.1 E-6, RR8 step 7b) in the daemon half (extensions/remote/daemon/service.ts,
// keys.ts): the portal confirms `deny-full` by its own count and says so with a note; the extension, the only writer of
// <home>/remote/, revokes every paired device (`by:deny-full`), keeps ONLY a new K_T in ticket.key (the old tickets die at
// the relay), empties the deny list, writes its security line, gives the native notice and starts the portal again, whose
// H_AUTH registers the new certificate alone. At most once per LIMITS.ticketRotateEveryS: a second one inside is only
// audited. A fake portal on the IPC side; bench homes; never the person's tether.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { agentExecutor } from '../../src/agents/agent-exec.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { buildHouseAuth, decodeOuter, toHex, verifyHouseAuth } from '../../src/remote/index.ts'
import type { FromPortal, ToPortal } from '../../src/remoted/ipc.ts'
import { KEY_FILES, loadKeys } from '../../src/remoted/keyfiles.ts'
import { LIMITS } from '../../src/remoted/limits.ts'
import type { PortalChild } from '../../extensions/remote/daemon/portal.ts'
import { DENY_FULL_NOTICE, RemoteService } from '../../extensions/remote/daemon/service.ts'
import { removeHome } from './daemon.helpers.ts'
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

const OWN = 'ws://localhost:9/v1/house'
const APP = { client: 'app', conn: 1 } as const

interface Bench {
  svc: RemoteService
  toPortal: ToPortal[]
  notices: string[]
  spawned: () => number
  killed: () => number
  say: (m: FromPortal) => void
  /** The service's clock: moved by the test. */
  clock: { ms: number }
}

function bench(home: string): Bench {
  const toPortal: ToPortal[] = []
  const notices: string[] = []
  const clock = { ms: Date.now() }
  let onMessage: ((m: FromPortal) => void) | undefined
  let spawned = 0
  let killed = 0
  const fake: PortalChild = { pid: 4300, send: (m) => toPortal.push(m), kill: async () => { killed++ } }
  const svc = new RemoteService({
    home, io: nodeIo, log: () => {}, env: {}, executor: agentExecutor(), now: () => clock.ms, notice: (t) => notices.push(t),
    spawn: async (s) => { onMessage = s.onMessage; spawned++; return fake },
  })
  return { svc, toPortal, notices, spawned: () => spawned, killed: () => killed, say: (m) => onMessage!(m), clock }
}

/** The portal comes up and says so: init answered, ready. Returns the init. */
function upNow(b: Bench): Extract<ToPortal, { t: 'init' }> {
  b.say({ t: 'want-init' })
  const init = b.toPortal.filter((m) => m.t === 'init').at(-1) as Extract<ToPortal, { t: 'init' }>
  b.say({ t: 'ready', pid: 4300 })
  return init
}

async function pairOne(b: Bench, deviceId: string): Promise<void> {
  const answers = (): number => b.toPortal.filter((m) => m.t === 'answer').length
  const n = answers()
  const ticket = { ticketId: deviceId.slice(0, 32), exp: Math.floor(b.clock.ms / 1000) + 3600, keyId: deviceId.slice(0, 16) }
  b.say({ t: 'ask', id: 100 + n, ask: 'paired', device: { deviceId, pubD: '04' + '11'.repeat(64), name: 'Telefone', ver: 1, access: 'code' }, ticket })
  await until(() => answers() > n, 5_000, 'paired answered')
  b.say({ t: 'note', note: 'acked', deviceId })
}

const keyText = (home: string, f: string): string => readFileSync(join(home, 'remote', f), 'utf8')
const ticketPubs = (home: string): string[] => (JSON.parse(keyText(home, KEY_FILES.ticket)) as { keys: { pub: string }[] }).keys.map((k) => k.pub)
const lines = (home: string, f: string): Record<string, string>[] => {
  try { return readFileSync(join(home, 'remote', f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, string>) } catch { return [] }
}
const devices = async (svc: RemoteService): Promise<{ id: string; state: string }[]> =>
  ((await svc.handle('device.list', {}, APP)) as { devices: { id: string; state: string }[] }).devices
/** Waits for a security line: the notes run in the registry's chain, and their lines reach the disk after them. */
const lineSeen = (home: string, act: string, result: string): Promise<true> =>
  until(() => lines(home, 'audit-security.jsonl').some((l) => l.act === act && l.result === result) || undefined, 5_000, `${act} ${result}`)

/** The ticket keys the relay registers from the H_AUTH a portal builds from the files on disk (as src/remoted/main.ts does). */
async function registeredTicketKeys(home: string, nowS: number): Promise<string[]> {
  const keys = await loadKeys({ house: keyText(home, KEY_FILES.house), relay: keyText(home, KEY_FILES.relay), ticket: keyText(home, KEY_FILES.ticket) })
  const r = new Uint8Array(32).fill(7)
  const raw = await buildHouseAuth({ r, aud: 'localhost:9', pubH: keys.kH.pub, certR: keys.certR, certsT: keys.certsT, kR: keys.kR, nowS })
  const auth = decodeOuter('house', 'end', raw)
  assert.equal(auth.type, 'H_AUTH')
  const v = await verifyHouseAuth({ auth: auth as Extract<typeof auth, { type: 'H_AUTH' }>, r, aud: 'localhost:9', nowS })
  assert.ok(v.ok, 'the relay accepts the H_AUTH')
  return v.house.ticketKeys.map((k) => toHex(k.pub))
}

describe('remote: K_T changes when the relay\'s deny list is full (E-6)', () => {
  const homes: string[] = []
  const home = (): string => { const h = benchHome(); homes.push(h); return h }
  after(async () => { for (const h of homes) await removeHome(h) })

  test('deny-full confirmed: every device revoked, ONLY a new K_T on disk, the deny list empty, audited, the notice given, and the next portal registers only the new certificate', async () => {
    const h = home()
    const b = bench(h)
    await b.svc.handle('remote.on', { relayUrl: OWN }, APP)
    upNow(b)
    const one = 'aa'.repeat(16), two = 'bb'.repeat(16), three = 'cc'.repeat(16)
    await pairOne(b, one)
    await pairOne(b, two)
    await pairOne(b, three)
    // One revoked before: its ticket is in the deny list until now.
    await b.svc.handle('device.revoke', { device: three }, APP)
    const before = ticketPubs(h)
    assert.equal(before.length, 1)
    const nowS = Math.floor(b.clock.ms / 1000)
    assert.deepEqual(await registeredTicketKeys(h, nowS), before)

    const spawned = b.spawned(), killed = b.killed()
    b.say({ t: 'note', note: 'deny-full' })
    await until(() => b.spawned() > spawned || undefined, 5_000, 'the portal started again')
    assert.equal(b.killed(), killed + 1, 'the portal of the old key stopped')

    // The devices: revoked, the two kept ones by the full list; their revocation reached the portal before it stopped.
    assert.deepEqual((await devices(b.svc)).map((d) => d.state), ['revoked', 'revoked', 'revoked'])
    const revokes = b.toPortal.filter((m): m is Extract<ToPortal, { t: 'revoke' }> => m.t === 'revoke').map((m) => m.deviceId)
    assert.deepEqual(revokes, [three, one, two])
    // The key: one, new; the next portal's H_AUTH registers it alone.
    const after = ticketPubs(h)
    assert.equal(after.length, 1, 'ticket.key holds only the new key')
    assert.notEqual(after[0], before[0])
    assert.deepEqual(await registeredTicketKeys(h, nowS), after, 'the next link presents only the new certificate')
    // The deny list: nothing of the old tickets is denied any more, in the registry nor in the new portal's init.
    const reg = JSON.parse(keyText(h, 'devices.json')) as { devices: { tickets: unknown[]; denied: unknown[] }[] }
    assert.ok(reg.devices.every((d) => d.tickets.length === 0 && d.denied.length === 0))
    const init = upNow(b)
    assert.deepEqual(init.deny, [], 'the new portal starts with an empty deny list')
    assert.deepEqual(init.devices.map((d) => d.state), ['revoked', 'revoked', 'revoked'])
    // The person and the audit.
    assert.deepEqual(b.notices, [DENY_FULL_NOTICE])
    assert.match(DENY_FULL_NOTICE, /parear de novo/)
    await b.svc.dispose()
    const sec = lines(h, 'audit-security.jsonl')
    assert.ok(sec.some((l) => l.act === 'remote.ticket-rotate' && l.result === 'by:deny-full' && l.target === 'revoked:2'))
    assert.equal(sec.filter((l) => l.act === 'device.revoke' && l.result === 'by:deny-full').length, 2)
    // The keys file read back as the portal reads it: K_T and its certificate are the new one's.
    const loaded = await loadKeys({ house: keyText(h, KEY_FILES.house), relay: keyText(h, KEY_FILES.relay), ticket: keyText(h, KEY_FILES.ticket) })
    assert.equal(toHex(loaded.kT.pub), after[0])
    assert.equal(loaded.certsT.length, 1)
  })

  test('a second deny-full inside the window only audits: no new key, no restart, no notice; past the window it changes again', async () => {
    const h = home()
    const b = bench(h)
    await b.svc.handle('remote.on', { relayUrl: OWN }, APP)
    upNow(b)
    const one = 'dd'.repeat(16)
    await pairOne(b, one)
    b.say({ t: 'note', note: 'deny-full' })
    await until(() => b.spawned() === 2 || undefined, 5_000, 'the first change')
    upNow(b)
    const first = ticketPubs(h)

    b.clock.ms += (LIMITS.ticketRotateEveryS - 60) * 1000
    b.say({ t: 'note', note: 'deny-full' })
    await lineSeen(h, 'remote.ticket-rotate', 'held:deny-full')
    assert.equal(b.spawned(), 2, 'no restart inside the window')
    assert.deepEqual(ticketPubs(h), first, 'the same key')
    assert.equal(b.notices.length, 1, 'no second notice')

    b.clock.ms += 120 * 1000
    b.say({ t: 'note', note: 'deny-full' })
    await until(() => b.spawned() === 3 || undefined, 5_000, 'a change past the window')
    assert.notDeepEqual(ticketPubs(h), first)
    assert.equal(ticketPubs(h).length, 1)
    assert.equal(b.notices.length, 2)
    await b.svc.dispose()
    const rot = lines(h, 'audit-security.jsonl').filter((l) => l.act === 'remote.ticket-rotate').map((l) => l.result)
    assert.deepEqual(rot, ['by:deny-full', 'held:deny-full', 'by:deny-full'])
  })

  test('a 0x02 that is not a full list (`deny-rate`, `limit`) reaches the extension only as an audit line: K_T stays, nobody revoked', async () => {
    const h = home()
    const b = bench(h)
    await b.svc.handle('remote.on', { relayUrl: OWN }, APP)
    upNow(b)
    const one = 'ee'.repeat(16)
    await pairOne(b, one)
    const before = ticketPubs(h)
    b.say({ t: 'note', note: 'audit', act: 'relay.notice', result: 'deny-rate' })
    b.say({ t: 'note', note: 'audit', act: 'relay.notice', result: 'limit' })
    await lineSeen(h, 'relay.notice', 'limit')
    assert.equal(b.spawned(), 1)
    assert.deepEqual(ticketPubs(h), before)
    assert.deepEqual((await devices(b.svc)).map((d) => d.state), ['active'])
    assert.deepEqual(b.notices, [])
    await b.svc.dispose()
    assert.ok(!lines(h, 'audit-security.jsonl').some((l) => l.act === 'remote.ticket-rotate'))
  })
})
