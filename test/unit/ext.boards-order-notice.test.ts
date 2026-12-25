// Slice Q6, step 3: the agent told when the delivered order changes (once, 2 s after the last move, nothing at rest), the verbs
// `boards_order` and `boards_hand`, the count in `boards_read`, and "essas" / the board touched last (the screen's own word, memory only).
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, afterEach, describe, mock, test } from 'node:test'
import type { VerbCaller, VerbContribution, VerbResult } from '../../src/daemon/ext-api.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { Summary } from '../../extensions/issues/schema.ts'
import { Focus } from '../../extensions/boards/daemon/focus.ts'
import { createOrderNotices } from '../../extensions/boards/daemon/order-notice.ts'
import type { BoardDoor, BoardsCtx } from '../../extensions/boards/daemon/ops.ts'
import { openBoardsStore } from '../../extensions/boards/daemon/store.ts'
import { registerBoardVerbs } from '../../extensions/boards/daemon/verbs.ts'
import { ORDER_NOTICE_MS, orderNoticeOf } from '../../extensions/boards/hand-rules.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })
afterEach(() => { mock.timers.reset() })

const NOW = new Date(2026, 11, 12, 15).getTime()
const sum = (n: number, o: Partial<Summary> = {}): Summary => ({
  id: `i${n}`, number: n, title: `Issue ${n}`, stage: 'doing', to: 'user', toName: 'Você', openedBy: 'user', openedByName: 'Você',
  tags: [], created: '2026-12-01T10:00:00.000Z', updated: new Date(Date.UTC(2026, 11, 10, 10, 0, n)).toISOString(), withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0,
  counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }, ...o,
}) as Summary

async function bench(items: Summary[]) {
  const home = await mkdtemp(join(tmpdir(), 'tether-boards-order-'))
  homes.push(home)
  let n = 0
  const store = openBoardsStore({ io: fsIo, home, random: () => (n++).toString(36).padStart(7, '0') })
  const all = new Map(items.map((s) => [s.id, s]))
  const owned: { issue: string; owner: string }[] = []
  const door = {
    onChange: () => () => {},
    list: async (q: { stage?: string[]; limit?: number } = {}) => ({ issues: [...all.values()].filter((s) => (q.stage?.length ? q.stage.includes(s.stage) : s.stage !== 'closed')).slice(0, q.limit ?? 50), total: all.size, counts: {}, broken: 0 }),
    read: async (id: string) => ({ summary: all.get(id) }),
    set: async (a: { issue: string; owner?: string }) => { owned.push({ issue: a.issue, owner: a.owner ?? '' }); const s = all.get(a.issue)!; all.set(a.issue, { ...s, owner: a.owner }); return { summary: all.get(a.issue)! } },
    close: async () => ({}), reopen: async () => ({}),
  } as unknown as BoardDoor
  const sent: { slot: string; body: string; id: string }[] = []
  const queue = new Map<string, string>()
  const cancelled: string[] = []
  let r = 0
  const delivery = {
    deliver: async (slot: string, msg: { body: string }) => { const id = `r${++r}`; sent.push({ slot, body: msg.body, id }); queue.set(id, slot); return { id, slotId: slot, state: 'queued', at: '' } },
    pending: (slot: string) => [...queue].filter(([, s]) => s === slot).map(([id]) => ({ id })),
    cancel: (id: string) => { cancelled.push(id); return queue.delete(id) },
  }
  const names: Record<string, string> = { knot: 'knot', rivet: 'rivet' }
  const logs: string[] = []
  const notices = () => createOrderNotices({ delivery: delivery as never, reader: { door, now: () => NOW }, board: (id) => store.get(id), log: (m) => logs.push(m), file: { io: fsIo, home } })
  const orders = notices()
  const focus = new Focus()
  const ctx = { store, door, watches: {}, now: () => NOW, names: (s: string) => names[s] ?? s, delivery, orders, focus, agents: (ref: string) => (names[ref] ? { id: ref, name: ref } : undefined) } as unknown as BoardsCtx
  const verbs = new Map<string, VerbContribution>()
  registerBoardVerbs({ verbs: { register: (v: VerbContribution) => { verbs.set(v.name, v); return { dispose: () => {} } }, instructions: () => ({ dispose: () => {} }) }, log: () => {} } as never, Promise.resolve(ctx))
  const caller: VerbCaller = { slotId: 'a1', state: { slotId: 'a1', name: 'ana', kind: 'claude', cwd: 'C:/x', status: 'running' } as unknown as SlotState, via: 'mcp', proven: true }
  const call = (name: string, args: Record<string, unknown> = {}): Promise<VerbResult> => Promise.resolve(verbs.get(name)!.run(caller, args))
  const board = await store.create({ name: 'Fila', view: 'list', filter: {} })
  /** What waits in the agent's queue, which outlives the daemon. */
  const queued = (slot: string): string[] => delivery.pending(slot).map((x) => x.id)
  /** The daemon ends and another one starts over the same home and the same queue. */
  const restart = async () => {
    await ctx.orders!.dispose()
    const next = notices()
    ;(ctx as { orders: unknown }).orders = next
    await next.ready
    return next
  }
  return { home, store, ctx, call, sent, cancelled, owned, board, orders, all, logs, queued, restart }
}

