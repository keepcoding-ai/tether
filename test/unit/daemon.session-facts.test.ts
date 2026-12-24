// What makes a session recognizable: when, by whom, the person's last typing, the conversation start. A real tetherd on a
// test home and pipe with shell slots; the user's home, pipe and tetherd are never touched.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { excerptOf, typedLineStep } from '../../src/core/session-facts.ts'
import { slotMetaPath } from '../../src/core/paths.ts'
import { parseSlotMeta } from '../../src/core/store-model.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { DoorSlots } from '../../src/daemon/door/types.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

// An agent slot whose process just prints READY and swallows input (no real agent).
const IDLE = "process.stdin.on('data', () => {}); setInterval(() => {}, 1000); console.log('READY')"

describe('conversation start (pure)', () => {
  test('a line is submitted by Enter; backspace edits; escapes and blanks are ignored', () => {
    assert.deepEqual(typedLineStep('', 'ola'), { pending: 'ola' })
    assert.deepEqual(typedLineStep('ola', ' mundo\r'), { pending: '', submitted: 'ola mundo' })
    assert.equal(typedLineStep('', 'abx\x7fc\r').submitted, 'abc')
    assert.equal(typedLineStep('', '\x1b[200~  um\ndois \x1b[201~').submitted, 'um')
    assert.deepEqual(typedLineStep('', '\r\r  \r'), { pending: '' })
    assert.equal(typedLineStep('', '\x1b[A\x1b[B').pending, '')
  })
  test('the excerpt is one trimmed line capped at 120 characters', () => {
    const e = excerptOf('a'.repeat(300))
    assert.equal(e.length, 120)
    assert.ok(e.endsWith('…'))
    assert.equal(excerptOf('  a \t b  \n c '), 'a b c')
  })
})

