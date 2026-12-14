// The agent door's delivery (slice D6) in a real tetherd on a test home and test pipe. The fake agent is a `claude` slot whose
// process logs every stdin chunk it gets (one JSON per line, its own file per slot) and, when its slot is named "dentro",
// opens the `tether` MCP server's session and GET stream as Claude Code does and logs each channel notification. The turn and
// the attention come from the hook's attention file the test writes. No real agent; the user's home, pipe and tetherd are
// never touched.
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, existsSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, afterEach, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { slotAttentionPath } from '../../src/core/paths.ts'
import { deliveryMeta } from '../../src/daemon/door/channel-meta.ts'
import { DeliveryService, inboxPath } from '../../src/daemon/door/delivery.ts'
import type { SlotPort } from '../../src/daemon/door/port.ts'
import { realAsyncAtomicFs, type AsyncAtomicFs } from '../../src/exec/atomic-write-async.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { DeliveryMessage, DeliveryReceipt, DoorDelivery, DoorSlots } from '../../src/daemon/door/types.ts'
import { USER_QUIET_MS } from '../../src/daemon/door/user-presence.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const FAKE_AGENT = String.raw`
const fs = require('node:fs')
const log = (file, x) => fs.appendFileSync(file, JSON.stringify(x) + '\n')
process.stdout.write('READY\r\n')
if (process.stdin.setRawMode) process.stdin.setRawMode(true)
process.stdin.on('data', (d) => log(process.env.ECHO_LOG, d.toString()))
setInterval(() => {}, 60000)
const argv = process.argv
const file = argv[argv.lastIndexOf('--mcp-config') + 1]
if (process.env.OPEN_STREAM === '1' && file && fs.existsSync(file)) {
  const server = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.tether
  const auth = server.headers.Authorization.replace('\${TETHER_MCP_KEY}', process.env.TETHER_MCP_KEY || '')
  const headers = (session) => ({ 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: auth, ...(session ? { 'mcp-session-id': session } : {}) })
  const post = async (msg, session) => {
    const r = await fetch(server.url, { method: 'POST', headers: headers(session), body: JSON.stringify(msg) })
    await r.text()
    return r.headers.get('mcp-session-id')
  }
  ;(async () => {
    const session = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: process.env.CLIENT_NAME || 'fake', version: '1' } } })
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, session)
    const r = await fetch(server.url, { method: 'GET', headers: { accept: 'text/event-stream', authorization: auth, 'mcp-session-id': session } })
    log(process.env.CHAN_LOG, { open: r.status })
    const dec = new TextDecoder()
    let buf = ''
    for await (const part of r.body) {
      buf += dec.decode(part, { stream: true })
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (line.startsWith('data: ')) log(process.env.CHAN_LOG, JSON.parse(line.slice(6)))
      }
    }
  })().catch((e) => log(process.env.CHAN_LOG, { failed: e.message }))
}
`

const codeOf = (e: unknown): string | undefined => (e as { code?: string }).code
const readLines = <T>(file: string): T[] => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as T) : [])

const msg = (body: string, over: Partial<DeliveryMessage> = {}): DeliveryMessage => ({ kind: 'message', room: 'kai', from: { name: 'Atrium', id: 'a1b2c3', role: 'member' }, body, ...over })

describe('agent door delivery (D6)', () => {
  let home: string
  let pipe: string
  let daemon: Daemon
  let rec: Recorder
  let door: DoorHost
  let own: DisposableStore
  let slots: DoorSlots
  let delivery: DoorDelivery
  const receipts: DeliveryReceipt[] = []
  const logs: string[] = []

  const echoLog = (slotId: string): string => join(home, `echo-${slotId}.log`)
  const chanLog = (slotId: string): string => join(home, `chan-${slotId}.log`)
  const chunks = (slotId: string): string[] => readLines<string>(echoLog(slotId))

  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = echoLog(input.slot.slotId)
      env.CHAN_LOG = chanLog(input.slot.slotId)
      env.OPEN_STREAM = input.slot.name === 'dentro' || input.slot.name === 'codex-dentro' ? '1' : '0'
      if (input.slot.name === 'codex-dentro') env.CLIENT_NAME = 'codex-mcp-client'
      return { command: process.execPath, args: [join(home, 'fake-agent.cjs')], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async (b) => b.title,
  }

  async function boot(): Promise<void> {
    door = new DoorHost({ log: (m) => logs.push(m) })
    own = new DisposableStore()
    daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door, log: (m) => logs.push(m) })
    rec = await Recorder.connect(daemon.pipe)
    const api = door.apiFor('probe', own)
    slots = api.slots
    delivery = api.delivery
    delivery.enable()
    delivery.onDidDeliver((r) => receipts.push(r))
  }
  async function shutdown(): Promise<void> {
    await door.delivery.flush()
    own.dispose()
    door.delivery.dispose()
    rec.close()
    await daemon.close()
    await door.mcp.close()
  }

  // The fake is `node <script>`: the door's channel flag (it goes first in the plan once the delivery is on) would be read
  // by node. These tests are about the terminal path: the channel stays off, as for an agent without one.
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  before(() => { contribution.channels = () => [] })
  after(() => { contribution.channels = savedChannels })

  before(async () => {
    home = tempHome()
    pipe = uniquePipe(home)
    // A script file: a `-e` script does not survive the terminal host's command line on Windows.
    writeFileSync(join(home, 'fake-agent.cjs'), FAKE_AGENT)
    await boot()
  })
  after(async () => {
    await shutdown().catch(() => {})
    await removeHome(home)
  })

  const running = async (name: string): Promise<string> => {
    const id = (await slots.create({ kind: 'claude', cwd: home, name })).slotId
    await waitUntil(() => slots.get(id)?.status === 'running' && chunks(id) !== undefined && slots.readScreen(id).data.includes('READY'), 30_000, `${name} running`)
    return id
  }
  let attentionTs = Date.now()
  const report = (id: string, kind: 'start' | 'done' | 'waiting'): void => {
    attentionTs = Math.max(attentionTs + 1, Date.now())
    writeFileSync(slotAttentionPath(home, id), JSON.stringify({ ts: new Date(attentionTs).toISOString(), kind }) + '\n')
  }
  const receiptOf = (id: string): DeliveryReceipt | undefined => receipts.find((r) => r.id === id)
  const hold = (id: string): Promise<void> => slots.setHeld(id, { ext: 'probe', by: 'owner-slot' })

  test('refusals: an unknown slot, a bad message, empty paths', async () => {
    await assert.rejects(delivery.deliver('ffffffff', msg('x')), (e: unknown) => codeOf(e) === 'unknown-slot')
    const id = (await slots.create({ kind: 'claude', cwd: home, start: false })).slotId
    await assert.rejects(delivery.deliver(id, { kind: 'shout', from: { name: 'a', id: 'b', role: 'member' }, body: 'x' } as never), (e: unknown) => codeOf(e) === 'bad-request')
    await assert.rejects(delivery.deliver(id, msg('x'), { paths: [] }), (e: unknown) => codeOf(e) === 'bad-request')
    await slots.forget(id)
  })

  test('an open stream delivers inside, even with the pane in the user hands and a draft of theirs; the PTY gets no byte', async () => {
    const id = await running('dentro')
    await waitUntil(() => delivery.pathOf(id) === 'inside', 30_000, 'the fake agent opened its stream')
    rec.client.input(id, 'rascunho')
    await waitUntil(() => chunks(id).join('').includes('rascunho'), 60_000, 'the draft reached the PTY')
    const before = chunks(id).length
    assert.equal(slots.get(id)!.held, undefined, 'the pane is with the user')
    const r = await delivery.deliver(id, msg('olá de dentro', { inReplyTo: 'm_prev', from: { name: 'Atrium\n', id: 'a1b2c3', role: 'member' } }))
    assert.equal(r.state, 'inside')
    assert.equal(r.slotId, id)
    await waitUntil(() => readLines<Record<string, any>>(chanLog(id)).some((l) => l.method === 'notifications/claude/channel'), 60_000, 'the channel notification')
    const note = readLines<Record<string, any>>(chanLog(id)).find((l) => l.method === 'notifications/claude/channel')!
    assert.equal(note.params.content, 'olá de dentro')
    assert.deepEqual(note.params.meta, deliveryMeta(msg('', { inReplyTo: 'm_prev' }), 'probe', r.id))
    for (const v of Object.values(note.params.meta)) assert.equal(typeof v, 'string')
    assert.equal('source' in note.params.meta, false)
    assert.equal(receiptOf(r.id)?.state, 'inside')
    await sleep(300)
    assert.equal(chunks(id).length, before, 'not one byte typed')
    await slots.forget(id)
  })

  test('a connected client that does not wake on a channel message (codex) is not inside: the terminal path delivers, no channel is sent', async () => {
    const id = await running('codex-dentro')
    await waitUntil(() => readLines<Record<string, any>>(chanLog(id)).some((l) => l.open === 200), 30_000, 'the fake codex opened its stream')
    assert.equal(door.mcp.connected(id), true)
    assert.equal(door.mcp.wakes(id), false)
    assert.equal(delivery.hasTools(id), true, 'it does not wake, but the tools are in its hands')
    assert.equal(delivery.pathOf(id), 'wait', 'connected but not held: no inside')
    const r = await delivery.deliver(id, msg('pelo terminal'))
    assert.equal(r.state, 'queued')
    await hold(id)
    await waitUntil(() => delivery.pathOf(id) === 'terminal', 60_000, 'the terminal path')
    await waitUntil(() => receiptOf(r.id)?.state === 'typed', 60_000, 'typed, not inside')
    assert.equal(readLines<Record<string, any>>(chanLog(id)).some((l) => l.method === 'notifications/claude/channel'), false, 'no channel message')
    await slots.stop(id)
    await waitUntil(() => !door.mcp.connected(id), 60_000, 'the stream closed with the process')
    assert.equal(delivery.hasTools(id), true, 'sticky: it had the stream once, so "not known" never comes back for it')
    await slots.forget(id)
  })

  test('no stream and no held: queued, on disk, and the PTY gets no byte; held and idle: types header+body, then Enter in a separate write', async () => {
    const id = await running('fora')
    const before = chunks(id).length
    assert.equal(delivery.hasTools(id), false, 'no stream, no tools')
    const r = await delivery.deliver(id, msg('primeira'))
    assert.equal(r.state, 'queued')
    assert.equal(delivery.pathOf(id), 'wait')
    assert.deepEqual(delivery.pending(id).map((p) => p.id), [r.id])
    assert.equal(readLines(inboxPath(home, id)).length, 1, 'the queue is on disk')
    await sleep(1_000)
    assert.equal(chunks(id).length, before, 'not one byte typed without held')

    await hold(id)
    await waitUntil(() => receiptOf(r.id)?.state === 'typed', 60_000, 'typed once held')
    await waitUntil(() => chunks(id).at(-1) === '\r', 60_000, 'the Enter')
    const typed = chunks(id).slice(before)
    assert.equal(typed.at(-1), '\r', 'Enter alone in its write')
    assert.equal(typed.slice(0, -1).join(''), `[tether · probe · #kai · de Atrium (member) · ${r.id}] primeira`, 'header and body before the Enter, with no CR')
    assert.equal('unsent' in receiptOf(r.id)!, false, 'no key in the middle: the receipt carries no unsent')
    assert.deepEqual(delivery.pending(id), [])
    await door.delivery.flush()
    assert.equal(existsSync(inboxPath(home, id)), false, 'the inbox goes when the queue empties')

    // Several lines: a bracketed paste, header first, then the Enter apart (after the settle of the previous one).
    const mark = chunks(id).length
    const r2 = await delivery.deliver(id, msg('linha 1\nlinha 2'))
    await waitUntil(() => receiptOf(r2.id)?.state === 'typed', 60_000, 'the multi-line one typed')
    await waitUntil(() => chunks(id).length > mark && chunks(id).at(-1) === '\r', 60_000, 'its Enter')
    const pasted = chunks(id).slice(mark)
    assert.equal(pasted.at(-1), '\r')
    assert.equal(pasted.slice(0, -1).join(''), `\x1b[200~[tether · probe · #kai · de Atrium (member) · ${r2.id}]\rlinha 1\rlinha 2\x1b[201~`)
    await slots.forget(id)
  })

  test('held with a user key less than 10 s ago waits; a draft waits until Enter, then the silence frees it', async () => {
    const id = await running('tecla')
    await hold(id)
    rec.client.input(id, 'meio')
    await waitUntil(() => chunks(id).join('').includes('meio'), 60_000, 'the user key reached the PTY')
    const r = await delivery.deliver(id, msg('espera o usuário'))
    assert.equal(r.state, 'queued')
    await sleep(1_500)
    assert.equal(receiptOf(r.id), undefined, 'a draft holds it')
    rec.client.input(id, '\r')
    const enterAt = Date.now()
    await waitUntil(() => chunks(id).at(-1) === '\r', 60_000, 'the user Enter reached the PTY')
    await waitUntil(() => receiptOf(r.id)?.state === 'typed', USER_QUIET_MS + 60_000, 'typed after the silence')
    assert.ok(Date.now() - enterAt >= USER_QUIET_MS - 500, `typed ${Date.now() - enterAt} ms after the user's Enter`)
    await slots.forget(id)
  })

  test('a user key between the text and the Enter: no Enter, nothing of the tether after it, the receipt is typed + unsent', async () => {
    const id = await running('meio-do-caminho')
    const contrib = agentRegistry.get('claude')! as { typing?: AgentContribution['typing'] }
    const savedTyping = contrib.typing
    // A long wait before the Enter, so the user's key lands inside it with a window far wider than a loaded machine's delay.
    contrib.typing = { submit: (text) => [{ data: text }, { data: '\r', waitMs: 8_000 }] }
    try {
      await hold(id)
      const before = chunks(id).length
      const p = delivery.deliver(id, msg('sobra na caixa'))
      await waitUntil(() => chunks(id).length > before, 60_000, 'the text reached the PTY')
      rec.client.input(id, 'x')
      const r = await p
      const text = `[tether · probe · #kai · de Atrium (member) · ${r.id}] sobra na caixa`
      await waitUntil(() => receiptOf(r.id) !== undefined, 60_000, 'the receipt')
      await sleep(2_000)
      assert.deepEqual(chunks(id).slice(before), [text, 'x'], 'the text and the user key; no Enter, no key of the tether')
      assert.equal(receiptOf(r.id)?.state, 'typed')
      assert.equal(receiptOf(r.id)?.unsent, true)
      assert.equal(r.unsent, true)
    } finally {
      contrib.typing = savedTyping
    }
    await slots.forget(id)
  })

  test('held with attention waiting waits; the turn done lets it through', async () => {
    const id = await running('cartao')
    report(id, 'waiting')
    await waitUntil(() => slots.get(id)?.attention === 'waiting', 60_000, 'waiting')
    await hold(id)
    const before = chunks(id).length
    const r = await delivery.deliver(id, msg('não responda o cartão'))
    assert.equal(r.state, 'queued')
    assert.equal(delivery.pathOf(id), 'wait')
    await sleep(1_000)
    assert.equal(chunks(id).length, before, 'nothing typed on the card')
    report(id, 'start')
    await waitUntil(() => slots.get(id)?.turn === 'busy', 60_000, 'busy')
    await sleep(500)
    assert.equal(chunks(id).length, before, 'nothing typed while busy')
    report(id, 'done')
    await waitUntil(() => receiptOf(r.id)?.state === 'typed', 60_000, 'typed once the turn is done')
    await slots.forget(id)
  })

  test('forget drops what waits', async () => {
    const id = (await slots.create({ kind: 'claude', cwd: home, start: false })).slotId
    const r = await delivery.deliver(id, msg('nunca'))
    assert.equal(r.state, 'queued')
    await slots.forget(id)
    assert.equal(receiptOf(r.id)?.state, 'dropped')
    assert.deepEqual(delivery.pending(id), [])
    await door.delivery.flush()
    assert.equal(existsSync(inboxPath(home, id)), false)
  })

  test('the queue survives a restart and goes out in order', async () => {
    const id = await running('reinicio')
    const a = await delivery.deliver(id, msg('um'))
    const b = await delivery.deliver(id, msg('dois'))
    assert.deepEqual([a.state, b.state], ['queued', 'queued'])
    assert.deepEqual(readLines<{ id: string }>(inboxPath(home, id)).map((x) => x.id), [a.id, b.id])
    await shutdown()

    await boot()
    await door.delivery.ready
    assert.deepEqual(delivery.pending(id).map((p) => p.id), [a.id, b.id], 'back from disk, in order')
    if (slots.get(id)?.status !== 'running') await slots.start(id)
    await waitUntil(() => slots.get(id)?.status === 'running', 30_000, 'running again')
    const before = chunks(id).join('').length
    await hold(id)
    await waitUntil(() => receiptOf(b.id)?.state === 'typed', 60_000, 'both typed')
    assert.equal(receiptOf(a.id)?.state, 'typed')
    await waitUntil(() => chunks(id).join('').slice(before).includes(`${b.id}] dois`), 60_000, 'the second text seen at the PTY (the receipt can precede the recorded chunk)')
    const typed = chunks(id).join('').slice(before)
    assert.ok(typed.indexOf(`${a.id}] um`) >= 0 && typed.indexOf(`${a.id}] um`) < typed.indexOf(`${b.id}] dois`), JSON.stringify(typed))
    await slots.forget(id)
  })
})

