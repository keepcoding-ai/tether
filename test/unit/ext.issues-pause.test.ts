// The pauses of an issue (rules.ts, store.ts, ops.ts, verbs.ts, read-view.ts): suspend, hibernate and resume, each for one issue or for
// a filter with its batch; who must give a reason and who is told; what leaves sight and what stays; when an issue "may come back"
// (computed when read, never by a timer); and how a read says the pause and the desk. The record is real, in a temporary home;
// the slots, the delivery and the desks are fakes. Counts and texts, never time.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { DeliveryMessage, DeliveryReceipt } from '../../src/daemon/door/types.ts'
import type { DeskMap, SlotState } from '../../src/daemon/protocol.ts'
import { createNotifier, type DeliveryPort } from '../../extensions/issues/daemon/notify.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { ISSUE_VERBS } from '../../extensions/issues/daemon/verbs.ts'
import { IssueError } from '../../extensions/issues/rules.ts'
import { ARGS } from '../../extensions/issues/schema.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const code = (c: string, words?: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === c && (words === undefined || words.test(e.message))
const slot = (slotId: string, name: string): SlotState => ({ slotId, name, kind: 'claude', cwd: 'C:/x', status: 'running' }) as unknown as SlotState
const SLOTS = [slot('a1', 'ana'), slot('b1', 'bia')]
const ANA = { id: 'a1', name: 'ana' }
const GUGA = { id: 'user', name: 'Guga' }
const MAP: DeskMap = { desks: [{ id: 'd_obra', name: 'Obra', kind: 'queue', panes: [] }], drawer: [] }

function fakeDelivery() {
  const queue = new Map<string, { slot: string; body: string }>()
  let n = 0
  const receipt = (id: string, slotId: string): DeliveryReceipt => ({ id, slotId, state: 'queued', at: '' })
  const port: DeliveryPort = {
    async deliver(slotId, msg: DeliveryMessage) { const id = `r${++n}`; queue.set(id, { slot: slotId, body: msg.body }); return receipt(id, slotId) },
    pending: (slotId) => [...queue].filter(([, w]) => w.slot === slotId).map(([id]) => receipt(id, slotId)),
    cancel: (id) => queue.delete(id),
  }
  return { port, waiting: (slotId: string) => [...queue.values()].filter((w) => w.slot === slotId).map((w) => w.body) }
}

/** A real store in `home` (a restart is another `bench` on the same home) with a clock the test moves. */
async function bench(home?: string) {
  const dir = home ?? await mkdtemp(join(tmpdir(), 'tether-issues-pause-'))
  if (home === undefined) homes.push(dir)
  const clock = { at: Date.parse('2026-12-12T10:00:00.000Z') }
  let n = 0
  const delivery = fakeDelivery()
  const notifier = createNotifier(delivery.port, () => {})
  const store = openIssuesStore({ io: fsIo, home: dir, now: () => new Date(clock.at), random: () => (n++).toString(36).padStart(7, 'a') })
  const ctx: ops.IssuesCtx = {
    store, notifier, slots: { get: (id) => SLOTS.find((s) => s.slotId === id), list: () => SLOTS },
    channels: () => Promise.resolve({ nameOf: () => 'Guga' } as unknown as ops.ChannelsPort), desks: { map: () => MAP }, now: () => clock.at,
  }
  const open = async (title: string, over: Partial<Parameters<typeof ops.createIssue>[2]> = {}) => (await ops.createIssue(ctx, GUGA, { title, ...over })).summary
  const day = (d: number): void => { clock.at += d * 86_400_000 }
  return { ctx, home: dir, delivery, notifier, open, day, clock }
}

const verb = (name: string) => ISSUE_VERBS.find((v) => v.name === name)!
const listed = async (ctx: ops.IssuesCtx, q: object = {}) => ops.listIssues(ctx, ARGS.list.parse(q))
const numbers = (page: { issues: { number: number }[] }): number[] => page.issues.map((s) => s.number).sort((a, b) => a - b)

