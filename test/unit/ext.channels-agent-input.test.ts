// The channel commands with an input (an agent's) and without one (the person's box): the act is asked of tetherd by id, nothing
// opens or comes forward, and a target that does not exist is refused.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TetherUi } from '../../app/renderer/ext-api.ts'
import { PERSONS_POWER } from '../../extensions/command-input.ts'
import { commandFunction } from '../../app/renderer/window-functions.ts'
import type { ChannelSummary } from '../../extensions/channels/daemon/requests.ts'
import { CMD, manifest } from '../../extensions/channels/manifest.ts'
import { createCommands } from '../../extensions/channels/renderer/commands.ts'
import { paneCommands } from '../../extensions/channels/renderer/pane-commands.ts'
import { assertDeclared, assertPersonsActsAreOfTheHouse, failureOf, resultOf, windowOf } from './window-commands.ts'

const sum = (over: Partial<ChannelSummary> & { id: string; name: string }): ChannelSummary => ({
  title: over.name, owner: { kind: 'user' }, members: 1, seenByUser: 0, createdAt: '2026-12-01T10:00:00Z', ...over,
})

function setup(o: { choice?: string; many?: string[]; pick?: string; lines?: object[]; pages?: { lines: object[]; more: boolean }[] } = {}) {
  const asked: [string, Record<string, unknown>][] = []
  /** The call each act was asked with. */
  const calls: unknown[] = []
  const boxes: string[] = []
  const toasts: { action?: { run(): void } }[] = []
  const opened: string[][] = []
  const list = [sum({ id: 'c1', name: 'obra' }), sum({ id: 'c2', name: 'velho', closed: { at: '2026-12-02T10:00:00Z', by: 'user' } as ChannelSummary['closed'] }), sum({ id: 'b1', name: 'todos', kind: 'broadcast' })]
  const pages = [...(o.pages ?? [{ lines: o.lines ?? [], more: false }])]
  const w = windowOf(manifest)
  const request = async (name: string, args: Record<string, unknown>, opts?: { call?: string }): Promise<unknown> => {
    if (name === 'members') return { channel: list[0], members: [{ id: 'a1', name: 'ana', by: 'user' }], removed: [] }
    if (name === 'history') return pages.shift()
    asked.push([name, args])
    calls.push(opts?.call)
    if (args.agent === 'ghost' || args.to === 'ghost') throw Object.assign(new Error('não conheço esse agente'), { code: 'unknown-agent' })
    if (name !== 'create' && !list.some(c => c.id === args.channel)) throw Object.assign(new Error('não existe'), { code: 'unknown-channel' })
    if (name === 'create') return { channel: sum({ id: 'new', name: String(args.name) }) }
    if (name === 'rename') return { channel: { ...list[0]!, name: args.name }, changed: true, was: 'obra' }
    if (name === 'poll') return { seq: 7, closesAt: 'T', deaf: [{ id: 'a1', name: 'ana', why: 'away' }] }
    if (name === 'react') return { changed: true, emoji: '👍' }
    return { changed: true }
  }
  const box = (what: string) => async (): Promise<undefined> => { boxes.push(what); return undefined }
  const ui = {
    commands: w.commands, daemon: { request }, test: { expose() {} }, toast: { show: (t: { action?: { run(): void } }) => { toasts.push(t) } },
    dialogs: { ask: async (d: { situation: string }) => { boxes.push(d.situation); return { choice: o.choice ?? 'cancel' } } },
    pick: { list: async () => { boxes.push('list'); return o.pick }, many: async () => { boxes.push('many'); return o.many }, steps: box('steps') },
    panes: { activeId: () => undefined, deskOf: () => undefined, find: (id: string) => (id === 'channel:c2' ? {} : undefined), personEmblem: () => undefined },
    desks: { activeId: () => 'd1', list: () => [], tree: () => ({ desks: [] }) },
    agents: { list: () => [], get: () => undefined, nameOf: (id: string) => id },
  } as unknown as TetherUi
  createCommands(ui, {
    open: id => { opened.push(['front', id]) },
    openOn: (id, desk) => { if (desk !== 'd2') return false; opened.push([desk, id]); return true },
    directory: { list: () => list, refresh: async () => list, memberIds: () => new Map(), disposables: [] },
  })
  const pane: string[] = []
  const paneCalls: unknown[] = []
  w.commands.register(...paneCommands(ui, () => ({ openPollForm: call => { pane.push('poll'); paneCalls.push(call) }, reactFocused: (emoji, last, call) => { pane.push(`react ${emoji} ${last}`); paneCalls.push(call) } }), () => list))
  /** The command with no input, run by an agent in the call `c`: its box. */
  const boxOf = (id: string, arg?: unknown): unknown => w.registry.get(id)!.run('agent', arg, { call: 'c' })
  return { ...w, asked, calls, boxes, opened, pane, paneCalls, toasts, boxOf }
}

