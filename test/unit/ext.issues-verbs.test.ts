// The verbs and requests of `issues` (extensions/issues/daemon/verbs.ts, requests.ts over ops.ts): the input schemas come from
// ARGS, each act answers briefly, errors keep their code, the default read does not grow with the plan, and `list` pages over
// hundreds of issues with no repeat and no gap. The record is real, in a temporary home; slots and delivery are fakes.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import type { VerbCaller, VerbContribution, VerbResult } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { ExtRequestContext } from '../../src/daemon/door/types.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { emitChanges } from '../../extensions/issues/daemon.ts'
import { inputSchemaOf, jsonSchemaOf } from '../../extensions/issues/daemon/json-schema.ts'
import { createNotifier, type Notifier } from '../../extensions/issues/daemon/notify.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { ACTIVITY_LINES, DEFAULT_DESCRIPTION } from '../../extensions/issues/daemon/read-view.ts'
import { ISSUE_REQUESTS, registerIssueRequests } from '../../extensions/issues/daemon/requests.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { INSTRUCTIONS, inputOf, ISSUE_VERBS, registerIssueVerbs } from '../../extensions/issues/daemon/verbs.ts'
import { OUTLINE_HELP } from '../../extensions/issues/outline-rules.ts'
import { ARGS, type IssueEvent } from '../../extensions/issues/schema.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const slot = (slotId: string, name: string): SlotState => ({ slotId, name, kind: 'claude', cwd: 'C:/x', status: 'running' }) as unknown as SlotState
const SLOTS = [slot('a1', 'ana'), slot('b1', 'bia')]
// The CLI exit keeps `data` (`--json`), which these tests read; the MCP exit is text only and has its own test below.
const caller = (s: SlotState, proven = true, via: VerbCaller['via'] = 'cli'): VerbCaller => ({ slotId: s.slotId, state: s, via, proven })
const ANA = caller(SLOTS[0]!)
const BIA = caller(SLOTS[1]!)

interface Bench { ctx: ops.IssuesCtx; logs: string[]; notifier: Notifier; call(name: string, args: Record<string, unknown>, who?: VerbCaller): Promise<VerbResult>; delivered: { slot: string; body: string }[] }

/** A real record in a temporary home; `now` decides what the clock says at each act. */
async function bench(now: () => Date = () => new Date()): Promise<Bench> {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-verbs-'))
  homes.push(home)
  let n = 0
  const logs: string[] = []
  const delivered: { slot: string; body: string }[] = []
  const notifier = createNotifier({
    deliver: async (slotId, msg) => { delivered.push({ slot: slotId, body: msg.body }); return { id: `r${delivered.length}`, slotId, state: 'queued', at: '' } },
    pending: () => [], cancel: () => false,
  }, (m) => logs.push(m))
  const ctx: ops.IssuesCtx = {
    store: openIssuesStore({ io: fsIo, home, now, random: () => (n++).toString(36).padStart(7, '0'), flushMs: 60_000 }),
    slots: { get: (id) => SLOTS.find((s) => s.slotId === id), list: () => SLOTS },
    channels: () => Promise.resolve({ nameOf: () => 'Guga' }), notifier,
  }
  const verbs = new Map<string, VerbContribution>()
  registerIssueVerbs({ verbs: { register: (v) => { verbs.set(v.name, v); return { dispose: () => {} } }, instructions: () => ({ dispose: () => {} }) }, log: (m) => logs.push(m) }, Promise.resolve(ctx))
  return { ctx, logs, delivered, notifier, call: async (name, args, who = ANA) => verbs.get(name)!.run(who, args) as Promise<VerbResult> }
}

const data = (r: VerbResult): Record<string, any> => r.data as Record<string, any>
const lines = (r: VerbResult): string[] => r.text.split('\n')

