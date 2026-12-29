// The broadcast (`!`, P8b) in the daemon: the pure parts (the target: parse and resolve with AND across kinds and OR inside one;
// the round: forward-only states and counters moved one step at a time; the page of targets), the rules (only the owner or the
// person starts; a target speaks only as a reply to an open round that asked it; what a target sees), and the fan-out over the
// real store: create with `kind`, the target resolved once and kept on the line, delivery to the target alone, the round moved
// by the events (receipt, `onDidDeliver`, a turn starting, the reply, a vote), closed vs open (ONE summary each), the deadline on
// the one clock, the target from an earlier poll and round, `channels_round` in pages, and the open round back after a restart.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { DeliveryMessage, DeliveryReceipt, VerbCaller } from '../../src/daemon/ext-api.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { createChannels, type Channels, type ChannelsApi, type PollClock } from '../../extensions/channels/daemon/fanout.ts'
import { openStore, type ChannelStore } from '../../extensions/channels/daemon/store.ts'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { createVerb } from '../../extensions/channels/daemon/verbs/create.ts'
import { roundVerb } from '../../extensions/channels/daemon/verbs/round.ts'
import { sayVerb } from '../../extensions/channels/daemon/verbs/say.ts'
import { failOf, TARGET_PROP, type VerbDef, type VerbDeps } from '../../extensions/channels/daemon/verbs/common.ts'
import { advance, newRound, parseTarget, receivedOf, resolveTarget, roundPage, withDefaultStates, type AgentFacts } from '../../extensions/channels/broadcast.ts'
import { broadcastSayRefusal, broadcastSees, lineVisibleTo, USER, windowsOf, type Channel, type Line } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome } from './daemon.basics.ts'
import { idleIo } from './channels.idle-io.ts'

const T0 = Date.parse('2026-12-12T10:00:00Z')

