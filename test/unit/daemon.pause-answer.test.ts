// The answers to the polite pause and the proof of a stop, in the daemon. An answer (ack, done, more) counts only through the
// pause extension, from the slot whose run proved itself; a line in the report file moves nothing but the `delivered` label.
// A stop is confirmed only by the agent's own report of a turn's end that says nothing runs in the background, in the same
// run and since the entry was born; anything else leaves the entry marked `unconfirmed`. A real tetherd on a test home and
// test pipe, with fake agents and the fake keys of their launches; no real agent, home, pipe or tetherd is touched.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { cmdPause } from '../../src/cli/pause.ts'
import { pausePath, slotAnswerPath, slotEventsPath, slotPauseReportPath, slotsDir } from '../../src/core/paths.ts'
import { readRun, writeRun } from '../../src/core/store.ts'
import { parseAttentionReport } from '../../src/daemon/attention.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { PauseBatch, PauseEntry } from '../../src/daemon/pause.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { activate } from '../../extensions/pause/daemon.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'
import { answerPause, NOTHING, reportTurn, tryAnswer, type Answered } from './pause.helpers.ts'

// Exits by itself, with code 0, once `<log>.exit` exists.
const FAKE_AGENT = String.raw`
const fs = require('node:fs')
process.stdout.write('READY\r\n')
if (process.stdin.setRawMode) process.stdin.setRawMode(true)
process.stdin.on('data', (d) => fs.appendFileSync(process.env.ECHO_LOG, d.toString()))
fs.writeFileSync(process.env.ECHO_LOG + '.ready', '')
setInterval(() => { if (fs.existsSync(process.env.ECHO_LOG + '.exit')) process.exit(0) }, 100)
`

type Entry = PauseEntry & { unconfirmed?: string }
interface Booted { home: string; daemon: Daemon; rec: Recorder; door: DoorHost; own: DisposableStore; logs: string[]; keys: Map<string, string> }

/** The daemon's private parts these tests reach. */
interface SlotInside { pty: unknown; attention: { wakeFrom: number | undefined; hook(kind: string): boolean } }
interface Inside {
  slotMap: Map<string, SlotInside>
  scheduleWake(slot: unknown): void
  broadcastState(slot: unknown): void
  paneExit(slot: unknown, exit: { exitCode: number }): void
}
const inside = (b: Booted): Inside => b.daemon as unknown as Inside

const homes: string[] = []
const booted: Booted[] = []
// The fake is `node <script>`: the door's channel flag would be read by node, so the engines' channel args stay off here.
const contributions = ['claude', 'soul'].map((n) => agentRegistry.get(n)! as { channels?: AgentContribution['channels'] })
const saved = contributions.map((c) => c.channels)

const echoLog = (home: string, slotId: string): string => join(home, `echo-${slotId}.log`)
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

async function boot(existing?: string): Promise<Booted> {
  const home = existing ?? tempHome()
  if (!existing) { homes.push(home); writeFileSync(join(home, 'fake-agent.cjs'), FAKE_AGENT) }
  const logs: string[] = []
  const keys = new Map<string, string>()
  const door = new DoorHost({ log: (m) => logs.push(m) })
  // The key each launch gets: what the agent of that slot would have in its environment.
  const issue = door.slotKeys.issue.bind(door.slotKeys)
  door.slotKeys.issue = (slotId) => { const key = issue(slotId); keys.set(slotId, key); return key }
  const own = new DisposableStore()
  const api = { ...door.apiFor('pause', own), id: 'pause', home, io: fsIo, log: (m: string) => logs.push(m) } as unknown as TetherDaemon
  for (const d of activate(api)) own.add(d)
  const daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fakeOf(home, 'claude'), soul: fakeOf(home, 'soul') }, channelOf: () => undefined, door, log: (m) => logs.push(m) })
  const rec = await Recorder.connect(daemon.pipe)
  const b = { home, daemon, rec, door, own, logs, keys }
  booted.push(b)
  return b
}

async function shut(b: Booted, hard = false): Promise<void> {
  if (b.own.isDisposed) return
  await b.door.delivery.flush().catch(() => {})
  b.own.dispose()
  b.door.delivery.dispose()
  b.rec.close()
  if (hard) await b.daemon.abandon()
  else await b.daemon.close()
  await b.door.mcp.close()
}