const items5 = [sum(1), sum(2), sum(3), sum(4), sum(5)]
const text = (r: VerbResult): string => r.text

describe('the order notice: once, 2 s after the last move', () => {
  test('several moves in a row are one notice, with the new order, after 2 s and not before', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    const t = await bench(items5)
    await t.call('hand', { board: t.board.id, agent: 'knot', all: true })
    assert.equal(t.sent.length, 1, 'the hand-over notice')
    await t.call('order', { board: t.board.id, ids: ['#3'] })
    mock.timers.tick(1500)
    await t.call('order', { board: t.board.id, ids: ['#2', '#3'] })
    mock.timers.tick(1500)
    await t.orders.idle()
    assert.equal(t.sent.length, 1, 'the clock restarts at each move')
    assert.equal(t.orders.waiting, 1)
    mock.timers.tick(ORDER_NOTICE_MS)
    await t.orders.idle()
    assert.equal(t.sent.length, 2)
    assert.equal(t.sent[1]!.slot, 'knot')
    assert.match(t.sent[1]!.body, /a ordem mudou[\s\S]*1\. #2 [\s\S]*2\. #3 [\s\S]*não interrompe|sem interromper/)
    assert.equal(t.orders.waiting, 0, 'at rest there is no timer')
    mock.timers.tick(10000)
    await t.orders.idle()
    assert.equal(t.sent.length, 2, 'and nothing more')
  })

  test('an order that ends as it was tells nothing; neither does a move of what is not delivered', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    const t = await bench(items5)
    await t.call('hand', { board: t.board.id, agent: 'knot', ids: ['#1', '#2', '#3'] }) // told as 3, 2, 1 (the list: 5, 4, 3, 2, 1)
    await t.call('order', { board: t.board.id, ids: ['#1'] })
    await t.call('order', { board: t.board.id, ids: ['#3', '#2', '#1'] }) // his three are back as they were
    mock.timers.tick(ORDER_NOTICE_MS)
    await t.orders.idle()
    assert.equal(t.sent.length, 1, 'the order ended as it was: nothing more')
    await t.call('order', { board: t.board.id, ids: ['#5'] }) // 5 and 4 are not his: his order is the same
    mock.timers.tick(ORDER_NOTICE_MS)
    await t.orders.idle()
    assert.equal(t.sent.length, 1, 'an issue that is not in his list moved')
  })

  test('a notice still waiting is taken back and the new one goes in its place', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    const t = await bench(items5)
    await t.call('hand', { board: t.board.id, agent: 'knot', all: true })
    await t.call('order', { board: t.board.id, ids: ['#1'] })
    mock.timers.tick(ORDER_NOTICE_MS)
    await t.orders.idle()
    assert.equal(t.sent.length, 2)
    await t.call('order', { board: t.board.id, ids: ['#2'] })
    mock.timers.tick(ORDER_NOTICE_MS)
    await t.orders.idle()
    assert.equal(t.sent.length, 3)
    assert.deepEqual(t.cancelled, [t.sent[1]!.id], 'the one still in his queue went back')
  })

  test('grouping changes the order told; ending the delivery tells nothing and takes a waiting notice back', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    const t = await bench([sum(1, { owner: 'rivet' }), sum(2, { owner: 'cast' }), sum(3, { owner: 'rivet' }), sum(4, { owner: 'cast' })])
    await t.call('hand', { board: t.board.id, agent: 'knot', all: true })
    await t.call('set', { board: t.board.id, group: 'agent' })
    mock.timers.tick(ORDER_NOTICE_MS)
    await t.orders.idle()
    assert.equal(t.sent.length, 2)
    const lines = t.sent[1]!.body.split('\n').filter((l) => /^\d+\./.test(l)).map((l) => /#(\d+)/.exec(l)![1])
    assert.equal(lines.length, 4)
    assert.ok(lines.join('') === '4231' || lines.join('') === '3142' || lines.join('') === '2413' || lines.join('') === '1324', 'grouped: the owners are together')
    await t.call('order', { board: t.board.id, ids: ['#1'] })
    await t.ctx.store.setHands(t.board.id, [])
    t.orders.forget(t.board.id, 'knot')
    mock.timers.tick(ORDER_NOTICE_MS)
    await t.orders.idle()
    assert.equal(t.sent.length, 2, 'the delivery ended: nothing to tell')
  })

  test('the text says what he has in hand is not interrupted, and clips long lists', () => {
    const body = orderNoticeOf('Fila', [...Array(50).keys()].map((i) => ({ id: `i${i}`, number: i + 1, title: `T${i}` })))
    assert.match(body, /sem interromper o que você já tem em mãos/)
    assert.match(body, /e mais 10/)
  })
})

