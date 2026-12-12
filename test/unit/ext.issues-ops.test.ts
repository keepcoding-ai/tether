// The operations of the issues (extensions/issues/daemon/ops.ts) with the notices (notify.ts): how issues and agents are named,
// who signs, and who is told of what. The record is real, in a temporary home; the slots and the delivery are fakes.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { DeliveryMessage, DeliveryReceipt } from '../../src/daemon/door/types.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { createNotifier, type DeliveryPort, type Notifier } from '../../extensions/issues/daemon/notify.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { IssueError } from '../../extensions/issues/rules.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const code = (c: string, words?: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === c && (words === undefined || words.test(e.message))
const slot = (slotId: string, name: string, over: object = {}): SlotState => ({ slotId, name, kind: 'claude', cwd: 'C:/x', status: 'running', ...over }) as unknown as SlotState
const SLOTS = [slot('a1', 'ana'), slot('b1', 'bia'), slot('c1', 'dupla'), slot('c2', 'dupla'), slot('d1', 'morta', { status: 'exited' }), slot('s1', 'shell', { kind: 'shell' })]
const ANA = { id: 'a1', name: 'ana' }
const BIA = { id: 'b1', name: 'bia' }
const GUGA = { id: 'user', name: 'Guga' }

/** A delivery where everything waits until `arrive` takes it. */
function fakeDelivery() {
  const queue = new Map<string, { slot: string; body: string }>()
  const sent: { slot: string; msg: DeliveryMessage }[] = []
  const fails = { next: false }
  const receipt = (id: string, slotId: string): DeliveryReceipt => ({ id, slotId, state: 'queued', at: '' })
  const port: DeliveryPort = {
    async deliver(slotId, msg) {
      if (fails.next) { fails.next = false; throw new Error('porta fechada') }
      const id = `r${sent.push({ slot: slotId, msg })}`
      queue.set(id, { slot: slotId, body: msg.body })
      return receipt(id, slotId)
    },
    pending: (slotId) => [...queue].filter(([, w]) => w.slot === slotId).map(([id]) => receipt(id, slotId)),
    cancel: (id) => queue.delete(id),
  }
  return { port, sent, fails, waiting: () => [...queue.values()], arrive: () => queue.clear() }
}

async function bench() {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-ops-'))
  homes.push(home)
  let n = 0
  const logs: string[] = []
  const delivery = fakeDelivery()
  const notifier: Notifier = createNotifier(delivery.port, (m) => logs.push(m))
  const ctx: ops.IssuesCtx = {
    store: openIssuesStore({ io: fsIo, home, random: () => (n++).toString(36).padStart(7, '0') }),
    slots: { get: (id) => SLOTS.find((s) => s.slotId === id), list: () => SLOTS },
    channels: () => Promise.resolve({ nameOf: () => 'Guga' }), notifier,
  }
  return { ctx, delivery, notifier, logs }
}

