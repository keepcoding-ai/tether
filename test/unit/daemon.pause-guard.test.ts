// The polite pause's guard and answers in the daemon: a stopped agent that goes back to work on its own is interrupted
// again (up to a cap), or taken as resumed by hand when the person is typing there; the person's answer to `more` is
// recorded and a denial makes the entry due at once; the resume of an asleep slot marks the entry as waking. A real
// tetherd on a test home and test pipe, with a fake agent that logs every stdin chunk; no real agent, and the user's
// home, pipe and tetherd are never touched.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { slotAttentionPath, slotsDir } from '../../src/core/paths.ts'
import { DaemonError } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { PauseBatch, PauseEntry } from '../../src/daemon/pause.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'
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
const escs = (home: string, slotId: string): number => chunks(home, slotId).filter((c) => c.d.includes('\x1b')).length

describe('pause guard, extra-time answer and waking in the daemon', () => {
  // The fake is `node <script>`: the door's channel flag would be read by node, so the channel stays off for these tests.
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  before(() => { contribution.channels = () => [] })
  after(async () => {
    for (const b of booted) {
      await b.door.delivery.flush().catch(() => {})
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

  async function boot(): Promise<Booted> {
    const home = tempHome()
    homes.push(home)
    writeFileSync(join(home, 'fake-agent.cjs'), FAKE_AGENT)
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

  const now = (b: Booted, id: string) => b.daemon.slots().find((s) => s.slotId === id)
  const last = (b: Booted, id: string): PauseEntry | undefined => entryOf(b.events.at(-1), id)

  async function agent(b: Booted, name: string, busy = false): Promise<string> {
    const id = (await b.rec.client.request({ t: 'create', kind: 'claude', cwd: b.home, name, start: true })).slot!.slotId
    await waitUntil(() => existsSync(echoLog(b.home, id) + '.ready'), 30_000, `${name} listening on stdin`)
    await waitUntil(() => now(b, id)?.status === 'running', 10_000, `${name} running`)
    if (busy) { turn(b, id, 'start'); await waitUntil(() => now(b, id)?.turn === 'busy', 10_000, 'busy') }
    return id
  }

  /** A hook report of the slot's turn; each one a few ms after the last, so none is taken as older. */
  function turn(b: Booted, id: string, kind: 'start' | 'done'): void {
    writeFileSync(slotAttentionPath(b.home, id), JSON.stringify({ ts: new Date().toISOString(), kind }))
  }

  /** An idle agent from a list enters the batch already stopped. */
  async function stoppedAgent(b: Booted, name: string): Promise<string> {
    const id = await agent(b, name)
    const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [id] })).pause!
    assert.equal(entryOf(batch, id)!.state, 'stopped')
    return id
  }

  test('a stopped agent that starts a turn on its own is interrupted again and counted', async () => {
    const b = await boot()
    const id = await stoppedAgent(b, 'volta')
    const before = escs(b.home, id)
    turn(b, id, 'start')
    await waitUntil(() => last(b, id)?.rewoken === 1, 10_000, 'counted on the entry')
    await waitUntil(() => escs(b.home, id) > before, 5_000, 'Esc reached the agent')
    assert.notEqual(now(b, id)?.turn, 'busy', 'the turn is closed again')
    assert.equal(last(b, id)!.state, 'stopped', 'the entry stays stopped')
  })

  test('a background result waking the stopped agent is interrupted', async () => {
    const b = await boot()
    const id = await agent(b, 'fundo')
    const marker = join(slotsDir(b.home), `${id}.bg.sub1`)
    writeFileSync(marker, '')
    await waitUntil(() => (now(b, id)?.background ?? 0) > 0, 10_000, 'background agent seen')
    const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [id] })).pause!
    await answerPause(b.daemon, { slotId: id, batchId: batch.id, kind: 'done', text: 'parei esperando o subagente' })
    await waitUntil(() => last(b, id)?.state === 'stopped', 5_000, 'stopped')
    rmSync(marker)
    await waitUntil(() => last(b, id)?.rewoken === 1, 10_000, 'the waking agent is interrupted')
    await waitUntil(() => now(b, id)?.turn !== 'busy', 5_000, 'turn closed')
  })

  test('the person typing there puts it to work: no interrupt, the entry turns resumed and the batch closes', async () => {
    const b = await boot()
    const id = await stoppedAgent(b, 'mao')
    const before = escs(b.home, id)
    b.rec.client.input(id, 'x')
    b.rec.client.input(id, '\x7f')
    turn(b, id, 'start')
    await waitUntil(() => last(b, id)?.state === 'resumed', 10_000, 'resumed by hand')
    assert.equal(b.events.at(-1)!.state, 'closed')
    assert.equal(last(b, id)!.rewoken, undefined)
    assert.equal(escs(b.home, id), before, 'no Esc')
    assert.equal(now(b, id)?.turn, 'busy')
  })

  test('the guard stops interrupting past the cap', async () => {
    const b = await boot()
    const id = await stoppedAgent(b, 'teimoso')
    for (let i = 1; i <= 5; i++) {
      await sleep(20)
      turn(b, id, 'start')
      await waitUntil(() => last(b, id)?.rewoken === i, 10_000, `interrupt ${i}`)
      await waitUntil(() => now(b, id)?.turn !== 'busy', 5_000, `idle after ${i}`)
    }
    const before = escs(b.home, id)
    await sleep(20)
    turn(b, id, 'start')
    await waitUntil(() => now(b, id)?.turn === 'busy', 10_000, 'busy past the cap')
    await sleep(500)
    assert.equal(now(b, id)?.turn, 'busy', 'left running')
    assert.equal((await b.rec.client.request({ t: 'pause-get' })).pause!.entries[0]!.rewoken, 5)
    assert.equal(escs(b.home, id), before, 'no sixth Esc')
  })

  test('accepting the extra time only records it; denying it interrupts at once', async () => {
    const b = await boot()
    const yes = await agent(b, 'sim', true)
    const no = await agent(b, 'nao', true)
    const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [yes, no], deadlineMs: 600_000 })).pause!
    await assert.rejects(b.rec.client.request({ t: 'pause-more-answer', slotId: yes, accept: true }), isErr('bad-request'), 'no more asked yet')
    await assert.rejects(b.rec.client.request({ t: 'pause-more-answer', slotId: 'nope', accept: true }), isErr('bad-request'))
    for (const id of [yes, no]) await answerPause(b.daemon, { slotId: id, batchId: batch.id, kind: 'more', minutes: 5, text: 'preciso fechar' })
    await waitUntil(() => last(b, yes)?.more !== undefined && last(b, no)?.more !== undefined, 5_000, 'more folded')
    const extended = last(b, yes)!.deadlineAt

    const accepted = (await b.rec.client.request({ t: 'pause-more-answer', slotId: yes, accept: true })).pause!
    assert.equal(entryOf(accepted, yes)!.more!.answer, 'accepted')
    assert.equal(entryOf(accepted, yes)!.deadlineAt, extended, 'the deadline stays')
    assert.equal(entryOf(accepted, yes)!.state, 'preparing')

    await b.rec.client.request({ t: 'pause-more-answer', slotId: no, accept: false })
    await waitUntil(() => last(b, no)?.state === 'stopped-silent', 10_000, 'interrupted after the denial')
    assert.equal(last(b, no)!.more!.answer, 'denied')
    assert.ok(last(b, no)!.interruptedAt)
    assert.equal(last(b, yes)!.state, 'preparing', 'the accepted one goes on')

    await b.rec.client.request({ t: 'pause-cancel' })
    await assert.rejects(b.rec.client.request({ t: 'pause-more-answer', slotId: no, accept: true }), isErr('no-pause'))
  })

  test('the resume of a released slot marks the entry as waking until it is resumed', async () => {
    const b = await boot()
    // Stands in for the pause extension: the notice goes inside and the woken agent reports a turn after it.
    b.door.apiFor('pause', b.own).requests.handle<{ slotId: string }>('resume-notice', (args) => {
      setTimeout(() => turn(b, args!.slotId, 'start'), 30)
      const at = new Date().toISOString()
      return { state: 'inside', from: at, at }
    })
    const id = await agent(b, 'dorme', true)
    // Idle with the proof of it: only a confirmed stop is released.
    reportTurn(b.home, id, 'done', { background: NOTHING })
    await waitUntil(() => now(b, id)?.turn !== 'busy', 10_000, 'idle')
    await b.rec.client.request({ t: 'pause-start', slotIds: [id], release: true })
    await waitUntil(() => now(b, id)?.want === 'asleep' && now(b, id)?.status !== 'running', 10_000, 'slot hibernated')
    await b.rec.client.request({ t: 'pause-resume' })
    await waitUntil(() => last(b, id)?.state === 'resumed', 15_000, 'resumed')
    const waking = b.events.find((e) => entryOf(e, id)?.wakingAt !== undefined)
    assert.ok(waking, 'an event showed the entry waking')
    assert.equal(entryOf(waking, id)!.state, 'stopped')
    assert.equal(last(b, id)!.wakingAt, undefined, 'gone once resumed')
  })
})
