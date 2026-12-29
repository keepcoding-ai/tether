// The authenticator code on the side of the registry's writer (extensions/remote/daemon/service.ts, codes.ts): the key made,
// shown once, in use only after a code typed on the machine, killed by the next one; the ways of each device, chosen by the
// app alone; and the portal's asks refused when they do not hold. Bench homes, a fake portal, throwaway keys.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { agentExecutor } from '../../src/agents/agent-exec.ts'
import { askerClassOf } from '../../src/daemon/asker-guard.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import { CODE_CONFIRM_TRIES, CODE_PENDING_MS, CodeStore, type CodeConfirmed, type CodeMade } from '../../extensions/remote/daemon/codes.ts'
import { ensureKeys } from '../../extensions/remote/daemon/keys.ts'
import type { PortalChild } from '../../extensions/remote/daemon/portal.ts'
import { RemoteService } from '../../extensions/remote/daemon/service.ts'
import { ORIGIN, type DeviceEntry, type DeviceView } from '../../extensions/remote/rules.ts'
import { b64url, base32, toHex } from '../../src/remote/bytes.ts'
import { importTotpKey, totpCode, totpStep } from '../../src/remote/totp.ts'
import type { FromPortal, PortalAsk, ToPortal } from '../../src/remoted/ipc.ts'
import { KEY_FILES, TOTP_FILE } from '../../src/remoted/keyfiles.ts'
import { LIMITS } from '../../src/remoted/limits.ts'
import { NO_TRIES, parseTotpFile } from '../../src/remoted/totpfile.ts'
import { keyOfUri } from './remote.authenticator-app.ts'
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
}
const A = 'ab'.repeat(16)
const B = 'cd'.repeat(16)
const entry = (deviceId: string, o: Partial<DeviceEntry> = {}): DeviceEntry => ({
  deviceId, pubD: '04' + '11'.repeat(64), name: 'Navegador (Windows)', access: 'code', state: 'active', scopes: ['attention'],
  createdAt: '2026-11-01T00:00:00.000Z', maxVerUsed: 1,
  tickets: [{ ticketId: deviceId, exp: Math.floor(Date.now() / 1000) + 3600, keyId: deviceId.slice(0, 16) }], usedKeyIds: [], denied: [], ...o,
})
async function seed(home: string, devices: DeviceEntry[]): Promise<void> {
  const dir = join(home, 'remote')
  await agentExecutor().run('ensurePrivateDir', [dir])
  for (const [f, t] of Object.entries(await ensureKeys({}, Math.floor(Date.now() / 1000)))) await writeFile(join(dir, KEY_FILES[f as keyof typeof KEY_FILES]), t!)
  await writeFile(join(dir, 'devices.json'), JSON.stringify({ v: 1, devices }, null, 2) + '\n')
}
function start(home: string) {
  const toPortal: ToPortal[] = [], logs: string[] = [], notices: string[] = []
  let onMessage: ((m: FromPortal) => void) | undefined
  const fake: PortalChild = {
    pid: 4250, kill: async () => {},
    send: (m) => {
      toPortal.push(m)
      if (m.t === 'cmd' && m.cmd === 'status') queueMicrotask(() => onMessage?.({ t: 'reply', id: m.id, ok: true, result: { link: 'up', sessions: 0, houseFingerprint: 'f', live: [] } }))
    },
  }
  const svc = new RemoteService({ home, io: nodeIo, log: (m) => logs.push(m), env: {}, executor: agentExecutor(), notice: (t) => notices.push(t), spawn: async (o) => { onMessage = o.onMessage; return fake } })
  let n = 0
  /** An ask of the portal, and what it is told: undefined when done, or the refusal. */
  const ask = async (a: PortalAsk): Promise<string | undefined> => {
    const id = `t${++n}`
    onMessage!({ t: 'ask', id, ...a } as unknown as FromPortal)
    const r = await until(() => toPortal.find((m): m is Extract<ToPortal, { t: 'answer' }> => m.t === 'answer' && String(m.id) === id), 5_000, 'the answer')
    return r.ok ? undefined : String((r as { error?: unknown }).error ?? 'refused')
  }
  return { svc, toPortal, logs, notices, ask, portal: () => onMessage! }
}
const app = { client: 'app', conn: 1 } as const
const codeOf = async (uri: string, step = 0): Promise<string> => {
  secret = keyOfUri(uri).secret
  return totpCode(await importTotpKey(secret), totpStep(Date.now()) + step)
}
let secret: Uint8Array<ArrayBuffer>

