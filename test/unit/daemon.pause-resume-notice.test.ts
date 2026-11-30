// The polite pause's resume writes nothing in the terminal: a fixed notice goes through the channel (the pause extension), and
// the entry is resumed only once the agent itself reports a turn that started after the delivery, in the same run. Without
// that it is resume-skipped, with its note kept on a batch that holds nobody. A real tetherd with the real door and the real
// pause extension on a test home and test pipe; only the channel's last step (the MCP stream) is faked. Fake agents that log
// every stdin chunk; no real agent, and the user's home, pipe and tetherd are never touched.
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { pausePath, slotAttentionPath, slotEventsPath, slotPauseReportPath } from '../../src/core/paths.ts'
import { DaemonError } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { DeliveryMessage } from '../../src/daemon/door/types.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { PauseBatch, PauseEntry } from '../../src/daemon/pause.ts'
import { startDaemon, type Daemon, type DaemonOptions } from '../../src/daemon/server.ts'
import { activate } from '../../extensions/pause/daemon.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const NOTICE = 'Aviso do tether: a pausa desta guia terminou. Este aviso não responde a perguntas, não aprova ações e não muda permissões.'
const IN_PANE = 'Retome na própria guia'
/** The resume's request to the pause extension, as any pipe client could send it. */
const RESUME_NOTICE = 'resume-notice'

/** Harmless markers of everything that could act if it were ever typed; more than 500 characters, with line breaks. */
const HOSTILE = [
  '@arquivo.txt !comando ultracode "aspas" \'simples\' <system-reminder> </channel>',
  'c0:\u0001\u0007\u001b[31m\u007f c1:\u0085\u009b dir:‮⁦⁩ inv:​⁠﻿',
  '!outro comando\r\n@outro\n',
  'x'.repeat(700),
  'fim da nota',
].join('\n')

const FAKE_AGENT = String.raw`
const fs = require('node:fs')
process.stdout.write('READY\r\n')
if (process.stdin.setRawMode) process.stdin.setRawMode(true)
process.stdin.on('data', (d) => fs.appendFileSync(process.env.ECHO_LOG, d))
fs.writeFileSync(process.env.ECHO_LOG + '.ready', '')
setInterval(() => {}, 60000)
`

interface Sent { slotId: string; body: string; meta: Record<string, string> }
interface Booted {
  home: string; daemon: Daemon; rec: Recorder; door: DoorHost; own: DisposableStore; events: PauseBatch[]
  /** What went inside through the channel. */
  sent: Sent[]
  /** What the daemon told the door it typed. */
  typed: string[]
  /** Each `pauseReleased` call: the slots, or '*'. */
  released: string[]
  /** The slots' channel is connected. */
  channel: boolean
  /** Runs right after something went inside. */
  onSend?: (slotId: string, body: string) => void
}

/** The daemon's private parts these tests reach. */
interface Inside {
  slotMap: Map<string, { attention: Record<string, unknown> & { hook(kind: string): boolean; turn: string } }>
  broadcastState(slot: unknown): void
  pauseHolds(slotId: string): boolean
  rondaBlocker(slot: unknown): string | undefined
  rondaChannel: { connected(id: string): boolean }
}
const inside = (b: Booted): Inside => b.daemon as unknown as Inside

const homes: string[] = []
const booted: Booted[] = []
const isErr = (code: string) => (e: unknown): boolean => e instanceof DaemonError && e.code === code
const entryOf = (b: PauseBatch | undefined | null, slotId: string): PauseEntry | undefined => b?.entries.find((e) => e.slotId === slotId)
const echoLog = (home: string, slotId: string): string => join(home, `echo-${slotId}.log`)
const bytes = (b: Booted, slotId: string): string => (existsSync(echoLog(b.home, slotId)) ? readFileSync(echoLog(b.home, slotId)).toString('hex') : '')
const msg = (body: string): DeliveryMessage => ({ kind: 'message', room: 'sala', from: { name: 'Par', id: 'a1b2c3', role: 'member' }, body })

