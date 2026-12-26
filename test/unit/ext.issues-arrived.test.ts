// What another machine did, told here (synced/news.ts, daemon/arrived.ts): to who owns the issue on this machine, once for each fact,
// also over a restart, never on the machine that did it, and nothing of what was there before this machine first saw the issue.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { tellArrived } from '../../extensions/issues/daemon/arrived.ts'
import { createNotifier } from '../../extensions/issues/daemon/notify.ts'
import { bring, place, slot, type Place } from './issues-two-rig.ts'

const ANA = { id: 'a1', name: 'ana' }
const ZECA = { id: 'z1', name: 'zeca' }
const GUGA = { id: 'user', name: 'Guga' }

const told = { store: (p: Place) => ({ tell: (facts: Parameters<ReturnType<typeof tellArrived>>[0]) => tellArrived(p.arrival)(facts) }) }
const pair = (): { a: Place; b: Place } => ({
  a: place('machine-a', { slots: [slot('a1', 'ana'), slot('a2', 'eva')], ...told }),
  b: place('machine-b', { slots: [slot('z1', 'zeca')], hour: 12, seed: 500, last: 100, ...told }),
})
const open = async (p: Place): Promise<void> => { await p.opened.s.ready; await p.opened.s.flush() }
const bodies = (p: Place): string[] => p.sent.map((s) => `${s.slot} ${s.msg.body}`)
const clear = (...ps: Place[]): void => { for (const p of ps) p.sent.length = 0 }

/** Ana's issue of A, with a question to the person and a deliverable waiting for her, known on B. */
async function known() {
  const { a, b } = pair()
  await open(a); await open(b)
  const { summary: { id } } = await ops.createIssue(a.ctx, ANA, { title: 'Viaja', plan: 'um\ndois' })
  const q = (await ops.ask(a.ctx, ANA, { issue: id, question: 'Qual cor?' })).items[0]!.id
  await bring(b, a)
  await b.settled()
  assert.deepEqual(bodies(b), [], 'its first sight tells nothing')
  clear(a, b)
  return { a, b, id, q }
}

