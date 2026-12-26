// The relay of the remote in the daemon half (RR8 step 5, extensions/remote/daemon/service.ts and audit.ts): off by default,
// the Keep's relay only with its terms accepted (the version written, an older one asked again), an own relay without
// terms, the config of before served as `own`, and a relay change that leaves the paired devices out: refused without the
// confirmation, and with it every paired device revoked before the new relay is served. Each step has its security line.
// A fake portal on the IPC side; bench homes; never the person's tether.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { agentExecutor } from '../../src/agents/agent-exec.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { FromPortal, ToPortal } from '../../src/remoted/ipc.ts'
import type { PortalChild } from '../../extensions/remote/daemon/portal.ts'
import { RemoteService } from '../../extensions/remote/daemon/service.ts'
import { securityLine } from '../../extensions/remote/daemon/audit.ts'
import { KEEP_DOWN, KEEP_RELAY, KEEP_TERMS, KEEP_UNAVAILABLE, RELAY_CHANGE_WARNING } from '../../extensions/remote/rules.ts'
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
  spawned: () => number
  killed: () => number
  say: (m: FromPortal) => void
}

/** `keepAvailable`: the Keep's relay up, to walk its path (default); 'as-built' leaves the service with KEEP_RELAY.available. */
function bench(home: string, o: { keepTerms?: { version: number; text: string }; keepAvailable?: boolean | 'as-built'; log?: (m: string) => void } = {}): Bench {
  const available = o.keepAvailable ?? true
  const toPortal: ToPortal[] = []
  let onMessage: ((m: FromPortal) => void) | undefined
  let spawned = 0
  let killed = 0
  const fake: PortalChild = { pid: 4300, send: (m) => toPortal.push(m), kill: async () => { killed++ } }
  const svc = new RemoteService({
    home, io: nodeIo, log: o.log ?? (() => {}), env: {}, executor: agentExecutor(), ...(o.keepTerms ? { keepTerms: o.keepTerms } : {}),
    ...(available !== 'as-built' ? { keepAvailable: available } : {}),
    spawn: async (s) => { onMessage = s.onMessage; spawned++; return fake },
  })
  return { svc, toPortal, spawned: () => spawned, killed: () => killed, say: (m) => onMessage!(m) }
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
  const ticket = { ticketId: deviceId.slice(0, 32), exp: Math.floor(Date.now() / 1000) + 3600, keyId: deviceId.slice(0, 16) }
  b.say({ t: 'ask', id: 100 + n, ask: 'paired', device: { deviceId, pubD: '04' + '11'.repeat(64), name: 'Telefone', ver: 1, access: 'code' }, ticket })
  await until(() => answers() > n, 5_000, 'paired answered')
  b.say({ t: 'note', note: 'acked', deviceId })
}

