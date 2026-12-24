// The person's acts through the issues' door (`doorOver`, extensions/issues/daemon.ts): each one is the screen's own operation of
// daemon/ops.ts with the person as the author (`by` = authorOf(ctx, USER), as requests.ts passes it), so the activity says her name,
// the owner is told ONCE (no second line from the door) and a refusal is the operation's. The record is real, in a temporary home;
// the slots and the delivery are fakes.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { DeliveryMessage, DeliveryReceipt } from '../../src/daemon/door/types.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { doorOver } from '../../extensions/issues/daemon.ts'
import { createNotifier, type DeliveryPort } from '../../extensions/issues/daemon/notify.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { IssueError } from '../../extensions/issues/rules.ts'
import { addAndDeliver, ready } from './issues-pass-rig.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const slot = (slotId: string, name: string): SlotState => ({ slotId, name, kind: 'claude', cwd: 'C:/x', status: 'running' }) as unknown as SlotState
const SLOTS = [slot('a1', 'ana'), slot('b1', 'bia')]
const ANA = { id: 'a1', name: 'ana' }
const GUGA = { id: 'user', name: 'Guga' }

async function bench() {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-door-acts-'))
  homes.push(home)
  let n = 0
  const sent: DeliveryMessage[] = []
  const port: DeliveryPort = {
    deliver: (slotId, msg) => { sent.push(msg); return Promise.resolve({ id: `r${sent.length}`, slotId, state: 'queued', at: '' } as DeliveryReceipt) },
    pending: () => [],
    cancel: () => false,
  }
  const notifier = createNotifier(port, () => {})
  const ctx: ops.IssuesCtx = {
    store: openIssuesStore({ io: fsIo, home, random: () => (n++).toString(36).padStart(7, '0') }),
    slots: { get: (id) => SLOTS.find((s) => s.slotId === id), list: () => SLOTS },
    channels: () => Promise.resolve({ nameOf: () => 'Guga' } as unknown as ops.ChannelsPort), notifier,
  }
  const door = doorOver(ctx)
  /** An issue of ana's with a question and a delivered deliverable waiting for the person (made by ana's own acts). */
  const seed = async (): Promise<void> => {
    await ops.createIssue(ctx, GUGA, { title: 'Deploy', owner: 'ana', tags: ['loja'] })
    await ops.addPlan(ctx, ANA, { issue: 1, outline: 'Marco\n  um' })
    await ops.ask(ctx, ANA, { issue: 1, question: 'qual cor?', suggestion: 'verde' })
    await addAndDeliver(ctx, ANA, 1, { text: 'a tela', milestone: 'p1' })
    await notifier.settled()
    sent.length = 0
  }
  return { ctx, door, notifier, sent, seed }
}

const last = async (ctx: ops.IssuesCtx): Promise<{ by: string; byName: string; act: string }> => (await ops.readActivity(ctx, { issue: 1, limit: 1 }))[0]!

