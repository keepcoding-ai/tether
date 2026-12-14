// The linked gestures (extensions/channels/daemon/fanout.ts, `channels.linked`): a common channel another extension keeps tied to
// a record of its own (an effort's channel). Real tetherd on a test home and test pipe, the real store and fan-out; the agents
// are fake `claude` slots (test/fixtures/channels/agent.cjs). The user's home, pipe and tetherd are never touched.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { DoorApi } from '../../src/daemon/door/types.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { createChannels, type Channels, type ChannelsApi, type LineEvent } from '../../extensions/channels/daemon/fanout.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { agentOwnerOf, isMember, USER } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))

describe('channels: the linked gestures (a channel tied to another extension\'s record)', () => {
  let home: string
  let daemon: Daemon
  let door: DoorHost
  let doorApi: DoorApi
  let ch: Channels
  const own = new DisposableStore()
  const logs: string[] = []
  const lines: LineEvent[] = []

  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = join(home, `echo-${input.slot.slotId}.log`)
      env.CHAN_LOG = join(home, `chan-${input.slot.slotId}.log`)
      env.OPEN_STREAM = '0'
      return { command: process.execPath, args: [AGENT], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async (b) => b.title,
  }
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  before(() => { contribution.channels = () => [] })
  after(() => { contribution.channels = savedChannels })

  before(async () => {
    home = tempHome()
    door = new DoorHost({ log: (m) => logs.push(m) })
    daemon = await startDaemon({
      home, pipe: uniquePipe(home), memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door,
      log: (m) => logs.push(m),
    })
    doorApi = door.apiFor('channels', own)
    own.add(doorApi.delivery.enable())
    const api: ChannelsApi = {
      slots: doorApi.slots, attention: doorApi.attention, delivery: doorApi.delivery,
      events: { emit: (name, payload) => { if (name === 'line') lines.push(JSON.parse(JSON.stringify(payload)) as LineEvent) } },
      settings: { get: () => undefined }, log: (m) => logs.push(m),
    }
    ch = createChannels(api, await openStore(fsIo, home))
  })
  after(async () => {
    ch?.dispose()
    await door.delivery.flush().catch(() => {})
    own.dispose()
    door.delivery.dispose()
    await daemon?.close()
    await door.mcp.close()
    await removeHome(home)
  })

  const running = async (name: string): Promise<string> => {
    const id = (await doorApi.slots.create({ kind: 'claude', cwd: home, name })).slotId
    await waitUntil(() => doorApi.slots.get(id)?.status === 'running', 30_000, `${name} running`)
    return id
  }
  const lastLine = (channelId: string): LineEvent['line'] => lines.filter((l) => l.channelId === channelId).at(-1)!.line

  let A: string, B: string, C: string
  let obra: string

  test('open: the owner owns and is a member; the line credits who did it; a taken name takes a suffix', async () => {
    A = await running('linked-a')
    B = await running('linked-b')
    C = await running('linked-c')
    const r = await ch.linked.open(A, { name: 'Obra Grande', title: 'Obra grande', by: A })
    assert.ok(r.ok, JSON.stringify(r))
    obra = r.channel.id
    assert.equal(r.channel.name, 'obra-grande')
    assert.equal(r.channel.title, 'Obra grande')
    assert.equal(agentOwnerOf(r.channel), A)
    assert.ok(isMember(r.channel, A))
    assert.deepEqual(r.line.event, { type: 'create', who: A, by: A })

    const twin = await ch.linked.open(B, { name: 'obra-grande', title: 'Outra obra', by: USER })
    assert.ok(twin.ok, JSON.stringify(twin))
    assert.equal(twin.channel.name, 'obra-grande-2')
    assert.equal(agentOwnerOf(twin.channel), B)
    assert.equal(twin.channel.createdBy, USER)
    assert.equal(twin.channel.members[B]?.by, 'user')
    assert.deepEqual(twin.line.event, { type: 'create', who: B, by: USER })

    const nobody = await ch.linked.open('s_none', { name: 'x', title: 'x', by: USER })
    assert.deepEqual(nobody, { ok: false, error: 'unknown-agent' })
  })

  test('setOwner: the new owner joins, the old one stays a member, one owner-changed line credits `by`; the same owner changes nothing', async () => {
    const r = await ch.linked.setOwner(obra, B, USER)
    assert.ok(r.ok && r.changed, JSON.stringify(r))
    const c = ch.store.get(obra)!
    assert.equal(agentOwnerOf(c), B)
    assert.ok(isMember(c, A) && isMember(c, B))
    assert.ok(!isMember(c, USER), 'who did the act does not join')
    assert.equal(c.members[B]?.by, 'user')
    assert.deepEqual(lastLine(obra).event, { type: 'owner-changed', who: B, by: USER })
    const again = await ch.linked.setOwner(obra, B, A)
    assert.ok(again.ok && !again.changed && again.line === undefined)
  })

  test('setOwner: who does not command the channel hands it to nobody (nothing changes); the agent owner does, credited', async () => {
    const made = await ch.linked.open(A, { name: 'so-o-dono', title: 'Só o dono', by: A })
    assert.ok(made.ok)
    const id = made.channel.id
    assert.ok((await ch.join(B, id)).ok)
    const before = JSON.stringify(ch.store.get(id))
    const last = await ch.store.lastSeq(id)
    for (const [to, by] of [[B, B], [C, C], [C, B], [B, C]] as const) assert.deepEqual(await ch.linked.setOwner(id, to, by), { ok: false, error: 'not-owner' })
    assert.equal(JSON.stringify(ch.store.get(id)), before)
    assert.equal(await ch.store.lastSeq(id), last, 'no line')
    assert.ok((await ch.deafen(USER, id, A)).ok)
    assert.deepEqual(await ch.linked.setOwner(id, B, A), { ok: false, error: 'deafened' }, 'an owner that does not hear does not command')
    assert.ok((await ch.undeafen(USER, id, A)).ok)
    const r = await ch.linked.setOwner(id, C, A)
    assert.ok(r.ok && r.changed, JSON.stringify(r))
    const c = ch.store.get(id)!
    assert.equal(agentOwnerOf(c), C)
    assert.equal(c.members[C]?.by, A)
    assert.deepEqual(lastLine(id).event, { type: 'owner-changed', who: C, by: A })
  })

  test('retitle: title and name follow, by anyone (no owner rule); a taken name takes a suffix; the same changes nothing', async () => {
    const r = await ch.linked.retitle(obra, 'Casa nova', 'casa-nova', C)
    assert.ok(r.ok && r.changed, JSON.stringify(r))
    assert.equal(r.was, 'obra-grande')
    assert.equal(r.channel.name, 'casa-nova')
    assert.equal(r.channel.title, 'Casa nova')
    assert.deepEqual(lastLine(obra).event, { type: 'rename', by: C })

    const onlyTitle = await ch.linked.retitle(obra, 'Casa Nova', 'casa-nova', A)
    assert.ok(onlyTitle.ok && onlyTitle.changed && onlyTitle.line === undefined)
    assert.equal(ch.store.get(obra)!.title, 'Casa Nova')

    const same = await ch.linked.retitle(obra, 'Casa Nova', 'casa-nova', A)
    assert.ok(same.ok && !same.changed)

    const twin = ch.store.findOpen('obra-grande-2')!
    const taken = await ch.linked.retitle(twin.id, 'Casa nova', 'casa-nova', USER)
    assert.ok(taken.ok, JSON.stringify(taken))
    assert.equal(taken.channel.name, 'casa-nova-2')
  })

  test('say: one line of the tether to a member, delivered to it alone; a non-member, a blank body, a closed or a desk channel is refused', async () => {
    const r = await ch.linked.say(obra, { body: 'Guga respondeu a decisão «X?»: sim', to: A, by: USER })
    assert.ok(r.ok, JSON.stringify(r))
    assert.deepEqual(r.line.from, { id: 'tether', name: 'tether', role: 'system' })
    assert.equal(r.line.kind, 'message')
    assert.equal(r.line.to?.length, 1)
    assert.equal(lastLine(obra).body, 'Guga respondeu a decisão «X?»: sim')
    assert.notEqual(r.receipt, undefined)
    assert.deepEqual(await ch.linked.say(obra, { body: 'oi', to: C, by: USER }), { ok: false, error: 'not-member' })
    assert.deepEqual(await ch.linked.say(obra, { body: '  ', to: A, by: USER }), { ok: false, error: 'bad-request' })
    assert.deepEqual(await ch.linked.say('c_none', { body: 'oi', to: A, by: USER }), { ok: false, error: 'unknown-channel' })
  })

  test('system.say: the tether speaks in any open channel (desk included), to a member alone or only in the record; non-member, blank, unknown and closed are refused', async () => {
    const quiet = await ch.system.say(obra, { body: 'só no registro', by: USER })
    assert.ok(quiet.ok, JSON.stringify(quiet))
    assert.deepEqual(quiet.line.from, { id: 'tether', name: 'tether', role: 'system' })
    assert.equal(quiet.line.kind, 'message')
    assert.equal(quiet.line.to, undefined)
    assert.equal(quiet.receipt, undefined)
    assert.equal(lastLine(obra).body, 'só no registro')

    const toA = await ch.system.say(obra, { body: 'para a dona', to: A, by: USER })
    assert.ok(toA.ok && toA.receipt !== undefined, JSON.stringify(toA))
    assert.equal(toA.line.to?.length, 1)

    assert.deepEqual(await ch.system.say(obra, { body: 'oi', to: C, by: USER }), { ok: false, error: 'not-member' })
    assert.deepEqual(await ch.system.say(obra, { body: ' ', by: USER }), { ok: false, error: 'bad-request' })
    assert.deepEqual(await ch.system.say('c_none', { body: 'oi', by: USER }), { ok: false, error: 'unknown-channel' })

    const desk = await ch.desk.open('system-desk', { name: 'mesa-system-desk', title: 'Mesa', owner: A, panes: [] })
    assert.ok(desk.ok, JSON.stringify(desk))
    const inDesk = await ch.system.say(desk.channel.id, { body: 'na mesa', to: A, by: USER })
    assert.ok(inDesk.ok && inDesk.receipt !== undefined, JSON.stringify(inDesk))
    assert.equal(lastLine(desk.channel.id).body, 'na mesa')

    const made = await ch.linked.open(B, { name: 'sera-fechado', title: 'Será fechado', by: B })
    assert.ok(made.ok)
    const shut = await ch.close(USER, made.channel.id)
    assert.ok(shut.ok, JSON.stringify(shut))
    assert.deepEqual(await ch.system.say(made.channel.id, { body: 'oi', to: B, by: USER }), { ok: false, error: 'closed' })
  })

  test('a desk channel is not a linked one; an unknown channel is refused', async () => {
    const desk = await ch.desk.open('linked-desk', { name: 'mesa-linked-desk', title: 'Mesa', owner: A, panes: [] })
    assert.ok(desk.ok, JSON.stringify(desk))
    assert.deepEqual(await ch.linked.setOwner(desk.channel.id, B, USER), { ok: false, error: 'bad-request' })
    assert.deepEqual(await ch.linked.retitle(desk.channel.id, 'X', 'x', USER), { ok: false, error: 'bad-request' })
    assert.deepEqual(await ch.linked.say(desk.channel.id, { body: 'oi', to: A, by: USER }), { ok: false, error: 'bad-request' })
    assert.deepEqual(await ch.linked.setOwner('c_none', B, USER), { ok: false, error: 'unknown-channel' })
  })
})