describe('the key of the authenticator code', () => {
  const home = benchHome()
  after(async () => { await removeHome(home) })
  const file = join(home, 'remote', TOTP_FILE)

  test('made, confirmed, spent, and gone: what is written, what the portal is told, and where the key never is', async () => {
    await seed(home, [entry(A, { ways: ['lock', 'code'] }), entry(B)])
    const { svc, toPortal, logs, ask, portal } = start(home)
    await svc.handle('remote.on', { relayUrl: 'ws://localhost:9/v1/house' }, app)
    portal()({ t: 'want-init' }); portal()({ t: 'ready', pid: 4250 })
    type Code = { state: string; pendingUntil?: number; onlyWay: string[] }
    const status = async () => ((await svc.handle('remote.status', {}, app)) as { code: Code }).code
    assert.deepEqual(await status(), { state: 'none', onlyWay: [A] }, 'A allows the code and has no lock registered; B is of its lock alone')
    assert.equal('code' in toPortal.find((m) => m.t === 'init')!, false)

    const made = await svc.handle('code.new', {}, app) as CodeMade
    assert.match(made.uri, /^otpauth:\/\/totp\/Tether:/)
    assert.equal(existsSync(file), false, 'nothing on disk before the first code')
    assert.deepEqual(await status(), { state: 'none', pendingUntil: made.expiresAt, onlyWay: [A] }, 'the URI is given that once')
    const good = await codeOf(made.uri)
    await assert.rejects(svc.handle('code.confirm', { code: good }, { client: 'app', conn: 2 }), /outra tela/)
    await assert.rejects(svc.handle('code.confirm', { code: '12' }, app), /6 números/)
    const wrong = String((Number(good) + 1) % 1e6).padStart(6, '0')
    assert.deepEqual(await svc.handle('code.confirm', { code: wrong }, app), { confirmed: false, why: 'wrong', triesLeft: CODE_CONFIRM_TRIES - 1 })
    assert.equal(existsSync(file), false)
    assert.deepEqual(await svc.handle('code.confirm', { code: good }, app), { confirmed: true })
    const k = parseTotpFile(readFileSync(file, 'utf8'))!
    assert.equal((await status()).state, 'on')
    assert.deepEqual(toPortal.filter((m) => m.t === 'code-key').at(-1), { t: 'code-key', on: true }, 'a signal, not the key')

    // The code that confirmed it is spent; then each step once, only for a device allowed the code, only with this key.
    const spent = (deviceId: string, step: number, keyId = k.keyId) => ask({ ask: 'code-spent', deviceId, keyId, step })
    assert.ok(await spent(A, k.lastStep), 'the code of the confirmation')
    assert.equal(await spent(A, k.lastStep + 1), undefined)
    assert.ok(await spent(A, k.lastStep + 1), 'twice')
    assert.ok(await spent(B, k.lastStep + 2), 'a device with its lock only')
    assert.ok(await spent('00'.repeat(16), k.lastStep + 2), 'no such device')
    assert.ok(await spent(A, k.lastStep + 2, '0'.repeat(16)), 'another key')
    const tries = { wrong: 2, until: 0 }, guesses = [{ t: 1, device: A }, { t: 2, device: B }]
    assert.equal(await ask({ ask: 'code-wrong', deviceId: A, keyId: k.keyId, tries, house: { at: guesses, until: 0, level: 0 } }), undefined)
    const now = parseTotpFile(readFileSync(file, 'utf8'))!
    assert.deepEqual([now.lastStep, now.tries.devices, now.tries.house.at], [k.lastStep + 1, { [A]: tries }, guesses])

    // A service that starts again offers the same key.
    const again = start(home)
    assert.equal(((await again.svc.handle('remote.status', {}, app)) as { code: { state: string } }).code.state, 'on')

    // A new one waits beside it: the file, the portal and the old key are as they were, until the swap.
    const oldText = readFileSync(file, 'utf8')
    const signals = () => toPortal.filter((m) => m.t === 'code-key').length
    const before = signals()
    const second = await svc.handle('code.new', {}, app) as CodeMade
    assert.notEqual(second.uri, made.uri)
    const both = await status()
    assert.deepEqual([both.state, both.pendingUntil, readFileSync(file, 'utf8') === oldText, signals()], ['on', second.expiresAt, true, before])
    assert.equal(await spent(A, k.lastStep + 2), undefined, 'the old one still serves')
    assert.deepEqual(await svc.handle('code.confirm', { code: await codeOf(second.uri) }, app), { confirmed: true })
    const swapped = parseTotpFile(readFileSync(file, 'utf8'))!
    assert.notEqual(swapped.keyId, k.keyId)
    assert.deepEqual(swapped.tries, NO_TRIES())
    assert.equal(signals(), before + 1)
    assert.ok(await spent(A, k.lastStep + 9), 'the key of before')
    const secondText = b64url(secret)
    assert.deepEqual(await svc.handle('code.remove', {}, app), { removed: true })
    assert.deepEqual([await status(), await svc.handle('code.remove', {}, app)], [{ state: 'removed', onlyWay: [A] }, { removed: false }])
    assert.deepEqual(toPortal.filter((m) => m.t === 'code-key').at(-1), { t: 'code-key', on: false })
    // The next start says it too: gone, not never made.
    const after = start(home)
    await after.svc.handle('remote.on', { relayUrl: 'ws://localhost:9/v1/house' }, app)
    after.portal()({ t: 'want-init' })
    assert.equal((after.toPortal.find((m) => m.t === 'init') as Extract<ToPortal, { t: 'init' }>).code, 'gone')

    // Everything said and written, but the key's own file, without either key or a code.
    const dir = join(home, 'remote')
    const acts = await until(() => { const t = readFileSync(join(dir, 'audit.jsonl'), 'utf8'); return t.includes('code.remove') && t }, 5_000, 'the audit on disk')
    const said = [JSON.stringify(toPortal), ...logs, ...readdirSync(dir).filter((f) => f.endsWith('.json') || f.endsWith('.jsonl') || f === TOTP_FILE).map((f) => readFileSync(join(dir, f), 'utf8'))].join('\n')
    const keys = [(JSON.parse(oldText) as { secret: string }).secret, secondText, toHex(secret), base32(secret), new URL(made.uri).searchParams.get('secret')!]
    for (const x of keys) assert.ok(!said.toLowerCase().includes(x.toLowerCase()), 'the key')
    for (const c of [good, wrong]) assert.ok(!new RegExp(`(?<![0-9a-zA-Z])${c}(?![0-9a-zA-Z])`).test(said), 'a code')
    for (const a of ['code.new', 'code.confirm', 'code.remove']) assert.match(acts, new RegExp(`"${a.replace('.', '\\.')}"`))
    await svc.handle('remote.off', {}, app)
  })

  test('a file that does not parse is no key, and its content is in no message', async () => {
    const logs: string[] = []
    const canary = 'CANARYcanaryCANARYcanary123'
    for (const text of [`{"secret":"${canary}"`, JSON.stringify({ v: 1, role: 'totp', keyId: 'x', secret: canary, madeAt: '', lastStep: 0, tries: NO_TRIES() }), 'null', '[]']) {
      const c = new CodeStore({ read: async () => text, write: async () => {}, now: Date.now, log: (m) => logs.push(m), changed: () => {}, known: () => true })
      await c.load()
      assert.deepEqual([c.key, c.status().state], ['gone', 'removed'], 'gone, never "not made"')
    }
    assert.equal(logs.length, 4)
    assert.ok(!logs.join().includes(canary))
  })

  test('the waiting key runs out: by time, and by wrong codes; a disk that fails leaves it unconfirmed', async () => {
    let now = Date.now(), fail = false
    const told: boolean[] = []
    const c = new CodeStore({ read: async () => undefined, write: async () => { if (fail) throw new Error('disk') }, now: () => now, log: () => {}, changed: (on) => told.push(on), known: () => true })
    const at = async (uri: string) => { await codeOf(uri); return totpCode(await importTotpKey(secret), totpStep(now)) }
    let m = await c.make(1, 'casa')
    now += CODE_PENDING_MS
    assert.deepEqual([await c.confirm(1, await at(m.uri)), c.status()], [{ confirmed: false, why: 'over', triesLeft: 0 }, { state: 'none' }])
    m = await c.make(1, 'casa')
    const bad = String((Number(await at(m.uri)) + 1) % 1e6).padStart(6, '0')
    const all: CodeConfirmed[] = []
    for (let i = 0; i < CODE_CONFIRM_TRIES; i++) all.push(await c.confirm(1, bad))
    assert.deepEqual(all.at(-1), { confirmed: false, why: 'over', triesLeft: 0 })
    assert.deepEqual(await c.confirm(1, await at(m.uri)), { confirmed: false, why: 'over', triesLeft: 0 })
    m = await c.make(1, 'casa')
    fail = true
    await assert.rejects(c.confirm(1, await at(m.uri)), /disk/)
    assert.deepEqual([c.key, c.status().pendingUntil !== undefined, told], ['none', true, []])
  })
})

