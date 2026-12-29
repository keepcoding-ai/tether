// RR1 step 1.3 on the bench: a tetherd of its own (home under TETHER_BENCH_DIR or the system temp, never the person's),
// the `remote` extension, the real portal process (src/remoted/main.ts), a fake relay in this process that checks the
// house and repasses frames, and a test device made of DevicePairing / DeviceHandshake. Played in order: switch on,
// pair with the SAS typed on the house's side, persist, open sessions, list who waits (a fake slot in `waiting`), the
// gate of the operations table, renewal, reconnection after a network cut, revocation, the portal's credential, the
// canary and off; and, on a House in this process, a session past the idle time. Numbers in [brackets] are the negative tests of fio-spec 9.2.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DaemonClient, DaemonError } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { b64url, EVT, fromB64url, generateRoleKey, IDLE_LOCK_MS, OP_CODES, PRESENCE, RES_STATUS, toHex } from '../../src/remote/index.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { AttentionView } from '../../src/remoted/attention.ts'
import { pipeWrites } from '../../src/remoted/writes.ts'
import { manifest } from '../../extensions/remote/manifest.ts'
import { activateWith } from '../../extensions/remote/daemon.ts'
import { removeHome, uniquePipe } from './daemon.helpers.ts'
import { ORIGIN, present, registerAndUnlock } from './remoted.authenticator.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import { benchHome, FakeRelay, TestDevice, until, type DeviceSession } from './remoted.helpers.ts'

const OP = { info: 0x0001, renew: 0x0002, register: 0x0005, revokeSelf: 0x0006, list: 0x0100, watch: 0x0101, deviceList: 0x0600, deviceRevoke: 0x0601 }
const CANARY = `canario-${randomBytes(6).toString('hex')}`

const ext = async (c: DaemonClient, name: string, args?: Record<string, unknown>): Promise<Record<string, unknown>> =>
  (await c.request({ t: 'ext-request', ext: 'remote', name, ...(args ? { args } : {}) })).result as Record<string, unknown>

