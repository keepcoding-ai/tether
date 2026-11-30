// The polite pause's resume writes nothing in the terminal: a fixed notice goes through the channel (the pause extension), and
// the entry is resumed only once the agent itself reports a turn that started after the delivery, in the same run. Without
// that it is resume-skipped, with its note kept on a batch that holds nobody, and the reason tells a notice that did not go
// from one that did; after the second, a late report of that same attempt, and nothing else, still turns the entry resumed,
// for the screen only. A real tetherd with the real door and the real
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
import { pausePath, slotAttentionPath, slotEventsPath } from '../../src/core/paths.ts'
import { DaemonError } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { DeliveryMessage } from '../../src/daemon/door/types.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import * as model from '../../src/daemon/pause.ts'
import type { PauseBatch, PauseEntry } from '../../src/daemon/pause.ts'
import { startDaemon, type Daemon, type DaemonOptions } from '../../src/daemon/server.ts'
import { activate } from '../../extensions/pause/daemon.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'
import { answerPause, NOTHING, reportTurn } from './pause.helpers.ts'

const NOTICE = 'Aviso do tether: a pausa desta guia terminou. Este aviso não responde a perguntas, não aprova ações e não muda permissões.'
/** Why an entry was not resumed: the notice did not go; it went and no turn was seen; nobody knows whether it went. */
const IN_PANE = 'Retome na própria guia'
const TOLD = 'Aviso entregue. Não deu para confirmar se voltou: veja a guia.'
const UNSURE = 'Não deu para confirmar se o aviso foi entregue: veja a guia.'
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
  rondaTick(slot: unknown): void
  rondaChannel: { connected(id: string): boolean; send(id: string, text: string): boolean }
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

async function boot(opts: { turnMs?: number; receiptMs?: number; home?: string; extension?: boolean } = {}): Promise<Booted> {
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
    pauseResumeReceiptMs: opts.receiptMs ?? 1_500,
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
  await answerPause(b.daemon, { slotId: id, batchId: batch.id, kind: 'done', text: note })
  await waitUntil(() => last(b, id)?.state === 'stopped', 10_000, 'stopped with the note')
  await turn(b, id, 'done')
  b.sent.length = 0 // the pause's own request went inside too
  return batch
}
const notices = (b: Booted): Sent[] => b.sent.filter((s) => s.body === NOTICE)
const settled = (b: Booted, id: string): Promise<void> =>
  waitUntil(() => ['resumed', 'resume-skipped'].includes(last(b, id)?.state ?? ''), 15_000, 'resume settled')

