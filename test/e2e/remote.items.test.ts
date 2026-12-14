// Issues, boards and efforts from afar end to end (tether de bolso, item 5): a paired device, through the REAL relay and the
// real portal, lists issues and reads one; sets a field and answers a question, gets `items.changed` and reads the change;
// reads a board and moves a card (close, reopen; `owner` refused); lists and reads efforts and answers a decision. Taken `items:write`, the same device is refused 0x03 on an
// act and still reads. A tetherd of the bench in this process (own home and pipe, the issues, boards and efforts on, the
// remote's bench switches) and a test device holding a software presence credential. No agent runs.
// Run alone: node --import ./test/svg-hook.mjs --test --test-concurrency=1 test/e2e/remote.items.test.ts
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { decodeOuter, OP_CODES, RES_STATUS, toHex, WS_SUBPROTOCOL, type Bytes } from '../../src/remote/index.ts'
import { EVT } from '../../src/remote/scopes.ts'
import { removeHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { actId, ORIGIN, present, registerAndUnlock, type SoftAuthenticator } from '../unit/remoted.authenticator.ts'
import { benchHome, TestDevice, until, type DeviceSession, type FakeRelay } from '../unit/remoted.helpers.ts'

const root = resolve(import.meta.dirname, '..', '..')
/** The daemon's extensions that only add noise here. */
const OFF = ['web-bridge', 'browser']

const ext = async (c: DaemonClient, name: string, args?: Record<string, unknown>, extName = 'remote'): Promise<Record<string, any>> =>
  (await c.request({ t: 'ext-request', ext: extName, name, ...(args ? { args } : {}) })).result as Record<string, any>

// ---- the device's leg: Node's WebSocket to the real relay (as in remote.direct) -----------------------------------------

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

async function eventually<T>(f: () => Promise<T | undefined | false>, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v) return v
    if (Date.now() > end) throw new Error(`timeout (${ms} ms) waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 150))
  }
}

async function freePort(): Promise<number> {
  const s = createServer()
  await new Promise<void>((r) => s.listen(0, 'localhost', r))
  const port = (s.address() as { port: number }).port
  await new Promise<void>((r) => s.close(() => r()))
  return port
}

describe('issues, boards and efforts from afar end to end, through the real relay', () => {
  const home = benchHome('tether-remote-items-')
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const relayLines: string[] = []
  const saved: Record<string, string | undefined> = {}
  let daemon: Daemon | undefined
  let extHost: DaemonExtensionHost | undefined
  let door: DoorHost | undefined
  let relay: ChildProcess | undefined
  let app: DaemonClient
  let cli: DaemonClient
  let device: TestDevice
  let auth: SoftAuthenticator
  let s: DeviceSession
  let issueId = ''
  let issueNo = 0
  let question = ''
  let boardId = ''
  let effortId = ''
  let decisionId = ''

  const OP = (n: keyof typeof OP_CODES): number => OP_CODES[n]
  const changes = (from: number, kind: string, id: string): number =>
    s.events.slice(from).filter((e) => e.evt === EVT.itemsChanged.code && e.body.kind === kind && e.body.id === id).length

  before(async () => {
    const port = await freePort()
    const aud = `localhost:${port}`
    relay = (await spawnNode(['remote/relay/src/main.ts', 'serve', '--port', String(port), '--aud', aud], 'relay.listening', relayLines)).proc

    for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE)/i.test(k) || k === 'NODE_TEST_CONTEXT') { saved[k] = process.env[k]; delete process.env[k] }
    Object.assign(process.env, { TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_NOTICE: resolve(home, 'notices.txt'), TETHER_TEST_REMOTE_TICK_MS: '200' })

    door = new DoorHost({ log: (m) => logs.push(m) })
    extHost = new DaemonExtensionHost({ home, log: (m) => logs.push(m), door, disabled: OFF, enabled: ['issues', 'boards', 'efforts'] })
    extHost.activate()
    daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, door, log: (m) => logs.push(m), panelHost: false, transformPlan: extHost.transformPlan, onSlot: extHost.emitSlot })
    extHost.emitStarted()
    app = await DaemonClient.open(pipe, 'app', { home })
    cli = await DaemonClient.open(pipe, 'cli', { home })
    assert.deepEqual(await ext(app, 'remote.on', { relayUrl: `ws://${aud}/v1/house`, webUrl: `${ORIGIN}/` }), { on: true })
    for (let i = 0; i < 100; i++) { if ((await ext(cli, 'remote.status')).link === 'up') break; await new Promise((res) => setTimeout(res, 200)) }
    assert.equal((await ext(cli, 'remote.status')).link, 'up', `the house at the relay:\n${relayLines.join('\n')}`)

    // The person's own issue, board and effort, made on the machine.
    const made = await ext(app, 'create', { title: 'Issue de longe', description: 'para o bolso', deliverables: [{ text: 'a entrega' }] }, 'issues')
    issueId = made.issue?.id ?? made.summary?.id
    issueNo = made.issue?.number ?? made.summary?.number
    assert.ok(issueId, JSON.stringify(made))
    const asked = await ext(app, 'ask', { issue: issueId, question: 'Qual cor?' }, 'issues')
    question = (asked.items as { id: string }[]).find((x) => x.id.startsWith('q'))!.id
    boardId = (await ext(app, 'create', { name: 'Quadro de longe' }, 'boards')).board.id
    // An effort has an agent for owner: a claude pane that never starts (no agent runs here).
    const owner = (await cli.request({ t: 'create', kind: 'claude', cwd: home, name: 'dono', start: false })).slot!.slotId
    effortId = (await ext(app, 'create', { title: 'Frente de longe', owner }, 'efforts')).id
    decisionId = (await ext(app, 'ask', { effort: effortId, question: 'Azul ou verde?', options: ['azul', 'verde'] }, 'efforts')).id

    device = await TestDevice.make({ device: () => new WsLeg(`ws://${aud}/v1/device`), aud } as unknown as FakeRelay)
    const begun = await ext(app, 'pair.begin')
    const { sas, done } = await device.pair(String(begun.code), { name: 'Telefone das issues' })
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
    app?.close()
    cli?.close()
    extHost?.dispose()
    await door?.mcp.close().catch(() => {})
    await daemon?.close()
    killTree(relay)
    for (const k of ['TETHER_TEST_REMOTE', 'TETHER_TEST_REMOTE_NOTICE', 'TETHER_TEST_REMOTE_TICK_MS']) delete process.env[k]
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v
    await removeHome(home)
  })

  test('1. the device lists the issues and reads one', async () => {
    const listed = await s.request(OP('issues.list'), {})
    assert.equal(listed.status, RES_STATUS.ok, JSON.stringify(listed.body))
    const row = (listed.body.issues as { id: string; title: string; questions: number }[]).find((x) => x.id === issueId)
    assert.deepEqual([row?.title, row?.questions], ['Issue de longe', 1])
    const read = await s.request(OP('issues.read'), { issue: issueId })
    assert.equal(read.status, RES_STATUS.ok, JSON.stringify(read.body))
    assert.equal(read.body.description, 'para o bolso')
    assert.deepEqual((read.body.questions as { id: string; text: string; state: string }[]).map((q) => [q.id, q.text, q.state]), [[question, 'Qual cor?', 'open']])
    assert.equal((await s.request(OP('issues.read'), { issue: issueNo })).status, RES_STATUS.ok, 'by its number too')
  })

  test('2. it sets a field and answers a question, gets items.changed and reads the change', async () => {
    const from = s.events.length
    const set = await s.request(OP('issues.set'), { issue: issueId, title: 'Issue mexida de longe' }, { actId: actId() })
    assert.equal(set.status, RES_STATUS.ok, JSON.stringify(set.body))
    assert.equal((set.body.summary as { title: string }).title, 'Issue mexida de longe')
    const answered = await s.request(OP('issues.resolve'), { issue: issueId, item: question, answer: 'verde' }, { actId: actId() })
    assert.equal(answered.status, RES_STATUS.ok, JSON.stringify(answered.body))
    await until(() => changes(from, 'issue', issueId) >= 1 || undefined, 10_000, `items.changed\n${JSON.stringify(s.events.slice(from))}`)
    const read = await s.request(OP('issues.read'), { issue: issueId })
    assert.equal((read.body.summary as { title: string }).title, 'Issue mexida de longe')
    assert.deepEqual((read.body.questions as { state: string; answer: string }[]).map((q) => [q.state, q.answer]), [['resolved', 'verde']])
    // Two acts in a row on one issue: never more than two notices for it (one now, one after the gap).
    await new Promise((r) => setTimeout(r, 1_000))
    assert.ok(changes(from, 'issue', issueId) <= 2, `coalesced: ${changes(from, 'issue', issueId)}`)
  })

  test('3. it reads a board and its stages, moves a card by an act and is refused an act of the machine', async () => {
    const boards = await s.request(OP('boards.list'), {})
    assert.equal(boards.status, RES_STATUS.ok, JSON.stringify(boards.body))
    assert.ok((boards.body.boards as { id: string }[]).some((b) => b.id === boardId))
    const read = await s.request(OP('boards.read'), { board: boardId })
    assert.equal((read.body.board as { name: string }).name, 'Quadro de longe')
    const stages = await s.request(OP('boards.issues'), { board: boardId })
    assert.equal(stages.status, RES_STATUS.ok, JSON.stringify(stages.body))
    const all = (stages.body.stages as { issues: { id: string }[] }[]).flatMap((p) => p.issues.map((x) => x.id))
    assert.ok(all.includes(issueId), JSON.stringify(stages.body))

    // The card moves: closed from the board, then back; each move is an items.changed of the issue.
    const stageNow = async (): Promise<string> => ((await s.request(OP('issues.read'), { issue: issueId })).body.summary as { stage: string }).stage
    const before = await stageNow()
    let from = s.events.length
    const closed = await s.request(OP('boards.act'), { issue: issueId, do: 'close' }, { actId: actId() })
    assert.deepEqual([closed.status, closed.body.stage], [RES_STATUS.ok, 'closed'], JSON.stringify(closed.body))
    await until(() => changes(from, 'issue', issueId) >= 1 || undefined, 10_000, 'items.changed of the closed card')
    assert.equal(await stageNow(), 'closed')
    from = s.events.length
    const back = await s.request(OP('boards.act'), { issue: issueId, do: 'reopen' }, { actId: actId() })
    assert.deepEqual([back.status, back.body.stage], [RES_STATUS.ok, before], JSON.stringify(back.body))
    await until(() => changes(from, 'issue', issueId) >= 1 || undefined, 10_000, 'items.changed of the reopened card')
    // Who owns it stays at the machine: refused, and nothing changed.
    assert.equal((await s.request(OP('boards.act'), { issue: issueId, do: 'owner' }, { actId: actId() })).status, RES_STATUS.badRequest)
    assert.equal(await stageNow(), before)
  })

  test('4. it lists and reads the efforts and answers a decision', async () => {
    const listed = await s.request(OP('efforts.list'), {})
    assert.equal(listed.status, RES_STATUS.ok, JSON.stringify(listed.body))
    assert.ok((listed.body.efforts as { id: string; openDecisions: number }[]).some((e) => e.id === effortId && e.openDecisions === 1))
    const read = await s.request(OP('efforts.read'), { effort: effortId })
    assert.equal(read.status, RES_STATUS.ok, JSON.stringify(read.body))
    assert.deepEqual((read.body.decisions as { id: string; options: string[] }[]).map((d) => [d.id, d.options]), [[decisionId, ['azul', 'verde']]])
    const from = s.events.length
    const answered = await s.request(OP('efforts.answer'), { effort: effortId, decision: decisionId, choice: 1 }, { actId: actId() })
    assert.equal(answered.status, RES_STATUS.ok, JSON.stringify(answered.body))
    assert.equal((answered.body.decision as { answer: string }).answer, 'verde')
    await until(() => changes(from, 'effort', effortId) >= 1 || undefined, 10_000, 'items.changed of the effort')
    const again = await s.request(OP('efforts.read'), { effort: effortId })
    assert.equal((again.body.effort as { openDecisions: number }).openDecisions, 0)
    assert.equal((await s.request(OP('efforts.answer'), { effort: effortId, decision: decisionId, choice: 0 }, { actId: actId() })).body.error, 'already-answered')
  })

  test('5. without items:write the device reads but every act is refused 0x03', async () => {
    const deviceId = toHex(device.result!.deviceId)
    const scopes = (await s.request(OP_CODES['session.info'])).body.scopes as string[]
    assert.ok(scopes.includes('items') && scopes.includes('items:write'), 'a new pairing holds both')
    await ext(app, 'device.scopes', { device: deviceId, scopes: scopes.filter((x) => x !== 'items:write') })
    await eventually(async () => (await s.request(OP('issues.close'), { issue: issueId }, { actId: actId() })).status === RES_STATUS.noScope, 5_000, 'the act refused')
    assert.equal((await s.request(OP('issues.set'), { issue: issueId, title: 'não' }, { actId: actId() })).status, RES_STATUS.noScope)
    assert.equal((await s.request(OP('efforts.answer'), { effort: effortId, decision: decisionId, answer: 'x' }, { actId: actId() })).status, RES_STATUS.noScope)
    assert.equal((await s.request(OP('issues.read'), { issue: issueId })).status, RES_STATUS.ok, 'it still reads')
    const read = await s.request(OP('issues.read'), { issue: issueId })
    assert.equal((read.body.summary as { stage: string }).stage !== 'closed', true, 'nothing was closed')
  })
})