describe('the ways of a device, chosen on the machine', () => {
  const home = benchHome()
  after(async () => { await removeHome(home) })

  test('written, sent to the portal at once, seen in the list; a device of before keeps its lock; what is not a choice changes nothing', async () => {
    await seed(home, [entry(A), entry(B, { state: 'revoked' })])
    const { svc, toPortal, portal } = start(home)
    await svc.handle('remote.on', { relayUrl: 'ws://localhost:9/v1/house' }, app)
    portal()({ t: 'want-init' }); portal()({ t: 'ready', pid: 4250 })
    const list = async () => ((await svc.handle('device.list', {}, app)) as { devices: DeviceView[] }).devices.find((d) => d.id === A)?.ways
    const init = toPortal.find((m) => m.t === 'init') as Extract<ToPortal, { t: 'init' }>
    assert.deepEqual([await list(), init.devices.find((d) => d.deviceId === A)?.ways], [['lock'], ['lock']])
    for (const ways of [['code', 'lock'], ['code'], []]) {
      const r = await svc.handle('device.ways', { device: A, ways }, app) as { device: DeviceView }
      const want = ways.length === 2 ? ['lock', 'code'] : ways
      const on = JSON.parse(readFileSync(join(home, 'remote', 'devices.json'), 'utf8')) as { devices: DeviceEntry[] }
      assert.deepEqual([r.device.ways, await list(), on.devices.find((d) => d.deviceId === A)?.ways], [want, want, want])
      assert.deepEqual((toPortal.filter((m) => m.t === 'device').at(-1) as Extract<ToPortal, { t: 'device' }>).device.ways, want)
    }
    const sent = toPortal.length
    for (const bad of [{ device: A, ways: ['pin'] }, { device: A }, { device: A.slice(0, 8), ways: ['lock'] }, { device: B, ways: ['code'] }]) await assert.rejects(svc.handle('device.ways', bad, app))
    assert.deepEqual([await list(), toPortal.length], [[], sent])
    await svc.handle('remote.off', {}, app)
  })

  test('what is the app\'s alone is refused to every pane by the guard of the pipe, and to an agent that asks it of the app', async () => {
    for (const [name, who] of Object.entries(ORIGIN)) assert.equal(askerClassOf({ t: 'ext-request', ext: 'remote', name }), who === 'app' ? 'person' : 'free', name)
    assert.equal(askerClassOf({ t: 'ext-request', ext: 'other', name: 'code.new' }), 'free')
    const { svc } = start(home)
    await assert.rejects(svc.handle('code.new', {}, { ...app, by: { id: 'x', name: 'um agente' } }), /só é aceito do app/)
  })

  test('the app alone asks for any of it, and the portal has no ask that carries a way or the key', () => {
    for (const r of ['device.ways', 'code.new', 'code.confirm', 'code.remove'] as const) assert.equal(ORIGIN[r], 'app', r)
  })
})