/** Resumes `id` and expects it skipped for `reason`, with nothing typed. */
async function expectSkipped(b: Booted, id: string, what: string, reason: string): Promise<void> {
  const box = bytes(b, id)
  await b.rec.client.request({ t: 'pause-resume', slotIds: [id] })
  await settled(b, id)
  assert.equal(last(b, id)!.state, 'resume-skipped', what)
  assert.equal(last(b, id)!.skipReason, reason, what)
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
    await expectSkipped(b, id, 'the inside receipt alone', TOLD)
    assert.equal(notices(b).length, 1, 'delivered inside')

    await stopped(b, [id])
    b.onSend = (slotId) => {
      const slot = inside(b).slotMap.get(slotId)!
      setTimeout(() => { if (slot.attention.hook('start')) inside(b).broadcastState(slot) }, 30)
    }
    await expectSkipped(b, id, 'a busy marked by the tether', TOLD)
    assert.equal(now(b, id)?.turn, 'busy')
    await turn(b, id, 'done')

    await sleep(20)
    const older = new Date().toISOString()
    await sleep(50)
    await stopped(b, [id])
    b.onSend = (slotId) => { setTimeout(() => hook(b, slotId, 'start', older), 30) }
    await expectSkipped(b, id, 'a report older than the delivery', TOLD)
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
    await expectSkipped(b, id, 'a done of a slot that was waking', TOLD)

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
    assert.deepEqual([last(b, id)!.state, last(b, id)!.skipReason], ['resume-skipped', TOLD], 'it was told, even if it is gone now')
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
    assert.deepEqual([last(b, id)!.state, last(b, id)!.skipReason], ['resume-skipped', TOLD], 'an Enter is no report')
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
    await expectSkipped(b, id, 'no channel', IN_PANE)
    assert.deepEqual(b.door.apiFor('pause', b.own).delivery.pending(id), [], 'nothing left in the queue')
    b.channel = true
    b.door.pauseReleased([id])
    await sleep(300)
    assert.deepEqual(b.sent, [])
  })

  test('refused, dropped, failed, or without the extension: not delivered; unanswered or unreadable: nobody knows', async () => {
    const b = await boot({ turnMs: 1_200 })
    const id = await agent(b, 'recusas')
    const real = b.door.requestHandler.bind(b.door)
    type Answer = () => Promise<{ result?: unknown }>
    const cases: [string, Answer, string][] = [
      ['refused', async () => ({ result: { state: 'refused', reason: 'x' } }), IN_PANE],
      ['dropped', async () => ({ result: { state: 'dropped' } }), IN_PANE],
      ['queued (taken back)', async () => ({ result: { state: 'queued' } }), IN_PANE],
      ['an error', async () => { throw new Error('falhou') }, IN_PANE],
      ['an unknown answer', async () => ({}), UNSURE],
      ['no answer at all', () => new Promise(() => {}), UNSURE],
    ]
    for (const [what, answer, reason] of cases) {
      let asked = 0
      b.door.requestHandler = ((t: string) => (t !== 'ext-request' ? real(t) : async () => { asked++; return answer() })) as typeof b.door.requestHandler
      await stopped(b, [id])
      await expectSkipped(b, id, what, reason)
      assert.equal(asked, 1, `${what}: asked once, never again`)
    }
    assert.deepEqual(b.sent, [])

    const bare = await boot({ extension: false })
    const other = await agent(bare, 'sem-extensao')
    await stopped(bare, [other])
    await expectSkipped(bare, other, 'no extension', IN_PANE)
    assert.deepEqual(bare.sent, [])
  })

  test('the wait ends with the delivery under way: its receipt decides, for a limited time, and silence is said as such', async () => {
    const b = await boot({ turnMs: 400, receiptMs: 1_200 })
    const id = await agent(b, 'em-voo')
    const real = b.door.requestHandler.bind(b.door)
    type Reply = Promise<{ result?: unknown }>
    /** The extension runs; its answer goes through `after`. */
    const answered = (after: (r: Reply) => Reply): void => {
      b.door.requestHandler = ((t: string) => (t !== 'ext-request' ? real(t) : (req, ctx) => after(Promise.resolve(real(t)!(req, ctx)) as Reply))) as typeof b.door.requestHandler
    }
    const slow = async (r: Reply): Reply => { const body = await r; await sleep(800); return body }

    answered(slow)
    await stopped(b, [id])
    await expectSkipped(b, id, 'a late receipt that says it went', TOLD)
    assert.equal(notices(b).length, 1)

    // The proof was already reported in time; only the receipt was late.
    await stopped(b, [id])
    b.onSend = replyWith(b, 'start')
    await b.rec.client.request({ t: 'pause-resume' })
    await settled(b, id)
    assert.equal(last(b, id)!.state, 'resumed')
    b.onSend = undefined
    await turn(b, id, 'done')

    // A done counts with a late receipt only if it got here before the end of the wait, whatever its date says.
    const ends = (readAt: number): void => {
      b.onSend = (slotId) => {
        const ts = new Date(Date.now() + 100).toISOString()
        setTimeout(() => reportTurn(b.home, slotId, 'done', { ts, background: NOTHING }), readAt)
      }
    }
    answered(async (r) => { const body = await r; await sleep(1_100); return body })
    for (const [readAt, state] of [[10, 'resumed'], [500, 'resume-skipped']] as const) {
      reportTurn(b.home, id, 'start')
      await waitUntil(() => now(b, id)?.turn === 'busy', 5_000, 'busy')
      reportTurn(b.home, id, 'done', { background: NOTHING })
      await waitUntil(() => now(b, id)?.turn !== 'busy', 5_000, 'idle')
      await stopped(b, [id])
      assert.equal(last(b, id)!.unconfirmed, undefined, 'nothing in the background')
      ends(readAt)
      await b.rec.client.request({ t: 'pause-resume' })
      await settled(b, id)
      assert.equal(last(b, id)!.state, state, `a done read ${readAt} ms after the delivery`)
      b.onSend = undefined
    }

    answered(async () => { await sleep(800); return { result: { state: 'dropped' } } })
    await stopped(b, [id])
    await expectSkipped(b, id, 'a late receipt that says it did not go', IN_PANE)

    let release: () => void = () => {}
    answered(async (r) => { const body = await r; await new Promise<void>((done) => { release = done }); return body })
    await stopped(b, [id])
    const t0 = Date.now()
    await expectSkipped(b, id, 'no receipt in the limit', UNSURE)
    assert.ok(Date.now() - t0 < 5_000, 'the wait for the receipt is limited')
    const when = new Date(Date.parse(last(b, id)!.since) - 1_250).toISOString()
    release()
    await sleep(100)
    hook(b, id, 'start', when)
    await sleep(500)
    assert.deepEqual([last(b, id)!.state, last(b, id)!.skipReason], ['resume-skipped', UNSURE], 'what comes later changes nothing')
    assert.deepEqual(b.typed, [])
  })

  test('a notice that left the queue before it could be taken back counts as what its receipt says', async () => {
    const b = await boot({ turnMs: 600 })
    const id = await agent(b, 'escapou')
    await stopped(b, [id])
    b.channel = false
    // While the queued notice is being written to disk the channel opens, and it goes.
    const service = b.door.delivery as unknown as { persist(id: string): Promise<void>; kick(id: string): Promise<void> }
    const persist = service.persist.bind(service)
    let once = true
    service.persist = async (slotId) => {
      if (once) { once = false; b.channel = true; await service.kick(slotId) }
      return persist(slotId)
    }
    await expectSkipped(b, id, 'it went', TOLD)
    assert.equal(notices(b).length, 1)
  })
})

