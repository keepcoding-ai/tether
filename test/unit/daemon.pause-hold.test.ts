// The daemon's half of the polite pause's hold on deliveries: the slot port's `paused` predicate (a general pause holds every
// agent slot, in the batch or not, born during it too; a pause by list holds only its entries; removed, resumed and skipped
// entries let go), the door's `pauseReleased` at each release, the resume note typed under a claim of the slot's window, the
// ronda held the same way, and the hold surviving a restart. A fake door records what the daemon tells it; fake agents.
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { slotAttentionPath, slotPauseReportPath } from '../../src/core/paths.ts'
import type { DoorSeams, SlotPort } from '../../src/daemon/door/port.ts'
import type { DeliveryClaim } from '../../src/daemon/door/types.ts'
import type { PauseBatch } from '../../src/daemon/pause.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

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
const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
const savedChannels = contribution.channels
before(() => { contribution.channels = () => [] })
after(async () => {
  for (const d of daemons) await d.close()
  for (const h of homes) await removeHome(h)
  contribution.channels = savedChannels
})

const echoLog = (home: string, slotId: string): string => join(home, `echo-${slotId}.log`)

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

/** Records what the daemon tells the door about the pause; `paused` is read through the port it was given. */
class FakeDoor implements DoorSeams {
  port!: SlotPort
  readonly log: string[] = []
  private readonly held = new Set<string>()
  attach(port: SlotPort): void { this.port = port }
  requestHandler(): undefined { return undefined }
  decorate(): void {}
  stateChanged(): void {}
  connClosed(): void {}
  input(slotId: string, _data: string, origin: string): void { if (origin === 'agent') this.log.push(`input ${slotId} paused=${this.paused(slotId)} claimed=${this.held.has(slotId)}`) }
  prepareLaunch(plan: LaunchPlan): { plan: LaunchPlan; revoke(): void } { return { plan, revoke() {} } }
  originFor(): Record<string, never> { return {} }
  exited(): void {}
  forgotten(): void {}
  claimed(slotId: string): boolean { return this.held.has(slotId) }
  claim(slotId: string, why: string): DeliveryClaim {
    this.log.push(`claim ${slotId} ${why}`)
    this.held.add(slotId)
    return { release: (typed) => { this.log.push(`release ${slotId} typed=${typed} paused=${this.paused(slotId)}`); this.held.delete(slotId) } }
  }
  pauseReleased(slotIds?: readonly string[]): void { this.log.push(`released ${slotIds ? slotIds.join(',') : '*'}`) }
  paused(slotId: string): boolean { return this.port.paused?.(slotId) === true }
}

interface Booted { home: string; daemon: Daemon; rec: Recorder; door: FakeDoor }

async function boot(home?: string): Promise<Booted> {
  const h = home ?? tempHome()
  if (!home) { homes.push(h); mkdirSync(join(h, 'work')); writeFileSync(join(h, 'fake-agent.cjs'), FAKE_AGENT) }
  const door = new FakeDoor()
  const daemon = await startDaemon({ home: h, pipe: uniquePipe(h), memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fakeOf(h) }, channelOf: () => undefined, log: () => {}, door })
  daemons.push(daemon)
  const rec = await Recorder.connect(daemon.pipe)
  return { home: h, daemon, rec, door }
}

/** A running fake agent; mid-turn when `busy`. */
async function agent(b: Booted, name: string, busy = true): Promise<string> {
  const id = (await b.rec.client.request({ t: 'create', kind: 'claude', cwd: join(b.home, 'work'), name, start: true })).slot!.slotId
  await waitUntil(() => existsSync(echoLog(b.home, id) + '.ready'), 30_000, `${name} listening on stdin`)
  await waitUntil(() => b.daemon.slots().find((s) => s.slotId === id)?.status === 'running', 10_000, `${name} running`)
  if (busy) await turn(b, id, 'start')
  return id
}

async function turn(b: Booted, id: string, kind: 'start' | 'done'): Promise<void> {
  writeFileSync(slotAttentionPath(b.home, id), JSON.stringify({ ts: new Date().toISOString(), kind }))
  const busy = (): boolean => b.daemon.slots().find((s) => s.slotId === id)?.turn === 'busy'
  await waitUntil(() => (kind === 'start') === busy(), 10_000, kind === 'start' ? 'busy' : 'idle')
}

const report = (home: string, slotId: string, batchId: string, kind: string, text?: string): void => {
  appendFileSync(slotPauseReportPath(home, slotId), JSON.stringify({ ts: new Date().toISOString(), batchId, kind, ...(text ? { text } : {}) }) + '\n')
}

/** The ronda's blocker of a slot, with the slot's channel taken as connected (the fake agents have none). */
function rondaBlocker(daemon: Daemon, slotId: string): string | undefined {
  const d = daemon as unknown as { rondaChannel: { connected(id: string): boolean }; slotMap: Map<string, unknown>; rondaBlocker(slot: unknown): string | undefined }
  d.rondaChannel.connected = () => true
  return d.rondaBlocker(d.slotMap.get(slotId))
}