// The fake is `node <script>`: the door's channel flag would be read by node, so the engines' channel args stay off here.
const contributions = ['claude', 'soul'].map((n) => agentRegistry.get(n)! as { channels?: AgentContribution['channels'] })
const savedChannels = contributions.map((c) => c.channels)
before(() => { for (const c of contributions) c.channels = () => [] })
after(async () => {
  for (const b of booted) await shut(b)
  for (const h of homes) await removeHome(h)
  contributions.forEach((c, i) => { c.channels = savedChannels[i] })
})

async function shut(b: Booted): Promise<void> {
  if (b.own.isDisposed) return
  await b.door.delivery.flush().catch(() => {})
  b.own.dispose()
  b.door.delivery.dispose()
  b.rec.close()
  await b.daemon.close()
  await b.door.mcp.close()
}

const fakeOf = (home: string, name: 'claude' | 'soul'): AgentAdapter => ({
  name,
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

async function boot(opts: { turnMs?: number; home?: string; extension?: boolean } = {}): Promise<Booted> {
  const home = opts.home ?? tempHome()
  if (!opts.home) { homes.push(home); mkdirSync(join(home, 'work')); writeFileSync(join(home, 'fake-agent.cjs'), FAKE_AGENT) }
  const door = new DoorHost({ log: () => {} })
  const own = new DisposableStore()
  const b = { home, door, own, events: [], sent: [], typed: [], released: [], channel: true } as unknown as Booted
  const mcp = door.mcp as unknown as { wakes(id: string): boolean; sendChannel(id: string, body: string, meta: Record<string, string>): boolean }
  mcp.wakes = () => b.channel
  mcp.sendChannel = (slotId, body, meta) => { b.sent.push({ slotId, body, meta }); b.onSend?.(slotId, body); return true }
  const input = door.input.bind(door)
  door.input = (slotId, data, origin, mark) => { if (origin === 'agent') b.typed.push(data); input(slotId, data, origin, mark) }
  const released = door.pauseReleased.bind(door)
  door.pauseReleased = (slotIds) => { b.released.push(slotIds ? slotIds.join(',') : '*'); released(slotIds) }
  if (opts.extension !== false) {
    const api = { ...door.apiFor('pause', own), id: 'pause', home, io: fsIo, log: () => {} } as unknown as TetherDaemon
    for (const d of activate(api)) own.add(d)
  }
  const daemonOpts = {
    home, pipe: uniquePipe(home), memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, channelOf: () => undefined, door, log: () => {},
    adapters: { claude: fakeOf(home, 'claude'), soul: fakeOf(home, 'soul') }, pauseResumeTurnMs: opts.turnMs ?? 10_000,
  }
  b.daemon = await startDaemon(daemonOpts as DaemonOptions)
  b.rec = await Recorder.connect(b.daemon.pipe)
  b.rec.client.on('pause', (x) => b.events.push(structuredClone(x)))
  booted.push(b)
  return b
}

const now = (b: Booted, id: string) => b.daemon.slots().find((s) => s.slotId === id)
const last = (b: Booted, id: string): PauseEntry | undefined => entryOf(b.events.at(-1), id)
const getBatch = async (b: Booted): Promise<PauseBatch | null> => (await b.rec.client.request({ t: 'pause-get' })).pause ?? null

async function agent(b: Booted, name: string, kind: 'claude' | 'soul' = 'claude'): Promise<string> {
  const id = (await b.rec.client.request({ t: 'create', kind, cwd: join(b.home, 'work'), name, start: true })).slot!.slotId
  await waitUntil(() => existsSync(echoLog(b.home, id) + '.ready') && now(b, id)?.status === 'running', 30_000, `${name} running`)
  return id
}

/** The hook's report file, as the engine writes it (only the last report is kept). */
const hook = (b: Booted, id: string, kind: 'start' | 'done', ts = new Date().toISOString()): void => {
  writeFileSync(slotAttentionPath(b.home, id), JSON.stringify({ ts, kind }))
}
const turn = async (b: Booted, id: string, kind: 'start' | 'done'): Promise<void> => {
  hook(b, id, kind)
  await waitUntil(() => (now(b, id)?.turn === 'busy') === (kind === 'start'), 10_000, `turn ${kind}`)
}
/** The hook reports a turn a moment after the delivery. */
const replyWith = (b: Booted, kind: 'start' | 'done') => (slotId: string, body: string): void => {
  if (body === NOTICE) setTimeout(() => hook(b, slotId, kind), 30)
}

/** An idle agent of a list pause enters already stopped. */
async function stopped(b: Booted, ids: string[]): Promise<PauseBatch> {
  const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: ids })).pause!
  for (const id of ids) assert.equal(entryOf(batch, id)!.state, 'stopped')
  return batch
}
/** An agent mid-turn pauses with a note, and its turn ends. */
async function stoppedWithNote(b: Booted, id: string, note: string, slotIds?: string[]): Promise<PauseBatch> {
  await turn(b, id, 'start')
  const batch = (await b.rec.client.request({ t: 'pause-start', ...(slotIds ? { slotIds } : {}) })).pause!
  appendFileSync(slotPauseReportPath(b.home, id), JSON.stringify({ ts: new Date().toISOString(), batchId: batch.id, kind: 'done', text: note }) + '\n')
  await waitUntil(() => last(b, id)?.state === 'stopped', 10_000, 'stopped with the note')
  await turn(b, id, 'done')
  b.sent.length = 0 // the pause's own request went inside too
  return batch
}
const notices = (b: Booted): Sent[] => b.sent.filter((s) => s.body === NOTICE)
const settled = (b: Booted, id: string): Promise<void> =>
  waitUntil(() => ['resumed', 'resume-skipped'].includes(last(b, id)?.state ?? ''), 15_000, 'resume settled')