describe('session facts in a real tetherd', () => {
  let home: string
  let cwd: string
  let daemon: Daemon
  let rec: Recorder
  const own = new DisposableStore()
  const door = new DoorHost({ log: () => {} })
  let slots: DoorSlots
  const meta = (id: string): Record<string, unknown> => JSON.parse(readFileSync(slotMetaPath(home, id), 'utf8'))

  before(async () => {
    home = tempHome()
    cwd = join(home, 'work')
    mkdirSync(cwd)
    writeFileSync(join(home, 'idle.cjs'), IDLE)
    const fake: AgentAdapter = {
      name: 'soul',
      plan: (input): LaunchPlan => {
        const env: Record<string, string> = {}
        for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
        delete env.NODE_TEST_CONTEXT
        return { command: process.execPath, args: [join(home, 'idle.cjs')], cwd: input.resume?.cwd ?? input.slot.cwd, env }
      },
      sessionExists: async () => 'unknown',
      title: async (b) => b.title,
    }
    daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, readyFallbackMs: 60_000, minAgentAgeMs: 0, adapters: { soul: fake }, door })
    rec = await Recorder.connect(daemon.pipe)
    slots = door.apiFor('probe', own).slots
  })
  after(async () => {
    own.dispose()
    rec?.close()
    await daemon?.close()
    await removeHome(home)
  })

  test('creator: a pipe create is the person; the door is the agent, with its slot and name; both have createdAt and no conversation yet', async () => {
    const before = Date.now()
    const boss = (await rec.client.request({ t: 'create', kind: 'shell', cwd, name: 'chefe' })).slot!
    assert.deepEqual(boss.creator, { kind: 'person' })
    assert.ok(Date.parse(boss.createdAt!) >= before - 1000)
    assert.equal(boss.hadConversation, false)
    assert.equal(boss.conversationStart, undefined)
    assert.equal(boss.lastPersonInputAt, undefined)
    assert.deepEqual(meta(boss.slotId).creator, { kind: 'person' })

    const viaDoor = await slots.create({ kind: 'shell', cwd, start: false, onBehalfOf: boss.slotId })
    assert.deepEqual(viaDoor.creator, { kind: 'agent', ext: 'probe', slotId: boss.slotId, name: 'chefe' })
    assert.deepEqual(meta(viaDoor.slotId).creator, { kind: 'agent', ext: 'probe', slotId: boss.slotId, name: 'chefe' })
    const bare = await slots.create({ kind: 'shell', cwd, start: false })
    assert.deepEqual(bare.creator, { kind: 'agent', ext: 'probe' })

    // A pipe create naming a slot that is not known stays the person.
    const named = (await rec.client.request({ t: 'create', kind: 'shell', cwd, slotId: 'ffffffff' } as never)).slot!
    assert.deepEqual(named.creator, { kind: 'person' })
    for (const s of [boss, viaDoor, bare, named]) await slots.forget(s.slotId)
  })

  test('person input moves lastPersonInputAt; an agent send does not, but a submitted line starts the conversation', async () => {
    const a = (await rec.client.request({ t: 'create', kind: 'soul', cwd, start: true })).slot!
    await waitUntil(() => slots.readScreen(a.slotId).data.includes('READY'), 30_000, 'READY')
    assert.equal(slots.get(a.slotId)!.lastPersonInputAt, undefined)

    await slots.write(a.slotId, '  echo   do-agente  ')
    assert.equal(slots.get(a.slotId)!.lastPersonInputAt, undefined)
    assert.equal(slots.get(a.slotId)!.hadConversation, false, 'not submitted yet')
    await slots.write(a.slotId, '\r')
    await waitUntil(() => slots.get(a.slotId)!.hadConversation === true, 10_000, 'conversation started')
    assert.equal(slots.get(a.slotId)!.conversationStart, 'echo do-agente')
    assert.equal(slots.get(a.slotId)!.lastPersonInputAt, undefined, 'an agent send is not the person')
    await waitUntil(() => meta(a.slotId).conversationStart === 'echo do-agente', 10_000, 'on disk')

    const t0 = Date.now()
    rec.client.input(a.slotId, 'echo da-pessoa\r')
    const s = await rec.state(a.slotId, (x) => x.lastPersonInputAt !== undefined)
    assert.ok(Date.parse(s.lastPersonInputAt!) >= t0 - 1000)
    assert.equal(s.conversationStart, 'echo do-agente', 'a later line does not replace the start')
    await waitUntil(() => typeof meta(a.slotId).lastPersonInputAt === 'string', 10_000, 'person input on disk')

    // Within the minute the disk is not written again.
    const saved = meta(a.slotId).lastPersonInputAt
    await sleep(30)
    rec.client.input(a.slotId, 'x')
    await sleep(300)
    assert.equal(meta(a.slotId).lastPersonInputAt, saved)
    await slots.stop(a.slotId)
    await slots.forget(a.slotId)
  })

  test('a slot where the person types first: the excerpt is hers, trimmed and capped', async () => {
    const b = (await rec.client.request({ t: 'create', kind: 'soul', cwd, start: true })).slot!
    await waitUntil(() => slots.readScreen(b.slotId).data.includes('READY'), 30_000, 'READY')
    rec.client.input(b.slotId, `#${'z'.repeat(200)}\r`)
    const s = await rec.state(b.slotId, (x) => x.hadConversation === true)
    assert.equal(s.conversationStart!.length, 120)
    assert.equal(s.creator?.kind, 'person')
    await slots.stop(b.slotId)
    await slots.forget(b.slotId)
  })

  test('a shell slot learns only THAT a line was submitted: no excerpt on disk or in the state', async () => {
    const sh = (await rec.client.request({ t: 'create', kind: 'shell', cwd, start: true })).slot!
    await waitUntil(() => slots.readScreen(sh.slotId).data.trim().length > 0, 30_000, 'prompt')
    rec.client.input(sh.slotId, '\r') // an empty Enter is not a conversation
    await sleep(300)
    assert.equal(slots.get(sh.slotId)!.hadConversation, false)
    rec.client.input(sh.slotId, 'export TOKEN=segredo-nao-gravar\r')
    const s = await rec.state(sh.slotId, (x) => x.hadConversation === true)
    assert.equal(s.conversationStart, undefined)
    await waitUntil(() => meta(sh.slotId).hadConversation === true, 10_000, 'on disk')
    assert.equal(meta(sh.slotId).conversationStart, undefined)
    assert.ok(!readFileSync(slotMetaPath(home, sh.slotId), 'utf8').includes('segredo'))
    await slots.stop(sh.slotId)
    await slots.forget(sh.slotId)
  })

  test('the run ends: endedAt is after createdAt, so the duration can be computed', async () => {
    const c = (await rec.client.request({ t: 'create', kind: 'shell', cwd, start: true })).slot!
    await slots.stop(c.slotId)
    const s = (await rec.client.request({ t: 'list' })).slots!.find((x) => x.slotId === c.slotId)!
    assert.ok(s.endedAt && s.createdAt && Date.parse(s.endedAt) >= Date.parse(s.createdAt))
    await slots.forget(c.slotId)
  })
})

