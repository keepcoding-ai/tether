// An act that writes several parts, cut at each of its writes (extensions/issues/daemon/synced/store.ts): by a disk that fails, and
// by what another machine wrote arriving in that instant. Whatever the point, the store says what was done, a store opened again
// reads an issue that makes sense, and the same act asked again finishes. Every write of every act is a point: they are counted
// first, on a copy of the act that nothing disturbs.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { addDeliverables, applyItem, askQuestion, deliver, passCheck } from '../../extensions/issues/item-rules.ts'
import { endHolds } from '../../extensions/issues/hold-rules.ts'
import { applyOutline } from '../../extensions/issues/outline-rules.ts'
import { closeIssue, setIssue, takeBackToPlanning } from '../../extensions/issues/rules.ts'
import { ItemsDoc } from '../../extensions/issues/schema.ts'
import { applyUsed } from '../../extensions/issues/used-rules.ts'
import { setRules } from '../../extensions/issues/workflow-rules.ts'
import type { SyncedIssuesStore } from '../../extensions/issues/daemon/synced/store.ts'
import { ANA, BIA, create, GUGA, openOn, type Opened } from './issues-store-kits.ts'
import { memoryMachine } from './synced-memory.ts'

type S = SyncedIssuesStore
interface Case {
  name: string
  /** Leaves an issue ready for the act. */
  before(s: S): Promise<string>
  run(s: S, id: string): Promise<unknown>
  /** Whether what the act was for is there. */
  done(s: S, id: string): Promise<boolean>
}

const PLAN = 'A\n  a1\n  a2\nB\n  b1'
const planned = async (s: S): Promise<string> => (await create(s, 'corte', { plan: PLAN, deliverables: [{ text: 'a tela', passlist: ['abre'] }], description: 'antes' })).issue.id
const plan = async (s: S, id: string) => (await s.get(id)).doc.plan
const step = async (s: S, id: string, p: string) => (await plan(s, id)).find((x) => x.id === p)