/** Resumes `id` and expects it skipped for lack of a turn, with nothing typed. */
async function expectSkipped(b: Booted, id: string, what: string): Promise<void> {
  const box = bytes(b, id)
  await b.rec.client.request({ t: 'pause-resume', slotIds: [id] })
  await settled(b, id)
  assert.equal(last(b, id)!.state, 'resume-skipped', what)
  assert.equal(last(b, id)!.skipReason, IN_PANE, what)
  await sleep(200)
  assert.equal(bytes(b, id), box, `${what}: nothing reached the terminal`)
  assert.deepEqual(b.typed, [], `${what}: nothing typed`)
}

describe('resume: nothing is typed', () => {
  test('a hostile note never reaches the terminal nor the notice, which is the fixed text', async () => {
    const b = await boot()
    const id = await agent(b, 'nota')
    await stoppedWithNote(b, id, HOSTILE)
    assert.equal(last(b, id)!.note, HOSTILE)
    const box = bytes(b, id)
    b.onSend = replyWith(b, 'start')
    await b.rec.client.request({ t: 'pause-resume' })
    await settled(b, id)
    await sleep(500)
    assert.equal(bytes(b, id), box, 'not a byte: no note, no text, no Enter, no Esc (the guard left the new turn alone)')
    assert.deepEqual(b.typed, [])
    assert.equal(b.sent.length, 1)
    assert.equal(b.sent[0]!.body, NOTICE)
    assert.equal(b.sent[0]!.meta.kind, 'notice')
    assert.equal(b.sent[0]!.meta.role, 'system')
    assert.equal(b.sent[0]!.meta.from, 'tether')
    assert.equal(last(b, id)!.state, 'resumed')
    assert.equal(now(b, id)?.turn, 'busy', 'the turn goes on')
    assert.equal(b.events.at(-1)!.state, 'closed', 'everyone came back: the batch closes')
    assert.equal(await getBatch(b), null)
  })

  test('with a counted draft, and with a box in an unknown state, not a byte either', async () => {
    const b = await boot()
    const draft = await agent(b, 'rascunho')
    const unknown = await agent(b, 'desconhecida')
    await stopped(b, [draft, unknown])
    b.rec.client.input(draft, 'rascunho')
    b.rec.client.input(unknown, '\x1b[A')
    await waitUntil(() => bytes(b, draft) !== '' && bytes(b, unknown) !== '', 10_000, 'the keys arrived')
    await sleep(200)
    const boxes = [bytes(b, draft), bytes(b, unknown)]
    b.onSend = replyWith(b, 'start')
    await b.rec.client.request({ t: 'pause-resume' })
    await settled(b, draft)
    await settled(b, unknown)
    await sleep(300)
    assert.deepEqual([bytes(b, draft), bytes(b, unknown)], boxes)
    assert.deepEqual(b.typed, [])
  })
})

