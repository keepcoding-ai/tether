// The choice between two versions of a part of an issue, changed on two machines (extensions/issues/conflict-rules.ts and
// daemon/synced/conflicts.ts over the real api.synced): what a rule settles, what the person is shown and in which words, what her
// choice leaves on both machines, and that no version is lost to a crash, an arrival or a restart in the middle of it.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Conflict } from '../../extensions/issues/conflict-rules.ts'
import { knownKeys } from '../../extensions/issues/conflict-words.ts'
import { whenWords } from '../../extensions/issues/hold-view.ts'
import { applyItem, resolveQuestion } from '../../extensions/issues/item-rules.ts'
import { applyOutline } from '../../extensions/issues/outline-rules.ts'
import { closeIssue, pauseIssue, seePause, setChannel, setIssue } from '../../extensions/issues/rules.ts'
import { seeVisionChange, visionChangeAfter, withVisionChange } from '../../extensions/issues/vision-change.ts'
import { deviate, setRules } from '../../extensions/issues/workflow-rules.ts'
import * as schema from '../../extensions/issues/schema.ts'
import { createNotifier } from '../../extensions/issues/daemon/notify.ts'
import type { IssuesCtx } from '../../extensions/issues/daemon/ops.ts'
import { registerIssueRequests } from '../../extensions/issues/daemon/requests.ts'
import { ISSUE_VERBS, registerIssueVerbs } from '../../extensions/issues/daemon/verbs.ts'
import type { SyncedIssuesStore } from '../../extensions/issues/daemon/synced/store.ts'
import { ANA, askIn, awayOnEach, BIA, create, GUGA, openOn } from './issues-store-kits.ts'
import { machine, type Write } from './synced-machine.ts'

type S = SyncedIssuesStore
const PLAN = 'A\n  a1\n  a2\nB'
const VISION = '## Visão\n\nO quadro abre.\n\n- v1: rápido\n\n'

/** The machine `a`, where the issue was born, always writes last: it loses. `swap`: the other way round. */
async function two({ swap = false }: { swap?: boolean } = {}) {
  const ma = machine(swap ? 'machine-b' : 'machine-a')
  const mb = machine(swap ? 'machine-a' : 'machine-b')
  const born = swap ? mb : ma
  const first = openOn(born, { last: 0 })
  const { issue: { id } } = await create(first.s, 'comum', { plan: PLAN, description: `${VISION}## Descrição\n\ncorpo`, deliverables: [{ text: 'o pdf', passlist: ['abre'] }] })
  await askIn(first.s, id, 'Posso publicar?')
  await first.s.actOnItems(id, ANA, (doc, st) => applyItem(doc, { add: { section: 'yours', text: 'assinar' } }, st))
  await first.s.actOnItems(id, ANA, (doc, st) => setRules(doc, ['testar'], st, { said: 'regras' }))
  await first.s.dispose()
  await (swap ? ma : mb).arrive(born)
  const a = openOn(ma, { last: 0 }, { hour: 12, seed: 100 })
  const b = openOn(mb, { last: 100 }, { hour: 14, seed: 300 })
  await Promise.all([a.s.ready, b.s.ready])
  /** `b` is already on the remote: `a` receives and loses; then `b` receives. */
  const meet = async (): Promise<void> => {
    await a.s.arrived(await ma.arrive(mb))
    await b.s.arrived(await mb.arrive(ma))
  }
  const ids = async () => { const d = (await a.s.get(id)).doc; return { q: d.questions[0]!.id, d: d.deliverables[0]!.id, y: d.yours[0]!.id, r: d.workflow[0]!.id } }
  return { ma, mb, a, b, id, meet, ids }
}
type Rig = Awaited<ReturnType<typeof two>>
const item = (s: S, id: string, who: typeof ANA, args: Parameters<typeof applyItem>[1]) => s.actOnItems(id, who, (doc, stamp) => applyItem(doc, args, stamp))
const answer = (s: S, id: string, q: string, text: string, who = GUGA) => s.actOnItems(id, who, (doc, stamp) => resolveQuestion(doc, { item: q, answer: text }, stamp))
const body = (s: S, id: string, description: string, who = GUGA) => s.actOnIssue(id, who, ({ issue }, stamp) => ({ ...setIssue(issue, { description: true }, stamp), description }))
/** What travels of an issue: `away` is each machine's own reading (`awayOnEach`). */
const seen = async (s: S, id: string) => {
  const { issue: { desk: _, away: _away, ...issue }, description, doc: { rev: _r, next: _n, ...doc } } = await s.get(id)
  return { issue, description, doc, attachments: await s.attachments(id), activity: (await s.activity(id, { limit: 200 })).map(({ n: _l, away: _far, ...e }) => e) }
}
const only = async (s: S, id: string): Promise<Conflict> => { const all = await s.conflicts!(id); assert.equal(all.length, 1, JSON.stringify(all)); return all[0]! }
const choose = (s: S, id: string, c: Conflict, choice: 'keep' | 'take' | 'join', text?: string) => s.choose!(id, GUGA, { conflict: c.id, choice, shown: c.shown, ...(text === undefined ? {} : { text }) })
const said = (c: Conflict) => c.fields.map((f) => [f.label, f.standing, f.written])
/** Both machines have the same, and nobody has anything to choose. */
async function even({ ma, mb, a, b, id, meet }: Rig): Promise<void> {
  await meet()
  assert.deepEqual(await seen(a.s, id), await seen(b.s, id))
  await awayOnEach(id, [ma, a.s], [mb, b.s])
  for (const [m, s] of [[ma, a.s], [mb, b.s]] as const) {
    assert.deepEqual([await m.synced.conflicts(), await s.conflicts!(id), (await s.get(id)).summary.choices], [[], [], undefined])
  }
}