const now = (b: Booted, id: string) => b.daemon.slots().find((s) => s.slotId === id)
const batchNow = async (b: Booted): Promise<PauseBatch | null> => (await b.rec.client.request({ t: 'pause-get' })).pause ?? null
const entryNow = async (b: Booted, id: string): Promise<Entry> => {
  const e = (await batchNow(b))?.entries.find((x) => x.slotId === id)
  assert.ok(e, `entry of ${id}`)
  return e as Entry
}
/** Waits for the entry as the daemon has it now; the last one seen goes into the failure. */
async function until(b: Booted, id: string, pred: (e: Entry) => boolean, what: string, ms = 5_000): Promise<Entry> {
  for (const end = Date.now() + ms; ;) {
    const e = await entryNow(b, id)
    if (pred(e)) return e
    if (Date.now() > end) assert.fail(`${what}: ${JSON.stringify({ state: e.state, unconfirmed: e.unconfirmed, background: e.background, note: e.note })}`)
    await sleep(50)
  }
}
const live = (e: Entry): boolean => ['listening', 'delivered', 'preparing'].includes(e.state)
const line = (b: Booted, id: string, l: Record<string, unknown> | string): void => {
  appendFileSync(slotPauseReportPath(b.home, id), (typeof l === 'string' ? l : JSON.stringify({ ts: new Date().toISOString(), ...l })) + '\n')
}

async function agent(b: Booted, name: string, kind: 'claude' | 'soul' = 'claude'): Promise<string> {
  const id = (await b.rec.client.request({ t: 'create', kind, cwd: b.home, name, start: true })).slot!.slotId
  await waitUntil(() => existsSync(echoLog(b.home, id) + '.ready') && now(b, id)?.status === 'running', 30_000, `${name} running`)
  return id
}

async function turn(b: Booted, id: string, kind: 'start' | 'done', more?: Record<string, unknown>): Promise<void> {
  reportTurn(b.home, id, kind, more)
  await waitUntil(() => (now(b, id)?.turn === 'busy') === (kind === 'start'), 10_000, `turn ${kind}`)
}

/** A new batch over agents mid-turn (any earlier batch is dropped). */
async function pause(b: Booted, ids: string[], opts: { deadlineMs?: number; release?: boolean } = {}): Promise<PauseBatch> {
  if (await batchNow(b)) await b.rec.client.request({ t: 'pause-cancel' })
  for (const id of ids) if (now(b, id)?.turn !== 'busy') await turn(b, id, 'start')
  const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: ids, deadlineMs: opts.deadlineMs ?? 600_000, ...(opts.release ? { release: true } : {}) })).pause!
  for (const id of ids) assert.equal(batch.entries.find((e) => e.slotId === id)?.state, 'listening')
  return batch
}

/** The CLI, against this daemon, with the environment given. */
async function cli(b: Booted, args: string[], env: Record<string, string>): Promise<{ code: number; out: string; err: string }> {
  let out = ''
  let err = ''
  const io = { out: (t: string) => { out += t }, err: (t: string) => { err += t }, env: { TETHER_HOME: b.home, ...env }, connect: () => DaemonClient.open(b.daemon.pipe, 'cli') }
  try {
    return { code: await cmdPause(args, io), out, err }
  } catch (e) {
    return { code: 2, out, err: (e as Error).message }
  }
}

let b: Booted
let a1: string
let a2: string
before(async () => {
  for (const c of contributions) c.channels = () => []
  b = await boot()
  a1 = await agent(b, 'um')
  a2 = await agent(b, 'dois')
})
after(async () => {
  for (const x of booted) await shut(x)
  for (const h of homes) await removeHome(h)
  contributions.forEach((c, i) => { c.channels = saved[i] })
})

