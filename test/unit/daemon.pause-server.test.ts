// The polite pause in the daemon: pause-start writes the request file, the agent's reports (jsonl) fold into the
// batch in order, a stop without `done` is stopped-silent, and a restarted daemon reloads the batch. The slots run a fake
// agent (a node script that logs its stdin), made busy through the attention file as the engine's hook would.
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { pausePath, slotsDir, slotAttentionPath, slotPauseReportPath, slotPauseRequestPath } from '../../src/core/paths.ts'
import { DaemonError } from '../../src/daemon/client.ts'
import type { PauseBatch } from '../../src/daemon/pause.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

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
// The fake is `node <script>`: the door's channel flag would be read by node, so the channel stays off for these tests.
const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
const savedChannels = contribution.channels
before(() => { contribution.channels = () => [] })
after(async () => {
  for (const d of daemons) await d.close()
  for (const h of homes) await removeHome(h)
  contribution.channels = savedChannels
})

const echoLog = (home: string, slotId: string): string => join(home, `echo-${slotId}.log`)
const typed = (home: string, slotId: string): string => (existsSync(echoLog(home, slotId)) ? readFileSync(echoLog(home, slotId), 'utf8') : '')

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

async function boot(home?: string): Promise<{ home: string; daemon: Daemon; rec: Recorder; events: PauseBatch[] }> {
  const h = home ?? tempHome()
  if (!home) { homes.push(h); mkdirSync(join(h, 'work')); writeFileSync(join(h, 'fake-agent.cjs'), FAKE_AGENT) }
  const daemon = await startDaemon({ home: h, pipe: uniquePipe(h), memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fakeOf(h) }, channelOf: () => undefined, log: () => {} })
  daemons.push(daemon)
  const rec = await Recorder.connect(daemon.pipe)
  const events: PauseBatch[] = []
  rec.client.on('pause', (b) => events.push(structuredClone(b)))
  daemonOf.set(rec, daemon)
  return { home: h, daemon, rec, events }
}

const daemonOf = new WeakMap<Recorder, Daemon>()

/** A running fake agent, mid-turn (the attention file says a turn started). */
async function agent(rec: Recorder, home: string, name: string): Promise<string> {
  const id = (await rec.client.request({ t: 'create', kind: 'claude', cwd: join(home, 'work'), name, start: true })).slot!.slotId
  await waitUntil(() => existsSync(echoLog(home, id) + '.ready'), 30_000, `${name} listening on stdin`)
  await turn(rec, home, id, 'start')
  return id
}

/** The attention file says a turn started or ended; waits for the daemon's slot as it is now (not a past state). */
async function turn(rec: Recorder, home: string, id: string, kind: 'start' | 'done'): Promise<void> {
  writeFileSync(slotAttentionPath(home, id), JSON.stringify({ ts: new Date().toISOString(), kind }))
  // An idle slot carries no `turn` in its state: only busy is spelled out.
  const busy = (): boolean => daemonOf.get(rec)!.slots().find((s) => s.slotId === id)?.turn === 'busy'
  await waitUntil(() => (kind === 'start') === busy(), 10_000, kind === 'start' ? 'busy' : 'idle')
}

const report = (home: string, slotId: string, batchId: string, kind: string, text?: string): void => {
  appendFileSync(slotPauseReportPath(home, slotId), JSON.stringify({ ts: new Date().toISOString(), batchId, kind, ...(text ? { text } : {}) }) + '\n')
}
const states = (events: PauseBatch[], slotId: string): string[] => events.map((b) => b.entries.find((e) => e.slotId === slotId)!.state)
const isErr = (code: string) => (e: unknown): boolean => e instanceof DaemonError && e.code === code

