// RR6 step 6.2, end to end: a device peeks at a terminal from afar and types in it (no screen: the device is this process,
// drawing what the PWA will draw). A tetherd of the bench in this process (home under TETHER_BENCH_DIR or the system temp,
// never the person's) with a REAL shell in a PTY, the real portal (its own process, started by the `remote` extension),
// the REAL relay (remote/relay/, its own process) and a test device holding a presence credential of a software
// authenticator. Played in order: pair and register; open the peek and get the pane's size and its ring; type without the
// elevation window (refused, nothing typed) and with it (the shell runs the command and the output comes back), the PTY
// keeping the size the app gave it; the device drops and comes back: the same terminal session goes on counting and a
// resend types nothing; a flood while the device does not draw: it is written the window and no more, the portal drops
// what waited (its log says so), and when the device draws again the screen is remade and ends as tetherd's ring ends;
// the slot's state says to the app that it is watched and typed in from afar, and stops saying it when the device leaves;
// the audit has the device, the pane and the bytes, and neither it, a log nor a file of the portal has a key or the output.
//
// The portal's window and ceilings are lowered by the bench knobs (TETHER_TEST_REMOTE_PEEK_*), so a flood of a few hundred
// kilobytes reaches them; the flow with the real numbers and a fake clock is test/unit/remoted.terminal.test.ts.
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { randomBytes } from 'node:crypto'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { hostStore } from '../../src/procd/run-store.ts'
import { decodeOuter, OP_CODES, RES_STATUS, toHex, WS_SUBPROTOCOL, type Bytes } from '../../src/remote/index.ts'
import { removeHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { actId, ORIGIN, present, registerAndUnlock, type SoftAuthenticator } from '../unit/remoted.authenticator.ts'
import { benchHome, TestDevice, type DeviceSession, type FakeRelay } from '../unit/remoted.helpers.ts'
import { terminals, type DeviceTerm } from '../unit/remoted.peek-bench.ts'

const root = resolve(import.meta.dirname, '..', '..')
const OP = OP_CODES
const hex = (): string => randomBytes(8).toString('hex')
/** Typed by the device and never printed whole by the shell (a comment), and printed by the shell and never typed whole. */
const KEY_CANARY = `tecla${hex()}`
const OUT_CANARY = `saida${hex()}`
const WINDOW = 16 * 1024
const PENDING = 64 * 1024

const ext = async (c: DaemonClient, name: string, args?: Record<string, unknown>, extName = 'remote'): Promise<Record<string, any>> =>
  (await c.request({ t: 'ext-request', ext: extName, name, ...(args ? { args } : {}) })).result as Record<string, any>
/** A command that makes the shell print the size its terminal has now, as `<tag>=<cols>x<rows>`. */
const sizeCmd = (tag: string): string => `Write-Output ('${tag}=' + $Host.UI.RawUI.WindowSize.Width + 'x' + $Host.UI.RawUI.WindowSize.Height)\r`
/** A command whose output has `a + b` joined, which the keys never have. */
const say = (a: string, b: string): string => `Write-Output ('${a}' + '${b}')\r`

// ---- the device's leg: Node's WebSocket to the real relay (as in remote.manage) -----------------------------------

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

async function eventually<T>(f: () => Promise<T | undefined | false> | T | undefined | false, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v) return v
    if (Date.now() > end) throw new Error(`timeout (${ms} ms) waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 100))
  }
}

async function freePort(): Promise<number> {
  const s = createServer()
  await new Promise<void>((r) => s.listen(0, 'localhost', r))
  const port = (s.address() as { port: number }).port
  await new Promise<void>((r) => s.close(() => r()))
  return port
}

// for-agents and the terminal's conductor are on (RR6 6.4: the last answer of a pane is the extension's read).
const OFF = ['web-bridge', 'browser', 'skills', 'conductor-claude', 'conductor-soul', 'conductor-codex']
const PROC = 'registro-bancada'
const REC_CANARY = `registro${randomBytes(8).toString('hex')}`

describe('remote peek end to end (RR6.2): a terminal seen and typed in from afar', { skip: process.platform !== 'win32' && 'the bench shell and its size command are PowerShell\'s' }, () => {
  const home = benchHome('tether-remote-peek-')
  const pipe = uniquePipe(home)
  const hostPipe = uniquePipe(home)
  const procHome = join(home, 'procd')
  const logs: string[] = []
  const relayLines: string[] = []
  const replies: unknown[] = []
  const states: SlotState[] = []
  const TERM = actId()
  let daemon: Daemon | undefined
  let extHost: DaemonExtensionHost | undefined
  let procHost: ProcHost | undefined
  let app: DaemonClient
  let cli: DaemonClient
  let relay: ChildProcess | undefined
  let device: TestDevice
  let auth: SoftAuthenticator
  let s: DeviceSession
  let term: (stream: number) => DeviceTerm
  let t: DeviceTerm
  let aud = ''
  let slotId = ''
  let appSeen = ''
  let seq = 0

  function benchEnv(): void {
    for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE)/i.test(k) || k === 'NODE_TEST_CONTEXT') delete process.env[k]
    Object.assign(process.env, {
      TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_NOTICE: join(home, 'notices.txt'), TETHER_TEST_REMOTE_TICK_MS: '200',
      TETHER_TEST_REMOTE_PEEK_WINDOW: String(WINDOW), TETHER_TEST_REMOTE_PEEK_PENDING: String(PENDING),
      TETHER_TEST_REMOTE_PEEK_RING: String(WINDOW), TETHER_TEST_REMOTE_PEEK_RESYNC_MS: '500',
    })
  }

  async function session(): Promise<DeviceSession> {
    const c = await device.connect()
    assert.ok(!('failed' in c), `session: ${JSON.stringify(c)}`)
    assert.equal((await present(c, auth)).status, RES_STATUS.ok, 'unlocked by the presence credential')
    return c
  }

  const call = async (op: number, body: Record<string, unknown>, id: Bytes = actId()) => {
    const r = await s.request(op, body, { actId: id })
    replies.push(r)
    return r
  }
  /** Keys from afar, with the next number of the terminal session. */
  const type = async (data: string) => call(OP['peek.terminal.input'], { stream: t.stream, seq: ++seq, data })
  const slotNow = async (): Promise<SlotState | undefined> => ((await cli.request({ t: 'list' })).slots ?? []).find((x) => x.slotId === slotId)
  /** The pane's ring as tetherd has it now (an observer of the machine, which lights no mark). */
  const ringNow = async (): Promise<string> => (await cli.request({ t: 'attach', slotId, observe: true })).scrollback ?? ''
  const audits = (): { act: string; device?: string; target?: string; result: string; n?: number }[] => {
    const f = join(home, 'remote', 'audit.jsonl')
    return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  }
  const portalLog = (): string => { const f = join(home, 'tether-remoted.log'); return existsSync(f) ? readFileSync(f, 'utf8') : '' }

  let door!: DoorHost

  before(async () => {
    const port = await freePort()
    aud = `localhost:${port}`
    relay = (await spawnNode(['remote/relay/src/main.ts', 'serve', '--port', String(port), '--aud', aud], 'relay.listening', relayLines)).proc
    benchEnv()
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
    assert.deepEqual(await ext(app, 'remote.on', { relayUrl: `ws://${aud}/v1/house`, webUrl: `${ORIGIN}/` }), { on: true })
    await eventually(async () => (await ext(cli, 'remote.status')).link === 'up', 20_000, `the house at the relay:\n${relayLines.join('\n')}\n${logs.slice(-40).join('\n')}`)
    // A real shell, in a pane the app looks at with 120x30.
    const work = join(home, 'obra')
    mkdirSync(work, { recursive: true })
    slotId = (await cli.request({ t: 'create', kind: 'shell', cwd: work, name: 'obra', start: true })).slot!.slotId
    app.on('data', (id, data) => { if (id === slotId) appSeen += data })
    app.on('state', (st) => { if (st.slotId === slotId) states.push(st) })
    await app.request({ t: 'attach', slotId, cols: 120, rows: 30 })
    app.input(slotId, sizeCmd('s0'))
    await eventually(() => /s0=120x30/.test(appSeen), 60_000, `the shell at 120x30\n${appSeen.slice(-500)}`)
    const relayLike = { device: () => new WsLeg(`ws://${aud}/v1/device`), aud } as unknown as FakeRelay
    device = await TestDevice.make(relayLike)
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
    await removeHome(home)
  })

  test('pairing through the real relay, the credential registered, then a normal session unlocked', async () => {
    const begun = await ext(app, 'pair.begin')
    const { sas, done } = await device.pair(String(begun.code), { name: 'Telefone que espia' })
    const digits = await sas
    await eventually(async () => (await ext(app, 'pair.state', { pairId: begun.pairId })).state === 'waiting-sas', 10_000, 'waiting for the SAS')
    await ext(app, 'pair.sas', { pairId: begun.pairId, digits })
    const first = await done
    assert.ok(!('failed' in first), `pairing: ${JSON.stringify(first)}`)
    await eventually(async () => (await ext(app, 'pair.state', { pairId: begun.pairId })).state === 'done', 10_000, 'pairing done')
    auth = await registerAndUnlock(first, device.kD.pub)
    first.leg.close()
    s = await session()
    term = terminals(s)
  })

  test('the peek opens: the size the app gave the pane, its ring as the first screen; the app is told the pane is watched from afar', async () => {
    assert.equal((await slotNow())?.afar, undefined)
    const r = await call(OP['peek.terminal.open'], { slotId }, TERM)
    assert.deepEqual(r, { status: RES_STATUS.ok, body: { stream: 1, cols: 120, rows: 30, seq: 0 } })
    t = term(1)
    await eventually(() => t.resets === 1 && /s0=120x30/.test(t.text), 10_000, 'the ring on the device')
    assert.deepEqual([t.cols, t.rows], [120, 30])
    assert.ok((await ringNow()).endsWith(t.text), 'the first screen is the end of tetherd\'s ring')
    await eventually(() => states.some((st) => st.afar !== undefined), 5_000, 'the state the app receives')
    assert.deepEqual((await slotNow())?.afar, {}, 'watched, nothing typed')
    assert.equal((await call(OP['peek.terminal.open'], { slotId: 'nao_existe' })).status, RES_STATUS.notFound)
  })

  test('typing without the elevation window is refused and nothing is typed; with it the shell runs the command and the output comes back', async () => {
    const a = `m${hex()}`
    const refused = await call(OP['peek.terminal.input'], { stream: t.stream, seq: 1, data: say(a, 'recusado') })
    assert.equal(refused.status, RES_STATUS.presenceRequired)
    assert.equal((await present(s, auth, 'elevate')).status, RES_STATUS.ok, 'the biometry opens the window')
    const t0 = Date.now()
    assert.deepEqual(await type(`${say(a, 'digitado').slice(0, -1)} # ${KEY_CANARY}\r`), { status: RES_STATUS.ok, body: { seq: 1 } })
    await eventually(() => t.text.includes(`${a}digitado`), 30_000, `the output of what was typed from afar\n${t.text.slice(-400)}`)
    assert.equal(appSeen.includes(`${a}recusado`), false, 'the refused keys never reached the shell')
    assert.equal((await type(say('sai', OUT_CANARY.slice(3)))).status, RES_STATUS.ok)
    await eventually(() => t.text.includes(OUT_CANARY), 30_000, 'the second output')
    await eventually(async () => Number((await slotNow())?.afar?.typedAt) >= t0 - 5, 5_000, 'the state says keys came from afar')
    assert.ok(states.some((st) => typeof st.afar?.typedAt === 'number'), 'and the app received it')
  })

  test('the PTY keeps the size the app gave it: the shell itself says so, asked from afar', async () => {
    assert.equal((await type(sizeCmd('r1'))).status, RES_STATUS.ok)
    await eventually(() => /r1=120x30/.test(t.text), 30_000, `the size as the shell sees it\n${t.text.slice(-400)}`)
    assert.deepEqual([t.cols, t.rows, t.resets], [120, 30, 1])
  })

  test('the device drops and comes back: the pane is let go meanwhile; the same terminal session goes on, and a resend types nothing', async () => {
    const b = `d${hex()}`
    const last = say(b, 'umavez')
    assert.equal((await type(last)).status, RES_STATUS.ok)
    await eventually(() => t.text.includes(`${b}umavez`), 30_000, 'the output before the drop')
    s.leg.close()
    await eventually(async () => (await ext(cli, 'remote.status')).sessions === 0, 10_000, 'the old session gone')
    await eventually(async () => (await slotNow())?.afar === undefined, 10_000, 'nothing observed at tetherd without a device on the other side')

    s = await session()
    term = terminals(s)
    const r = await call(OP['peek.terminal.open'], { slotId }, TERM)
    assert.deepEqual([r.status, r.body.seq], [RES_STATUS.ok, seq], 'the open says which keys were taken')
    t = term(r.body.stream as number)
    assert.equal((await present(s, auth, 'elevate')).status, RES_STATUS.ok)
    assert.deepEqual(await call(OP['peek.terminal.input'], { stream: t.stream, seq, data: last }), { status: RES_STATUS.ok, body: { seq } }, 'the resend answers as taken')
    assert.equal((await type(say(b, 'depois'))).status, RES_STATUS.ok)
    await eventually(() => t.text.includes(`${b}depois`), 30_000, 'the keys after the reconnection')
    assert.equal((await ringNow()).split(`${b}umavez`).length, 2, 'the shell ran the resent command once')
    assert.deepEqual((await slotNow())?.afar !== undefined, true)
  })

  test('a flood while the device does not draw: the window and no more; when it draws, the screen is remade and ends as the ring ends', async () => {
    const resets = t.resets
    const lines = 3000
    // The device stops drawing: what the pane writes next is written to it and stays unacknowledged.
    t.auto = false
    assert.equal((await type(say('antes', 'dela'))).status, RES_STATUS.ok)
    await eventually(() => t.drawn > t.acked && t.text.includes('antesdela'), 30_000, 'bytes on their way to a device that will not acknowledge them')
    const flood = `1..${lines} | % { 'enx-' + $_ + '-' + ('=' * 60) }; ${say('fim', 'enxurrada')}`
    assert.equal((await type(flood)).status, RES_STATUS.ok, 'keys still pass: typing does not wait for the screen')
    await eventually(() => appSeen.includes('fimenxurrada'), 120_000, 'the flood done at the shell')
    await new Promise((r) => setTimeout(r, 1_000))
    const unacked = t.drawn - t.acked
    assert.ok(unacked > 0 && unacked <= WINDOW, `the device was written the window and no more (${unacked} of ${WINDOW})`)
    assert.equal(t.resets, resets, 'no screen is remade for a device that does not draw')
    assert.equal(t.text.includes('fimenxurrada'), false)
    await eventually(() => /peek: a stream of \S+ over its ceiling, dropped/.test(portalLog()), 5_000, 'the portal said it dropped what waited')

    t.auto = true
    await t.ack()
    await eventually(() => t.resets === resets + 1, 10_000, 'the screen remade')
    await eventually(() => t.text.includes('fimenxurrada'), 30_000, 'the end of the flood on the device')
    const ring = await eventually(async () => { const now = await ringNow(); return now.endsWith(t.text) && now }, 15_000, 'the device\'s screen is the end of tetherd\'s ring')
    assert.ok(ring.includes(`enx-${lines}-`) && t.text.length > 1_000, 'a screenful, with the last lines')
    assert.equal(t.resets, resets + 1, 'one new screen')
    assert.equal((await type(sizeCmd('r2'))).status, RES_STATUS.ok)
    await eventually(() => /r2=120x30/.test(t.text), 30_000, 'and the PTY still has the app\'s size')
  })

  test('the device closes the peek: tetherd has no observer from afar and the app is told', async () => {
    assert.deepEqual(await call(OP['peek.terminal.close'], { stream: t.stream }), { status: RES_STATUS.ok, body: {} })
    await eventually(async () => (await slotNow())?.afar === undefined, 10_000, 'the mark out')
    assert.equal(states.at(-1)?.afar, undefined, 'the last state the app received says so')
    assert.equal((await call(OP['peek.terminal.input'], { stream: t.stream, seq: seq + 1, data: 'x' })).status, RES_STATUS.notFound, 'no keys into a stream that closed')
  })

  // RR6 6.4 (fio-spec 20): the record of a REAL background process of the bench, read only, then an agent pane's last answer.
  test("the record of a real process: its run so far and what it writes next, with CR LF; no key reaches it; closing lets it go", async () => {
    const recipe = { command: 'node', args: ['-e', `let n=0;console.log('${REC_CANARY}-inicio');setInterval(()=>console.log('tick '+(++n)),250)`], cwd: home }
    assert.equal((await cli.request({ t: 'proc-start', name: PROC, recipe })).proc!.status, 'running')
    s = await session()
    term = terminals(s)
    const r = await call(OP['peek.proc.open'], { name: PROC }, actId())
    assert.equal(r.status, RES_STATUS.ok, JSON.stringify(r))
    const pt = term(r.body.stream as number)
    await eventually(() => pt.resets >= 1 && pt.text.includes(`${REC_CANARY}-inicio\r\n`), 15_000, `the run so far\n${pt.text.slice(-200)}`)
    const seen = (pt.text.match(/tick \d+/g) ?? []).length
    await eventually(() => (pt.text.match(/tick \d+/g) ?? []).length > seen, 15_000, 'what the process writes next')
    assert.equal(pt.text.includes('\n') && !/[^\r]\n/.test(pt.text), true, 'every line break is a CR LF')
    // No keys, even with the write scope and the window: nothing is typed anywhere.
    assert.equal((await present(s, auth, 'elevate')).status, RES_STATUS.ok)
    assert.deepEqual(await call(OP['peek.terminal.input'], { stream: pt.stream, seq: 1, data: `${KEY_CANARY}\r` }), { status: RES_STATUS.failed, body: { error: 'read-only' } })
    assert.equal((await call(OP['peek.proc.open'], { name: 'nada-assim' })).status, RES_STATUS.notFound)
    assert.equal((await call(OP['peek.terminal.open'], { slotId: `proc:${PROC}` })).status, RES_STATUS.badRequest, 'a process is no slot')
    assert.deepEqual(await call(OP['peek.proc.close'], { stream: pt.stream }), { status: RES_STATUS.ok, body: {} })
    // Let go at tetherd: what the process writes afterwards no longer reaches the device.
    const drawn = pt.drawn
    await new Promise((res) => setTimeout(res, 1_200))
    assert.equal(pt.drawn, drawn, 'nothing after the close')
    assert.equal((await cli.request({ t: 'proc-info', name: PROC })).proc!.status, 'running', 'the process itself is untouched')
  })

  test("the last answer of a pane, read: the end of its screen, plain, never touching the pane; none for a pane that is not there", async () => {
    const before = await ringNow()
    // A read: no actId, answered from the extension's own request.
    const r = await s.request(OP['peek.agent.last-answer'], { slotId })
    assert.equal(r.status, RES_STATUS.ok, JSON.stringify(r.body).slice(0, 200))
    assert.equal(typeof r.body.text, 'string', JSON.stringify(r.body).slice(0, 200))
    assert.ok(String(r.body.text).includes('r2=120x30'), `the end of the shell's screen\n${String(r.body.text).slice(-300)}`)
    assert.ok(String(r.body.text).length <= 8000)
    assert.deepEqual(await s.request(OP['peek.agent.last-answer'], { slotId: 'ffffffff' }), { status: RES_STATUS.ok, body: { none: true } })
    assert.equal((await s.request(OP['peek.agent.last-answer'], { slotId: '../x' })).status, RES_STATUS.badRequest)
    assert.equal((await s.request(OP['peek.agent.last-answer'], { slotId, extra: 1 })).status, RES_STATUS.badRequest, 'a strict body')
    assert.equal(await ringNow(), before, 'the pane was not touched')
  })

  test('the audit says the device, the pane and the bytes; no audit line, log, reply or file of the portal has a key or the output', async () => {
    const dev = toHex(device.result!.deviceId)
    const lines = await eventually(() => { const all = audits(); return all.some((l) => l.act === 'peek.terminal.close') && all.filter((l) => l.act === 'peek.terminal.typed').length >= 2 && all }, 15_000, 'the audit written')
    const of = (a: string) => lines.filter((l) => l.act === a)
    assert.ok(of('peek.terminal.open').some((l) => l.result === 'ok' && l.target === slotId && l.device === dev))
    assert.ok(of('peek.terminal.open').some((l) => l.result === 'refused:unknown-slot'))
    assert.ok(of('peek.terminal.input').some((l) => l.result === 'presenceRequired' && l.device === dev))
    assert.ok(of('peek.terminal.input').some((l) => l.result === 'ok' && l.target === slotId && l.device === dev))
    assert.ok(of('peek.terminal.input').some((l) => l.result === 'replay'))
    assert.ok(of('peek.terminal.typed').every((l) => /^bytes:\d+$/.test(l.result) && l.target === slotId && l.device === dev), JSON.stringify(of('peek.terminal.typed')))
    assert.ok(of('peek.terminal.typed').reduce((n, l) => n + Number(l.result.slice(6)), 0) > 200, 'the bytes typed, counted')
    // RR6 6.4: the record of the process is audited by its name and the result, and never by what it wrote.
    assert.ok(of('peek.proc.open').some((l) => l.result === 'ok' && l.target === `proc:${PROC}` && l.device === dev), JSON.stringify(of('peek.proc.open')))
    assert.ok(of('peek.proc.open').some((l) => l.result === 'refused:unknown-slot'))
    assert.ok(of('peek.terminal.input').some((l) => l.result === 'refused:read-only' && l.target === `proc:${PROC}`))
    assert.ok(of('peek.proc.close').some((l) => l.result === 'ok' && l.target === `proc:${PROC}`))
    assert.equal(of('peek.agent.last-answer').length, 0, 'a read leaves no audit line')
    for (const what of [KEY_CANARY, OUT_CANARY, 'fimenxurrada', 'enx-', REC_CANARY]) {
      assert.equal(JSON.stringify(lines).includes(what), false, `audit: ${what}`)
      assert.equal(logs.some((l) => l.includes(what)), false, `tetherd log: ${what}`)
      assert.equal(JSON.stringify(replies).includes(what), false, `replies: ${what}`)
      const dir = join(home, 'remote')
      for (const f of readdirSync(dir)) {
        const p = join(dir, f)
        if (statSync(p).isFile()) assert.equal(readFileSync(p, 'latin1').includes(what), false, `remote/${f}: ${what}`)
      }
      assert.equal(portalLog().includes(what), false, `portal log: ${what}`)
    }
    assert.equal(logs.some((l) => /remote client: .* refused/.test(l)), false, `the portal sent nothing tetherd refuses:\n${logs.filter((l) => l.includes('remote client')).join('\n')}`)
  })
})
