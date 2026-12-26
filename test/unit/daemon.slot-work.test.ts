// Background commands of an agent (`<slot>.work.<taskId>.json`, written by its hook) in the slot's state: `SlotState.work`.
// The slots run an inert fake Claude; the test writes the markers as the hook does (temp file and rename).
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { slotAttentionPath, slotsDir } from '../../src/core/paths.ts'
import { MASK } from '../../src/core/redact-args.ts'
import { readRun, writeRun } from '../../src/core/store.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { parseWorkMarker } from '../../src/daemon/slot-work.ts'
import { attentionItem, attentionList } from '../../src/remote/projection.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

/** Longer than the watcher's debounce plus the read: what would have been sent by then was sent. */
const SETTLE_MS = 600

const homes: string[] = []
const daemons: Daemon[] = []
const recorders: Recorder[] = []
// The fake is a bare node process: the channel flag would be read by node, so the channel stays off for these tests.
const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
const savedChannels = contribution.channels
before(() => { contribution.channels = () => [] })
after(async () => {
  for (const r of recorders) r.close()
  for (const d of daemons) await d.close()
  for (const h of homes) await removeHome(h)
  contribution.channels = savedChannels
})

const fakeClaude: AgentAdapter = {
  name: 'claude',
  plan: (input): LaunchPlan => {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
    delete env.NODE_TEST_CONTEXT
    return { command: process.execPath, args: ['-e', 'setInterval(()=>{},60000)'], cwd: input.slot.cwd, env }
  },
  sessionExists: async () => 'unknown',
  title: async (b) => b.title,
}

interface Bench { home: string; daemon: Daemon; rec: Recorder }

async function boot(home?: string): Promise<Bench> {
  const h = home ?? tempHome()
  if (!home) { homes.push(h); mkdirSync(join(h, 'work')) }
  const daemon = await startDaemon({ home: h, pipe: uniquePipe(h), memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fakeClaude }, channelOf: () => undefined, log: () => {} })
  daemons.push(daemon)
  const rec = await Recorder.connect(daemon.pipe)
  recorders.push(rec)
  return { home: h, daemon, rec }
}

const now = ({ daemon }: Bench, id: string): SlotState => daemon.slots().find((s) => s.slotId === id)!

/** A running fake agent that finished a turn: idle, with the "done" mark, and nothing else about to change its state. */
async function idleAgent(b: Bench): Promise<string> {
  const id = (await b.rec.client.request({ t: 'create', kind: 'claude', cwd: join(b.home, 'work'), start: true })).slot!.slotId
  await waitUntil(() => now(b, id).status === 'running', 30_000, 'agent running')
  for (const kind of ['start', 'done']) {
    writeFileSync(slotAttentionPath(b.home, id), JSON.stringify({ ts: new Date().toISOString(), kind }))
    await waitUntil(() => (now(b, id).turn === 'busy') === (kind === 'start'), 10_000, kind)
  }
  await sleep(SETTLE_MS)
  return id
}

const path = (home: string, slotId: string, taskId: string): string => join(slotsDir(home), `${slotId}.work.${taskId}.json`)

function put(home: string, slotId: string, taskId: string, body: unknown): void {
  const to = path(home, slotId, taskId)
  const tmp = `${to}.${process.pid}.tmp`
  writeFileSync(tmp, typeof body === 'string' ? body : JSON.stringify(body))
  renameSync(tmp, to)
}

const marker = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ v: 1, id, kind: 'command', title: `job ${id}`, since: new Date().toISOString(), sessionId: 'sid', ...extra })
const ended = (how = 'completed', code?: number): Record<string, unknown> => ({ end: { at: new Date().toISOString(), how, ...(code === undefined ? {} : { code }) } })
const ids = (s: SlotState): string[] | undefined => s.work?.map((w) => w.id)
const deadPid = async (): Promise<number> => {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  const pid = child.pid!
  await new Promise((r) => child.once('exit', r))
  return pid
}