describe('pause in the daemon', () => {
  test('start writes the request and persists; reports fold in order; done clears the request; the batch becomes paused', async () => {
    const { home, rec, events } = await boot()
    await assert.rejects(rec.client.request({ t: 'pause-start' }), isErr('bad-request'))
    await assert.rejects(rec.client.request({ t: 'pause-start', slotIds: ['nope'] }), isErr('bad-request'))
    const a = await agent(rec, home, 'a')
    const b = await agent(rec, home, 'b')
    assert.equal((await rec.client.request({ t: 'pause-get' })).pause, null)

    const batch = (await rec.client.request({ t: 'pause-start', slotIds: [a, b] })).pause!
    assert.equal(batch.state, 'pausing')
    assert.deepEqual(batch.entries.map((e) => e.state), ['listening', 'listening'])
    for (const id of [a, b]) {
      const req = JSON.parse(readFileSync(slotPauseRequestPath(home, id), 'utf8'))
      assert.equal(req.batchId, batch.id)
      assert.match(req.text, /node "[^"\\]*bin\/tether\.mjs" pause ack/, 'absolute command with forward slashes')
    }
    assert.equal(JSON.parse(readFileSync(pausePath(home), 'utf8')).id, batch.id)
    await assert.rejects(rec.client.request({ t: 'pause-start', slotIds: [a] }), isErr('pause-active'))
    await waitUntil(() => events.length >= 1, 3_000, 'pause event at start')

    report(home, a, batch.id, 'delivered')
    await waitUntil(() => states(events, a).includes('delivered'), 5_000, 'delivered')
    report(home, a, batch.id, 'ack', 'terminando o teste')
    report(home, a, batch.id, 'done', 'continuar do passo 3')
    await waitUntil(() => states(events, a).includes('stopped'), 5_000, 'stopped')
    assert.deepEqual([...new Set(states(events, a))], ['listening', 'delivered', 'preparing', 'stopped'])
    const last = events.at(-1)!
    const ea = last.entries.find((e) => e.slotId === a)!
    assert.equal(ea.phrase, 'terminando o teste')
    assert.equal(ea.note, 'continuar do passo 3')
    // A fold from a hook report is written behind the broadcast: the removal reaches the disk shortly after.
    await waitUntil(() => !existsSync(slotPauseRequestPath(home, a)), 5_000, 'request cleared once stopped')
    assert.ok(existsSync(slotPauseRequestPath(home, b)), 'other slot keeps listening')
    assert.equal(last.state, 'pausing')

    // stop without done
    report(home, b, batch.id, 'delivered')
    report(home, b, batch.id, 'stop', 'última mensagem')
    await waitUntil(() => events.at(-1)!.state === 'paused', 5_000, 'batch paused')
    const eb = events.at(-1)!.entries.find((e) => e.slotId === b)!
    assert.equal(eb.state, 'stopped-silent')
    assert.equal(eb.note, 'última mensagem')
    await waitUntil(() => !existsSync(slotPauseRequestPath(home, b)), 5_000, 'request of b cleared')
    assert.equal((await rec.client.request({ t: 'pause-get' })).pause!.state, 'paused')
    // Folded from a hook report, so written behind the broadcast: it reaches the disk shortly after.
    await waitUntil(() => JSON.parse(readFileSync(pausePath(home), 'utf8')).state === 'paused', 5_000, 'pause.json paused')
  })

  test('lines of another batch or before the request are ignored', async () => {
    const { home, rec, events } = await boot()
    const a = await agent(rec, home, 'a')
    appendFileSync(slotPauseReportPath(home, a), JSON.stringify({ ts: '2020-01-01T00:00:00.000Z', batchId: 'old', kind: 'done', text: 'x' }) + '\n')
    const batch = (await rec.client.request({ t: 'pause-start', slotIds: [a] })).pause!
    report(home, a, 'other-batch', 'done', 'y')
    await sleep(500)
    assert.equal((await rec.client.request({ t: 'pause-get' })).pause!.entries[0]!.state, 'listening')
    assert.equal(events.at(-1)!.id, batch.id)
  })

  test('a restarted daemon reloads the batch and rewrites the request of listening entries', async () => {
    const first = await boot()
    const a = await agent(first.rec, first.home, 'a')
    const b = await agent(first.rec, first.home, 'b')
    const batch = (await first.rec.client.request({ t: 'pause-start', slotIds: [a, b] })).pause!
    report(first.home, b, batch.id, 'delivered')
    report(first.home, b, batch.id, 'done', 'nota')
    await waitUntil(() => first.events.some((x) => x.entries.find((e) => e.slotId === b)!.state === 'stopped'), 5_000, 'b stopped')
    // A report's fold is written behind the broadcast (no client waits on it): read the file once close has drained the store.
    await first.daemon.close()
    const before = JSON.parse(readFileSync(pausePath(first.home), 'utf8')) as PauseBatch
    rmSync(slotPauseRequestPath(first.home, a), { force: true })

    const second = await boot(first.home)
    const got = (await second.rec.client.request({ t: 'pause-get' })).pause!
    assert.deepEqual(got, before)
    assert.equal(got.id, batch.id)
    assert.deepEqual(got.entries.map((e) => e.state), ['listening', 'stopped'])
    assert.equal(JSON.parse(readFileSync(slotPauseRequestPath(first.home, a), 'utf8')).batchId, batch.id)
    assert.ok(!existsSync(slotPauseRequestPath(first.home, b)), 'stopped entry gets no request')
    // and it keeps folding reports after the reboot
    report(first.home, a, batch.id, 'done', 'depois do reboot')
    await waitUntil(() => second.events.some((x) => x.state === 'paused'), 5_000, 'paused after reboot')
  })
})

