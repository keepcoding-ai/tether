// The polite pause on the agent door (extensions/pause): the request text carries the deadline and the three answers; the
// core's pause-start hands each live entry to the extension, which delivers the request inside only, until the deadline, and
// folds `delivered` when it got in; a failed delivery never fails the pause; the verbs act only on the proven caller's own
// entry, through the daemon, and `more` grants once, capped, and pushes the interrupt back.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { slotAttentionPath, slotPauseReportPath, slotPauseRequestPath } from '../../src/core/paths.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { DeliveryMessage, DeliveryReceipt, VerbResult } from '../../src/daemon/door/types.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { buildRequestText, clockOf, type PauseBatch } from '../../src/daemon/pause.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { activate, INSTRUCTIONS } from '../../extensions/pause/daemon.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

describe('the request text', () => {
  const cli = 'node "/r/bin/tether.mjs"'
  test('says the deadline, the three answers by tool and by CLI, closing the house, the interrupt; never a name', () => {
    const at = new Date(Date.UTC(2026, 10, 29, 15, 7)).toISOString()
    const t = buildRequestText(cli, { at, minutes: 5 })
    assert.ok(t.includes(`Você tem 5 minutos, até ${clockOf(at)}`), t)
    for (const tool of ['pause_ack', 'pause_done', 'pause_more']) assert.ok(t.includes(tool), tool)
    assert.ok(t.includes(`${cli} pause ack "`))
    assert.ok(t.includes(`${cli} pause done "`))
    assert.ok(t.includes(`${cli} pause more <minutos> "`))
    assert.match(t, /não lance agente novo/)
    assert.match(t, /agentes de fundo terminarem ou encerre-os/)
    assert.match(t, /sem começar tarefa nova/)
    assert.match(t, /UMA vez/)
    assert.match(t, /até 10 minutos/)
    assert.match(t, /quem não parou é interrompido/)
    assert.match(t, /não responda de novo/)
    assert.doesNotMatch(t, /Guga/)
    // The order the agent reads: deadline, ack, close the house, done, more, interrupt, repetition.
    const at_ = (s: string): number => t.indexOf(s)
    const order = [at_('Você tem'), at_('pause_ack'), at_('Feche a casa'), at_('pause_done'), at_('pause_more'), at_('interrompido'), at_('não responda de novo')]
    assert.deepEqual([...order].sort((a, b) => a - b), order)
    assert.ok(order.every((i) => i >= 0))
  })

  test('one minute is singular; the old call (no deadline) names no time and no interrupt', () => {
    assert.match(buildRequestText(cli, { at: new Date().toISOString(), minutes: 1 }), /Você tem 1 minuto,/)
    const old = buildRequestText(cli)
    assert.doesNotMatch(old, /Você tem|interrompido/)
    assert.match(old, /pause_ack/)
    assert.doesNotMatch(old, /Guga/)
  })

  test('the instructions paragraph names the tools and says a pause is not an order to drop the work', () => {
    for (const tool of ['pause_ack', 'pause_done', 'pause_more']) assert.ok(INSTRUCTIONS.includes(tool))
    assert.match(INSTRUCTIONS, /aviso do tether/)
    assert.match(INSTRUCTIONS, /não é ordem de abandonar/)
  })
})

// ---- in the daemon ----------------------------------------------------------------------------

const FAKE_AGENT = String.raw`
const fs = require('node:fs')
process.stdout.write('READY\r\n')
if (process.stdin.setRawMode) process.stdin.setRawMode(true)
process.stdin.on('data', (d) => fs.appendFileSync(process.env.ECHO_LOG, d.toString()))
fs.writeFileSync(process.env.ECHO_LOG + '.ready', '')
setInterval(() => {}, 60000)
`

const homes: string[] = []
const daemons: Daemon[] = []
const doors: DoorHost[] = []
const owns: DisposableStore[] = []
// The fake is `node <script>`: the door's channel flag would be read by node, so the channel stays off for these tests.
const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
const savedChannels = contribution.channels
before(() => { contribution.channels = () => [] })
after(async () => {
  for (const o of owns) o.dispose()
  for (const d of daemons) await d.close()
  for (const d of doors) await d.mcp.close()
  for (const h of homes) await removeHome(h)
  contribution.channels = savedChannels
})

const echoLog = (home: string, slotId: string): string => join(home, `echo-${slotId}.log`)

function fakeOf(home: string): AgentAdapter {
  return {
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
  }
}

type Deliver = (ext: string, slotId: string, msg: DeliveryMessage, paths: unknown, until: unknown) => Promise<DeliveryReceipt>

interface Booted { home: string; daemon: Daemon; rec: Recorder; door: DoorHost; events: PauseBatch[]; logs: string[] }