const ON_AGENT = { channel: 'channel', agent: 'pane' }
const CASES: { id: string; input: Record<string, unknown>; asks: [string, object]; result: object; targets?: Record<string, string>; confirmed?: string }[] = [
  { id: CMD.join, input: { channel: 'c1', agent: 'a1' }, asks: ['join', { channel: 'c1', agent: 'a1' }], result: { channel: 'c1', name: 'obra', agent: 'a1', done: true }, targets: ON_AGENT },
  { id: CMD.remove, input: { channel: 'c1', agent: 'a1', confirmed: true }, asks: ['remove', { channel: 'c1', agent: 'a1' }], result: { channel: 'c1', name: 'obra', agent: 'a1', done: true }, targets: ON_AGENT, confirmed: 'remove' },
  { id: CMD.mute, input: { channel: 'c1', agent: 'a1', confirmed: true }, asks: ['mute', { channel: 'c1', agent: 'a1' }], result: { channel: 'c1', name: 'obra', agent: 'a1', done: true }, targets: ON_AGENT, confirmed: 'mute' },
  { id: CMD.unmute, input: { channel: 'c1', agent: 'a1' }, asks: ['unmute', { channel: 'c1', agent: 'a1' }], result: { channel: 'c1', name: 'obra', agent: 'a1', done: true }, targets: ON_AGENT },
  { id: CMD.deafen, input: { channel: 'c1', agent: 'a1' }, asks: ['deafen', { channel: 'c1', agent: 'a1' }], result: { channel: 'c1', name: 'obra', agent: 'a1', done: true }, targets: ON_AGENT },
  { id: CMD.undeafen, input: { channel: 'c1', agent: 'a1' }, asks: ['undeafen', { channel: 'c1', agent: 'a1' }], result: { channel: 'c1', name: 'obra', agent: 'a1', done: true }, targets: ON_AGENT },
  { id: CMD.close, input: { channel: 'c1', confirmed: true }, asks: ['close', { channel: 'c1' }], result: { channel: 'c1', name: 'obra', done: true }, targets: { channel: 'channel' }, confirmed: 'close' },
  { id: CMD.reopen, input: { channel: 'c2', confirmed: true }, asks: ['reopen', { channel: 'c2' }], result: { channel: 'c2', name: 'velho', done: true }, targets: { channel: 'channel' }, confirmed: 'reopen' },
  { id: CMD.rename, input: { channel: 'c1', name: 'casa' }, asks: ['rename', { channel: 'c1', name: 'casa' }], result: { channel: 'c1', name: 'casa', was: 'obra', changed: true }, targets: { channel: 'channel' } },
  { id: CMD.give, input: { channel: 'c1', agent: 'a1' }, asks: ['give', { channel: 'c1', to: 'a1' }], result: { channel: 'c1', name: 'obra', agent: 'a1', changed: true }, targets: ON_AGENT },
  { id: CMD.create, input: { name: 'casa', title: 'A casa' }, asks: ['create', { name: 'casa', title: 'A casa' }], result: { channel: 'new', name: 'casa' } },
  { id: CMD.createBroadcast, input: { name: 'casa' }, asks: ['create', { name: 'casa', kind: 'broadcast' }], result: { channel: 'new', name: 'casa' } },
]

