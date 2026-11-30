// The polite pause's deadline in the daemon: pause-start records each entry's deadline and filters its list, adds to an
// active batch, and one timer for the whole batch interrupts the agent that stayed silent (Esc, no note); the person typing
// defers it, `more` defers it, a turn end with background agents is not a stop until a new one after them, and a restarted daemon re-arms the timer. A real tetherd on a test home and test pipe, with a fake agent that logs every
// stdin chunk; no real agent, and the user's home, pipe and tetherd are never touched.
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { pausePath, slotAttentionPath, slotPauseReportPath, slotPauseRequestPath, slotsDir } from '../../src/core/paths.ts'
import { DaemonError } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { USER_QUIET_MS } from '../../src/daemon/door/user-presence.ts'
import type { PauseBatch, PauseEntry } from '../../src/daemon/pause.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'
import { answerPause, NOTHING, reportTurn } from './pause.helpers.ts'

const FAKE_AGENT = String.raw`
const fs = require('node:fs')
process.stdout.write('READY\r\n')
if (process.stdin.setRawMode) process.stdin.setRawMode(true)
process.stdin.on('data', (d) => fs.appendFileSync(process.env.ECHO_LOG, JSON.stringify({ t: Date.now(), d: d.toString() }) + '\n'))
fs.writeFileSync(process.env.ECHO_LOG + '.ready', '')
setInterval(() => {}, 60000)
`

interface Chunk { t: number; d: string }
interface Booted { home: string; daemon: Daemon; rec: Recorder; door: DoorHost; own: DisposableStore; events: PauseBatch[] }

const homes: string[] = []
const booted: Booted[] = []
const isErr = (code: string) => (e: unknown): boolean => e instanceof DaemonError && e.code === code
const echoLog = (home: string, slotId: string): string => join(home, `echo-${slotId}.log`)
const chunks = (home: string, slotId: string): Chunk[] =>
  existsSync(echoLog(home, slotId)) ? readFileSync(echoLog(home, slotId), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Chunk) : []
const entryOf = (b: PauseBatch | undefined, slotId: string): PauseEntry | undefined => b?.entries.find((e) => e.slotId === slotId)
const report = (home: string, slotId: string, line: Record<string, unknown>): void => {
  appendFileSync(slotPauseReportPath(home, slotId), JSON.stringify({ ts: new Date().toISOString(), ...line }) + '\n')
}

