// M2 "catálogo remoto", end to end: a paired device reads the catalog and the list of chats, and gets `chats.changed`.
// A tetherd of the bench (home under TETHER_BENCH_DIR or the system temp, never the person's) with the `remote` and
// `channels` extensions and the real portal, the REAL relay (remote/relay/, its own process), and a test device in this
// process (DevicePairing / DeviceHandshake over Node's WebSocket). The Regency is not here at all: the list comes from the
// slots and the channels' marks tetherd already keeps. The `claude` engine is a fake (a node script that idles), so the
// slot is a live session of a `direct` engine as the product's catalog declares it.
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { decodeOuter, OP_CODES, RES_STATUS, WS_SUBPROTOCOL, type Bytes } from '../../src/remote/index.ts'
import { EVT } from '../../src/remote/scopes.ts'
import { activateWith as activateRemote } from '../../extensions/remote/daemon.ts'
import { manifest as remoteManifest } from '../../extensions/remote/manifest.ts'
import { activate as activateChannels } from '../../extensions/channels/daemon.ts'
import { manifest as channelsManifest } from '../../extensions/channels/manifest.ts'
import { removeHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { benchHome, TestDevice, until, type DeviceSession, type FakeRelay } from '../unit/remoted.helpers.ts'

const root = resolve(import.meta.dirname, '..', '..')

const ext = async (c: DaemonClient, name: string, args?: Record<string, unknown>, extName = 'remote'): Promise<Record<string, unknown>> =>
  (await c.request({ t: 'ext-request', ext: extName, name, ...(args ? { args } : {}) })).result as Record<string, unknown>

/** The fake engine: alive and quiet until killed. A script file: a `-e` script does not survive the pane host's command line on Windows. */
const FAKE_AGENT = "process.stdout.write('READY\\r\\n')\nsetInterval(() => {}, 60000)\n"

// ---- the device's leg (as in remote.read.test.ts): Node's WebSocket to the real relay, in the shape TestDevice drives ---------------------------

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

// ---- the test ---------------------------------------------------------------------------------------------------

describe('the pocket app\'s chats end to end (M2): catalog, list and its notice through the real relay', () => {
  const home = benchHome('tether-remote-chats-')
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const relayLines: string[] = []
  const env: NodeJS.ProcessEnv = {
    ...process.env, TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_NOTICE: join(home, 'notices.txt'), TETHER_TEST_REMOTE_TICK_MS: '200',
    TETHER_TEST_REMOTE_CHANNELS_GAP_MS: '300', TETHER_TEST_REMOTE_CHATS_GAP_MS: '300',
  }
  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const e: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) e[k] = v
      delete e.NODE_TEST_CONTEXT
      return { command: process.execPath, args: [join(home, 'fake-agent.cjs')], cwd: input.slot.cwd, env: e }
    },
    sessionExists: async () => 'unknown',
    title: async (b) => b.title,
  }
  const door = new DoorHost({ log: () => {} })
  let daemon: Daemon
  let extHost: DaemonExtensionHost
  let app: DaemonClient
  let cli: DaemonClient
  let relay: ChildProcess | undefined
  let s: DeviceSession
  let channelId = ''
  let firstId = ''
  /** The slot started and its process alive (the fake idles), as the pipe tells every client. */
  const liveSlot = async (slotId: string): Promise<void> => {
    const statusOf = async (): Promise<string | undefined> =>
      ((await cli.request({ t: 'list' })).slots as { slotId: string; status: string }[] | undefined)?.find((x) => x.slotId === slotId)?.status
    if (!['running', 'starting', 'queued'].includes((await statusOf()) ?? '')) await cli.request({ t: 'start', slotId })
    for (let i = 0; i < 50 && (await statusOf()) !== 'running'; i++) await new Promise((res) => setTimeout(res, 200))
    assert.equal(await statusOf(), 'running', `slot ${slotId}:\n${logs.slice(-20).join('\n')}`)
  }

  before(async () => {
    writeFileSync(join(home, 'fake-agent.cjs'), FAKE_AGENT)
    // The relay checks the audience it was given, so it takes a port known before it starts: a free one, asked of the system.
    const port = await new Promise<number>((res) => { const srv = createServer(); srv.listen(0, 'localhost', () => { const p = (srv.address() as { port: number }).port; srv.close(() => res(p)) }) })
    const aud = `localhost:${port}`
    relay = (await spawnNode(['remote/relay/src/main.ts', 'serve', '--port', String(port), '--aud', aud], 'relay.listening', relayLines)).proc

    // No Regency: only remote and channels. The catalog is the product's (every manifest), as tetherd computes it.
    extHost = new DaemonExtensionHost({
      home, log: (m) => logs.push(m), door,
      extensions: [
        { manifest: remoteManifest, activate: (api) => activateRemote(api, { env }).disposables },
        { manifest: channelsManifest, activate: (api) => activateChannels(api) },
      ],
    })
    extHost.activate()
    daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, door, log: (m) => logs.push(m) })
    extHost.emitStarted()
    app = await DaemonClient.open(pipe, 'app', { home })
    cli = await DaemonClient.open(pipe, 'cli', { home })
    assert.deepEqual(await ext(app, 'remote.on', { relayUrl: `ws://${aud}/v1/house` }), { on: true })
    for (let i = 0; i < 100; i++) { if ((await ext(cli, 'remote.status')).link === 'up') break; await new Promise((res) => setTimeout(res, 200)) }
    assert.equal((await ext(cli, 'remote.status')).link, 'up', `the house at the relay:\n${relayLines.join('\n')}`)

    const made = await ext(app, 'create', { name: 'obra' }, 'channels')
    channelId = (made.channel as { id: string }).id
    const created = await cli.request({ t: 'create', kind: 'claude', cwd: home, name: 'arquiteta' }) as { slot?: { slotId: string } }
    firstId = created.slot!.slotId
    await liveSlot(firstId)
    // A shell is no direct: it must never be in the list.
    await cli.request({ t: 'create', kind: 'shell', cwd: home, name: 'bash', start: false })

    const device = await TestDevice.make({ device: () => new WsLeg(`ws://${aud}/v1/device`), aud } as unknown as FakeRelay)
    const begun = await ext(app, 'pair.begin')
    const { sas, done } = await device.pair(String(begun.code), { name: 'Telefone de bolso' })
    const digits = await sas
    for (let i = 0; i < 100 && (await ext(app, 'pair.state', { pairId: begun.pairId })).state !== 'waiting-sas'; i++) await new Promise((res) => setTimeout(res, 100))
    await ext(app, 'pair.sas', { pairId: begun.pairId, digits })
    const first = await done
    assert.ok(!('failed' in first), `pairing: ${JSON.stringify(first)}`)
    for (let i = 0; i < 100 && (await ext(app, 'pair.state', { pairId: begun.pairId })).state !== 'done'; i++) await new Promise((res) => setTimeout(res, 100))
    first.leg.close()
    const c = await device.connect()
    assert.ok(!('failed' in c), `session: ${JSON.stringify(c)}`)
    s = c
  })

  after(async () => {
    s?.leg.close()
    try { await ext(cli, 'remote.off') } catch { /* already off */ }
    for (const sl of ((await cli?.request({ t: 'list' }).catch(() => ({ slots: [] })))?.slots ?? []) as { slotId: string; status: string }[]) {
      if (sl.status === 'running' || sl.status === 'starting') await cli.request({ t: 'stop', slotId: sl.slotId }).catch(() => {})
    }
    app?.close()
    cli?.close()
    extHost?.dispose()
    await door?.mcp.close().catch(() => {})
    await daemon?.close()
    killTree(relay)
    await removeHome(home)
  })

  test('chats.catalog: the engines are directs, channel and broadcast are chats, nothing pc-only', async () => {
    const r = await s.request(OP_CODES['chats.catalog'], {})
    assert.equal(r.status, RES_STATUS.ok, JSON.stringify(r.body))
    const entries = r.body.entries as { extension: string; kind: string; id: string; use: string }[]
    const directs = entries.filter((e) => e.use === 'direct').map((e) => e.id)
    assert.ok(directs.includes('claude') && directs.includes('codex'), `directs: ${directs.join(', ')}`)
    assert.deepEqual(entries.filter((e) => e.kind === 'feature' && e.extension === 'channels').map((e) => [e.id, e.use]), [['broadcast', 'chat'], ['channel', 'chat']])
    assert.equal(entries.some((e) => e.use === 'pc-only'), false)
  })

  test('chats.list: the live claude session as a direct (no shell), and the channel with its counts', async () => {
    // The slot reaches the portal by the pipe's events: read until it is there.
    let l = await s.request(OP_CODES['chats.list'], {})
    for (let i = 0; i < 50 && l.status === RES_STATUS.ok && (l.body.directs as unknown[]).length === 0; i++) {
      await new Promise((res) => setTimeout(res, 200))
      l = await s.request(OP_CODES['chats.list'], {})
    }
    assert.equal(l.status, RES_STATUS.ok, JSON.stringify(l.body))
    assert.deepEqual(l.body.directs, [{ id: firstId, name: 'arquiteta', engine: 'claude', state: 'idle' }])
    assert.deepEqual([l.body.rooms, l.body.channels], [[{ id: channelId, name: 'obra', kind: 'channel', unread: 0, toMe: 0 }], true])
  })

  test('chats.changed: a new direct and a line in a channel reach the device as thin notices; reading again shows them', async () => {
    const from = s.events.length
    const created = await cli.request({ t: 'create', kind: 'claude', cwd: home, name: 'revisor' }) as { slot?: { slotId: string } }
    const second = created.slot!.slotId
    await liveSlot(second)
    const directs = await until(() => s.events.slice(from).find((e) => e.evt === EVT.chatsChanged.code && e.body.directs === true), 10_000, 'the directs notice')
    assert.deepEqual(Object.keys(directs.body).sort(), ['directs', 'rooms'], 'thin: which half changed, no content')
    const mark = s.events.length
    await ext(app, 'say', { channel: channelId, text: 'oi do PC' }, 'channels')
    const rooms = await until(() => s.events.slice(mark).find((e) => e.evt === EVT.chatsChanged.code && e.body.rooms === true), 10_000, 'the rooms notice')
    assert.equal(rooms.body.rooms, true)
    const l = await s.request(OP_CODES['chats.list'], {})
    // The fake never reports a session: tetherd may end the first one as `unconfirmed` meanwhile. The list is exactly the
    // claude slots whose process lives, whatever tetherd decided.
    const live = ((await cli.request({ t: 'list' })).slots as { slotId: string; kind: string; status: string }[])
      .filter((x) => x.kind === 'claude' && ['running', 'starting', 'queued'].includes(x.status)).map((x) => x.slotId).sort()
    assert.deepEqual((l.body.directs as { id: string }[]).map((d) => d.id).sort(), live)
    assert.ok((l.body.directs as { id: string }[]).some((d) => d.id === second))
  })
})
