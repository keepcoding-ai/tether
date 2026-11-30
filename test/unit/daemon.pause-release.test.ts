// "Pause and release" and its resume: an entry asked with `release` hibernates its slot once it stops (done, a turn's end,
// the deadline's interrupt, the end of its background agents, or born idle from the list), after the note is on the entry;
// never while the person types there, never without `release`. The resume wakes the asleep slot, waits for the agent to be
// ready and tells it before anything queued for the slot (nothing typed); an agent not ready in time is skipped with the reason. An
// agent that delegated and is stopped is resumed. A real tetherd on a test home and test pipe, fake agents that log every
// stdin chunk; no real agent, and the user's home, pipe and tetherd are never touched.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { slotAttentionPath, slotsDir } from '../../src/core/paths.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { DeliveryMessage, DeliveryReceipt } from '../../src/daemon/door/types.ts'
import { USER_QUIET_MS } from '../../src/daemon/door/user-presence.ts'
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
const echoLog = (home: string, slotId: string): string => join(home, `echo-${slotId}.log`)
const chunks = (home: string, slotId: string): Chunk[] =>
  existsSync(echoLog(home, slotId)) ? readFileSync(echoLog(home, slotId), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Chunk) : []
const entryOf = (b: PauseBatch | undefined, slotId: string): PauseEntry | undefined => b?.entries.find((e) => e.slotId === slotId)
const msg = (body: string): DeliveryMessage => ({ kind: 'message', room: 'kai', from: { name: 'Atrium', id: 'a1b2c3', role: 'member' }, body })