describe('pause hold: who is held', () => {
  test('a general pause holds the agents of the batch and the idle ones outside it, and one born during it; never a shell', async () => {
    const b = await boot()
    const a = await agent(b, 'a')
    const c = await agent(b, 'c', false)
    const s = (await b.rec.client.request({ t: 'create', kind: 'shell', cwd: join(b.home, 'work'), name: 's' })).slot!.slotId
    assert.equal(b.door.paused(a), false, 'no batch: nobody')
    assert.equal(rondaBlocker(b.daemon, c), undefined, 'an idle agent with no pause: the ronda goes')

    const batch = (await b.rec.client.request({ t: 'pause-start' })).pause!
    assert.equal(batch.scope, 'all')
    assert.deepEqual(batch.entries.map((e) => e.slotId), [a], 'only the busy one is in the batch')
    assert.equal(b.door.paused(a), true, 'in the batch')
    assert.equal(b.door.paused(c), true, 'idle, outside the batch')
    assert.equal(b.door.paused(s), false, 'a shell')
    assert.equal(rondaBlocker(b.daemon, c), 'paused', 'the ronda of an idle agent outside the batch waits too')
    const d = await agent(b, 'd', false)
    assert.equal(b.door.paused(d), true, 'born during the pause')
  })

  test('a pause by list holds only its entries', async () => {
    const b = await boot()
    const a = await agent(b, 'a')
    const x = await agent(b, 'x')
    const c = await agent(b, 'c', false)
    await b.rec.client.request({ t: 'pause-start', slotIds: [a] })
    assert.equal(b.door.paused(a), true)
    assert.equal(b.door.paused(x), false, 'busy, not in the list')
    assert.equal(b.door.paused(c), false, 'idle, not in the list')
    assert.equal(rondaBlocker(b.daemon, c), undefined, 'its ronda goes')
    assert.equal(rondaBlocker(b.daemon, a), 'busy', 'busy comes first, as before')
  })
})

describe('pause hold: release', () => {
  test('removing an entry lets go of its slot; the last removal closes the batch and lets go of all', async () => {
    const b = await boot()
    const a = await agent(b, 'a')
    const x = await agent(b, 'x')
    await b.rec.client.request({ t: 'pause-start', slotIds: [a, x] })
    await b.rec.client.request({ t: 'pause-remove', slotId: a })
    assert.equal(b.door.paused(a), false)
    assert.equal(b.door.paused(x), true)
    assert.deepEqual(b.door.log.filter((l) => l.startsWith('released')), [`released ${a}`])
    await b.rec.client.request({ t: 'pause-remove', slotId: x })
    assert.equal(b.door.paused(x), false)
    assert.equal(b.door.log.filter((l) => l.startsWith('released')).at(-1), 'released *')
  })

  test('cancelling the batch lets go of every slot, the idle ones of a general pause included', async () => {
    const b = await boot()
    const a = await agent(b, 'a')
    const c = await agent(b, 'c', false)
    await b.rec.client.request({ t: 'pause-start' })
    assert.equal(b.door.paused(c), true)
    await b.rec.client.request({ t: 'pause-cancel' })
    assert.equal(b.door.paused(a), false)
    assert.equal(b.door.paused(c), false)
    assert.equal(b.door.log.at(-1), 'released *')
  })

  test('resume: the note is typed under a claim while the slot is still held; the claim is released (typed) once the entry is resumed', async () => {
    const b = await boot()
    const a = await agent(b, 'a')
    const x = await agent(b, 'x')
    let last: PauseBatch | undefined
    b.rec.client.on('pause', (p) => { last = p })
    const batch = (await b.rec.client.request({ t: 'pause-start', slotIds: [a, x] })).pause!
    for (const id of [a, x]) { report(b.home, id, batch.id, 'delivered'); report(b.home, id, batch.id, 'done', `nota de ${id}`) }
    await waitUntil(() => last?.state === 'paused', 5_000, 'batch paused')
    assert.equal(b.door.paused(a) && b.door.paused(x), true, 'stopped entries still hold')
    await turn(b, a, 'done')
    b.door.log.length = 0
    await b.rec.client.request({ t: 'pause-resume', slotIds: [a] })
    await waitUntil(() => b.door.log.some((l) => l.startsWith(`released ${a}`)), 8_000, 'released after the resume')
    const mine = b.door.log.filter((l) => l.includes(a))
    assert.equal(mine[0], `claim ${a} retomada da pausa`, 'the claim comes first')
    const inputs = mine.filter((l) => l.startsWith('input'))
    assert.ok(inputs.length >= 2, 'text and Enter')
    for (const l of inputs) assert.equal(l, `input ${a} paused=true claimed=true`, 'typed while held and claimed')
    const release = mine.findIndex((l) => l.startsWith('release'))
    assert.ok(release > mine.lastIndexOf(inputs.at(-1)!), 'released after the last key')
    assert.equal(mine[release], `release ${a} typed=true paused=false`, 'the entry no longer holds once the claim lets go')
    assert.equal(b.door.paused(x), true, 'the other stays held')
  })
})

describe('pause hold: restart', () => {
  test('a restarted daemon with an active general pause keeps the slots held', async () => {
    const first = await boot()
    const a = await agent(first, 'a')
    const c = await agent(first, 'c', false)
    await first.rec.client.request({ t: 'pause-start' })
    await first.daemon.close()
    const second = await boot(first.home)
    assert.equal(second.door.paused(a), true, 'the entry holds after the restart')
    assert.equal(second.door.paused(c), true, 'the idle agent outside the batch too')
  })
})