describe('who and which', () => {
  test('the author is the person by her name or the agent by its tab\'s', async () => {
    const { ctx } = await bench()
    assert.deepEqual([await ops.authorOf(ctx, 'user'), await ops.authorOf(ctx, 'a1'), await ops.authorOf(ctx, 'z9')], [GUGA, ANA, { id: 'z9', name: 'z9' }])
  })

  test('an agent by id, or by a name that only one live agent has', async () => {
    const { ctx } = await bench()
    assert.deepEqual([ops.resolveAgent(ctx, 'b1'), ops.resolveAgent(ctx, 'bia'), ops.resolveAgent(ctx, 'c2')], [BIA, BIA, { id: 'c2', name: 'dupla' }])
    assert.throws(() => ops.resolveAgent(ctx, 'dupla'), code('ambiguous', /c1, c2/))
    for (const ref of ['ninguém', 'morta', 'shell', 's1']) assert.throws(() => ops.resolveAgent(ctx, ref), code('unknown-agent', new RegExp(ref)))
  })

  test('an issue by number, id or link, whose item comes along', async () => {
    const { ctx } = await bench()
    const { summary: { id } } = await ops.createIssue(ctx, ANA, { title: 'Deploy', plan: 'um' })
    for (const ref of [1, '#1', 'issue#1', id, `tether://issue/${id}`]) assert.equal((await ops.readDocument(ctx, ref)).summary.id, id)
    assert.equal((await ops.readDocument(ctx, `tether://issue/${id}?item=p1`)).item, 'p1')
    assert.deepEqual(await ops.linkTo(ctx, { issue: 1, item: 'p1' }), { id, number: 1, item: 'p1', url: `tether://issue/${id}?item=p1` })
    await assert.rejects(ops.linkTo(ctx, { issue: 1, item: 'p9' }), code('no-item'))
    await assert.rejects(ops.readDocument(ctx, 7), code('no-issue', /issue#7/))
    await assert.rejects(ops.readDocument(ctx, 'i_zzzzzzz'), code('no-issue'))
    await assert.rejects(ops.readActivity(ctx, { issue: 'i_zzzzzzz' }), code('no-issue'))
  })
})

describe('the acts', () => {
  test('go through the whole life of an issue and give back what changed', async () => {
    const { ctx } = await bench()
    const born = await ops.createIssue(ctx, GUGA, { title: 'Deploy', owner: 'ana', tags: ['loja'] })
    assert.deepEqual([born.summary.owner, born.summary.to, born.summary.toName, born.rev], ['a1', 'user', 'Guga', 1])
    const planned = await ops.addPlan(ctx, ANA, { issue: 1, outline: 'Marco\n  um\n  dois' })
    assert.deepEqual([planned.rev, planned.items.map((i) => i.id)], [2, ['p1', 'p2', 'p3']])
    await ops.changeItems(ctx, ANA, { issue: 1, ids: ['p2'], state: 'doing' })
    await ops.ask(ctx, ANA, { issue: 1, question: 'qual?' })
    assert.equal((await ops.resolve(ctx, GUGA, { issue: 1, item: 'q4', answer: 'a verde' })).summary.questions, 0)
    assert.equal((await ops.deliverItem(ctx, ANA, { issue: 1, text: 'a tela', how: 'abra a loja', milestone: 'p1' })).summary.withYou, 1)
    const back = await ops.returnItem(ctx, GUGA, { issue: 1, item: 'd5', note: 'falta o rodapé' })
    assert.deepEqual([back.summary.stage, back.items.map((i) => i.id)], ['doing', ['p6', 'd5']])
    await ops.deliverItem(ctx, ANA, { issue: 1, item: 'd5' })
    assert.equal((await ops.approveItems(ctx, GUGA, { issue: 1, items: ['d5'] })).summary.approved, 1)
    const set = await ops.setProperties(ctx, GUGA, { issue: 1, description: 'corpo', to: 'bia', owner: '' })
    assert.deepEqual([set.summary.to, set.summary.owner, set.acted], ['b1', undefined, true])
    assert.equal((await ops.setProperties(ctx, GUGA, { issue: 1, description: 'corpo' })).acted, false)
    await assert.rejects(ops.setProperties(ctx, GUGA, { issue: 1 }), code('bad-arg'))
    const closed = await ops.close(ctx, GUGA, { issue: 1 })
    assert.deepEqual([closed.summary.stage, closed.open.plan.map((i) => i.id)], ['closed', ['p2', 'p3']])
    assert.equal((await ops.listIssues(ctx, { to: 'bia' })).total, 0)
    await ops.reopen(ctx, GUGA, { issue: 1 })
    assert.equal((await ops.listIssues(ctx, { to: 'bia' })).total, 1)
    assert.equal((await ops.listIssues(ctx, { owner: 'quem-se-foi' })).total, 0)
    await assert.rejects(ops.listIssues(ctx, { owner: 'dupla' }), code('ambiguous'))
    assert.equal((await ops.readActivity(ctx, { issue: 1, limit: 1 }))[0]!.act, 'reopen')
  })
})

describe('the notices', () => {
  const words = (w: { body: string }[]): string[][] => w.map((x) => x.body.split('\n'))

  test('the owner is told of what others decide, in one waiting notice; whoever acts is not', async () => {
    const { ctx, delivery, notifier } = await bench()
    const told = async (): Promise<string[][]> => { await notifier.settled(); return words(delivery.waiting()) }
    await ops.createIssue(ctx, GUGA, { title: 'Deploy', owner: 'ana' })
    assert.match((await told())[0]![0]!, /^issue#1 "Deploy": Guga passou a issue para você → issues_read/)
    delivery.arrive()

    await ops.ask(ctx, ANA, { issue: 1, question: 'qual?' })
    await ops.deliverItem(ctx, ANA, { issue: 1, text: 'a tela', how: 'abra' })
    await ops.setProperties(ctx, GUGA, { issue: 1, title: 'Deploy novo' })
    assert.deepEqual(await told(), [])

    await ops.resolve(ctx, GUGA, { issue: 1, item: 'q1', answer: 'a verde' })
    await ops.returnItem(ctx, GUGA, { issue: 1, item: 'd2', note: 'rodapé' })
    await told()
    await ops.close(ctx, BIA, { issue: 1 })
    const [lines, ...others] = await told()
    assert.equal(others.length, 0)
    assert.equal(lines!.length, 3)
    assert.match(lines![0]!, /q1: Guga .*a verde/)
    assert.match(lines![1]!, /d2: Guga .*rodapé/)
    assert.match(lines![2]!, /: bia fechou a issue/)
    const last = delivery.sent.at(-1)!
    assert.deepEqual([last.slot, last.msg.kind, last.msg.from.role], ['a1', 'notice', 'system'])

    // What she already got is not sent again.
    delivery.arrive()
    await ops.reopen(ctx, BIA, { issue: 1 })
    assert.deepEqual((await told()).map((l) => l.length), [1])
    delivery.arrive()
    await ops.close(ctx, ANA, { issue: 1 })
    assert.deepEqual(await told(), [])
  })

  test('the agent the issue is for hears of a delivery, with how to check it; the owner hears of her approval', async () => {
    const { ctx, delivery, notifier } = await bench()
    await ops.createIssue(ctx, ANA, { title: 'Deploy', to: 'bia' })
    await ops.deliverItem(ctx, ANA, { issue: 1, text: 'a tela', how: 'abra a loja' })
    await notifier.settled()
    assert.deepEqual(delivery.sent.map((s) => s.slot), ['b1'])
    assert.match(delivery.sent[0]!.msg.body, /d1: ana .*Como conferir: abra a loja/)
    await ops.approveItems(ctx, BIA, { issue: 1, items: ['d1'] })
    await notifier.settled()
    assert.match(delivery.waiting().find((w) => w.slot === 'a1')!.body, /d1: bia aprovou/)
    await ops.setProperties(ctx, ANA, { issue: 1, owner: 'bia' })
    await notifier.settled()
    assert.equal(delivery.waiting().find((w) => w.slot === 'b1')!.body.split('\n').length, 2)
  })

  test('a delivery that fails does not fail the act: it is logged, and its line goes with the next', async () => {
    const { ctx, delivery, notifier, logs } = await bench()
    await ops.createIssue(ctx, ANA, { title: 'Deploy' })
    delivery.fails.next = true
    assert.equal((await ops.close(ctx, GUGA, { issue: 1 })).summary.stage, 'closed')
    await notifier.settled()
    assert.match(logs[0]!, /issue#1 \(i_0000000\).*a1.*porta fechada/)
    await ops.reopen(ctx, GUGA, { issue: 1 })
    await notifier.settled()
    assert.deepEqual(words(delivery.waiting()).map((l) => l.length), [2])
  })

  test('a notice never goes past 20 lines: the older ones become one line that counts them, over successive merges', async () => {
    const { ctx, delivery, notifier } = await bench()
    await ops.createIssue(ctx, ANA, { title: 'Deploy' })
    for (let i = 1; i <= 45; i++) await ops.ask(ctx, ANA, { issue: 1, question: `pergunta ${i}` })
    delivery.arrive()
    const body = async (): Promise<string[]> => { await notifier.settled(); return delivery.waiting().map((w) => w.body)[0]!.split('\n') }

    for (let i = 1; i <= 19; i++) await ops.resolve(ctx, GUGA, { issue: 1, item: `q${i}`, answer: `a${i}` })
    let lines = await body()
    assert.deepEqual([lines.length, delivery.waiting().length], [19, 1])
    for (let i = 20; i <= 20; i++) await ops.resolve(ctx, GUGA, { issue: 1, item: `q${i}`, answer: `a${i}` })
    assert.equal((await body()).length, 20, 'twenty lines still go whole')

    await ops.resolve(ctx, GUGA, { issue: 1, item: 'q21', answer: 'a21' })
    lines = await body()
    assert.equal(lines.length, 20)
    assert.equal(lines[0], '+2 mudanças antes; leia a issue')
    assert.match(lines[1]!, /q3: Guga .*a3/)
    assert.match(lines.at(-1)!, /q21: Guga .*a21/)

    for (let i = 22; i <= 45; i++) await ops.resolve(ctx, GUGA, { issue: 1, item: `q${i}`, answer: `a${i}` })
    lines = await body()
    assert.deepEqual([lines.length, delivery.waiting().length], [20, 1], 'one waiting notice, still 20 lines')
    assert.equal(lines[0], '+26 mudanças antes; leia a issue')
    assert.match(lines[1]!, /q27: Guga .*a27/)
    assert.match(lines.at(-1)!, /q45: Guga .*a45/)
    assert.equal(lines.filter((l) => l.startsWith('+')).length, 1)
  })
})
