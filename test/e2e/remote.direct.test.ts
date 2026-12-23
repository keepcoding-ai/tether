// The Direto from afar end to end (tether de bolso): a paired device opens an agent's Direto through the REAL relay and the
// real portal, reads a page, gets a line appended to the transcript as a fed event, sends text that the Claude conductor types
// into the fake's box (it comes back on the feed as the person's), gets `no-request` on an answer with nothing asked, answers
// a question card, and leaves no reader behind at tetherd (closing, then its session ending). With `direct` taken off, the
// same device is refused 0x03. A tetherd of the bench in this process (own home and pipe, the extensions on as the app has
// them, the remote's bench switches), the fake `claude` of test/fixtures/for-agents/direct-claude.cjs (no LLM) in a real pane,
// its transcript a fixture under a CLAUDE_CONFIG_DIR of the test, and a test device holding a software presence credential.
// Run alone: node --import ./test/svg-hook.mjs --test --test-concurrency=1 test/e2e/remote.direct.test.ts
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { appendFileSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { encodeProjectDir } from '../../src/agents/claude-like.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { hostStore } from '../../src/procd/run-store.ts'
import { decodeOuter, OP_CODES, RES_STATUS, toHex, WS_SUBPROTOCOL, type Bytes } from '../../src/remote/index.ts'
import { EVT } from '../../src/remote/scopes.ts'
import { removeHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { actId, ORIGIN, present, registerAndUnlock, type SoftAuthenticator } from '../unit/remoted.authenticator.ts'
import { benchHome, TestDevice, until, type DeviceSession, type FakeRelay } from '../unit/remoted.helpers.ts'

const root = resolve(import.meta.dirname, '..', '..')
const FAKE = resolve(import.meta.dirname, '../fixtures/for-agents/direct-claude.cjs')
const FIXTURE = resolve(import.meta.dirname, '../fixtures/direct-log/claude.jsonl')
const SESSION = '0d1ec7a0-0000-4000-8000-000000000002'
/** The daemon's extensions that only add noise here. */
const OFF = ['web-bridge', 'browser']

const ext = async (c: DaemonClient, name: string, args?: Record<string, unknown>, extName = 'remote'): Promise<Record<string, any>> =>
  (await c.request({ t: 'ext-request', ext: extName, name, ...(args ? { args } : {}) })).result as Record<string, any>

// ---- the device's leg: Node's WebSocket to the real relay, in the shape TestDevice drives (as in remote.read) ---------

class WsLeg {
  readonly inbox: ReturnType<typeof decodeOuter>[] = []
  closed = false
  route: number | undefined
  readonly #ws: WebSocket
  readonly #pending: Bytes[] = []
  #waiters: (() => void)[] = []

  constructor(url: string) {
    this.#ws = new WebSocket(url, WS_SUBPROTOCOL)
    this.#ws.binaryType = 'arraybuffer'
    this.#ws.onopen = () => { for (const b of this.#pending.splice(0)) this.#ws.send(b) }
    this.#ws.onmessage = (e: MessageEvent) => {
      if (!(e.data instanceof ArrayBuffer)) return
      this.inbox.push(decodeOuter('device', 'relay', new Uint8Array(e.data)))
      this.#wake()
    }
    this.#ws.onclose = () => { this.closed = true; this.#wake() }
    this.#ws.onerror = () => { this.closed = true; this.#wake() }
  }

  #wake(): void { for (const w of this.#waiters.splice(0)) w() }

  async next(ms = 5_000): Promise<ReturnType<typeof decodeOuter>> {
    const end = Date.now() + ms
    while (this.inbox.length === 0) {
      if (this.closed) throw new Error('device leg closed')
      if (Date.now() > end) throw new Error('device leg: nothing arrived')
      await new Promise<void>((r) => { this.#waiters.push(r); setTimeout(r, 50) })
    }
    return this.inbox.shift()!
  }

  send(bytes: Bytes): void {
    if (this.#ws.readyState === WebSocket.OPEN) this.#ws.send(bytes)
    else if (this.#ws.readyState === WebSocket.CONNECTING) this.#pending.push(bytes)
  }

  close(): void { if (!this.closed) { this.closed = true; this.#ws.close() } }
}

// ---- child processes of the bench ---------------------------------------------------------------------------------

function spawnNode(args: string[], event: string, lines: string[]): Promise<{ proc: ChildProcess; line: Record<string, unknown> }> {
  return new Promise((resolveP, reject) => {
    const proc = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } })
    let pending = ''
    let done = false
    const timer = setTimeout(() => { if (!done) { done = true; reject(new Error(`${args[0]}: no ${event} in 15 s`)) } }, 15_000)
    proc.stdout!.on('data', (c: Buffer) => {
      pending += c.toString('utf8')
      let i
      while ((i = pending.indexOf('\n')) >= 0) {
        const l = pending.slice(0, i)
        pending = pending.slice(i + 1)
        lines.push(l)
        try {
          const j = JSON.parse(l) as Record<string, unknown>
          if (!done && j.event === event) { done = true; clearTimeout(timer); resolveP({ proc, line: j }) }
        } catch { /* not JSON */ }
      }
    })
    proc.stderr!.on('data', (c: Buffer) => lines.push(`[stderr] ${c.toString('utf8')}`))
    proc.on('exit', (code) => { if (!done) { done = true; clearTimeout(timer); reject(new Error(`${args[0]} exited ${code}: ${lines.join('\n')}`)) } })
  })
}

/** Our own bench process and its tree, by PID only. */
function killTree(p: ChildProcess | undefined): void {
  if (!p?.pid || p.exitCode !== null) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore' })
  else p.kill('SIGKILL')
}

/** `until` for a check that must ask (await) each time. */
async function eventually<T>(f: () => Promise<T | undefined | false>, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v) return v
    if (Date.now() > end) throw new Error(`timeout (${ms} ms) waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 150))
  }
}

/** A port free on localhost now (the relay's --aud names it before the relay listens). */
async function freePort(): Promise<number> {
  const s = createServer()
  await new Promise<void>((r) => s.listen(0, 'localhost', r))
  const port = (s.address() as { port: number }).port
  await new Promise<void>((r) => s.close(() => r()))
  return port
}

// ---- the test ---------------------------------------------------------------------------------------------------

describe('the Direto from afar end to end, through the real relay', () => {
  const home = benchHome('tether-remote-direct-')
  const pipe = uniquePipe(home)
  const hostPipe = uniquePipe(home)
  const procHome = join(home, 'procd')
  const shim = join(home, 'shim')
  const cfg = join(home, 'claude-cfg')
  const work = join(home, 'obra')
  const transcript = join(cfg, 'projects', encodeProjectDir(work), `${SESSION}.jsonl`)
  const logs: string[] = []
  const relayLines: string[] = []
  const saved: Record<string, string | undefined> = {}
  let daemon: Daemon | undefined
  let extHost: DaemonExtensionHost | undefined
  let procHost: ProcHost | undefined
  let door: DoorHost | undefined
  let relay: ChildProcess | undefined
  let app: DaemonClient
  let cli: DaemonClient
  let device: TestDevice
  let auth: SoftAuthenticator
  let s: DeviceSession
  let slotId = ''

  const OP = (n: keyof typeof OP_CODES): number => OP_CODES[n]
  const fedEvents = (from: number): { id: string; kind: string; text: string }[] =>
    s.events.slice(from).filter((e) => e.evt === EVT.directEvents.code && e.body.slot === slotId).flatMap((e) => e.body.events as { id: string; kind: string; text: string }[])
  /** The readers of the slot's Direto at tetherd, as the app's own open counts them (its open and close leave the count as it was). */
  const readersAtTetherd = async (): Promise<number> => {
    const opened = await ext(app, 'direct.open', { slot: slotId }, 'for-agents')
    await ext(app, 'direct.close', { slot: slotId }, 'for-agents')
    return (opened.readers as number) - 1
  }
  const appendAgent = (uuid: string, text: string): void =>
    appendFileSync(transcript, JSON.stringify({ type: 'assistant', uuid, timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }] } }) + '\n')

  before(async () => {
    const port = await freePort()
    const aud = `localhost:${port}`
    relay = (await spawnNode(['remote/relay/src/main.ts', 'serve', '--port', String(port), '--aud', aud], 'relay.listening', relayLines)).proc

    // This process IS the bench's tetherd: nothing of the person's tether reaches it; the remote's bench switches come in.
    for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE)/i.test(k) || k === 'NODE_TEST_CONTEXT') { saved[k] = process.env[k]; delete process.env[k] }
    Object.assign(process.env, { TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_NOTICE: join(home, 'notices.txt'), TETHER_TEST_REMOTE_TICK_MS: '200' })
    mkdirSync(shim, { recursive: true })
    mkdirSync(work, { recursive: true })
    mkdirSync(join(cfg, 'projects', encodeProjectDir(work)), { recursive: true })
    copyFileSync(FIXTURE, transcript)
    if (process.platform === 'win32') writeFileSync(join(shim, 'claude.cmd'), `@echo off\r\n"${process.execPath}" "${FAKE}" %*\r\n`)
    else writeFileSync(join(shim, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 })
    const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
    saved[pathKey] = process.env[pathKey]
    process.env[pathKey] = `${shim}${process.platform === 'win32' ? ';' : ':'}${process.env[pathKey] ?? ''}`
    Object.assign(process.env, { CLAUDE_CONFIG_DIR: cfg, DIRECTFAKE_TRANSCRIPT: transcript, DIRECTFAKE_SESSION: SESSION })

    mkdirSync(procHome, { recursive: true })
    procHost = new ProcHost({ home: procHome, pipe: hostPipe, store: hostStore })
    await procHost.listen()
    door = new DoorHost({ log: (m) => logs.push(m) })
    extHost = new DaemonExtensionHost({ home, log: (m) => logs.push(m), door, disabled: OFF })
    extHost.activate()
    daemon = await startDaemon({
      home, pipe, memoryIntervalMs: 0, door, log: (m) => logs.push(m), panelHost: false,
      transformPlan: extHost.transformPlan, onSlot: extHost.emitSlot, connectProcHost: () => HostClient.open(hostPipe, 5_000, { home: procHome }),
    })
    extHost.emitStarted()
    app = await DaemonClient.open(pipe, 'app', { home })
    cli = await DaemonClient.open(pipe, 'cli', { home })
    // webUrl: the origin of the PWA is the relying party of the software authenticator (remoted.authenticator.ts ORIGIN).
    assert.deepEqual(await ext(app, 'remote.on', { relayUrl: `ws://${aud}/v1/house`, webUrl: `${ORIGIN}/` }), { on: true })
    for (let i = 0; i < 100; i++) { if ((await ext(cli, 'remote.status')).link === 'up') break; await new Promise((res) => setTimeout(res, 200)) }
    assert.equal((await ext(cli, 'remote.status')).link, 'up', `the house at the relay:\n${relayLines.join('\n')}`)

    slotId = (await cli.request({ t: 'create', kind: 'claude', cwd: work, name: 'direto', start: true })).slot!.slotId
    await app.request({ t: 'attach', slotId, cols: 100, rows: 30 })
    await eventually(async () => {
      const st = ((await cli.request({ t: 'list' })).slots ?? []).find((x) => x.slotId === slotId)
      return st?.status === 'running' && st.binding?.sessionId === SESSION
    }, 45_000, `the fake claude running with its session\n${logs.slice(-30).join('\n')}`)

    device = await TestDevice.make({ device: () => new WsLeg(`ws://${aud}/v1/device`), aud } as unknown as FakeRelay)
    const begun = await ext(app, 'pair.begin')
    const { sas, done } = await device.pair(String(begun.code), { name: 'Telefone do Direto' })
    const digits = await sas
    for (let i = 0; i < 100 && (await ext(app, 'pair.state', { pairId: begun.pairId })).state !== 'waiting-sas'; i++) await new Promise((res) => setTimeout(res, 100))
    await ext(app, 'pair.sas', { pairId: begun.pairId, digits })
    const first = await done
    assert.ok(!('failed' in first), `pairing: ${JSON.stringify(first)}`)
    for (let i = 0; i < 100 && (await ext(app, 'pair.state', { pairId: begun.pairId })).state !== 'done'; i++) await new Promise((res) => setTimeout(res, 100))
    auth = await registerAndUnlock(first, device.kD.pub)
    first.leg.close()
    const c = await device.connect()
    assert.ok(!('failed' in c), `session: ${JSON.stringify(c)}`)
    assert.equal((await present(c, auth)).status, RES_STATUS.ok, 'unlocked by the presence credential')
    s = c
  })

  after(async () => {
    s?.leg.close()
    try { await ext(cli, 'remote.off') } catch { /* already off */ }
    try {
      const slots = (await cli.request({ t: 'list' })).slots ?? []
      await Promise.all(slots.filter((x) => x.pid).map((x) => cli.request({ t: 'stop', slotId: x.slotId }).catch(() => undefined)))
      for (const end = Date.now() + 20_000; Date.now() < end; await new Promise((r) => setTimeout(r, 250)))
        if (((await cli.request({ t: 'list' }).catch(() => ({ slots: [] }))).slots ?? []).every((x) => !x.pid)) break
    } catch { /* tetherd gone */ }
    app?.close()
    cli?.close()
    extHost?.dispose()
    await door?.mcp.close().catch(() => {})
    await daemon?.close()
    await procHost?.close()
    killTree(relay)
    for (const k of ['CLAUDE_CONFIG_DIR', 'DIRECTFAKE_TRANSCRIPT', 'DIRECTFAKE_SESSION', 'TETHER_TEST_REMOTE', 'TETHER_TEST_REMOTE_NOTICE', 'TETHER_TEST_REMOTE_TICK_MS']) delete process.env[k]
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v
    await removeHome(home)
  })

  test('the device opens the Direto, reads a page and gets an appended line on the feed', async () => {
    const opened = await s.request(OP('direct.open'), { slotId })
    assert.deepEqual(opened, { status: RES_STATUS.ok, body: { degraded: false, found: true } }, logs.slice(-10).join('\n'))
    assert.equal(await readersAtTetherd(), 1, 'one reader at tetherd for the device')
    // A repeat of the open (a screen that opens again) holds no second reader.
    assert.equal((await s.request(OP('direct.open'), { slotId })).status, RES_STATUS.ok)
    await new Promise((r) => setTimeout(r, 200))
    assert.equal(await readersAtTetherd(), 1, 'still one')

    const page = await s.request(OP('direct.read'), { slotId, limit: 5 })
    assert.equal(page.status, RES_STATUS.ok, JSON.stringify(page.body))
    assert.equal((page.body.events as unknown[]).length, 5)
    assert.ok(typeof page.body.cursor === 'string', 'a cursor to read further back')
    const older = await s.request(OP('direct.read'), { slotId, cursor: page.body.cursor, limit: 5 })
    assert.equal(older.status, RES_STATUS.ok)
    assert.ok((older.body.events as unknown[]).length > 0)

    const from = s.events.length
    appendAgent('e2e-r1', 'resposta de longe')
    await until(() => fedEvents(from).some((e) => e.kind === 'agent' && e.text === 'resposta de longe') || undefined, 15_000, `the appended line on the feed\n${JSON.stringify(s.events.slice(from))}`)

    const card = await s.request(OP('direct.card'), { slotId })
    assert.deepEqual([card.status, card.body.state], [RES_STATUS.ok, 'idle'], JSON.stringify(card.body))
  })

  test('the device sends text that arrives, gets no-request on an answer with nothing asked, and answers a question card', async () => {
    const from = s.events.length
    const sent = await s.request(OP('direct.send'), { slotId, text: 'olá de longe' }, { actId: actId() })
    assert.deepEqual(sent, { status: RES_STATUS.ok, body: { ok: true, proven: true } }, logs.slice(-20).join('\n'))
    await until(() => fedEvents(from).some((e) => e.kind === 'me' && e.text === 'olá de longe') || undefined, 15_000, 'the sent text on the feed')

    assert.deepEqual(await s.request(OP('direct.answer'), { slotId, choice: 'yes', id: '00000000-1' }, { actId: actId() }), { status: RES_STATUS.ok, body: { ok: false, reason: 'no-request' } })

    const mark = s.events.length
    // The pane just drew the last answer: the extension says `busy` (its own refusal, carried unchanged) until it is quiet.
    let asking: Record<string, unknown> = {}
    for (const end = Date.now() + 15_000; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) {
      asking = (await s.request(OP('direct.send'), { slotId, text: 'pergunta: qual cor?' }, { actId: actId() })).body
      if (asking.reason !== 'busy') break
    }
    assert.deepEqual(asking, { ok: true, proven: true })
    // The card reaches the device by the feed (the Direto detects again when the transcript grows).
    const fed = await until(() => s.events.slice(mark).find((e) => e.evt === EVT.directCard.code && e.body.slot === slotId && (e.body.card as { state: string }).state === 'question'), 15_000, `the question card on the feed\n${JSON.stringify(s.events.slice(mark))}`)
    const asked = fed.body.card as { id: string; card: { title: string; options: { id: string; label: string }[] } }
    assert.equal(asked.card.title.includes('Qual cor'), true, JSON.stringify(asked))
    const verde = asked.card.options.find((o) => o.label.includes('Verde'))!
    const answered = await s.request(OP('direct.answer'), { slotId, choice: verde.id, id: asked.id }, { actId: actId() })
    assert.equal(answered.status, RES_STATUS.ok, JSON.stringify(answered.body))
    assert.equal(answered.body.ok, true, JSON.stringify(answered.body))
    await until(() => fedEvents(mark).some((e) => e.kind === 'agent' && e.text.includes('Verde')) || undefined, 15_000, 'the choice on the feed')
  })

  test('closing lets the reader go; ending the session lets every reader go', async () => {
    assert.equal((await s.request(OP('direct.close'), { slotId })).status, RES_STATUS.ok)
    await new Promise((r) => setTimeout(r, 200))
    assert.equal(await readersAtTetherd(), 0, 'closed: no reader')
    const from = s.events.length
    appendAgent('e2e-r2', 'ninguém de longe lê')
    await new Promise((r) => setTimeout(r, 800))
    assert.deepEqual(fedEvents(from), [], 'a closed Direto feeds nothing')

    assert.equal((await s.request(OP('direct.open'), { slotId })).status, RES_STATUS.ok)
    assert.equal(await readersAtTetherd(), 1)
    s.leg.close()
    await eventually(async () => (await readersAtTetherd()) === 0, 10_000, 'the session gone, the reader gone')
    const c = await device.connect()
    assert.ok(!('failed' in c), `session: ${JSON.stringify(c)}`)
    assert.equal((await present(c, auth)).status, RES_STATUS.ok)
    s = c
  })

  test('a device without direct is refused 0x03 on every line; without direct:write it reads but does not write', async () => {
    const deviceId = toHex(device.result!.deviceId)
    const scopes = (await s.request(OP_CODES['session.info'])).body.scopes as string[]
    assert.ok(scopes.includes('direct') && scopes.includes('direct:write'), 'a new pairing holds both')
    await ext(app, 'device.scopes', { device: deviceId, scopes: scopes.filter((x) => x !== 'direct:write') })
    await eventually(async () => (await s.request(OP('direct.send'), { slotId, text: 'x' }, { actId: actId() })).status === RES_STATUS.noScope, 5_000, 'the write refused')
    assert.equal((await s.request(OP('direct.read'), { slotId, limit: 1 })).status, RES_STATUS.ok)
    assert.equal((await s.request(OP('direct.open'), { slotId })).status, RES_STATUS.ok)
    await ext(app, 'device.scopes', { device: deviceId, scopes: scopes.filter((x) => x !== 'direct' && x !== 'direct:write') })
    await eventually(async () => (await s.request(OP('direct.read'), { slotId })).status === RES_STATUS.noScope, 5_000, 'the read refused')
    for (const n of ['direct.open', 'direct.close', 'direct.card'] as const) assert.equal((await s.request(OP(n), { slotId })).status, RES_STATUS.noScope, n)
    assert.equal((await s.request(OP('direct.answer'), { slotId, choice: '1', id: '00000000-1' }, { actId: actId() })).status, RES_STATUS.noScope)
    await eventually(async () => (await readersAtTetherd()) === 0, 5_000, 'the scope gone, the reader gone')
  })
})