describe('pause: remove, cancel, resume', () => {
  /** Starts a batch over `ids` and brings each to `stopped` with a note, its turn over. */
  async function stopped(rec: Recorder, home: string, events: PauseBatch[], ids: string[]): Promise<PauseBatch> {
    const batch = (await rec.client.request({ t: 'pause-start', slotIds: ids })).pause!
    for (const id of ids) {
      report(home, id, batch.id, 'delivered')
      report(home, id, batch.id, 'done', `nota de ${id}`)
    }
    await waitUntil(() => events.at(-1)!.state === 'paused', 5_000, 'batch paused')
    for (const id of ids) await turn(rec, home, id, 'done')
    return batch
  }

  test('remove takes an entry out, clears its request; the last removal closes the batch; no batch = no-pause', async () => {
    const { home, rec, events } = await boot()
    const a = await agent(rec, home, 'a')
    const b = await agent(rec, home, 'b')
    await assert.rejects(rec.client.request({ t: 'pause-remove', slotId: a }), isErr('no-pause'))
    const batch = (await rec.client.request({ t: 'pause-start', slotIds: [a, b] })).pause!
    await assert.rejects(rec.client.request({ t: 'pause-remove', slotId: 'nope' }), isErr('unknown-slot'))

    const after = (await rec.client.request({ t: 'pause-remove', slotId: a })).pause!
    assert.equal(after.entries.find((e) => e.slotId === a)!.state, 'removed')
    assert.ok(!existsSync(slotPauseRequestPath(home, a)))
    assert.ok(existsSync(slotPauseRequestPath(home, b)))
    assert.equal(JSON.parse(readFileSync(pausePath(home), 'utf8')).entries[0].state, 'removed')
    await assert.rejects(rec.client.request({ t: 'pause-remove', slotId: a }), isErr('bad-request'))

    const last = (await rec.client.request({ t: 'pause-remove', slotId: b })).pause!
    assert.equal(last.state, 'closed')
    assert.equal(last.id, batch.id)
    assert.equal((await rec.client.request({ t: 'pause-get' })).pause, null)
    assert.equal(events.at(-1)!.state, 'closed')
  })

  test('cancel deletes every request and closes the batch', async () => {
    const { home, rec, events } = await boot()
    const a = await agent(rec, home, 'a')
    const b = await agent(rec, home, 'b')
    await assert.rejects(rec.client.request({ t: 'pause-cancel' }), isErr('no-pause'))
    const batch = (await rec.client.request({ t: 'pause-start', slotIds: [a, b] })).pause!
    report(home, a, batch.id, 'done', 'x')
    await waitUntil(() => states(events, a).includes('stopped'), 5_000, 'a stopped')
    const res = (await rec.client.request({ t: 'pause-cancel' })).pause!
    assert.equal(res.state, 'closed')
    assert.ok(!existsSync(slotPauseRequestPath(home, a)) && !existsSync(slotPauseRequestPath(home, b)))
    assert.equal((await rec.client.request({ t: 'pause-get' })).pause, null)
    assert.equal(JSON.parse(readFileSync(pausePath(home), 'utf8')).state, 'closed')
    assert.equal(events.at(-1)!.state, 'closed')
    await assert.rejects(rec.client.request({ t: 'pause-resume' }), isErr('no-pause'))
    // a new batch is allowed again
    assert.equal((await rec.client.request({ t: 'pause-start', slotIds: [a] })).pause!.state, 'pausing')
  })

  test('resume types the note then Enter into idle slots, skips a busy one, and closes the batch when none is left', async () => {
    const { home, rec, events } = await boot()
    const a = await agent(rec, home, 'a')
    const b = await agent(rec, home, 'b')
    const batch = await stopped(rec, home, events, [a, b])
    // b is busy with a live background agent (its turn ended but the subagent runs): busy for real, and the pause guard
    // leaves it alone, since the agent itself is not working again.
    writeFileSync(join(slotsDir(home), `${b}.bg.sub1`), '')
    writeFileSync(slotAttentionPath(home, b), JSON.stringify({ ts: new Date().toISOString(), kind: 'done' }))
    await waitUntil(() => daemonOf.get(rec)!.slots().find((s) => s.slotId === b)?.turn === 'busy', 10_000, 'b busy for its background agent')

    const res = (await rec.client.request({ t: 'pause-resume' })).pause!
    assert.equal(res.id, batch.id)
    assert.equal(res.state, 'resuming')
    await waitUntil(() => events.at(-1)!.state === 'closed', 8_000, 'batch closed')

    const last = events.at(-1)!
    assert.equal(last.state, 'closed')
    assert.equal(last.entries.find((e) => e.slotId === a)!.state, 'resumed')
    const eb = last.entries.find((e) => e.slotId === b)!
    assert.equal(eb.state, 'resume-skipped')
    assert.match(eb.skipReason!, /ocupado/)
    await waitUntil(() => /Retomando a pausa\. Sua nota: "nota de [^"]+"\./.test(typed(home, a)), 10_000, 'the resume reached the agent')
    assert.ok(!typed(home, b).includes('Retomando a pausa'), 'busy slot got nothing')
    assert.equal((await rec.client.request({ t: 'pause-get' })).pause, null)
  })

  test('resume with slotIds only takes those; the batch goes back to paused with the rest', async () => {
    const { home, rec, events } = await boot()
    const a = await agent(rec, home, 'a')
    const b = await agent(rec, home, 'b')
    await stopped(rec, home, events, [a, b])
    await assert.rejects(rec.client.request({ t: 'pause-resume', slotIds: ['nope'] }), isErr('bad-request'))
    await rec.client.request({ t: 'pause-resume', slotIds: [a] })
    await waitUntil(() => events.at(-1)!.entries.find((e) => e.slotId === a)!.state === 'resumed' && events.at(-1)!.state === 'paused', 8_000, 'a resumed, batch paused')
    assert.equal(events.at(-1)!.entries.find((e) => e.slotId === b)!.state, 'stopped')
    assert.ok(!typed(home, b).includes('Retomando a pausa'))
  })
})