interface Case { name: string; a(r: Rig): Promise<unknown>; b(r: Rig): Promise<unknown>; kind: string; label: string; fields: [string, string, string][] }
const CASES: Case[] = [
  { name: 'the answer of a question', kind: 'question', label: 'A pergunta q7', fields: [['Resposta', 'Sim, pode', 'Só depois da prova']],
    a: async (r) => answer(r.a.s, r.id, (await r.ids()).q, 'Só depois da prova'), b: async (r) => answer(r.b.s, r.id, (await r.ids()).q, 'Sim, pode') },
  { name: 'different fields of one step', kind: 'step', label: 'O passo p2', fields: [['Passo', 'a1 de lá', 'a1'], ['Situação', 'a fazer', 'fazendo']],
    a: (r) => item(r.a.s, r.id, ANA, { ids: ['p2'], state: 'doing' }), b: (r) => item(r.b.s, r.id, BIA, { ids: ['p2'], text: 'a1 de lá' }) },
  { name: 'a deliverable', kind: 'deliverable', label: 'A entrega d5', fields: [['Entrega', 'o PDF', 'a planilha']],
    a: (r) => item(r.a.s, r.id, ANA, { ids: ['d5'], text: 'a planilha' }), b: (r) => item(r.b.s, r.id, BIA, { ids: ['d5'], text: 'o PDF' }) },
  { name: 'her item', kind: 'yours', label: 'A tarefa y8', fields: [['Tarefa', 'assinar já', 'assinar'], ['Situação', 'por fazer', 'feita']],
    a: async (r) => item(r.a.s, r.id, GUGA, { ids: [(await r.ids()).y], done: true }), b: async (r) => item(r.b.s, r.id, BIA, { ids: [(await r.ids()).y], text: 'assinar já' }) },
  { name: 'the rules', kind: 'rules', label: 'As regras do workflow', fields: [['Regras', '- medir', '- testar\n- provar']],
    a: (r) => r.a.s.actOnItems(r.id, ANA, (doc, st) => setRules(doc, ['testar', 'provar'], st, { said: 'x' })), b: (r) => r.b.s.actOnItems(r.id, BIA, (doc, st) => setRules(doc, ['medir'], st, { said: 'x' })) },
  { name: 'the title', kind: 'title', label: 'O título', fields: [['Título', 'de lá', 'de cá']],
    a: (r) => r.a.s.actOnIssue(r.id, GUGA, ({ issue }, st) => setIssue(issue, { title: 'de cá' }, st)), b: (r) => r.b.s.actOnIssue(r.id, GUGA, ({ issue }, st) => setIssue(issue, { title: 'de lá' }, st)) },
  { name: 'the vision', kind: 'vision', label: 'A visão', fields: [['Visão', 'O quadro abre lá.\n\n- v1: rápido', 'O quadro abre cá.\n\n- v1: rápido']],
    a: async (r) => body(r.a.s, r.id, (await r.a.s.get(r.id)).description.replace('abre.', 'abre cá.')), b: async (r) => body(r.b.s, r.id, (await r.b.s.get(r.id)).description.replace('abre.', 'abre lá.')) },
  { name: 'the description', kind: 'description', label: 'A descrição', fields: [['Descrição', '## Descrição\n\ncorpo de lá', '## Descrição\n\ncorpo de cá']],
    a: async (r) => body(r.a.s, r.id, `${(await r.a.s.get(r.id)).description} de cá`), b: async (r) => body(r.b.s, r.id, `${(await r.b.s.get(r.id)).description} de lá`) },
  { name: 'the people', kind: 'people', label: 'O dono e para quem é', fields: [['Dono', 'bia', 'ninguém']],
    a: (r) => r.a.s.actOnIssue(r.id, GUGA, ({ issue }, st) => setIssue(issue, { owner: null }, st)), b: (r) => r.b.s.actOnIssue(r.id, GUGA, ({ issue }, st) => setIssue(issue, { owner: BIA }, st)) },
  { name: 'the place', kind: 'place', label: 'O canal e a mesa', fields: [['Canal', '#c2', '#c1']],
    a: (r) => r.a.s.actOnIssue(r.id, GUGA, ({ issue }, st) => setChannel(issue, 'c1', (x) => x, st)), b: (r) => r.b.s.actOnIssue(r.id, GUGA, ({ issue }, st) => setChannel(issue, 'c2', (x) => x, st)) },
  { name: 'the tags', kind: 'tags', label: 'As etiquetas', fields: [['Etiquetas', 'nenhuma', 'x, y']],
    a: (r) => r.a.s.actOnIssue(r.id, GUGA, ({ issue }, st) => setIssue(issue, { tags: ['x', 'y'] }, st)), b: async (r) => { await r.b.s.actOnIssue(r.id, GUGA, ({ issue }, st) => setIssue(issue, { tags: ['z'] }, st)); await r.b.s.actOnIssue(r.id, GUGA, ({ issue }, st) => setIssue(issue, { tags: [] }, st)) } },
  { name: 'a block', kind: 'block', label: 'O bloco de p2', fields: [['Bloco', '# de lá', '# de cá\ncom duas linhas']],
    a: (r) => r.a.s.setBlock(r.id, ANA, 'p2', '# de cá\ncom duas linhas'), b: (r) => r.b.s.setBlock(r.id, BIA, 'p2', '# de lá') },
]