for (const c of CASES) {
  test(`${c.id}: with an input it asks tetherd and opens nothing; without one, the person's box; an unknown target is refused`, async () => {
    const s = setup()
    assertDeclared(s.info(c.id), c.targets, 'house')
    assert.deepEqual(resultOf(await s.agent(c.id, c.input)), c.result)
    assert.deepEqual(s.asked, [c.asks])
    assert.deepEqual([s.boxes, s.opened], [[], []])

    await s.person(c.id)
    assert.equal(s.boxes.length, 1)
    assert.equal(s.asked.length, 1)

    if (!c.targets) return
    assert.match(failureOf(await s.agent(c.id, { ...c.input, channel: 'nope' })), /no channel "nope"/)
    // The name of a channel is not its id: what was allowed for one thing never reaches another.
    assert.match(failureOf(await s.agent(c.id, { ...c.input, channel: 'obra' })), /no channel "obra"/)
    if (c.targets.agent) assert.match(failureOf(await s.agent(c.id, { ...c.input, agent: 'ghost' })), /unknown-agent/)
    assert.equal(s.boxes.length, 1)
  })

  if (c.confirmed) test(`${c.id}: without \`confirmed\` the person is asked, and her answer is the result`, async () => {
    const input = Object.fromEntries(Object.entries(c.input).filter(([k]) => k !== 'confirmed'))
    const no = setup()
    assert.equal((resultOf(await no.agent(c.id, input)) as { done: boolean }).done, false)
    assert.deepEqual([no.boxes.length, no.asked], [1, []])
    const yes = setup({ choice: c.confirmed! })
    assert.deepEqual(resultOf(await yes.agent(c.id, input)), c.result)
    assert.deepEqual([yes.boxes.length, yes.asked], [1, [c.asks]])
  })
}

test('a menu keeps passing the channel and the agent as before, by id or by name', async () => {
  const s = setup()
  await s.person(CMD.join, { channel: 'obra', agent: 'a1' })
  assert.deepEqual(s.asked, [['join', { channel: 'c1', agent: 'a1' }]])
  await s.person(CMD.open, { channel: 'c1' })
  assert.deepEqual(s.opened, [['front', 'c1']])
})

test('her way back: with the channel and `user` the command asks tetherd at once, with no box', async () => {
  const s = setup()
  await s.person(CMD.unmute, { channel: 'c1', agent: 'user' })
  await s.person(CMD.join, { channel: 'c1', agent: 'user' })
  assert.deepEqual(s.asked, [['unmute', { channel: 'c1', agent: 'user' }], ['join', { channel: 'c1', agent: 'user' }]])
  assert.deepEqual(s.boxes, [])
})

test('channels.open: behind, on the desk named; one with a pane stays where it is; an unknown channel or desk is refused', async () => {
  const s = setup()
  assertDeclared(s.info(CMD.open), { channel: 'channel', desk: 'desk' }, 'desk')
  assert.deepEqual(resultOf(await s.agent(CMD.open, { channel: 'c1', desk: 'd2' })), { channel: 'c1', name: 'obra', pane: 'channel:c1', opened: true, desk: 'd2' })
  assert.deepEqual(resultOf(await s.agent(CMD.open, { channel: 'c2', desk: 'd2' })), { channel: 'c2', name: 'velho', pane: 'channel:c2', opened: false })
  assert.deepEqual([s.opened, s.boxes], [[['d2', 'c1']], []])
  assert.match(failureOf(await s.agent(CMD.open, { channel: 'nope', desk: 'd2' })), /no channel "nope"/)
  assert.match(failureOf(await s.agent(CMD.open, { channel: 'c1', desk: 'd9' })), /desk "d9"/)
  await s.person(CMD.open)
  assert.deepEqual(s.boxes, ['list'])
})