describe('remote portal on the bench (RR1.3)', () => {
  const home = benchHome()
  const pipe = uniquePipe(home)
  const noticeFile = join(home, 'notices.txt')
  const logs: string[] = []
  const env: NodeJS.ProcessEnv = {
    ...process.env, TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_NOTICE: noticeFile, TETHER_TEST_REMOTE_TICK_MS: '200',
    TETHER_TEST_REMOTE_DENY_AFTER_MS: '1500', API_SECRET_TOKEN: CANARY, NODE_TLS_REJECT_UNAUTHORIZED: '0',
  }
  const door = new DoorHost({ log: () => {} })
  let daemon: Daemon
  let extHost: DaemonExtensionHost
  let relay: FakeRelay
  let app: DaemonClient
  let cli: DaemonClient
  let device: TestDevice
  let fresh: DeviceSession
  let pairCode = ''
  let sasShown = ''
  const pipeLines: string[] = []

  before(async () => {
    relay = await FakeRelay.start()
    extHost = new DaemonExtensionHost({
      home, log: (m) => logs.push(m), door,
      extensions: [{ manifest, activate: (api) => activateWith(api, { env }).disposables }],
    })
    extHost.activate()
    daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, door, log: (m) => logs.push(m) })
    extHost.emitStarted()
    app = await DaemonClient.open(pipe, 'app', { home })
    cli = await DaemonClient.open(pipe, 'cli', { home })
    // A spy of the pipe: a greeted client that keeps every transmission it gets (E-7 (c), test 52).
    const spy = await DaemonClient.open(pipe, 'test', { home })
    for (const ev of ['state', 'removed', 'profiles', 'proc', 'desks', 'object', 'ext-event'] as const) {
      spy.on(ev as 'state', (...a: unknown[]) => pipeLines.push(JSON.stringify(a)))
    }
    device = await TestDevice.make(relay)
  })

  after(async () => {
    try { await ext(cli, 'remote.off') } catch { /* already off */ }
    app?.close()
    cli?.close()
    extHost?.dispose()
    await daemon?.close()
    await relay?.close()
    await removeHome(home)
  })

  test('remote.on from the app: <home>/remote/ is made private, the portal comes up and the relay admits the house', async () => {
    assert.deepEqual(await ext(app, 'remote.on', { relayUrl: relay.url }), { on: true })
    await until(() => relay.linkUp, 20_000, 'the house authenticated at the relay')
    const status = await ext(cli, 'remote.status')
    assert.equal(status.on, true)
    assert.equal((status.portal as { state: string }).state, 'up')
    assert.equal(status.link, 'up')
    assert.match(String(status.fingerprint), /^[a-z2-7]{4}( [a-z2-7]{4}){4}$/)
    // M-7: the folder grants nothing to anyone but the user (Windows: protected DACL, no inherited entry).
    if (process.platform === 'win32') {
      const dir = join(home, 'remote')
      const acl = execFileSync('icacls', [dir], { encoding: 'utf8' }).replace(dir, '') // the entries, not the path
      assert.doesNotMatch(acl, /\(I\)/, 'no inherited entry')
      assert.doesNotMatch(acl, /Everyone|Todos|Users|Usuários|Authenticated/i)
    }
    for (const f of ['house.key', 'relay.key', 'ticket.key', 'config.json']) assert.ok(existsSync(join(home, 'remote', f)), f)
  })

  test('the portal is the pipe client `remote` because it holds the credential; a hello as remote without it is cli [45]', async () => {
    const none = await DaemonClient.open(pipe, 'remote', { home })
    assert.equal(none.hello.client, 'cli')
    none.close()
    const wrong = await DaemonClient.open(pipe, 'remote', { home, cred: randomBytes(32).toString('hex') })
    assert.equal(wrong.hello.client, 'cli')
    wrong.close()
  })

  test('pairing: begun on the app (a native notice), the device shows the SAS, a wrong entry counts, the right one pairs and persists', async () => {
    const begun = await ext(app, 'pair.begin')
    pairCode = String(begun.code)
    assert.match(pairCode, /^\d{3} \d{3} \d{3} \d{3} \d{3}$/)
    assert.match(String(begun.qr), /^#pair=[A-Za-z0-9_-]+$/)
    assert.equal(begun.state, 'open')
    await until(() => existsSync(noticeFile) && /pareamento de aparelho foi iniciado/.test(readFileSync(noticeFile, 'utf8')), 5_000, 'the native notice of pair.begin')
    // Another connection, even the app's kind, does not see or drive this ticket (E-7 (c)).
    const otherApp = await DaemonClient.open(pipe, 'app', { home })
    await assert.rejects(ext(otherApp, 'pair.state', { pairId: begun.pairId }), (e: unknown) => e instanceof DaemonError && e.code === 'door-denied')
    otherApp.close()

    const { sas, done } = await device.pair(pairCode, { name: 'Telefone‮de teste', caps: 0x01 })
    sasShown = await sas
    assert.match(sasShown, /^\d{6}$/)
    let view: Record<string, unknown> = {}
    for (let i = 0; i < 100 && view.state !== 'waiting-sas'; i++) { view = await ext(app, 'pair.state', { pairId: begun.pairId }); await new Promise((r) => setTimeout(r, 100)) }
    assert.equal(view.state, 'waiting-sas')
    assert.equal((view.device as { declaredName: string }).declaredName, 'Telefonede teste', 'the declared name is shown sanitized (no RLO)')
    const wrong = sasShown === '000000' ? '111111' : '000000'
    const afterWrong = await ext(app, 'pair.sas', { pairId: begun.pairId, digits: wrong })
    assert.equal(afterWrong.triesLeft, 2)
    await ext(app, 'pair.sas', { pairId: begun.pairId, digits: `${sasShown.slice(0, 3)} ${sasShown.slice(3)}` })
    const s = await done
    assert.ok(!('failed' in s), `paired: ${JSON.stringify(s)}`)
    fresh = s as DeviceSession
    for (let i = 0; i < 50 && view.state !== 'done'; i++) { view = await ext(app, 'pair.state', { pairId: begun.pairId }); await new Promise((r) => setTimeout(r, 100)) }
    assert.equal(view.state, 'done')
    const reg = JSON.parse(readFileSync(join(home, 'remote', 'devices.json'), 'utf8')) as { devices: { deviceId: string; state: string; pubD: string; name: string }[] }
    assert.equal(reg.devices.length, 1)
    assert.equal(reg.devices[0]!.state, 'active')
    assert.equal(reg.devices[0]!.deviceId, toHex(device.result!.deviceId))
    assert.equal(reg.devices[0]!.pubD, toHex(device.kD.pub))
    assert.match(readFileSync(noticeFile, 'utf8'), /foi pareado/)
  })

  test('the session that concluded the pairing answers session.info; uv.register is only for it, and without the PWA origin it registers nothing [42]', async () => {
    const info = await fresh.request(OP.info)
    assert.equal(info.status, RES_STATUS.ok)
    assert.equal(info.body.deviceId, toHex(device.result!.deviceId))
    const reg = await fresh.request(OP.register, {}, { actId: randomBytes(16) })
    assert.deepEqual([reg.status, reg.body.error], [RES_STATUS.failed, 'refused'])
  })

  let slotA = ''
  let session: DeviceSession

  test('a normal session: presence comes from the registry, not from `caps` [57]; uv.register outside fresh-pair is refused [42]', async () => {
    const s = await device.connect()
    assert.ok(!('failed' in s), `connected: ${JSON.stringify(s)}`)
    session = s as DeviceSession
    assert.equal(session.info!.presence, PRESENCE.noCredential, 'caps said "I have an authenticator", the registry has no credential')
    const reg = await session.request(OP.register, {}, { actId: randomBytes(16) })
    assert.equal(reg.status, RES_STATUS.presenceRequired)
  })

  test('attention.list and attention.watch: a fake slot in `waiting` shows by id, name, kind and since; nothing else of it', async () => {
    const profile = (await cli.request({ t: 'profile-save', profile: { name: 'Perfil canário', agent: 'shell', args: [CANARY], env: { API_TOKEN: CANARY } } })).profile!
    const cwd = join(home, `projeto-${CANARY}`)
    mkdirSync(cwd)
    slotA = (await cli.request({ t: 'create', kind: 'shell', cwd, name: 'Revisor', args: [CANARY], start: false, profileId: profile.id })).slot!.slotId
    await cli.request({ t: 'ronda-set', slotId: slotA, interval: '20m', nudge: `pedido ${CANARY}`, criterion: `pare ${CANARY}` }).catch(() => undefined)
    const watch = await session.request(OP.watch)
    assert.equal(watch.status, RES_STATUS.ok)
    door.port!.signal(slotA, 'waiting')
    const evt = await until(() => session.events.find((e) => (e.body.items as { id: string }[]).some((i) => i.id === slotA)), 10_000, 'attention.changed with the slot')
    assert.equal(evt.evt, 0x0100)
    const list = await session.request(OP.list)
    assert.equal(list.status, RES_STATUS.ok)
    const items = list.body.items as Record<string, unknown>[]
    const item = items.find((i) => i.id === slotA)!
    assert.deepEqual(Object.keys(item).sort(), ['id', 'kind', 'name', 'since'])
    assert.deepEqual([item.name, item.kind], ['Revisor', 'shell'])
    assert.doesNotMatch(JSON.stringify(list.body), new RegExp(CANARY))
  })

  test('the gate of the table: no line → 0x02, per-act without a credential → 0x05 [40], a line not served yet → not-implemented, strict body', async () => {
    assert.equal((await session.request(0x7777)).status, RES_STATUS.unknownOp)
    assert.equal((await session.request(OP.deviceRevoke, { deviceId: '00' }, { actId: randomBytes(16) })).status, RES_STATUS.presenceRequired)
    const dl = await session.request(OP.deviceList)
    assert.deepEqual([dl.status, dl.body.error], [RES_STATUS.failed, 'not-implemented'])
    assert.equal((await session.request(OP.list, { extra: 1 })).status, RES_STATUS.badRequest)
    assert.equal((await session.request(OP.renew, { pubA: 'x' })).status, RES_STATUS.badRequest, 'a mutating line without actId')
    assert.equal((await session.request(OP.info, {}, { raw: new TextEncoder().encode('[1]') })).status, RES_STATUS.badRequest)
  })

  // The renewal itself, [47] and [61] run in-process with the rhythm lowered (remoted.renew.test.ts): here the real portal
  // keeps its rhythm, and a ticket just issued is not renewed (M-1).
  test('admit.renew: a ticket just issued is not renewed (limit, nothing written); one act per actId, the same answer [44]', async () => {
    const before = readFileSync(join(home, 'remote', 'devices.json'), 'utf8')
    const kA2 = (await generateRoleKey('admission')).key
    const actId = new Uint8Array(randomBytes(16))
    const a = await session.request(OP.renew, { pubA: b64url(kA2.pub) }, { actId })
    const b = await session.request(OP.renew, { pubA: b64url(kA2.pub) }, { actId })
    assert.equal(a.status, RES_STATUS.limit)
    assert.deepEqual(b, a)
    assert.equal(readFileSync(join(home, 'remote', 'devices.json'), 'utf8'), before, 'the registry was not written')
    const ok = await device.connect()
    assert.ok(!('failed' in ok), 'the device keeps its ticket')
    ;(ok as DeviceSession).leg.close()
  })

  test('the network drops: the portal dials again, the house is admitted again and a device connects again', async () => {
    const before = relay.houseAuths
    relay.dropHouse()
    await until(() => session.closed, 5_000, 'the old session ends with its route')
    await until(() => relay.houseAuths > before && relay.linkUp, 20_000, 'the house back at the relay')
    const s = await device.connect()
    assert.ok(!('failed' in s), `reconnected: ${JSON.stringify(s)}`)
    session = s as DeviceSession
    assert.equal((await session.request(OP.info)).status, RES_STATUS.ok)
  })

  test('the fourth session of one device takes the place of its stalest: never more than SESSIONS_PER_DEVICE [62]', async () => {
    // The sessions closed by earlier tests must be gone from the house's count first (a ROUTE_CLOSE travels).
    for (let i = 0; i < 100 && (await ext(cli, 'remote.status')).sessions !== 1; i++) await new Promise((r) => setTimeout(r, 50))
    assert.equal((await ext(cli, 'remote.status')).sessions, 1)
    const two = await device.connect()
    const three = await device.connect()
    assert.ok(!('failed' in two) && !('failed' in three))
    assert.equal((await session.request(OP.info)).status, RES_STATUS.ok)
    const four = await device.connect()
    assert.ok(!('failed' in four), JSON.stringify(four))
    await until(() => (two as DeviceSession).closed, 5_000, 'the one with the oldest request yields')
    assert.deepEqual([(two as DeviceSession).closed, session.closed], [{ by: 'peer', code: 0x03 }, undefined])
    assert.equal((await ext(cli, 'remote.status')).sessions, 3)
    ;(three as DeviceSession).leg.close()
    ;(four as DeviceSession).leg.close()
  })

  test('revocation from the CLI: the live session falls in under a second with CLOSE(0x04), the next admission gets R_FAIL [37]', async () => {
    const id = toHex(device.result!.deviceId)
    const t0 = Date.now()
    const r = await ext(cli, 'device.revoke', { device: id.slice(0, 8) })
    assert.equal((r.device as { state: string }).state, 'revoked')
    await until(() => session.closed, 2_000, 'the session closed by the house')
    assert.ok(Date.now() - t0 < 1_000, `fell in ${Date.now() - t0} ms`)
    assert.deepEqual(session.closed, { by: 'peer', code: 0x04 })
    assert.deepEqual(await device.connect(), { failed: 'relay-refused' })
    const reg = JSON.parse(readFileSync(join(home, 'remote', 'devices.json'), 'utf8')) as { devices: { state: string }[] }
    assert.equal(reg.devices[0]!.state, 'revoked')
  })

  test('the canary and the secrets: no frame in clear, no log, no transmission of the pipe carries them [12, 25, 52]', async () => {
    const wire = relay.allBytes()
    const has = (b: Buffer, s: string | Uint8Array): boolean => b.includes(typeof s === 'string' ? Buffer.from(s, 'utf8') : Buffer.from(s))
    assert.ok(!has(wire, CANARY), 'canary on the wire')
    assert.ok(!has(wire, 'Revisor'), 'a slot name on the wire in clear')
    assert.ok(!has(wire, 'Telefone'), 'the device name on the wire in clear')
    assert.ok(!has(wire, device.result!.deviceId), 'deviceId on the wire in clear')
    assert.ok(!has(wire, device.kD.pub), 'pub_D on the wire in clear')
    const portalLog = readFileSync(join(home, 'tether-remoted.log'), 'utf8')
    const audit = existsSync(join(home, 'remote', 'audit.jsonl')) ? readFileSync(join(home, 'remote', 'audit.jsonl'), 'utf8') : ''
    // The canary: never on the remote wire nor in the logs of the remote side. (The pipe's own broadcasts of slots carry
    // args and folders to its greeted clients, with env values masked: that is the pipe's contract, not the remote's.)
    for (const text of [portalLog, logs.join('\n'), audit]) assert.doesNotMatch(text, new RegExp(CANARY), 'canary in a log')
    // The pairing's secrets: never in a log, the audit or any transmission a spy of the pipe gets (E-7 (c)).
    const digits = pairCode.replace(/ /g, '')
    for (const text of [portalLog, logs.join('\n'), audit, pipeLines.join('\n')]) {
      assert.ok(!text.includes(pairCode) && !text.includes(digits), 'the pairing code in a log or a transmission')
      assert.ok(!new RegExp(`(^|\\D)${sasShown}(\\D|$)`).test(text), 'the SAS in a log or a transmission')
    }
    assert.ok(!pipeLines.some((l) => /"pair|sas"|pairId|"code"/i.test(l)), 'no transmission names the pairing at all')
    assert.ok(audit.length > 0 && /"act":"pair.begin"/.test(audit), 'the audit has the acts')
  })

  test('remote.off ends the sessions with CLOSE(0x06)', async () => {
    await ext(cli, 'remote.off')
    await ext(app, 'remote.on', { relayUrl: relay.url })
    await until(() => relay.linkUp, 20_000, 'the house back at the relay')
    const d2 = await TestDevice.make(relay)
    const begun = await ext(app, 'pair.begin')
    const { sas, done } = await d2.pair(String(begun.code))
    const digits = await sas
    for (let i = 0; i < 100; i++) { if ((await ext(app, 'pair.state', { pairId: begun.pairId })).state === 'waiting-sas') break; await new Promise((r) => setTimeout(r, 100)) }
    await ext(app, 'pair.sas', { pairId: begun.pairId, digits })
    await done
    const live = await d2.connect() as DeviceSession
    assert.equal((await live.request(OP.info)).status, RES_STATUS.ok)
    await ext(cli, 'remote.off')
    await until(() => live.closed, 3_000, 'the live session closed by remote.off')
    assert.deepEqual(live.closed, { by: 'peer', code: 0x06 })
    await until(() => !relay.linkUp, 5_000, 'the house left the relay')
    const st = await ext(cli, 'remote.status')
    assert.deepEqual([st.on, (st.portal as { state: string }).state], [false, 'off'])
  })
})