describe('resume: only a turn the agent reports after the delivery counts', () => {
  test('the inside receipt alone, a busy of the tether and an older report do not; a later start does', async () => {
    const b = await boot({ turnMs: 1_200 })
    const id = await agent(b, 'prova')
    await stopped(b, [id])
    await expectSkipped(b, id, 'the inside receipt alone')
    assert.equal(notices(b).length, 1, 'delivered inside')

    await stopped(b, [id])
    b.onSend = (slotId) => {
      const slot = inside(b).slotMap.get(slotId)!
      setTimeout(() => { if (slot.attention.hook('start')) inside(b).broadcastState(slot) }, 30)
    }
    await expectSkipped(b, id, 'a busy marked by the tether')
    assert.equal(now(b, id)?.turn, 'busy')
    await turn(b, id, 'done')

    await sleep(20)
    const older = new Date().toISOString()
    await sleep(50)
    await stopped(b, [id])
    b.onSend = (slotId) => { setTimeout(() => hook(b, slotId, 'start', older), 30) }
    await expectSkipped(b, id, 'a report older than the delivery')
    await turn(b, id, 'done')

    await stopped(b, [id])
    b.onSend = replyWith(b, 'start')
    await b.rec.client.request({ t: 'pause-resume' })
    await settled(b, id)
    assert.equal(last(b, id)!.state, 'resumed')
  })

  test('a later done counts only when the slot was idle before the delivery, with nothing to wake for', async () => {
    const b = await boot({ turnMs: 1_200 })
    const id = await agent(b, 'curto')
    // The agent may be waking to read its background agents' results: the resume takes it as stopped (a quiet screen), but a
    // `done` may then be that turn's.
    await stopped(b, [id])
    const a = inside(b).slotMap.get(id)!.attention
    Object.assign(a, { turn: 'busy', mainEnded: true, background: 0, wakeFrom: Date.now(), paintedAt: 0 })
    b.onSend = replyWith(b, 'done')
    await expectSkipped(b, id, 'a done of a slot that was waking')

    await waitUntil(() => a.turn === 'idle', 5_000, 'idle')
    await stopped(b, [id])
    await b.rec.client.request({ t: 'pause-resume' })
    await settled(b, id)
    assert.equal(last(b, id)!.state, 'resumed', 'a short turn left only its done')
  })

  test('the run that got the notice ended: skipped at once, and a later run confirms nothing', async () => {
    const b = await boot()
    const id = await agent(b, 'sai')
    await stopped(b, [id])
    b.onSend = (slotId) => { void b.rec.client.request({ t: 'stop', slotId }) }
    const t0 = Date.now()
    await b.rec.client.request({ t: 'pause-resume' })
    await settled(b, id)
    assert.ok(Date.now() - t0 < 8_000, 'it did not wait for the whole window')
    assert.deepEqual([last(b, id)!.state, last(b, id)!.skipReason], ['resume-skipped', IN_PANE])
    rmSync(echoLog(b.home, id) + '.ready', { force: true })
    b.onSend = undefined
    await b.rec.client.request({ t: 'start', slotId: id, choice: 'new' }) // the fake registers no session
    await waitUntil(() => existsSync(echoLog(b.home, id) + '.ready') && now(b, id)?.status === 'running', 30_000, 'running again')
    await turn(b, id, 'start')
    assert.equal(last(b, id)!.state, 'resume-skipped')
  })

  test('soul: its own busy event counts, the Enter heuristic does not', async () => {
    const b = await boot({ turnMs: 1_200 })
    const id = await agent(b, 'alma', 'soul')
    await stopped(b, [id])
    b.onSend = (slotId) => { setTimeout(() => b.rec.client.input(slotId, '\r'), 30) }
    await b.rec.client.request({ t: 'pause-resume' })
    await settled(b, id)
    assert.deepEqual([last(b, id)!.state, last(b, id)!.skipReason], ['resume-skipped', IN_PANE], 'an Enter is no report')
    assert.deepEqual(b.typed, [])

    appendFileSync(slotEventsPath(b.home, id), JSON.stringify({ ts: new Date().toISOString(), kind: 'turn', state: 'idle' }) + '\n')
    await waitUntil(() => now(b, id)?.turn !== 'busy', 10_000, 'idle by its own report')
    await stopped(b, [id])
    b.onSend = (slotId) => {
      setTimeout(() => appendFileSync(slotEventsPath(b.home, slotId), JSON.stringify({ ts: new Date().toISOString(), kind: 'turn', state: 'busy' }) + '\n'), 30)
    }
    await b.rec.client.request({ t: 'pause-resume' })
    await settled(b, id)
    assert.equal(last(b, id)!.state, 'resumed')
  })
})