const config = (home: string): Record<string, unknown> => JSON.parse(readFileSync(join(home, 'remote', 'config.json'), 'utf8')) as Record<string, unknown>
const lines = (home: string, f: string): Record<string, string>[] => {
  try { return readFileSync(join(home, 'remote', f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, string>) } catch { return [] }
}
const status = async (svc: RemoteService): Promise<Record<string, unknown>> => (await svc.handle('remote.status', {}, APP)) as Record<string, unknown>
const devices = async (svc: RemoteService): Promise<{ id: string; state: string }[]> =>
  ((await svc.handle('device.list', {}, APP)) as { devices: { id: string; state: string }[] }).devices

describe('remote: the relay chosen, off by default', () => {
  const homes: string[] = []
  const home = (): string => { const h = benchHome(); homes.push(h); return h }
  after(async () => { for (const h of homes) await removeHome(h) })

  test('never chosen: off, nothing served; the status says the mode and the Keep\'s terms in force', async () => {
    const b = bench(home())
    await b.svc.started()
    const s = await status(b.svc)
    assert.equal(s.on, false)
    assert.equal(s.mode, 'off')
    assert.equal(s.accepted, undefined)
    assert.deepEqual(s.keepTerms, { version: KEEP_TERMS.version, text: KEEP_TERMS.text })
    assert.equal(b.spawned(), 0)
    await assert.rejects(b.svc.handle('remote.on', {}, APP), /escolha o relay da Keep ou informe o seu/)
    await b.svc.dispose()
  })

  test('the Keep\'s relay: refused without the acceptance or with another version; accepted, it is served and the version is written', async () => {
    const h = home()
    const b = bench(h)
    await assert.rejects(b.svc.handle('remote.on', { relay: 'keep' }, APP), (e: Error) => e.message.includes(KEEP_TERMS.text) && /aceite antes/.test(e.message))
    await assert.rejects(b.svc.handle('remote.on', { relay: 'keep', accept: KEEP_TERMS.version + 1 }, APP), /não é o texto atual/)
    await assert.rejects(b.svc.handle('remote.on', { relay: 'keep', accept: 1, relayUrl: OWN }, APP), /já traz os endereços/)
    assert.equal(b.spawned(), 0)
    assert.deepEqual(await b.svc.handle('remote.on', { relay: 'keep', accept: KEEP_TERMS.version }, APP), { on: true })
    const init = upNow(b)
    assert.equal(init.relayUrl, KEEP_RELAY.relayUrl)
    assert.equal(init.webUrl, KEEP_RELAY.webUrl)
    const c = config(h)
    assert.equal(c.mode, 'keep')
    assert.equal((c.accepted as { version: number }).version, KEEP_TERMS.version)
    assert.ok(!Number.isNaN(Date.parse((c.accepted as { at: string }).at)), 'when it was accepted')
    const s = await status(b.svc)
    assert.deepEqual([s.mode, s.relay, s.webUrl], ['keep', 'relay.tether.keepcoding.app', KEEP_RELAY.webUrl])
    // Off and on again: the acceptance holds, nothing is asked.
    await b.svc.handle('remote.off', {}, { client: 'cli', conn: 2 })
    assert.equal(config(h).mode, 'off')
    assert.deepEqual(await b.svc.handle('remote.on', {}, APP), { on: true }, 'back to the last relay')
    assert.equal(config(h).mode, 'keep')
    await b.svc.dispose()
    const sec = lines(h, 'audit-security.jsonl')
    assert.ok(sec.some((l) => l.act === 'remote.accept' && l.result === `v:${KEEP_TERMS.version}` && l.target === 'app'), 'the acceptance with its version')
    assert.ok(sec.some((l) => l.act === 'remote.relay' && l.result === 'keep:relay.tether.keepcoding.app'), 'the choice with the host')
    assert.ok(sec.some((l) => l.act === 'remote.on' && l.result === 'refused:bad-request'), 'the refusals are lines too')
    assert.doesNotMatch(readFileSync(join(h, 'remote', 'audit.jsonl'), 'utf8'), /cifrado/, 'never the text itself')
  })

  test('a newer text: whoever is on stays on and sees it; switching on asks again; the new version is accepted', async () => {
    const h = home()
    await agentExecutor().run('ensurePrivateDir', [join(h, 'remote')])
    await writeFile(join(h, 'remote', 'config.json'), JSON.stringify({ v: 2, mode: 'keep', last: 'keep', accepted: { version: 1, at: '2026-11-01T00:00:00.000Z' }, houseName: 'Casa' }))
    const terms = { version: 2, text: 'Texto novo do relay.' }
    const b = bench(h, { keepTerms: terms })
    await b.svc.started()
    assert.equal(b.spawned(), 1, 'on before the new text: still on')
    upNow(b)
    const s = await status(b.svc)
    assert.deepEqual([s.on, (s.accepted as { version: number }).version, (s.keepTerms as { version: number }).version], [true, 1, 2])
    await b.svc.handle('remote.off', {}, APP)
    await assert.rejects(b.svc.handle('remote.on', { relay: 'keep' }, APP), /Texto novo do relay/)
    await assert.rejects(b.svc.handle('remote.on', { relay: 'keep', accept: 1 }, APP), /não é o texto atual/, 'the old version is not enough')
    assert.deepEqual(await b.svc.handle('remote.on', { relay: 'keep', accept: 2 }, APP), { on: true })
    assert.equal((config(h).accepted as { version: number }).version, 2)
    await b.svc.dispose()
  })

  test('T8-9: on the Keep\'s relay with it taken down, the portal does not start and the status says why; up and accepted, it starts', async () => {
    const h = home()
    await agentExecutor().run('ensurePrivateDir', [join(h, 'remote')])
    await writeFile(join(h, 'remote', 'config.json'), JSON.stringify({ v: 2, mode: 'keep', last: 'keep', accepted: { version: KEEP_TERMS.version, at: '2026-11-01T00:00:00.000Z' }, houseName: 'Casa' }))
    const logged: string[] = []
    const down = bench(h, { keepAvailable: false, log: (m) => logged.push(m) })
    await down.svc.started()
    assert.equal(down.spawned(), 0, 'no portal through a relay the Keep took down')
    const s = await status(down.svc)
    assert.deepEqual([s.on, s.mode, s.portal], [true, 'keep', { state: 'refused', reason: KEEP_DOWN }], 'the mode as chosen, and why nothing serves')
    assert.ok(logged.some((l) => l.includes(KEEP_DOWN)), 'the reason is in the log')
    assert.equal(config(h).mode, 'keep', 'the config untouched: the Keep\'s relay coming back switches it on again')
    await down.svc.dispose()

    const up = bench(h, { keepAvailable: true })
    await up.svc.started()
    assert.equal(up.spawned(), 1, 'up and accepted: the portal starts')
    assert.equal(upNow(up).relayUrl, KEEP_RELAY.relayUrl)
    assert.deepEqual((await status(up.svc)).portal, { state: 'up', pid: 4300 })
    await up.svc.dispose()
  })

  test('an own relay asks no acceptance; a relayUrl alone is own, as before; acceptance offered to it is refused', async () => {
    const h = home()
    const b = bench(h)
    await assert.rejects(b.svc.handle('remote.on', { relay: 'own', relayUrl: OWN, accept: 1 }, APP), /não pede aceite/)
    assert.deepEqual(await b.svc.handle('remote.on', { relayUrl: OWN, webUrl: 'https://pwa.example/' }, APP), { on: true })
    assert.equal(upNow(b).relayUrl, OWN)
    const c = config(h)
    assert.deepEqual([c.mode, c.last, c.relayUrl, c.webUrl, c.accepted], ['own', 'own', OWN, 'https://pwa.example/', undefined])
    const s = await status(b.svc)
    // The screen fills the field again with the whole address ("Ligar de novo" and "Trocar servidor" never start empty);
    // anything but the app sees the host alone (a query string may carry what only the person typed).
    assert.deepEqual(s.own, { relay: 'localhost:9', relayUrl: OWN, webUrl: 'https://pwa.example/' })
    const byCli = (await b.svc.handle('remote.status', {}, { client: 'cli', conn: 2 })) as Record<string, unknown>
    assert.deepEqual(byCli.own, { relay: 'localhost:9', webUrl: 'https://pwa.example/' })
    await b.svc.dispose()
    assert.ok(lines(h, 'audit-security.jsonl').some((l) => l.act === 'remote.relay' && l.result === 'own:localhost:9'))
    assert.ok(!lines(h, 'audit.jsonl').some((l) => l.act === 'remote.accept'))
  })

  test('the config of before (on with a relay) is served as own, without acceptance, and nothing is lost', async () => {
    const h = home()
    await agentExecutor().run('ensurePrivateDir', [join(h, 'remote')])
    await writeFile(join(h, 'remote', 'config.json'), JSON.stringify({ v: 1, on: true, relayUrl: OWN, webUrl: 'https://pwa.example/', houseName: 'Casa' }))
    const b = bench(h)
    await b.svc.started()
    const init = upNow(b)
    assert.deepEqual([init.relayUrl, init.webUrl, init.houseName], [OWN, 'https://pwa.example/', 'Casa'])
    const s = await status(b.svc)
    assert.deepEqual([s.on, s.mode, s.accepted], [true, 'own', undefined])
    await b.svc.dispose()
  })
})

describe('remote: switching relays leaves the paired devices out', () => {
  const homes: string[] = []
  after(async () => { for (const h of homes) await removeHome(h) })

  test('refused without the confirmation (the warning said); with it, every paired device revoked, then the new relay served', async () => {
    const h = benchHome()
    homes.push(h)
    const b = bench(h)
    await b.svc.handle('remote.on', { relayUrl: OWN }, APP)
    upNow(b)
    const one = 'ab'.repeat(16)
    const two = 'cd'.repeat(16)
    await pairOne(b, one)
    await pairOne(b, two)
    await until(async () => (await devices(b.svc)).filter((d) => d.state === 'active').length === 2 || undefined, 5_000, 'two active')
    // The same host by another path: the tickets still fit, nothing to confirm, nobody revoked.
    await b.svc.handle('remote.on', { relayUrl: 'ws://localhost:9/v1/house?x=1' }, APP)
    assert.deepEqual((await devices(b.svc)).map((d) => d.state), ['active', 'active'])
    upNow(b)

    await assert.rejects(b.svc.handle('remote.on', { relay: 'keep', accept: KEEP_TERMS.version }, APP), (e: Error) => e.message.startsWith(RELAY_CHANGE_WARNING))
    await assert.rejects(b.svc.handle('remote.on', { relayUrl: 'ws://localhost:10/v1/house' }, APP), (e: Error) => e.message.startsWith(RELAY_CHANGE_WARNING))
    assert.deepEqual((await devices(b.svc)).map((d) => d.state), ['active', 'active'], 'refused: nothing changed')
    assert.equal(config(h).mode, 'own')
    assert.equal(config(h).accepted, undefined, 'a refused change accepts nothing')

    const killedBefore = b.killed()
    assert.deepEqual(await b.svc.handle('remote.on', { relay: 'keep', accept: KEEP_TERMS.version, confirmRelayChange: true }, APP), { on: true })
    assert.equal(b.killed(), killedBefore + 1, 'the portal of the old relay stopped')
    assert.deepEqual((await devices(b.svc)).map((d) => d.state), ['revoked', 'revoked'], 'no device listed as usable')
    const init = upNow(b)
    assert.equal(init.relayUrl, KEEP_RELAY.relayUrl)
    assert.deepEqual(init.devices.map((d) => d.state), ['revoked', 'revoked'])
    assert.deepEqual(init.deny.map((d) => d.ticketId).sort(), [one.slice(0, 32), two.slice(0, 32)].sort(), 'their tickets denied wherever they show up')
    const s = await status(b.svc)
    assert.equal(s.relay, 'relay.tether.keepcoding.app')
    // Off, the devices of the last relay are still the reference: going back to the own relay with nobody paired asks nothing.
    await b.svc.handle('remote.off', {}, APP)
    assert.deepEqual(await b.svc.handle('remote.on', { relay: 'own' }, APP), { on: true }, 'the own relay remembered while on the Keep\'s')
    assert.equal(upNow(b).relayUrl, 'ws://localhost:9/v1/house?x=1')
    await b.svc.dispose()
    const sec = lines(h, 'audit-security.jsonl')
    assert.ok(sec.some((l) => l.act === 'remote.relay-change' && l.result === 'revoked:2' && l.target === 'app'))
    assert.equal(sec.filter((l) => l.act === 'device.revoke' && l.result === 'by:relay-change').length, 2)
    assert.ok(sec.some((l) => l.act === 'remote.relay' && l.result === 'keep:relay.tether.keepcoding.app'))
  })

  test('an own relay that already is the Keep\'s address changes to the Keep\'s without asking: nobody revoked, the portal kept', async () => {
    assert.equal(KEEP_RELAY.available, true, 'published')
    const h = benchHome()
    homes.push(h)
    const b = bench(h, { keepAvailable: 'as-built' })
    await b.svc.handle('remote.on', { relay: 'own', relayUrl: KEEP_RELAY.relayUrl, webUrl: KEEP_RELAY.webUrl }, APP)
    upNow(b)
    await pairOne(b, '12'.repeat(16))
    await until(async () => (await devices(b.svc))[0]?.state === 'active' || undefined, 5_000, 'active')
    const [spawned, killed] = [b.spawned(), b.killed()]
    assert.deepEqual(await b.svc.handle('remote.on', { relay: 'keep', accept: KEEP_TERMS.version }, APP), { on: true }, 'no confirmRelayChange needed')
    assert.deepEqual((await devices(b.svc)).map((d) => d.state), ['active'], 'nobody revoked')
    assert.deepEqual([b.spawned(), b.killed()], [spawned, killed], 'the portal was not restarted')
    const c = config(h)
    assert.deepEqual([c.mode, (c.accepted as { version: number }).version], ['keep', KEEP_TERMS.version])
    await b.svc.dispose()
    assert.ok(!lines(h, 'audit-security.jsonl').some((l) => l.act === 'remote.relay-change' || l.act === 'device.revoke'))
  })

  test('the Keep\'s relay withdrawn: refused first, even confirmed and accepted; nothing accepted, nobody revoked', async () => {
    const h = benchHome()
    homes.push(h)
    const b = bench(h, { keepAvailable: false })
    await b.svc.handle('remote.on', { relayUrl: OWN }, APP)
    upNow(b)
    const one = 'ef'.repeat(16)
    await pairOne(b, one)
    await until(async () => (await devices(b.svc))[0]?.state === 'active' || undefined, 5_000, 'active')
    const before = await status(b.svc)
    const killed = b.killed()
    for (const args of [{ relay: 'keep' }, { relay: 'keep', accept: KEEP_TERMS.version, confirmRelayChange: true }]) {
      await assert.rejects(b.svc.handle('remote.on', args, APP), (e: Error) => e.message === KEEP_UNAVAILABLE, JSON.stringify(args))
    }
    assert.deepEqual((await devices(b.svc)).map((d) => d.state), ['active'], 'nobody revoked')
    const c = config(h)
    assert.deepEqual([c.mode, c.accepted], ['own', undefined], 'nothing accepted, the config untouched')
    assert.equal(b.killed(), killed, 'the portal of the own relay kept serving')
    assert.deepEqual(Object.keys(await status(b.svc)).sort(), Object.keys(before).sort(), 'the status says the same things')
    await b.svc.dispose()
    assert.ok(!lines(h, 'audit-security.jsonl').some((l) => l.act === 'remote.accept' || l.act === 'remote.relay-change'))
  })

  test('the new acts are security lines whatever their result', () => {
    for (const [act, result] of [['remote.relay', 'keep:relay.tether.keepcoding.app'], ['remote.accept', 'v:1'], ['remote.relay-change', 'revoked:2']]) {
      assert.ok(securityLine(act!, result!), act)
    }
  })
})