describe('what the person is told, and what a house remembers', () => {
  const home = benchHome()
  after(async () => { await removeHome(home) })
  const file = join(home, 'remote', TOTP_FILE)
  const config = (): { hadCode?: boolean; mode?: string } => JSON.parse(readFileSync(join(home, 'remote', 'config.json'), 'utf8')) as { hadCode?: boolean }

  test('a key in use or removed, a way gained (never one taken), and a device that guesses, named, once; its revocation takes its guesses', async () => {
    await seed(home, [entry(A), entry(B, { ways: ['lock', 'code'], name: 'Navegador (Linux)' })])
    const { svc, notices, ask, portal } = start(home)
    await svc.handle('remote.on', { relayUrl: 'ws://localhost:9/v1/house' }, app)
    portal()({ t: 'want-init' }); portal()({ t: 'ready', pid: 4250 })
    const told = (): string[] => notices.splice(0)
    const made = await svc.handle('code.new', {}, app) as CodeMade
    assert.deepEqual(told(), [])
    await svc.handle('code.confirm', { code: await codeOf(made.uri) }, app)
    assert.match(told().join('|'), /^Uma chave do código[^|]*$/)
    assert.equal(config().hadCode, true)
    await svc.handle('device.ways', { device: A, ways: ['lock', 'code'] }, app)
    assert.match(told().join('|'), /^O aparelho “Navegador \(Windows\)” \(pareado em [^|]*com o código do autenticador\.[^|]*$/)
    await svc.handle('device.ways', { device: A, ways: ['lock'] }, app)
    await svc.handle('device.ways', { device: A, ways: ['lock'] }, app)
    assert.deepEqual(told(), [])

    const { keyId } = parseTotpFile(readFileSync(file, 'utf8'))!
    // `mark`: when the portal last warned of B (src/remoted/codes.ts).
    const wrong = async (n: number, mark?: number, until = 0, to = ask): Promise<string[]> => {
      const at = Array.from({ length: n }, () => ({ t: Date.now(), device: B }))
      const warned = mark === undefined ? {} : { warned: { [B]: mark } }
      assert.equal(await to({ ask: 'code-wrong', deviceId: B, keyId, tries: { wrong: n, until: 0 }, house: { at, until, level: 0, ...(until ? { by: B } : {}), ...warned } }), undefined)
      return told()
    }
    assert.deepEqual(await wrong(LIMITS.codeGuessWarn - 1), [])
    assert.match((await wrong(LIMITS.codeGuessWarn, 1_000)).join('|'), /^Muitos códigos errados[^|]*“Navegador \(Linux\)”[^|]*: 10 em 24 horas\.[^|]*revogue esse aparelho[^|]*$/, 'naming who guesses')
    // `until`: the block of the house that a file of before may carry.
    assert.deepEqual(await wrong(LIMITS.codeGuessWarn + 1, 1_000, Date.now() + 3600_000), [], 'once for one mark')
    assert.deepEqual(parseTotpFile(readFileSync(file, 'utf8'))!.tries.house.warned, { [B]: 1_000 })

    // A service that starts again knows what was said; a mark that advanced is said.
    const again = start(home)
    await again.svc.handle('remote.on', { relayUrl: 'ws://localhost:9/v1/house' }, app)
    again.portal()({ t: 'want-init' }); again.portal()({ t: 'ready', pid: 4250 })
    again.notices.length = 0
    await wrong(LIMITS.codeGuessWarn + 2, 1_000, 0, again.ask)
    assert.deepEqual(again.notices, [])
    await wrong(LIMITS.codeGuessWarn + 3, 2_000, 0, again.ask)
    assert.equal(again.notices.length, 1)

    // A right code takes neither the wrong ones of the day nor the warning.
    const held = parseTotpFile(readFileSync(file, 'utf8'))!.tries.house
    assert.equal(await again.ask({ ask: 'code-spent', deviceId: B, keyId, step: parseTotpFile(readFileSync(file, 'utf8'))!.lastStep + 1 }), undefined)
    const ended = parseTotpFile(readFileSync(file, 'utf8'))!.tries
    assert.deepEqual([ended.devices[B], ended.house], [undefined, held])
    for (const bad of [{ [B]: -1 }, { nobody: 1 }, []]) {
      assert.throws(() => parseTotpFile(JSON.stringify({ ...parseTotpFile(readFileSync(file, 'utf8')), tries: { devices: {}, house: { at: [], until: 0, level: 0, warned: bad } } })), /malformado/)
    }
    const { code } = await svc.handle('remote.status', {}, app) as { code: Record<string, unknown> }
    assert.deepEqual([code.state, 'blockedUntil' in code], ['on', false], 'no block of the house is said')
    await svc.handle('device.revoke', { device: B }, app)
    assert.deepEqual(parseTotpFile(readFileSync(file, 'utf8'))!.tries, NO_TRIES())
    await svc.handle('remote.off', {}, app)
    assert.equal(config().hadCode, true, 'the mark outlives a change of the config')
  })

  test('totp.key deleted by hand: gone, never "not made"', async () => {
    await rename(file, `${file}.gone`)
    const { svc, toPortal, portal } = start(home)
    assert.equal(((await svc.handle('remote.status', {}, app)) as { code: { state: string } }).code.state, 'removed')
    await svc.handle('remote.on', { relayUrl: 'ws://localhost:9/v1/house' }, app)
    portal()({ t: 'want-init' })
    assert.equal((toPortal.find((m) => m.t === 'init') as Extract<ToPortal, { t: 'init' }>).code, 'gone')
    await svc.handle('remote.off', {}, app)
  })
})
