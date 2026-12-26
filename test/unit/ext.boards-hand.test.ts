// Handing the list to an agent (slice Q6 step 2): the owner rule, the confirmation in words, the record (and a board that has none),
// the quiet line's count, the undo that takes it all back, and the daemon's one notice (taken back with it while it waits).
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import type { Summary } from '../../extensions/issues/schema.ts'
import { wire } from '../../extensions/boards/daemon.ts'
import type { BoardDoor } from '../../extensions/boards/daemon/ops.ts'
import { handAllLabel, handLine, handSay, lateOf, mergeHands, noticeOf, planHand, splitHand, withLate, without, type Hand } from '../../extensions/boards/hand-rules.ts'
import { orderLine } from '../../extensions/boards/many-rules.ts'
import { readBoard } from '../../extensions/boards/schema.ts'
import { ManyFlow } from '../../extensions/boards/renderer/many-flow.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { removeAll } from './temp-homes.ts'

const mk = (id: string, o: Partial<Summary> = {}): Summary => ({
  id, number: Number(id.replace(/\D/g, '')) || 1, title: `T ${id}`, stage: 'doing', to: 'user', toName: 'você', openedBy: 'user', openedByName: 'você', tags: [], created: '2026-12-01T10:00:00.000Z', updated: '2026-12-12T10:00:00.000Z',
  withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0, counts: { planned: 0, doing: 1, blocked: 0, done: 0, parked: 0 }, ...o,
} as Summary)
const names: Record<string, string> = { knot: 'knot', rivet: 'rivet', cast: 'cast' }
const nm = (s: string): string => names[s] ?? s

describe('the owner rule', () => {
  const xs = [mk('i1', { stage: 'planning', owner: 'cast' }), mk('i2'), mk('i3', { owner: 'rivet' }), mk('i4', { stage: 'presenting', owner: 'cast' }), mk('i5', { owner: 'knot' }), mk('i6', { stage: 'closed', owner: 'rivet' })]
  test('no owner, or planning, passes; under way or presenting with another stays; his own is his; closed is not handed', () => {
    const s = splitHand(xs, 'knot', false)
    assert.deepEqual(s.pass.map((x) => x.id), ['i1', 'i2'])
    assert.deepEqual(s.stay.map((x) => x.id), ['i3', 'i4'])
    assert.deepEqual(s.mine.map((x) => x.id), ['i5'])
  })
  test('the toggle passes the ones under way too', () => {
    assert.deepEqual(splitHand(xs, 'knot', true).pass.map((x) => x.id), ['i1', 'i2', 'i3', 'i4'])
  })
  test('the plan changes only the owners that pass, each with its own way back, and the delivery keeps all open ones in order', () => {
    const p = planHand(xs, 'knot', 'knot', false)!
    assert.deepEqual(p.plan.steps.map((s) => [s.issue, s.fwd.owner, s.back.owner]), [['i1', 'knot', 'cast'], ['i2', 'knot', '']])
    assert.deepEqual(p.items.map((x) => x.id), ['i1', 'i2', 'i3', 'i4', 'i5'])
    assert.ok(p.plan.steps.every((s) => s.fwd.do === 'owner'), 'only the owner is touched: never a stage')
    assert.equal(planHand([mk('i6', { stage: 'closed' })], 'knot', 'knot', false), undefined)
  })
  test('the confirmation is said in words', () => {
    assert.equal(handSay(splitHand([...Array(5).keys()].map((i) => mk(`p${i}`)).concat([mk('a1', { owner: 'rivet' }), mk('a2', { owner: 'rivet' })]), 'knot', false), 'knot', nm), '5 passam para o knot; 2 estão andando com o rivet e ficam com ele')
    assert.equal(handSay(splitHand([mk('a', { owner: 'rivet' }), mk('b', { owner: 'cast' }), mk('c', { owner: 'knot' })], 'knot', false), 'knot', nm), '2 estão andando com o rivet e o cast e ficam com eles; 1 já é dele')
    assert.equal(handAllLabel(1), 'Passar também a que está andando')
    assert.equal(handAllLabel(2), 'Passar também as 2 que estão andando')
  })
})