describe('a marker as it is read', () => {
  const good = { v: 1, id: 't1', kind: 'command', title: 'build', since: '2026-12-26T10:00:00.000Z' }
  const read = (extra: Record<string, unknown>) => parseWorkMarker(JSON.stringify({ ...good, ...extra }))

  test('only the published fields come out', () => {
    const end = { at: '2026-12-26T10:01:00.000Z', how: 'failed', code: 2 }
    assert.deepEqual(read({ output: 'C:/t/a  b.output', sessionId: 'sid', later: 1, end: { ...end, later: 1 } }),
      { id: 't1', kind: 'command', title: 'build', since: good.since, output: 'C:/t/a  b.output', end })
  })

  test('a wrong field or a broken text is no marker', () => {
    for (const extra of [{ v: 2 }, { id: 7 }, { id: '' }, { kind: 'agent' }, { title: 3 }, { title: ' \n ' }, { since: 'soon' }, { since: 5 }, { output: 1 }, { sessionId: 1 },
      { end: null }, { end: { how: 'completed' } }, { end: { at: good.since, how: 'exploded' } }, { end: { at: good.since, how: 'failed', code: 'x' } }]) {
      assert.equal(read(extra), undefined, JSON.stringify(extra))
    }
    for (const text of ['', '{"v":1,', 'null', '[]', '7']) assert.equal(parseWorkMarker(text), undefined, text)
  })

  test('texts are one line and cut; a word of the title that looks like a secret is masked, before the cut', () => {
    const w = read({ title: `  a\nb\t\u001b[31m ${'x'.repeat(300)}`, output: `C:/\n${'y'.repeat(2000)}` })!
    assert.ok(w.title.startsWith('a b [31m xxx'), w.title)
    assert.equal(w.title.length, 120)
    assert.equal(w.output!.length, 1024)
    assert.doesNotMatch(w.output!, /\n/)
    const key = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0'
    assert.equal(read({ title: `push with ${key} now` })!.title, `push with ${MASK} now`)
    assert.doesNotMatch(read({ title: `${'z'.repeat(110)} ${key}` })!.title, /ghp_/)
  })
})