describe('pause: hastening the active batch', () => {
  const entryOf = (b: PauseBatch, slotId: string) => b.entries.find((e) => e.slotId === slotId)!
  const escs = (home: string, slotId: string): number => typed(home, slotId).split('\x1b').length - 1

  test('no deadline, a longer one or a list change nothing; a shorter one interrupts who is left and adds who is new', async () => {
    const { home, rec, events } = await boot()
    const a = await agent(rec, home, 'a')
    const b = await agent(rec, home, 'b')
    const first = (await rec.client.request({ t: 'pause-start', deadlineMs: 300_000 })).pause!
    const request = readFileSync(slotPauseRequestPath(home, a), 'utf8')

    await assert.rejects(rec.client.request({ t: 'pause-start' }), isErr('pause-active'))
    await assert.rejects(rec.client.request({ t: 'pause-start', deadlineMs: -1 }), isErr('pause-active'))
    await assert.rejects(rec.client.request({ t: 'pause-start', deadlineMs: 600_000 }), isErr('pause-active'))
    await assert.rejects(rec.client.request({ t: 'pause-start', slotIds: [a, b], deadlineMs: 500 }), isErr('pause-active'))
    assert.deepEqual((await rec.client.request({ t: 'pause-get' })).pause!.entries, first.entries, 'no entry moved')

    const c = await agent(rec, home, 'c')
    const t0 = Date.now()
    const hastened = (await rec.client.request({ t: 'pause-start', deadlineMs: 1_500 })).pause!
    assert.equal(hastened.id, first.id, 'the same batch')
    assert.deepEqual(hastened.entries.map((e) => e.slotId).sort(), [a, b, c].sort())
    for (const id of [a, b, c]) assert.ok(Date.parse(entryOf(hastened, id).deadlineAt!) - t0 < 60_000, 'due soon')
    assert.notEqual(readFileSync(slotPauseRequestPath(home, a), 'utf8'), request, 'the unread request names the new deadline')

    await waitUntil(() => events.at(-1)!.state === 'paused', 15_000, 'everybody interrupted')
    for (const id of [a, b, c]) {
      assert.equal(entryOf(events.at(-1)!, id).state, 'stopped-silent')
      assert.ok(entryOf(events.at(-1)!, id).interruptedAt)
      await waitUntil(() => escs(home, id) > 0, 5_000, 'Esc reached the agent')
    }
  })

  test('a stopped agent working again past the guard cap is interrupted by the order, without counting', async () => {
    const { home, rec } = await boot()
    const a = await agent(rec, home, 'a')
    await turn(rec, home, a, 'done')
    await rec.client.request({ t: 'pause-start', slotIds: [a] })
    const entry = async () => entryOf((await rec.client.request({ t: 'pause-get' })).pause!, a)
    for (let i = 1; i <= 5; i++) {
      await sleep(20)
      writeFileSync(slotAttentionPath(home, a), JSON.stringify({ ts: new Date().toISOString(), kind: 'start' }))
      const end = Date.now() + 10_000
      while ((await entry()).rewoken !== i) { assert.ok(Date.now() < end, `guard interrupt ${i}`); await sleep(20) }
    }
    await sleep(20)
    await turn(rec, home, a, 'start')
    await waitUntil(() => escs(home, a) === 5, 5_000, 'the guard stopped at its cap')

    await assert.rejects(rec.client.request({ t: 'pause-start' }), isErr('pause-active'))
    const batch = (await rec.client.request({ t: 'pause-start', deadlineMs: 1_000 })).pause!
    assert.equal(entryOf(batch, a).state, 'stopped')
    assert.equal(entryOf(batch, a).rewoken, 5, 'not counted')
    await waitUntil(() => escs(home, a) === 6, 5_000, 'Esc reached the agent')
    assert.notEqual(daemonOf.get(rec)!.slots().find((s) => s.slotId === a)?.turn, 'busy')
    await assert.rejects(rec.client.request({ t: 'pause-start', deadlineMs: 1_000 }), isErr('pause-active'), 'nothing left to hasten')
  })
})