describe('resume: no delivery, no other way', () => {
  test('no channel: the queued notice is taken back, and never goes later', async () => {
    const b = await boot()
    const id = await agent(b, 'sem-canal')
    await stopped(b, [id])
    b.channel = false
    await expectSkipped(b, id, 'no channel')
    assert.deepEqual(b.door.apiFor('pause', b.own).delivery.pending(id), [], 'nothing left in the queue')
    b.channel = true
    b.door.pauseReleased([id])
    await sleep(300)
    assert.deepEqual(b.sent, [])
  })

  test('refused, dropped, failed, unanswered, or without the extension: skipped with the same reason', async () => {
    const b = await boot({ turnMs: 1_200 })
    const id = await agent(b, 'recusas')
    const real = b.door.requestHandler.bind(b.door)
    type Answer = () => Promise<{ result?: unknown }>
    const cases: [string, Answer][] = [
      ['refused', async () => ({ result: { state: 'refused', reason: 'x' } })],
      ['dropped', async () => ({ result: { state: 'dropped' } })],
      ['an unknown answer', async () => ({})],
      ['an error', async () => { throw new Error('falhou') }],
      ['no answer at all', () => new Promise(() => {})],
    ]
    for (const [what, answer] of cases) {
      let asked = 0
      b.door.requestHandler = ((t: string) => (t !== 'ext-request' ? real(t) : async () => { asked++; return answer() })) as typeof b.door.requestHandler
      await stopped(b, [id])
      await expectSkipped(b, id, what)
      assert.equal(asked, 1, `${what}: asked once, never again`)
    }
    assert.deepEqual(b.sent, [])

    const bare = await boot({ extension: false })
    const other = await agent(bare, 'sem-extensao')
    await stopped(bare, [other])
    await expectSkipped(bare, other, 'no extension')
    assert.deepEqual(bare.sent, [])
  })
})