const CASES: Case[] = [
  {
    name: 'a block written over one that was taken out',
    before: async (s) => { const id = await planned(s); for (const t of ['antigo', '']) await s.setBlock(id, ANA, 'p2', t); return id },
    run: (s, id) => s.setBlock(id, ANA, 'p2', 'novo'),
    done: async (s, id) => (await s.readBlock(id, 'p2')) === 'novo',
  },
  {
    name: 'several steps in one outline', before: planned,
    run: (s, id) => s.actOnItems(id, ANA, (doc, stamp) => applyOutline(doc, { outline: 'C\n  c1\nD' }, stamp)),
    done: async (s, id) => (await plan(s, id)).filter((p) => ['C', 'c1', 'D'].includes(p.text)).length >= 3,
  },
  {
    name: 'a milestone taken out with its steps', before: planned,
    run: async (s, id) => {
      const ids = (await plan(s, id)).map((p) => p.id).filter((p) => ['p1', 'p2', 'p3'].includes(p)).reverse()
      if (ids.length > 0) await s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, { ids, remove: true }, stamp))
    },
    done: async (s, id) => (await plan(s, id)).every((p) => !['p1', 'p2', 'p3'].includes(p.id)),
  },
  {
    name: 'the first step under way, which dates the start', before: planned,
    run: (s, id) => s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, { ids: ['p2', 'p5'], state: 'doing' }, stamp)),
    done: async (s, id) => (await step(s, id, 'p2'))?.state === 'doing' && (await step(s, id, 'p5'))?.state === 'doing',
  },
  {
    name: 'a question that holds a step', before: planned,
    run: async (s, id) => { if ((await step(s, id, 'p2'))?.state !== 'blocked') await s.actOnItems(id, ANA, (doc, stamp) => askQuestion(doc, { question: 'qual?', holds: 'p2' }, stamp, id)) },
    done: async (s, id) => (await step(s, id, 'p2'))?.hold?.wait.question !== undefined,
  },
  {
    name: 'back to planning, with what held the plan', before: async (s) => {
      const id = await planned(s)
      await s.actOnItems(id, ANA, (doc, stamp) => askQuestion(doc, { question: 'qual?', holds: 'p2' }, stamp, id))
      return id
    },
    // Back already, with a step that the other machine left impeded: what is missing is the step.
    run: async (s, id) => ((await s.get(id)).issue.started === false
      ? s.actOnItems(id, GUGA, (doc, stamp) => endHolds(doc, stamp))
      : s.actOnIssue(id, GUGA, ({ issue, doc }, stamp) => ({ ...takeBackToPlanning(issue, doc, stamp), items: endHolds(doc, stamp) }))),
    done: async (s, id) => { const { issue, doc } = await s.get(id); return issue.started === false && doc.plan.every((p) => p.hold === undefined) },
  },
  {
    name: 'title, tags, owner, description and closed at once', before: planned,
    run: (s, id) => s.actOnIssue(id, GUGA, ({ issue }, stamp) => {
      const set = setIssue(issue, { title: 'Outro', tags: ['x'], owner: BIA, description: true }, stamp)
      return issue.closedAt ? { ...set, description: 'depois' } : { ...closeIssue(set.issue, undefined, stamp), description: 'depois' }
    }),
    done: async (s, id) => { const { issue, description } = await s.get(id); return issue.title === 'Outro' && issue.tags[0] === 'x' && issue.owner === 'b1' && issue.closedAt !== undefined && description === 'depois' },
  },
  {
    name: 'the block of a step', before: planned,
    run: (s, id) => s.setBlock(id, ANA, 'p2', '# corpo'),
    done: async (s, id) => (await s.readBlock(id, 'p2')) === '# corpo' && (await step(s, id, 'p2'))?.block === true,
  },
  {
    name: 'the block of a step taken out', before: async (s) => { const id = await planned(s); await s.setBlock(id, ANA, 'p2', '# corpo'); return id },
    run: (s, id) => s.setBlock(id, ANA, 'p2', ''),
    done: async (s, id) => (await s.readBlock(id, 'p2')) === undefined && (await step(s, id, 'p2'))?.block === undefined,
  },
  {
    name: 'a file attached', before: planned,
    run: async (s, id) => { if ((await s.attachments(id)).length === 0) await s.attach(id, ANA, { name: 'r.pdf', bytes: Buffer.from('abc'), mark: 'pronto' }) },
    done: async (s, id) => (await s.attachments(id)).some((a) => a.name === 'r.pdf' && a.mark === 'pronto'),
  },
  {
    name: 'an attachment that a deliverable points to, taken out', before: async (s) => {
      const id = await planned(s)
      await s.attach(id, ANA, { name: 'r.pdf', bytes: Buffer.from('abc') })
      await s.actOnItems(id, ANA, (doc, stamp) => passCheck(doc, { check: doc.deliverables[0]!.passlist[0]!.id }, stamp))
      await s.actOnItems(id, ANA, (doc, stamp, _i, _d, file) => deliver(doc, { item: doc.deliverables[0]!.id, ...(file ? { file } : {}) }, stamp), 'r.pdf')
      return id
    },
    run: async (s, id) => { if ((await s.attachments(id)).length > 0) await s.detach(id, ANA, 'r.pdf') },
    done: async (s, id) => (await s.attachments(id)).length === 0 && (await s.get(id)).doc.deliverables.every((d) => d.file === undefined),
  },
  {
    name: 'a workflow, deliverables and what the issue uses', before: planned,
    run: (s, id) => s.actOnItems(id, ANA, (doc, stamp, issue) => {
      const ruled = setRules(doc, ['medir', 'cortar'], stamp, { said: 'pôs o workflow' })
      const more = ruled.doc.deliverables.length > 1 ? ruled : addDeliverables(ruled.doc, [{ text: 'o texto' }], stamp)
      const used = more.doc.used.length > 0 ? { ...more } : applyUsed(more.doc, { add: { what: 'porta 4010', kind: 'process', where: 'localhost:4010', undo: 'pare', until: 'p1' } }, stamp, issue)
      return { doc: { ...used.doc, rev: doc.rev + 1 }, changed: [...ruled.changed, ...more.changed, ...used.changed], removed: [], entries: [...ruled.entries, ...used.entries] }
    }),
    done: async (s, id) => { const { doc } = await s.get(id); return doc.workflow.length === 2 && doc.deliverables.length >= 2 && doc.used[0]?.where === 'localhost:4010' },
  },
]