describe('the order notice after a restart of the daemon', () => {
  /** A delivered list whose order moved, with the notice of it still in the agent's queue. */
  async function waitingNotice() {
    mock.timers.enable({ apis: ['setTimeout'] })
    const t = await bench(items5)
    await t.call('hand', { board: t.board.id, agent: 'knot', all: true })
    await t.call('order', { board: t.board.id, ids: ['#1'] })
    mock.timers.tick(ORDER_NOTICE_MS)
    await t.orders.idle()
    assert.equal(t.sent.length, 2)
    return t
  }

  test('the notice that still waits is taken back before the new one goes', async () => {
    const t = await waitingNotice()
    const next = await t.restart()
    await t.call('order', { board: t.board.id, ids: ['#2'] })
    mock.timers.tick(ORDER_NOTICE_MS)
    await next.idle()
    assert.equal(t.sent.length, 3)
    assert.deepEqual(t.queued('knot'), [t.sent[0]!.id, t.sent[2]!.id], 'the hand-over notice and the new order, not the old one')
  })

  test('ending the delivery takes it back', async () => {
    const t = await waitingNotice()
    const next = await t.restart()
    next.forget(t.board.id, 'knot')
    await next.idle()
    assert.deepEqual(t.cancelled, [t.sent[1]!.id])
  })

  test('a broken file counts as empty and the notice still goes', async () => {
    const t = await waitingNotice()
    await t.ctx.orders!.idle()
    await fsIo.writeTextAtomic(join(t.home, 'boards', '.notices', 'order.json'), '{ broken')
    const next = await t.restart()
    assert.match(t.logs.join('\n'), /order\.json/)
    await t.call('order', { board: t.board.id, ids: ['#2'] })
    mock.timers.tick(ORDER_NOTICE_MS)
    await next.idle()
    assert.equal(t.sent.length, 3)
  })
})

