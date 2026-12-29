// After the pause orders an agent to stop, the daemon looks at its screen (through the for-agents request, stood in here by a
// script per slot) and records on the entry what it saw: stopped, working or unread. Proved here: one look, or two when the first
// did not see the stop; no second Esc and no turn reopened; what drops a look; what asks for a new one; how many run at once; and
// who may ask. A real tetherd on a test home and test pipe, with fake agents that log every stdin chunk.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, afterEach, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { conductorRegistry, type Detected } from '../../extensions/for-agents/conductor-api.ts'
import { lookForPause, type PauseLookDeps } from '../../extensions/for-agents/daemon/pause-look.ts'
import { createScreenReaders } from '../../extensions/for-agents/screen/index.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { slotAttentionPath } from '../../src/core/paths.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { newEntry, parsePauseFile, PAUSE_LOOK_REQUEST, transition, withSeen, type PauseBatch, type PauseEntry, type PauseSeen } from '../../src/daemon/pause.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const FAKE_AGENT = String.raw`
const fs = require('node:fs')
process.stdout.write('READY\r\n')
if (process.stdin.setRawMode) process.stdin.setRawMode(true)
process.stdin.on('data', (d) => fs.appendFileSync(process.env.ECHO_LOG, JSON.stringify(d.toString()) + '\n'))
fs.writeFileSync(process.env.ECHO_LOG + '.ready', '')
setInterval(() => {}, 60000)
`
const LOOK_MS = 200
/** Longer than both looks of an order. */
const SETTLED_MS = LOOK_MS * 4

/** The parts of the daemon a test reads or sets from the inside. */
interface Inside {
  batch: PauseBatch | undefined
  slotMap: Map<string, object>
  pauseLooks: Map<string, unknown>
  pauseLooking: boolean
  interruptForPause(slot: object): void
}

describe('the look at the screen after an order to stop', () => {
  // The fake is `node <script>`: the door's channel flag would be read by node, so the channel stays off for these tests.
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  const own = new DisposableStore()
  const door = new DoorHost({ log: () => {} })
  const events: PauseBatch[] = []
  /** What each look at a slot answers, in order; the last one repeats. An Error is a look that fails. */
  const script = new Map<string, (PauseSeen | Error)[]>()
  const looks: string[] = []
  let lookTakes = 0
  let running = 0
  let mostRunning = 0
  let home: string
  let daemon: Daemon
  let inside: Inside
  let rec: Recorder

  before(async () => {
    contribution.channels = () => []
    home = tempHome()
    writeFileSync(join(home, 'fake-agent.cjs'), FAKE_AGENT)
    const fake: AgentAdapter = {
      name: 'claude',
      plan: (input): LaunchPlan => {
        const env: Record<string, string> = {}
        for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
        delete env.NODE_TEST_CONTEXT
        env.ECHO_LOG = echoLog(input.slot.slotId)
        return { command: process.execPath, args: [join(home, 'fake-agent.cjs')], cwd: input.slot.cwd, env }
      },
      sessionExists: async () => 'unknown',
      title: async (b) => b.title,
    }
    daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, pauseLookAfterMs: LOOK_MS, adapters: { claude: fake }, channelOf: () => undefined, door, log: () => {} })
    inside = daemon as unknown as Inside
    rec = await Recorder.connect(daemon.pipe)
    rec.client.on('pause', (b) => events.push(structuredClone(b)))
    door.apiFor('for-agents', own).requests.handle<{ slotId: string }>(PAUSE_LOOK_REQUEST, async ({ slotId }, ctx) => {
      assert.deepEqual([ctx.client, ctx.conn], ['tetherd', undefined])
      looks.push(slotId)
      mostRunning = Math.max(mostRunning, ++running)
      try {
        if (lookTakes > 0) await sleep(lookTakes)
        const steps = script.get(slotId) ?? ['stopped']
        const seen = steps.length > 1 ? steps.shift()! : steps[0]!
        if (seen instanceof Error) throw seen
        return { seen }
      } finally { running-- }
    })
  })
  afterEach(async () => {
    lookTakes = 0
    if (inside.batch) await rec.client.request({ t: 'pause-cancel' })
    await waitUntil(() => !inside.pauseLooking, 5_000, 'the run is over')
    assert.equal(inside.pauseLooks.size, 0)
    // An agent left mid-turn would enter the next test's general pause.
    for (const s of daemon.slots()) if (s.turn === 'busy') { report(s.slotId, 'done'); await waitUntil(() => now(s.slotId)?.turn !== 'busy', 5_000, 'idle') }
  })
  after(async () => {
    await door.delivery.flush().catch(() => {})
    own.dispose()
    door.delivery.dispose()
    rec.close()
    await daemon.close()
    await door.mcp.close()
    await removeHome(home)
    contribution.channels = savedChannels
  })

  const echoLog = (id: string): string => join(home, `echo-${id}.log`)
  const escs = (id: string): number => existsSync(echoLog(id)) ? readFileSync(echoLog(id), 'utf8').split('\n').filter((l) => l.includes('\\u001b')).length : 0
  const now = (id: string) => daemon.slots().find((s) => s.slotId === id)
  const entry = (id: string): PauseEntry | undefined => inside.batch?.entries.find((e) => e.slotId === id)
  const looksAt = (id: string): number => looks.filter((x) => x === id).length
  const report = (id: string, kind: 'start' | 'done'): void => writeFileSync(slotAttentionPath(home, id), JSON.stringify({ ts: new Date().toISOString(), kind }))
  const seen = (id: string, what: PauseSeen): Promise<void> => waitUntil(() => entry(id)?.seen === what, 8_000, `${id} seen ${what}`)

  async function busyAgent(name: string, ...steps: (PauseSeen | Error)[]): Promise<string> {
    const id = (await rec.client.request({ t: 'create', kind: 'claude', cwd: home, name, start: true })).slot!.slotId
    if (steps.length > 0) script.set(id, steps)
    await waitUntil(() => existsSync(echoLog(id) + '.ready'), 30_000, `${name} listening on stdin`)
    await waitUntil(() => now(id)?.status === 'running', 10_000, `${name} running`)
    report(id, 'start')
    await waitUntil(() => now(id)?.turn === 'busy', 10_000, 'busy')
    return id
  }

  /** Paused with a deadline that runs out at once; back when the order was given and the entry is stopped. */
  async function ordered(id: string, opts: { release?: boolean } = {}): Promise<void> {
    await rec.client.request({ t: 'pause-start', slotIds: [id], deadlineMs: 20, ...opts })
    await waitUntil(() => entry(id)?.state === 'stopped-silent', 5_000, 'ordered')
  }

  test('one that obeys is seen stopped at the first look', async () => {
    const id = await busyAgent('obedece')
    await ordered(id)
    assert.equal(entry(id)!.seen, undefined, 'nothing is said before the look')
    await seen(id, 'stopped')
    await waitUntil(() => events.at(-1)?.entries[0]?.seen === 'stopped', 5_000, 'the clients are told')
    await sleep(SETTLED_MS)
    assert.equal(looksAt(id), 1)
  })

  test('one that ignores is seen working after two looks: one Esc, the turn still closed; its real end is looked at again', async () => {
    const id = await busyAgent('ignora', 'working')
    await ordered(id)
    await seen(id, 'working')
    assert.equal(looksAt(id), 2)
    await sleep(SETTLED_MS)
    assert.equal(looksAt(id), 2, 'left alone after the second')
    assert.equal(escs(id), 1)
    assert.notEqual(now(id)?.turn, 'busy')

    script.set(id, ['stopped'])
    report(id, 'done')
    await seen(id, 'stopped')
    assert.equal(looksAt(id), 3)
    report(id, 'done')
    await sleep(SETTLED_MS)
    assert.equal(looksAt(id), 3, 'one already seen stopped is not looked at again')
    assert.equal(escs(id), 1)
  })

  test('the end the person\'s interrupt tells is a real one too', async () => {
    const id = await busyAgent('interrompida', 'working', 'working', 'stopped')
    await ordered(id)
    await seen(id, 'working')
    door.apiFor('for-agents', own).attention.signal(id, 'done')
    await seen(id, 'stopped')
  })

  test('a turn that ends while its last look is being read is not left as working', async () => {
    const id = await busyAgent('na-hora', 'working', 'working', 'stopped')
    lookTakes = 300
    await ordered(id)
    await waitUntil(() => looksAt(id) === 2, 5_000, 'the last look began')
    report(id, 'done')
    await seen(id, 'stopped')
    assert.ok(events.every((b) => b.entries.every((e) => e.slotId !== id || e.seen !== 'working')))
  })

  test('a slow one is seen working and then stopped: only the last is told', async () => {
    const id = await busyAgent('lento', 'working', 'stopped')
    await ordered(id)
    await seen(id, 'stopped')
    assert.equal(looksAt(id), 2)
    assert.ok(events.every((b) => b.entries.every((e) => e.slotId !== id || e.seen !== 'working')))
  })

  test('a screen that says nothing, or a look that fails, is unread', async () => {
    const id = await busyAgent('ilegivel', new Error('no screen'), 'unread')
    await ordered(id)
    await seen(id, 'unread')
    assert.equal(looksAt(id), 2)
  })

  test('a cancel during the wait drops the look', async () => {
    const id = await busyAgent('cancela')
    await ordered(id)
    const batch = inside.batch!
    await rec.client.request({ t: 'pause-cancel' })
    await waitUntil(() => !inside.pauseLooking, LOOK_MS * 3, 'the run ends')
    assert.equal(looksAt(id), 0)
    assert.equal(batch.entries[0]!.seen, undefined)
  })

  test('a resume while the screen is being read drops the result', async () => {
    const id = await busyAgent('retoma')
    lookTakes = 400
    await ordered(id)
    const batch = inside.batch!
    await waitUntil(() => looksAt(id) === 1, 5_000, 'looking')
    await rec.client.request({ t: 'pause-resume' })
    await waitUntil(() => !inside.pauseLooking, 5_000, 'the run ends')
    await waitUntil(() => batch.entries[0]!.state === 'resumed', 10_000, 'resumed')
    assert.equal(batch.entries[0]!.seen, undefined)
  })

  test('a new order forgets what was seen and looks again', async () => {
    const id = await busyAgent('de-novo', 'stopped')
    await ordered(id)
    await seen(id, 'stopped')
    script.set(id, ['working'])
    report(id, 'start') // the guard interrupts it again
    await waitUntil(() => entry(id)?.rewoken === 1, 5_000, 'interrupted again')
    assert.equal(entry(id)!.seen, undefined)
    await seen(id, 'working')
    assert.equal(looksAt(id), 3)
  })

  test('a released one is hibernated as before and seen stopped without a look', async () => {
    const id = await busyAgent('solta', 'working')
    await ordered(id, { release: true })
    await waitUntil(() => now(id)?.want === 'asleep' && now(id)?.pid === undefined, 10_000, 'hibernated')
    await seen(id, 'stopped')
    assert.ok(entry(id)!.releasedAt)
    assert.equal(looksAt(id), 0)
  })

  test('hastening the pause reaches one seen working, and leaves one seen stopped alone', async () => {
    const deaf = await busyAgent('surdo', 'working')
    const calm = await busyAgent('calmo')
    await rec.client.request({ t: 'pause-start', slotIds: [deaf, calm], deadlineMs: 20 })
    await seen(deaf, 'working')
    await seen(calm, 'stopped')
    script.set(deaf, ['stopped'])
    await rec.client.request({ t: 'pause-start', deadlineMs: 1000 })
    await waitUntil(() => escs(deaf) === 2, 5_000, 'the key again')
    await seen(deaf, 'stopped')
    assert.equal(escs(calm), 1)
  })

  test('60 ordered together: at most 4 looks at once, few saves, all told', async () => {
    const id = await busyAgent('molde')
    report(id, 'done')
    await waitUntil(() => now(id)?.turn !== 'busy', 5_000, 'idle')
    // Sixty panes made of one live slot, with a terminal that takes the key and nothing else.
    const real = inside.slotMap.get(id) as { meta: object }
    const ids = Array.from({ length: 60 }, (_, i) => `many-${i}`)
    const slots = ids.map((slotId) => Object.assign(Object.create(real) as object, { meta: { ...real.meta, slotId }, pty: { write: () => {} } }))
    const at = new Date().toISOString()
    inside.batch = { v: 1, id: 'p-many', createdAt: at, state: 'paused', scope: 'list', entries: ids.map((x) => newEntry(x, 'claude', at, undefined, { idle: true })) }
    ids.forEach((x, i) => inside.slotMap.set(x, slots[i]!))
    try {
      lookTakes = 30
      mostRunning = 0
      const before = events.length
      for (const s of slots) inside.interruptForPause(s)
      await waitUntil(() => !inside.pauseLooking, 15_000, 'all looked at')
      assert.ok(inside.batch.entries.every((e) => e.seen === 'stopped'))
      await waitUntil(() => events.at(-1)!.entries.every((e) => e.seen === 'stopped'), 5_000, 'the last save tells all')
      assert.equal(mostRunning, 4)
      assert.equal(ids.reduce((n, x) => n + looksAt(x), 0), 60)
      const took = events.length - before
      assert.ok(took >= 1 && took <= 8, `${took} saves`)
    } finally {
      for (const x of ids) inside.slotMap.delete(x)
    }
  })
})

describe('the for-agents side of the look', () => {
  const read = { data: 'tela', cols: 80, rows: 24, start: 0, end: 4, reset: false }
  const slot = { slotId: 's1', kind: 'claude', status: 'running' }
  const deps = (): PauseLookDeps => ({
    api: { slots: { get: (id: string) => (id === 's1' ? slot : undefined), readScreen: () => read }, desks: { map: () => undefined }, agents: { get: () => undefined }, io: {}, home: '', log: () => {} },
    gate: {}, readers: createScreenReaders({ joinWrapped: false, scrollback: 0 }),
  }) as unknown as PauseLookDeps
  const conductor = (id: string, detect: () => Promise<Detected>) => conductorRegistry.register({ id, match: () => 1_000, capabilities: [], detect: async (ctx: { screen(): Promise<unknown> }) => { await ctx.screen(); return detect() } } as never)

  test('any client is refused, even one that calls itself tetherd', async () => {
    for (const ctx of [{ client: 'app', conn: 1 }, { client: 'cli', conn: 2 }, { client: 'remote', conn: 3 }, { client: 'tetherd', conn: 4 }, { client: 'app' }]) {
      await assert.rejects(lookForPause(deps(), { slotId: 's1' }, ctx as never), (e: { code?: string }) => e.code === 'door-denied', JSON.stringify(ctx))
    }
  })

  test('what the conductor reads becomes what was seen, and no terminal stays', async () => {
    const card = { title: '', text: '', options: [] }
    const cases: [Detected | Error, PauseSeen][] = [
      [{ state: 'idle' }, 'stopped'], [{ state: 'busy' }, 'working'], [{ state: 'unknown' }, 'unread'], [new Error('x'), 'unread'],
      [{ state: 'permission', card }, 'stopped'], [{ state: 'permission', card: { ...card, busy: true } }, 'working'],
    ]
    for (const [detected, want] of cases) {
      const d = deps()
      const c = conductor('look-test', async () => { if (detected instanceof Error) throw detected; return detected })
      try { assert.deepEqual(await lookForPause(d, { slotId: 's1' }, { client: 'tetherd' }), { seen: want }) } finally { c.dispose() }
      await waitUntil(() => d.readers.size === 0, 1_000, 'dropped')
    }
    assert.deepEqual(await lookForPause(deps(), { slotId: 'gone' }, { client: 'tetherd' }), { seen: 'unread' })
  })

  test('the terminal\'s conductor is no evidence', async () => {
    // An engine with no conductor of its own.
    const other = { ...slot, kind: 'other', turn: 'idle' }
    const d = deps()
    d.api.slots.get = () => other as never
    assert.equal(conductorRegistry.pick({ paneId: 's1', type: 'terminal', slot: other as never }, 'detect')?.id, 'terminal')
    assert.deepEqual(await lookForPause(d, { slotId: 's1' }, { client: 'tetherd' }), { seen: 'unread' })
  })

  test('the file keeps a known `seen` and drops any other', () => {
    const at = new Date().toISOString()
    const e = transition(newEntry('s1', 'claude', at), 'listening', at)
    const file = (seen: unknown): string => JSON.stringify({ v: 1, id: 'p', createdAt: at, state: 'paused', entries: [{ ...e, seen }] })
    assert.equal(parsePauseFile(file('working'))!.entries[0]!.seen, 'working')
    assert.ok(!('seen' in parsePauseFile(file('asleep'))!.entries[0]!))
    assert.equal(withSeen(e, undefined), e, 'nothing to forget: the same entry')
  })
})