describe('pause deadline in the daemon', () => {
  // The fake is `node <script>`: the door's channel flag would be read by node, so the channel stays off for these tests.
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  before(() => { contribution.channels = () => [] })
  after(async () => {
    for (const b of booted) {
      b.own.dispose()
      b.door.delivery.dispose()
      b.rec.close()
      await b.daemon.close()
      await b.door.mcp.close()
    }
    for (const h of homes) await removeHome(h)
    contribution.channels = savedChannels
  })

  const fakeOf = (home: string): AgentAdapter => ({
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = echoLog(home, input.slot.slotId)
      return { command: process.execPath, args: [join(home, 'fake-agent.cjs')], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async (b) => b.title,
  })

  async function boot(existing?: string): Promise<Booted> {
    const home = existing ?? tempHome()
    if (!existing) { homes.push(home); writeFileSync(join(home, 'fake-agent.cjs'), FAKE_AGENT) }
    const door = new DoorHost({ log: () => {} })
    const own = new DisposableStore()
    const daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fakeOf(home) }, channelOf: () => undefined, door, log: () => {} })
    const rec = await Recorder.connect(daemon.pipe)
    const events: PauseBatch[] = []
    rec.client.on('pause', (b) => events.push(structuredClone(b)))
    const b = { home, daemon, rec, door, own, events }
    booted.push(b)
    return b
  }

  /** The for-agents read of the last answer, stood in by the test under the same extension request. */
  function lastAnswer(b: Booted, text: string): void {
    b.door.apiFor('for-agents', b.own).requests.handle('last-answer', () => ({ text, at: new Date().toISOString(), source: 'test', stale: false }))
  }

  async function agent(b: Booted, name: string, opts: { start?: boolean; busy?: boolean } = {}): Promise<string> {
    const start = opts.start ?? true
    const id = (await b.rec.client.request({ t: 'create', kind: 'claude', cwd: b.home, name, ...(start ? { start: true } : {}) })).slot!.slotId
    if (start) await waitUntil(() => existsSync(echoLog(b.home, id) + '.ready'), 30_000, `${name} listening on stdin`)
    if (opts.busy) await busy(b, id)
    return id
  }

  /** The slot as the daemon has it now (not a past state). */
  const now = (b: Booted, id: string) => b.daemon.slots().find((s) => s.slotId === id)

  async function busy(b: Booted, id: string): Promise<void> {
    writeFileSync(slotAttentionPath(b.home, id), JSON.stringify({ ts: new Date().toISOString(), kind: 'start' }))
    await waitUntil(() => now(b, id)?.turn === 'busy', 10_000, 'busy')
  }

  test('a list keeps unknown, shell and dead slots out, an idle agent enters stopped; each entry has its deadline and release', async () => {
    const b = await boot()
    const sh = (await b.rec.client.request({ t: 'create', kind: 'shell', cwd: b.home, name: 'sh', start: true })).slot!.slotId
    await busy(b, sh)
    const dead = await agent(b, 'dead', { start: false })
    const idle = await agent(b, 'idle')
    const work = await agent(b, 'work', { busy: true })

    const t0 = Date.now()
    const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [sh, dead, idle, work, 'nope'], deadlineMs: 120_000, release: true })).pause!
    assert.equal(batch.scope, 'list')
    assert.equal(batch.deadlineMs, 120_000)
    assert.deepEqual(batch.entries.map((e) => e.slotId).sort(), [idle, work].sort(), 'shell, dead and unknown stay out')
    const ew = entryOf(batch, work)!
    const ei = entryOf(batch, idle)!
    assert.equal(ew.state, 'listening')
    assert.equal(ei.state, 'stopped', 'an idle agent is born stopped')
    for (const e of [ew, ei]) {
      const left = Date.parse(e.deadlineAt!) - t0
      assert.ok(left > 110_000 && left <= 121_000, `deadline about 2 min ahead (${left})`)
      assert.equal(e.release, true)
    }
    assert.ok(existsSync(slotPauseRequestPath(b.home, work)), 'the busy agent gets the request')
    assert.ok(!existsSync(slotPauseRequestPath(b.home, idle)), 'the idle one does not')
    assert.equal(batch.state, 'pausing')
    await assert.rejects(b.rec.client.request({ t: 'pause-start', slotIds: [sh, dead] }), isErr('pause-active'))

    // A bad deadline falls back to the default (5 min) when a new batch starts.
    await b.rec.client.request({ t: 'pause-cancel' })
    const fresh = (await b.rec.client.request({ t: 'pause-start', slotIds: [work], deadlineMs: -3 })).pause!
    assert.equal(fresh.deadlineMs, 5 * 60_000)
    assert.equal(entryOf(fresh, work)!.release, undefined)
    await assert.rejects(b.rec.client.request({ t: 'pause-start', slotIds: [sh] }), isErr('pause-active'))
    await b.rec.client.request({ t: 'pause-cancel' })
    await assert.rejects(b.rec.client.request({ t: 'pause-start', slotIds: [sh, dead, 'nope'] }), isErr('bad-request'))
  })

  test('an active batch takes new slots with their own deadline; nothing new is pause-active; a paused batch goes back to pausing', async () => {
    const b = await boot()
    const idle = await agent(b, 'idle')
    const first = (await b.rec.client.request({ t: 'pause-start', slotIds: [idle] })).pause!
    assert.equal(first.state, 'paused', 'only idle agents: paused at once')
    await assert.rejects(b.rec.client.request({ t: 'pause-start', slotIds: [idle] }), isErr('pause-active'))

    const w1 = await agent(b, 'w1', { busy: true })
    const added = (await b.rec.client.request({ t: 'pause-start', slotIds: [w1], deadlineMs: 600_000 })).pause!
    assert.equal(added.id, first.id, 'the same batch')
    assert.equal(added.state, 'pausing', 'a live entry brings it back to pausing')
    assert.equal(added.scope, 'list')
    assert.equal(entryOf(added, w1)!.state, 'listening')
    assert.ok(Date.parse(entryOf(added, w1)!.deadlineAt!) - Date.now() > 590_000, 'its own deadline, counted from now')

    // Without a list: every busy agent not yet in the batch (a busy shell stays out); the scope becomes 'all'.
    const sh = (await b.rec.client.request({ t: 'create', kind: 'shell', cwd: b.home, name: 'sh', start: true })).slot!.slotId
    await busy(b, sh)
    const w2 = await agent(b, 'w2', { busy: true })
    const all = (await b.rec.client.request({ t: 'pause-start' })).pause!
    assert.equal(all.id, first.id)
    assert.equal(all.scope, 'all')
    assert.deepEqual(all.entries.map((e) => e.slotId).sort(), [idle, w1, w2].sort())
    await assert.rejects(b.rec.client.request({ t: 'pause-start' }), isErr('pause-active'))

    // A removed entry gives way to a fresh one.
    await b.rec.client.request({ t: 'pause-remove', slotId: w2 })
    const again = (await b.rec.client.request({ t: 'pause-start', slotIds: [w2] })).pause!
    assert.equal(again.entries.filter((e) => e.slotId === w2).length, 1)
    assert.equal(entryOf(again, w2)!.state, 'listening')
    assert.equal(JSON.parse(readFileSync(pausePath(b.home), 'utf8')).entries.length, 3)
  })

  test('the deadline interrupts the silent agent with Esc, and its last answer does not become a note', async () => {
    const b = await boot()
    lastAnswer(b, 'última fala do agente')
    const id = await agent(b, 'calado', { busy: true })
    const mark = chunks(b.home, id).length
    const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [id], deadlineMs: 300 })).pause!
    await waitUntil(() => entryOf(b.events.at(-1), id)?.state === 'stopped-silent', 10_000, 'interrupted at the deadline')
    const e = entryOf(b.events.at(-1), id)!
    assert.ok(e.interruptedAt, 'marked as interrupted')
    assert.equal(e.note, undefined)
    assert.equal(e.unconfirmed, 'interrupted')
    assert.ok(Date.parse(e.interruptedAt!) >= Date.parse(entryOf(batch, id)!.deadlineAt!), 'not before the deadline')
    assert.equal(b.events.at(-1)!.state, 'paused')
    await waitUntil(() => chunks(b.home, id).slice(mark).some((c) => c.d.includes('\x1b')), 5_000, 'Esc reached the agent')
    await waitUntil(() => now(b, id)?.turn !== 'busy', 5_000, 'turn closed after the interrupt')
    await waitUntil(() => !existsSync(slotPauseRequestPath(b.home, id)), 5_000, 'request cleared')
  })

  test('a slot whose process died is closed at the deadline without a note', async () => {
    const b = await boot()
    lastAnswer(b, 'não deve aparecer')
    const id = await agent(b, 'morre', { busy: true })
    const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [id], deadlineMs: 8_000 })).pause!
    await b.rec.client.request({ t: 'stop', slotId: id })
    await waitUntil(() => now(b, id)?.status !== 'running', 8_000, 'process gone')
    assert.ok(Date.now() < Date.parse(entryOf(batch, id)!.deadlineAt!), 'the process died before the deadline')
    await waitUntil(() => entryOf(b.events.at(-1), id)?.state === 'stopped-silent', 10_000, 'closed at the deadline')
    const e = entryOf(b.events.at(-1), id)!
    assert.equal(e.interruptedAt, undefined, 'there was nothing to interrupt')
    assert.equal(e.note, undefined)
  })

  test('the person typing in the slot defers the interrupt until she is quiet', async () => {
    const b = await boot()
    const id = await agent(b, 'digitando', { busy: true })
    // A key and its erasure: typing that leaves no draft in the box, so only the quiet time holds the slot.
    b.rec.client.input(id, 'x')
    b.rec.client.input(id, '\x7f')
    const typedAt = Date.now()
    await b.rec.client.request({ t: 'pause-start', slotIds: [id], deadlineMs: 200 })
    await waitUntil(() => entryOf(b.events.at(-1), id)?.withUser === true, 5_000, 'marked withUser')
    assert.equal(entryOf(b.events.at(-1), id)!.state, 'listening', 'still live while she types')
    await waitUntil(() => entryOf(b.events.at(-1), id)?.state === 'stopped-silent', USER_QUIET_MS + 15_000, 'interrupted once she is quiet')
    const e = entryOf(b.events.at(-1), id)!
    assert.ok(Date.parse(e.interruptedAt!) >= typedAt + USER_QUIET_MS - 50, 'not while she was typing')
    assert.equal(e.withUser, undefined)
  })

  test('`more` pushes the interrupt to the extended deadline', async () => {
    const b = await boot()
    const id = await agent(b, 'mais', { busy: true })
    const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [id], deadlineMs: 1_500 })).pause!
    const first = Date.parse(entryOf(batch, id)!.deadlineAt!)
    await answerPause(b.daemon, { slotId: id, batchId: batch.id, kind: 'more', minutes: 0.05, text: 'fechando o arquivo' })
    await waitUntil(() => entryOf(b.events.at(-1), id)?.more !== undefined, 5_000, 'more folded')
    const extended = Date.parse(entryOf(b.events.at(-1), id)!.deadlineAt!)
    assert.equal(extended, first + 3_000)
    await waitUntil(() => entryOf(b.events.at(-1), id)?.state === 'stopped-silent', 15_000, 'interrupted at the extended deadline')
    assert.ok(Date.parse(entryOf(b.events.at(-1), id)!.interruptedAt!) >= extended, 'not at the first deadline')
  })

  test('a turn end with background agents is not a stop; the entry closes at the end the agent reports after them', async () => {
    const b = await boot()
    const id = await agent(b, 'fundo', { busy: true })
    const marker = join(slotsDir(b.home), `${id}.bg.sub1`)
    writeFileSync(marker, '')
    await waitUntil(() => (now(b, id)?.background ?? 0) > 0, 10_000, 'background agent seen')
    const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [id], deadlineMs: 600_000 })).pause!
    report(b.home, id, { batchId: batch.id, kind: 'delivered' })
    await waitUntil(() => entryOf(b.events.at(-1), id)?.state === 'delivered', 5_000, 'delivered')
    reportTurn(b.home, id, 'done', { background: { tasks: 1, crons: 0 } })
    await waitUntil(() => (entryOf(b.events.at(-1), id)?.background ?? 0) > 0, 5_000, 'background counted on the entry')
    assert.ok(['delivered', 'preparing'].includes(entryOf(b.events.at(-1), id)!.state), 'still live')
    rmSync(marker)
    await waitUntil(() => now(b, id)?.background === undefined, 10_000, 'the background ended')
    await new Promise((r) => setTimeout(r, 300))
    assert.equal(entryOf(b.events.at(-1), id)!.state, 'delivered', 'still live: the agent may be waking')
    reportTurn(b.home, id, 'done', { background: NOTHING })
    await waitUntil(() => entryOf(b.events.at(-1), id)?.state === 'stopped-silent', 10_000, 'closed at the new end')
    const e = entryOf(b.events.at(-1), id)!
    assert.equal(e.interruptedAt, undefined, 'a stop, not an interrupt')
    assert.equal(e.background, 0)
    // A late `done` still upgrades it to a stop with a note.
    await answerPause(b.daemon, { slotId: id, batchId: batch.id, kind: 'done', text: 'nota depois do fundo' })
    await waitUntil(() => entryOf(b.events.at(-1), id)?.state === 'stopped', 5_000, 'done after the background')
  })

  test('a restarted daemon re-arms the timer of the reloaded batch', async () => {
    const first = await boot()
    const id = await agent(first, 'reinicio', { busy: true })
    const batch = (await first.rec.client.request({ t: 'pause-start', slotIds: [id], deadlineMs: 600_000 })).pause!
    await first.daemon.close()
    // The deadline runs out while the daemon is down: it is due on the first tick of the next one.
    const onDisk = JSON.parse(readFileSync(pausePath(first.home), 'utf8')) as PauseBatch
    onDisk.entries[0]!.deadlineAt = new Date(Date.now() - 1_000).toISOString()
    writeFileSync(pausePath(first.home), JSON.stringify(onDisk))
    const second = await boot(first.home)
    // The first tick may run before this client connects (it would miss the broadcast): ask for the batch instead.
    let got: PauseBatch | null = null
    for (const end = Date.now() + 40_000; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
      got = (await second.rec.client.request({ t: 'pause-get' })).pause ?? null
      if (entryOf(got ?? undefined, id)?.state === 'stopped-silent') break
    }
    assert.equal(got?.id, batch.id)
    const e = entryOf(got ?? undefined, id)!
    assert.equal(e.state, 'stopped-silent', 'closed after the reload')
    // The boot relaunches the slot: interrupted if its new process was up by then, else closed with none.
    assert.equal(e.unconfirmed, e.interruptedAt ? 'interrupted' : 'exit')
  })
})