describe('each kind of part', () => {
  for (const c of CASES) for (const swap of [false, true]) {
    // Which of the two was born where decides the ids and who the other machine is, never what is asked.
    test(`${c.name}${swap ? ', lost on the machine where the issue was not born' : ''}: both are shown, the one written here is chosen, and both machines have it`, async () => {
      const r = await two({ swap })
      await c.a(r)
      await c.b(r)
      const lostView = await seen(r.a.s, r.id)
      await r.meet()
      const x = await only(r.a.s, r.id)
      assert.deepEqual([x.kind, x.label, said(x), x.more, x.problem], [c.kind, c.label, c.fields, 0, undefined])
      assert.deepEqual([x.standing.machine, x.written.machine, x.standing.removed, x.written.removed], ['other', 'this', undefined, undefined])
      assert.deepEqual(x.choices, ['vision', 'description', 'block'].includes(c.kind) ? ['keep', 'take', 'join'] : ['keep', 'take'])
      assert.deepEqual(await r.b.s.conflicts!(r.id), [], 'only the machine that lost asks')
      const { summary } = await r.a.s.get(r.id)
      const base = (await r.b.s.get(r.id)).summary.withYou
      assert.deepEqual([summary.choices, summary.withYou], [1, base + 1])
      assert.ok((await r.a.s.list({ with_you: true })).issues.some((s) => s.choices === 1 && s.withYou === base + 1))
      await choose(r.a.s, r.id, x, 'take')
      await even(r)
      const now = await seen(r.b.s, r.id)
      if (c.kind === 'step') assert.deepEqual(now.doc.plan.find((p) => p.id === 'p2')!.state, 'doing')
      if (c.kind === 'title') assert.equal(now.issue.title, lostView.issue.title)
      if (['vision', 'description'].includes(c.kind)) assert.equal(now.description, lostView.description)
      const [line] = now.activity.filter((e) => e.act === 'choose')
      assert.equal(line!.by, 'user')
      assert.ok(line!.text.startsWith(`escolheu entre duas versões d${c.label.charAt(0).toLowerCase()}${c.label.slice(1)}: ficou a de `), line!.text)
      for (const [, standing] of c.fields) assert.ok(line!.text.includes(standing), `"${standing}" can be found again in: ${line!.text}`)
    })
  }

  test('a deviation and the state of the issue', async () => {
    const r = await two()
    const dev = (await r.a.s.actOnItems(r.id, ANA, (doc, st) => deviate(doc, { text: 'pulei', why: 'pressa' }, st, { id: ANA.id }))).doc.dev[0]!.id
    await r.b.s.arrived(await r.mb.arrive(r.ma))
    const path = `registros/${r.id}/partes/${dev}.json`
    for (const [m, why] of [[r.ma, 'sem tempo'], [r.mb, 'sem rede']] as const) {
      const text = (await m.synced.tryReadText(path))!
      await m.synced.write(path, text.replace('pressa', why))
    }
    await r.a.s.actOnIssue(r.id, GUGA, ({ issue }, st) => pauseIssue(issue, 'suspended', { reason: 'férias' }, st))
    const closed = await r.b.s.actOnIssue(r.id, GUGA, ({ issue }, st) => closeIssue(issue, 'feito', st))
    await r.meet()
    const all = await r.a.s.conflicts!(r.id)
    const [d, s] = [all.find((c) => c.kind === 'deviation')!, all.find((c) => c.kind === 'state')!]
    assert.deepEqual([all.length, said(d)], [2, [['Motivo', 'sem rede', 'sem tempo']]])
    assert.equal(said(s)[0]![1], `encerrada por Guga, em ${whenWords(closed.issue.closedAt!)}: feito`)
    assert.match(said(s)[0]![2]!, /^suspensa por Guga, em .+: férias$/)
    assert.equal((await r.a.s.get(r.id)).summary.choices, 2, 'also in a closed issue: nobody else can tell her')
    assert.deepEqual([(await r.a.s.list({ with_you: true })).issues.map((s) => s.id), (await r.a.s.list()).issues.length], [[r.id], 0], 'and the list of what waits for her has it')
    await choose(r.a.s, r.id, s, 'take')
    await choose(r.a.s, r.id, (await only(r.a.s, r.id)), 'keep')
    await even(r)
    assert.deepEqual([(await r.b.s.get(r.id)).issue.pause?.reason, (await r.b.s.get(r.id)).issue.closedAt], ['férias', undefined])
  })

  test('every key of an item has words, so none shows by its raw name', () => {
    const of = { q7: schema.Question, p2: schema.PlanItem, d5: schema.Deliverable, y8: schema.Yours, dev3: schema.Deviation, u4: schema.Used }
    for (const [id, shape] of Object.entries(of)) {
      const known = knownKeys(`partes/${id}.json`)
      for (const key of Object.keys(shape.shape)) if (!['where', 'undo'].includes(key)) assert.ok(known.has(key), `${id}: ${key}`)
    }
  })
})