describe('suspend and hibernate: one issue', () => {
  test('the pause is on the record with who, when, why and when it may come back; the summary carries it and the activity has one entry', async () => {
    const { ctx, open } = await bench()
    const s = await open('Deploy')
    const r = await ops.pauseIssues(ctx, GUGA, 'suspended', { issue: s.number, reason: 'espera o cliente', back: { phrase: 'quando ele responder' } })
    assert.equal(r.took, 1)
    assert.equal(r.batch, undefined, 'one issue has no batch')
    const p = r.outcomes[0]!.summary.pause!
    assert.deepEqual([p.kind, p.reason, p.by, p.byName, p.back, p.canReturn], ['suspended', 'espera o cliente', 'user', 'Guga', { phrase: 'quando ele responder' }, false])
    assert.equal(r.outcomes[0]!.summary.rest, 'suspended')
    const log = (await ops.readActivity(ctx, { issue: s.number })).filter((e) => e.act === 'suspend')
    assert.equal(log.length, 1)
    assert.match(log[0]!.text, /suspendeu a issue: espera o cliente; volta quando/)
    assert.equal(log[0]!.forPerson, undefined, 'the person is not told of what she did herself')
  })

  test('hibernating a suspended issue replaces the pause; pausing again with the same words changes nothing', async () => {
    const { ctx, open } = await bench()
    const s = await open('Deploy')
    await ops.pauseIssues(ctx, GUGA, 'suspended', { issue: 1, reason: 'a' })
    const h = await ops.pauseIssues(ctx, GUGA, 'hibernated', { issue: 1, reason: 'b' })
    assert.deepEqual([h.outcomes[0]!.summary.pause!.kind, h.outcomes[0]!.summary.pause!.reason], ['hibernated', 'b'])
    assert.match(h.outcomes[0]!.entries[0]!.text, /estava suspensa/)
    const again = await ops.pauseIssues(ctx, GUGA, 'hibernated', { issue: 1, reason: 'b' })
    assert.equal(again.took, 0)
    assert.equal(again.skipped, 1)
    assert.equal((await ops.readActivity(ctx, { issue: s.number })).filter((e) => e.act === 'hibernate').length, 1)
  })

  test('the pause survives a restart, with its back and batch; closing the issue takes it off', async () => {
    const b = await bench()
    await b.open('Um', { tags: ['x'] })
    await b.open('Dois', { tags: ['x'] })
    const r = await ops.pauseIssues(b.ctx, GUGA, 'hibernated', { filter: { tag: 'x' }, reason: 'sem demanda', back: { date: '2026-12-20' } })
    await b.ctx.store.dispose()
    const again = await bench(b.home)
    const got = await again.ctx.store.get((await ops.resolveIssue(again.ctx, 1)).id)
    assert.deepEqual([got.issue.pause?.kind, got.issue.pause?.back, got.issue.pause?.batch], ['hibernated', { date: '2026-12-20' }, r.batch])
    const closed = await ops.close(again.ctx, GUGA, { issue: 1 })
    assert.equal(closed.summary.pause, undefined)
    await assert.rejects(ops.resumeIssues(again.ctx, GUGA, { issue: 1 }), code('bad-state', /fechada.*reopen/))
    await again.ctx.store.dispose()
  })

  test('a suspended issue is still suspended after a restart on the same home, and resumes', async () => {
    const b = await bench()
    await b.open('Em pausa')
    await ops.pauseIssues(b.ctx, GUGA, 'suspended', { issue: 1, reason: 'espera o contrato' })
    await b.ctx.store.dispose()
    const again = await bench(b.home)
    const got = await again.ctx.store.get((await ops.resolveIssue(again.ctx, 1)).id)
    assert.deepEqual([got.issue.pause?.kind, got.issue.pause?.reason], ['suspended', 'espera o contrato'], 'still suspended after the restart')
    const back = await ops.resumeIssues(again.ctx, GUGA, { issue: 1 })
    assert.equal(back.took, 1, 'it resumes')
    assert.equal((await again.ctx.store.get((await ops.resolveIssue(again.ctx, 1)).id)).issue.pause, undefined, 'no pause after the resume')
    await again.ctx.store.dispose()
  })

  test('a closed issue is not paused, and a bad date says how to write it', async () => {
    const { ctx, open } = await bench()
    await open('Um'); await open('Dois')
    await ops.close(ctx, GUGA, { issue: 1 })
    await assert.rejects(ops.pauseIssues(ctx, GUGA, 'suspended', { issue: 1 }), code('bad-state', /fechada.*reopen/))
    await assert.rejects(ops.pauseIssues(ctx, GUGA, 'suspended', { issue: 2, back: { date: 'amanhã' } }), code('bad-arg', /back\.date.*2026-12-20/))
    await assert.rejects(ops.pauseIssues(ctx, GUGA, 'suspended', { issue: 2, back: { issue: 2 } }), code('bad-arg', /ela mesma/))
    await assert.rejects(ops.pauseIssues(ctx, GUGA, 'suspended', { issue: 2, back: { issue: 99 } }), code('no-issue'))
  })
})