test('channels.members: calls each agent and tells who was refused; without an input, the box', async () => {
  const s = setup()
  assertDeclared(s.info(CMD.members), { channel: 'channel', agents: 'pane' }, 'house')
  const r = resultOf(await s.agent(CMD.members, { channel: 'c1', agents: ['a1', 'ghost'] })) as { joined: string[]; refused: { agent: string; why: string }[] }
  assert.deepEqual([r.joined, r.refused.map(x => x.agent), s.boxes], [['a1'], ['ghost'], []])
  assert.match(r.refused[0]!.why, /unknown-agent/)
  assert.match(failureOf(await s.agent(CMD.members, { channel: 'nope', agents: ['a1'] })), /no channel "nope"/)
  await s.person(CMD.members)
  assert.deepEqual(s.boxes, ['list'])
})

test('channels.poll: opens the poll with the form\'s limits; without an input, the form', async () => {
  const s = setup()
  assertDeclared(s.info('channels.poll'), { channel: 'channel', voters: 'pane' }, 'house')
  const r = resultOf(await s.agent('channels.poll', { channel: 'c1', question: 'Vamos?', options: ['sim', 'não'], voters: ['a1'], person: true, minutes: 5 }))
  assert.deepEqual(r, { channel: 'c1', poll: 7, closesAt: 'T', notHearing: ['a1'] })
  assert.deepEqual(s.asked, [['poll', { channel: 'c1', question: 'Vamos?', options: ['sim', 'não'], to: ['a1', 'user'], timeoutMs: 300_000 }]])
  resultOf(await s.agent('channels.poll', { channel: 'b1', question: 'Vamos?', voters: ['a1'] }))
  assert.deepEqual(s.asked[1], ['poll', { channel: 'b1', question: 'Vamos?', timeoutMs: 600_000, target: { plus: ['a1'] } }])
  assert.deepEqual(s.calls, ['c', 'c'])
  assert.match(failureOf(await s.agent('channels.poll', { channel: 'c1', question: 'Vamos?' })), /voto/)
  assert.match(failureOf(await s.agent('channels.poll', { channel: 'b1', question: 'Vamos?' })), /voters/)
  assert.match(failureOf(await s.agent('channels.poll', { channel: 'nope', question: 'Vamos?', voters: ['a1'] })), /unknown-channel/)
  assert.deepEqual(s.pane, [])
  s.person('channels.poll')
  assert.deepEqual(s.pane, ['poll'])
})

test('channels.react.last: on the newest speech, pages back; without an input, the picker of the pane', async () => {
  const s = setup({ pages: [{ lines: [{ seq: 50, kind: 'notice' }], more: true }, { lines: [{ seq: 3, kind: 'message' }, { seq: 4, kind: 'message' }, { seq: 5, kind: 'message', deletedAt: 'T' }], more: false }] })
  assertDeclared(s.info('channels.react.last'), { channel: 'channel' }, 'house')
  assert.deepEqual(resultOf(await s.agent('channels.react.last', { channel: 'c1', reaction: '👍' })), { channel: 'c1', seq: 4, emoji: '👍', changed: true })
  assert.deepEqual([s.asked, s.calls], [[['react', { channel: 'c1', seq: 4, reaction: '👍' }]], ['c']])
  s.person('channels.react.last')
  assert.deepEqual(s.pane, ['react undefined true'])
  assert.match(failureOf(await setup().agent('channels.react.last', { channel: 'c1', reaction: '👍' })), /no recent speech/)
  assert.match(failureOf(await setup({ lines: [{ seq: 1, kind: 'message' }] }).agent('channels.react.last', { channel: 'nope', reaction: '👍' })), /unknown-channel/)
})

