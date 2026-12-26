// A pane the app suspended to save resources (door/suspend.ts) in a real tetherd on a test home and test pipe: what comes from
// outside resumes it first and then acts, nothing lost. The fake agent is a `claude` slot whose process logs every stdin chunk;
// the app's half (the desk map marking the pane `suspended`) is sent as the app sends it. The user's home, pipe and tetherd are
// never touched. How each wait of `awake` ends is proven on the waker alone, with a port and a clock of the test.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { slotEventsPath } from '../../src/core/paths.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { SlotPort } from '../../src/daemon/door/port.ts'
import { SuspendWaker } from '../../src/daemon/door/suspend.ts'
import type { DeliveryMessage, DeliveryReceipt, DoorDelivery, DoorSlots } from '../../src/daemon/door/types.ts'
import type { DeskMap, SlotState } from '../../src/daemon/protocol.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { SLOW_WAIT_EVERY_MS, SLOW_WAIT_MS, type WaitClock } from '../../src/daemon/slow-wait.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const FAKE_AGENT = String.raw`
const fs = require('node:fs')
process.stdout.write('READY\r\n')
if (process.stdin.setRawMode) process.stdin.setRawMode(true)
process.stdin.on('data', (d) => fs.appendFileSync(process.env.ECHO_LOG, JSON.stringify(d.toString()) + '\n'))
setInterval(() => {}, 60000)
`

const readLines = (file: string): string[] => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string) : [])
const msg = (body: string): DeliveryMessage => ({ kind: 'message', room: 'kai', from: { name: 'Atrium', id: 'a1b2c3', role: 'owner' }, body })