describe('a filter: how many it took, one batch', () => {
  test('all it matches are paused under one new batch, the others stay, and the answer says how many', async () => {
    const { ctx, open } = await bench()
    await open('Um', { tags: ['loja'] }); await open('Dois', { tags: ['loja'] }); await open('Três', { tags: ['outra'] })
    const r = await ops.pauseIssues(ctx, GUGA, 'suspended', { filter: { tag: 'loja' }, reason: 'pausa da loja' })
    assert.equal(r.took, 2)
    assert.match(r.batch!, /^b_[0-9a-f]{8}$/)
    const all = await listed(ctx)
    assert.deepEqual(all.issues.filter((s) => s.pause).map((s) => [s.number, s.pause!.batch]).sort(), [[1, r.batch], [2, r.batch]])
    assert.deepEqual(numbers(await listed(ctx, { batch: r.batch })), [1, 2])
    const text = (await verb('suspend').run(ctx, GUGA, { filter: { tag: 'outra' }, reason: 'x' })).text
    assert.match(text, /^1 issue suspensas no lote b_[0-9a-f]{8}: issue#3\./)
    assert.match(text, /issues_resume/)
  })

  test('a filter without criteria, or an issue together with a filter, or nothing at all, is refused and writes nothing', async () => {
    const { ctx, open } = await bench()
    await open('Um')
    await assert.rejects(ops.pauseIssues(ctx, GUGA, 'suspended', { filter: {} }), code('bad-filter', /vazio.*todas as issues/))
    await assert.rejects(ops.pauseIssues(ctx, GUGA, 'suspended', { issue: 1, filter: { tag: 'x' } }), code('bad-filter', /só um deles/))
    await assert.rejects(ops.pauseIssues(ctx, GUGA, 'suspended', {}), code('bad-filter'))
    assert.equal((await listed(ctx)).issues.filter((s) => s.pause).length, 0)
  })

  test('what already is suspended is left as it is by a suspend of a filter, with its own reason and batch', async () => {
    const { ctx, open } = await bench()
    await open('Um', { tags: ['t'] }); await open('Dois', { tags: ['t'] })
    await ops.pauseIssues(ctx, GUGA, 'suspended', { issue: 1, reason: 'o meu motivo' })
    const r = await ops.pauseIssues(ctx, GUGA, 'suspended', { filter: { tag: 't' }, reason: 'geral' })
    assert.deepEqual([r.took, r.skipped], [1, 1])
    const one = (await listed(ctx)).issues.find((s) => s.number === 1)!
    assert.deepEqual([one.pause!.reason, one.pause!.batch], ['o meu motivo', undefined])
  })

  test('resume by batch brings back only what is still paused in it: one paused again for another reason keeps that pause', async () => {
    const { ctx, open } = await bench()
    for (const t of ['A', 'B', 'C']) await open(t, { tags: ['lote'] })
    const r = await ops.pauseIssues(ctx, GUGA, 'suspended', { filter: { tag: 'lote' }, reason: 'tudo parado' })
    await ops.pauseIssues(ctx, GUGA, 'hibernated', { issue: 3, reason: 'outro motivo' })
    const back = await ops.resumeIssues(ctx, GUGA, { batch: r.batch })
    assert.equal(back.took, 2)
    const now = (await listed(ctx, { pause: 'any' })).issues
    assert.deepEqual(now.map((s) => [s.number, s.pause?.kind, s.pause?.reason]), [[3, 'hibernated', 'outro motivo']])
    assert.deepEqual((await ops.readActivity(ctx, { issue: 1 })).filter((e) => e.act === 'resume').length, 1)
  })

  test('resume by filter, and by one issue; a not paused or closed issue is refused with the next step', async () => {
    const { ctx, open } = await bench()
    await open('A', { tags: ['f'] }); await open('B', { tags: ['f'] }); await open('C')
    await ops.pauseIssues(ctx, GUGA, 'hibernated', { filter: { tag: 'f' }, reason: 'x' })
    assert.equal((await ops.resumeIssues(ctx, GUGA, { filter: { tag: 'f' } })).took, 2, 'a filter sees hibernated ones too when resuming')
    await assert.rejects(ops.resumeIssues(ctx, GUGA, { issue: 3 }), code('not-paused', /não está pausada.*pause/))
    await ops.pauseIssues(ctx, GUGA, 'suspended', { issue: 1 })
    assert.equal((await ops.resumeIssues(ctx, GUGA, { issue: 1, note: 'voltou' })).outcomes[0]!.summary.pause, undefined)
    await ops.close(ctx, GUGA, { issue: 2 })
    await assert.rejects(ops.resumeIssues(ctx, GUGA, { issue: 2 }), code('bad-state', /fechada.*reopen/))
  })
})

describe('who gives a reason, and who is told', () => {
  test('an agent that gives no reason is refused, for one issue and for a filter, and nothing is written', async () => {
    const { ctx, open } = await bench()
    await open('Um', { owner: 'ana', tags: ['t'] })
    await assert.rejects(ops.pauseIssues(ctx, ANA, 'suspended', { issue: 1 }), code('no-reason', /agente.*reason/))
    await assert.rejects(ops.pauseIssues(ctx, ANA, 'hibernated', { filter: { tag: 't' }, reason: '  ' }), code('no-reason'))
    assert.equal((await listed(ctx)).issues.filter((s) => s.pause).length, 0)
    const ok = await ops.pauseIssues(ctx, ANA, 'suspended', { issue: 1, reason: 'travado na revisão' })
    assert.equal(ok.took, 1)
  })

  test('when an agent pauses, the entry is marked for the person; when she pauses, it is not', async () => {
    const { ctx, open } = await bench()
    await open('Um', { owner: 'ana' })
    await ops.pauseIssues(ctx, ANA, 'suspended', { issue: 1, reason: 'sem acesso ao servidor' })
    await ops.resumeIssues(ctx, GUGA, { issue: 1 })
    await ops.pauseIssues(ctx, GUGA, 'hibernated', { issue: 1 })
    const log = (await ops.readActivity(ctx, { issue: 1 })).filter((e) => e.act === 'suspend' || e.act === 'hibernate')
    assert.deepEqual(log.map((e) => [e.act, e.forPerson]), [['hibernate', undefined], ['suspend', true]])
  })

  test('the owner agent is told, never stopped, and the lines of a batch go together; whoever acted is not told', async () => {
    const { ctx, open, delivery, notifier } = await bench()
    await open('Um', { owner: 'ana', tags: ['t'] }); await open('Dois', { owner: 'ana', tags: ['t'] })
    await ops.pauseIssues(ctx, GUGA, 'suspended', { filter: { tag: 't' }, reason: 'congelado pelo Guga' })
    await notifier.settled()
    const told = delivery.waiting('a1')
    assert.equal(told.length, 1, 'coalesced: one notice')
    assert.match(told[0]!, /issue#1 .*Guga suspendeu a issue: congelado pelo Guga/)
    assert.match(told[0]!, /issue#2 /)
    await ops.resumeIssues(ctx, GUGA, { filter: { tag: 't' } })
    await notifier.settled()
    assert.match(delivery.waiting('a1')[0]!, /retomou a issue \(estava suspensa\)/)
    await ops.pauseIssues(ctx, ANA, 'hibernated', { issue: 1, reason: 'eu mesma' })
    await notifier.settled()
    assert.equal(delivery.waiting('a1').join('\n').includes('eu mesma'), false, 'the agent that paused is not told of its own act')
  })
})

describe('what is in sight', () => {
  test('hibernated leaves the default list and counts; a filter brings it back; suspended stays, marked', async () => {
    const { ctx, open } = await bench()
    await open('Normal'); await open('Suspensa'); await open('Hibernada')
    await ops.pauseIssues(ctx, GUGA, 'suspended', { issue: 2, reason: 'a' })
    await ops.pauseIssues(ctx, GUGA, 'hibernated', { issue: 3, reason: 'b' })
    const def = await listed(ctx)
    assert.deepEqual([numbers(def), def.total, def.hibernated], [[1, 2], 2, 1])
    assert.equal(def.counts.planning, 2, 'the counts of the stages hold the suspended one and not the hibernated')
    assert.equal(def.issues.find((s) => s.number === 2)!.pause!.kind, 'suspended')
    assert.deepEqual(numbers(await listed(ctx, { pause: 'hibernated' })), [3])
    assert.deepEqual(numbers(await listed(ctx, { pause: 'suspended' })), [2])
    assert.deepEqual(numbers(await listed(ctx, { pause: 'any' })), [2, 3])
    const text = (await verb('list').run(ctx, GUGA, {})).text
    assert.match(text, /2 issues/)
    assert.match(text, /1 hibernada\(s\) fora desta lista/)
    assert.match(text, /issue#2 .*suspensa/)
  })

  test('a text search does not bring a hibernated issue either, and the pause filters name no closed issue', async () => {
    const { ctx, open } = await bench()
    await open('Achar isto'); await open('Achar aquilo')
    await ops.pauseIssues(ctx, GUGA, 'hibernated', { issue: 2 })
    assert.deepEqual(numbers(await listed(ctx, { text: 'achar' })), [1])
    assert.deepEqual(numbers(await listed(ctx, { text: 'achar', pause: 'hibernated' })), [2])
  })
})

describe('may come back: computed when read, never by a timer', () => {
  test('by a closed issue it waits for, by a date that passed; a phrase never computes', async () => {
    const { ctx, open, day } = await bench()
    await open('Espera'); await open('Outra'); await open('Datada'); await open('Futura'); await open('Frase')
    await ops.pauseIssues(ctx, GUGA, 'suspended', { issue: 1, back: { issue: 2 } })
    await ops.pauseIssues(ctx, GUGA, 'hibernated', { issue: 3, back: { date: '2026-12-14' } })
    await ops.pauseIssues(ctx, GUGA, 'suspended', { issue: 4, back: { date: '2026-12-30' } })
    await ops.pauseIssues(ctx, GUGA, 'suspended', { issue: 5, back: { phrase: 'quando o Guga voltar de viagem' } })
    const can = async (): Promise<number[]> => numbers(await listed(ctx, { canReturn: true }))
    assert.deepEqual(await can(), [], 'nothing yet')
    await ops.close(ctx, GUGA, { issue: 2 })
    assert.deepEqual(await can(), [1], 'the issue it waits for closed')
    day(3)
    assert.deepEqual(await can(), [1, 3], 'the date passed: the hibernated one is in too, by the filter')
    day(30)
    assert.deepEqual(await can(), [1, 3, 4])
    assert.equal((await listed(ctx, { pause: 'any' })).issues.find((s) => s.number === 5)!.pause!.canReturn, false)
    assert.deepEqual(numbers(await listed(ctx, { canReturn: false })), [5])
    assert.equal((await ops.readDocument(ctx, 1)).summary.pause!.canReturn, true, 'read says it too')
    assert.equal((await listed(ctx, { pause: 'any' })).issues.every((s) => s.pause), true, 'nothing resumed by itself')
  })
})

describe('the read says the pause and the desk by its name', () => {
  test('"suspensa por X há N dias: motivo; volta quando …; pode voltar" and the desk\'s name instead of its id', async () => {
    const { ctx, open, day } = await bench()
    await open('Deploy', { desk: 'd_obra' }); await open('Base')
    await ops.pauseIssues(ctx, ANA, 'suspended', { issue: 1, reason: 'sem acesso ao servidor', back: { issue: 2, phrase: 'ou antes' } })
    day(3)
    let text = (await verb('read').run(ctx, GUGA, { issue: 1 })).text
    assert.match(text, /mesa: Obra/)
    assert.doesNotMatch(text, /d_obra/)
    assert.match(text, /Pausa: suspensa por ana há 3 dias: sem acesso ao servidor; volta quando issue#2 fechar; ou antes\n/)
    assert.doesNotMatch(text, /pode voltar/)
    await ops.close(ctx, GUGA, { issue: 2 })
    text = (await verb('read').run(ctx, GUGA, { issue: 1, all: true })).text
    assert.match(text, /Pausa: suspensa por ana há 3 dias: .*; pode voltar/)
    assert.match(text, /suspensa/)
  })

  test('a desk the map does not know is shown by the id it had', async () => {
    const { ctx, open } = await bench()
    await open('Velha', { desk: 'd_obra' })
    ctx.desks = { map: () => ({ desks: [], drawer: [] }) }
    assert.match((await verb('read').run(ctx, GUGA, { issue: 1 })).text, /mesa: d_obra/)
  })
})