describe('broadcast: the pure parts', () => {
  const agents: AgentFacts[] = [
    { id: 'a1', name: 'alfa', desk: { id: 'd1', name: 'obra' }, state: 'live' },
    { id: 'a2', name: 'bravo', desk: { id: 'd1', name: 'obra' }, state: 'suspended' },
    { id: 'a3', name: 'charlie', desk: { id: 'd2', name: 'casa' }, state: 'asleep' },
    { id: 'a4', name: 'delta', state: 'live' },
  ]

  test('parseTarget: every kind checked, unknown keys, empty arrays and bad values refused, one `from` or several', () => {
    assert.deepEqual(parseTarget({}), {})
    assert.deepEqual(parseTarget({ desks: ['obra', 'obra'], states: ['live'], names: ['x'], from: { seq: 3, options: [1, 2], notReplied: true, replied: false } }),
      { desks: ['obra'], states: ['live'], names: ['x'], from: { seq: 3, options: [1, 2], notReplied: true } })
    assert.deepEqual(parseTarget({ from: [{ seq: 3, received: true }, { seq: 5, replied: true, received: false }], except: ['a', 'a'], plus: ['b'] }),
      { from: [{ seq: 3, received: true }, { seq: 5, replied: true }], except: ['a'], plus: ['b'] })
    for (const bad of [{ states: [] }, { names: [] }, { except: [] }, { plus: [] }, { plus: 'b' }, { except: [1] }, { from: [] }, { from: null }, { from: [null] }, { from: [[{ seq: 1 }]] }, { from: [{ seq: 1 }, { seq: 0 }] }, { from: { seq: 1, options: [] } }, { from: { seq: 1, received: 1 } }, { from: [{ seq: 1, x: 1 }] }])
      assert.equal(parseTarget(bad), 'bad-request', JSON.stringify(bad))
    for (const bad of [null, [], 'x', { other: 1 }, { states: ['awake'] }, { desks: [] }, { names: [''] }, { from: { seq: 0 } }, { from: { seq: 1, options: [0] } }, { from: { seq: 1, replied: 'sim' } }, { from: { seq: 1, x: 1 } }])
      assert.equal(parseTarget(bad), 'bad-request', JSON.stringify(bad))
  })

  test('resolveTarget: AND across kinds, OR inside one; desks by id or name, names by id or name; from narrows', () => {
    const any = ['live', 'suspended', 'asleep'] as const
    assert.deepEqual(resolveTarget({ states: [...any] }, agents), ['a1', 'a2', 'a3', 'a4'])
    assert.deepEqual(resolveTarget({ desks: ['obra'], states: [...any] }, agents), ['a1', 'a2'])
    assert.deepEqual(resolveTarget({ desks: ['d1', 'casa'], states: [...any] }, agents), ['a1', 'a2', 'a3'])
    assert.deepEqual(resolveTarget({ states: ['live', 'asleep'] }, agents), ['a1', 'a3', 'a4'])
    assert.deepEqual(resolveTarget({ desks: ['obra'], states: ['live'] }, agents), ['a1'], 'AND across kinds')
    assert.deepEqual(resolveTarget({ names: ['bravo', 'a4'] }, agents), ['a2', 'a4'])
    assert.deepEqual(resolveTarget({ from: { seq: 1 }, states: ['asleep', 'live'] }, agents, new Set(['a3', 'a4'])), ['a3', 'a4'])
    assert.deepEqual(resolveTarget({ from: { seq: 1 }, states: ['live'] }, agents, new Set(['a3', 'a4'])), ['a4'])
  })

  test('the default states: `{}`, only desks and only except are the live ones; from without names adds the suspended; names reads no state', () => {
    const ended: AgentFacts[] = [...agents, { id: 'a5', name: 'eco', desk: { id: 'd1', name: 'obra' } }]
    const all = new Set(ended.map((a) => a.id))
    assert.deepEqual(resolveTarget({}, ended), ['a1', 'a4'])
    assert.deepEqual(resolveTarget({ desks: ['obra', 'casa'] }, ended), ['a1'])
    assert.deepEqual(resolveTarget({ except: ['alfa'] }, ended), ['a4'])
    assert.deepEqual(resolveTarget({ from: { seq: 1 } }, ended, all), ['a1', 'a2', 'a4'], 'the hibernated stays asleep')
    assert.deepEqual(resolveTarget({ from: [{ seq: 1 }, { seq: 2 }], desks: ['obra', 'casa'] }, ended, all), ['a1', 'a2'])
    assert.deepEqual(resolveTarget({ names: ['charlie', 'eco'] }, ended), ['a3', 'a5'])
    assert.deepEqual(resolveTarget({ names: ['charlie'], from: { seq: 1 } }, ended, all), ['a3'], 'named, from does not bring the default back')
    assert.deepEqual(resolveTarget({ names: ['charlie', 'alfa'], states: ['live'] }, ended), ['a1'], 'a state given always filters')
    assert.deepEqual(resolveTarget({ from: { seq: 1 } }, ended), [], 'an unresolved from reaches nobody')
    assert.deepEqual(withDefaultStates({}), { states: ['live'] })
    assert.deepEqual(withDefaultStates({ except: ['x'] }), { except: ['x'], states: ['live'] })
    assert.deepEqual(withDefaultStates({ desks: ['obra'], plus: ['x'] }), { desks: ['obra'], plus: ['x'], states: ['live'] })
    assert.deepEqual(withDefaultStates({ from: { seq: 1 } }), { from: { seq: 1 }, states: ['live', 'suspended'] })
    for (const same of [{ names: ['x'] }, { plus: ['x'] }, { plus: ['x'], except: ['y'] }, { states: ['asleep' as const] }]) assert.deepEqual(withDefaultStates(same), same)
    for (const spec of [{}, { from: { seq: 1 } }, { plus: ['x'] }]) assert.deepEqual(withDefaultStates(withDefaultStates(spec)), withDefaultStates(spec))
  })

  test('plus and except: plus adds whatever the state, alone it is exactly those, except wins over it; the agents\' order', () => {
    assert.deepEqual(resolveTarget({ plus: ['charlie'] }, agents), ['a3'], 'only plus: the live ones do not come along')
    assert.deepEqual(resolveTarget({ plus: ['a4', 'charlie'], except: ['delta'] }, agents), ['a3'], 'except is no filter')
    assert.deepEqual(resolveTarget({ states: ['live'], plus: ['a3'] }, agents), ['a1', 'a3', 'a4'], 'in the agents\' order')
    assert.deepEqual(resolveTarget({ desks: ['obra'], plus: ['charlie'] }, agents), ['a1', 'a3'], 'the default still holds for the desks')
    assert.deepEqual(resolveTarget({ from: { seq: 1 }, plus: ['a3'] }, agents, new Set(['a2'])), ['a2', 'a3'])
    assert.deepEqual(resolveTarget({ names: ['alfa', 'bravo'], except: ['a1'] }, agents), ['a2'], 'by id or by name')
    assert.deepEqual(resolveTarget({ plus: ['a3'], except: ['charlie'] }, agents), [])
  })

  test('the round: forward only, every level crossed counted once, a closed round never moves; the page and the inverted view', () => {
    const r = newRound({ seq: 9, kind: 'message', author: USER, openedAt: 'x', closesAt: 'y', targets: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }] })
    assert.deepEqual(r.counts, { targets: 3, delivered: 0, read: 0, thinking: 0, replied: 0 })
    assert.equal(advance(r, 'a', 'read', 't1'), true)
    assert.deepEqual(r.counts, { targets: 3, delivered: 1, read: 1, thinking: 0, replied: 0 })
    assert.equal(advance(r, 'a', 'delivered', 't2'), false, 'never back')
    assert.equal(advance(r, 'b', 'replied', 't3'), true, 'a reply that skips the levels counts them all')
    assert.deepEqual(r.counts, { targets: 3, delivered: 2, read: 2, thinking: 1, replied: 1 })
    assert.equal(advance(r, 'z', 'read', 't'), false, 'not a target')
    assert.deepEqual(roundPage(r, { limit: 2 }), { items: [{ id: 'a', name: 'A', state: 'read', at: 't1' }, { id: 'b', name: 'B', state: 'replied', at: 't3' }], next: 'c', total: 3 })
    assert.deepEqual(roundPage(r, { cursor: 'c', limit: 2 }).items.map((i) => i.id), ['c'])
    assert.deepEqual(roundPage(r, { state: 'not-replied' }).items.map((i) => i.id), ['a', 'c'])
    assert.equal(roundPage(r, { state: 'queued' }).total, 1)
    assert.deepEqual(receivedOf(r), ['a', 'b'], 'every state but queued')
    r.closed = { at: 'x', by: 'owner' }
    assert.equal(advance(r, 'c', 'read', 't'), false)
  })

  test('the rules: the owner and the person start; a target only when asked; it sees only what was said to it and its own', () => {
    const ch = { id: 'c', name: 'avisos', kind: 'broadcast', owner: { kind: 'agent', id: 'O', name: 'dono' }, members: { O: { since: 'x', by: 'self', name: 'dono' } } } as unknown as Channel
    assert.equal(broadcastSayRefusal('O', ch, false), undefined)
    assert.equal(broadcastSayRefusal(USER, ch, false), undefined)
    assert.equal(broadcastSayRefusal('T', ch, false), 'broadcast-not-asked')
    assert.equal(broadcastSayRefusal('T', ch, true), undefined)
    assert.equal(broadcastSayRefusal('T', { ...ch, closed: { at: 'x', by: USER } } as Channel, true), 'closed')
    const said: Line = { seq: 2, at: '', kind: 'message', from: { seat: 'O', id: 'O', name: 'dono', role: 'owner' }, body: 'q', target: { ids: ['T'] } }
    const other: Line = { seq: 3, at: '', kind: 'message', from: { seat: 'U', id: 'U', name: 'u', role: 'member' }, body: 'r', replyTo: 2 }
    const mine: Line = { seq: 4, at: '', kind: 'message', from: { seat: 'T', id: 'T', name: 't', role: 'member' }, body: 'r', replyTo: 2 }
    assert.equal(broadcastSees('T', said), true)
    assert.equal(broadcastSees('T', other), false, 'another member\'s reply: never')
    assert.equal(broadcastSees('T', mine), true)
    assert.equal(lineVisibleTo('T', other, ch), false)
    assert.equal(lineVisibleTo('O', other, ch), true, 'the owner hears it all')
    assert.deepEqual(windowsOf('T', ch, [], 7), [[1, 7]], 'a target walks every seq; each line says if it is its own')
  })
})