describe('by rule, with nothing asked', () => {
  test('the same change made on both; the same one but for who and when', async () => {
    const r = await two()
    await item(r.a.s, r.id, ANA, { ids: ['p2'], text: 'igual' })
    await item(r.b.s, r.id, BIA, { ids: ['p2'], text: 'igual' })
    await r.meet()
    assert.equal((await r.a.s.get(r.id)).summary.choices, undefined)
    await even(r)
  })

  /** What the folder of a machine has of the block of p2: each text, and whether it is out. */
  const blocksOf = async (m: Rig['ma'], id: string): Promise<string[]> => {
    const files = (await m.synced.list(`registros/${id}/blocos`)).map((f) => f.path)
    return (await Promise.all(files.map(async (p) => JSON.parse(await m.synced.readText(p)) as { text: string; removed?: object }))).map((p) => `${p.text}${p.removed ? ' (out)' : ''}`).sort()
  }

  test('a block changed and taken out on both: nothing is asked, and both texts are kept on both machines, once', async () => {
    const r = await two()
    for (const [s, who, text] of [[r.a.s, ANA, 'de cá'], [r.b.s, BIA, 'de lá']] as const) for (const t of [text, '']) await s.setBlock(r.id, who, 'p2', t)
    await r.meet()
    await even(r)
    for (const m of [r.ma, r.mb]) assert.deepEqual(await blocksOf(m, r.id), ['de cá (out)', 'de lá (out)'])
    await even(r)
    assert.deepEqual(await blocksOf(r.ma, r.id), ['de cá (out)', 'de lá (out)'])
  })

  test('a block that was out is written again on both: it is kept once, and she chooses between the new ones', async () => {
    const r = await two()
    for (const t of ['antigo', '']) await r.a.s.setBlock(r.id, ANA, 'p2', t)
    await r.b.s.arrived(await r.mb.arrive(r.ma))
    await r.a.s.setBlock(r.id, ANA, 'p2', 'de cá')
    await r.b.s.setBlock(r.id, BIA, 'p2', 'de lá')
    await r.meet()
    await choose(r.a.s, r.id, await only(r.a.s, r.id), 'keep')
    await even(r)
    for (const m of [r.ma, r.mb]) assert.deepEqual(await blocksOf(m, r.id), ['antigo (out)', 'de lá'])
  })

  test('a block taken out there and changed here, the one here chosen: the one that was out is kept', async () => {
    const r = await two()
    await r.a.s.setBlock(r.id, ANA, 'p2', 'antes')
    await r.b.s.arrived(await r.mb.arrive(r.ma))
    await r.a.s.setBlock(r.id, ANA, 'p2', 'de cá')
    for (const t of ['de lá', '']) await r.b.s.setBlock(r.id, BIA, 'p2', t)
    await r.meet()
    await choose(r.a.s, r.id, await only(r.a.s, r.id), 'take')
    await even(r)
    for (const m of [r.ma, r.mb]) assert.deepEqual(await blocksOf(m, r.id), ['de cá', 'de lá (out)'])
  })

  test('a step put in two places: the folder\'s stands, and the activity says where the other was', async () => {
    const r = await two()
    await item(r.a.s, r.id, ANA, { ids: ['p3'], move: { under: '', after: 'p4' } })
    await item(r.b.s, r.id, BIA, { ids: ['p3'], move: { before: 'p2' } })
    await r.meet()
    await even(r)
    const { doc, activity } = await seen(r.a.s, r.id)
    assert.deepEqual(doc.plan.map((p) => p.id).slice(0, 4), ['p1', 'p3', 'p2', 'p4'])
    const lines = activity.filter((e) => e.act === 'move' && e.byName === 'tether')
    assert.equal(lines.length, 1)
    assert.match(lines[0]!.text, /^o passo p3 "a2" foi posto em dois lugares.+: ficou dentro de p1 "A", em primeiro; o outro lugar, dado por Ana Júlia em .+, era no primeiro nível, depois de p4 "B"$/)
  })

  const start = (s: S, id: string, who: typeof ANA, step: string) => item(s, id, who, { ids: [step], state: 'doing' })
  const startedAt = async (s: S, id: string) => (await s.get(id)).issue.started as string

  for (const first of ['here', 'there'] as const) test(`the issue started on both, first ${first}: the earliest stands, with nothing asked`, async () => {
    const r = await two()
    const [early, late] = first === 'here' ? [r.a, r.b] : [r.b, r.a]
    if (first === 'there') {
      // The other machine is the one ahead: its start is written as an older one.
      await start(r.b.s, r.id, BIA, 'p2')
      const path = `registros/${r.id}/partes/estado.json`
      await r.mb.synced.write(path, (await r.mb.synced.tryReadText(path))!.replace(/"started": "[^"]+"/, '"started": "2026-12-12T10:00:00.000Z"'))
      await start(r.a.s, r.id, ANA, 'p4')
    } else { await start(r.a.s, r.id, ANA, 'p2'); await start(r.b.s, r.id, BIA, 'p4') }
    const [is, isNot] = [await startedAt(early.s, r.id), await startedAt(late.s, r.id)]
    assert.ok(is < isNot)
    await r.meet()
    assert.deepEqual([await r.a.s.conflicts!(r.id), (await r.a.s.get(r.id)).summary.choices], [[], undefined])
    await even(r)
    assert.equal(await startedAt(r.b.s, r.id), is)
  })

  for (const choice of ['keep', 'take'] as const) for (const first of ['here', 'there'] as const) test(`the start and a pause differ, started first ${first}, ${choice}: only the pause is asked, and the earliest start stays`, async () => {
    const r = await two()
    await start(r.a.s, r.id, ANA, 'p2')
    await start(r.b.s, r.id, BIA, 'p4')
    if (first === 'there') {
      const path = `registros/${r.id}/partes/estado.json`
      await r.mb.synced.write(path, (await r.mb.synced.tryReadText(path))!.replace(/"started": "[^"]+"/, '"started": "2026-12-12T10:00:00.000Z"'))
    }
    const is = first === 'here' ? await startedAt(r.a.s, r.id) : '2026-12-12T10:00:00.000Z'
    await r.a.s.actOnIssue(r.id, GUGA, ({ issue }, st) => pauseIssue(issue, 'suspended', { reason: 'férias' }, st))
    await r.meet()
    const c = await only(r.a.s, r.id)
    assert.deepEqual(c.fields.map((f) => [f.label, f.standing]), [['Situação', 'aberta']])
    await choose(r.a.s, r.id, c, choice)
    await even(r)
    assert.deepEqual([await startedAt(r.b.s, r.id), (await r.b.s.get(r.id)).issue.pause?.reason], [is, choice === 'take' ? 'férias' : undefined])
    assert.ok(!(await r.b.s.activity(r.id)).find((e) => e.act === 'choose')!.text.includes('Começo'))
  })

  for (const side of ['a', 'b'] as const) test(`a pause and a change of the vision seen on ${side} are seen`, async () => {
    const r = await two()
    await r.a.s.actOnIssue(r.id, ANA, ({ issue }, st) => pauseIssue(issue, 'suspended', { reason: 'espera' }, st))
    await r.a.s.actOnIssue(r.id, BIA, ({ issue, description }, st) => {
      const next = description.replace('abre.', 'fecha.')
      return { ...setIssue(withVisionChange(issue, visionChangeAfter(issue, description, next, 'rumo novo', st)), { description: true }, st), description: next }
    })
    await r.b.s.arrived(await r.mb.arrive(r.ma))
    const { visionChange } = (await r.a.s.get(r.id)).issue
    const [see, other] = side === 'a' ? [r.a.s, r.mb] : [r.b.s, r.ma]
    await see.actOnIssue(r.id, GUGA, ({ issue }, st) => seePause(issue, st))
    await see.actOnIssue(r.id, GUGA, ({ issue }, st) => seeVisionChange(issue, visionChange!.at, st))
    // The other machine wrote the same parts for a reason of its own.
    for (const part of ['estado', 'visao']) {
      const path = `registros/${r.id}/partes/${part}.json`
      await other.synced.write(path, (await other.synced.tryReadText(path))!.replace(/"updatedByName": "[^"]+"/, '"updatedByName": "outra"'))
    }
    await r.meet()
    await even(r)
    const { issue } = await r.b.s.get(r.id)
    assert.deepEqual([issue.pause?.seen, issue.visionChange], [true, undefined])
  })

  test('the bytes of an attachment changed by hand on both: the ones that lost are a new attachment, once', async () => {
    const r = await two()
    await r.a.s.attach(r.id, ANA, { name: 'Notas.md', bytes: Buffer.from('um') })
    await r.b.s.arrived(await r.mb.arrive(r.ma))
    const path = (await r.ma.synced.list(`registros/${r.id}/anexos`))[0]!.path
    await r.ma.synced.write(path, 'de cá')
    await r.mb.synced.write(path, 'de lá')
    // Cut after the new attachment is there and before the version is settled.
    r.ma.beforeWrite(() => { throw new Error('caiu') }, 4)
    await r.a.s.arrived(await r.ma.arrive(r.mb))
    await r.a.s.arrived()
    await even(r)
    assert.deepEqual((await r.b.s.attachments(r.id)).map((f) => f.name), ['Notas (outra versão).md', 'Notas.md'])
    assert.equal(await readFile(await r.b.s.attachmentPath(r.id, 'Notas (outra versão).md'), 'utf8'), 'de cá')
    assert.equal(await readFile(await r.b.s.attachmentPath(r.id, 'Notas.md'), 'utf8'), 'de lá')
  })
})

describe('removed on one side and changed on the other', () => {
  for (const removedOn of ['a', 'b'] as const) for (const choice of ['keep', 'take'] as const) test(`removed on ${removedOn}, and ${choice}`, async () => {
    const r = await two()
    const [gone, changed] = removedOn === 'a' ? [r.a.s, r.b.s] : [r.b.s, r.a.s]
    const { q } = await r.ids()
    await item(gone, r.id, ANA, { ids: [q], remove: true })
    await answer(changed, r.id, q, 'Sim')
    await r.meet()
    const c = await only(r.a.s, r.id)
    assert.deepEqual([c.standing.removed, c.written.removed], removedOn === 'a' ? [undefined, 'Removida'] : ['Removida', undefined])
    assert.ok(c.fields.some((f) => f.label === 'Resposta'))
    await choose(r.a.s, r.id, c, choice)
    await even(r)
    const there = (await r.b.s.get(r.id)).doc.questions.map((x) => x.answer)
    assert.deepEqual(there, (removedOn === 'a') === (choice === 'keep') ? ['Sim'] : [])
  })
})

describe('an attachment removed on one side and marked on the other', () => {
  const NAME = 'Notas.md'
  /** `gone`: the file is taken out of the folder on both, as a person does by hand. `opened`: this machine has a copy, made to open it. */
  async function removedOnOne(o: { removedOn: 'a' | 'b'; gone?: boolean; opened?: boolean }) {
    const r = await two()
    await r.a.s.attach(r.id, ANA, { name: NAME, bytes: Buffer.from('conteúdo') })
    await r.b.s.arrived(await r.mb.arrive(r.ma))
    const bytes = (await r.ma.synced.list(`registros/${r.id}/anexos`))[0]!.path
    if (o.opened) await r.a.s.attachmentPath(r.id, NAME)
    const [gone, marked] = o.removedOn === 'a' ? [r.a.s, r.b.s] : [r.b.s, r.a.s]
    await gone.detach(r.id, ANA, NAME)
    await marked.markAttachment(r.id, BIA, NAME, 'v2')
    if (o.gone) await r.mb.synced.rm(bytes)
    await r.meet()
    const there = async () => [(await r.ma.synced.exists(bytes)), (await r.mb.synced.exists(bytes))]
    return { ...r, there, c: await only(r.a.s, r.id) }
  }
  const lives = (removedOn: 'a' | 'b', choice: 'keep' | 'take') => (removedOn === 'a') === (choice === 'keep')
  const opens = async (s: S, id: string) => readFile(await s.attachmentPath(id, NAME), 'utf8')

  for (const removedOn of ['a', 'b'] as const) for (const choice of ['keep', 'take'] as const) {
    test(`removed on ${removedOn}, ${choice}: the file never left the folder, and comes back with the entry`, async () => {
      const r = await removedOnOne({ removedOn })
      assert.deepEqual([r.c.kind, r.c.label, r.c.choices, r.c.note, await r.there()], ['attachment', `O anexo ${NAME}`, ['keep', 'take'], undefined, [true, true]])
      await choose(r.a.s, r.id, r.c, choice)
      await even(r)
      if (lives(removedOn, choice)) for (const s of [r.a.s, r.b.s]) assert.equal(await opens(s, r.id), 'conteúdo')
      else assert.deepEqual(await r.b.s.attachments(r.id), [])
    })

    test(`removed on ${removedOn}, ${choice}, with the file gone from the folder and a copy on this machine: the copy goes back with the entry`, async () => {
      const r = await removedOnOne({ removedOn, gone: true, opened: true })
      assert.deepEqual([r.c.choices, r.c.note, await r.there()], [['keep', 'take'], undefined, [false, false]])
      await choose(r.a.s, r.id, r.c, choice)
      await even(r)
      assert.deepEqual(await r.there(), lives(removedOn, choice) ? [true, true] : [false, false])
      if (lives(removedOn, choice)) for (const s of [r.a.s, r.b.s]) assert.equal(await opens(s, r.id), 'conteúdo')
    })
  }

  test('the file gone with no copy: it cannot be brought back, she reads why, and it can once the file comes', async () => {
    const r = await removedOnOne({ removedOn: 'b', gone: true })
    assert.deepEqual(r.c.choices, ['keep'])
    assert.match(r.c.note!, /^O arquivo deste anexo não está mais na pasta da issue, .+ não dá para trazer o anexo de volta\./)
    await assert.rejects(choose(r.a.s, r.id, r.c, 'take'), { code: 'bad-state' })
    const file = JSON.parse((await r.ma.synced.tryReadText((await r.ma.synced.list(`registros/${r.id}/partes`)).find((f) => f.path.includes('/f-'))!.path))!).file as string
    await r.mb.synced.write(`registros/${r.id}/anexos/${file}`, 'conteúdo')
    await r.a.s.arrived(await r.ma.arrive(r.mb))
    await assert.rejects(choose(r.a.s, r.id, r.c, 'keep'), { code: 'conflict-changed' })
    const again = await only(r.a.s, r.id)
    assert.deepEqual([again.choices, again.note], [['keep', 'take'], undefined])
    await choose(r.a.s, r.id, again, 'take')
    await even(r)
    assert.equal(await opens(r.b.s, r.id), 'conteúdo')
  })

  test('the file gone with no copy, and the entry standing in the folder: both can be chosen, and she reads that it does not open', async () => {
    const r = await removedOnOne({ removedOn: 'a', gone: true })
    assert.deepEqual(r.c.choices, ['keep', 'take'])
    assert.match(r.c.note!, /ele não abre enquanto o arquivo não chegar\.$/)
    await choose(r.a.s, r.id, r.c, 'take')
    await even(r)
    assert.deepEqual(await r.b.s.attachments(r.id), [])
  })

  test('the copy goes away after she was shown the choice: refused with nothing written, and shown again without it', async () => {
    const r = await removedOnOne({ removedOn: 'b', gone: true, opened: true })
    await writeFile(join(r.ma.home, 'issues-local', 'abertos', r.id, NAME), 'mexido')
    await assert.rejects(choose(r.a.s, r.id, r.c, 'take'), { code: 'conflict-changed' })
    assert.deepEqual([await r.there(), (await only(r.a.s, r.id)).choices], [[false, false], ['keep']])
  })
})

describe('the choice', () => {
  test('three rounds on one part: one at a time, the oldest first, and each version that goes is told whole', async () => {
    const r = await two()
    for (const n of [1, 2, 3]) {
      await item(r.a.s, r.id, ANA, { ids: ['p2'], text: `de cá ${n}` })
      await item(r.b.s, r.id, BIA, { ids: ['p2'], text: `de lá ${n}` })
      await r.meet()
    }
    assert.equal((await r.a.s.get(r.id)).summary.choices, 3)
    const one = await only(r.a.s, r.id)
    assert.deepEqual([said(one), one.more], [[['Passo', 'de lá 3', 'de cá 1']], 2])
    await choose(r.a.s, r.id, one, 'take')
    const twoth = await only(r.a.s, r.id)
    assert.deepEqual([said(twoth), twoth.more, twoth.standing.machine, twoth.standing.who], [[['Passo', 'de cá 1', 'de cá 2']], 1, 'this', 'Guga'])
    await assert.rejects(choose(r.a.s, r.id, one, 'take'), { code: 'no-conflict' })
    await choose(r.a.s, r.id, twoth, 'keep')
    await choose(r.a.s, r.id, await only(r.a.s, r.id), 'take')
    await even(r)
    const { doc, activity } = await seen(r.b.s, r.id)
    assert.equal(doc.plan[1]!.text, 'de cá 3')
    const told = activity.filter((e) => e.act === 'choose').map((e) => e.text).join('\n')
    for (const words of ['de lá 3', 'de cá 2', 'de cá 1']) assert.ok(told.includes(words), words)
  })

  for (const [name, change, text] of [['the vision', 'vision', 'O quadro abre nos dois.\n\n- v1: rápido'], ['the description', 'description', 'sem título, dos dois'], ['a block', 'block', '# dos dois']] as const) test(`a text joined by hand: ${name}`, async () => {
    const r = await two()
    const c = CASES.find((x) => x.kind === change)!
    await c.a(r)
    await c.b(r)
    await r.meet()
    const x = await only(r.a.s, r.id)
    assert.deepEqual([x.join!.standing, x.join!.written], c.fields[0]!.slice(1))
    await assert.rejects(choose(r.a.s, r.id, x, 'join', '  '), { code: 'empty-text' })
    await choose(r.a.s, r.id, x, 'join', text)
    await even(r)
    const { description, activity } = await seen(r.b.s, r.id)
    if (change === 'vision') assert.ok(description.startsWith(`## Visão\n\n${text}\n`) && description.endsWith('## Descrição\n\ncorpo'), description)
    if (change === 'description') assert.ok(description.startsWith(VISION.trimEnd()) && description.endsWith(`## Descrição\n\n${text}`), description)
    if (change === 'block') assert.equal(await r.b.s.readBlock(r.id, 'p2'), text)
    const line = activity.find((e) => e.act === 'choose')!.text
    for (const words of c.fields[0]!.slice(1)) assert.ok(line.includes(words), 'both versions are told whole')
  })

  test('only the person chooses, and only what can be chosen', async () => {
    const r = await two()
    await CASES[0]!.a(r); await CASES[0]!.b(r); await r.meet()
    const c = await only(r.a.s, r.id)
    await assert.rejects(r.a.s.choose!(r.id, ANA, { conflict: c.id, choice: 'keep', shown: c.shown }), { code: 'not-moderator' })
    await assert.rejects(choose(r.a.s, r.id, c, 'join', 'x'), { code: 'bad-state' })
    assert.deepEqual(await only(r.a.s, r.id), c)
  })

  test('an arrival while she chooses, before and in the middle of the write: refused, nothing written, and shown again', async () => {
    const r = await two()
    await CASES[1]!.a(r); await CASES[1]!.b(r); await r.meet()
    const c = await only(r.a.s, r.id)
    await item(r.b.s, r.id, BIA, { ids: ['p2'], text: 'outra vez' })
    await r.a.s.arrived(await r.ma.arrive(r.mb))
    for (const choice of ['take', 'keep'] as const) await assert.rejects(choose(r.a.s, r.id, c, choice), { code: 'conflict-changed' })
    const again = await only(r.a.s, r.id)
    assert.deepEqual([again.id, again.fields[0]!.standing], [c.id, 'outra vez'])
    await item(r.b.s, r.id, BIA, { ids: ['p2'], text: 'e mais uma' })
    r.ma.beforeWrite(async () => { await r.ma.arrive(r.mb) })
    await assert.rejects(choose(r.a.s, r.id, again, 'take'), { code: 'conflict-changed' })
    const last = await only(r.a.s, r.id)
    assert.equal(last.fields[0]!.standing, 'e mais uma')
    assert.deepEqual((await r.a.s.activity(r.id)).filter((e) => e.act === 'choose'), [])
    await choose(r.a.s, r.id, last, 'take')
    await even(r)
  })

  test('an arrival between the reading of the folder and the list of what lost: the version that lost is not taken for the one that stands', async () => {
    const r = await two()
    await CASES[0]!.a(r); await CASES[0]!.b(r)
    await r.a.s.dispose()
    const real = r.ma.restart()
    let late = false
    const { s } = openOn(r.ma, { last: 0 }, { hour: 13, synced: { ...real, conflicts: async () => { if (late) { late = false; await r.ma.arrive(r.mb) } return real.conflicts() } } })
    await s.ready
    late = true
    await s.conflicts!(r.id)
    assert.equal(late, false)
    await s.arrived()
    assert.deepEqual(said(await only(s, r.id)), CASES[0]!.fields)
  })

  test('an old whole version keeps what the format promises: ids never given again, and what a newer tether wrote', async () => {
    const r = await two()
    const check = (s: S, text: string, who = ANA) => item(s, r.id, who, { add: { section: 'passlist', under: 'd5', text } })
    const mine = (await check(r.a.s, 'de cá')).doc.deliverables[0]!.passlist.at(-1)!.id
    const theirs = (await check(r.b.s, 'de lá', BIA)).doc.deliverables[0]!.passlist.at(-1)!.id
    const path = `registros/${r.id}/partes/d5.json`
    await r.mb.synced.write(path, (await r.mb.synced.tryReadText(path))!.replace('"at"', '"futuro": "guardar",\n  "at"'))
    await r.meet()
    // The id the lost version has is not in the folder, and is taken all the same.
    const asked = (await askIn(r.a.s, r.id, 'e agora?')).doc.questions.at(-1)!.id
    assert.notEqual(asked.slice(1), mine.slice(1))
    await choose(r.a.s, r.id, await only(r.a.s, r.id), 'take')
    const part = JSON.parse((await r.ma.synced.tryReadText(path))!) as { gone: string[]; futuro: string; updatedByName: string; passlist: { id: string }[] }
    assert.deepEqual([part.gone, part.futuro, part.updatedByName, part.passlist.map((c) => c.id).includes(mine)], [[theirs], 'guardar', 'Guga', true])
    const d = (await r.a.s.get(r.id)).doc
    const all = [...d.questions, ...d.plan, ...d.yours, ...d.deliverables, ...d.workflow, ...d.deliverables.flatMap((x) => x.passlist)].map((i) => i.id.slice(i.id.search(/\d/)))
    assert.equal(new Set(all).size, all.length)
    await even(r)
  })

  test('the description of before the vision does not fall inside it', async () => {
    const [ma, mb] = [machine('machine-a'), machine('machine-b')]
    const a = openOn(ma, { last: 0 })
    const { issue: { id } } = await create(a.s, 'sem visão', { description: 'corpo' })
    await mb.arrive(ma)
    const b = openOn(mb, { last: 100 }, { hour: 11, seed: 300 })
    await body(a.s, id, 'corpo de cá')
    await body(b.s, id, '## Visão\n\nUma.\n\n## Descrição\n\ncorpo')
    await a.s.arrived(await ma.arrive(mb))
    const c = await only(a.s, id)
    await choose(a.s, id, c, 'take')
    assert.equal((await a.s.get(id)).description, '## Visão\n\nUma.\n\n## Descrição\n\ncorpo de cá')
  })
})

describe('what cannot be read', () => {
  for (const [name, change, kind] of [['made by a newer tether', (t: string) => t.replace('"v": 1', '"v": 2'), 'newer'], ['broken', () => '{ "id": ', 'unreadable'], ['with a value that does not fit', (t: string) => t.replace('"state": "open"', '"state": "talvez"'), 'unreadable']] as const) test(`the version that lost is ${name}: it is told, not settled, and she may let it go`, async () => {
    const r = await two()
    const { q } = await r.ids()
    const path = `registros/${r.id}/partes/${q}.json`
    await r.ma.synced.write(path, change((await r.ma.synced.tryReadText(path))!))
    await answer(r.b.s, r.id, q, 'Sim')
    await r.meet()
    const c = await only(r.a.s, r.id)
    assert.deepEqual([c.kind, c.label, c.fields, c.choices, c.problem!.side, c.problem!.kind], ['question', `A pergunta ${q}`, [], ['keep'], 'written', kind])
    assert.equal((await r.a.s.get(r.id)).summary.choices, 1)
    await choose(r.a.s, r.id, c, 'keep')
    await even(r)
  })

  test('the version in the folder is of a newer tether: nothing is written over it, and nothing can be chosen yet', async () => {
    const r = await two()
    const { q } = await r.ids()
    const path = `registros/${r.id}/partes/${q}.json`
    await r.mb.synced.write(path, (await r.mb.synced.tryReadText(path))!.replace('"v": 1', '"v": 2'))
    await answer(r.a.s, r.id, q, 'Sim')
    await r.a.s.arrived(await r.ma.arrive(r.mb))
    const c = await only(r.a.s, r.id)
    assert.deepEqual([c.choices, c.problem!.side, c.problem!.kind], [[], 'standing', 'newer'])
    await assert.rejects(choose(r.a.s, r.id, c, 'take'), { code: 'bad-state' })
    assert.equal((await r.ma.synced.conflicts()).length, 1)
  })
})

describe('a crash and a restart', () => {
  test('what waits is there after a restart, in the first list, and the index never says it', async () => {
    const r = await two()
    await CASES[0]!.a(r); await CASES[0]!.b(r); await r.meet()
    const c = await only(r.a.s, r.id)
    await r.a.s.dispose()
    assert.ok(!(await readFile(join(r.ma.home, 'issues-local', 'indice.json'), 'utf8')).includes('"choices"'))
    for (let i = 0; i < 2; i++) {
      const again = openOn(r.ma, { last: 0 }, { hour: 20 + i })
      const [s] = (await again.s.list({ with_you: true })).issues
      assert.deepEqual([s!.id, s!.choices], [r.id, 1])
      assert.deepEqual(await only(again.s, r.id), c)
      if (i === 1) { await choose(again.s, r.id, c, 'take'); await again.s.dispose() }
    }
    assert.equal((await openOn(r.ma, { last: 0 }, { hour: 23 }).s.list()).issues[0]!.choices, undefined)
  })

  // The writes of a choice in the synced folder and its trash: the part, the line of the activity, the settle.
  for (const choice of ['take', 'join', 'keep'] as const) for (let at = 1; at <= (choice === 'keep' ? 2 : 3); at++) test(`${choice}, cut at write ${at}: after a restart it is whole, or asked again, and no words are lost or told twice`, async () => {
    const r = await two()
    const c = CASES.find((x) => x.kind === 'block')!
    await c.a(r); await c.b(r); await r.meet()
    const x = await only(r.a.s, r.id)
    let op: Write['op'] | undefined
    // From this write on, nothing reaches the disk.
    for (let n = at; n < at + 6; n++) r.ma.beforeWrite((w) => { op ??= w.op; throw new Error('caiu') }, n)
    await choose(r.a.s, r.id, x, choice, choice === 'join' ? 'dos dois' : undefined).catch(() => undefined)
    // The crash is the death of the process: its note of the choice is as it was before any cleaning up.
    const note = join(r.ma.home, 'issues-local', 'escolhas', `${r.id}.json`)
    if (choice !== 'keep' && at === 1) assert.deepEqual([op, await readdir(dirname(note))], ['write', []], 'a write that failed leaves no note')
    const again = openOn(r.ma, { last: 0 }, { hour: 20 })
    const left = await again.s.conflicts!(r.id)
    const lines = async () => (await again.s.activity(r.id, { limit: 200 })).filter((e) => e.act === 'choose')
    if (at === 1) {
      assert.deepEqual([left.length, (await lines()).length], [1, 0], op)
      assert.deepEqual(left[0], x)
      await choose(again.s, r.id, left[0]!, choice, choice === 'join' ? 'dos dois' : undefined)
    }
    assert.deepEqual([await again.s.conflicts!(r.id), (await lines()).length], [[], 1])
    assert.equal(await again.s.readBlock(r.id, 'p2'), { take: '# de cá\ncom duas linhas', join: 'dos dois', keep: '# de lá' }[choice])
    assert.ok((await lines())[0]!.text.includes(choice === 'keep' ? '# de cá\ncom duas linhas' : '# de lá'))
    await even({ ...r, a: again })
  })

  test('cut after the write, and another machine changed the part before the restart: what was covered is in words, and she is asked again', async () => {
    const r = await two()
    const c = CASES.find((x) => x.kind === 'block')!
    await c.a(r); await c.b(r); await r.meet()
    const x = await only(r.a.s, r.id)
    for (let n = 2; n < 8; n++) r.ma.beforeWrite(() => { throw new Error('caiu') }, n)
    await choose(r.a.s, r.id, x, 'take')
    await r.mb.arrive(r.ma)
    await r.b.s.arrived()
    await r.b.s.setBlock(r.id, BIA, 'p2', '# depois')
    await r.ma.arrive(r.mb)
    const again = openOn(r.ma, { last: 0 }, { hour: 20 })
    const [left] = await again.s.conflicts!(r.id)
    assert.equal(left!.fields[0]!.standing, '# depois')
    const [line] = (await again.s.activity(r.id)).filter((e) => e.act === 'choose')
    assert.match(line!.text, /^começou a escolher.+foi interrompido/)
    assert.ok(line!.text.includes('# de lá'))
  })

  test('a note of a choice that cannot be read is put aside, and she is asked again', async () => {
    const r = await two()
    await CASES[0]!.a(r); await CASES[0]!.b(r); await r.meet()
    const dir = join(r.ma.home, 'issues-local', 'escolhas')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, `${r.id}.json`), '{')
    const again = openOn(r.ma, { last: 0 }, { hour: 20 })
    assert.equal((await again.s.conflicts!(r.id)).length, 1)
    assert.deepEqual(await readdir(dir), [`${r.id}.json.ilegivel`])
  })
})

describe('what is told', () => {
  test('an arrival that loses is one event, with the count in it; an act on the part goes on, and leaves the choice', async () => {
    const r = await two()
    await CASES[1]!.a(r); await CASES[1]!.b(r)
    r.a.events.length = 0
    await r.a.s.arrived(await r.ma.arrive(r.mb))
    assert.deepEqual(r.a.events.map((e) => e.summary?.choices), [1])
    await r.a.s.arrived()
    assert.equal(r.a.events.length, 1)
    await r.a.s.actOnItems(r.id, ANA, (doc, st) => applyOutline(doc, { outline: 'segue' }, st))
    await item(r.a.s, r.id, ANA, { ids: ['p2'], state: 'done' })
    const c = await only(r.a.s, r.id)
    assert.deepEqual([c.standing.machine, c.fields.find((f) => f.label === 'Situação')], ['this', { label: 'Situação', standing: 'feito', written: 'fazendo' }])
    r.a.events.length = 0
    await choose(r.a.s, r.id, c, 'keep')
    assert.deepEqual(r.a.events.map((e) => [e.summary?.choices, e.items]), [[undefined, undefined]])
  })
})

describe('the requests of the screen and what an agent reads', () => {
  /** The requests and the verbs over the machine that lost; bia owns the issue. */
  async function doors() {
    const r = await two()
    await r.a.s.actOnIssue(r.id, GUGA, ({ issue }, st) => setIssue(issue, { owner: BIA }, st))
    await r.b.s.arrived(await r.mb.arrive(r.ma))
    await CASES[0]!.a(r); await CASES[0]!.b(r); await r.meet()
    const told: string[] = []
    const slots = [ANA, BIA].map((w) => ({ slotId: w.id, name: w.name, kind: 'claude', cwd: 'C:/x', status: 'running' }))
    const notifier = createNotifier({ deliver: async (slotId: string, m: { body: string }) => { told.push(`${slotId}: ${m.body}`); return { id: `r${told.length}`, slotId, state: 'queued', at: '' } }, pending: () => [], cancel: () => false } as never, () => {})
    const ctx = { store: r.a.s, slots: { get: (id: string) => slots.find((s) => s.slotId === id), list: () => slots }, channels: async () => ({ nameOf: () => 'Guga' }), notifier } as unknown as IssuesCtx
    const handlers = new Map<string, (args: unknown, ctx: unknown) => Promise<any>>()
    registerIssueRequests({ requests: { handle: (name: string, fn: never) => { handlers.set(name, fn); return { dispose() {} } } } } as never, Promise.resolve(ctx))
    const verbs = new Map<string, { run(who: unknown, args: unknown): Promise<any> }>()
    registerIssueVerbs({ verbs: { register: (v: never) => { verbs.set((v as { name: string }).name, v); return { dispose() {} } }, instructions: () => ({ dispose() {} }) }, log() {} } as never, Promise.resolve(ctx))
    return {
      ...r, told,
      ask: (name: string, args: unknown, client = 'app') => handlers.get(name)!(args, { client }),
      read: async (args: object = {}): Promise<string> => (await verbs.get('read')!.run({ slotId: ANA.id, state: slots[0], via: 'mcp', proven: true }, { issue: r.id, ...args })).text,
    }
  }

  test('she sees the choices, chooses, and the owner is told only when the issue changed by it', async () => {
    const d = await doors()
    const { conflicts: [c] } = await d.ask('conflicts', { issue: 1 })
    assert.deepEqual([c.label, c.fields, c.choices], ['A pergunta q7', [{ label: 'Resposta', standing: 'Sim, pode', written: 'Só depois da prova' }], ['keep', 'take']])
    const args = { issue: 1, conflict: c.id, choice: 'take', shown: c.shown }
    assert.equal((await d.ask('choose', { ...args, shown: 'outra coisa' }).catch((e) => e)).code, 'conflict-changed')
    assert.equal((await d.ask('choose', { ...args, choice: 'talvez' }).catch((e) => e)).code, 'bad-arg')
    d.told.length = 0
    const done = await d.ask('choose', args)
    assert.deepEqual([done.entries[0].act, done.entries[0].by, done.entries[0].item], ['choose', 'user', 'q7'])
    await new Promise((ok) => setImmediate(ok))
    assert.equal(d.told.length, 1)
    assert.match(d.told[0]!, /^b1: /)
    assert.deepEqual(await d.ask('conflicts', { issue: 1 }), { conflicts: [] })
    await even(d)
  })

  test('the one in the folder stays: nobody is told', async () => {
    const d = await doors()
    const { conflicts: [c] } = await d.ask('conflicts', { issue: d.id })
    d.told.length = 0
    await d.ask('choose', { issue: d.id, conflict: c.id, choice: 'keep', shown: c.shown })
    await new Promise((ok) => setImmediate(ok))
    assert.deepEqual(d.told, [])
    await even(d)
  })

  test('an agent knows a choice waits, in both ways of reading, and has no way to make it', async () => {
    const d = await doors()
    const LINE = 'Espera a escolha da pessoa: 1 versão escrita nesta máquina perdeu para a de outra máquina. Só ela escolhe, na tela da issue; até lá vale o que está aqui, e o trabalho segue.'
    for (const args of [{}, { all: true }]) assert.equal((await d.read(args)).split('\n').filter((l) => l === LINE).length, 1, JSON.stringify(args))
    assert.ok(!ISSUE_VERBS.some((v) => ['conflicts', 'choose'].includes(v.name)))
    const { conflicts: [c] } = await d.ask('conflicts', { issue: 1 })
    for (const client of ['cli', 'mcp', 'agent']) for (const name of ['conflicts', 'choose']) {
      assert.equal((await d.ask(name, { issue: 1, conflict: c.id, choice: 'keep', shown: c.shown }, client).catch((e) => e)).code, 'not-moderator', `${client} ${name}`)
    }
    await d.ask('choose', { issue: 1, conflict: c.id, choice: 'keep', shown: c.shown })
    for (const args of [{}, { all: true }]) assert.ok(!(await d.read(args)).includes('Espera a escolha'))
  })
})
