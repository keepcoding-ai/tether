// The desk channel following its desk (extensions/channels/daemon/desk-channel.ts, slice F1) in a real tetherd on a test home
// and test pipe: the real desk map (`desk-map` over the pipe), the real door objects of for-agents feeding a desk owner feed
// through bindDeskOwners (the for-agents side of F0), the real store and the fan-out. The agents are fake `claude` slots
// (test/fixtures/channels/agent.cjs). No real agent; the user's home, pipe and tetherd are never touched.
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
import type { DeskMap, DeskMapDesk } from '../../src/daemon/protocol.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { bindDeskOwners, createDeskOwnerFeed, type DeskOwnerPublisher } from '../../extensions/for-agents/desk-owners.ts'
import { wireDeskChannels } from '../../extensions/channels/daemon/desk-channel.ts'
import { createChannels, type Channels, type ChannelsApi, type LineEvent } from '../../extensions/channels/daemon/fanout.ts'
import { openStore, type ChannelStore } from '../../extensions/channels/daemon/store.ts'
import { agentOwnerOf, deskChannelId, isMember, USER, type Channel } from '../../extensions/channels/rules.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))

describe('the desk channel (F1)', () => {
  let home: string
  let pipe: string
  let daemon: Daemon
  let rec: Recorder
  let door: DoorHost
  const own = new DisposableStore()
  let doorApi: DoorApi
  let forAgents: DoorApi
  let ch: Channels
  let feed: DeskOwnerPublisher
  let binding: { dispose(): void }[] = []
  const logs: string[] = []
  /** Every channel id the desk channel asked the store for, and how many times it listed every channel. */
  const asked = new Set<string>()
  let listed = 0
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
  // The fake is `node <script>`: the door's channel flag (first in the plan once the delivery is on) would be read by node.
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  before(() => { contribution.channels = () => [] })
  after(() => { contribution.channels = savedChannels })

  const bind = (): void => { binding = bindDeskOwners(forAgents.objects, feed) }
  const unbind = (): void => { for (const d of binding) d.dispose(); binding = [] }
  /** The desk channel's wiring; a new one is the desk channel after the tetherd restarts (nothing seen, the store on disk). */
  let wiring: { dispose(): void }[] = []
  let store: ChannelStore
  const rewire = (): void => {
    for (const d of wiring) d.dispose()
    wiring = wireDeskChannels({ desks: doorApi.desks, slots: doorApi.slots, log: (m) => logs.push(m) }, Promise.resolve({ ...ch, store }), feed)
  }

  before(async () => {
    home = tempHome()
    pipe = uniquePipe(home)
    door = new DoorHost({ personName: () => 'usuário', log: (m) => logs.push(m) })
    daemon = await startDaemon({
      home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door,
      log: (m) => logs.push(m), onSlot: (kind, slot) => { if (kind === 'removed') void ch?.forgotten(slot.slotId) },
    })
    rec = await Recorder.connect(daemon.pipe)
    doorApi = door.apiFor('channels', own)
    forAgents = door.apiFor('for-agents', own)
    own.add(doorApi.delivery.enable())
    const api: ChannelsApi = {
      slots: doorApi.slots, attention: doorApi.attention, delivery: doorApi.delivery,
      events: { emit: (name, payload) => { if (name === 'line') lines.push(JSON.parse(JSON.stringify(payload)) as LineEvent) } }, settings: { get: () => undefined }, log: (m) => logs.push(m),
    }
    feed = createDeskOwnerFeed()
    ch = createChannels(api, await openStore(fsIo, home), undefined, undefined, feed)
    // The desk channel sees the store through a counter: it proves which channels it looks at.
    const real = ch.store
    store = { ...real, get: (id) => { asked.add(id); return real.get(id) }, channels: () => { listed++; return real.channels() } }
    bind()
    rewire()
  })
  after(async () => {
    unbind()
    for (const d of wiring) d.dispose()
    ch?.dispose()
    await door.delivery.flush().catch(() => {})
    own.dispose()
    door.delivery.dispose()
    rec?.close()
    await daemon?.close()
    await door.mcp.close()
    await removeHome(home)
  })

  const running = async (name: string): Promise<string> => {
    const id = (await doorApi.slots.create({ kind: 'claude', cwd: home, name })).slotId
    await waitUntil(() => doorApi.slots.get(id)?.status === 'running', 30_000, `${name} running`)
    return id
  }
  const desks: Record<string, DeskMapDesk> = {}
  const deskOf = (id: string, name: string, panes: string[], kind: 'queue' | 'system' = 'queue'): DeskMapDesk =>
    ({ id, name, kind, panes: panes.map((p) => ({ id: p, type: 'terminal' })) })
  async function sendMap(): Promise<void> {
    const map: DeskMap = { desks: Object.values(desks), drawer: [] }
    await rec.client.request({ t: 'desk-map', map })
    await waitUntil(() => JSON.stringify(doorApi.desks.map()) === JSON.stringify(map), 5000, 'the map')
  }
  let tick = Date.parse('2026-11-22T10:00:00Z')
  const give = (deskId: string, owner: string): Promise<void> =>
    forAgents.objects.set('desk', deskId, 'owner', { owner, since: new Date(Math.max(++tick, Date.now())).toISOString(), givenBy: 'user' })
  const revoke = (deskId: string): Promise<void> => forAgents.objects.set('desk', deskId, 'owner', undefined)
  const channelOf = (deskId: string): Channel | undefined => ch.store.get(deskChannelId(deskId))
  const until = (what: string, ok: (c: Channel | undefined) => boolean, deskId = 'd1'): Promise<void> =>
    waitUntil(() => ok(channelOf(deskId)), 10_000, what)
  const bodies = async (deskId = 'd1'): Promise<string[]> => lines.filter((e) => e.channelId === deskChannelId(deskId)).map((e) => e.line.body)
  const lastSeq = async (deskId = 'd1'): Promise<number> =>
    Math.max(0, ...lines.filter((e) => e.channelId === deskChannelId(deskId)).map((e) => e.line.seq))
  /**
   * Waits for the line `body` after seq `after`, by the `line` events (reading the history while a gesture runs would race
   * it): the gesture that writes the line has done its structure first.
   */
  const said = (body: string, deskId = 'd1', after = 0): Promise<void> =>
    waitUntil(() => lines.some((e) => e.channelId === deskChannelId(deskId) && e.line.seq > after && e.line.body === body), 10_000,
      `the line "${body}" in ${deskId}: ${JSON.stringify(lines.filter((e) => e.channelId === deskChannelId(deskId)).map((e) => e.line.body))}`)

  let owner: string
  let other: string
  let pane: string
  let shell: string

  test('the desk gets an owner: the channel is born, named by the slug of the desk (C14), owner and agent panes by the desk; no shell', async () => {
    owner = await running('dono')
    other = await running('outro')
    pane = await running('guia')
    shell = (await doorApi.slots.create({ kind: 'shell', cwd: home, start: false })).slotId
    desks.d1 = deskOf('d1', 'Obra Nova', [owner, other, pane, shell])
    await sendMap()
    await sleep(100)
    assert.equal(channelOf('d1'), undefined, 'no owner, no channel')
    await give('d1', owner)
    await said('#obra-nova-desk nasceu com a mesa · owner: dono')
    const c = channelOf('d1')!
    assert.equal(c.name, 'obra-nova-desk')
    assert.equal(c.title, 'Obra Nova')
    assert.equal(c.desk, 'd1')
    assert.equal(agentOwnerOf(c), owner)
    assert.deepEqual(Object.keys(c.members).sort(), [owner, other, pane, 'user'].sort(), 'the shell is not a member')
    for (const m of Object.values(c.members)) assert.equal(m.by, 'desk')
  })

  test('the desk passes to another owner: the owner changes, the old one stays a member', async () => {
    await give('d1', other)
    await said('#obra-nova-desk agora é de outro')
    assert.equal(agentOwnerOf(channelOf('d1')!), other)
    assert.ok(isMember(channelOf('d1')!, owner))
  })

  test('revoked: closed by the person and readable; given again (another owner) the same channel reopens with its history', async () => {
    const lines = (await bodies()).length
    await revoke('d1')
    await said('#obra-nova-desk foi encerrado: a mesa ficou sem dono')
    assert.equal(channelOf('d1')!.closed!.by, USER)
    assert.deepEqual(await ch.reopen(USER, deskChannelId('d1')), { ok: false, error: 'desk' }, 'not by hand (C17)')
    await give('d1', owner)
    await said('#obra-nova-desk foi reaberto: a mesa é de dono')
    const c = channelOf('d1')!
    assert.equal(c.closed, undefined)
    assert.equal(agentOwnerOf(c), owner)
    assert.equal(c.name, 'obra-nova-desk')
    const now = await bodies()
    assert.ok(now.length > lines + 1, 'the history goes on')
    assert.equal(now.at(-1), '#obra-nova-desk foi reaberto: a mesa é de dono')
  })

  test('the desk renamed: the title follows, the name stays', async () => {
    desks.d1 = { ...desks.d1!, name: 'Obra Velha' }
    await sendMap()
    await until('title', (c) => c!.title === 'Obra Velha')
    assert.equal(channelOf('d1')!.name, 'obra-nova-desk')
  })

  test('the owner removed from the channel: it stays open, the person commands; the same owner given again joins and owns', async () => {
    assert.ok((await ch.remove(USER, deskChannelId('d1'), owner)).ok)
    await sleep(200)
    let c = channelOf('d1')!
    assert.equal(c.closed, undefined)
    assert.equal(agentOwnerOf(c), undefined, 'the person commands')
    assert.ok(c.removed?.includes(owner))
    const from = await lastSeq()
    await give('d1', owner)
    await said('#obra-nova-desk agora é de dono', 'd1', from)
    c = channelOf('d1')!
    assert.equal(agentOwnerOf(c), owner)
    assert.ok(isMember(c, owner))
    assert.ok(!c.removed?.includes(owner))
  })

  test('for-agents off: the channels stay as they are; on again, one pass reconciles', async () => {
    unbind()
    assert.equal(feed.active, false)
    await revoke('d1')
    desks.d1 = { ...desks.d1!, name: 'Obra Desligada' }
    await sendMap()
    await sleep(300)
    let c = channelOf('d1')!
    assert.equal(c.closed, undefined, 'nothing follows while off')
    assert.equal(c.title, 'Obra Velha')
    // Another desk, owned, so the activation has something to publish.
    desks.d2 = deskOf('d2', 'Obra', [])
    await sendMap()
    await give('d2', other)
    await sleep(200)
    assert.equal(channelOf('d2'), undefined, 'nothing is born while off')
    const from = await lastSeq()
    bind()
    await said('#obra-nova-desk foi encerrado: a mesa ficou sem dono', 'd1', from)
    await said('#obra-desk nasceu com a mesa · owner: outro', 'd2')
    assert.equal(channelOf('d2')!.name, 'obra-desk')
  })

  test('a common channel of the same name does not collide: the desk room has its own (-desk)', async () => {
    const made = await ch.create(USER, { name: 'praca' })
    assert.ok(made.ok)
    desks.d3 = deskOf('d3', 'Praça', [pane])
    await sendMap()
    await give('d3', pane)
    await said('#praca-desk nasceu com a mesa · owner: guia', 'd3')
    assert.equal(channelOf('d3')!.name, 'praca-desk')
    assert.equal(channelOf('d3')!.title, 'Praça')
    assert.equal(channelOf('d3')!.nameBy, 'desk')
  })

  test('a name still taken (a common channel already called feira-desk) gets the suffix (C14)', async () => {
    assert.ok((await ch.create(USER, { name: 'feira-desk' })).ok)
    desks.d10 = deskOf('d10', 'Feira', [pane])
    await sendMap()
    await give('d10', pane)
    await said('#feira-desk-2 nasceu com a mesa · owner: guia', 'd10')
    assert.equal(channelOf('d10')!.name, 'feira-desk-2')
    delete desks.d10
    await sendMap()
    await said('#feira-desk-2 foi encerrado: a mesa foi fechada', 'd10')
  })

  test('the desk closed (gone from the map): the channel is closed', async () => {
    delete desks.d3
    await sendMap()
    await said('#praca-desk foi encerrado: a mesa foi fechada', 'd3')
    assert.equal(channelOf('d3')!.closed!.by, USER)
  })

  test('the owner forgotten (ended): the channel is closed by the person', async () => {
    const gone = await running('esquecido')
    desks.d4 = deskOf('d4', 'Quarta', [gone, other])
    await sendMap()
    await give('d4', gone)
    await said('#quarta-desk nasceu com a mesa · owner: esquecido', 'd4')
    // for-agents marks the ownership ended when the owner's pane is forgotten.
    await doorApi.slots.forget(gone)
    await forAgents.objects.set('desk', 'd4', 'owner', { owner: gone, since: new Date().toISOString(), givenBy: 'user', ended: { at: new Date().toISOString(), name: 'esquecido' } })
    await said('#quarta-desk foi encerrado: a guia dona da mesa foi fechada', 'd4')
    assert.equal(channelOf('d4')!.closed!.by, USER)
    assert.equal(channelOf('d4')!.ownerEnded?.why, 'forgotten')
  })

  test('a system desk has no channel', async () => {
    desks.sys = deskOf('sys', 'Sistema', [other], 'system')
    await sendMap()
    await give('sys', other)
    await sleep(300)
    assert.equal(channelOf('sys'), undefined)
  })

  test('the panes follow the desk: in joins, out leaves if the desk brought it; removed stays out until it leaves the desk; by hand stays', async () => {
    const outsider = await running('de-fora')
    const a = await running('movel')
    const b = await running('tirada')
    const hand = await running('a-mao')
    const id = deskChannelId('d5')
    desks.d5 = deskOf('d5', 'Quinta', [a])
    await sendMap()
    await give('d5', outsider)
    await said('#quinta-desk nasceu com a mesa · owner: de-fora', 'd5')
    assert.deepEqual(Object.keys(channelOf('d5')!.members).sort(), [outsider, a, 'user'].sort(), 'the owner from outside the desk joins too')

    desks.d5 = deskOf('d5', 'Quinta', [a, b])
    await sendMap()
    await said('tirada entrou em #quinta-desk', 'd5')
    assert.equal(channelOf('d5')!.members[b]!.by, 'desk')

    desks.d5 = deskOf('d5', 'Quinta', [b])
    await sendMap()
    await said('movel saiu de #quinta-desk', 'd5')
    assert.ok(!isMember(channelOf('d5')!, a))
    assert.ok(isMember(channelOf('d5')!, outsider), 'the owner never leaves by the desk')

    // Joined by hand: it stays whatever the desk does.
    assert.ok((await ch.join(USER, id, hand)).ok)
    desks.d5 = deskOf('d5', 'Quinta', [b, hand])
    await sendMap()
    desks.d5 = deskOf('d5', 'Quinta', [b])
    await sendMap()
    await sleep(200)
    assert.equal(channelOf('d5')!.members[hand]?.by, USER, 'by hand stays')

    // Removed: the desk does not bring it back; out of the desk and in again, it joins.
    assert.ok((await ch.remove(USER, id, b)).ok)
    desks.d5 = deskOf('d5', 'Quinta Feira', [b])
    await sendMap()
    await until('title', (x) => x!.title === 'Quinta Feira', 'd5')
    await sleep(200)
    assert.ok(!isMember(channelOf('d5')!, b) && channelOf('d5')!.removed?.includes(b))
    desks.d5 = deskOf('d5', 'Quinta Feira', [])
    await sendMap()
    await until('out of removed', (x) => !x!.removed?.includes(b), 'd5')
    const from = await lastSeq('d5')
    desks.d5 = deskOf('d5', 'Quinta Feira', [b])
    await sendMap()
    await said('tirada entrou em #quinta-desk', 'd5', from)

    // Another owner: the old one, outside the desk, stays a member.
    await give('d5', b)
    await said('#quinta-desk agora é de tirada', 'd5')
    desks.d5 = deskOf('d5', 'Quinta Feira', [b, hand])
    await sendMap()
    await sleep(200)
    assert.ok(isMember(channelOf('d5')!, outsider))

    // for-agents off: a pane coming in is not followed; on again, the pass brings it.
    unbind()
    desks.d5 = deskOf('d5', 'Quinta Feira', [b, hand, a])
    await sendMap()
    await sleep(300)
    assert.ok(!isMember(channelOf('d5')!, a), 'nothing follows while off')
    const off = await lastSeq('d5')
    bind()
    await said('movel entrou em #quinta-desk', 'd5', off)

    // Closed, a pane leaves the desk; reopened, the members are the desk's then.
    await revoke('d5')
    await said('#quinta-desk foi encerrado: a mesa ficou sem dono', 'd5')
    desks.d5 = deskOf('d5', 'Quinta Feira', [b, hand])
    await sendMap()
    const closed = await lastSeq('d5')
    await give('d5', b)
    await said('#quinta-desk foi reaberto: a mesa é de tirada', 'd5', closed)
    await said('movel saiu de #quinta-desk', 'd5', closed)
    assert.ok(isMember(channelOf('d5')!, b) && isMember(channelOf('d5')!, hand))
  })

  test('no sweep: only the channels of desks with an owner or an open desk channel are looked at, every channel listed once', async () => {
    const desksSeen = new Set([...asked].map((id) => id.replace(/^desk_/, '')))
    for (const d of desksSeen) assert.ok(['d1', 'd2', 'd3', 'd4', 'd5', 'd10', 'sys'].includes(d), d)
    assert.ok(![...asked].some((id) => id.startsWith('c_')), 'no common channel is looked at')
    assert.equal(listed, 1, 'every channel listed only at the start')
    // A desk with no owner and no channel: a map change does not look at it.
    asked.clear()
    desks.d9 = deskOf('d9', 'Sem dono', [pane])
    await sendMap()
    await sleep(200)
    assert.ok(!asked.has(deskChannelId('d9')))
    assert.equal(channelOf('d9'), undefined)
  })

  test('the tetherd restarted: the first pass takes no member the desk brought out (in the desk, or the old owner from outside)', async () => {
    const outsider = await running('antigo')
    const p = await running('sexta-a')
    const q = await running('sexta-b')
    desks.d6 = deskOf('d6', 'Sexta', [p, q])
    await sendMap()
    await give('d6', outsider)
    await said('#sexta-desk nasceu com a mesa · owner: antigo', 'd6')
    await give('d6', p)
    await said('#sexta-desk agora é de sexta-a', 'd6')
    assert.equal(channelOf('d6')!.members[outsider]?.by, 'desk', 'the old owner from outside stays a member by the desk')
    const from = await lastSeq('d6')
    rewire()
    desks.d6 = deskOf('d6', 'Sexta Feira', [p, q])
    await sendMap()
    await until('title', (x) => x!.title === 'Sexta Feira', 'd6')
    await sleep(300)
    const c = channelOf('d6')!
    assert.deepEqual(lines.filter((e) => e.channelId === deskChannelId('d6') && e.line.seq > from).map((e) => e.line.body), [], 'no line: nobody left')
    assert.ok(isMember(c, q), 'the pane in the desk stays')
    assert.ok(isMember(c, outsider), 'the old owner from outside stays, as before the restart')
  })

  test('the start pass only opens and realigns: a feed that is still empty at the start does not close an open channel; a real event does', async () => {
    const o = await running('setima-a')
    desks.d7 = deskOf('d7', 'Setima', [o])
    await sendMap()
    await give('d7', o)
    await said('#setima-desk nasceu com a mesa · owner: setima-a', 'd7')
    const from = await lastSeq('d7')
    // A tetherd start whose feed is active and ready but has not delivered the owner yet.
    const late = createDeskOwnerFeed()
    late.setActive(true)
    late.markReady()
    for (const d of wiring) d.dispose()
    wiring = wireDeskChannels({ desks: doorApi.desks, slots: doorApi.slots, log: (m) => logs.push(m) }, Promise.resolve({ ...ch, store }), late)
    await sleep(400)
    assert.equal(channelOf('d7')!.closed, undefined, 'the absent fact does not close')
    // The feed arrives with the owner: nothing changes.
    const fact = { deskId: 'd7', owner: o, since: channelOf('d7')!.createdAt }
    late.publish('d7', fact)
    await sleep(300)
    assert.equal(channelOf('d7')!.closed, undefined)
    assert.deepEqual(lines.filter((e) => e.channelId === deskChannelId('d7') && e.line.seq > from).map((e) => e.line.body), [], 'no new line')
    // A real event taking the owner away closes it.
    late.publish('d7', undefined)
    await said('#setima-desk foi encerrado: a mesa ficou sem dono', 'd7', from)
    assert.equal(channelOf('d7')!.closed!.by, USER)
    rewire()
  })

  test('a hibernated and a suspended pane change desks: both channels say so, nothing is delivered to them and neither wakes', async () => {
    const o = await running('mudanca-dona')
    const sleeps = await running('mudanca-dormindo')
    const rests = await running('mudanca-suspensa')
    desks.d20 = deskOf('d20', 'Mudanca Um', [o, sleeps, rests])
    desks.d21 = deskOf('d21', 'Mudanca Dois', [])
    await sendMap()
    for (const d of ['d20', 'd21']) await give(d, o)
    await said('#mudanca-um-desk nasceu com a mesa · owner: mudanca-dona', 'd20')
    await said('#mudanca-dois-desk nasceu com a mesa · owner: mudanca-dona', 'd21')
    await waitUntil(() => isMember(channelOf('d20')!, sleeps) && isMember(channelOf('d20')!, rests), 10_000, 'both in the first channel')
    const marked = [{ id: sleeps, type: 'terminal', asleep: true as const }, { id: rests, type: 'terminal', suspended: true as const }]
    desks.d20 = { ...desks.d20, panes: [{ id: o, type: 'terminal' }, ...marked] }
    await sendMap()
    await rec.client.request({ t: 'stop', slotId: sleeps, why: 'hibernate' })
    await rec.client.request({ t: 'stop', slotId: rests, why: 'suspend' })
    const down = (id: string): boolean => { const s = doorApi.slots.get(id); return s !== undefined && s.pid === undefined && !['running', 'starting', 'queued'].includes(s.status) }
    await waitUntil(() => down(sleeps) && down(rests), 15_000, 'both stopped')
    const waiting = (id: string): number => doorApi.delivery.pending(id).length
    const before = [waiting(sleeps), waiting(rests)]
    const from = logs.length

    desks.d20 = { ...desks.d20, panes: [{ id: o, type: 'terminal' }] }
    desks.d21 = { ...desks.d21, panes: marked }
    await sendMap()
    await waitUntil(() => [sleeps, rests].every((a) => isMember(channelOf('d21')!, a) && !isMember(channelOf('d20')!, a)), 10_000, 'both left one channel and entered the other')
    await sleep(1500) // room for a late resume
    assert.ok(down(sleeps) && down(rests), 'neither has a process')
    assert.deepEqual([doorApi.slots.get(sleeps)!.want, doorApi.slots.get(rests)!.want], ['asleep', 'suspended'])
    assert.deepEqual([waiting(sleeps), waiting(rests)], before, 'nothing was queued for them')
    const about = (id: string): string[] => logs.slice(from).filter((l) => l.includes(id) && /retomada|spawned pid|relaunching/.test(l))
    assert.deepEqual([...about(sleeps), ...about(rests)], [])

    // The probe is sharp: a real delivery does resume the suspended pane (and only that one).
    for (const id of [sleeps, rests]) await doorApi.delivery.deliver(id, { kind: 'notice', from: { name: 'tether', id: 'tether', role: 'system' }, body: 'contraprova' })
    await waitUntil(() => about(rests).some((l) => l.includes('retomada')), 10_000, 'the delivery resumes the suspended pane')
    assert.deepEqual(about(sleeps), [])
  })

  test('the owner of the desk commands its channel when the channel is of another, and no common channel; without the desk, nothing', async () => {
    const a = await running('mesa-a')
    const b = await running('mesa-b')
    desks.d22 = deskOf('d22', 'Comando', [a, b])
    await sendMap()
    await give('d22', a)
    await said('#comando-desk nasceu com a mesa · owner: mesa-a', 'd22')
    const id = deskChannelId('d22')
    await until('both in', (c) => isMember(c!, a) && isMember(c!, b), 'd22')
    assert.ok((await ch.store.setOwner(id, { kind: 'agent', id: b, name: 'mesa-b' })).ok)
    assert.equal(agentOwnerOf(channelOf('d22')!), b)
    const muted = await ch.mute(a, id, b)
    assert.ok(muted.ok && muted.changed)
    assert.ok((await ch.unmute(a, id, b)).ok)
    const common = await ch.create(b, { name: 'fora-da-mesa' })
    assert.ok(common.ok)
    assert.ok((await ch.join(a, common.channel.id)).ok)
    assert.deepEqual(await ch.quiet(a, common.channel.id, true), { ok: false, error: 'not-owner' })
    await forAgents.objects.set('desk', 'd22', 'owner', { owner: a, since: new Date().toISOString(), givenBy: 'user', ended: { at: new Date().toISOString(), name: 'mesa-a' } })
    assert.deepEqual(await ch.mute(a, id, b), { ok: false, error: 'not-owner' }, 'the desk has no live owner')
  })

  test('the desk channel renamed by its owner keeps the new name through the desk renamed, another owner, closed and reopened, and the tetherd restarted', async () => {
    const a = await running('nona-a')
    const b = await running('nona-b')
    desks.d9 = deskOf('d9', 'Nona', [a, b])
    await sendMap()
    await give('d9', a)
    await said('#nona-desk nasceu com a mesa · owner: nona-a', 'd9')
    const id = deskChannelId('d9')
    assert.deepEqual(await ch.rename(b, id, 'nove'), { ok: false, error: 'not-owner' }, 'a member that is not the owner')
    const r = await ch.rename(a, id, 'nove')
    assert.ok(r.ok && r.changed && r.was === 'nona-desk')
    await said('#nona-desk agora é #nove, por nona-a', 'd9')
    assert.equal(channelOf('d9')!.title, 'Nona', 'the title stays')
    assert.equal(channelOf('d9')!.nameBy, 'hand', 'the name is no longer the desk\'s')
    const kept = (what: string): void => assert.equal(channelOf('d9')!.name, 'nove', what)

    desks.d9 = { ...desks.d9!, name: 'Nona Feira' }
    await sendMap()
    await until('title', (c) => c!.title === 'Nona Feira', 'd9')
    kept('the desk renamed')

    let from = await lastSeq('d9')
    await give('d9', b)
    await said('#nove agora é de nona-b', 'd9', from)
    kept('another owner')

    from = await lastSeq('d9')
    await revoke('d9')
    await said('#nove foi encerrado: a mesa ficou sem dono', 'd9', from)
    kept('closed')
    // Restarted while closed: the record on disk has the name, and a fresh desk wiring reopens it by that name.
    assert.equal((await openStore(fsIo, home)).get(id)!.name, 'nove', 'on disk')
    rewire()
    from = await lastSeq('d9')
    await give('d9', a)
    await said('#nove foi reaberto: a mesa é de nona-a', 'd9', from)
    kept('reopened after the restart')

    // Restarted while open: the first pass realigns the title and keeps the name.
    rewire()
    desks.d9 = { ...desks.d9!, name: 'Nona de Novo' }
    await sendMap()
    await until('title', (c) => c!.title === 'Nona de Novo', 'd9')
    kept('the desk renamed after the restart')
    from = await lastSeq('d9')
    await give('d9', b)
    await said('#nove agora é de nona-b', 'd9', from)
    kept('another owner after the restart')

    // The person renames it too.
    const byUser = await ch.rename(USER, id, 'nove-b')
    assert.ok(byUser.ok && byUser.changed)
    await said('#nove agora é #nove-b, por usuário', 'd9')
  })

  test('for-agents on again with no desk owned: one pass reconciles at once, with no change of the desk map', async () => {
    unbind()
    // While off, every desk loses its owner: on again, the feed publishes nothing.
    for (const d of ['d1', 'd2', 'd4', 'd5', 'd6', 'sys']) await revoke(d)
    await sleep(200)
    assert.equal(channelOf('d6')!.closed, undefined, 'nothing follows while off')
    const from = await lastSeq('d6')
    bind()
    await said('#sexta-desk foi encerrado: a mesa ficou sem dono', 'd6', from)
    assert.equal(channelOf('d6')!.closed!.by, USER)
  })

  // ---- the room of the desk channels that already existed (nameBy absent) ----
  /** A desk channel as the tetherd wrote it before `nameBy`: born with `room`, the marker absent. */
  const legacyChannel = async (deskId: string, room: string, title: string): Promise<Channel> => {
    const r = await ch.desk.open(deskId, { name: room, title, owner, panes: [] })
    assert.ok(r.ok)
    delete r.channel.nameBy
    return r.channel
  }
  const roomLine = (deskId: string, body: string): LineEvent | undefined => lines.find((e) => e.channelId === deskChannelId(deskId) && e.line.body === body)

  test('migration: a desk channel that still has the plain name its desk gave it takes -desk, once, and the members are told', async () => {
    assert.ok((await ch.create(USER, { name: 'tether' })).ok, 'the common channel that made it tether-2')
    await legacyChannel('d11', 'tether-2', 'Tether')
    desks.d11 = deskOf('d11', 'Tether', [owner])
    await sendMap()
    await give('d11', owner)
    const told = '#tether-2 agora é #tether-desk: o canal da mesa passou a levar o sufixo -desk'
    await said(told, 'd11')
    const c = channelOf('d11')!
    assert.equal(c.name, 'tether-desk')
    assert.equal(c.nameBy, 'desk')
    assert.equal(ch.store.findOpen('tether')?.desk, undefined, 'the common channel keeps its name')
    const line = roomLine('d11', told)!.line
    assert.deepEqual([line.event?.type, line.event?.by, line.from.role], ['rename', undefined, 'system'])
    assert.equal((await openStore(fsIo, home)).get(c.id)!.nameBy, 'desk', 'on disk')

    // Idempotent: a restart and the desk renamed change nothing more (the title follows, the name stays).
    const settled = await lastSeq('d11')
    rewire()
    desks.d11 = { ...desks.d11!, name: 'Tether Novo' }
    await sendMap()
    await until('title', (x) => x!.title === 'Tether Novo', 'd11')
    await sleep(200)
    assert.equal(channelOf('d11')!.name, 'tether-desk')
    assert.equal(await lastSeq('d11'), settled, 'no second line')

    // A name chosen by hand after it sticks through the same.
    assert.ok((await ch.rename(USER, c.id, 'meu-tether')).ok)
    rewire()
    desks.d11 = { ...desks.d11!, name: 'Tether Outro' }
    await sendMap()
    await until('title', (x) => x!.title === 'Tether Outro', 'd11')
    await sleep(200)
    assert.equal(channelOf('d11')!.name, 'meu-tether')
    assert.equal(channelOf('d11')!.nameBy, 'hand')
  })

  test('migration: a name taken by another open channel falls to -2', async () => {
    assert.ok((await ch.create(USER, { name: 'bairro-desk' })).ok)
    await legacyChannel('d15', 'bairro-2', 'Bairro')
    desks.d15 = deskOf('d15', 'Bairro', [owner])
    await sendMap()
    await give('d15', owner)
    await said('#bairro-2 agora é #bairro-desk-2: o canal da mesa passou a levar o sufixo -desk', 'd15')
    assert.equal(channelOf('d15')!.name, 'bairro-desk-2')
  })

  test('migration: a desk channel renamed by hand, or whose desk changed name since, is marked hand and never touched', async () => {
    const renamed = await legacyChannel('d12', 'academia-2', 'Academia')
    assert.ok((await ch.rename(USER, renamed.id, 'academia-desk')).ok, 'renamed to the new form by hand')
    delete renamed.nameBy
    const away = await legacyChannel('d13', 'antiga', 'Antiga')
    desks.d12 = deskOf('d12', 'Academia', [owner])
    desks.d13 = deskOf('d13', 'Outra', [owner])
    await sendMap()
    const before = { d12: await lastSeq('d12'), d13: await lastSeq('d13') }
    await give('d12', owner)
    await give('d13', owner)
    await until('judged', (c) => c!.nameBy === 'hand', 'd12')
    await until('judged', (c) => c!.nameBy === 'hand', 'd13')
    await sleep(200)
    assert.equal(channelOf('d12')!.name, 'academia-desk')
    assert.equal(channelOf('d13')!.name, away.name)
    assert.equal(channelOf('d13')!.name, 'antiga')
    assert.equal(await lastSeq('d12'), before.d12, 'no line: nobody was told')
    assert.equal(await lastSeq('d13'), before.d13, 'no line: nobody was told')
  })

  test('migration: a closed desk channel is not touched; reopened by its desk, it is open and takes the desk room', async () => {
    const shut = await legacyChannel('d14', 'velha-2', 'Velha')
    assert.ok((await ch.desk.close(shut.id, 'gone')).ok)
    desks.d14 = deskOf('d14', 'Velha', [owner])
    await sendMap()
    const closedAt = await lastSeq('d14')
    await sleep(300)
    assert.equal(channelOf('d14')!.name, 'velha-2')
    assert.equal(channelOf('d14')!.nameBy, undefined, 'not looked at while closed')
    assert.equal(await lastSeq('d14'), closedAt)
    await give('d14', owner)
    await said('#velha-2 agora é #velha-desk: o canal da mesa passou a levar o sufixo -desk', 'd14')
    assert.equal(channelOf('d14')!.closed, undefined)
    assert.equal(channelOf('d14')!.nameBy, 'desk')
  })
})