describe('agent door: a suspended pane resumes for what comes from outside', () => {
  let home: string
  let daemon: Daemon
  let door: DoorHost
  let own: DisposableStore
  let slots: DoorSlots
  let delivery: DoorDelivery
  const receipts: DeliveryReceipt[] = []
  const logs: string[] = []
  /** While set, a plan never comes: the start stays in flight. */
  let holdPlans = false
  const echoLog = (slotId: string): string => join(home, `echo-${slotId}.log`)

  const fake: AgentAdapter = {
    name: 'claude',
    resumes: true,
    plan: (input): LaunchPlan | Promise<LaunchPlan> => {
      if (holdPlans) return new Promise<LaunchPlan>(() => { /* never */ })
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = echoLog(input.slot.slotId)
      return { command: process.execPath, args: [join(home, 'fake-agent.cjs')], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async (b) => b.title,
  }

  // The fake is `node <script>`: no channel flag for it (node would read it).
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  before(() => { contribution.channels = () => [] })
  after(() => { contribution.channels = savedChannels })

  before(async () => {
    home = tempHome()
    writeFileSync(join(home, 'fake-agent.cjs'), FAKE_AGENT)
    door = new DoorHost({ log: (m) => logs.push(m) })
    own = new DisposableStore()
    daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door, log: (m) => logs.push(m) })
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
    await daemon.close().catch(() => {})
    await door.mcp.close().catch(() => {})
    await removeHome(home)
  })

  /** The app's desk map: one desk with the slot's pane, marked as the app marks it. */
  const sendMap = async (slotId: string, mark: { suspended?: true; asleep?: true }): Promise<void> => {
    const map: DeskMap = { desks: [{ id: 'desk-1', name: 'Mesa', kind: 'queue', panes: [{ id: slotId, type: 'terminal', ...mark }] }], drawer: [] }
    await door.desks.handleMap({ t: 'desk-map', id: 1, map }, { client: 'app' })
  }
  const running = async (name: string): Promise<string> => {
    const id = (await slots.create({ kind: 'claude', cwd: home, name })).slotId
    await waitUntil(() => slots.get(id)?.status === 'running' && slots.readScreen(id).data.includes('READY'), 30_000, `${name} running`)
    // The agent reports its session (Claude's SessionStart): only such a pane can be suspended and resumed.
    const sessionId = randomUUID()
    appendFileSync(slotEventsPath(home, id), JSON.stringify({ v: 1, ts: new Date().toISOString(), slotId: id, agent: 'claude', kind: 'start', source: 'startup', sessionId, cwd: home, resume: { cwd: home, args: ['--resume', sessionId] } }) + '\n')
    await waitUntil(() => slots.get(id)?.canRestart === true, 10_000, `${name} reported its session`)
    return id
  }
  /** What the sweep does: the map says suspended first, then the process stops. */
  const suspend = async (id: string): Promise<void> => {
    await sendMap(id, { suspended: true })
    await slots.stop(id)
    await waitUntil(() => slots.get(id)?.status === 'exited', 15_000, 'stopped')
  }
  const receiptOf = (id: string): DeliveryReceipt | undefined => receipts.find((r) => r.id === id)

  test('the desk map keeps `suspended` and the door reads it', async () => {
    const id = (await slots.create({ kind: 'claude', cwd: home, start: false })).slotId
    await sendMap(id, { suspended: true })
    assert.equal(door.suspend.isSuspended(id), true)
    assert.equal(door.desks.map()?.desks[0]?.panes[0]?.suspended, true)
    await sendMap(id, {})
    assert.equal(door.suspend.isSuspended(id), false)
    await slots.forget(id)
  })

  test('a delivery to a suspended pane resumes it, waits, and then delivers: nothing is lost', async () => {
    const id = await running('entrega')
    await slots.setHeld(id, { ext: 'probe', by: 'owner-slot' })
    await suspend(id)
    const r = await delivery.deliver(id, msg('acorda e lê isto'))
    assert.equal(r.state, 'queued', 'the agent is not up yet: the message waits')
    await waitUntil(() => slots.get(id)?.status === 'running', 30_000, 'resumed by the delivery')
    await waitUntil(() => receiptOf(r.id)?.state === 'typed', 30_000, 'delivered once the agent is up')
    await waitUntil(() => readLines(echoLog(id)).join('').includes('acorda e lê isto'), 10_000, 'the text reached the resumed process')
    assert.ok(logs.some((l) => l.includes(`guia suspensa ${id} retomada (entrega)`)))
    await slots.forget(id)
  })

  test('an owner act (awake) resumes a suspended pane and waits until the agent is up; then the write lands', async () => {
    const id = await running('verbo')
    await suspend(id)
    assert.equal(slots.get(id)?.status, 'exited')
    const state = await slots.awake(id, 'agents type')
    assert.equal(state?.status, 'running', 'awake resolves only once the agent is up')
    await slots.write(id, 'depois de acordar')
    await waitUntil(() => readLines(echoLog(id)).join('').includes('depois de acordar'), 10_000, 'the write reached the resumed process')
    await slots.forget(id)
  })

  test('a resume asked while the suspension stop is under way waits for the exit, then starts', async () => {
    const id = await running('parando')
    await sendMap(id, { suspended: true })
    const stopping = slots.stop(id)
    const awake = slots.awake(id, 'agents send') // asked before the process is gone
    await stopping
    const state = await awake
    assert.equal(state?.status, 'running')
    await slots.forget(id)
  })

  test('an agent without a pane, suspended in its slot (want suspended), resumes for a delivery', async () => {
    const id = await running('sem-guia')
    await slots.setHeld(id, { ext: 'probe', by: 'owner-slot' })
    await sendMap(id, {}) // no desk marks it: only the slot's intent says suspended
    const rec = await Recorder.connect(daemon.pipe)
    try {
      assert.equal((await rec.client.request({ t: 'stop', slotId: id, why: 'suspend' })).slot!.want, 'suspended')
    } finally { rec.close() }
    await waitUntil(() => slots.get(id)?.status === 'exited', 15_000, 'stopped')
    assert.equal(door.suspend.isSuspended(id), true)
    const r = await delivery.deliver(id, msg('acorda sem guia'))
    await waitUntil(() => slots.get(id)?.status === 'running', 30_000, 'resumed by the delivery')
    await waitUntil(() => receiptOf(r.id)?.state === 'typed', 30_000, 'delivered once the agent is up')
    assert.equal(door.suspend.isSuspended(id), false, 'running again: want is run')
    await slots.forget(id)
  })

  test('a pane that is not suspended (stopped, or hibernated) is not resumed: the message waits as before', async () => {
    const id = await running('parada')
    await slots.setHeld(id, { ext: 'probe', by: 'owner-slot' })
    await sendMap(id, {})
    await slots.stop(id)
    await waitUntil(() => slots.get(id)?.status === 'exited', 15_000, 'stopped')
    const r = await delivery.deliver(id, msg('fica na fila'))
    assert.equal(r.state, 'queued')
    assert.equal((await slots.awake(id, 'agents send'))?.status, 'exited', 'awake of a plain stopped pane answers at once')
    await sendMap(id, { asleep: true })
    const r2 = await delivery.deliver(id, msg('hibernada também espera'))
    assert.equal(r2.state, 'queued')
    await sleep(800)
    assert.equal(slots.get(id)?.status, 'exited', 'a hibernated pane waits for an explicit wake')
    await slots.forget(id)
  })

  // The last one: this tetherd leaves here, as in a handoff (no slot is stopped, so no state is told).
  test('tetherd leaves with a resume in flight: whoever waits gets the slot as it is', async () => {
    const id = await running('de saída')
    await suspend(id)
    holdPlans = true
    const seen = follow(slots.awake(id, 'agents send'))
    await waitUntil(() => slots.get(id)?.status === 'starting', 15_000, 'the start holds its seat')
    assert.equal(seen.over, false)
    await daemon.abandon()
    assert.equal(seen.over, true)
    assert.equal(seen.state?.status, 'starting')
  })
})