/** A daemon with a real door and the pause extension active on it; `deliver` stands in for the door's delivery. */
async function boot(deliver: Deliver): Promise<Booted> {
  const home = tempHome()
  homes.push(home)
  mkdirSync(join(home, 'work'))
  writeFileSync(join(home, 'fake-agent.cjs'), FAKE_AGENT)
  const logs: string[] = []
  const door = new DoorHost({ log: (m) => logs.push(m) })
  doors.push(door)
  ;(door.delivery as unknown as { deliver: Deliver }).deliver = deliver
  const own = new DisposableStore()
  owns.push(own)
  const api = { ...door.apiFor('pause', own), id: 'pause', home, io: fsIo, log: (m: string) => logs.push(`[pause] ${m}`) } as unknown as TetherDaemon
  for (const d of activate(api)) own.add(d)
  const daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fakeOf(home) }, channelOf: () => undefined, door, log: (m) => logs.push(m) })
  daemons.push(daemon)
  const rec = await Recorder.connect(daemon.pipe)
  const events: PauseBatch[] = []
  rec.client.on('pause', (b) => events.push(structuredClone(b)))
  return { home, daemon, rec, door, events, logs }
}

/** A running fake agent, mid-turn (the attention file says a turn started). */
async function agent(b: Booted, name: string): Promise<string> {
  const id = (await b.rec.client.request({ t: 'create', kind: 'claude', cwd: join(b.home, 'work'), name, start: true })).slot!.slotId
  await waitUntil(() => existsSync(echoLog(b.home, id) + '.ready'), 30_000, `${name} listening on stdin`)
  writeFileSync(slotAttentionPath(b.home, id), JSON.stringify({ ts: new Date().toISOString(), kind: 'start' }))
  await waitUntil(() => b.daemon.slots().find((s) => s.slotId === id)?.turn === 'busy', 10_000, `${name} busy`)
  return id
}

const entryOf = (b: Booted, slotId: string) => b.events.at(-1)?.entries.find((e) => e.slotId === slotId)

async function call(b: Booted, slotId: string, name: 'ack' | 'done' | 'more', args: Record<string, unknown>): Promise<VerbResult> {
  const verb = b.door.verbs.find('pause', name)
  assert.ok(verb, `verb pause ${name}`)
  const state = b.daemon.slots().find((s) => s.slotId === slotId)!
  return b.door.verbs.run(verb, { slotId, state, via: 'mcp', proven: true }, args)
}