// The inbox file is rewritten with temp + rename and removed when the queue empties; both are tried again while Windows
// refuses them because another process has the file open. A fake port; no PTY, no daemon.
describe('delivery inbox file operations', () => {
  const SLOT = 'f1'
  const win = process.platform === 'win32' ? {} : { skip: 'Windows refuses the rename/remove of an open file only there' }
  const note = (body: string): DeliveryMessage => ({ kind: 'notice', from: { name: 'tether', id: 'sys', role: 'system' }, body })
  let dir: string
  let svc: DeliveryService
  let own: DisposableStore
  let logs: string[]
  let api: ReturnType<DeliveryService['apiFor']>

  const start = (fs?: AsyncAtomicFs): void => {
    dir = tempHome()
    logs = []
    const port = { home: dir, write() {}, stateOf: () => undefined, isAlive: () => true, meta: () => ({ agent: 'soul' }) } as unknown as SlotPort
    svc = new DeliveryService({
      port: () => port,
      mcp: { connected: () => false, wakes: () => false, sendChannel: () => false, onDidStream: () => ({ dispose() {} }) },
      log: (m) => logs.push(m),
      ...(fs ? { fs } : {}),
    })
    own = new DisposableStore()
    api = svc.apiFor('boards', own)
  }
  afterEach(async () => {
    for (const h of holders.splice(0)) {
      h.stdin?.end('\n')
      if (h.exitCode === null && h.signalCode === null) {
        const gone = new Promise<void>((r) => { h.once('exit', () => r()) })
        const timer = setTimeout(() => h.kill(), 2_000)
        await gone
        clearTimeout(timer)
      }
    }
    await svc.flush(); svc.dispose(); own.dispose(); await removeHome(dir)
  })
  const tmps = (): string[] => readdirSync(join(dir, 'slots')).filter((n) => n.endsWith('.tmp'))
  // The holder processes of the test; ended by their own handle in afterEach, pass or fail.
  const holders: ChildProcess[] = []
  const holdWithoutDelete = (file: string, ms: number): Promise<void> => new Promise((resolve, reject) => {
    const script = `$f=[IO.File]::Open($env:HOLD_FILE,'Open','Read','ReadWrite'); [Console]::Out.WriteLine('held'); [Console]::In.ReadLine() | Out-Null; $f.Close()`
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, HOLD_FILE: file }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    holders.push(child)
    child.on('error', reject)
    // The parent decides when the handle goes (a line on stdin): powershell's own timers overshoot by hundreds of ms.
    child.stdout.once('data', () => { resolve(); setTimeout(() => child.stdin.end('\n'), ms) })
  })
  const busy = (code: string): Error => Object.assign(new Error(code), { code })

  test('a: the new notice lands while another handle holds the file for 300 ms', win, async () => {
    start()
    await api.deliver(SLOT, note('hand'))
    const one = await api.deliver(SLOT, note('order 1'))
    const file = inboxPath(dir, SLOT)
    const fd = openSync(file, 'r')
    setTimeout(() => closeSync(fd), 300)
    api.cancel(one.id)
    const two = await api.deliver(SLOT, note('order 2'))
    await svc.flush()
    const text = readFileSync(file, 'utf8')
    assert.ok(text.includes(two.id), 'the new id is on disk')
    assert.ok(!text.includes(one.id), 'the cancelled one is gone')
    assert.deepEqual(tmps(), [])
  })

  test('b: the file is removed when the queue empties while another handle holds it', win, async () => {
    start()
    const one = await api.deliver(SLOT, note('order 1'))
    const file = inboxPath(dir, SLOT)
    assert.equal(existsSync(file), true)
    // Node opens files shareable for delete; a handle without FileShare.Delete (as other programs' readers) is what refuses the remove.
    await holdWithoutDelete(file, 300)
    api.cancel(one.id)
    await svc.flush()
    assert.equal(existsSync(file), false, logs.join('\n'))
    assert.deepEqual(tmps(), [])
  })

  test('c: the last failure logs the code and leaves no temp', async () => {
    start({ ...realAsyncAtomicFs, rename: () => Promise.reject(busy('EPERM')), sleep: () => Promise.resolve() })
    await api.deliver(SLOT, note('x'))
    await svc.flush()
    assert.ok(logs.some((l) => l.includes('não gravei') && l.includes('EPERM')), logs.join('\n'))
    assert.deepEqual(tmps(), [])
  })

  test('c: another error is not retried', async () => {
    let renames = 0
    start({ ...realAsyncAtomicFs, rename: () => { renames++; return Promise.reject(busy('ENOSPC')) }, sleep: () => Promise.resolve() })
    await api.deliver(SLOT, note('x'))
    await svc.flush()
    assert.equal(renames, 1)
    assert.ok(logs.some((l) => l.includes('ENOSPC')))
    assert.deepEqual(tmps(), [])
  })

  test('c: a refused remove is tried again until it goes', async () => {
    let refusals = 2
    let removed = 0
    start({ ...realAsyncAtomicFs, rm: (p) => { if (p.endsWith('.jsonl') && refusals-- > 0) return Promise.reject(busy('EBUSY')); removed++; return realAsyncAtomicFs.rm(p) }, sleep: () => Promise.resolve() })
    const one = await api.deliver(SLOT, note('x'))
    api.cancel(one.id)
    await svc.flush()
    assert.equal(existsSync(inboxPath(dir, SLOT)), false)
    assert.ok(removed >= 1 && refusals < 0)
    assert.deepEqual(logs.filter((l) => l.includes('não gravei')), [])
  })

  test('c: two writes in a row land in order, the first one retried inside its op', async () => {
    let first = true
    start({
      ...realAsyncAtomicFs,
      rename: async (from, to) => { if (first) { first = false; throw busy('EPERM') } await realAsyncAtomicFs.rename(from, to) },
      sleep: (ms) => new Promise((r) => { setTimeout(r, ms) }),
    })
    const a = await api.deliver(SLOT, note('um'))
    const b = await api.deliver(SLOT, note('dois'))
    await svc.flush()
    assert.deepEqual(readLines<{ id: string }>(inboxPath(dir, SLOT)).map((x) => x.id), [a.id, b.id])
    assert.deepEqual(tmps(), [])
  })
})