describe('the record', () => {
  const base = { version: 1, id: 'b_ab12cd3', name: 'Q', view: 'list', filter: {}, created: '2026-12-12T10:00:00.000Z', updated: '2026-12-12T10:00:00.000Z', rev: 1 }
  const hand = (agent: string, ids: string[], o: Partial<Hand> = {}): Hand => ({ id: `h_${agent}`, agent, name: agent, ids, had: ids, at: '2026-12-12T10:00:00.000Z', moved: [], ...o })
  test('an old board without deliveries loads, and one with them keeps them', () => {
    assert.equal(readBoard(JSON.stringify(base), 'f').hands, undefined)
    const h = hand('knot', ['i1'], { moved: [{ id: 'i1', from: 'cast' }] })
    assert.deepEqual(readBoard(JSON.stringify({ ...base, hands: [h] }), 'f').hands, [h])
  })
  test('an issue is in one delivery only; a second one to the same agent joins his first, new ones first', () => {
    const m = mergeHands([hand('knot', ['a', 'b']), hand('rivet', ['c'])], hand('rivet', ['b', 'd']))
    assert.deepEqual(m.map((h) => [h.agent, h.ids]), [['knot', ['a']], ['rivet', ['b', 'd', 'c']]])
    assert.deepEqual(mergeHands([hand('knot', ['a'])], hand('rivet', ['a'])).map((h) => h.agent), ['rivet'], 'a delivery left empty goes')
  })
  test('the notice is one line for each issue, number and title, in order', () => {
    assert.equal(noticeOf('Q', [{ id: 'i1', number: 7, title: 'Um' }, { id: 'i2', number: 9, title: 'Dois' }]), 'Lista “Q” entregue a você: 2 issues, nesta ordem.\n1. #7 Um\n2. #9 Dois')
  })
  test('what entered later is new until it is included', () => {
    const hs = [hand('knot', ['a'], { had: ['a', 'z'] })]
    assert.deepEqual(lateOf(hs, [mk('a'), mk('z'), mk('n1'), mk('n2', { stage: 'closed' })]).map((s) => s.id), ['n1'])
    const w = withLate(hs, [mk('n1')], [{ id: 'n1', from: 'cast' }])
    assert.deepEqual(w[0]!.ids, ['a', 'n1'])
    assert.deepEqual(lateOf(w, [mk('n1')]), [])
    assert.deepEqual(without([...hs, hand('rivet', ['q'])], 'knot').map((h) => h.agent), ['rivet'])
  })
})