describe('a session saved before these fields', () => {
  test('loads, with the new fields absent and nothing invented', async () => {
    const text = JSON.stringify({ v: 1, slotId: 'aaaa1111', agent: 'shell', cwd: 'C:/x', args: [], createdAt: '2026-01-01T00:00:00.000Z', want: 'ended', endedAt: '2026-01-01T01:00:00.000Z' })
    const m = parseSlotMeta(text, 'aaaa1111')!
    assert.ok(m)
    for (const k of ['creator', 'lastPersonInputAt', 'conversationStart', 'hadConversation'] as const) assert.equal(m[k], undefined)

    const home = tempHome()
    const d = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0 })
    await d.close()
    mkdirSync(join(home, 'slots'), { recursive: true })
    writeFileSync(slotMetaPath(home, 'aaaa1111'), text)
    const d2 = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0 })
    const r = await Recorder.connect(d2.pipe)
    try {
      const s = (await r.client.request({ t: 'list' })).slots!.find((x) => x.slotId === 'aaaa1111')!
      assert.ok(s, 'the old slot is listed')
      assert.equal(s.createdAt, '2026-01-01T00:00:00.000Z')
      assert.equal(s.endedAt, '2026-01-01T01:00:00.000Z')
      for (const k of ['creator', 'lastPersonInputAt', 'conversationStart', 'hadConversation'] as const) assert.equal(s[k], undefined, k)
    } finally { r.close(); await d2.close(); await removeHome(home) }
  })
})

describe('a guide whose conversation stayed on the other machine', () => {
  let home: string
  let daemon: Daemon
  let rec: Recorder
  const meta = (): Record<string, unknown> => JSON.parse(readFileSync(slotMetaPath(home, 'imported'), 'utf8'))

  before(async () => {
    home = tempHome()
    mkdirSync(join(home, 'slots'), { recursive: true })
    writeFileSync(slotMetaPath(home, 'imported'), JSON.stringify({ v: 1, slotId: 'imported', agent: 'claude', cwd: home, args: [], createdAt: '2026-01-01T00:00:00.000Z', conversationElsewhere: true }))
    const fake: AgentAdapter = {
      name: 'claude',
      plan: (): LaunchPlan => {
        const env: Record<string, string> = {}
        for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
        delete env.NODE_TEST_CONTEXT
        return { command: process.execPath, args: ['-e', IDLE], cwd: home, env }
      },
      sessionExists: async () => 'unknown',
      title: async (b) => b.title,
    }
    daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, readyFallbackMs: 60_000, minAgentAgeMs: 0, adapters: { claude: fake } })
    rec = await Recorder.connect(daemon.pipe)
  })
  after(async () => {
    rec?.close()
    await daemon?.close()
    await removeHome(home)
  })

  test('the state carries the mark through the start, and the first conversation here clears it', async () => {
    const started = (await rec.client.request({ t: 'start', slotId: 'imported' })).slot!
    assert.equal(started.conversationElsewhere, true)
    rec.client.input('imported', 'oi\r')
    const s = await rec.state('imported', (x) => x.hadConversation === true)
    assert.equal(s.conversationElsewhere, undefined)
    await waitUntil(() => meta().hadConversation === true, 10_000, 'on disk')
    assert.equal(meta().conversationElsewhere, undefined)
  })
})
