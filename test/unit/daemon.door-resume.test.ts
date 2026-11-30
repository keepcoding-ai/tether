// The pause's resume and the agent door's terminal path (retouch D6b): the resume types nothing, whatever the engine, and a
// delivery to the same slot waits for it to end. A real tetherd on a test home and test pipe; the fake agent
// logs every stdin chunk with the time it got it. No real agent; the user's home, pipe and tetherd are never touched.
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { slotAttentionPath, slotPauseReportPath } from '../../src/core/paths.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { DeliveryMessage, DeliveryReceipt, DoorDelivery, DoorSlots } from '../../src/daemon/door/types.ts'
import { USER_QUIET_MS } from '../../src/daemon/door/user-presence.ts'
import type { PauseBatch } from '../../src/daemon/pause.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const FAKE_AGENT = String.raw`
const fs = require('node:fs')
process.stdout.write('READY\r\n')
if (process.stdin.setRawMode) process.stdin.setRawMode(true)
process.stdin.on('data', (d) => fs.appendFileSync(process.env.ECHO_LOG, JSON.stringify({ t: Date.now(), d: d.toString() }) + '\n'))
setInterval(() => {}, 60000)
`

interface Chunk { t: number; d: string }
const readLines = <T>(file: string): T[] => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as T) : [])
const msg = (body: string): DeliveryMessage => ({ kind: 'message', room: 'kai', from: { name: 'Atrium', id: 'a1b2c3', role: 'member' }, body })

describe('pause resume through the agent door (D6b)', () => {
  let home: string
  let daemon: Daemon
  let rec: Recorder
  let door: DoorHost
  let own: DisposableStore
  let slots: DoorSlots
  let delivery: DoorDelivery
  const receipts: DeliveryReceipt[] = []
  const events: PauseBatch[] = []

  /** What the daemon wrote for the agent, told to the door at each write, with the time of the write (not of its arrival). */
  const writes: { slotId: string; t: number; d: string }[] = []

  const echoLog = (slotId: string): string => join(home, `echo-${slotId}.log`)
  const chunks = (slotId: string): Chunk[] => readLines<Chunk>(echoLog(slotId))
  /**
   * What the agent read after `mark`, as one stream cut at each Enter. The terminal may join or split writes on the way (a
   * slow reader gets the text and the Enter in one read), so the order is checked on the stream, never on the chunks.
   */
  const lines = (slotId: string, mark: number): string[] => chunks(slotId).slice(mark).map((c) => c.d).join('').split('\r')
  const fakeOf = (name: string): AgentAdapter => ({
    name,
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = echoLog(input.slot.slotId)
      return { command: process.execPath, args: [join(home, 'fake-agent.cjs')], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async (b) => b.title,
  })

  // The fake is `node <script>`: the door's channel flag (it goes first in the plan once the delivery is on) would be read
  // by node. These tests are about the terminal path: the channel stays off, as for an agent without one.
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  before(() => { contribution.channels = () => [] })
  after(() => { contribution.channels = savedChannels })

  before(async () => {
    home = tempHome()
    writeFileSync(join(home, 'fake-agent.cjs'), FAKE_AGENT)
    door = new DoorHost({ log: () => {} })
    const input = door.input.bind(door)
    door.input = (slotId, data, origin, mark) => {
      if (origin === 'agent') writes.push({ slotId, t: Date.now(), d: data })
      input(slotId, data, origin, mark)
    }
    own = new DisposableStore()
    daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fakeOf('claude'), codex: fakeOf('codex') }, channelOf: () => undefined, door, log: () => {} })
    rec = await Recorder.connect(daemon.pipe)
    rec.client.on('pause', (b) => events.push(structuredClone(b)))
    const api = door.apiFor('probe', own)
    slots = api.slots
    delivery = api.delivery
    delivery.enable()
    delivery.onDidDeliver((r) => receipts.push(r))
  })
  after(async () => {
    await door.delivery.flush().catch(() => {})
    own.dispose()
    door.delivery.dispose()
    rec.close()
    await daemon.close()
    await door.mcp.close()
    await removeHome(home)
  })

  const running = async (kind: string, name: string): Promise<string> => {
    const id = (await slots.create({ kind, cwd: home, name })).slotId
    await waitUntil(() => slots.get(id)?.status === 'running' && slots.readScreen(id).data.includes('READY'), 30_000, `${name} running`)
    return id
  }
  /** The attention file says a turn started or ended, as the engine's hook would. */
  const turn = async (id: string, kind: 'start' | 'done'): Promise<void> => {
    writeFileSync(slotAttentionPath(home, id), JSON.stringify({ ts: new Date().toISOString(), kind }))
    // An idle slot carries no `turn` in its state: only busy is spelled out.
    await waitUntil(() => (slots.get(id)?.turn === 'busy') === (kind === 'start'), 10_000, `turn ${kind}`)
  }
  /** A batch over `id`, mid-turn, brought to `paused` (the agent said it stopped and its turn ended). */
  const paused = async (id: string): Promise<void> => {
    await turn(id, 'start')
    const batch = (await rec.client.request({ t: 'pause-start', slotIds: [id] })).pause!
    for (const kind of ['delivered', 'done']) {
      appendFileSync(slotPauseReportPath(home, id), JSON.stringify({ ts: new Date().toISOString(), batchId: batch.id, kind, ...(kind === 'done' ? { text: 'nota' } : {}) }) + '\n')
    }
    await waitUntil(() => events.at(-1)?.state === 'paused', 10_000, 'batch paused')
    await turn(id, 'done')
  }
  const resumed = (): Promise<void> => waitUntil(() => events.at(-1)?.state === 'closed', 10_000, 'batch closed')

  test('a delivery to the same held slot during the resume waits for it, and is the only thing typed', async () => {
    // Stands in for the pause extension: the notice goes inside; the turn is reported below, when the test says so.
    const noticed: string[] = []
    const handler = door.apiFor('pause', own).requests.handle<{ slotId: string }>('resume-notice', (args) => {
      noticed.push(args!.slotId)
      const at = new Date().toISOString()
      return { state: 'inside', from: at, at }
    })
    const id = await running('claude', 'pausa')
    await slots.setHeld(id, { ext: 'probe', by: 'owner-slot' })
    await paused(id)
    const mark = chunks(id).length
    const sent = writes.length
    await rec.client.request({ t: 'pause-resume' })
    await waitUntil(() => noticed.length === 1, 5_000, 'noticed')
    const r = await delivery.deliver(id, msg('no meio'))
    assert.equal(r.state, 'queued', 'the resume holds the slot until a turn is reported')
    await sleep(1_000)
    assert.deepEqual([chunks(id).length, writes.length], [mark, sent], 'nothing typed while it waits')
    await turn(id, 'start')
    await resumed()
    assert.equal(receipts.find((x) => x.id === r.id), undefined, 'the terminal path still waits for the turn to end')
    await turn(id, 'done')
    await waitUntil(() => receipts.find((x) => x.id === r.id)?.state === 'typed', USER_QUIET_MS + 10_000, 'typed after the turn')
    await waitUntil(() => lines(id, mark).length >= 2, 5_000, 'the delivery Enter')
    assert.match(lines(id, mark)[0]!, /no meio/, 'the delivery first')
    assert.equal(lines(id, mark)[1], '', 'and alone')
    handler.dispose()
    await slots.forget(id)
  })

  test('an engine with no way in (codex, no notice) is left for the person: skipped, with not one write', async () => {
    const id = await running('codex', 'codex')
    await paused(id)
    const mark = chunks(id).length
    const sent = writes.length
    await rec.client.request({ t: 'pause-resume' })
    const entry = () => events.at(-1)?.entries.find((e) => e.slotId === id)
    await waitUntil(() => entry()?.state === 'resume-skipped', 10_000, 'skipped')
    assert.equal(entry()!.skipReason, 'Retome na própria guia')
    assert.equal(entry()!.note, 'nota', 'the note stays')
    await sleep(1_000)
    assert.deepEqual([chunks(id).length, writes.length], [mark, sent], 'neither the text nor the Enter')
    await slots.forget(id)
  })
})