describe('the quiet line', () => {
  const hand = (agent: string, ids: string[]): Hand => ({ id: `h_${agent}`, agent, name: agent, ids, had: ids, at: '2026-12-12T10:00:00.000Z', moved: [] })
  const lookOf = (m: Record<string, Partial<Summary>>) => (id: string) => (m[id] ? { title: `T ${id}`, stage: 'doing' as const, withYou: 0, paused: false, ...m[id], number: m[id].number ?? 1 } : undefined)
  test('"Com knot: 2 de 7 já foram", the ones that left the cut still counted', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    const say = handLine([hand('knot', ids)], lookOf({ a: { stage: 'closed' }, b: { stage: 'closed' }, c: { owner: 'knot' }, d: {} }), 0, nm)!
    assert.equal(say.text, 'Com knot: 2 de 7 já foram')
    assert.equal(say.over, false)
    assert.equal(handLine([hand('knot', ['a'])], lookOf({ a: { stage: 'closed' } }), 0, nm)!.text, 'Com knot: já foi')
    assert.equal(handLine([hand('knot', ['a', 'b'])], lookOf({ a: { stage: 'closed' }, b: { stage: 'closed' } }), 0, nm)!.over, true)
  })
  test('one that presents and waits for him is said apart, and what he has in hand now', () => {
    const say = handLine([hand('knot', ['a', 'b', 'c'])], lookOf({ a: { stage: 'presenting', owner: 'knot', withYou: 1 }, b: { owner: 'knot', title: 'Fazer o b' }, c: { stage: 'planning', owner: 'knot' } }), 0, nm)!
    assert.equal(say.dim, '1 espera você · agora: Fazer o b')
    assert.equal(handLine([hand('knot', ['c'])], lookOf({ c: { stage: 'planning', owner: 'knot', title: 'C' } }), 0, nm)!.dim, 'a seguir: C')
  })
  test('several agents: still one line', () => {
    const say = handLine([hand('knot', ['a', 'b']), hand('rivet', ['c'])], lookOf({ a: { stage: 'closed' } }), 1, nm)!
    assert.equal(say.text, 'Com knot: 1 de 2; com rivet: 0 de 1')
    assert.equal(say.many, true)
    assert.equal(say.late, 1)
  })
  test('nothing handed over says nothing, and the delivery goes first of the three that wait', () => {
    assert.equal(handLine([], () => undefined, 0, nm), undefined)
    assert.deepEqual(orderLine([{ kind: 'tidy' as const }, { kind: 'news' as const }, { kind: 'waits' as const }, { kind: 'hand' as const }]).map((x) => x.kind), ['hand', 'waits', 'news', 'tidy'])
  })
})

describe('undo takes the hand-over all back', () => {
  test('the owners go back, the record is put back, in this order', async () => {
    const log: string[] = []
    const flow = new ManyFlow({ client: { act: async (a) => { log.push(`act ${a.issue} ${a.owner}`); return {} } }, say: (t) => { log.push(`say ${t}`) }, changed: () => {}, restore: () => {} })
    const p = planHand([mk('i1', { owner: 'cast' , stage: 'planning' }), mk('i2'), mk('i3', { owner: 'rivet' })], 'knot', 'knot', false)!
    let seen = 0
    const n = await flow.run(p.plan, new Set(), false, { after: async (done) => { seen = done.length; log.push('record') }, undo: async () => { log.push('unrecord') } })
    assert.equal(n, 2)
    assert.equal(seen, 2)
    assert.equal(flow.note?.text, '3 issues entregues ao knot')
    log.length = 0
    assert.equal(flow.undo(), true)
    await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual([...log].sort(), ['act i1 cast', 'act i2 ', 'unrecord'])
    assert.equal(log[log.length - 1], 'unrecord', 'the record goes after the owners')
    assert.equal(flow.note, undefined)
  })
  test('with nothing to change in the owners, the delivery is still recorded and still undone', async () => {
    const log: string[] = []
    const flow = new ManyFlow({ client: { act: async () => ({}) }, say: () => {}, changed: () => {}, restore: () => {} })
    const p = planHand([mk('i3', { owner: 'rivet' })], 'knot', 'knot', false)!
    assert.equal(p.plan.steps.length, 0)
    await flow.run(p.plan, new Set(), false, { after: async () => { log.push('record') }, undo: async () => { log.push('unrecord') } })
    assert.ok(flow.note)
    flow.undo()
    await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual(log, ['record', 'unrecord'])
  })
  test('a record that failed leaves the owners with their way back, and no way back for a record that was never made', async () => {
    const said: string[] = []
    const flow = new ManyFlow({ client: { act: async () => ({}) }, say: (t) => { said.push(t) }, changed: () => {}, restore: () => {} })
    const p = planHand([mk('i2')], 'knot', 'knot', false)!
    await flow.run(p.plan, new Set(), false, { after: async () => { throw new Error('sem disco') }, undo: async () => { throw new Error('não devia') } })
    assert.deepEqual(said, ['sem disco'])
    flow.undo()
    await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual(said, ['sem disco'])
  })
})