describe('the door\'s acts are the person\'s', () => {
  test('read gives the whole issue, with the requests (the summary alone lacks them)', async () => {
    const { door, seed } = await bench()
    await seed()
    const doc = await door.read(1)
    assert.deepEqual([doc.questions.map((q) => [q.id, q.state, q.suggestion]), doc.deliverables.map((d) => [d.id, d.state])], [[['q3', 'open', 'verde']], [['d4', 'delivered']]])
    assert.equal(doc.summary.withYou, 2)
  })

  test('resolve, approve and return sign as the person (id "user"), and the owner is told once each, by the operation', async () => {
    const { ctx, door, notifier, sent, seed } = await bench()
    await seed()
    const a = await door.resolve({ issue: 1, item: 'q3', answer: 'azul' })
    assert.deepEqual([a.acted, a.summary.questions, await last(ctx)], [true, 0, { ...(await last(ctx)), by: 'user', byName: 'Guga', act: 'resolve' }])
    await notifier.settled()
    assert.equal(sent.length, 1, 'one line to ana, none from the door')
    assert.match(sent[0]!.body, /Guga/)

    sent.length = 0
    const b = await door.returnItem({ issue: 1, item: 'd4', note: 'falta o rodapé' })
    assert.deepEqual([b.summary.stage, (await last(ctx)).by], ['doing', 'user'])
    await notifier.settled()
    assert.equal(sent.length, 1)

    // The return took the marks off: every check is passed again before the new delivery.
    await ready(ctx, ANA, 1, 'd4')
    await ops.deliverItem(ctx, ANA, { issue: 1, item: 'd4' })
    await notifier.settled()
    sent.length = 0
    const c = await door.approve({ issue: 1, items: ['d4'] })
    assert.deepEqual([c.summary.approved, (await last(ctx)).by, (await last(ctx)).act], [1, 'user', 'approve'])
    await notifier.settled()
    assert.equal(sent.length, 1)
  })

  test('resolve with reopen brings a question back (the way back of an answer); a refusal is the operation\'s', async () => {
    const { ctx, door, seed } = await bench()
    await seed()
    await door.resolve({ issue: 1, item: 'q3', answer: 'azul' })
    const back = await door.resolve({ issue: 1, item: 'q3', reopen: true })
    assert.deepEqual([back.summary.questions, (await last(ctx)).act], [1, 'reopen-question'])
    await assert.rejects(door.resolve({ issue: 1, item: 'q3', reopen: true }), (e: unknown) => e instanceof IssueError && e.code === 'bad-state')
    await assert.rejects(door.approve({ issue: 1, items: ['q3'] } as never), (e: unknown) => e instanceof IssueError)
  })

  test('set (owner, tags), close and reopen are the person\'s too', async () => {
    const { ctx, door, seed } = await bench()
    await seed()
    const set = await door.set({ issue: 1, owner: 'bia', tags: ['loja', 'novo'] })
    assert.deepEqual([set.summary.owner, set.summary.tags, (await last(ctx)).by], ['b1', ['loja', 'novo'], 'user'])
    const closed = await door.close({ issue: 1, note: 'feito' })
    assert.deepEqual([closed.summary.stage, (await last(ctx)).by], ['closed', 'user'])
    const open = await door.reopen({ issue: 1 })
    assert.notEqual(open.summary.stage, 'closed')
  })

  test('desk puts the issue in a desk, moves it and takes it out, as the person; a desk no one has is refused', async () => {
    const { ctx, door, seed } = await bench()
    ;(ctx as { desks?: ops.IssuesCtx['desks'] }).desks = { map: () => ({ desks: [{ id: 'd_1', name: 'Loja' }, { id: 'd_2', name: 'Site' }] }) as never }
    await seed()
    const put = await door.desk('1', 'd_1')
    assert.deepEqual([put.summary.desk, (await last(ctx)).by], ['d_1', 'user'])
    assert.equal((await door.desk('1', 'd_2')).summary.desk, 'd_2')
    assert.equal(put.summary.owner, 'a1', 'the owner is not looked at')
    assert.equal((await door.desk('1', '')).summary.desk, undefined)
    await assert.rejects(door.desk('1', 'd_9'), (e: unknown) => e instanceof IssueError && e.code === 'no-desk')
  })

  test('suspend and resume are the person\'s: with no reason, one issue or a filter as a batch, and the refusals are the operation\'s', async () => {
    const { ctx, door, seed } = await bench()
    await seed()
    await ops.createIssue(ctx, GUGA, { title: 'Site', owner: 'bia', tags: ['site'] })
    const one = await door.suspend({ issue: 1 })
    assert.deepEqual([one.took, one.batch, one.outcomes[0]!.summary.pause?.kind, one.outcomes[0]!.summary.pause?.by, one.outcomes[0]!.summary.pause?.reason], [1, undefined, 'suspended', 'user', undefined])
    assert.deepEqual([(await last(ctx)).by, (await last(ctx)).act], ['user', 'suspend'])
    const back = await door.resume({ issue: 1 })
    assert.deepEqual([back.took, back.outcomes[0]!.summary.pause], [1, undefined])
    await assert.rejects(door.resume({ issue: 1 }), (e: unknown) => e instanceof IssueError && e.code === 'not-paused')
    const said = await door.suspend({ issue: 2, reason: 'espera o cliente' })
    assert.equal(said.outcomes[0]!.summary.pause?.reason, 'espera o cliente')
    const many = await door.suspend({ filter: { tag: 'loja' }, reason: 'pausa geral' })
    assert.deepEqual([many.took, typeof many.batch], [1, 'string'])
    const undone = await door.resume({ batch: many.batch! })
    assert.equal(undone.took, 1)
    await assert.rejects(door.suspend({ issue: 1, filter: { tag: 'loja' } }), (e: unknown) => e instanceof IssueError && e.code === 'bad-filter')
  })

  test('the arguments are read as the screen\'s requests read them: what is unknown is refused', async () => {
    const { door, seed } = await bench()
    await seed()
    await assert.rejects(door.resolve({ issue: 1, item: 'q3', answer: 'x', extra: 1 } as never), (e: unknown) => e instanceof IssueError && e.code === 'bad-arg')
  })
})