// Silence never closes a session: the idle time locks the DEVICE (src/remoted/uv.ts), and the link it keeps is what brings
// it an event when it is unlocked, on this session or another.
describe('a session past the idle time', () => {
  const SAY = OP_CODES['channels.say']
  const STEP_MS = 30_000 // under HB_TIMEOUT: the heartbeats of each step are answered before the next
  let skew = 0
  const attention = new AttentionView()
  let bench: HouseBench
  before(async () => {
    bench = await startHouseBench({ origin: ORIGIN, attention, now: () => Date.now() + skew, presenceClock: { idleMs: IDLE_LOCK_MS }, writes: pipeWrites(async () => ({ result: { line: { seq: 1 } } })) })
  })
  after(async () => { await bench?.stop() })

  test('it stays open and gets events; once the device locks an act is answered `locked` and no event goes; unlocked, it goes on', async () => {
    const other = bench.fresh
    const auth = await registerAndUnlock(other, bench.device.kD.pub)
    const silent = await bench.connect()
    assert.equal((await silent.request(OP.watch)).status, RES_STATUS.ok)
    const pass = async (ms: number, each: () => Promise<unknown>): Promise<void> => {
      for (let left = ms; left > 0; left -= STEP_MS) { skew += STEP_MS; await each(); await new Promise((r) => setTimeout(r, 150)) }
    }
    const changes = (): number => silent.events.filter((e) => e.evt === EVT.attentionChanged.code).length
    const waits = (slotId: string): void => attention.state({ slotId, attention: 'waiting' } as SlotState)
    const say = (): Promise<{ status: number }> => silent.request(SAY, { channel: 'c_1', text: 'oi' }, { actId: new Uint8Array(randomBytes(16)) })

    // The person acts on the other session: this one is silent for longer than the idle time, and nothing closes it.
    await pass(IDLE_LOCK_MS + 2 * STEP_MS, () => present(other, auth))
    assert.equal(silent.closed, undefined)
    const seen = changes()
    waits('s-1')
    await until(() => changes() > seen || undefined, 3_000, 'the event on the silent session')

    // Nobody acts: the device locks, the session is there.
    await pass(IDLE_LOCK_MS + 2 * STEP_MS, async () => {})
    assert.equal(silent.closed, undefined)
    assert.equal((await say()).status, RES_STATUS.locked)
    const locked = changes()
    waits('s-2')
    await new Promise((r) => setTimeout(r, 500))
    assert.equal(changes(), locked, 'nothing of the content goes to a locked device')

    assert.equal((await present(silent, auth)).status, RES_STATUS.ok)
    waits('s-3')
    await until(() => changes() > locked || undefined, 3_000, 'the event after the unlock, on the same session')
    assert.equal((await say()).status, RES_STATUS.ok)
    assert.equal(silent.closed, undefined)
  })
})