describe('who may answer', () => {
  test('one agent cannot answer for another by the CLI; its own key answers for itself only', async () => {
    await pause(b, [a1, a2])
    const k1 = b.keys.get(a1)!
    const k2 = b.keys.get(a2)!
    const before = await entryNow(b, a2)
    const tries: [string, string[], Record<string, string>][] = [
      ['--slot', ['done', 'x', '--slot', a2], { TETHER_SLOT_ID: a1, TETHER_SLOT_KEY: k1 }],
      ['--slot=', ['more', '5', 'x', `--slot=${a2}`], { TETHER_SLOT_ID: a1, TETHER_SLOT_KEY: k1 }],
      ['another slot id, its own key', ['done', 'x'], { TETHER_SLOT_ID: a2, TETHER_SLOT_KEY: k1 }],
      ['no key', ['ack', 'x'], { TETHER_SLOT_ID: a2 }],
      ['a wrong key', ['more', '5', 'x'], { TETHER_SLOT_ID: a2, TETHER_SLOT_KEY: 'chave-falsa-de-teste' }],
    ]
    for (const [what, args, env] of tries) {
      const r = await cli(b, args, env)
      assert.notEqual(r.code, 0, what)
      assert.doesNotMatch(r.out + r.err, /Anotado/, what)
      for (const key of [k1, k2, 'chave-falsa-de-teste']) assert.ok(!(r.out + r.err).includes(key), `${what}: no key shown`)
    }
    await sleep(400)
    assert.deepEqual(await entryNow(b, a2), before, 'the other did not move')
    assert.equal((await entryNow(b, a1)).state, 'listening', 'nor did the caller')
    for (const id of [a1, a2]) assert.equal(existsSync(slotPauseReportPath(b.home, id)), false, 'nothing in the file')

    const ok = await cli(b, ['ack', 'fechando', 'o', 'teste'], { TETHER_SLOT_ID: a2, TETHER_SLOT_KEY: k2 })
    assert.equal(ok.code, 0, ok.err)
    assert.match(ok.out, /Anotado/)
    assert.ok(!(ok.out + ok.err).includes(k2))
    const mine = await entryNow(b, a2)
    assert.deepEqual([mine.state, mine.phrase], ['preparing', 'fechando o teste'])
    assert.equal((await entryNow(b, a1)).state, 'listening')
    assert.equal(JSON.parse(readFileSync(pausePath(b.home), 'utf8')).entries.find((e: PauseEntry) => e.slotId === a2).state, 'preparing', 'on disk before the answer')
    assert.equal(existsSync(slotPauseReportPath(b.home, a2)), false, 'the report file is not written')
    assert.ok(!b.logs.some((l) => l.includes(k1) || l.includes(k2)), 'no key in the log')
  })

  test('the key of an ended run answers nothing', async () => {
    const id = await agent(b, 'reiniciada')
    const old = b.keys.get(id)!
    rmSync(echoLog(b.home, id) + '.ready')
    await b.rec.client.request({ t: 'stop', slotId: id })
    await b.rec.client.request({ t: 'start', slotId: id, choice: 'new' })
    await waitUntil(() => existsSync(echoLog(b.home, id) + '.ready') && now(b, id)?.status === 'running', 30_000, 'running again')
    assert.notEqual(b.keys.get(id), old)
    await pause(b, [id])
    const r = await cli(b, ['done', 'x'], { TETHER_SLOT_ID: id, TETHER_SLOT_KEY: old })
    assert.notEqual(r.code, 0)
    assert.equal((await entryNow(b, id)).state, 'listening')
    assert.equal((await cli(b, ['done', 'x'], { TETHER_SLOT_ID: id, TETHER_SLOT_KEY: b.keys.get(id)! })).code, 0)
  })

  test('a caller not proven changes nothing, whatever the verb, and no other extension has the seam', async () => {
    const batch = await pause(b, [a1])
    for (const [name, args] of [['ack', { text: 'x' }], ['done', { text: 'x' }], ['more', { minutes: 5, text: 'x' }]] as const) {
      const r = await b.door.verbs.run(b.door.verbs.find('pause', name)!, { slotId: a1, state: now(b, a1)!, via: 'cli', proven: false }, args)
      assert.equal(r.isError, true, name)
      assert.doesNotMatch(r.text, /Anotado|--slot/, name)
    }
    const other = b.door.apiFor('probe', b.own) as unknown as { pause: { answer(a: unknown): Promise<Answered> } }
    await assert.rejects(async () => other.pause.answer({ slotId: a1, batchId: batch.id, kind: 'done', text: 'x' }), (e: { code?: string }) => e.code === 'door-denied')
    const e = await entryNow(b, a1)
    assert.deepEqual([e.state, e.note, e.more], ['listening', undefined, undefined])
    assert.equal(existsSync(slotPauseReportPath(b.home, a1)), false)
  })

  test('two `more` at once grant once; an answer to a batch that is gone does not touch the new one', async () => {
    const first = await pause(b, [a1])
    const due = Date.parse(first.entries[0]!.deadlineAt!)
    const more = (): Promise<Answered> => tryAnswer(b.daemon, { slotId: a1, batchId: first.id, kind: 'more', text: 'motivo', minutes: 30 })
    const got = await Promise.all([more(), more()])
    assert.deepEqual(got.map((r) => r.ok).sort(), [false, true])
    assert.equal(got.find((r) => !r.ok)!.reason, 'more-used')
    assert.equal(Date.parse((await entryNow(b, a1)).deadlineAt!), due + 10 * 60_000, 'once, capped')

    const second = await pause(b, [a1])
    assert.notEqual(second.id, first.id)
    const late = await tryAnswer(b.daemon, { slotId: a1, batchId: first.id, kind: 'done', text: 'atrasada' })
    assert.deepEqual([late.ok, late.reason], [false, 'no-pause'])
    assert.deepEqual(await entryNow(b, a1), second.entries[0])
    const out = await tryAnswer(b.daemon, { slotId: a2, batchId: second.id, kind: 'done', text: 'x' })
    assert.deepEqual([out.ok, out.reason], [false, 'not-in-pause'])
    await b.rec.client.request({ t: 'pause-cancel' })
    assert.equal((await tryAnswer(b.daemon, { slotId: a1, batchId: second.id, kind: 'done', text: 'x' })).ok, false)
  })
})