/** An issue that makes sense: read whole, no part of it with a problem, and nothing in it points to what is not there. */
async function sound(s: S, id: string, label: string): Promise<void> {
  const { doc, issue } = await s.get(id)
  ItemsDoc.parse(doc)
  assert.deepEqual(s.problems().filter((p) => p.id === id), [], label)
  const ids = new Set([...doc.plan, ...doc.questions].map((i) => i.id))
  for (const p of doc.plan) {
    assert.ok(p.parent === undefined || ids.has(p.parent), `${label}: ${p.id} hangs from ${p.parent}, which is not there`)
    assert.ok(p.hold?.wait.question === undefined || ids.has(p.hold.wait.question), `${label}: ${p.id} waits for a question that is not there`)
    if (p.block) assert.notEqual(await s.readBlock(id, p.id), undefined, `${label}: the block ${p.id} says it has`)
  }
  const names = new Set((await s.attachments(id)).map((a) => a.name))
  for (const d of doc.deliverables) assert.ok(d.file === undefined || names.has(d.file), `${label}: ${d.id} points to ${d.file}`)
  for (const name of names) await s.attachmentPath(id, name)
  for (const u of doc.used) assert.notEqual(u.where, '', `${label}: where ${u.id} is`)
  assert.equal(issue.id, id)
}

const LINE = /^atividade\//
/** The writes of the act, one name for each, and whether it is only the activity. */
async function pointsOf(o: Opened<S>, c: Case): Promise<string[]> {
  const id = await c.before(o.s)
  o.writes.length = 0
  await c.run(o.s, id)
  assert.equal(await c.done(o.s, id), true, `${c.name}: done, undisturbed`)
  return [...o.writes]
}

describe('a disk that fails at one write of an act', () => {
  for (const c of CASES) test(c.name, async () => {
    const m = memoryMachine('machine-a')
    const numbers = { last: 0 }
    const a = openOn(m, numbers)
    const points = await pointsOf(a, c)
    assert.ok(points.length > 1)
    const ids: string[] = []
    for (const [i, path] of points.entries()) {
      const label = `write ${i + 1} of ${points.length}, ${path}`
      const id = await c.before(a.s)
      ids.push(id)
      const { rev } = (await a.s.get(id)).doc
      a.events.length = 0
      m.failWrite(i + 1)
      const failed = await c.run(a.s, id).then(() => undefined, (e: Error) => e)
      if (LINE.test(path)) assert.equal(failed, undefined, `${label}: the act is done all the same`)
      else {
        assert.match(failed!.message, i > 0 && !points[i - 1]!.startsWith('anexos/') ? /^só parte foi feita: ficou gravado .+, e não ficou gravado .+injected failure.+Repita o pedido$/ : /^injected failure/, label)
        assert.equal(a.events.length, i > 0 && !points[i - 1]!.startsWith('anexos/') ? 1 : 0, `${label}: told only when something changed`)
      }
      await sound(a.s, id, label)
      assert.ok((await a.s.get(id)).doc.rev >= rev, `${label}: rev never goes back`)
    }
    const known = await Promise.all(ids.map((id) => a.s.get(id)))
    const b = openOn(m, numbers, { hour: 14, seed: 500 })
    for (const [i, id] of ids.entries()) {
      const label = `opened again after write ${i + 1}, ${points[i]}`
      await sound(b.s, id, label)
      assert.deepEqual(await b.s.get(id), known[i], label)
      await c.run(b.s, id)
      assert.equal(await c.done(b.s, id), true, `${label}: asked again, it finishes`)
      await sound(b.s, id, label)
    }
  })

  test('a birth cut anywhere is nobody\'s issue: not listed, not found, and the next one is whole', async () => {
    const m = memoryMachine('machine-a')
    const numbers = { last: 0 }
    const a = openOn(m, numbers)
    const born = () => create(a.s, 'nasce', { plan: 'um\ndois', description: 'corpo', tags: ['x'] })
    const whole = (await born()).issue.id
    const points = [...a.writes]
    assert.equal(points.at(-1), 'registro.json')
    a.events.length = 0
    for (let i = 1; i <= points.length; i++) {
      m.failWrite(i)
      await assert.rejects(born(), /injected failure/, points[i - 1])
      assert.deepEqual([(await a.s.list()).total, a.events.length], [1, 0], points[i - 1])
    }
    const b = openOn(m, numbers, { hour: 14, seed: 500 })
    assert.deepEqual((await b.s.list()).issues.map((x) => x.id), [whole])
    assert.equal((await create(b.s, 'outra')).doc.rev, 1)
  })
})