test('the box an agent opened: every act the person ends it with carries the call; the box she opened carries none', async () => {
  const cases: [string, Parameters<typeof setup>[0], unknown, [string, Record<string, unknown>][]][] = [
    [CMD.create, { pick: 'nova' }, undefined, [['create', { name: 'nova' }]]],
    [CMD.createBroadcast, { pick: '!nova' }, undefined, [['create', { name: '!nova', kind: 'broadcast' }]]],
    [CMD.join, { pick: 'c1', many: ['a2', 'a3'] }, undefined, [['join', { channel: 'c1', agent: 'a2' }], ['join', { channel: 'c1', agent: 'a3' }]]],
    [CMD.members, { pick: 'c1', many: ['a2'] }, undefined, [['join', { channel: 'c1', agent: 'a2' }]]],
    [CMD.remove, { pick: 'c1', many: ['a1'], choice: 'remove' }, undefined, [['remove', { channel: 'c1', agent: 'a1' }]]],
    [CMD.mute, { pick: 'c1', many: ['a1'] }, undefined, [['mute', { channel: 'c1', agent: 'a1' }]]],
    [CMD.deafen, { pick: 'c1', many: ['a1'] }, undefined, [['deafen', { channel: 'c1', agent: 'a1' }]]],
    [CMD.unmute, { pick: 'c1' }, { agent: 'a1' }, [['unmute', { channel: 'c1', agent: 'a1' }]]],
    [CMD.undeafen, { pick: 'c1' }, { agent: 'a1' }, [['undeafen', { channel: 'c1', agent: 'a1' }]]],
    [CMD.close, { pick: 'c1', choice: 'close' }, undefined, [['close', { channel: 'c1' }]]],
    [CMD.reopen, { pick: 'c2', choice: 'reopen' }, undefined, [['reopen', { channel: 'c2' }]]],
    [CMD.rename, { pick: 'c1' }, { name: 'outra' }, [['rename', { channel: 'c1', name: 'outra' }]]],
    [CMD.give, { pick: 'c1' }, { agent: 'a1' }, [['give', { channel: 'c1', to: 'a1' }]]],
  ]
  for (const [id, answers, arg, asks] of cases) {
    // What the box starts from never comes from an agent's input, which acts with no box: here the menu's argument stands for it.
    const box = (s: ReturnType<typeof setup>): unknown => (arg === undefined ? s.boxOf(id) : s.registry.get(id)!.run('menu', arg, { call: 'c' }))
    const s = setup(answers)
    await box(s)
    assert.deepEqual([s.asked, s.calls], [asks, asks.map(() => 'c')], id)
    const hers = setup(answers)
    await hers.person(id, arg)
    assert.deepEqual([hers.asked, hers.calls], [asks, asks.map(() => undefined)], id)
  }
})

test('"Desfazer" on the notice of a box an agent opened is the person\'s own click', async () => {
  const s = setup({ pick: 'c1', many: ['a1'] })
  await s.boxOf(CMD.mute)
  s.toasts[0]!.action!.run()
  assert.deepEqual([s.asked.map(a => a[0]), s.calls], [['mute', 'unmute'], ['c', undefined]])
})

test('the poll form and the reactions of the pane are told the call of the agent that asked', () => {
  const s = setup()
  for (const id of ['channels.poll', 'channels.react', 'channels.react.last', 'channels.react.agree']) {
    s.boxOf(id)
    s.person(id)
  }
  assert.deepEqual(s.paneCalls, ['c', undefined, 'c', undefined, 'c', undefined, 'c', undefined])
})

test('the reactions to the focused speech take no input: the screen\'s channel may be anyone\'s, so they are of the house', () => {
  const s = setup()
  const ids = s.registry.all().map(c => c.id).filter(id => id.startsWith('channels.react') && id !== 'channels.react.last')
  assert.equal(ids.length, 6)
  for (const id of ids) assert.equal(s.info(id).scope, 'house', id)
})

test('every channel command that acts with the person\'s power is of the house; only opening a pane on a desk is of the desk', () => {
  const infos = setup().registry.all().map(commandFunction)
  assert.ok(infos.filter(i => i.description.includes(PERSONS_POWER)).length >= 15)
  assertPersonsActsAreOfTheHouse(infos)
  assert.deepEqual(infos.filter(i => i.scope === 'desk').map(i => i.id), ['command.channels.open'])
})