describe('the report file has no authority', () => {
  test('ack, done, more and stop move nothing, whatever the batch and the date; the first one is logged without its text', async () => {
    const id = await agent(b, 'arquivo')
    const batch = await pause(b, [id])
    const before = await entryNow(b, id)
    const future = new Date(Date.now() + 3_600_000).toISOString()
    const past = new Date(Date.now() - 3_600_000).toISOString()
    const from = b.logs.length
    for (const kind of ['ack', 'done', 'more', 'stop']) {
      for (const how of [{ batchId: batch.id }, {}, { batchId: 'outro' }, { batchId: batch.id, ts: future }, { batchId: batch.id, ts: past }]) {
        line(b, id, { kind, text: 'TEXTO-PLANTADO', minutes: 9, background: 3, ...how })
      }
    }
    line(b, id, '{"ts": corrompida')
    line(b, id, '[]')
    line(b, id, 'null')
    await sleep(700)
    assert.deepEqual(await entryNow(b, id), before)
    line(b, id, { batchId: batch.id, kind: 'done', text: 'TEXTO-PLANTADO' })
    await sleep(500)
    const logged = b.logs.slice(from).filter((l) => l.includes(id) && /ignored/.test(l))
    assert.equal(logged.length, 1, `logged once: ${logged.join(' | ')}`)
    assert.match(logged[0]!, /ack/)
    assert.ok(!b.logs.some((l) => l.includes('TEXTO-PLANTADO')), 'never the text')
  })

  test('`delivered` moves the label only, with this batch named and a date since the entry was born', async () => {
    const id = await agent(b, 'recebido')
    const batch = await pause(b, [id])
    line(b, id, { kind: 'delivered' })
    line(b, id, { kind: 'delivered', batchId: 'outro' })
    line(b, id, { kind: 'delivered', batchId: batch.id, ts: new Date(Date.now() + 60_000).toISOString() })
    line(b, id, { kind: 'delivered', batchId: batch.id, ts: new Date(Date.now() - 60_000).toISOString() })
    await sleep(600)
    assert.equal((await entryNow(b, id)).state, 'listening')
    line(b, id, { kind: 'delivered', batchId: batch.id, text: 'x', minutes: 9, background: 2 })
    const e = await until(b, id, (x) => x.state === 'delivered', 'delivered')
    assert.deepEqual([e.phrase, e.note, e.more, e.background, e.deadlineAt], [undefined, undefined, undefined, undefined, batch.entries[0]!.deadlineAt])
  })

  test('the line an older CLI writes by itself has no effect', async () => {
    const id = await agent(b, 'cli-antiga')
    const batch = await pause(b, [id])
    const before = await entryNow(b, id)
    // Byte for byte what the CLI wrote before it asked the daemon.
    line(b, id, JSON.stringify({ ts: new Date().toISOString(), batchId: batch.id, kind: 'done', text: 'parei no passo 3' }))
    line(b, id, JSON.stringify({ ts: new Date().toISOString(), batchId: batch.id, kind: 'more', minutes: 5, text: 'ainda testando' }))
    await sleep(600)
    assert.deepEqual(await entryNow(b, id), before)
  })
})

describe('what a done report says of the background', () => {
  const parse = (o: Record<string, unknown>) => parseAttentionReport(JSON.stringify({ ts: 't', ...o })) as unknown as Record<string, unknown>
  test('only a done, only with both counts, whole and not negative; the rest of the report stays valid', () => {
    assert.deepEqual(parse({ kind: 'done', background: { tasks: 0, crons: 2 } }), { ts: 't', kind: 'done', background: { tasks: 0, crons: 2 } })
    assert.deepEqual(parse({ kind: 'done', sessionId: 's', background: { tasks: 1, crons: 0, extra: 'x' } }), { ts: 't', kind: 'done', sessionId: 's', background: { tasks: 1, crons: 0 } })
    for (const background of [undefined, null, 0, 'x', [], {}, { tasks: 0 }, { crons: 0 }, { tasks: -1, crons: 0 }, { tasks: 0, crons: 0.5 }, { tasks: '0', crons: 0 }]) {
      assert.deepEqual(parse({ kind: 'done', background }), { ts: 't', kind: 'done' }, JSON.stringify(background))
    }
    for (const kind of ['start', 'waiting']) assert.deepEqual(parse({ kind, background: NOTHING }), { ts: 't', kind })
  })
})

