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
import { toolResultOf } from '../../src/daemon/door/mcp.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { ExtRequestContext } from '../../src/daemon/door/types.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { emitChanges } from '../../extensions/issues/daemon.ts'
import { inputSchemaOf, jsonSchemaOf } from '../../extensions/issues/daemon/json-schema.ts'
import { createNotifier, type Notifier } from '../../extensions/issues/daemon/notify.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { ACTIVITY_LINES, DEFAULT_DESCRIPTION, PLAN_LEGEND, SECTION_LINES } from '../../extensions/issues/daemon/read-view.ts'
import { ISSUE_REQUESTS, registerIssueRequests } from '../../extensions/issues/daemon/requests.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { INSTRUCTIONS, inputOf, ISSUE_VERBS, registerIssueVerbs, SUMMARY } from '../../extensions/issues/daemon/verbs.ts'
import { OUTLINE_HELP } from '../../extensions/issues/outline-rules.ts'
import { ARGS, type IssueEvent } from '../../extensions/issues/schema.ts'
import { blocking } from './issues-hold-fixture.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const slot = (slotId: string, name: string): SlotState => ({ slotId, name, kind: 'claude', cwd: 'C:/x', status: 'running' }) as unknown as SlotState
const SLOTS = [slot('a1', 'ana'), slot('b1', 'bia')]
const caller = (s: SlotState, proven = true): VerbCaller => ({ slotId: s.slotId, state: s, via: 'mcp', proven })
const ANA = caller(SLOTS[0]!)
const BIA = caller(SLOTS[1]!)

interface Bench { verbs: Map<string, VerbContribution>; ctx: ops.IssuesCtx; logs: string[]; notifier: Notifier; call(name: string, args: Record<string, unknown>, who?: VerbCaller): Promise<VerbResult>; delivered: { slot: string; body: string }[] }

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
    channels: () => Promise.resolve({ nameOf: () => 'Guga' } as unknown as ops.ChannelsPort), notifier,
  }
  const verbs = new Map<string, VerbContribution>()
  registerIssueVerbs({ verbs: { register: (v) => { verbs.set(v.name, v); return { dispose: () => {} } }, instructions: () => ({ dispose: () => {} }) }, log: (m) => logs.push(m) }, Promise.resolve(ctx))
  return { verbs, ctx, logs, delivered, notifier, call: async (name, args, who = ANA) => verbs.get(name)!.run(who, args) as Promise<VerbResult> }
}

const data = (r: VerbResult): Record<string, any> => r.data as Record<string, any>
const lines = (r: VerbResult): string[] => r.text.split('\n')