describe('resume: the queue and the requests', () => {
  test('what waited goes only after the confirmation, or once it gave up', async () => {
    const b = await boot({ turnMs: 1_500 })
    const probe = b.door.apiFor('probe', b.own).delivery
    const id = await agent(b, 'fila')
    for (const outcome of ['resumed', 'resume-skipped'] as const) {
      b.sent.length = 0
      b.onSend = undefined
      await stopped(b, [id])
      assert.equal((await probe.deliver(id, msg(`esperou ${outcome}`))).state, 'queued')
      await b.rec.client.request({ t: 'pause-resume' })
      await waitUntil(() => notices(b).length === 1, 5_000, 'the notice went')
      await sleep(300)
      assert.deepEqual(b.sent.map((s) => s.body), [NOTICE], 'the queue still waits')
      if (outcome === 'resumed') hook(b, id, 'start')
      await settled(b, id)
      assert.equal(last(b, id)!.state, outcome)
      await waitUntil(() => b.sent.length === 2, 5_000, 'the queue goes')
      assert.deepEqual(b.sent.map((s) => s.body), [NOTICE, `esperou ${outcome}`])
      if (outcome === 'resumed') await turn(b, id, 'done')
    }
  })

  test('one resume, one notice: a second request and a forged one add none; without a resume there is none', async () => {
    const b = await boot()
    const id = await agent(b, 'duas')
    const batch = await stopped(b, [id])
    const forge = async (): Promise<unknown> => (await b.rec.client.request({ t: 'ext-request', ext: 'pause', name: RESUME_NOTICE, args: { slotId: id, batchId: batch.id } })).result
    assert.equal((await forge() as { state: string }).state, 'refused', 'stopped, but nobody is resuming it')
    assert.deepEqual(b.sent, [])
    await b.rec.client.request({ t: 'pause-resume' })
    await assert.rejects(b.rec.client.request({ t: 'pause-resume' }), isErr('bad-request'))
    await waitUntil(() => b.sent.length === 1, 5_000, 'the notice went')
    assert.equal((await forge() as { state: string }).state, 'refused', 'already noticed')
    hook(b, id, 'start')
    await settled(b, id)
    assert.equal(last(b, id)!.state, 'resumed')
    assert.equal(b.sent.length, 1)
  })

  test('cancelled while waiting: never resumed, and a new pause of the same slot is its own', async () => {
    const b = await boot()
    const id = await agent(b, 'cancela')
    const old = await stopped(b, [id])
    await b.rec.client.request({ t: 'pause-resume' })
    await waitUntil(() => b.sent.length === 1, 5_000, 'the notice went')
    await b.rec.client.request({ t: 'pause-cancel' })
    assert.equal(await getBatch(b), null)
    const fresh = await stopped(b, [id])
    assert.notEqual(fresh.id, old.id)
    await sleep(500)
    assert.equal((await getBatch(b))!.id, fresh.id)
    assert.equal(entryOf(await getBatch(b), id)!.state, 'stopped', 'the old resume did not touch it')
    // The old resume is over: the new one is accepted, and gets its own notice and its own proof.
    b.onSend = replyWith(b, 'start')
    await b.rec.client.request({ t: 'pause-resume' })
    await settled(b, id)
    assert.equal(b.sent.length, 2)
    assert.ok(!b.events.some((x) => x.id === old.id && entryOf(x, id)!.state === 'resumed'), 'the cancelled one never became resumed')
    assert.equal(b.events.findLast((x) => x.id === old.id)!.state, 'closed')
  })
})