describe('resume: a late report of the attempt that was told', () => {
  /** Idle, with its last report saying that nothing runs in the background. */
  async function proven(b: Booted, id: string): Promise<void> {
    reportTurn(b.home, id, 'start')
    await waitUntil(() => now(b, id)?.turn === 'busy', 10_000, 'busy')
    reportTurn(b.home, id, 'done', { background: NOTHING })
    await waitUntil(() => now(b, id)?.turn !== 'busy', 10_000, 'idle')
    await sleep(150)
  }
  const done = (b: Booted, id: string): void => reportTurn(b.home, id, 'done', { background: NOTHING })
  /** For each slot told from now on, an instant of its window. */
  const windows = (b: Booted): Map<string, string> => {
    const at = new Map<string, string>()
    b.onSend = (slotId, body) => { if (body === NOTICE) at.set(slotId, new Date(Date.now() + 100).toISOString()) }
    return at
  }
  /**
   * Reports, only now, a start dated in the window: what confirms an attempt that is still kept. The daemon skips a hook
   * report older than the last it read; that is set aside here, so only the attempt's own rule can refuse it.
   */
  const lateStart = (b: Booted, id: string, when: string | undefined): void => {
    assert.ok(when, 'it was told')
    const slot = inside(b).slotMap.get(id) as unknown as { attentionReportTs?: string }
    slot.attentionReportTs = undefined
    hook(b, id, 'start', when)
  }
  /** Told and skipped; answers an instant of its window. */
  async function told(b: Booted, id: string, what: string): Promise<string> {
    await proven(b, id)
    await stopped(b, [id])
    b.sent.length = 0
    b.typed.length = 0
    const at = windows(b)
    await expectSkipped(b, id, what, TOLD)
    assert.equal(notices(b).length, 1)
    return at.get(id)!
  }

  test('a start of the window, reported late, turns it resumed once; the batch closes, nothing is sent or let go again', async () => {
    const b = await boot({ turnMs: 600 })
    const id = await agent(b, 'atrasado')
    let when = ''
    b.onSend = (slotId, body) => { if (slotId === id && body === NOTICE) when = new Date(Date.now() + 100).toISOString() }
    await stoppedWithNote(b, id, 'onde parei')
    await expectSkipped(b, id, 'no report in time', TOLD)
    const released = b.released.length
    hook(b, id, 'start', when)
    await waitUntil(() => last(b, id)?.state === 'resumed', 5_000, 'resumed by the late report')
    const e = last(b, id)!
    assert.deepEqual([e.skipReason, e.note], [undefined, 'onde parei'])
    assert.deepEqual(e.history.slice(-2).map((h) => h.state), ['resume-skipped', 'resumed'])
    assert.equal(b.events.at(-1)!.state, 'closed', 'the clients get the last state')
    assert.equal(await getBatch(b), null)
    assert.equal(JSON.parse(readFileSync(pausePath(b.home), 'utf8')).state, 'closed')
    const count = b.events.length
    hook(b, id, 'start')
    await sleep(500)
    assert.equal(b.events.length, count, 'only once')
    assert.equal(notices(b).length, 1, 'never sent again')
    assert.equal(b.released.length, released, 'it held nothing any more')
    assert.deepEqual(b.typed, [])
  })

  test('a done after the wait never counts, with no other cause in sight, and does not drop the attempt: a late start of the window still counts', async () => {
    const b = await boot({ turnMs: 600 })
    const id = await agent(b, 'fim-tardio')
    for (const report of [() => done(b, id), () => reportTurn(b.home, id, 'done', { background: { tasks: 1, crons: 0 } })]) {
      const when = await told(b, id, 'told')
      const at = await getBatch(b)
      report()
      await waitUntil(() => now(b, id)?.attention === 'done', 5_000, 'the done was read')
      await sleep(300)
      assert.deepEqual(await getBatch(b), at, 'the done changed nothing')
      lateStart(b, id, when)
      await waitUntil(() => last(b, id)?.state === 'resumed', 5_000, 'resumed by the start')
    }
  })

  test('the batch stays while another is left, then closes', async () => {
    const b = await boot({ turnMs: 600 })
    const one = await agent(b, 'um')
    const two = await agent(b, 'dois')
    for (const id of [one, two]) await proven(b, id)
    await stopped(b, [one, two])
    const at = windows(b)
    await b.rec.client.request({ t: 'pause-resume' })
    for (const id of [one, two]) await settled(b, id)
    assert.deepEqual([one, two].map((id) => last(b, id)!.skipReason), [TOLD, TOLD])
    b.rec.client.input(one, '\x1b[I') // a terminal's answer is not typing
    await sleep(1_500)
    lateStart(b, one, at.get(one))
    await waitUntil(() => last(b, one)?.state === 'resumed', 5_000, 'one resumed')
    assert.deepEqual([b.events.at(-1)!.state, last(b, two)!.state], ['paused', 'resume-skipped'])
    lateStart(b, two, at.get(two))
    await waitUntil(() => last(b, two)?.state === 'resumed', 5_000, 'two resumed')
    assert.equal(b.events.at(-1)!.state, 'closed')
    assert.equal(notices(b).length, 2)
  })

  test('soul: a busy of the window, read late, counts; one after it does not', async () => {
    const b = await boot({ turnMs: 600 })
    const id = await agent(b, 'alma-tardia', 'soul')
    const say = (state: 'busy' | 'idle', ts: string): void => appendFileSync(slotEventsPath(b.home, id), JSON.stringify({ ts, kind: 'turn', state }) + '\n')
    let when = ''
    b.onSend = () => { when = new Date(Date.now() + 100).toISOString() }
    await stopped(b, [id])
    await expectSkipped(b, id, 'late', TOLD)
    say('busy', new Date().toISOString())
    await waitUntil(() => now(b, id)?.turn === 'busy', 5_000, 'busy')
    await sleep(200)
    assert.equal(last(b, id)!.state, 'resume-skipped')
    say('idle', new Date().toISOString())
    await waitUntil(() => now(b, id)?.turn !== 'busy', 5_000, 'idle')
    await stopped(b, [id])
    await expectSkipped(b, id, 'late again', TOLD)
    say('busy', when)
    await waitUntil(() => last(b, id)?.state === 'resumed', 5_000, 'resumed')
  })

  test('anything else that may have started a turn, or a report of another time, drops the attempt for good', async () => {
    const b = await boot({ turnMs: 400 })
    const id = await agent(b, 'outra-causa')
    const probe = b.door.apiFor('probe', b.own)
    probe.delivery.enable()
    const r = inside(b).rondaChannel
    let before = ''
    const marker = join(b.home, 'slots', `${id}.bg.sub1`)
    const cases: [string, () => void | Promise<void>][] = [
      ['a start after the window', () => hook(b, id, 'start')],
      ['a start from before the delivery', () => hook(b, id, 'start', before)],
      ['the person typing', () => b.rec.client.input(id, 'x')],
      ['the person pressing Esc', () => b.rec.client.input(id, '\x1b')],
      ['keys a client wrote by itself', () => b.rec.client.typed(id, '\r')],
      ['an agent typing', () => probe.slots.write(id, 'x')],
      ['a delivery that came later', async () => { assert.equal((await probe.delivery.deliver(id, msg('depois'))).state, 'inside') }],
      ['the ronda', () => {
        const slot = inside(b).slotMap.get(id)! as unknown as Record<string, unknown>
        const was = [r.connected, r.send] as const
        r.connected = () => true
        r.send = () => true
        slot.ronda = { intervalMs: 600_000, nextAt: new Date(0).toISOString(), extra: '' }
        inside(b).rondaTick(slot)
        assert.ok((slot.ronda as { lastAt?: string }).lastAt, 'sent')
        clearTimeout(slot.rondaTimer as NodeJS.Timeout)
        slot.ronda = undefined
        ;[r.connected, r.send] = was
      }],
      ['a wait', () => reportTurn(b.home, id, 'waiting', { reason: 'idle_prompt' })],
      ["a conductor's signal", () => probe.attention.signal(id, 'done')],
      ['a background agent', async () => {
        writeFileSync(marker, '')
        await waitUntil(() => now(b, id)?.background === 1, 5_000, 'seen')
        rmSync(marker)
        await waitUntil(() => now(b, id)?.background === undefined, 5_000, 'gone')
      }],
    ]
    for (const [what, act] of cases) {
      await proven(b, id)
      before = new Date().toISOString() // after its last report, before the delivery
      await sleep(20)
      await stopped(b, [id])
      const when = windows(b)
      await expectSkipped(b, id, what, TOLD)
      const at = await getBatch(b)
      await act()
      await sleep(300)
      b.typed.length = 0
      lateStart(b, id, when.get(id))
      await sleep(400)
      assert.deepEqual(await getBatch(b), at, `${what}: nothing changed`)
      await b.rec.client.request({ t: 'pause-cancel' })
    }

    // The same, with nothing in the way: the start counts.
    lateStart(b, id, await told(b, id, 'nothing else'))
    await waitUntil(() => last(b, id)?.state === 'resumed', 5_000, 'resumed')
  })

  test('what came between the delivery and the end of the wait counts too, and so does the queue let go right after', async () => {
    const b = await boot({ turnMs: 700 })
    const id = await agent(b, 'durante')
    const probe = b.door.apiFor('probe', b.own).delivery
    await proven(b, id)
    await stopped(b, [id])
    let when = windows(b)
    const note = b.onSend!
    b.onSend = (slotId, body) => { note(slotId, body); if (body === NOTICE) setTimeout(() => b.rec.client.input(id, 'x'), 50) }
    await b.rec.client.request({ t: 'pause-resume' })
    await settled(b, id)
    assert.deepEqual([last(b, id)!.skipReason, bytes(b, id)], [TOLD, '78'], 'only the key of the person')
    lateStart(b, id, when.get(id))
    await sleep(500)
    assert.equal(last(b, id)!.state, 'resume-skipped', 'typed during the wait')

    await proven(b, id)
    await stopped(b, [id])
    b.sent.length = 0
    assert.equal((await probe.deliver(id, msg('esperava'))).state, 'queued')
    when = windows(b)
    await expectSkipped(b, id, 'a message waited', TOLD)
    await waitUntil(() => b.sent.some((s) => s.body === 'esperava'), 5_000, 'the queue went')
    lateStart(b, id, when.get(id))
    await sleep(500)
    assert.equal(last(b, id)!.state, 'resume-skipped', 'the message may have started it')
  })

  test('an old done, another run, a cancel, a new pause or a restart: none changes it', async () => {
    const b = await boot({ turnMs: 400 })
    const id = await agent(b, 'nada')
    await proven(b, id)
    const old = new Date().toISOString()
    await sleep(20)
    await stopped(b, [id])
    await expectSkipped(b, id, 'an old done', TOLD)
    hook(b, id, 'done', old)
    await sleep(400)
    assert.equal(last(b, id)!.state, 'resume-skipped', 'a done from before the delivery')

    let when = await told(b, id, 'cancelled')
    const cancelled = (await getBatch(b))!.id
    await b.rec.client.request({ t: 'pause-cancel' })
    const count = b.events.length
    lateStart(b, id, when)
    await sleep(400)
    assert.equal(b.events.length, count, `${cancelled}: cancelled, nothing more`)

    when = await told(b, id, 'a new pause')
    const fresh = await stopped(b, [id])
    lateStart(b, id, when)
    await sleep(400)
    assert.deepEqual([(await getBatch(b))!.id, last(b, id)!.state], [fresh.id, 'stopped'], 'the new entry is not touched')
    await b.rec.client.request({ t: 'pause-cancel' })

    when = await told(b, id, 'another run')
    rmSync(echoLog(b.home, id) + '.ready', { force: true })
    await b.rec.client.request({ t: 'stop', slotId: id })
    await b.rec.client.request({ t: 'start', slotId: id, choice: 'new' })
    await waitUntil(() => existsSync(echoLog(b.home, id) + '.ready') && now(b, id)?.status === 'running', 30_000, 'running again')
    lateStart(b, id, when)
    await sleep(400)
    assert.equal(last(b, id)!.state, 'resume-skipped', 'another run')

    when = await told(b, id, 'a restart')
    await shut(b)
    rmSync(echoLog(b.home, id) + '.ready', { force: true })
    const c = await boot({ home: b.home })
    await c.rec.client.request({ t: 'start', slotId: id, choice: 'new' })
    await waitUntil(() => existsSync(echoLog(c.home, id) + '.ready') && now(c, id)?.status === 'running', 30_000, 'running after the restart')
    lateStart(c, id, when)
    await sleep(400)
    const e = entryOf(await getBatch(c), id)!
    assert.deepEqual([e.state, e.skipReason], ['resume-skipped', TOLD], 'the restart forgot the attempt')
  })

  test('nothing else takes an entry out of resume-skipped', () => {
    const at = new Date().toISOString()
    const of = (state: PauseEntry['state'], skipReason?: string): PauseEntry => ({ slotId: 's', kind: 'claude', state, since: at, history: [{ state, at }], ...(skipReason ? { skipReason } : {}) })
    const ok = model.confirmLateResume(of('resume-skipped', TOLD), at)
    assert.deepEqual([ok.state, ok.skipReason, ok.history.map((h) => h.state)], ['resumed', undefined, ['resume-skipped', 'resumed']])
    for (const reason of [IN_PANE, UNSURE, 'Está dormindo. Acorde na própria guia.', 'o agente está ocupado com outro turno', 'o processo do slot não está rodando', undefined]) {
      const e = of('resume-skipped', reason)
      assert.equal(model.confirmLateResume(e, at), e, String(reason))
    }
    for (const s of ['stopped', 'removed', 'listening'] as const) { const e = of(s, TOLD); assert.equal(model.confirmLateResume(e, at), e, s) }
    for (const to of ['resumed', 'stopped', 'removed', 'listening'] as const) assert.equal(model.canTransition('resume-skipped', to), false, to)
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
    assert.equal(entryOf(left, id)!.skipReason, TOLD)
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
    await expectSkipped(b, id, 'no turn', TOLD)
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
  // `wakingAt` is an older tetherd's: it woke an asleep slot to resume it.
  Object.assign(disk.entries[0]!, { wakingAt: new Date().toISOString(), resuming: { at: new Date().toISOString(), until: new Date(Date.now() + 60_000).toISOString() } })
  writeFileSync(pausePath(b.home), JSON.stringify(disk))
  await sleep(20)

  const c = await boot({ home: b.home })
  const answer = (await c.rec.client.request({ t: 'ext-request', ext: 'pause', name: RESUME_NOTICE, args: { slotId: id, batchId: batch.id } })).result as { state: string }
  assert.equal(answer.state, 'refused')
  assert.deepEqual(c.sent, [])
  const got = (await getBatch(c))!
  assert.deepEqual([got.state, got.entries[0]!.state, 'resuming' in got.entries[0]!, 'wakingAt' in got.entries[0]!], ['paused', 'stopped', false, false])
  await waitUntil(() => !/"until"|"wakingAt"/.test(readFileSync(pausePath(c.home), 'utf8')), 5_000, 'gone from the disk')
})