describe('work in the slot state', () => {
  test('appears, ends and goes away, one state sent per change; turn, attention and the rest of the state stay', async () => {
    const b = await boot()
    const id = await idleAgent(b)
    const base = now(b, id)
    assert.equal(base.turn, undefined)
    assert.equal(base.attention, 'done')
    assert.equal('work' in base, false, 'absent when there is none')
    /** Runs `change`, waits for everything it could send, and returns the only state it sent. */
    const once = async (change: () => void): Promise<SlotState> => {
      const n = b.rec.states.length
      change()
      await waitUntil(() => b.rec.states.length > n, 10_000, 'a state')
      await sleep(SETTLE_MS)
      assert.equal(b.rec.states.length, n + 1, 'one state per change')
      const s = b.rec.states[n]!
      const { work: _w, ...rest } = s
      assert.deepEqual(rest, base, 'nothing but `work` moved')
      return s
    }
    const quiet = async (change: () => void, why: string): Promise<void> => {
      const n = b.rec.states.length
      change()
      await sleep(SETTLE_MS)
      assert.equal(b.rec.states.length, n, why)
    }

    const t1 = marker('t1', { output: 'C:/t/t1.output' })
    let s = await once(() => put(b.home, id, 't1', t1))
    assert.deepEqual(s.work, [{ id: 't1', kind: 'command', title: 'job t1', since: t1.since }])
    assert.equal(now(b, id).work![0]!.output, 'C:/t/t1.output', 'the service still knows the file')
    await quiet(() => put(b.home, id, 't1', t1), 'the same marker written again says nothing')

    // Two at once are one change; the order is by start, not by arrival.
    const older = marker('t0', { since: new Date(Date.parse(t1.since as string) - 1).toISOString() })
    s = await once(() => { put(b.home, id, 't2', marker('t2')); put(b.home, id, 't0', older) })
    assert.deepEqual(ids(s), ['t0', 't1', 't2'])

    const end = ended('failed', 3)
    s = await once(() => put(b.home, id, 't1', { ...t1, ...end }))
    assert.deepEqual(s.work![1]!.end, end.end)
    assert.equal(s.work![0]!.end, undefined)

    s = await once(() => { for (const t of ['t0', 't1', 't2']) rmSync(path(b.home, id, t)) })
    assert.equal('work' in s, false)

    // Broken and foreign files: ignored, and the good one next to them still shows.
    await quiet(() => {
      put(b.home, id, 'bad1', '{"v":1,"id":"bad1"')
      put(b.home, id, 'bad2', marker('bad2', { since: 'yesterday' }))
      writeFileSync(path(b.home, id, 'x') + '.1.tmp', JSON.stringify(marker('x')))
    }, 'a broken marker says nothing')
    s = await once(() => put(b.home, id, 'good', marker('good')))
    assert.deepEqual(ids(s), ['good'])

    // Older than the run (with the 1 s slack of the subagent markers): not of this run.
    await quiet(() => put(b.home, id, 'old', marker('old', { since: new Date(Date.now() - 3_600_000).toISOString() })), 'a marker of a run before')
    assert.deepEqual(ids(now(b, id)), ['good'])
  })

  test('the path of the output file stays in the service: no state a client receives carries it', async () => {
    const b = await boot()
    const id = await idleAgent(b)
    // Every byte tetherd writes to this connection, whatever the message.
    let wire = ''
    const socket = (b.rec.client as unknown as { socket: import('node:net').Socket }).socket
    socket.on('data', (d) => { wire += String(d) })
    const canary = 'canary-output-7f3a'
    put(b.home, id, 'a', marker('a', { output: `C:/t/${canary}.output` }))
    await waitUntil(() => b.rec.states.some((s) => s.slotId === id && s.work), 10_000, 'broadcast')
    const listed = (await b.rec.client.request({ t: 'list' })).slots!.find((s) => s.slotId === id)!
    const attached = (await b.rec.client.request({ t: 'attach', slotId: id, cols: 80, rows: 24 })).slot!
    const renamed = (await b.rec.client.request({ t: 'rename-slot', slotId: id, name: 'Ana' })).slot!
    for (const [how, s] of Object.entries({ broadcast: b.rec.states.findLast((x) => x.slotId === id)!, listed, attached, renamed })) {
      assert.deepEqual(ids(s), ['a'], how)
      assert.equal('output' in s.work![0]!, false, how)
    }
    assert.ok(wire.includes('job a'), 'the wire was read')
    assert.equal(wire.includes(canary), false, 'the path is nowhere in what was sent')
    assert.doesNotMatch(wire, /"output"/)
    assert.equal(now(b, id).work![0]!.output, `C:/t/${canary}.output`, 'the service still knows the file')
  })

  test('a dead pane has no work; the next run does not take it over; forgetting the slot removes its markers', async () => {
    const b = await boot()
    const id = await idleAgent(b)
    put(b.home, id, 'a', marker('a'))
    await waitUntil(() => ids(now(b, id))?.join() === 'a', 10_000, 'a')
    await sleep(1_100) // past the slack
    const stopped = (await b.rec.client.request({ t: 'stop', slotId: id })).slot!
    assert.equal('work' in stopped, false)
    await b.rec.client.request({ t: 'start', slotId: id, choice: 'new' })
    await waitUntil(() => now(b, id).status === 'running', 30_000, 'running again')
    assert.equal('work' in now(b, id), false)
    put(b.home, id, 'b', marker('b'))
    await waitUntil(() => ids(now(b, id))?.join() === 'b', 10_000, 'b')
    await b.rec.client.request({ t: 'forget', slotId: id })
    await waitUntil(() => !existsSync(path(b.home, id, 'a')) && !existsSync(path(b.home, id, 'b')), 10_000, 'markers gone')
  })

  test('a tetherd that comes back to a live pane shows its work again, with what changed while it was away', async () => {
    let b = await boot()
    const id = await idleAgent(b)
    const a = marker('a')
    const c = marker('c')
    put(b.home, id, 'a', a)
    put(b.home, id, 'c', c)
    await waitUntil(() => now(b, id).work?.length === 2, 10_000, 'both')
    const pid = now(b, id).pid
    await waitUntil(() => readRun(b.home, id)?.agentPid === pid, 10_000, 'run file')
    b.rec.close()
    await b.daemon.abandon()
    put(b.home, id, 'c', { ...c, ...ended() })
    writeRun(b.home, id, { ...readRun(b.home, id)!, pid: await deadPid(), startedAt: '2000-01-01T00:00:00.000Z' })

    b = await boot(b.home)
    const s = now(b, id)
    assert.equal(s.pid, pid, 'the same process, adopted')
    assert.deepEqual(s.work?.map((w) => [w.id, w.end?.how]).sort(), [['a', undefined], ['c', 'completed']])
    const n = b.rec.states.length
    put(b.home, id, 'a', { ...a, ...ended('killed') })
    await waitUntil(() => b.rec.states.slice(n).some((x) => x.work?.some((w) => w.id === 'a' && w.end?.how === 'killed')), 10_000, 'still followed')
  })
})

test('the remote projection carries no work', () => {
  const canary = 'canary-work-7f3a'
  const s: SlotState = {
    slotId: 'ab12cd34', kind: 'claude', name: 'Ana', cwd: 'C:/x', status: 'running', attention: 'waiting',
    work: [{ id: canary, kind: 'command', title: canary, since: '2026-12-26T10:00:00.000Z', output: canary }],
  }
  const item = attentionItem(s, '2026-12-26T10:00:00.000Z')!
  assert.deepEqual(Object.keys(item).sort(), ['id', 'kind', 'name', 'since'])
  // Even an item that already carries the field leaves without it.
  const list = attentionList({ items: [{ ...item, work: s.work } as typeof item], more: 0 })
  assert.equal(list.items.length, 1)
  assert.doesNotMatch(JSON.stringify([item, list]), new RegExp(canary))
})