describe('pause on the door, in the daemon', () => {
  test('the verbs are MCP tools and answer the CLI, registered under the pause namespace; none takes a target', async () => {
    const door = new DoorHost({ log: () => {} })
    const own = new DisposableStore()
    try {
      for (const d of activate({ ...door.apiFor('pause', own), id: 'pause', home: tempHome(), io: fsIo, log: () => {} } as unknown as TetherDaemon)) own.add(d)
      assert.deepEqual(door.verbs.list('mcp').map((v) => `${v.verb.ns}_${v.verb.name}`), ['pause_ack', 'pause_done', 'pause_more'])
      assert.deepEqual(door.verbs.list('cli').map((v) => v.verb.name), ['ack', 'done', 'more'])
      assert.deepEqual(door.verbs.list().map((v) => Object.keys(v.verb.input.properties as object)), [['text'], ['text'], ['minutes', 'text']])
      // An unproven caller is refused before anything else, and a proven one with no daemon behind the door is an error.
      const run = (proven: boolean) => door.verbs.run(door.verbs.find('pause', 'done')!, { slotId: 's1', state: {} as never, via: 'cli', proven }, {})
      assert.match((await run(false)).text, /própria guia/)
      assert.match((await run(true)).text, /nota/)
      assert.ok(door.verbs.instructionParagraphs().some((p) => p.ext === 'pause' && p.texts.includes(INSTRUCTIONS)))
    } finally {
      own.dispose()
    }
  })

  test('pause-start tells each live entry inside until its deadline, the entry goes delivered; each verb acts on the caller only; more grants once, capped, and pushes the interrupt back', async () => {
    const calls: { slotId: string; msg: DeliveryMessage; paths: unknown; until: unknown }[] = []
    const b = await boot(async (_ext, slotId, msg, paths, until) => {
      calls.push({ slotId, msg, paths, until })
      return { id: `m_${calls.length}`, slotId, state: 'inside', at: new Date().toISOString() }
    })
    const a = await agent(b, 'a')
    const c = await agent(b, 'c')
    const d = await agent(b, 'd')

    // No pause: every verb is an error and writes nothing.
    const none = await call(b, a, 'ack', { text: 'x' })
    assert.equal(none.isError, true)
    assert.match(none.text, /Não há pausa em andamento/)
    assert.equal(existsSync(slotPauseReportPath(b.home, a)), false)

    const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [a, c], deadlineMs: 4_000 })).pause!
    await waitUntil(() => calls.length === 2, 5_000, 'one notice per live entry')
    for (const id of [a, c]) {
      const sent = calls.find((x) => x.slotId === id)!
      const entry = batch.entries.find((e) => e.slotId === id)!
      assert.deepEqual(sent.paths, ['inside'], 'inside only')
      assert.equal(sent.until, entry.deadlineAt, 'dropped at the deadline')
      assert.equal(sent.msg.kind, 'notice')
      assert.equal(sent.msg.from.role, 'system')
      assert.equal(sent.msg.body, JSON.parse(readFileSync(slotPauseRequestPath(b.home, id), 'utf8')).text, 'the same text as the request file')
      assert.match(sent.msg.body, /Você tem 1 minuto/)
    }
    await waitUntil(() => entryOf(b, a)?.state === 'delivered' && entryOf(b, c)?.state === 'delivered', 5_000, 'both delivered')

    // A repeated notice of the same entry (any pipe client may send the request) delivers nothing more.
    const again = await b.rec.client.request({ t: 'ext-request', ext: 'pause', name: 'notice', args: { slotId: a, batchId: batch.id } })
    assert.deepEqual(again.result, { state: 'refused', reason: 'no-live-entry' }, 'a is delivered by now: no second notice')
    assert.equal(calls.length, 2)

    // Out of the batch: an error, nothing written.
    const outside = await call(b, d, 'done', { text: 'nota' })
    assert.equal(outside.isError, true)
    assert.match(outside.text, /não está nesta pausa/)
    assert.equal(existsSync(slotPauseReportPath(b.home, d)), false)

    // ack: only a moves.
    const ack = await call(b, a, 'ack', { text: 'terminando o passo 2' })
    assert.equal(ack.isError, undefined)
    assert.match(ack.text, /Anotado/)
    await waitUntil(() => entryOf(b, a)?.state === 'preparing', 5_000, 'a preparing')
    assert.equal(entryOf(b, a)?.phrase, 'terminando o passo 2')
    assert.equal(entryOf(b, c)?.state, 'delivered', 'c untouched')
    assert.equal(await call(b, a, 'ack', { text: '' }).then((r) => r.isError), true, 'ack needs text')

    // more: capped at 10, once; the deadline moves.
    const deadline0 = Date.parse(batch.entries.find((e) => e.slotId === a)!.deadlineAt!)
    const more = await call(b, a, 'more', { minutes: 30, text: 'falta gravar o arquivo' })
    assert.equal(more.isError, undefined)
    assert.equal((more.data as { granted: number }).granted, 10)
    const deadline1 = (more.data as { deadlineAt: string }).deadlineAt
    assert.equal(Date.parse(deadline1), deadline0 + 10 * 60_000)
    assert.ok(more.text.includes(clockOf(deadline1)), more.text)
    const twice = await call(b, a, 'more', { minutes: 5, text: 'de novo' })
    assert.match(twice.text, /já foi usada/)
    assert.equal((twice.data as { granted: number }).granted, 0)
    await waitUntil(() => entryOf(b, a)?.deadlineAt === deadline1, 5_000, 'the core folded the more')
    assert.equal(entryOf(b, a)?.more?.minutes, 10)
    assert.equal(twice.isError, true, 'nothing granted: not a success')
    const lines = readFileSync(slotPauseReportPath(b.home, a), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.deepEqual(lines.map((l) => l.kind), ['delivered'], 'the answers are not written to the report file')
    assert.equal(await call(b, a, 'more', { minutes: 'dez', text: 'x' }).then((r) => r.isError), true, 'minutes must be a number')

    // Past the first deadline: c is interrupted, a (with more) is still live.
    await waitUntil(() => entryOf(b, c)?.state === 'stopped-silent', 10_000, 'c interrupted at its deadline')
    assert.equal(entryOf(b, a)?.state, 'preparing', 'a got more time')

    // done: a stops with its note; then its part is over.
    const done = await call(b, a, 'done', { text: 'continuar do passo 3' })
    assert.match(done.text, /nota de parada registrada/)
    assert.doesNotMatch(done.text, /retoma você com/, 'the resume sends no note')
    await waitUntil(() => entryOf(b, a)?.state === 'stopped', 5_000, 'a stopped')
    assert.equal(entryOf(b, a)?.note, 'continuar do passo 3')
    const late = await call(b, a, 'ack', { text: 'x' })
    assert.equal(late.isError, true)
    assert.match(late.text, /já terminou/)
  })

  test('a delivery that fails does not fail pause-start: the entry keeps listening with its request file, and the log says why', async () => {
    const b = await boot(async () => { throw new Error('sem caminho') })
    const a = await agent(b, 'a')
    const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [a] })).pause!
    assert.equal(batch.entries[0]!.state, 'listening')
    assert.ok(existsSync(slotPauseRequestPath(b.home, a)))
    await waitUntil(() => b.logs.some((l) => l.includes(`notice to ${a} not delivered: sem caminho`)), 5_000, 'the failure logged')
    await sleep(300)
    assert.equal((await b.rec.client.request({ t: 'pause-get' })).pause!.entries[0]!.state, 'listening')
    // The entry was noticed once: a second request for it (any pipe client may send one) is refused.
    const again = await b.rec.client.request({ t: 'ext-request', ext: 'pause', name: 'notice', args: { slotId: a, batchId: batch.id } })
    assert.deepEqual(again.result, { state: 'refused', reason: 'already-noticed' })
    const bogus = await b.rec.client.request({ t: 'ext-request', ext: 'pause', name: 'notice', args: { slotId: a, batchId: 'other' } })
    assert.deepEqual(bogus.result, { state: 'refused', reason: 'no-live-entry' })
  })
})