describe('the proof of a stop', () => {
  test('a turn end with nothing in the background is a confirmed stop, without a note even with an answer file there', async () => {
    const id = await agent(b, 'provada')
    await pause(b, [id])
    writeFileSync(slotAnswerPath(b.home, id), JSON.stringify({ ts: new Date().toISOString(), text: 'ULTIMA-FALA', from: 'claude-stop' }))
    reportTurn(b.home, id, 'done', { background: NOTHING })
    const e = await until(b, id, (x) => !live(x), 'stopped')
    assert.deepEqual([e.state, e.unconfirmed, e.note, e.interruptedAt], ['stopped-silent', undefined, undefined, undefined])
    assert.equal((await batchNow(b))!.state, 'paused')

    // Working again in the same run: the confirmation is gone, and the guard acts as before.
    reportTurn(b.home, id, 'start')
    const again = await until(b, id, (x) => x.unconfirmed === 'turn', 'no longer confirmed')
    assert.equal(again.state, 'stopped-silent')
    await until(b, id, (x) => x.rewoken === 1, 'the guard interrupted it')
    await sleep(300)
    assert.equal((await entryNow(b, id)).unconfirmed, 'turn', 'the interrupt proves nothing')
    // A new end, with the proof, confirms again.
    reportTurn(b.home, id, 'done', { background: NOTHING })
    await until(b, id, (x) => x.unconfirmed === undefined, 'confirmed again')
  })

  test('a turn end that does not say what runs is a stop that is not confirmed; a malformed field is the same', async () => {
    for (const background of [undefined, { tasks: 0 }, { tasks: -1, crons: 0 }, { tasks: 0.5, crons: 0 }]) {
      await pause(b, [a1])
      reportTurn(b.home, a1, 'done', background ? { background } : {})
      const e = await until(b, a1, (x) => !live(x), `stopped (${JSON.stringify(background)})`)
      assert.deepEqual([e.state, e.unconfirmed, e.note], ['stopped-silent', 'background', undefined])
    }
  })

  test('work in the background keeps the entry live, with the larger count, until a new end says there is none', async () => {
    const id = await agent(b, 'com-fundo')
    for (const background of [{ tasks: 2, crons: 0 }, { tasks: 0, crons: 1 }]) {
      await pause(b, [id])
      reportTurn(b.home, id, 'done', { background })
      const e = await until(b, id, (x) => (x.background ?? 0) > 0, 'the count is shown')
      assert.equal(e.background, background.tasks + background.crons)
      assert.ok(live(e), 'still live')
      await sleep(300)
      assert.ok(live(await entryNow(b, id)), 'and stays')
      reportTurn(b.home, id, 'done', { background: NOTHING })
      const end = await until(b, id, (x) => !live(x), 'stopped by the new end')
      assert.deepEqual([end.state, end.unconfirmed, end.background], ['stopped-silent', undefined, 0])
    }
    // Both sources: the larger one, not the sum. A start clears what was said, and a later end decides.
    await pause(b, [id])
    const marker = join(slotsDir(b.home), `${id}.bg.sub1`)
    writeFileSync(marker, '')
    await waitUntil(() => (now(b, id)?.background ?? 0) > 0, 10_000, 'marker seen')
    reportTurn(b.home, id, 'done', { background: { tasks: 2, crons: 1 } })
    await until(b, id, (x) => x.background === 3, 'the larger count')
    reportTurn(b.home, id, 'start')
    await until(b, id, (x) => x.background === 1, 'only the marker is known after a start')
    rmSync(marker)
    await until(b, id, (x) => (x.background ?? 0) === 0, 'the count does not get stuck')
    assert.ok(live(await entryNow(b, id)))
  })

  test('when the subagents end the stop waits for a new end; the wake fallback only gives an unconfirmed one', async () => {
    const id = await agent(b, 'acorda')
    const marker = join(slotsDir(b.home), `${id}.bg.sub1`)
    const delegate = async (): Promise<void> => {
      await pause(b, [id])
      writeFileSync(marker, '')
      await waitUntil(() => (now(b, id)?.background ?? 0) > 0, 10_000, 'marker seen')
      reportTurn(b.home, id, 'done', { background: NOTHING })
      await until(b, id, (x) => x.background === 1 && live(x), 'live for its subagent, though the report says none')
      rmSync(marker)
      await until(b, id, (x) => x.background === 0, 'the count is gone')
      await sleep(400)
      assert.ok(live(await entryNow(b, id)), 'it may be waking: not a stop')
    }
    /** The wake fallback's time is up. */
    const expire = (): void => {
      const slot = inside(b).slotMap.get(id)!
      slot.attention.wakeFrom = Date.now() - 10 * 60_000
      inside(b).scheduleWake(slot)
    }
    await delegate()
    reportTurn(b.home, id, 'done', { background: NOTHING })
    assert.equal((await until(b, id, (x) => !live(x), 'stopped by the new end')).unconfirmed, undefined)

    await delegate()
    expire()
    const e = await until(b, id, (x) => !live(x), 'stopped by the fallback')
    assert.deepEqual([e.state, e.unconfirmed], ['stopped-silent', 'background'])

    // Without an end reported in this entry the fallback stops nothing.
    await b.rec.client.request({ t: 'pause-cancel' })
    await turn(b, id, 'start')
    writeFileSync(marker, '')
    await waitUntil(() => (now(b, id)?.background ?? 0) > 0, 10_000, 'marker seen')
    reportTurn(b.home, id, 'done')
    await sleep(400)
    await pause(b, [id])
    rmSync(marker)
    await waitUntil(() => now(b, id)?.background === undefined, 10_000, 'ended')
    expire()
    await waitUntil(() => now(b, id)?.turn !== 'busy', 5_000, 'the fallback ended the turn')
    await sleep(300)
    assert.ok(live(await entryNow(b, id)), 'the end was reported before this entry')
  })

  test('a report from before the entry, of another run, dated ahead, or made by the tether proves nothing', async () => {
    await pause(b, [a1])
    const slot = inside(b).slotMap.get(a1)!
    slot.attention.hook('done')
    inside(b).broadcastState(slot)
    await sleep(300)
    assert.ok(live(await entryNow(b, a1)), 'a done the tether marked')

    const id = await agent(b, 'datas')
    await turn(b, id, 'start')
    // Dated between the turn's start and the entry: newer than the last report, older than the birth.
    await sleep(50)
    const old = new Date().toISOString()
    await sleep(50)
    const batch = await pause(b, [id])
    reportTurn(b.home, id, 'done', { ts: old, background: NOTHING })
    await waitUntil(() => now(b, id)?.turn !== 'busy', 5_000, 'the old end was read')
    await sleep(300)
    assert.deepEqual(await entryNow(b, id), batch.entries[0])
    reportTurn(b.home, id, 'done', { ts: '2000-01-01T00:00:00.000Z', background: NOTHING })
    await sleep(400)
    assert.ok(live(await entryNow(b, id)), 'of another run')
    reportTurn(b.home, id, 'done', { ts: new Date(Date.now() + 3_600_000).toISOString(), background: NOTHING })
    await sleep(400)
    assert.ok(live(await entryNow(b, id)), 'dated ahead')
  })

  test('a done answer keeps the note but is not a proof; the end of the turn decides', async () => {
    const id = await agent(b, 'nota')
    let batch = await pause(b, [id])
    const done = await answerPause(b.daemon, { slotId: id, batchId: batch.id, kind: 'done', text: 'continuar do passo 3' }) as Entry
    assert.deepEqual([done.state, done.note, done.unconfirmed], ['stopped', 'continuar do passo 3', 'turn'])
    await sleep(300)
    assert.equal((await entryNow(b, id)).unconfirmed, 'turn', 'mid-turn')
    reportTurn(b.home, id, 'done', { background: NOTHING })
    const e = await until(b, id, (x) => x.unconfirmed === undefined, 'confirmed by the end')
    assert.deepEqual([e.state, e.note], ['stopped', 'continuar do passo 3'])

    batch = await pause(b, [id])
    await answerPause(b.daemon, { slotId: id, batchId: batch.id, kind: 'done', text: 'n' })
    reportTurn(b.home, id, 'done')
    await until(b, id, (x) => x.unconfirmed === 'background', 'an end that does not say what runs')

    // After a silent stop the answer adds the note, and an end from before it proves nothing.
    batch = await pause(b, [id])
    reportTurn(b.home, id, 'done', { background: NOTHING })
    await until(b, id, (x) => x.state === 'stopped-silent' && x.unconfirmed === undefined, 'confirmed')
    const late = await answerPause(b.daemon, { slotId: id, batchId: batch.id, kind: 'done', text: 'nota depois' }) as Entry
    assert.deepEqual([late.state, late.note, late.unconfirmed], ['stopped', 'nota depois', 'turn'])
    await sleep(300)
    assert.equal((await entryNow(b, id)).unconfirmed, 'turn')
  })

  test('an idle agent is born stopped, confirmed only when its last report is the proof', async () => {
    const id = await agent(b, 'ociosa')
    const born = async (): Promise<Entry> => {
      if (await batchNow(b)) await b.rec.client.request({ t: 'pause-cancel' })
      const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [id] })).pause!
      const e = batch.entries[0] as Entry
      assert.equal(e.state, 'stopped')
      return e
    }
    assert.equal((await born()).unconfirmed, 'background', 'no report at all')
    await b.rec.client.request({ t: 'pause-cancel' })
    await turn(b, id, 'start')
    await turn(b, id, 'done')
    assert.equal((await born()).unconfirmed, 'background', 'an end that does not say')
    await b.rec.client.request({ t: 'pause-cancel' })
    await turn(b, id, 'start')
    await turn(b, id, 'done', { background: NOTHING })
    assert.equal((await born()).unconfirmed, undefined, 'the proof is the last report')
    await b.rec.client.request({ t: 'pause-cancel' })
    reportTurn(b.home, id, 'waiting', { reason: 'idle_prompt' })
    await waitUntil(() => now(b, id)?.attention === 'waiting', 5_000, 'a later report')
    assert.equal((await born()).unconfirmed, 'background', 'another report came after it')
  })

  test('an engine that only says idle (soul) is a stop that is not confirmed; busy right after it cancels the end', async () => {
    const id = await agent(b, 'soul', 'soul')
    const says = (...states: string[]): void => {
      appendFileSync(slotEventsPath(b.home, id), states.map((state) => JSON.stringify({ v: 1, ts: new Date().toISOString(), slotId: id, agent: 'soul', kind: 'turn', source: 'turn', state, sessionId: `s-${id}`, cwd: b.home }) + '\n').join(''))
    }
    says('busy')
    await waitUntil(() => now(b, id)?.turn === 'busy', 10_000, 'busy')
    await pause(b, [id])
    says('idle', 'busy')
    await sleep(500)
    assert.ok(live(await entryNow(b, id)), 'working again')
    says('idle')
    const e = await until(b, id, (x) => !live(x), 'stopped')
    assert.deepEqual([e.state, e.unconfirmed], ['stopped-silent', 'background'])
  })
})