describe('another machine\'s change arriving at one write of an act', () => {
  for (const c of CASES) test(c.name, async () => {
    const [ma, mb] = [memoryMachine('machine-a'), memoryMachine('machine-b')]
    const numbers = { last: 0 }
    const a = openOn(ma, numbers)
    const points = await pointsOf(a, c)
    const ids: string[] = []
    for (const _ of points) ids.push(await c.before(a.s))
    await mb.arrive(ma)
    const b = openOn(mb, { last: 100 }, { hour: 11, seed: 300 })
    // There: a text of the step the acts touch, the title, and a step of its own.
    for (const id of ids) {
      await b.s.actOnItems(id, BIA, (doc, stamp) => applyItem(doc, { ids: ['p2'], text: 'a1, visto lá' }, stamp))
      await b.s.actOnIssue(id, BIA, ({ issue }, stamp) => setIssue(issue, { tags: ['de-la'] }, stamp))
      await b.s.actOnItems(id, BIA, (doc, stamp) => applyOutline(doc, { outline: 'de lá' }, stamp))
    }
    for (const [i, path] of points.entries()) {
      const id = ids[i]!
      const label = `at write ${i + 1} of ${points.length}, ${path}`
      const paths = (await mb.synced.list(`registros/${id}`)).map((f) => f.path)
      let ran = false
      ma.beforeWrite(async () => { ran = true; await ma.arrive(mb, paths) }, i + 1)
      const failed = await c.run(a.s, id).then(() => undefined, (e: Error) => e)
      assert.equal(ran, true, label)
      if (failed) assert.match(failed.message, /^só parte foi feita: .+ vinda de outra máquina\. Repita o pedido/, label)
      await a.s.arrived(paths)
      await sound(a.s, id, label)
      const now = await a.s.get(id)
      assert.ok(now.doc.plan.some((p) => p.text === 'de lá'), `${label}: the step made there`)
      const lost = ma.clashes.filter((x) => x.startsWith(`registros/${id}/`)).map((x) => x.slice(`registros/${id}/`.length))
      for (const [part, there] of [['partes/p2.json', now.doc.plan.find((p) => p.id === 'p2')?.text === 'a1, visto lá'], ['partes/etiquetas.json', now.issue.tags[0] === 'de-la']] as const) {
        // Over it only by this act, which read it first; a clash keeps both, one of them among the lost.
        assert.ok(there || lost.includes(part) || points.includes(part), `${label}: ${part}`)
      }
    }
    const again = openOn(ma, numbers, { hour: 14, seed: 500 })
    for (const [i, id] of ids.entries()) {
      const label = `opened again, ${points[i]}`
      await sound(again.s, id, label)
      await c.run(again.s, id)
      assert.equal(await c.done(again.s, id), true, `${label}: asked again, it finishes`)
      await sound(again.s, id, label)
    }
  })
})