describe('the input schemas come from ARGS', () => {
  test('every verb has one, with the arguments of ARGS and the required ones of ARGS, and nothing else', () => {
    assert.deepEqual(ISSUE_VERBS.map((v) => v.name), ['create', 'list', 'read', 'set', 'plan', 'item', 'ask', 'resolve', 'deliver', 'approve', 'return', 'close', 'reopen', 'link'])
    for (const def of ISSUE_VERBS) {
      const schema = inputOf(def) as { properties: Record<string, { type: unknown; description?: string }>; required?: string[] }
      const shape = ARGS[def.name].shape as Record<string, z.ZodTypeAny>
      assert.deepEqual(Object.keys(schema.properties), Object.keys(shape), def.name)
      assert.deepEqual(schema.required ?? [], Object.entries(shape).filter(([, s]) => !s.isOptional()).map(([k]) => k), def.name)
      for (const key of def.positional ?? []) assert.ok(key in shape, `${def.name}: positional ${key}`)
      // The CLI reads `type` to tell a flag from a value: it is there on every argument.
      for (const [key, prop] of Object.entries(schema.properties)) assert.ok(prop.type !== undefined, `${def.name}.${key}`)
    }
  })

  test('the shapes ARGS uses come out as JSON Schema; a description for an argument that does not exist is refused', () => {
    assert.deepEqual(jsonSchemaOf(ARGS.list.shape.limit), { type: 'integer', minimum: 1, maximum: 200 })
    assert.deepEqual(jsonSchemaOf(ARGS.list.shape.stage), { type: 'array', items: { type: 'string', enum: ['planning', 'doing', 'presenting', 'closed'] } })
    assert.deepEqual(jsonSchemaOf(ARGS.read.shape.issue), { type: ['string', 'number'] })
    assert.deepEqual(jsonSchemaOf(ARGS.approve.shape.items), { type: 'array', items: { type: 'string' }, minItems: 1 })
    assert.deepEqual(jsonSchemaOf(ARGS.resolve.shape.reopen), { type: 'boolean', enum: [true] })
    assert.throws(() => inputSchemaOf(ARGS.close, { issue: 'x', nota: 'y' }), /"nota"/)
    assert.throws(() => jsonSchemaOf(z.date()), /ZodDate/)
  })

  test('the plan verb carries the outline format, and the door instructions are 3 to 5 short lines that do not push', () => {
    const plan = ISSUE_VERBS.find((v) => v.name === 'plan')!
    assert.ok(plan.description.includes(OUTLINE_HELP))
    const ls = INSTRUCTIONS.split('\n')
    assert.ok(ls.length >= 3 && ls.length <= 5, `${ls.length} lines`)
    assert.ok(ls.every((l) => l.length <= 170), 'short')
    assert.match(INSTRUCTIONS, /only when the person asks/)
    assert.doesNotMatch(INSTRUCTIONS, /WITHOUT BEING ASKED|ALWAYS|MUST/)
  })
})