/** The waker over one slot the test moves by hand: what the server would say, when the test says it. */
function rig(first: Partial<SlotState> = {}) {
  const id = 'slot-1'
  const logs: string[] = []
  const w = { alive: false, marked: true, starts: 0 }
  let slot: SlotState | undefined = { slotId: id, kind: 'claude', cwd: 'C:/x', status: 'exited', want: 'suspended', ...first } as SlotState
  let answer: { resolve(): void; reject(e: Error): void } | undefined
  let time = 0
  let timers: { at: number; fn: () => void }[] = []
  const clock: WaitClock = {
    now: () => time,
    after: (ms, fn) => { const t = { at: time + ms, fn }; timers.push(t); return () => { timers = timers.filter((x) => x !== t) } },
  }
  const port = {
    stateOf: () => slot,
    isAlive: () => w.alive,
    start: () => { w.starts++; return new Promise<SlotState>((resolve, reject) => { answer = { resolve: () => resolve(slot!), reject } }) },
  } as unknown as SlotPort
  const waker = new SuspendWaker({ port: () => port, panes: () => ({ isSuspended: () => w.marked }), log: (m) => logs.push(m), clock })
  return {
    id, w, logs, waker,
    /** The slot changes and the server broadcasts it. */
    to(next: Partial<SlotState>, alive = w.alive): void { slot = { ...slot!, ...next }; w.alive = alive; waker.stateChanged(slot) },
    /** The slot changes with no broadcast. */
    quietly(next: Partial<SlotState>, alive = w.alive): void { slot = { ...slot!, ...next }; w.alive = alive },
    async started(): Promise<void> { answer!.resolve(); await turn() },
    async refused(message: string): Promise<void> { answer!.reject(new Error(message)); await turn() },
    advance(ms: number): void {
      const end = time + ms
      for (;;) {
        const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0]
        if (!next) break
        timers = timers.filter((t) => t !== next)
        time = next.at
        next.fn()
      }
      time = end
    },
    timers: () => timers.length,
  }
}
const turn = (): Promise<void> => new Promise((r) => setImmediate(r))
/** Follows a wait: `over` says whether it ended, `state` with what. */
function follow(wait: Promise<SlotState | undefined>): { over: boolean; state?: SlotState } {
  const seen: { over: boolean; state?: SlotState } = { over: false }
  void wait.then((s) => { seen.over = true; if (s) seen.state = s })
  return seen
}