describe('boards_order', () => {
  test('puts the named first in the order named, the rest as they were; accepts numbers and ids; says what it did in one line', async () => {
    const t = await bench(items5)
    const r = await t.call('order', { board: t.board.id, ids: ['#4', 'i2'] })
    assert.ok(!r.isError)
    assert.match(text(r), /Pus #4, #2 em primeiro no quadro “Fila” \(b_0000000\)\./)
    assert.deepEqual(t.store.get(t.board.id)!.order!.slice(0, 2), ['i4', 'i2'])
    assert.deepEqual(t.store.get(t.board.id)!.order, ['i4', 'i2', 'i5', 'i3', 'i1'])
    assert.equal(text(r).split('\n').length, 1)
  })
  test('the same order again changes nothing; an unknown issue is named, not guessed', async () => {
    const t = await bench(items5)
    await t.call('order', { board: t.board.id, ids: ['#4'] })
    const rev = t.store.get(t.board.id)!.rev
    const again = await t.call('order', { board: t.board.id, ids: ['#4', '#99'] })
    assert.match(text(again), /já estava nessa ordem/)
    assert.match(text(again), /Não achei na lista: #99/)
    assert.equal(t.store.get(t.board.id)!.rev, rev)
    const none = await t.call('order', { board: t.board.id, ids: ['#99'] })
    assert.match(text(none), /Nada mudou/)
  })
  test('with no board named it is the last one the person touched, and the answer names it', async () => {
    const t = await bench(items5)
    const none = await t.call('order', { ids: ['#2'] })
    assert.ok(none.isError)
    assert.match(text(none), /ainda não tocou em nenhum quadro/)
    t.ctx.focus!.touch(t.board.id)
    const r = await t.call('order', { ids: ['#2'] })
    assert.match(text(r), /quadro “Fila” \(b_0000000\)/)
  })
})

describe('boards_hand', () => {
  test('the whole list, with the screen\'s owner rule: no owner or planning passes, under way with another stays; one line says so', async () => {
    const t = await bench([sum(1, { stage: 'planning', owner: 'cast' }), sum(2), sum(3, { owner: 'rivet' }), sum(4, { owner: 'rivet' }), sum(5, { owner: 'knot' })])
    const r = await t.call('hand', { board: t.board.id, agent: 'knot', all: true })
    assert.ok(!r.isError, text(r))
    assert.match(text(r), /2 passam para o knot; 2 estão andando com o rivet e ficam com ele; 1 já é dele/)
    assert.deepEqual(t.owned.map((o) => o.issue).sort(), ['i1', 'i2'])
    assert.equal(t.sent.length, 1)
    assert.match(t.sent[0]!.body, /5 issues, nesta ordem/)
    const rec = t.store.get(t.board.id)!.hands![0]!
    assert.equal(rec.ids.length, 5)
    assert.deepEqual(rec.moved.map((m) => m.id).sort(), ['i1', 'i2'])
  })
  test('"essas" is what the screen chose, in the order of the list; with nothing chosen it refuses and says to ask; above 20 as well', async () => {
    const t = await bench(items5)
    const nothing = await t.call('hand', { board: t.board.id, agent: 'knot' })
    assert.ok(nothing.isError)
    assert.match(text(nothing), /nada está escolhido na tela[\s\S]*pergunte à pessoa/)
    t.ctx.focus!.choose(t.board.id, 1, ['i4', 'i2'], 2)
    const r = await t.call('hand', { agent: 'knot' })
    assert.ok(!r.isError, text(r))
    assert.match(text(r), /quadro “Fila”/)
    assert.deepEqual(t.store.get(t.board.id)!.hands![0]!.ids.sort(), ['i2', 'i4'])
    t.ctx.focus!.choose(t.board.id, 1, [], 30)
    const many = await t.call('hand', { board: t.board.id, agent: 'rivet' })
    assert.ok(many.isError)
    assert.match(text(many), /30 issues[\s\S]*pergunte/)
    const ids = await t.call('hand', { board: t.board.id, agent: 'rivet', ids: Array.from({ length: 21 }, (_, i) => `#${i + 1}`) })
    assert.ok(ids.isError)
    assert.match(text(ids), /mais de 20/)
  })
  test('an agent nobody has is refused in words', async () => {
    const t = await bench(items5)
    const r = await t.call('hand', { board: t.board.id, agent: 'fulano', all: true })
    assert.ok(r.isError)
    assert.match(text(r), /nenhum agente vivo se chama "fulano"/)
  })
  test('boards_read says how many have gone, in the screen\'s words', async () => {
    const t = await bench(items5)
    assert.doesNotMatch(text(await t.call('read', { board: t.board.id })), /Entrega:/)
    await t.call('hand', { board: t.board.id, agent: 'knot', all: true })
    t.all.set('i1', sum(1, { stage: 'closed' }))
    const r = await t.call('read', { board: t.board.id })
    assert.match(text(r), /Entrega: Com knot: 1 de 5 já foi/)
    assert.equal((r.data as any).hand.text, 'Com knot: 1 de 5 já foi')
  })
})

describe('boards_read shows what is chosen', () => {
  test('numbers while 20 or fewer, a count to confirm above that, no line when nothing is chosen', async () => {
    const t = await bench(items5)
    assert.doesNotMatch(text(await t.call('read', { board: t.board.id })), /Escolhidas/)
    t.ctx.focus!.choose(t.board.id, 1, ['i4', 'i2'], 2)
    const r = await t.call('read', {})
    assert.match(text(r), /Escolhidas: #4, #2\n/)
    assert.deepEqual((r.data as any).chosen, { n: 2, ids: ['i4', 'i2'] })
    t.ctx.focus!.choose(t.board.id, 1, [], 34)
    const big = await t.call('read', { board: t.board.id })
    assert.match(text(big), /Escolhidas: 34 \(peça para ela confirmar\)/)
    assert.deepEqual((big.data as any).chosen, { n: 34 })
  })
})

describe('what the screen tells: the choice and the board touched last', () => {
  test('a choice is kept in memory by board, ids only while 20 or fewer, and goes with its connection or when emptied', () => {
    const f = new Focus()
    f.choose('b_a', 7, ['x', 'y'], 2)
    f.choose('b_b', 8, ['z'], 25)
    assert.deepEqual(f.chosenIn('b_a'), { ids: ['x', 'y'], n: 2 })
    assert.deepEqual(f.chosenIn('b_b'), { ids: [], n: 25 })
    assert.equal(f.last, 'b_b')
    f.choose('b_a', 7, [], 0)
    assert.equal(f.chosenIn('b_a'), undefined)
    f.dropConn(8)
    assert.equal(f.size, 0)
    f.forget('b_a')
    assert.equal(f.last, undefined)
  })
})