describe('pause release and the resume of a released slot', () => {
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

  async function boot(opts: { pauseResumeReadyMs?: number } = {}): Promise<Booted> {
    const home = tempHome()
    homes.push(home)
    writeFileSync(join(home, 'fake-agent.cjs'), FAKE_AGENT)
    const door = new DoorHost({ log: () => {} })
    const own = new DisposableStore()
    const daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fakeOf(home) }, channelOf: () => undefined, door, log: () => {}, ...opts })
    const rec = await Recorder.connect(daemon.pipe)
    const events: PauseBatch[] = []
    rec.client.on('pause', (b) => events.push(structuredClone(b)))
    const b = { home, daemon, rec, door, own, events }
    booted.push(b)
    return b
  }

  /** The slot as the daemon has it now. */
  const now = (b: Booted, id: string) => b.daemon.slots().find((s) => s.slotId === id)
  /** The entry as the daemon has it now (not the last broadcast). */
  const entryNow = async (b: Booted, id: string): Promise<PauseEntry | undefined> => entryOf((await b.rec.client.request({ t: 'pause-get' })).pause ?? undefined, id)

  async function agent(b: Booted, name: string, busy = true): Promise<string> {
    const id = (await b.rec.client.request({ t: 'create', kind: 'claude', cwd: b.home, name, start: true })).slot!.slotId
    await waitUntil(() => existsSync(echoLog(b.home, id) + '.ready'), 30_000, `${name} listening on stdin`)
    await waitUntil(() => now(b, id)?.status === 'running', 10_000, `${name} running`)
    if (busy) await turn(b, id, 'start')
    return id
  }

  async function turn(b: Booted, id: string, kind: 'start' | 'done'): Promise<void> {
    writeFileSync(slotAttentionPath(b.home, id), JSON.stringify({ ts: new Date().toISOString(), kind }))
    if (kind === 'start') await waitUntil(() => now(b, id)?.turn === 'busy', 10_000, 'busy')
  }

  /** An idle agent whose last report proves it: only a confirmed stop is released. */
  async function provenIdle(b: Booted, name: string): Promise<string> {
    const id = await agent(b, name, false)
    reportTurn(b.home, id, 'done', { background: NOTHING })
    await waitUntil(() => now(b, id)?.attention === 'done', 10_000, 'the end was read')
    return id
  }

  /** Hibernated: the intent is asleep and the process is gone. */
  const asleep = (b: Booted, id: string): Promise<void> =>
    waitUntil(() => now(b, id)?.want === 'asleep' && now(b, id)?.pid === undefined && now(b, id)?.status !== 'running', 10_000, 'slot hibernated')

  const background = async (b: Booted, id: string): Promise<string> => {
    const marker = join(slotsDir(b.home), `${id}.bg.sub1`)
    writeFileSync(marker, '')
    await waitUntil(() => (now(b, id)?.background ?? 0) > 0, 10_000, 'background agent seen')
    return marker
  }

  /** Still awake and not released after a while (a release would have hibernated it by then). */
  async function staysAwake(b: Booted, id: string): Promise<void> {
    await sleep(1_500)
    assert.equal(now(b, id)?.status, 'running', 'still running')
    assert.notEqual(now(b, id)?.want, 'asleep')
    assert.equal((await entryNow(b, id))?.releasedAt, undefined, 'not released')
  }

  describe('release', () => {
    test('after done and the proven end of the turn the slot hibernates, with the note kept on the stopped entry', async () => {
      const b = await boot()
      const id = await agent(b, 'feito')
      const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [id], release: true })).pause!
      await answerPause(b.daemon, { slotId: id, batchId: batch.id, kind: 'done', text: 'nota guardada' })
      await staysAwake(b, id) // the note alone, mid-turn, ends nothing
      reportTurn(b.home, id, 'done', { background: NOTHING })
      await asleep(b, id)
      const e = (await entryNow(b, id))!
      assert.equal(e.state, 'stopped', 'the entry stays stopped')
      assert.equal(e.note, 'nota guardada', 'the note is kept')
      assert.ok(e.releasedAt, 'marked as released')
      assert.ok(Date.parse(e.releasedAt!) >= Date.parse(e.since), 'released after it stopped')
      const stoppedSave = b.events.findIndex((x) => entryOf(x, id)?.state === 'stopped')
      const releasedSave = b.events.findIndex((x) => entryOf(x, id)?.releasedAt !== undefined)
      assert.ok(stoppedSave >= 0 && releasedSave > stoppedSave, 'the batch with the note is saved before the release')
    })

    test('after a proven turn end without a note the slot hibernates', async () => {
      const b = await boot()
      const id = await agent(b, 'fim')
      await b.rec.client.request({ t: 'pause-start', slotIds: [id], release: true })
      reportTurn(b.home, id, 'done', { background: NOTHING })
      await asleep(b, id)
      const e = (await entryNow(b, id))!
      assert.equal(e.state, 'stopped-silent')
      assert.equal(e.note, undefined)
      assert.ok(e.releasedAt)
    })

    test('interrupted at the deadline the slot stays awake: the interrupt does not prove that it stopped', async () => {
      const b = await boot()
      b.door.apiFor('for-agents', b.own).requests.handle('last-answer', () => ({ text: 'última fala', at: new Date().toISOString(), source: 'test', stale: false }))
      const id = await agent(b, 'prazo')
      await background(b, id)
      await b.rec.client.request({ t: 'pause-start', slotIds: [id], deadlineMs: 300, release: true })
      await waitUntil(() => entryOf(b.events.at(-1), id)?.state === 'stopped-silent', 10_000, 'interrupted')
      await staysAwake(b, id)
      const e = (await entryNow(b, id))!
      assert.ok(e.interruptedAt, 'interrupted')
      assert.equal(e.unconfirmed, 'interrupted')
      assert.equal(e.note, undefined)
    })

    test('a done while background agents run waits for them and for the end reported after them, then hibernates', async () => {
      const b = await boot()
      const id = await agent(b, 'fundo')
      const marker = await background(b, id)
      const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [id], release: true })).pause!
      await answerPause(b.daemon, { slotId: id, batchId: batch.id, kind: 'done', text: 'nota com fundo' })
      await waitUntil(() => entryOf(b.events.at(-1), id)?.state === 'stopped', 5_000, 'stopped')
      reportTurn(b.home, id, 'done', { background: { tasks: 1, crons: 0 } })
      await staysAwake(b, id)
      rmSync(marker)
      await waitUntil(() => now(b, id)?.background === undefined, 10_000, 'background ended')
      await staysAwake(b, id)
      reportTurn(b.home, id, 'done', { background: NOTHING })
      await asleep(b, id)
      const e = (await entryNow(b, id))!
      assert.equal(e.note, 'nota com fundo')
      assert.ok(e.releasedAt)
    })

    test('an idle agent from the list with release hibernates at once, when its last report proves it is idle', async () => {
      const b = await boot()
      const id = await provenIdle(b, 'ocioso')
      const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [id], release: true })).pause!
      assert.equal(entryOf(batch, id)!.state, 'stopped', 'born stopped')
      await asleep(b, id)
      assert.ok((await entryNow(b, id))!.releasedAt)
    })

    test('without release the slot stays awake', async () => {
      const b = await boot()
      const id = await agent(b, 'acordado')
      const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [id] })).pause!
      await answerPause(b.daemon, { slotId: id, batchId: batch.id, kind: 'done', text: 'nota' })
      reportTurn(b.home, id, 'done', { background: NOTHING })
      await waitUntil(() => entryOf(b.events.at(-1), id)?.state === 'stopped' && entryOf(b.events.at(-1), id)?.unconfirmed === undefined, 5_000, 'stopped, confirmed')
      await staysAwake(b, id)
    })

    test('the person typing in the slot keeps it stopped and awake', async () => {
      const b = await boot()
      const id = await provenIdle(b, 'digitando')
      b.rec.client.input(id, 'x')
      b.rec.client.input(id, '\x7f')
      await waitUntil(() => b.door.userFree(id) === false, 5_000, 'the person is typing')
      const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [id], release: true })).pause!
      assert.deepEqual([entryOf(batch, id)!.state, entryOf(batch, id)!.unconfirmed], ['stopped', undefined], 'only the typing holds it')
      await staysAwake(b, id)
    })
  })

  describe('resume', () => {
    /** Stands in for the pause extension: the notice goes inside and the agent reports a turn after it. Who was noticed. */
    const startsOnNotice = (b: Booted): string[] => {
      const noticed: string[] = []
      b.door.apiFor('pause', b.own).requests.handle<{ slotId: string }>('resume-notice', (args) => {
        noticed.push(args!.slotId)
        setTimeout(() => { void turn(b, args!.slotId, 'start') }, 30)
        const at = new Date().toISOString()
        return { state: 'inside', from: at, at }
      })
      return noticed
    }

    test('a released slot is started, waited for, and noticed before what was queued for it, with nothing typed by the resume', async () => {
      const b = await boot()
      const noticed = startsOnNotice(b)
      const api = b.door.apiFor('probe', b.own)
      api.delivery.enable()
      const receipts: DeliveryReceipt[] = []
      api.delivery.onDidDeliver((r) => receipts.push(r))
      const id = await agent(b, 'retorna')
      await api.slots.setHeld(id, { ext: 'probe', by: 'owner-slot' })
      const firstPid = now(b, id)!.pid
      const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [id], release: true })).pause!
      await answerPause(b.daemon, { slotId: id, batchId: batch.id, kind: 'done', text: 'nota de volta' })
      reportTurn(b.home, id, 'done', { background: NOTHING })
      await asleep(b, id)

      const queued = await api.delivery.deliver(id, msg('esperou a nota'))
      assert.equal(queued.state, 'queued', 'the asleep slot is held: the delivery waits')
      await sleep(500)
      assert.equal(now(b, id)?.pid, undefined, 'the held delivery does not wake it')

      const mark = chunks(b.home, id).length
      await b.rec.client.request({ t: 'pause-resume' })
      await waitUntil(() => entryOf(b.events.at(-1), id)?.state === 'resumed', 15_000, 'resumed')
      const after = now(b, id)!
      assert.equal(after.status, 'running')
      assert.ok(after.pid !== undefined && after.pid !== firstPid, 'a new process')
      assert.notEqual(after.want, 'asleep', 'awake again')
      assert.deepEqual(noticed, [id], 'noticed once, before the queue')
      assert.equal(entryOf(b.events.at(-1), id)!.note, 'nota de volta', 'the note stays on the entry')
      await sleep(500)
      assert.deepEqual(chunks(b.home, id).slice(mark), [], 'the resume typed nothing')
      assert.equal(receipts.find((x) => x.id === queued.id), undefined, 'the terminal path still waits for the turn')
      await turn(b, id, 'done')
      await waitUntil(() => receipts.find((x) => x.id === queued.id)?.state === 'typed', USER_QUIET_MS + 15_000, 'the queued delivery typed')
      await waitUntil(() => chunks(b.home, id).slice(mark).map((c) => c.d).join('').includes('esperou a nota'), 5_000, 'it arrived')
      assert.doesNotMatch(chunks(b.home, id).slice(mark).map((c) => c.d).join(''), /nota de volta|Retomando/, 'only the queued delivery')
    })

    test('an agent not ready in time is skipped with the reason', async () => {
      const b = await boot({ pauseResumeReadyMs: 1_500 })
      const id = await provenIdle(b, 'demora')
      await b.rec.client.request({ t: 'pause-start', slotIds: [id], release: true })
      await asleep(b, id)
      // The woken agent never confirms its start within the wait (no start event, no ready fallback in time).
      ;(b.daemon as unknown as { readyFallbackMs: number }).readyFallbackMs = 60_000
      await b.rec.client.request({ t: 'pause-resume' })
      await waitUntil(() => entryOf(b.events.at(-1), id)?.state === 'resume-skipped', 15_000, 'skipped')
      assert.match(entryOf(b.events.at(-1), id)!.skipReason!, /não ficou pronto/)
      assert.notEqual(now(b, id)?.pid, undefined, 'the slot stays as it is (started)')
    })

    test('an agent that delegated and is stopped once its background agents ended is resumed', async () => {
      const b = await boot()
      const noticed = startsOnNotice(b)
      const id = await agent(b, 'delegou')
      const marker = await background(b, id)
      const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [id] })).pause!
      await answerPause(b.daemon, { slotId: id, batchId: batch.id, kind: 'done', text: 'nota de quem delegou' })
      await turn(b, id, 'done')
      await waitUntil(() => b.events.at(-1)?.state === 'paused', 5_000, 'paused')
      rmSync(marker)
      await waitUntil(() => now(b, id)?.background === undefined, 10_000, 'background ended')
      // The pause guard interrupts the agent if it wakes to work; the turn's state is not asserted here.
      await sleep(4_500) // the screen stays quiet: the agent did not wake to work
      const mark = chunks(b.home, id).length
      await b.rec.client.request({ t: 'pause-resume' })
      await waitUntil(() => ['resumed', 'resume-skipped'].includes(entryOf(b.events.at(-1), id)?.state ?? ''), 10_000, 'resume settled')
      const e = entryOf(b.events.at(-1), id)!
      assert.equal(e.state, 'resumed', `resumed, not skipped (${e.skipReason ?? ''})`)
      assert.deepEqual(noticed, [id])
      await sleep(300)
      assert.deepEqual(chunks(b.home, id).slice(mark), [], 'nothing typed')
    })
  })
})