describe('SuspendWaker.awake waits for a fact, never for a deadline', () => {
  /** A resumed slot whose process is up and whose agent is still booting. */
  const booting = async () => {
    const r = rig()
    const seen = follow(r.waker.awake(r.id, 'agents send'))
    assert.equal(r.w.starts, 1)
    r.to({ status: 'starting', want: 'run' }, true)
    await r.started()
    assert.equal(seen.over, false, 'starting: still waited for')
    return { ...r, seen }
  }

  test('a start slower than two minutes is still waited for, told in the log, and ends when the agent is up', async () => {
    const r = await booting()
    const second = follow(r.waker.awake(r.id, 'agents type'))
    assert.equal(r.timers(), 1, 'one watch per slot, however many wait')
    r.advance(SLOW_WAIT_MS)
    assert.ok(r.logs.includes('door: slot slot-1 (agents send) is still waited for after 30 s'), r.logs.join('\n'))
    r.advance(2 * SLOW_WAIT_EVERY_MS)
    await turn()
    assert.equal(r.seen.over, false, 'ten minutes later: still waited for')
    r.to({ status: 'running' })
    await turn()
    assert.equal(r.seen.state?.status, 'running')
    assert.equal(second.state?.status, 'running')
    assert.equal(r.timers(), 0, 'the watch ends with the wait')
    assert.equal(r.logs.filter((l) => l.includes('is no longer waited for')).length, 1)
  })

  test('the agent leaves while booting: its state, and no second start, even with two callers', async () => {
    const r = await booting()
    const second = follow(r.waker.awake(r.id, 'agents type'))
    r.to({ status: 'exited' }, false)
    await turn()
    assert.equal(r.seen.state?.status, 'exited')
    assert.equal(second.state?.status, 'exited')
    assert.equal(r.w.starts, 1)
  })

  test('someone hibernates it while it boots: the wait outlives the stop and ends with the exit', async () => {
    const r = await booting()
    r.w.marked = false
    r.to({ want: 'asleep', stopping: true })
    await turn()
    assert.equal(r.seen.over, false, 'the process is still there')
    r.to({ status: 'exited', stopping: undefined }, false)
    await turn()
    assert.equal(r.seen.state?.want, 'asleep')
    assert.equal(r.w.starts, 1)
  })

  test('a queued start is waited for; taken out of the queue, it ends', async () => {
    const r = rig()
    const seen = follow(r.waker.awake(r.id, 'agents send'))
    r.to({ status: 'queued' })
    await r.started()
    assert.equal(seen.over, false, 'queued: still waited for')
    r.to({ status: 'exited' })
    await turn()
    assert.equal(seen.state?.status, 'exited')
  })

  test('the start answers without the slot going up (cancelled before its process): its state', async () => {
    const r = rig()
    const seen = follow(r.waker.awake(r.id, 'agents send'))
    r.to({ title: 'the old run, read from the disk' })
    await turn()
    assert.equal(seen.over, false, 'an exited slot whose start is in flight is waited for')
    await r.started()
    assert.equal(seen.state?.status, 'exited')
  })

  test('the start is refused and the state does not change: its state, and the reason in the log', async () => {
    const r = rig()
    const seen = follow(r.waker.awake(r.id, 'agents send'))
    await r.refused('a sessão já está aberta')
    assert.equal(seen.state?.status, 'exited')
    assert.ok(r.logs.some((l) => l.includes('a sessão já está aberta')))
  })

  for (const status of ['error', 'unconfirmed'] as const) {
    test(`a queued start ends in ${status}: that state`, async () => {
      const r = rig()
      const seen = follow(r.waker.awake(r.id, 'agents send'))
      r.to({ status: 'queued' })
      await r.started()
      r.to({ status })
      await turn()
      assert.equal(seen.state?.status, status)
    })
  }

  test('the exit of the process still stopping is not an end: the resume runs after it', async () => {
    const r = rig({ status: 'running', stopping: true })
    r.w.alive = true
    const seen = follow(r.waker.awake(r.id, 'agents send'))
    assert.equal(r.w.starts, 0)
    r.to({ stopping: undefined }) // the stop's wait is over and the kill comes: the server says `running` once more
    await turn()
    assert.equal(seen.over, false, 'the process being killed is not the agent up')
    r.to({ status: 'exited' }, false)
    await turn()
    assert.equal(r.w.starts, 1)
    assert.equal(seen.over, false)
    r.to({ status: 'starting', want: 'run' }, true)
    await r.started()
    r.to({ status: 'running' })
    await turn()
    assert.equal(seen.state?.status, 'running')
  })

  test('the pane stops being suspended while its process leaves: the exit ends the wait, nothing is started', async () => {
    const r = rig({ status: 'running', stopping: true })
    r.w.alive = true
    const seen = follow(r.waker.awake(r.id, 'agents send'))
    r.w.marked = false
    r.quietly({ want: 'asleep' })
    r.to({ status: 'exited', stopping: undefined }, false)
    await turn()
    assert.equal(seen.state?.status, 'exited')
    assert.equal(r.w.starts, 0)
  })

  test('a slot being stopped with no resume pending answers at once', async () => {
    const r = rig({ status: 'running', stopping: true, want: 'ended' })
    r.w.alive = true
    r.w.marked = false
    assert.equal((await r.waker.awake(r.id, 'agents send'))?.stopping, true)
  })

  test('the exit in the middle of a restart is not an end', async () => {
    const r = await booting()
    r.to({ status: 'exited', restarting: true }, false)
    await turn()
    assert.equal(r.seen.over, false)
    r.to({ status: 'starting' }, true)
    r.to({ status: 'running', restarting: undefined })
    await turn()
    assert.equal(r.seen.state?.status, 'running')
  })

  test('the slot is forgotten: nothing', async () => {
    const r = await booting()
    r.waker.forgotten(r.id)
    await turn()
    assert.equal(r.seen.over, true)
    assert.equal(r.seen.state, undefined)
  })

  test('tetherd closes: the state as it is, no resume after, and a later wait answers at once', async () => {
    const r = await booting()
    r.waker.closing()
    await turn()
    assert.equal(r.seen.state?.status, 'starting')
    assert.equal(r.timers(), 0)
    assert.equal((await r.waker.awake(r.id, 'agents send'))?.status, 'starting')

    const leaving = rig({ status: 'running', stopping: true })
    leaving.w.alive = true
    const seen = follow(leaving.waker.awake(leaving.id, 'agents send'))
    leaving.waker.closing()
    leaving.to({ status: 'exited', stopping: undefined }, false)
    await turn()
    assert.equal(seen.state?.status, 'running')
    assert.equal(leaving.w.starts, 0, 'a closing tetherd starts nothing')
  })
})