describe('the deadline', () => {
  test('an interrupted agent gets no note, even with an answer saved, and is not confirmed', async () => {
    const id = await agent(b, 'interrompida')
    b.door.apiFor('for-agents', b.own).requests.handle('last-answer', () => ({ text: 'ULTIMA-FALA', at: new Date().toISOString(), source: 'test', stale: false }))
    writeFileSync(slotAnswerPath(b.home, id), JSON.stringify({ ts: new Date().toISOString(), text: 'ULTIMA-FALA', from: 'claude-stop' }))
    const batch = await pause(b, [id], { deadlineMs: 400 })
    const e = await until(b, id, (x) => !live(x), 'interrupted', 10_000)
    assert.deepEqual([e.state, e.unconfirmed, e.note], ['stopped-silent', 'interrupted', undefined])
    assert.ok(e.interruptedAt)
    await waitUntil(() => readFileSync(echoLog(b.home, id), 'utf8').includes('\x1b'), 5_000, 'Esc reached it')
    const late = await answerPause(b.daemon, { slotId: id, batchId: batch.id, kind: 'done', text: 'nota tardia' }) as Entry
    assert.deepEqual([late.state, late.note, late.unconfirmed], ['stopped', 'nota tardia', 'turn'])
  })

  test('a process seen to exit is a stop; one the daemon did not see end is not confirmed; neither was interrupted', async () => {
    const real = await agent(b, 'saiu')
    const lost = await agent(b, 'perdida')
    await pause(b, [real, lost], { deadlineMs: 4_000 })
    writeFileSync(echoLog(b.home, real) + '.exit', '')
    await waitUntil(() => now(b, real)?.status !== 'running', 3_000, 'exited by itself')
    // What the terminal host's lost connection (or a kill that never answered) leaves: an exit the daemon made up.
    const slot = inside(b).slotMap.get(lost)!
    slot.pty = undefined
    inside(b).paneExit(slot, { exitCode: -1 })
    const r = await until(b, real, (x) => !live(x), 'real exit closed', 10_000)
    const l = await until(b, lost, (x) => !live(x), 'lost process closed', 10_000)
    assert.deepEqual([r.state, r.unconfirmed, r.interruptedAt, r.note], ['stopped-silent', undefined, undefined, undefined])
    assert.deepEqual([l.state, l.unconfirmed, l.interruptedAt, l.note], ['stopped-silent', 'exit', undefined, undefined])
    assert.equal('interruptedAt' in l, false)
    assert.equal((await batchNow(b))!.state, 'paused', 'nobody is waited for')
  })

  test('release never ends a slot whose stop is not confirmed, and does once the proof comes', async () => {
    const id = await agent(b, 'liberar')
    const batch = await pause(b, [id], { release: true })
    await answerPause(b.daemon, { slotId: id, batchId: batch.id, kind: 'done', text: 'nota' })
    await sleep(1_000)
    assert.equal(now(b, id)?.status, 'running', 'mid-turn: not ended')
    assert.equal((await entryNow(b, id)).releasedAt, undefined)
    reportTurn(b.home, id, 'done', { background: NOTHING })
    await until(b, id, (x) => x.releasedAt !== undefined, 'released after the proof')
    await waitUntil(() => now(b, id)?.want === 'asleep' && now(b, id)?.pid === undefined, 10_000, 'hibernated')
    const asleep = await entryNow(b, id)
    assert.deepEqual([asleep.note, asleep.unconfirmed], ['nota', undefined], b.logs.filter((l) => l.includes(id) && l.includes('exited')).join())

    const cut = await agent(b, 'liberar-cortada')
    await pause(b, [cut], { release: true, deadlineMs: 400 })
    await until(b, cut, (x) => !live(x), 'interrupted', 10_000)
    await sleep(1_000)
    assert.equal(now(b, cut)?.status, 'running', 'interrupted: not ended')
  })
})