describe('the acts answer briefly and refuse with a code', () => {
  test('create, plan, item, ask, deliver, approve and close: what changed, issue#N and the ids, never the plan', async () => {
    const { call } = await bench()
    const created = await call('create', { title: 'Relatório', description: 'o pedido', plan: 'Marco\n  um\n  dois', deliverables: [{ text: 'o pdf', how: 'abra' }] })
    assert.equal(created.isError, undefined)
    assert.match(created.text, /^issue#1 \(i_0000000\) · rev 1: abriu a issue "Relatório"/)
    assert.deepEqual([data(created).number, data(created).issue, data(created).url], [1, 'i_0000000', 'tether://issue/i_0000000'])

    const planned = await call('plan', { issue: 1, outline: 'Outro marco\n  a\n  b | por quê' })
    assert.deepEqual(data(planned).items, ['p5', 'p6', 'p7'])
    assert.equal(lines(planned).length, 2)
    assert.doesNotMatch(planned.text, /por quê/)

    const doing = await call('item', { issue: '#1', ids: ['p2', 'p3'], state: 'doing' })
    assert.deepEqual([data(doing).items, data(doing).stage], [['p2', 'p3'], 'doing'])
    assert.equal(lines(doing).length, 2)
    const again = await call('item', { issue: 1, ids: ['p2'], state: 'doing' })
    assert.deepEqual([again.text, data(again).acted], ['issue#1 (i_0000000) · rev 3: nada mudou; já estava assim.', false])

    assert.deepEqual(data(await call('ask', { issue: 1, question: 'qual?', options: ['a', 'b'] })).items, ['q8'])
    assert.equal(data(await call('deliver', { issue: 1, item: 'd9', how: 'abra o pdf' })).error, 'no-item')
    const delivered = await call('deliver', { issue: 1, item: 'd4', how: 'abra o pdf' })
    assert.match(delivered.text, /entregou "o pdf"\. Como conferir: abra o pdf/)

    const closed = await call('close', { issue: 1, note: 'feito' })
    assert.match(closed.text, /fechou a issue: feito/)
    assert.match(closed.text, /Fica em aberto: 1 pergunta em aberto: q8 "qual\?"/)
    assert.deepEqual(data(closed).open.questions, 1)
  })

  test('an error is the result of the verb with its code, the cause and the next step; a bad argument names the field', async () => {
    const { call } = await bench()
    await call('create', { title: 'A', deliverables: [{ text: 'x', how: 'y' }] })
    const noIssue = await call('read', { issue: 9 })
    assert.deepEqual([noIssue.isError, data(noIssue).error], [true, 'no-issue'])
    assert.match(noIssue.text, /^no-issue: não existe issue#9; veja as que existem com `list`/)
    const badState = await call('approve', { issue: 1, items: ['d1'], said: 'Guga, no chat' })
    assert.equal(data(badState).error, 'bad-state')
    assert.match(badState.text, /d1 "x" está por entregar.*entregue com `deliver`/)
    const notTo = await call('approve', { issue: 1, items: ['d1'] }, BIA)
    assert.equal(data(notTo).error, 'not-to')
    const bad = await call('item', { issue: 1, ids: ['p1'], state: 'quase' })
    assert.equal(data(bad).error, 'bad-arg')
    assert.match(bad.text, /state: veio "quase", esperado um destes: planned, doing/)
    assert.equal(data(await call('read', { issue: 1, falta: 1 })).error, 'bad-arg')
    assert.equal(data(await call('ask', { issue: 1 })).error, 'bad-arg')
  })

  test('a caller without the proof of identity runs the same and leaves marked', async () => {
    const { call, logs } = await bench()
    const r = await call('create', { title: 'A' }, caller(SLOTS[0]!, false))
    assert.match(r.text, /\(chamador sem prova de identidade\)$/)
    assert.equal(data(r).proven, false)
    assert.match(logs.at(-1)!, /issues create chamado por a1 sem prova de identidade/)
  })

  test('the owner and whom the issue is for are told by the notifier, and the verb answers at once', async () => {
    const { call, delivered, notifier } = await bench()
    await call('create', { title: 'A', owner: 'bia', to: 'ana', deliverables: [{ text: 'x', how: 'y' }] }, ANA)
    await call('deliver', { issue: 1, item: 'd1', how: 'abra' }, BIA)
    await notifier.settled()
    assert.deepEqual(delivered.map((d) => d.slot), ['b1', 'a1'])
    assert.match(delivered[1]!.body, /d1: bia entregou/)
  })
})

describe('read', () => {
  test('the default is cheap on a plan of 1,000 items, and says how to get the rest', async () => {
    const { call } = await bench()
    const outline = ['Marco A', ...Array.from({ length: 499 }, (_, i) => `  passo A${i} com um texto que ocupa uma linha inteira da tela | porque sim ${i}`), 'Marco B', ...Array.from({ length: 499 }, (_, i) => `  passo B${i}`)].join('\n')
    await call('create', { title: 'Grande', description: 'x'.repeat(5000), plan: outline, deliverables: [{ text: 'a', how: 'b' }] })
    await call('item', { issue: 1, ids: ['p2'], state: 'done' })
    await call('item', { issue: 1, ids: ['p3', 'p4'], state: 'doing' })
    await call('item', { issue: 1, ids: ['p502'], state: 'blocked' })
    for (let i = 0; i < 30; i++) await call('ask', { issue: 1, question: `pergunta ${i} com algum texto` })
    const r = await call('read', { issue: 1 })
    const dataBytes = JSON.stringify(r.data).length
    console.log(`default read of a 1,000-item plan: text ${r.text.length} chars (${lines(r).length} lines), data ${dataBytes} bytes`)
    assert.ok(r.text.length < 12_000, `text is ${r.text.length}`)
    assert.ok(dataBytes < 2_000, `data is ${dataBytes}`)
    assert.ok(lines(r).length < 100)
    assert.match(r.text, /p502 ! passo B0/, 'what is blocked comes before what only waits')
    assert.match(r.text, /^issue#1 "Grande" \(i_0000000\) · fazendo · rev \d+\n/)
    assert.match(r.text, new RegExp(`Descrição: x{${DEFAULT_DESCRIPTION}}… \\(5000 caracteres`))
    assert.match(r.text, /Espera pela pessoa \(perguntas\):[\s\S]*… e mais 20/)
    assert.match(r.text, /… e mais \d+ linhas aqui; `read` com `item` p1 mostra o ramo/)
    assert.match(r.text, /Ver mais com `read`: item/)
    assert.match(r.text, /p501 ! Marco B/, 'a blocked milestone shows')
    // The same plan read apart: a branch, a section, everything.
    const branch = await call('read', { issue: 1, item: 'p1' })
    assert.ok(lines(branch).length <= 305 && /… e mais 200 linhas/.test(branch.text), `${lines(branch).length} lines`)
    assert.match((await call('read', { issue: 1, item: 'p503' })).text, /\np503 \. passo B1\n\(a fazer · dentro de p501;/)
    assert.equal(lines(await call('read', { issue: 1, all: true })).length > 1000, true)
  })

  test('item, section and activity answer apart; a link brings its item', async () => {
    const { call } = await bench()
    await call('create', { title: 'A', plan: 'Marco\n  um | porque', deliverables: [{ text: 'o pdf', how: 'abra' }] })
    await call('ask', { issue: 1, question: 'qual?', detail: 'mais', options: ['a', 'b'] })
    assert.match((await call('read', { issue: 1, item: 'q4' })).text, /q4 \[em aberto\] qual\?\n {4}detalhe: mais\n {4}opções: a \| b/)
    assert.match((await call('read', { issue: 1, section: 'plan' })).text, /^issue#1 "A" \(i_0000000\) · rev 2\nplan:\np1 \. Marco\n {2}p2 \. um \| porque/)
    const act = await call('read', { issue: 1, activity: true })
    assert.match(act.text, /Atividade \(a mais nova primeiro\):\n.* ana q4: perguntou "qual\?"/)
    assert.ok(data(act).activity.length <= ACTIVITY_LINES)
    assert.match((await call('read', { issue: 'tether://issue/i_0000000?item=d3' })).text, /d3 \[por entregar\] o pdf\n {4}como conferir: abra/)
    assert.match((await call('read', { issue: 1, item: 'p9' })).text, /p9: não existe na issue#1/)
    assert.equal(data(await call('link', { issue: 1, item: 'p2' })).url, 'tether://issue/i_0000000?item=p2')
  })
})

describe('list', () => {
  interface Made { id: string; title: string; tag: string; to: string; owner: string; open: boolean; asks: boolean }
  /** 300 issues (the clock moves every third act, so that many share an `updated`), the first 250 closed. */
  async function crowd(): Promise<{ b: Bench; made: Made[] }> {
    let acts = 0
    const b = await bench(() => new Date(Date.UTC(2026, 11, 1) + Math.floor(acts++ / 3) * 1000))
    const made: Made[] = []
    for (let i = 0; i < 300; i++) {
      const who = i % 3 === 0 ? ANA : BIA
      const m = { title: `Assunto ${i} ${i % 7 === 0 ? 'loja' : 'site'}`, tag: i % 5 === 0 ? 'urgente' : 'normal', to: i % 2 === 0 ? 'b1' : 'user', owner: who.slotId, open: i >= 250, asks: i % 6 === 0 }
      const r = await b.call('create', { title: m.title, tags: [m.tag], ...i % 2 === 0 ? { to: 'bia' } : {}, deliverables: [{ text: 'x', how: 'y' }] }, who)
      if (m.asks) await b.call('ask', { issue: i + 1, question: 'qual?' }, who)
      if (!m.open) await b.call('close', { issue: i + 1 }, ANA)
      made.push({ id: data(r).issue as string, ...m })
    }
    return { b, made }
  }

  /** Every page of a query, following `next`. */
  async function walk(b: Bench, query: Record<string, unknown>, limit: number): Promise<{ ids: string[]; pages: number; first: Record<string, any> }> {
    const ids: string[] = []
    let cursor: string | undefined
    let pages = 0
    let first: Record<string, any> | undefined
    do {
      const r = await b.call('list', { ...query, limit, ...cursor ? { cursor } : {} })
      assert.equal(r.isError, undefined, r.text)
      first ??= data(r)
      ids.push(...(data(r).issues as { id: string }[]).map((i) => i.id))
      cursor = data(r).next
      pages++
      assert.ok(pages < 500, 'the walk ends')
    } while (cursor)
    return { ids, pages, first: first! }
  }

  test('300 issues, 50 open: the pages have no repeat and no gap, and the counts and the total are right', async () => {
    const { b, made } = await crowd()
    const open = made.filter((m) => m.open).map((m) => m.id)
    const mine = await walk(b, {}, 20)
    assert.equal(mine.ids.length, 50)
    assert.deepEqual([...mine.ids].sort(), [...open].sort())
    assert.equal(new Set(mine.ids).size, 50)
    assert.deepEqual([mine.first.total, mine.first.counts.closed, mine.pages], [50, 250, 3])

    for (const limit of [1, 7, 50, 200]) {
      const every = await walk(b, { closed: true }, limit)
      assert.equal(every.ids.length, 300, `limit ${limit}`)
      assert.deepEqual([...every.ids].sort(), made.map((m) => m.id).sort(), `limit ${limit}: no gap, no repeat`)
      assert.equal(every.first.total, 300)
    }
    // Newest change first: the same order on any page size.
    const a = await walk(b, { closed: true }, 7)
    const c = await walk(b, { closed: true }, 200)
    assert.deepEqual(a.ids, c.ids)
    const page = await b.call('list', { closed: true })
    assert.equal(lines(page).length, 1 + 50 + 1, 'the default page is 50 lines, the total and the way on')
    assert.match(page.text, /^300 issues \(mostrando 50\)\. Por fase \(com os mesmos filtros\): planejando \d+, fazendo \d+, apresentando \d+, fechadas 250\./)
    assert.match(lines(page).at(-1)!, /^Há mais: repita com cursor "/)
  })

  test('text search, filters and counts by stage over the crowd', async () => {
    const { b, made } = await crowd()
    const expect = (keep: (m: Made, i: number) => boolean): string[] => made.filter(keep).map((m) => m.id).sort()
    const got = async (query: object): Promise<string[]> => (await walk(b, { closed: true, ...query }, 13)).ids.sort()
    assert.deepEqual(await got({ text: 'LOJA' }), expect((m) => m.title.endsWith('loja')))
    assert.equal((await got({ text: 'LOJA' })).length, 43)
    // Every word is somewhere in the issue's number, title, tags or owner: 296 is in the title of #297 and in the number of #296.
    const words = (text: string) => (m: Made, i: number): boolean => text.split(' ').every((w) => `issue#${i + 1} ${m.title} ${m.tag} ${m.owner === 'a1' ? 'ana' : 'bia'}`.toLowerCase().includes(w))
    assert.deepEqual(await got({ text: 'assunto 296 site' }), expect(words('assunto 296 site')))
    assert.deepEqual((await got({ text: 'assunto 296 site' })).length, 2)
    assert.deepEqual(await got({ text: 'issue#42' }), expect((_m, i) => i === 41))
    assert.deepEqual(await got({ tag: 'URGENTE' }), expect((m) => m.tag === 'urgente'))
    assert.deepEqual(await got({ to: 'bia' }), expect((m) => m.to === 'b1'))
    assert.deepEqual(await got({ owner: 'ana' }), expect((m) => m.owner === 'a1'))
    assert.deepEqual(await got({ owner: 'ana', to: 'bia', tag: 'urgente', text: 'loja' }), expect((m, i) => m.owner === 'a1' && m.to === 'b1' && m.tag === 'urgente' && i % 7 === 0))
    assert.deepEqual((await walk(b, { text: 'assunto 14 site' }, 10)).ids, [], 'it is closed: not without `closed`')

    const withYou = await walk(b, { with_you: true }, 10)
    assert.deepEqual(withYou.ids.sort(), expect((m) => m.open && m.asks))
    const closed = await walk(b, { stage: ['closed'] }, 40)
    assert.deepEqual([closed.ids.length, closed.first.total, closed.first.counts.closed], [250, 250, 250])
    // The counts keep every stage under the same filters, whatever stages are asked.
    const some = await walk(b, { stage: ['planning'], tag: 'urgente' }, 40)
    assert.equal(some.first.counts.closed, made.filter((m) => m.tag === 'urgente' && !m.open).length)
    assert.equal(Object.values(some.first.counts as Record<string, number>).reduce((x, y) => x + y, 0), made.filter((m) => m.tag === 'urgente').length)
    const bad = await b.call('list', { cursor: 'qualquer coisa' })
    assert.deepEqual([bad.isError, data(bad).error], [true, 'bad-arg'])
  })
})

describe('the requests of the screen', () => {
  const handlers = new Map<string, (args: unknown, ctx: ExtRequestContext) => Promise<unknown>>()
  const reqApi = { requests: { handle: (name: string, fn: (args: unknown, ctx: ExtRequestContext) => Promise<unknown>) => { handlers.set(name, fn); return { dispose: () => handlers.delete(name) } } } }
  const ask = (name: string, args: unknown, client: string | undefined | null = 'app'): Promise<any> => handlers.get(name)!(args, { client: client ?? undefined })

  test('the verbs\' operations with the person as the author, plus read (the whole document) and activity', async () => {
    const { ctx, call } = await bench()
    registerIssueRequests(reqApi as never, Promise.resolve(ctx))
    assert.deepEqual([...handlers.keys()].sort(), ISSUE_REQUESTS.map(([n]) => n).sort())
    assert.deepEqual([...handlers.keys()].sort(), [...ISSUE_VERBS.map((v) => v.name), 'activity'].sort())

    await call('create', { title: 'A', plan: 'um\ndois', deliverables: [{ text: 'o pdf', how: 'abra' }] })
    const doc = await ask('read', { issue: 1 })
    assert.deepEqual(Object.keys(doc).sort(), ['deliverables', 'description', 'plan', 'questions', 'rev', 'summary', 'yours'])
    assert.equal(doc.plan.length, 2)

    const asked = await ask('ask', { issue: 1, question: 'qual?' }, 'remote')
    assert.deepEqual([asked.items.map((i: { id: string }) => i.id), asked.entries[0].byName, asked.entries[0].by], [['q4'], 'Guga', 'user'])
    const act = await ask('activity', { issue: 1, limit: 2 })
    assert.deepEqual(act.map((e: { act: string }) => e.act), ['add', 'add'])
    assert.equal(act.length, 2)
    const page = await ask('list', {})
    assert.deepEqual([page.total, page.issues[0].withYou], [1, 1])
    assert.equal((await ask('item', { issue: 1, ids: ['p1'], state: 'doing' }).catch((e) => e)).code, 'agent-only')
    assert.equal((await ask('link', { issue: 1 })).url, 'tether://issue/i_0000000')
    assert.equal((await ask('read', {}).catch((e) => e)).code, 'bad-arg')
  })

  test('only the person\'s clients ask: any other is not-moderator, whatever the request', async () => {
    const { ctx } = await bench()
    registerIssueRequests(reqApi as never, Promise.resolve(ctx))
    for (const client of [null, 'cli', 'mcp', 'agent']) {
      for (const name of ['read', 'list', 'create']) assert.equal((await ask(name, { title: 'x', issue: 1 }, client).catch((e) => e)).code, 'not-moderator', `${client} ${name}`)
    }
  })

  test('the store\'s change leaves as the event `issue`, and what disposes it stops', async () => {
    const { ctx, call } = await bench()
    const events: { name: string; payload: IssueEvent }[] = []
    const off = emitChanges({ events: { emit: (name: string, payload: unknown) => { events.push({ name, payload: payload as IssueEvent }) } } } as never, ctx.store)
    await call('create', { title: 'A', plan: 'um' })
    await call('item', { issue: 1, ids: ['p1'], state: 'doing' })
    assert.deepEqual(events.map((e) => [e.name, e.payload.rev, e.payload.items?.map((i) => i.id) ?? null]), [['issue', 1, null], ['issue', 2, ['p1']]])
    off()
    await call('close', { issue: 1 })
    assert.equal(events.length, 2)
  })
})

describe('over MCP the answer is the text alone (Claude Code shows the model only structuredContent)', () => {
  test('every verb answers text without data, carrying the ids, description, url, cursor and error code; the CLI keeps data', async () => {
    const { call } = await bench()
    const mcp = caller(SLOTS[0]!, true, 'mcp')
    const noData = (r: VerbResult): VerbResult => { assert.equal('data' in r, false); return r }
    const created = noData(await call('create', { title: 'Rel', description: 'o pedido inteiro', plan: 'M\n  um', deliverables: [{ text: 'pdf', how: 'abra' }] }, mcp))
    assert.match(created.text, /issue#1 \(i_0000000\)/)
    assert.match(created.text, /Itens: .*p1/)
    assert.match(created.text, /tether:\/\/issue\/i_0000000/)
    const read = noData(await call('read', { issue: 1 }, mcp))
    assert.match(read.text, /o pedido inteiro/)
    assert.match(noData(await call('read', { issue: 1, all: true }, mcp)).text, /o pedido inteiro/)
    assert.match(noData(await call('read', { issue: 1, activity: true }, mcp)).text, /Atividade/)
    const list = noData(await call('list', { limit: 1 }, mcp))
    assert.match(list.text, /issue#1 \(i_0000000\)/)
    await call('create', { title: 'Dois' }, mcp)
    assert.match(noData(await call('list', { limit: 1 }, mcp)).text, /cursor "/)
    assert.match(noData(await call('ask', { issue: 1, question: 'qual?' }, mcp)).text, /Itens: q\d+/)
    assert.match(noData(await call('close', { issue: 1 }, mcp)).text, /rev \d+.*Fica em aberto: .*q\d+/s)
    assert.match(noData(await call('link', { issue: 1 }, mcp)).text, /tether:\/\/issue\/i_0000000/)
    const err = noData(await call('read', { issue: 9 }, mcp))
    assert.deepEqual([err.isError, err.text.slice(0, 9)], [true, 'no-issue:'])
    const unproven = noData(await call('read', { issue: 1 }, caller(SLOTS[0]!, false, 'mcp')))
    assert.match(unproven.text, /\(chamador sem prova de identidade\)$/)
  })
  test('through the CLI `data` is intact and read carries the description (cut by default, whole with all)', async () => {
    const { call } = await bench()
    const long = 'x'.repeat(500)
    await call('create', { title: 'Rel', description: long })
    assert.equal(data(await call('read', { issue: 1, all: true })).description, long)
    const cut = data(await call('read', { issue: 1 })).description as string
    assert.ok(cut.length < long.length && cut.startsWith('xxx'))
    assert.equal(data(await call('read', { issue: 1 })).number, 1)
  })
})