describe('broadcast: the fan-out over the real store', () => {
  let home: string
  let store: ChannelStore
  let ch: Channels
  let deps: VerbDeps
  const delivered: Array<{ slot: string; msg: DeliveryMessage }> = []
  const events: Array<{ name: string; payload: any }> = []
  const cancelled: string[] = []
  let deliverListener: ((r: DeliveryReceipt) => void) | undefined
  let stateListener: ((s: SlotState) => void) | undefined
  /** The core's path per slot: inside by default; `queued` keeps the receipt for `onDidDeliver`. */
  const path: Record<string, 'inside' | 'queued'> = {}
  const slot = (id: string, name: string, status = 'running') => ({ slotId: id, kind: 'claude', status, name, cwd: '/x' }) as unknown as SlotState
  const SLOTS: Record<string, SlotState> = {
    O: slot('O', 'dono'), B: slot('B', 'bravo'), C: slot('C', 'charlie'), D: slot('D', 'delta'), S: slot('S', 'parado', 'exited'),
  }
  const DESKS = { desks: [
    { id: 'd1', name: 'obra', kind: 'queue', panes: [{ id: 'B', type: 'terminal' }, { id: 'C', type: 'terminal' }] },
    { id: 'd2', name: 'casa', kind: 'queue', panes: [{ id: 'D', type: 'terminal', suspended: true }, { id: 'S', type: 'terminal', asleep: true }, { id: 'O', type: 'terminal' }] },
  ], drawer: [] }
  const caller = (id: string): VerbCaller => ({ slotId: id, state: SLOTS[id], via: 'mcp', proven: true }) as unknown as VerbCaller
  const run = async (def: VerbDef, who: string, args: Record<string, unknown>) => {
    try { return await def.run(deps, caller(who), args) } catch (e) { return failOf(e) }
  }
  const to = (slotId: string) => delivered.filter((d) => d.slot === slotId)

  let nowMs = T0
  const timers = new Set<{ fn: () => void; at: number }>()
  const clock: PollClock = {
    now: () => nowMs,
    set: (fn, ms) => { const t = { fn, at: nowMs + ms }; timers.add(t); return t },
    clear: (t) => { timers.delete(t as { fn: () => void; at: number }) },
  }
  // Nothing waits on a fixed delay: the work left is file operations and the promise chains that follow them, so idle is exact.
  const files = idleIo()
  const settle = (): Promise<void> => files.idle()
  async function tick(ms: number): Promise<void> {
    nowMs += ms
    for (const t of [...timers]) if (t.at <= nowMs) { timers.delete(t); t.fn() }
    await settle()
  }
  let n = 0
  let api: ChannelsApi & VerbDeps['api']
  let bc: string

  before(async () => {
    home = tempHome()
    const none = { dispose: () => {} }
    api = {
      slots: {
        get: (s: string) => SLOTS[s], list: () => Object.values(SLOTS), userTypedAt: () => undefined, userFree: () => true,
        start: async (s: string) => SLOTS[s], sleep: async (s: string) => SLOTS[s],
        onState: (l: (s: SlotState) => void) => { stateListener = l; return none },
      },
      desks: { map: () => DESKS, deskOf: (p: string) => DESKS.desks.find((d) => d.panes.some((x) => x.id === p)) },
      delivery: {
        onDidDeliver: (l: (r: DeliveryReceipt) => void) => { deliverListener = l; return none },
        deliver: async (slotId: string, msg: DeliveryMessage) => {
          delivered.push({ slot: slotId, msg })
          return { id: `r${++n}`, slotId, state: path[slotId] ?? 'inside' } as DeliveryReceipt
        },
        pending: () => [], cancel: (r: string) => { cancelled.push(r); return true }, routeOf: () => 'inside', hasTools: () => true,
      },
      attention: { seen: () => {} },
      events: { emit: (name: string, payload: unknown) => { events.push({ name, payload }) } },
      settings: { get: () => undefined }, log: () => {},
      verbs: { register: () => none, instructions: () => none },
    } as unknown as ChannelsApi & VerbDeps['api']
    store = await openStore(files.io, home)
    ch = createChannels(api, store, clock, clock)
    deps = { api, channels: ch }
  })
  after(async () => { await settle(); ch?.dispose(); await removeHome(home) })

  test('create with kind: a broadcast holds only its owner; nobody joins; the verb refuses members with it', async () => {
    const r = await run(createVerb, 'O', { name: 'avisos', kind: 'broadcast' })
    assert.equal(r.isError, undefined, r.text)
    assert.match(r.text, /^Broadcast !avisos criado\./)
    bc = (r.data as { channel: { id: string } }).channel.id
    const c = store.get(bc)!
    assert.equal(c.kind, 'broadcast')
    assert.deepEqual(Object.keys(c.members), ['O'])
    assert.equal((await ch.join('B', bc)).ok, false)
    assert.deepEqual(await ch.join(USER, bc, 'B'), { ok: false, error: 'broadcast' })
    assert.equal(((await run(createVerb, 'O', { name: 'outro', kind: 'broadcast', members: ['B'] })).data as { error?: string } | undefined)?.error, 'broadcast')
    const person = await ch.create(USER, { name: 'da-pessoa', kind: 'broadcast' })
    assert.ok(person.ok)
    assert.deepEqual(Object.keys(person.channel.members), [USER], 'the person owns it: she alone')
    assert.ok((await ch.remove(USER, person.channel.id, USER)).ok)
    assert.ok((await ch.join(USER, person.channel.id, USER)).ok, 'removed from it, she still comes back')
    assert.deepEqual(Object.keys(store.get(person.channel.id)!.members), [USER])
  })

  test('say: the owner names a target, resolved once and kept on the line; only the targets get it; a stranger cannot speak', async () => {
    assert.equal((await ch.say('O', bc, { body: 'sem alvo' })).ok, false)
    assert.deepEqual(await ch.say('O', bc, { body: 'x' }), { ok: false, error: 'no-target' })
    assert.deepEqual(await ch.say('O', bc, { body: 'x', target: { names: ['ninguem'] } }), { ok: false, error: 'nobody-targeted' })
    assert.deepEqual(await ch.say('B', bc, { body: 'falo sozinho' }), { ok: false, error: 'broadcast-not-asked' })
    delivered.length = 0
    const r = await ch.say('O', bc, { body: 'quem usa fable?', target: { desks: ['obra'] }, quick: true })
    assert.ok(r.ok)
    assert.deepEqual(r.line.target, { ids: ['B', 'C'], spec: { desks: ['obra'], states: ['live'] } }, 'the default states written in')
    assert.equal(r.line.quick, true)
    assert.deepEqual(Object.keys(r.receipts).sort(), ['B', 'C'])
    assert.deepEqual(delivered.map((d) => d.slot).sort(), ['B', 'C'])
    assert.match(to('B')[0]!.msg.body, /^quem usa fable\?\n\(broadcast !avisos: antes de responder ou calar, carregue a skill broadcast-reply; responda só ao dono, em UMA linha, pela ferramenta channels_say \(canal "avisos", reply \d+\); só o dono vê a sua resposta;/)
    const view = await ch.round('O', bc, { seq: r.line.seq })
    assert.ok(view.ok)
    assert.deepEqual(view.round.counts, { targets: 2, delivered: 2, read: 2, thinking: 0, replied: 0 }, 'inside: its text is in the pane')
    assert.equal(view.open, true)
    assert.equal((await ch.round('B', bc, { seq: r.line.seq })).ok, false, 'only the owner or the person sees a round')
    // On disk, outside the index; the index has no target.
    assert.equal((await store.readOpenRounds(bc)).includes(r.line.seq), true)
    assert.equal((await store.readRound(bc, r.line.seq))?.counts.targets, 2)
    const index = await fsIo.readText(`${home}/channels/index.json`)
    assert.equal(index.includes('"target"'), false)
  })

  test('the reply: only to an open round that asked it; it goes to the owner alone; replied counts', async () => {
    delivered.length = 0
    const r = await ch.say('O', bc, { body: 'cada um diga o código', target: { names: ['B', 'charlie'] } })
    assert.ok(r.ok)
    const seq = r.line.seq
    assert.deepEqual(await ch.say('D', bc, { body: 'eu também', replyTo: seq }), { ok: false, error: 'broadcast-not-asked' }, 'not targeted')
    assert.deepEqual(await ch.say('B', bc, { body: 'x', replyTo: seq, target: {} }), { ok: false, error: 'not-owner' })
    delivered.length = 0
    const reply = await ch.say('B', bc, { body: 'código 42', replyTo: seq })
    assert.ok(reply.ok)
    assert.equal(reply.line.body, 'código 42', 'stored as written')
    assert.deepEqual(reply.line.to, ['dono'])
    assert.deepEqual(delivered.map((d) => d.slot), ['O'], 'the owner alone, never charlie')
    const view = await ch.round('O', bc, { seq })
    assert.ok(view.ok)
    assert.equal(view.round.counts.replied, 1)
    assert.deepEqual(view.page.items.map((i) => [i.id, i.state]), [['B', 'replied'], ['C', 'read']])
    // What each one reads: charlie never sees bravo's reply; delta, never asked, sees nothing.
    const cPage = await store.page(bc, 'C', {})
    assert.equal(cPage.lines.some((l) => l.seq === reply.line.seq), false)
    assert.equal(cPage.lines.some((l) => l.seq === seq), true)
    assert.deepEqual((await store.page(bc, 'D', {})).lines, [])
    assert.equal((await store.page(bc, 'B', {})).lines.some((l) => l.seq === reply.line.seq), true, 'its own reply')
    assert.equal((await store.page(bc, 'O', {})).lines.some((l) => l.seq === reply.line.seq), true, 'the owner reads all')
    // Reactions follow the same who-may rule.
    assert.ok((await ch.react('C', bc, { seq, reaction: 'seen' })).ok)
    assert.deepEqual(await ch.react('C', bc, { seq: reply.line.seq, reaction: 'seen' }), { ok: false, error: 'broadcast-not-asked' })
  })

  test('the states move from the events: queued, onDidDeliver -> delivered/read, a turn after it -> thinking; one away stays queued, never remembered', async () => {
    path.C = 'queued'
    delivered.length = 0
    const r = await ch.say('O', bc, { body: 'status?', target: { names: ['C', 'S'] } })
    assert.ok(r.ok)
    assert.deepEqual(r.receipts, { C: 'queued', S: 'away' })
    const seq = r.line.seq
    const state = async (id: string) => { const v = await ch.round('O', bc, { seq }); assert.ok(v.ok); return v.page.items.find((i) => i.id === id)!.state }
    assert.equal(await state('C'), 'queued')
    const receipt = delivered.find((d) => d.slot === 'C')!
    assert.ok(receipt)
    deliverListener!({ id: `r${n}`, slotId: 'C', state: 'typed', unsent: true } as DeliveryReceipt)
    assert.equal(await state('C'), 'delivered', 'typed but left in the box: delivered, not read')
    nowMs += 1000
    stateListener!({ ...SLOTS.C!, turn: 'busy', busySince: new Date(nowMs).toISOString() } as SlotState)
    assert.equal(await state('C'), 'thinking')
    assert.equal(await state('S'), 'queued')
    // S runs again: nothing of the broadcast is remembered for it (no return notice, no gap).
    delivered.length = 0
    await ch.spawned('S')
    assert.deepEqual(delivered, [])
    path.C = 'inside'
    // A target's channels_read past the seq marks it read (the cursor of a target is its rounds, never the index).
    const r2 = await ch.say('O', bc, { body: 'e agora?', target: { names: ['S'] } })
    assert.ok(r2.ok)
    ch.noteRead(bc, 'S', r2.line.seq)
    const v2 = await ch.round('O', bc, { seq: r2.line.seq })
    assert.ok(v2.ok)
    assert.equal(v2.page.items[0]!.state, 'read')
    assert.equal(store.get(bc)!.members.S, undefined)
  })

  test('open mode: the round closes by the owner and each target gets ONE summary of the others\' replies; closed mode sends none', async () => {
    const r = await ch.say('O', bc, { body: 'cada um se apresente', target: { names: ['B', 'C', 'D'] }, mode: 'open' })
    assert.ok(r.ok)
    assert.equal(r.line.mode, 'open')
    const seq = r.line.seq
    assert.ok((await ch.say('B', bc, { body: 'sou bravo', replyTo: seq })).ok)
    assert.ok((await ch.say('C', bc, { body: 'sou charlie', replyTo: seq })).ok)
    delivered.length = 0
    const closed = await ch.round('O', bc, { seq, close: true })
    assert.ok(closed.ok)
    assert.equal(closed.open, false)
    assert.equal(closed.round.closed?.by, 'owner')
    const toB = to('B').map((d) => d.msg.body)
    const toC = to('C').map((d) => d.msg.body)
    const toD = to('D').map((d) => d.msg.body)
    assert.deepEqual(toB, ['Rodada !avisos#' + seq + ' fechou. Respostas (1):\n- charlie: sou charlie'])
    assert.deepEqual(toC, ['Rodada !avisos#' + seq + ' fechou. Respostas (1):\n- bravo: sou bravo'])
    assert.equal(toD.length, 1)
    assert.match(toD[0]!, /Respostas \(2\)/)
    assert.equal((await ch.say('B', bc, { body: 'tarde demais', replyTo: seq })).ok, false, 'a closed round asks nobody')
    // The summary line: in the record, seen by its targets.
    const line = (await store.page(bc, 'B', {})).lines.find((l) => l.event?.type === 'round-close')
    assert.equal(line?.round?.seq, seq)
    assert.equal((await store.readOpenRounds(bc)).includes(seq), false)
    // Closed mode: the earlier round (B replied) closes with no summary to anyone.
    const quiet = (await ch.store.history(bc)).filter((l) => l.kind === 'message' && l.target && l.mode === undefined)[1]!
    delivered.length = 0
    assert.ok((await ch.round(USER, bc, { seq: quiet.seq, close: true })).ok)
    assert.deepEqual(delivered, [])
  })

  test('a poll in open mode: the mode is accepted and kept; at close each target gets ONE summary of the others\' votes', async () => {
    assert.deepEqual(await ch.poll('O', bc, { question: 'x?', target: { names: ['B'] }, mode: 'aberto' as never }), { ok: false, error: 'bad-request' })
    const p = await ch.poll('O', bc, { question: 'qual motor?', options: ['opus', 'fable'], target: { names: ['B', 'C', 'D'] }, mode: 'open' })
    assert.ok(p.ok)
    assert.equal(p.line.mode, 'open')
    const v = await ch.round('O', bc, { seq: p.line.seq })
    assert.ok(v.ok)
    assert.equal(v.round.mode, 'open')
    assert.ok((await ch.vote('B', bc, { poll: p.line.seq, vote: 1 })).ok)
    assert.ok((await ch.vote('C', bc, { poll: p.line.seq, vote: 2, reason: 'mais rápido' })).ok)
    delivered.length = 0
    assert.ok((await ch.vote('D', bc, { poll: p.line.seq, vote: 1 })).ok, 'the last vote closes the poll and its round')
    const head = `Rodada !avisos#${p.line.seq} fechou. Respostas (2):\n`
    assert.deepEqual(to('B').map((d) => d.msg.body), [`${head}- charlie: fable — mais rápido\n- delta: opus`])
    assert.deepEqual(to('C').map((d) => d.msg.body), [`${head}- bravo: opus\n- delta: opus`])
    assert.deepEqual(to('D').map((d) => d.msg.body), [`${head}- bravo: opus\n- charlie: fable — mais rápido`])
    // Closed (the default): no summary to anyone.
    const q = await ch.poll('O', bc, { question: 'ok?', target: { names: ['B'] } })
    assert.ok(q.ok)
    assert.equal(q.line.mode, undefined)
    delivered.length = 0
    assert.ok((await ch.vote('B', bc, { poll: q.line.seq, vote: 1 })).ok)
    assert.deepEqual(to('B'), [])
  })

  test('the deadline: a round closes by itself at 10 min on the one clock; the target from an earlier poll and round', async () => {
    const r = await ch.say('O', bc, { body: 'ping', target: { names: ['B', 'C'] } })
    assert.ok(r.ok)
    assert.ok((await ch.say('B', bc, { body: 'pong', replyTo: r.line.seq })).ok)
    assert.ok(ch.pollClock().armed)
    // The target from this round: who replied, who did not.
    const replied = await ch.say('O', bc, { body: 'só quem respondeu', target: { from: { seq: r.line.seq, replied: true } } })
    assert.ok(replied.ok)
    assert.deepEqual(replied.line.target?.ids, ['B'])
    const missing = await ch.say('O', bc, { body: 'só quem falta', target: { from: { seq: r.line.seq, notReplied: true } } })
    assert.ok(missing.ok)
    assert.deepEqual(missing.line.target?.ids, ['C'])
    assert.deepEqual(await ch.say('O', bc, { body: 'x', target: { from: { seq: r.line.seq, options: [1] } } }), { ok: false, error: 'bad-request' })
    await tick(10 * 60_000 + 1)
    const v = await ch.round('O', bc, { seq: r.line.seq })
    assert.ok(v.ok)
    assert.equal(v.round.closed?.by, 'timeout')
    // A poll: its target, its round, the vote moves it to replied; then the voters of option 1 are the next target.
    const p = await ch.poll('O', bc, { question: 'usa fable?', options: ['sim', 'vou usar', 'não'], target: { names: ['B', 'C', 'D'] } })
    assert.ok(p.ok)
    assert.deepEqual(p.poll.to.map((t) => t.id), ['B', 'C', 'D'])
    assert.ok((await ch.vote('B', bc, { poll: p.line.seq, vote: 1 })).ok)
    assert.ok((await ch.vote('C', bc, { poll: p.line.seq, vote: 2 })).ok)
    const pv = await ch.round('O', bc, { seq: p.line.seq })
    assert.ok(pv.ok)
    assert.equal(pv.round.kind, 'poll')
    assert.equal(pv.round.counts.replied, 2)
    const yes = await ch.say('O', bc, { body: 'precisam de high?', target: { from: { seq: p.line.seq, options: [1, 2] } } })
    assert.ok(yes.ok)
    assert.deepEqual(yes.line.target?.ids, ['B', 'C'])
    const none = await ch.say('O', bc, { body: 'e você?', target: { from: { seq: p.line.seq, notReplied: true } } })
    assert.ok(none.ok)
    assert.deepEqual(none.line.target?.ids, ['D'])
    assert.ok((await ch.vote('D', bc, { poll: p.line.seq, vote: 3 })).ok, 'the last vote closes the poll and its round')
    const after = await ch.round('O', bc, { seq: p.line.seq })
    assert.ok(after.ok)
    assert.equal(after.round.closed?.by, 'poll')
    // From the closed poll's result: the same voters.
    const again = await ch.say('O', bc, { body: 'de novo', target: { from: { seq: p.line.seq, options: [3] } } })
    assert.ok(again.ok)
    assert.deepEqual(again.line.target?.ids, ['D'])
  })

  test('the default states in every path: say, the owner\'s reply, poll and the verb never reach the hibernated unasked; the line keeps them', async () => {
    const line = async (target: object, more: object = {}) => {
      const r = await ch.say('O', bc, { body: 'alvo', target, ...more })
      assert.ok(r.ok, JSON.stringify(target))
      return r.line
    }
    const first = await line({})
    assert.deepEqual(first.target, { ids: ['B', 'C'], spec: { states: ['live'] } })
    assert.deepEqual((await line({}, { replyTo: first.seq })).target, { ids: ['B', 'C'], spec: { states: ['live'] } })
    const stored = (await store.history(bc)).find((l) => l.seq === first.seq)
    assert.deepEqual(stored?.target, first.target, 'on disk too')
    const p = await ch.poll('O', bc, { question: 'ok?', target: {} })
    assert.ok(p.ok)
    assert.deepEqual(p.line.target, first.target)
    for (const id of ['B', 'C']) assert.ok((await ch.vote(id, bc, { poll: p.line.seq, vote: 1 })).ok)
    const said = await run(sayVerb, 'O', { canal: 'avisos', text: 'pelo verbo', target: {} })
    assert.equal(said.isError, undefined, said.text)
    assert.deepEqual((await store.history(bc)).at(-1)?.target, first.target)
    assert.deepEqual(await ch.say('O', bc, { body: 'x', target: { desks: ['casa'] } }), { ok: false, error: 'nobody-targeted' }, 'a desk with nobody live')
    assert.deepEqual(await ch.say('O', bc, { body: 'x', target: { states: [] } }), { ok: false, error: 'bad-request' })
    // The hibernated only when asked: by name, by hand or by its state.
    assert.deepEqual((await line({ names: ['parado'] })).target, { ids: ['S'], spec: { names: ['parado'] } })
    assert.deepEqual((await line({ plus: ['parado'] })).target, { ids: ['S'], spec: { plus: ['parado'] } })
    assert.deepEqual((await line({ desks: ['obra'], plus: ['S'], except: ['bravo'] })).target, { ids: ['C', 'S'], spec: { desks: ['obra'], states: ['live'], plus: ['S'], except: ['bravo'] } })
    assert.deepEqual((await line({ states: ['asleep'] })).target?.ids, ['S'])
    assert.deepEqual((await line({ plus: ['dono', 'B'] })).target?.ids, ['B'], 'never the owner, not even by hand')
    assert.deepEqual(await ch.say('O', bc, { body: 'x', target: { plus: ['B'], except: ['bravo'] } }), { ok: false, error: 'nobody-targeted' })
  })

  test('from: several messages add up, `received` is who it reached, the parts of one entry add up; the hibernated stays out', async () => {
    const idsOf = async (target: object) => {
      const r = await ch.say('O', bc, { body: 'de novo', target })
      return r.ok ? r.line.target?.ids : r.error
    }
    const one = await ch.say('O', bc, { body: 'um', target: { names: ['B', 'S'] } })
    path.C = 'queued'
    const two = await ch.say('O', bc, { body: 'dois', target: { names: ['C', 'D'] } })
    path.C = 'inside'
    assert.ok(one.ok && two.ok)
    const [a, b] = [one.line.seq, two.line.seq]
    assert.ok((await ch.say('B', bc, { body: 'ok', replyTo: a })).ok)
    assert.deepEqual(await idsOf({ from: { seq: a } }), ['B'], 'the hibernated of its target is not woken')
    assert.deepEqual(await idsOf({ from: { seq: a }, states: ['live', 'asleep'] }), ['B', 'S'], 'unless its state is asked')
    assert.deepEqual(await idsOf({ from: { seq: a }, plus: ['S'] }), ['B', 'S'])
    assert.deepEqual(await idsOf({ from: [{ seq: a }, { seq: b }] }), ['B', 'C', 'D'], 'the live and the suspended of both')
    assert.deepEqual(await idsOf({ from: { seq: a, received: true }, states: ['live', 'suspended', 'asleep'] }), ['B'], 'S is still queued')
    assert.deepEqual(await idsOf({ from: { seq: b, received: true } }), ['D'], 'C is still in the core\'s queue: not received')
    assert.deepEqual(await idsOf({ from: { seq: a, received: true, notReplied: true }, states: ['live', 'asleep'] }), ['B', 'S'])
    assert.deepEqual(await idsOf({ from: [{ seq: a, replied: true }, { seq: b, notReplied: true }] }), ['B', 'C', 'D'])
    assert.equal(await idsOf({ from: [{ seq: a }, { seq: 1 }] }), 'unknown-round', 'one bad entry refuses the whole')
    assert.equal(await idsOf({ from: [{ seq: a }, { seq: b, options: [1] }] }), 'bad-request')
    // A poll, open and then closed: who received it comes from its round; an option adds to it.
    const p = await ch.poll('O', bc, { question: 'qual?', options: ['x', 'y'], target: { names: ['B', 'S'] } })
    assert.ok(p.ok)
    const seq = p.line.seq
    assert.ok((await ch.vote('B', bc, { poll: seq, vote: 2 })).ok)
    const check = async (): Promise<void> => {
      assert.deepEqual(await idsOf({ from: { seq, received: true }, states: ['live', 'asleep'] }), ['B'])
      assert.deepEqual(await idsOf({ from: { seq, received: true, notReplied: true }, states: ['live', 'asleep'] }), ['B', 'S'])
      assert.equal(await idsOf({ from: { seq, options: [1] } }), 'nobody-targeted')
      assert.deepEqual(await idsOf({ from: [{ seq, options: [2] }, { seq: b }] }), ['B', 'C', 'D'])
    }
    await check()
    assert.ok((await ch.round('O', bc, { seq, close: true })).ok)
    await check()
  })

  test('old lines still read: a `{}` spec comes back as written, and so does a single `from`', async () => {
    const at = new Date(nowMs).toISOString()
    const old = await store.append(bc, { at, kind: 'message', from: { seat: 'O', id: 'O', name: 'dono', role: 'owner' }, body: 'antiga', target: { ids: ['B', 'S'], spec: {} } } as never)
    const single = await store.append(bc, { at, kind: 'message', from: { seat: 'O', id: 'O', name: 'dono', role: 'owner' }, body: 'antiga', target: { ids: ['B'], spec: { from: { seq: old.seq, replied: true } } } } as never)
    const lines = await store.history(bc)
    assert.deepEqual(lines.find((l) => l.seq === old.seq)?.target, { ids: ['B', 'S'], spec: {} }, 'no default is written into the past')
    assert.deepEqual(lines.find((l) => l.seq === single.seq)?.target?.spec, { from: { seq: old.seq, replied: true } })
  })

  test('the verb\'s schema offers what parseTarget takes and says the default states', () => {
    assert.deepEqual(Object.keys(TARGET_PROP.properties).sort(), ['desks', 'except', 'from', 'names', 'plus', 'states'])
    const fromPair = TARGET_PROP.properties.from.anyOf as unknown as readonly [{ properties: Record<string, unknown> }, { items: unknown }]
    const [single, many] = fromPair
    assert.deepEqual(Object.keys(single.properties).sort(), ['notReplied', 'options', 'received', 'replied', 'seq'])
    assert.equal(many.items, single)
    assert.doesNotMatch(TARGET_PROP.description, /every agent/)
    assert.match(TARGET_PROP.description, /`\{\}` or only `desks` reaches the live agents/)
  })

  test('channels_round: pages with a cursor, the inverted view, counters; states and desks filters reach the right panes', async () => {
    const r = await ch.say('O', bc, { body: 'todos', target: { states: ['live', 'suspended', 'asleep'] } })
    assert.ok(r.ok)
    assert.deepEqual(r.line.target?.ids, ['B', 'C', 'D', 'S'], 'every agent but the owner')
    assert.ok((await ch.say('C', bc, { body: 'ok', replyTo: r.line.seq })).ok)
    const first = await run(roundVerb, 'O', { canal: 'avisos', seq: r.line.seq, limit: 2 })
    assert.equal(first.isError, undefined, first.text)
    const d1 = first.data as { items: Array<{ id: string }>; next?: string; total: number; counts: { replied: number; targets: number } }
    assert.deepEqual(d1.items.map((i) => i.id), ['B', 'C'])
    assert.equal(d1.next, 'D')
    assert.equal(d1.total, 4)
    assert.match(first.text, /1\/4 responderam/)
    const second = await run(roundVerb, 'O', { canal: 'avisos', seq: r.line.seq, limit: 2, cursor: d1.next })
    assert.deepEqual((second.data as { items: Array<{ id: string }> }).items.map((i) => i.id), ['D', 'S'])
    const missing = await run(roundVerb, 'O', { canal: 'avisos', seq: r.line.seq, state: 'not-replied' })
    assert.deepEqual((missing.data as { items: Array<{ id: string }> }).items.map((i) => i.id), ['B', 'D', 'S'])
    assert.equal(((await run(roundVerb, 'O', { canal: 'avisos', seq: 1 })).data as { error?: string } | undefined)?.error, 'unknown-round')
    assert.equal(((await run(roundVerb, 'O', { canal: 'avisos', seq: r.line.seq, state: 'sleeping' })).data as { error?: string } | undefined)?.error, 'bad-request')
    const states = await ch.say('O', bc, { body: 'suspensos e dormindo', target: { states: ['suspended', 'asleep'] } })
    assert.ok(states.ok)
    assert.deepEqual(states.line.target?.ids, ['D', 'S'])
    // The verb: a target in a broadcast, refused in a common channel; a member's say goes through the broadcast rule.
    const said = await run(sayVerb, 'O', { canal: 'avisos', text: 'pelo verbo', target: { desks: ['casa'], states: ['suspended'] }, quick: true })
    assert.equal(said.isError, undefined, said.text)
    assert.equal(((await run(sayVerb, 'D', { canal: 'avisos', text: 'sem ser perguntado' })).data as { error?: string } | undefined)?.error, 'broadcast-not-asked')
  })

  test('the person\'s requests: create with kind, say with target and mode, poll with target, round in pages and closed; a cli is refused', async () => {
    const handlers = new Map<string, (args: unknown, ctx: unknown) => Promise<unknown>>()
    const none = { dispose: () => {} }
    const reqApi = { requests: { handle: (name: string, fn: (args: unknown, ctx: unknown) => Promise<unknown>) => { handlers.set(name, fn); return none } }, slots: api.slots, delivery: api.delivery }
    const own = registerChannelRequests(reqApi as unknown as Parameters<typeof registerChannelRequests>[0], Promise.resolve(ch))
    const app = { client: 'app' }
    try {
      const made = await handlers.get('create')!({ name: 'pedidos', kind: 'broadcast' }, app) as { channel: { id: string; kind?: string } }
      assert.equal(made.channel.kind, 'broadcast')
      await assert.rejects(handlers.get('create')!({ name: 'errado', kind: 'sala' }, app), /kind/)
      const said = await handlers.get('say')!({ channel: made.channel.id, text: 'cada um diga', target: { names: ['B', 'C'] }, mode: 'open', quick: true }, app) as { line: Line; receipts: Record<string, string> }
      assert.deepEqual(said.line.target?.ids, ['B', 'C'])
      assert.equal(said.line.mode, 'open')
      const page = await handlers.get('round')!({ channel: made.channel.id, seq: said.line.seq, limit: 1 }, app) as { items: Array<{ id: string }>; next?: string; total: number; open: boolean }
      assert.deepEqual([page.items.map((i) => i.id), page.next, page.total, page.open], [['B'], 'C', 2, true])
      await assert.rejects(handlers.get('round')!({ channel: made.channel.id, seq: said.line.seq }, { client: 'cli' }), (e: { code?: string }) => e.code === 'not-moderator')
      const shut = await handlers.get('round')!({ channel: made.channel.id, seq: said.line.seq, close: true }, app) as { open: boolean; round: { closed?: { by: string } } }
      assert.equal(shut.open, false)
      assert.equal(shut.round.closed?.by, 'owner')
      const polled = await handlers.get('poll')!({ channel: made.channel.id, question: 'ok?', target: { states: ['suspended'] } }, app) as { poll: { to: Array<{ id: string }> } }
      assert.deepEqual(polled.poll.to.map((t) => t.id), ['D'])
      await assert.rejects(handlers.get('poll')!({ channel: made.channel.id, question: 'e?', target: { names: ['B'] }, mode: 'aberto' }, app), /mode/)
    } finally { for (const d of own) d.dispose() }
  })

  test('a restart: the open rounds come back from their files, with their deadline on the clock', async () => {
    const r = await ch.say('O', bc, { body: 'antes de cair', target: { names: ['B'] } })
    assert.ok(r.ok)
    await settle()
    ch.dispose()
    const again = createChannels(api, await openStore(files.io, home), clock, clock)
    try {
      await settle()
      const v = await again.round('O', bc, { seq: r.line.seq })
      assert.ok(v.ok)
      assert.equal(v.open, true)
      assert.ok((await again.say('B', bc, { body: 'voltei', replyTo: r.line.seq })).ok, 'the round still asks bravo')
      assert.ok(again.pollClock().armed)
    } finally { await settle(); again.dispose() }
  })
})