describe('what arrived from another machine', () => {
  test('the answer and the comment to the owner: one notice, once, only where the owner is', async () => {
    const { a, b, id, q } = await known()
    await ops.resolve(b.ctx, GUGA, { issue: id, item: q, answer: 'azul' })
    await ops.setProperties(b.ctx, GUGA, { issue: id, description: 'outra' })
    await b.settled()
    assert.deepEqual(bodies(b), [])
    const paths = await a.m.arrive(b.m)
    await Promise.all([a.opened.s.arrived(paths), a.opened.s.arrived(paths), a.opened.s.arrived()])
    assert.equal(a.sent.length, 1, JSON.stringify(bodies(a)))
    assert.match(bodies(a)[0]!, /^a1 .*Guga.*azul.*\n.*Guga/s)
    assert.equal(a.sent[0]!.msg.about?.id, id)
    await a.restart(); await open(a)
    await a.opened.s.arrived(paths)
    assert.equal(a.sent.length, 1, 'nor after a restart')
    await bring(b, a); await b.opened.s.flush()
    assert.deepEqual(bodies(b), [], 'what B did comes back to it as nothing')
  })

  test('both orders: what each did is heard by the other', async () => {
    const { a, b, id, q } = await known()
    const { summary: { id: hers } } = await ops.createIssue(b.ctx, ZECA, { title: 'Da B', plan: 'um' })
    await bring(a, b); await a.opened.s.flush()
    clear(a, b)
    await ops.setProperties(a.ctx, GUGA, { issue: hers, description: 'de A' })
    await ops.resolve(b.ctx, GUGA, { issue: id, item: q, answer: 'azul' })
    await bring(b, a); await bring(a, b)
    await a.opened.s.flush(); await b.opened.s.flush()
    assert.deepEqual([bodies(a).length, bodies(b).length], [1, 1])
    assert.match(bodies(a)[0]!, /^a1 .*azul/)
    assert.match(bodies(b)[0]!, /^z1 .*Da B/)
  })

  test('a restart between the arrival and the notice: told at the start', async () => {
    const { a, b, id, q } = await known()
    await ops.resolve(b.ctx, GUGA, { issue: id, item: q, answer: 'azul' })
    await a.opened.s.dispose()
    await a.m.arrive(b.m)
    a.m.restart()
    await a.restart(); await open(a)
    assert.equal(a.sent.length, 1)
    await a.restart(); await open(a)
    assert.equal(a.sent.length, 1)
  })

  test('a notice the delivery refused goes with the next one; with a restart in between it is told again, once', async () => {
    const { a, b, id, q } = await known()
    await ops.resolve(b.ctx, GUGA, { issue: id, item: q, answer: 'azul' })
    a.shut = true
    await bring(a, b); await a.opened.s.flush()
    assert.equal(a.sent.length, 0)
    a.shut = false
    await a.restart(); await open(a)
    assert.equal(a.sent.length, 1)
    await ops.setProperties(b.ctx, GUGA, { issue: id, description: 'y' })
    a.shut = true
    await bring(a, b)
    a.shut = false
    await ops.setProperties(a.ctx, GUGA, { issue: id, description: 'z' })
    await a.settled()
    assert.equal(a.sent.length, 2)
    assert.equal(a.sent[1]!.msg.body.split('\n').length, 2, 'the owed line and the new one')
    await a.restart(); await open(a)
    assert.equal(a.sent.length, 2)
  })

  test('many facts of many issues in one arrival: one notice for each agent', async () => {
    const { a, b } = pair()
    await open(a); await open(b)
    const ids: string[] = []
    for (let i = 0; i < 3; i++) ids.push((await ops.createIssue(a.ctx, i === 2 ? { id: 'a2', name: 'eva' } : ANA, { title: `T${i}` })).summary.id)
    await bring(b, a); clear(a, b)
    for (const id of ids) await ops.setProperties(b.ctx, GUGA, { issue: id, description: 'nova' })
    await bring(a, b); await a.opened.s.flush()
    assert.deepEqual(a.sent.map((s) => [s.slot, s.msg.body.split('\n').length, s.msg.about === undefined]).sort(), [['a1', 2, true], ['a2', 1, false]])
  })

  test('a first sync of many tells nothing, whether the store was open or starts after it; what comes next is told', async () => {
    for (const late of [false, true]) {
      const { a, b } = pair()
      await open(b)
      const ids: string[] = []
      for (let i = 0; i < 40; i++) {
        const { summary: { id } } = await ops.createIssue(b.ctx, ZECA, { title: `T${i}`, plan: 'um' })
        await ops.setProperties(b.ctx, GUGA, { issue: id, description: 'd' })
        ids.push(id)
      }
      if (late) { await a.opened.s.dispose(); await a.m.arrive(b.m); await a.restart() } else { await open(a); await bring(a, b) }
      await open(a)
      assert.deepEqual(bodies(a), [])
      await ops.setProperties(a.ctx, GUGA, { issue: ids[0]!, owner: 'a1' })
      await a.settled(); clear(a)
      await ops.setProperties(b.ctx, GUGA, { issue: ids[0]!, description: 'depois' })
      // A changed who is who and B did not know it yet: they are two parts.
      await bring(a, b); await a.opened.s.flush()
      assert.equal(a.sent.length, 1)
      assert.match(bodies(a)[0]!, /^a1 .*T0/)
    }
  })

  test('avisos.json lost or broken: what is there counts as told', async () => {
    const { a, b, id, q } = await known()
    await ops.resolve(b.ctx, GUGA, { issue: id, item: q, answer: 'azul' })
    await bring(a, b); await a.opened.s.flush(); clear(a)
    const file = join(a.m.home, 'issues-local', 'avisos.json')
    assert.match(await readFile(file, 'utf8'), /machine-b/)
    await writeFile(file, '{')
    await a.restart(); await open(a)
    assert.deepEqual(bodies(a), [])
  })

  test('an agent of another machine with the id of the owner here is another agent', async () => {
    const { a, b, id } = await known()
    b.slots.push(slot('a1', 'outra'))
    await ops.setProperties(b.ctx, { id: 'a1', name: 'outra' }, { issue: id, description: 'por outra' })
    await bring(a, b); await a.opened.s.flush()
    assert.equal(a.sent.length, 1)
  })

  test('taken on another machine: it is not told to anybody here that it is theirs', async () => {
    const { a, b, id } = await known()
    await ops.setProperties(b.ctx, GUGA, { issue: id, owner: 'z1' })
    await b.settled(); assert.equal(b.sent.length, 1)
    await bring(a, b); await a.opened.s.flush()
    assert.deepEqual(bodies(a), [])
  })

  test('closed on another machine: the owner here reads what is left to clean, and a milestone that ended there asks its things back', async () => {
    const { a, b, id } = await known()
    const { doc } = await a.opened.s.get(id)
    await ops.useOnMachine(a.ctx, ANA, { issue: id, add: { what: 'servidor', kind: 'processo', where: 'pid 7', undo: 'parar', until: doc.plan[0]!.id } })
    await bring(b, a); clear(a)
    await ops.changeItems(b.ctx, ZECA, { issue: id, ids: [doc.plan[0]!.id], state: 'done' })
    await bring(a, b); await a.opened.s.flush()
    assert.equal(a.sent.length, 1, JSON.stringify(bodies(a)))
    assert.match(bodies(a)[0]!, /o marco p1 .*terminou.*servidor/)
    clear(a)
    await ops.close(b.ctx, GUGA, { issue: id })
    await bring(a, b); await a.opened.s.flush()
    assert.equal(a.sent.length, 1)
    assert.match(bodies(a)[0]!, /fechada em outra máquina, e nesta segue em uso.*servidor/)
  })

  test('the answer that holds a step wakes the owner, where the owner is', async () => {
    const { a, b, id, q } = await known()
    const { doc } = await a.opened.s.get(id)
    await ops.changeItems(a.ctx, ANA, { issue: id, ids: [doc.plan[0]!.id], state: 'blocked', hold: { reason: 'espero a cor', wait: { question: q }, review: '2026-12-13T12:00:00Z' } } as never)
    await bring(b, a)
    await ops.resolve(b.ctx, GUGA, { issue: id, item: q, answer: 'azul' })
    await bring(a, b); await a.opened.s.flush()
    assert.deepEqual([a.woken, b.woken], [['a1'], []])
  })

  test('the clock follows an issue on one machine: the owner\'s, or with no agent as owner the one it was born on', async () => {
    const { a, b, id } = await known()
    const { doc } = await a.opened.s.get(id)
    await ops.changeItems(a.ctx, ANA, { issue: id, ids: [doc.plan[0]!.id], state: 'blocked', hold: { reason: 'chuva', plan: 'esperar passar', wait: { resource: 'internet' }, review: '2026-12-13T12:00:00Z' } } as never)
    await bring(b, a)
    const on = (): boolean[] => [a, b].map((p) => p.opened.s.watches().some((w) => w.summary.id === id))
    assert.deepEqual(on(), [true, false])
    await ops.setProperties(b.ctx, GUGA, { issue: id, owner: 'z1' }); await bring(a, b)
    assert.deepEqual(on(), [false, true])
    await ops.setProperties(b.ctx, GUGA, { issue: id, owner: '' }); await bring(a, b)
    assert.deepEqual(on(), [true, false])
  })
})

test('the log of a notice that failed names the issue by its number and id, or by its id alone while it has no number', async () => {
  const logs: string[] = []
  const n = createNotifier({ deliver: async () => { throw new Error('caiu') }, pending: () => [], cancel: () => false }, (m) => logs.push(m))
  await n.say('a1', ['x'], { id: 'i_abc1234', number: 7 })
  await n.say('a2', ['x'], { id: 'i_abc1234', number: 0 })
  assert.match(logs[0]!, /o aviso da #7 \(i_abc1234\) ao painel a1 falhou/)
  assert.match(logs[1]!, /o aviso da issue i_abc1234 \(sem número ainda\) ao painel a2/)
  assert.equal(n.owes('a1'), true)
})