describe('restart', () => {
  test('a batch an older daemon wrote loads whole, its stops marked, its notes kept, and is rewritten once the pipe is owned', async () => {
    const home = tempHome()
    homes.push(home)
    writeFileSync(join(home, 'fake-agent.cjs'), FAKE_AGENT)
    const at = new Date(Date.now() - 60_000).toISOString()
    const old = (slotId: string, more: Record<string, unknown>): Record<string, unknown> => ({ slotId, kind: 'claude', since: at, history: [{ state: 'queued', at }], ...more })
    const batch = {
      v: 1, id: 'p-antigo', createdAt: at, state: 'paused', entries: [
        old('aa000001', { state: 'stopped', note: 'nota antiga' }),
        old('aa000002', { state: 'stopped-silent', note: 'fala antiga', interruptedAt: at }),
        old('aa000003', { state: 'stopped-silent', unconfirmed: 'motivo-de-amanha' }),
        old('aa000004', { state: 'resumed' }),
      ],
    }
    writeFileSync(pausePath(home), JSON.stringify(batch))
    const x = await boot(home)
    const got = (await batchNow(x))!
    assert.equal(got.id, 'p-antigo')
    assert.deepEqual(got.entries.map((e) => [e.state, e.note, (e as Entry).unconfirmed]), [
      ['stopped', 'nota antiga', 'background'],
      ['stopped-silent', 'fala antiga', 'interrupted'],
      ['stopped-silent', undefined, 'motivo-de-amanha'],
      ['resumed', undefined, undefined],
    ])
    const onDisk = (): PauseBatch => JSON.parse(readFileSync(pausePath(home), 'utf8')) as PauseBatch
    await waitUntil(() => (onDisk().entries[0] as Entry).unconfirmed === 'background', 5_000, 'rewritten')
    assert.equal(onDisk().entries[0]!.note, 'nota antiga')
    await shut(x)
  })

  test('an end reported while the daemon was away counts for the same run, dated since the entry; otherwise it waits', async () => {
    const first = await boot()
    const ids = [await agent(first, 'fora'), await agent(first, 'trabalhando'), await agent(first, 'sem-campo'), await agent(first, 'marcada')]
    const [proved, working, unsaid, marked] = ids as [string, string, string, string]
    await pause(first, ids)
    for (const id of ids) await waitUntil(() => readRun(first.home, id)?.agentStartedAt !== undefined, 15_000, 'run file')
    await shut(first, true)
    const dead = await new Promise<number>((resolve) => { const c = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' }); const pid = c.pid!; c.once('exit', () => resolve(pid)) })
    // The run files name a tetherd that is gone, so the next one adopts the panes.
    for (const id of ids) writeRun(first.home, id, { ...readRun(first.home, id)!, pid: dead, startedAt: '2000-01-01T00:00:00.000Z' })
    reportTurn(first.home, proved, 'done', { background: NOTHING })
    reportTurn(first.home, working, 'start')
    reportTurn(first.home, unsaid, 'done')
    reportTurn(first.home, marked, 'done', { background: NOTHING })
    writeFileSync(join(slotsDir(first.home), `${marked}.bg.sub1`), '')

    const second = await boot(first.home)
    for (const id of ids) await waitUntil(() => now(second, id)?.status === 'running', 10_000, `${id} adopted`)
    const p = await until(second, proved, (x) => !live(x), 'the end is read at the adoption')
    assert.deepEqual([p.state, p.unconfirmed], ['stopped-silent', undefined])
    const u = await until(second, unsaid, (x) => !live(x), 'an end that does not say')
    assert.equal(u.unconfirmed, 'background')
    await sleep(300)
    assert.ok(live(await entryNow(second, working)), 'its last report is a start')
    assert.ok(live(await entryNow(second, marked)), 'a subagent marker is there')
    for (const id of ids) assert.equal(existsSync(echoLog(first.home, id)) && readFileSync(echoLog(first.home, id), 'utf8').includes('\x1b'), false, 'no Esc by the boot')
    await shut(second)
  })
})