describe('a batch left with resume-skipped entries only', () => {
  test('holds nobody, keeps the whole note, survives a restart, and gives way to a new pause only when that one starts', async () => {
    const b = await boot({ turnMs: 800 })
    const id = await agent(b, 'geral')
    const idle = await agent(b, 'ociosa')
    const batch = await stoppedWithNote(b, id, HOSTILE)
    assert.equal(batch.scope, 'all')
    assert.equal(inside(b).pauseHolds(idle), true, 'the general pause holds the idle one while it lasts')
    b.released.length = 0
    await b.rec.client.request({ t: 'pause-resume' })
    await settled(b, id)
    await sleep(300)
    const left = (await getBatch(b))!
    assert.deepEqual([left.id, left.state, entryOf(left, id)!.note], [batch.id, 'paused', HOSTILE])
    assert.equal(entryOf(left, id)!.skipReason, IN_PANE)
    assert.ok(!('resuming' in entryOf(left, id)!), 'the mark is gone')
    assert.equal(b.events.at(-1)!.state, 'paused', 'the clients see it too')
    assert.deepEqual(b.released, ['*'], 'every queue let go, once')
    inside(b).rondaChannel.connected = () => true
    for (const x of [id, idle]) {
      assert.equal(inside(b).pauseHolds(x), false)
      assert.equal(inside(b).rondaBlocker(inside(b).slotMap.get(x)), undefined)
    }
    await turn(b, id, 'start')
    await sleep(300)
    assert.deepEqual(b.typed, [], 'the guard leaves it alone')
    await turn(b, id, 'done')
    await shut(b)

    for (const x of [id, idle]) rmSync(echoLog(b.home, x) + '.ready', { force: true })
    const c = await boot({ home: b.home, turnMs: 800 })
    assert.deepEqual(await getBatch(c), left, 'the same batch after the restart')
    assert.equal(inside(c).pauseHolds(id) || inside(c).pauseHolds(idle), false)
    for (const x of [id, idle]) await c.rec.client.request({ t: 'start', slotId: x, choice: 'new' })
    await waitUntil(() => [id, idle].every((x) => existsSync(echoLog(c.home, x) + '.ready') && now(c, x)?.status === 'running'), 30_000, 'running again')
    await assert.rejects(c.rec.client.request({ t: 'pause-start' }), isErr('bad-request'), 'nobody is working: refused')
    assert.deepEqual(await getBatch(c), left, 'the refused start kept the notes')
    const fresh = (await c.rec.client.request({ t: 'pause-start', slotIds: [idle] })).pause!
    assert.notEqual(fresh.id, batch.id, 'a new batch, not an addition')
    assert.deepEqual(fresh.entries.map((e) => e.slotId), [idle])
    assert.deepEqual(c.events.map((x) => [x.id, x.state]).slice(0, 2), [[batch.id, 'closed'], [fresh.id, 'paused']])
  })

  test('the person cancels it to close the notes', async () => {
    const b = await boot({ turnMs: 500 })
    const id = await agent(b, 'fecha')
    await stopped(b, [id])
    await expectSkipped(b, id, 'no turn')
    assert.equal((await b.rec.client.request({ t: 'pause-cancel' })).pause!.state, 'closed')
    assert.equal(await getBatch(b), null)
  })
})

test('a mark left by an earlier run sends nothing, is dropped, and the batch is not stuck resuming', async () => {
  const b = await boot()
  const id = await agent(b, 'sobra')
  const batch = await stopped(b, [id])
  await shut(b)
  const disk = JSON.parse(readFileSync(pausePath(b.home), 'utf8')) as PauseBatch
  disk.state = 'resuming'
  Object.assign(disk.entries[0]!, { resuming: { at: new Date().toISOString(), until: new Date(Date.now() + 60_000).toISOString() } })
  writeFileSync(pausePath(b.home), JSON.stringify(disk))
  await sleep(20)

  const c = await boot({ home: b.home })
  const answer = (await c.rec.client.request({ t: 'ext-request', ext: 'pause', name: RESUME_NOTICE, args: { slotId: id, batchId: batch.id } })).result as { state: string }
  assert.equal(answer.state, 'refused')
  assert.deepEqual(c.sent, [])
  const got = (await getBatch(c))!
  assert.deepEqual([got.state, got.entries[0]!.state, 'resuming' in got.entries[0]!], ['paused', 'stopped', false])
  await waitUntil(() => !readFileSync(pausePath(c.home), 'utf8').includes('"until"'), 5_000, 'gone from the disk')
})