describe('the daemon: the record and the one notice', () => {
  const homes: string[] = []
  after(() => removeAll(homes))
  type Handler = (args: unknown, ctx: { client?: string; conn?: number }) => Promise<any>
  async function setup() {
    const home = await mkdtemp(join(tmpdir(), 'tether-boards-hand-'))
    homes.push(home)
    const handlers = new Map<string, Handler>()
    const none = { dispose: () => {} }
    let started: (() => void) | undefined
    const sent: { slot: string; msg: { kind: string; body: string } }[] = []
    const queue = new Map<string, string>()
    const cancelled: string[] = []
    let n = 0
    const delivery = {
      deliver: async (slot: string, msg: { kind: string; body: string }) => { sent.push({ slot, msg }); const id = `r${++n}`; queue.set(id, slot); return { id, slotId: slot, state: 'queued', at: '' } },
      pending: (slot: string) => [...queue].filter(([, s]) => s === slot).map(([id]) => ({ id })),
      cancel: (id: string) => { cancelled.push(id); return queue.delete(id) },
    }
    const api = {
      io: fsIo, home, log: () => {}, events: { emit: () => {} }, delivery,
      requests: { handle: (name: string, fn: Handler) => { handlers.set(name, fn); return none }, onConnClosed: () => none },
      onStarted: (l: () => void) => { started = l; return none }, slots: { get: () => undefined }, verbs: { register: () => none, instructions: () => none },
    } as unknown as TetherDaemon
    const door = { list: () => Promise.resolve({ issues: [], total: 0, counts: {}, broken: 0 }), onChange: () => () => {}, read: async (id: string) => ({ summary: mk(id, id === 'i1' ? { stage: 'closed' } : {}) }) } as unknown as BoardDoor
    wire(api, () => Promise.resolve(door))
    started!()
    const ask = (name: string, args: unknown): Promise<any> => handlers.get(name)!(args, { client: 'app', conn: 1 })
    const board = (await ask('create', { name: 'Fila' })).board
    return { ask, sent, cancelled, board }
  }
  const items = [{ id: 'i1', number: 1, title: 'Um' }, { id: 'i2', number: 2, title: 'Dois' }]

  test('one hand-over: recorded in the board, the agent told once; the undo puts the record back and takes the notice back', async () => {
    const t = await setup()
    const r = await t.ask('hand', { id: t.board.id, agent: 'knot', name: 'knot', items, had: ['i1', 'i2', 'i3'], moved: [{ id: 'i2', from: 'cast' }] })
    assert.equal(r.told, 'queued')
    assert.deepEqual(r.was, [])
    assert.equal(r.board.hands.length, 1)
    assert.deepEqual(r.hand.ids, ['i1', 'i2'])
    assert.deepEqual(r.hand.moved, [{ id: 'i2', from: 'cast' }])
    assert.equal(t.sent.length, 1)
    assert.equal(t.sent[0]!.slot, 'knot')
    assert.equal(t.sent[0]!.msg.kind, 'notice')
    assert.match(t.sent[0]!.msg.body, /1\. #1 Um\n2\. #2 Dois/)
    await t.ask('hands', { id: t.board.id, hands: r.was, cancel: r.hand.id })
    assert.deepEqual(t.cancelled, ['r1'])
    assert.equal((await t.ask('read', { id: t.board.id })).board.hands, undefined)
  })
  test('a notice that already went is not cancelled; ending a delivery sends nothing', async () => {
    const t = await setup()
    const r = await t.ask('hand', { id: t.board.id, agent: 'knot', name: 'knot', items, had: [], moved: [] })
    await t.ask('hands', { id: t.board.id, hands: [] })
    assert.equal(t.sent.length, 1)
    assert.deepEqual(t.cancelled, [])
    assert.ok(r.hand.id)
  })
  test('handstate reads the delivered issues once each', async () => {
    const t = await setup()
    const r = await t.ask('handstate', { ids: ['i1', 'i2'] })
    assert.deepEqual(r.issues.map((x: any) => [x.id, x.stage]), [['i1', 'closed'], ['i2', 'doing']])
  })
})