describe('the input schemas come from ARGS', () => {
  test('every verb has one, with the arguments of ARGS and the required ones of ARGS, and nothing else', () => {
    assert.deepEqual(ISSUE_VERBS.map((v) => v.name), ['create', 'list', 'read', 'set', 'channel', 'desk', 'plan', 'item', 'ask', 'resolve', 'deliver', 'pass', 'approve', 'return', 'close', 'reopen', 'suspend', 'hibernate', 'resume', 'block', 'workflow', 'resource', 'clean', 'attach', 'detach', 'link'])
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
    assert.deepEqual(jsonSchemaOf(ARGS.list.shape.stage), { type: 'array', items: { type: 'string', enum: ['planning', 'impeded', 'doing', 'presenting', 'closed'] } })
    assert.deepEqual(jsonSchemaOf(ARGS.read.shape.issue), { type: ['string', 'number'] })
    assert.deepEqual(jsonSchemaOf(ARGS.approve.shape.items), { type: 'array', items: { type: 'string' }, minItems: 1 })
    assert.deepEqual(jsonSchemaOf(ARGS.resolve.shape.reopen), { type: 'boolean', enum: [true] })
    assert.throws(() => inputSchemaOf(ARGS.close, { issue: 'x', nota: 'y' }), /"nota"/)
    assert.throws(() => jsonSchemaOf(z.date()), /ZodDate/)
  })

  test('set takes a started issue back to planning with started: false, refused while a step is doing; true is not accepted', async () => {
    assert.deepEqual(jsonSchemaOf(ARGS.set.shape.started), { type: 'boolean', enum: [false] })
    const { call } = await bench()
    await call('create', { title: 'A', plan: '> um' })
    assert.equal(data(await call('set', { issue: 1, started: true })).error, 'bad-arg')
    const refused = await call('set', { issue: 1, started: false })
    assert.equal(data(refused).error, 'bad-state')
    assert.match(refused.text, /há passo fazendo: p1 "um"/)
    await call('item', { issue: 1, ids: ['p1'], state: 'done' })
    assert.equal(data(await call('read', { issue: 1 })).summary.started, true)
    await call('set', { issue: 1, started: false })
    assert.equal(data(await call('read', { issue: 1 })).summary.started, false)
    assert.match((await call('read', { issue: 1, activity: true })).text, /voltou a issue a planejar/)
  })

  test('the plan verb carries the outline format, and the door instructions are a few short lines that do not push', () => {
    const plan = ISSUE_VERBS.find((v) => v.name === 'plan')!
    assert.ok(plan.description.includes(OUTLINE_HELP))
    const ls = INSTRUCTIONS.split('\n')
    assert.ok(ls.length >= 3 && ls.length <= 8, `${ls.length} lines`)
    assert.ok(ls.every((l) => l.length <= 170), 'short')
    assert.match(INSTRUCTIONS, /only when the person asks/)
    assert.doesNotMatch(INSTRUCTIONS, /WITHOUT BEING ASKED|ALWAYS|MUST/)
  })

  test('the plain read and the whole-issue read (`all`) of an open issue end with the line of the conductor for its owner only; item, section, activity and a closed issue do not', async () => {
    const LINE = 'Você é o regente desta issue: carregue a skill conduct-issue e parta da visão de quem a pediu; se ela não está escrita aqui, descubra-a antes dos entregáveis.'
    const { call } = await bench()
    await call('create', { title: 'A', plan: 'Marco\n  um', deliverables: [{ text: 'x', passlist: ['y'] }] })
    assert.equal(lines(await call('read', { issue: 1 })).at(-1), LINE)
    assert.doesNotMatch((await call('read', { issue: 1 }, BIA)).text, /conduct-issue/)
    assert.equal(lines(await call('read', { issue: 1, all: true })).at(-1), LINE)
    assert.doesNotMatch((await call('read', { issue: 1, all: true }, BIA)).text, /conduct-issue/)
    for (const args of [{ item: 'p1' }, { section: 'plan' }, { activity: true }]) assert.doesNotMatch((await call('read', { issue: 1, ...args })).text, /conduct-issue/, JSON.stringify(args))
    await call('close', { issue: 1 })
    assert.doesNotMatch((await call('read', { issue: 1 })).text, /conduct-issue/)
    assert.doesNotMatch((await call('read', { issue: 1, all: true })).text, /conduct-issue/)
  })

  test('create puts the vision of whom the issue is for at the start of the description, and the deliverables serve it', () => {
    const create = ISSUE_VERBS.find((v) => v.name === 'create')!
    assert.match(create.description, /vision of whom the issue is for/)
    assert.match(JSON.stringify(create.docs), /## Visão/)
    assert.match(JSON.stringify(create.docs), /serves/)
  })

  test('the summary line of the door says the owner is the conductor, names `tether:conduct-issue` before the manual `tether:issue`, and fits its 200 characters', () => {
    assert.ok(SUMMARY.length <= 200, `${SUMMARY.length} chars`)
    assert.match(SUMMARY, /If you own one, you are its conductor: load skill tether:conduct-issue first; tether:issue is the tool manual\./)
    assert.match(INSTRUCTIONS, /The owner answers for the issue from start to end/)
    assert.match(INSTRUCTIONS, /closes it once approved/)
  })

  test('the answer of create (to its owner) and of set (giving the issue to the caller) ends with the line of the conductor; nobody else gets it', async () => {
    const LINE = 'Você é o regente desta issue: carregue a skill conduct-issue e parta da visão de quem a pediu; se ela não está escrita aqui, descubra-a antes dos entregáveis.'
    const { call } = await bench()
    const mine = await call('create', { title: 'A' })
    assert.equal(lines(mine).at(-1), LINE)
    const given = await call('create', { title: 'B', owner: 'bia' })
    assert.doesNotMatch(given.text, /conduct-issue/)
    const toMe = await call('set', { issue: 2, owner: 'ana' })
    assert.equal(lines(toMe).at(-1), LINE)
    const toOther = await call('set', { issue: 1, owner: 'bia' })
    assert.doesNotMatch(toOther.text, /conduct-issue/)
    const retitle = await call('set', { issue: 2, title: 'B2' })
    assert.doesNotMatch(retitle.text, /conduct-issue/)
  })
})

describe('the acts answer briefly and refuse with a code', () => {
  test('create, plan, item, ask, deliver, approve and close: what changed, issue#N and the ids, never the plan', async () => {
    const { call } = await bench()
    const created = await call('create', { title: 'Relatório', description: 'o pedido', plan: 'Marco\n  um\n  dois', deliverables: [{ text: 'o pdf', passlist: ['abra o pdf'] }] })
    assert.equal(created.isError, undefined)
    assert.match(created.text, /^#1 \(i_0000000\) · rev 1: abriu a issue "Relatório"/)
    assert.deepEqual([data(created).number, data(created).issue, data(created).url], [1, 'i_0000000', 'tether://issue/i_0000000'])

    const planned = await call('plan', { issue: 1, outline: 'Outro marco\n  a\n  b | por quê' })
    assert.deepEqual(data(planned).items, ['p6', 'p7', 'p8'])
    assert.equal(lines(planned).length, 2)
    assert.doesNotMatch(planned.text, /por quê/)

    const doing = await call('item', { issue: '#1', ids: ['p2', 'p3'], state: 'doing' })
    assert.deepEqual([data(doing).items, data(doing).stage], [['p2', 'p3'], 'doing'])
    assert.equal(lines(doing).length, 2)
    const again = await call('item', { issue: 1, ids: ['p2'], state: 'doing' })
    assert.deepEqual([again.text, data(again).acted], ['#1 (i_0000000) · rev 3: nada mudou; já estava assim.', false])

    assert.deepEqual(data(await call('ask', { issue: 1, question: 'qual?', options: ['a', 'b'] })).items, ['q9'])
    assert.equal(data(await call('deliver', { issue: 1, item: 'd99' })).error, 'no-item')
    assert.deepEqual(data(await call('pass', { issue: 1, check: 'c5' })).items, ['d4'])
    const delivered = await call('deliver', { issue: 1, item: 'd4' })
    assert.match(delivered.text, /entregou "o pdf"\. Passou em 1 verificação/)

    const closed = await call('close', { issue: 1, note: 'feito' })
    assert.match(closed.text, /fechou a issue: feito/)
    assert.match(closed.text, /Fica em aberto: 1 pergunta em aberto: q9 "qual\?"/)
    assert.deepEqual(data(closed).open.questions, 1)
  })

  test('an error is the result of the verb with its code, the cause and the next step; a bad argument names the field', async () => {
    const { call } = await bench()
    await call('create', { title: 'A', deliverables: [{ text: 'x', passlist: ['y'] }] })
    const noIssue = await call('read', { issue: 9 })
    assert.deepEqual([noIssue.isError, data(noIssue).error], [true, 'no-issue'])
    assert.match(noIssue.text, /^no-issue: não existe a issue #9; veja as que existem com `list`/)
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

  test('a caller without the proof of identity is refused on a write; a read runs and leaves marked', async () => {
    const { call, logs, ctx } = await bench()
    const refused = await call('create', { title: 'A' }, caller(SLOTS[0]!, false))
    assert.deepEqual([refused.isError, data(refused).error, data(refused).proven], [true, 'not-proven', false])
    assert.match(logs.at(-1)!, /issues create recusado a a1: sem prova de identidade/)
    assert.equal((await ctx.store.list({ closed: true })).total, 0)
    const r = await call('list', {}, caller(SLOTS[0]!, false))
    assert.equal(r.isError, undefined, r.text)
    assert.match(r.text, /\(chamador sem prova de identidade\)$/)
    assert.equal(data(r).proven, false)
    assert.match(logs.at(-1)!, /issues list chamado por a1 sem prova de identidade/)
  })

  test('an impediment through the verb: refused with everything that is missing, checked against the other issues, read, changed and taken away', async () => {
    const { call, ctx } = await bench(() => new Date('2026-12-20T10:00:00.000Z'))
    await call('create', { title: 'A', plan: 'Marco\n  um' })
    await call('create', { title: 'B' })
    await call('create', { title: 'C' })
    await call('close', { issue: 3 })
    const bare = await call('item', { issue: 1, ids: ['p2'], state: 'blocked', why: 'falta algo' })
    assert.equal(data(bare).error, 'bad-hold')
    assert.match(bare.text, /p2 "um" não foi impedido.*Falta: reason .*; plan .*; wait .*Exemplo: issues_item \{"issue":"#1","ids":\["p2"\],"state":"blocked","hold":\{/)
    assert.equal((await ctx.store.get('i_0000000')).doc.plan[1]!.why, undefined, 'nothing was written')
    const hold = { reason: 'depende da B', plan: 'sigo quando ela fechar' }
    const tryWait = async (issue: string | number): Promise<string> => (await call('item', { issue: 1, ids: ['p2'], state: 'blocked', hold: { ...hold, wait: { issue } } })).text
    assert.match(await tryWait('#9'), /não existe a issue #9/)
    assert.match(await tryWait(1), /#1 é esta mesma issue/)
    assert.match(await tryWait('#3'), /#3 já está encerrada/)
    assert.match(await tryWait('B'), /não é uma referência de issue/)

    const ok = await call('item', { issue: 1, ids: ['p2'], state: 'blocked', hold: { ...hold, wait: { issue: '#2' } } })
    assert.match(ok.text, /marcou "um" como \S+: depende da B; espera a #2 fechar; rever até/)
    assert.match(ok.text, /Prazo para rever: .* \(sugerido: 1 dia\)/)
    assert.deepEqual([data(ok).hold.wait, data(ok).hold.review], [{ issue: 'i_0000001', number: 2 }, '2026-12-21T10:00:00.000Z'], 'by id, even when given as #N')
    for (const args of [{}, { item: 'p2' }, { section: 'plan' }, { all: true }]) assert.match((await call('read', { issue: 1, ...args })).text, /motivo: depende da B; espera a #2 fechar; rever até .*\n +saída: o agente resolve: sigo quando ela fechar\n +revisão: o tether chama o dono quando a #2 fechar, ou no prazo/, JSON.stringify(args))
    assert.equal(data(await call('read', { issue: 1 })).summary.hold.turn, 'issue')

    const later = await call('item', { issue: 1, ids: ['p2'], hold: { review: '3h' } })
    assert.match(later.text, /mudou o impedimento de "um" \(prazo\)/)
    assert.doesNotMatch(later.text, /sugerido/)
    for (const review of ['', null]) assert.match((await call('item', { issue: 1, ids: ['p2'], hold: { review } })).text, /o prazo se muda, não se tira/)
    const free = await call('item', { issue: 1, ids: ['p2'], state: 'doing' })
    assert.match(free.text, /marcou "um" como fazendo; estava \S+: depende da B; espera a #2 fechar; rever até/)
    assert.equal(data(await call('read', { issue: 1 })).summary.hold, undefined)
  })

  test('ask with holds: one call asks and blocks, says the deadline, and the tie reads on the question and on the step', async () => {
    const { call, ctx } = await bench(() => new Date('2026-12-20T10:00:00.000Z'))
    await call('create', { title: 'A', plan: 'Marco\n  um\n  dois' })
    for (const [args, error] of [[{ holds: 'p1' }, 'group-state'], [{ holds: 'p2', review: 'logo' }, 'bad-hold'], [{ review: '2h' }, 'bad-arg']] as const) assert.equal(data(await call('ask', { issue: 1, question: 'qual?', ...args })).error, error)
    const { doc } = await ctx.store.get('i_0000000')
    assert.deepEqual([doc.questions.length, doc.rev], [0, 1], 'nothing was written')

    const asked = await call('ask', { issue: 1, question: 'qual?', holds: 'p2' })
    assert.match(asked.text, /perguntou "qual\?"; marcou "um" como \S+: qual\?; espera a resposta de q4 "qual\?"/)
    assert.match(asked.text, /Prazo para rever: .* \(sugerido: 1 dia\); para mudar/)
    assert.deepEqual([data(asked).hold.wait, data(asked).rev], [{ question: 'q4' }, 2])
    assert.doesNotMatch((await call('ask', { issue: 1, question: 'e agora?', holds: 'p2' })).text, /sugerido/, 'the deadline it had')
    for (const args of [{}, { item: 'q5' }, { section: 'questions' }, { all: true }]) assert.match((await call('read', { issue: 1, ...args })).text, /q5 \[em aberto\] e agora\?\n +segura o passo p2 "um"/, JSON.stringify(args))
    assert.doesNotMatch((await call('read', { issue: 1, item: 'q4' })).text, /segura/)
    await call('resolve', { issue: 1, item: 'q5', answer: 'já' })
    assert.match((await call('read', { issue: 1, item: 'q5' })).text, /respondida.*\n.*já\n +segura o passo p2 "um"/)
    await call('item', { issue: 1, ids: ['p2'], state: 'doing' })
    assert.doesNotMatch((await call('read', { issue: 1, item: 'q5' })).text, /segura/)
  })

  test('the owner and whom the issue is for are told by the notifier, and the verb answers at once', async () => {
    const { call, delivered, notifier } = await bench()
    await call('create', { title: 'A', owner: 'bia', to: 'ana', deliverables: [{ text: 'x', passlist: ['y'] }] }, ANA)
    await call('pass', { issue: 1, check: 'c2' }, BIA)
    await call('deliver', { issue: 1, item: 'd1' }, BIA)
    await notifier.settled()
    assert.deepEqual(delivered.map((d) => d.slot), ['b1', 'a1'])
    assert.match(delivered[1]!.body, /d1: bia entregou/)
  })

  test('three checks passed one by one: delivery is refused naming the missing one; a return takes the marks off and it is refused again', async () => {
    const { call } = await bench()
    await call('create', { title: 'A', to: 'bia', deliverables: [{ text: 'Planta', description: 'a planta baixa', passlist: ['abre', 'tem escala', 'tem norte'] }] })
    const checks = async (): Promise<boolean[]> => (data(await call('read', { issue: 1, section: 'deliverables' })).deliverables[0].passlist as { passed?: unknown }[]).map((c) => c.passed !== undefined)
    const refusedNaming = async (...missing: string[]): Promise<void> => {
      const r = await call('deliver', { issue: 1, item: 'd1' })
      assert.equal(data(r).error, 'bad-state', r.text)
      assert.deepEqual([...r.text.matchAll(/(c\d+) "/g)].map((m) => m[1]), missing, r.text)
    }
    await refusedNaming('c2', 'c3', 'c4')
    for (const check of ['c2', 'c3']) assert.equal((await call('pass', { issue: 1, check })).isError, undefined)
    await refusedNaming('c4')
    await call('pass', { issue: 1, check: 'c3', passed: false })
    await refusedNaming('c3', 'c4')
    for (const check of ['c3', 'c4']) await call('pass', { issue: 1, check })
    assert.match((await call('deliver', { issue: 1, item: 'd1' })).text, /entregou "Planta"\. Passou em 3 verificações/)
    assert.equal(data(await call('pass', { issue: 1, check: 'c2', passed: false })).error, 'bad-state')
    await call('return', { issue: 1, item: 'd1', note: 'falta a cota' }, BIA)
    assert.deepEqual(await checks(), [false, false, false])
    await refusedNaming('c2', 'c3', 'c4')
  })
})

describe('read', () => {
  test('the default is cheap on a plan of 1,000 items, and says how to get the rest', async () => {
    const { call } = await bench()
    const outline = ['Marco A', ...Array.from({ length: 499 }, (_, i) => `  passo A${i} com um texto que ocupa uma linha inteira da tela | porque sim ${i}`), 'Marco B', ...Array.from({ length: 499 }, (_, i) => `  passo B${i}`)].join('\n')
    await call('create', { title: 'Grande', description: 'x'.repeat(5000), plan: outline, deliverables: [{ text: 'a', passlist: ['b'] }] })
    await call('item', { issue: 1, ids: ['p2'], state: 'done' })
    await call('item', { issue: 1, ids: ['p3', 'p4'], state: 'doing' })
    await call('item', { issue: 1, ...blocking('p502') })
    for (let i = 0; i < 30; i++) await call('ask', { issue: 1, question: `pergunta ${i} com algum texto` })
    const r = await call('read', { issue: 1 })
    const dataBytes = JSON.stringify(r.data).length
    console.log(`default read of a 1,000-item plan: text ${r.text.length} chars (${lines(r).length} lines), data ${dataBytes} bytes`)
    assert.ok(r.text.length < 12_000, `text is ${r.text.length}`)
    assert.ok(dataBytes < 2_000, `data is ${dataBytes}`)
    assert.ok(lines(r).length < 100)
    assert.match(r.text, /p502 ! passo B0\n +motivo: falta a chave; espera a internet voltar; rever até [\d/]+ [\d:]+\n +saída: o agente resolve: peço a chave e sigo\n +revisão: o tether chama o dono quando a internet voltar, que ele mesmo checa a cada 2 minutos, ou no prazo\n/, 'what is blocked comes before what only waits, with its impediment')
    assert.match(r.text, /^#1 "Grande" \(i_0000000\) · andando · rev \d+\n/)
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
    await call('create', { title: 'A', plan: 'Marco\n  um | porque', deliverables: [{ text: 'o pdf', passlist: ['abra'] }] })
    await call('ask', { issue: 1, question: 'qual?', detail: 'mais', options: ['a', 'b'] })
    assert.match((await call('read', { issue: 1, item: 'q5' })).text, /q5 \[em aberto\] qual\?\n {4}detalhe: mais\n {4}opções: a \| b/)
    assert.match((await call('read', { issue: 1, section: 'plan' })).text, /^#1 "A" \(i_0000000\) · rev 2\nplan:\np1 \. Marco\n {2}p2 \. um \| porque/)
    const act = await call('read', { issue: 1, activity: true })
    assert.match(act.text, /Atividade \(a mais nova primeiro\):\n.* ana q5: perguntou "qual\?"/)
    assert.ok(data(act).activity.length <= ACTIVITY_LINES)
    assert.match((await call('read', { issue: 'tether://issue/i_0000000?item=d3' })).text, /d3 \[por entregar\] o pdf\n {4}c4 \[por passar\] abra/)
    assert.match((await call('read', { issue: 1, item: 'p9' })).text, /p9: não existe na issue #1/)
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
      const r = await b.call('create', { title: m.title, tags: [m.tag], ...i % 2 === 0 ? { to: 'bia' } : {}, deliverables: [{ text: 'x', passlist: ['y'] }] }, who)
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
    assert.match(page.text, /^300 issues \(mostrando 50\)\. Por fase \(com os mesmos filtros\): planejando \d+, impedidas \d+, andando \d+, apresentando \d+, encerradas 250\./)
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
    // Passing a check is the agents' alone: the screen has no request for it.
    assert.deepEqual([...handlers.keys()].sort(), [...ISSUE_VERBS.map((v) => v.name).filter((n) => n !== 'pass'), 'activity', 'seen', 'vision-seen', 'vision-restore', 'conflicts', 'choose', 'path', 'discuss', 'desk-rehome'].sort())

    await call('create', { title: 'A', plan: 'um\ndois', deliverables: [{ text: 'o pdf', passlist: ['abra'] }] })
    const doc = await ask('read', { issue: 1 })
    assert.deepEqual(Object.keys(doc).sort(), ['attachments', 'deliverables', 'description', 'dev', 'plan', 'questions', 'rev', 'summary', 'used', 'workflow', 'yours'])
    assert.equal(doc.plan.length, 2)

    const asked = await ask('ask', { issue: 1, question: 'qual?' }, 'remote')
    assert.deepEqual([asked.items.map((i: { id: string }) => i.id), asked.entries[0].byName, asked.entries[0].by], [['q5'], 'Guga', 'user'])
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

describe('the text is all the agent sees (textComplete)', () => {
  const LEGEND = 'marcas: x feito, > fazendo, ! impedido, . a fazer, - deixado de lado'

  test('only list and read leave the data out of the MCP door; an act keeps text and JSON', async () => {
    const b = await bench()
    assert.deepEqual([...b.verbs.values()].filter((v) => v.textComplete).map((v) => v.name).sort(), ['list', 'read'])
    assert.equal(PLAN_LEGEND, LEGEND)
    await b.call('create', { title: 'A', plan: 'Marco\n  um' })
    for (const [name, args] of [['list', {}], ['read', { issue: 1 }]] as const) {
      const v = b.verbs.get(name)!
      const out = toolResultOf(await v.run(ANA, args) as VerbResult, v.outputSchema !== undefined, v.textComplete === true) as { content: unknown[] }
      assert.equal(out.content.length, 1, `${name}: only the text block`)
    }
    const ask = b.verbs.get('ask')!
    const act = toolResultOf(await ask.run(ANA, { issue: 1, question: 'qual?' }) as VerbResult, ask.outputSchema !== undefined, ask.textComplete === true) as { content: { text: string }[] }
    assert.equal(act.content.length, 2, 'an act: text and JSON')
    assert.equal(JSON.parse(act.content[1]!.text).number, 1)
  })

  test('list: number, id, stage, owner with id, what waits for the person and the next page, in the text', async () => {
    const b = await bench()
    for (let i = 0; i < 3; i++) await b.call('create', { title: `T${i}`, tags: ['x'], to: 'bia', deliverables: [{ text: 'a', passlist: ['b'] }] })
    await b.call('ask', { issue: 3, question: 'qual?' })
    await b.call('set', { issue: 2, owner: '' })
    const r = await b.call('list', { limit: 2 })
    assert.match(r.text, /^3 issues \(mostrando 2\)\. Por fase \(com os mesmos filtros\): planejando 3, impedidas 0, andando 0/)
    assert.match(r.text, /#3 \(i_0000002\) "T2" · planejando · dono ana \(a1\) · para bia \(b1\) · espera a pessoa: \d+ · x/)
    assert.match(r.text, /#2 \(i_0000001\) "T1" · planejando · dono ninguém · para bia \(b1\)/)
    assert.match(r.text, new RegExp(`Há mais: repita com cursor "${data(r).next}"`))
    const noName = await b.call('list', {})
    assert.doesNotMatch(noName.text, /ana \(a1\) \(a1\)/)
  })

  test('read: ids, states, owner and what was left out, with how to read it, in every form', async () => {
    const b = await bench()
    const { call } = b
    await call('create', { title: 'R', to: 'bia', plan: 'Marco\n  um | porque\n  dois', deliverables: [{ text: 'o pdf', passlist: ['abra'] }] })
    await call('item', { issue: 1, ids: ['p2'], state: 'doing' })
    const long = 'palavra '.repeat(55).trim()
    await ops.changeItems(b.ctx, { id: 'user', name: 'Guga' }, { issue: 1, add: { section: 'yours', text: long, why: long } } as never)
    for (let i = 0; i < SECTION_LINES + 5; i++) await call('ask', { issue: 1, question: `pergunta ${i}` })
    const def = await call('read', { issue: 1 })
    assert.match(def.text, /dono: ana \(a1\) · para: bia \(b1\)/)
    assert.match(def.text, /p1 > Marco/)
    assert.equal(def.text.split(LEGEND).length, 2, 'the legend, once')
    assert.match(def.text, /… e mais \d+ \(`read` com `section`\)/)
    const yoursId = (data(await call('read', { issue: 1, section: 'yours' })).yours[0] as { id: string }).id
    for (const args of [{ item: yoursId }, { section: 'yours' }, { all: true }]) {
      const r = await call('read', { issue: 1, ...args })
      assert.ok(r.text.includes(`${yoursId} [por fazer] ${long} | ${long}`), `yours whole in ${JSON.stringify(args)}`)
    }
    const qs = await call('read', { issue: 1, section: 'questions' })
    assert.match(qs.text, /… e mais 5 perguntas; peça um item pelo id \(`item`\) para ver o resto, ou `all`/)
    assert.doesNotMatch((await call('read', { issue: 1, all: true })).text, /peça um item pelo id \(`item`\) para ver o resto/)
    const dl = await call('read', { issue: 1, section: 'deliverables' })
    assert.match(dl.text, /d\d+ \[por entregar\] o pdf\n {4}c\d+ \[por passar\] abra/)
    const item = await call('read', { issue: 1, item: 'p1' })
    assert.match(item.text, /p1 > Marco\n {2}p2 > um \| porque|p1 > Marco/)
    assert.match(item.text, /\(fazendo; por ana em /)
    assert.equal(item.text.split(LEGEND).length, 2, 'item of the plan: the legend')
    assert.equal((await call('read', { issue: 1, section: 'plan' })).text.split(LEGEND).length, 2)
    const both = await call('read', { issue: 1, item: 'p1', section: 'plan' })
    assert.equal(both.text.split(LEGEND).length, 2, 'once per answer')
    assert.equal((await call('read', { issue: 1, all: true })).text.split(LEGEND).length, 2)
    for (const args of [{ item: 'q4' }, { section: 'questions' }, { section: 'yours' }, { section: 'deliverables' }, { activity: true }]) {
      assert.doesNotMatch((await call('read', { issue: 1, ...args })).text, /marcas:/, `no plan lines: no legend (${JSON.stringify(args)})`)
    }
    const act = await call('read', { issue: 1, activity: true })
    assert.match(act.text, /só as 30 mais novas/)
    const bare = await b.call('create', { title: 'sem plano' })
    assert.doesNotMatch((await call('read', { issue: data(bare).number })).text, /marcas:/)
  })
})
