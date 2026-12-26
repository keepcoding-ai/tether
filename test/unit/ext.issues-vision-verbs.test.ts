// The vision through the verbs of `issues` (extensions/issues/vision-acts.ts, daemon/vision-view.ts over ops.ts): written by `create`
// and `set`, kept when the description is swapped, tied to the deliverables at the start of their `why`, read whole, and its topics
// as addresses. The record is real, in a temporary home; slots and delivery are fakes.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { VerbCaller, VerbContribution, VerbResult } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { parseTetherUrl } from '../../app/shared/tether-url.ts'
import { createNotifier } from '../../extensions/issues/daemon/notify.ts'
import type * as ops from '../../extensions/issues/daemon/ops.ts'
import { citedQuestions } from '../../extensions/issues/daemon/talk.ts'
import { registerIssueVerbs } from '../../extensions/issues/daemon/verbs.ts'
import { ready } from './issues-pass-rig.ts'
import { sectionOfId } from '../../extensions/issues/renderer/doc-rules.ts'
import { itemFacts, kindOf, quoteView } from '../../extensions/issues/renderer/quote-rules.ts'
import type { IssueDocument } from '../../extensions/issues/schema.ts'
import { bornDescription, changeBody, linkWhy } from '../../extensions/issues/vision-acts.ts'
import { readVision } from '../../extensions/issues/vision-rules.ts'
import { openIssuesStore, TRAVELS, writeDescription } from './issues-record.ts'
import { removeAll } from './temp-homes.ts'

const homes: string[] = []
after(() => removeAll(homes))

const slot = (slotId: string, name: string): SlotState => ({ slotId, name, kind: 'claude', cwd: 'C:/x', status: 'running' }) as unknown as SlotState
const SLOTS = [slot('a1', 'ana'), slot('b1', 'bia')]
const caller = (s: SlotState): VerbCaller => ({ slotId: s.slotId, state: s, via: 'mcp', proven: true })
const ANA = caller(SLOTS[0]!)
const BIA = caller(SLOTS[1]!)
const ID = 'i_0000000'
const ME = { id: 'a1', name: 'ana' }

async function bench() {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-vision-'))
  homes.push(home)
  let n = 0
  const delivered: { slot: string; body: string }[] = []
  const notifier = createNotifier({
    deliver: async (slotId, msg) => { delivered.push({ slot: slotId, body: msg.body }); return { id: `r${delivered.length}`, slotId, state: 'queued', at: '' } },
    pending: () => [], cancel: () => false,
  }, () => {})
  const ctx: ops.IssuesCtx = {
    store: openIssuesStore({ io: fsIo, home, random: () => (n++).toString(36).padStart(7, '0'), flushMs: 60_000 }),
    slots: { get: (id) => SLOTS.find((s) => s.slotId === id), list: () => SLOTS },
    channels: () => Promise.resolve({ nameOf: () => 'Guga' } as unknown as ops.ChannelsPort), notifier,
  }
  const verbs = new Map<string, VerbContribution>()
  registerIssueVerbs({ verbs: { register: (v) => { verbs.set(v.name, v); return { dispose: () => {} } }, instructions: () => ({ dispose: () => {} }) }, log: () => {} }, Promise.resolve(ctx))
  const call = async (name: string, args: Record<string, unknown>, who = ANA) => verbs.get(name)!.run(who, args) as Promise<VerbResult>
  const ok = async (name: string, args: Record<string, unknown>, who = ANA): Promise<string> => { const r = await call(name, args, who); assert.equal(r.isError, undefined, r.text); return r.text }
  const refused = async (name: string, args: Record<string, unknown>): Promise<string> => { const r = await call(name, args); assert.equal(r.isError, true, r.text); return r.text }
  const body = async (): Promise<string> => (await ctx.store.get(ID)).description
  const why = async (id: string): Promise<string | undefined> => (await ctx.store.get(ID)).doc.deliverables.find((d) => d.id === id)!.why
  const acts = async (): Promise<string[]> => (await ctx.store.activity(ID)).map((e) => e.text)
  const file = (name: string): string => join(home, 'issues', ID, name)
  return { home, ctx, call, ok, refused, body, why, acts, file, delivered, notifier }
}

const VISION = 'Como Guga eu quero ver a visão:\n- ler inteira\n- saber o que falta'
const BLOCK = '## Visão\n\nComo Guga eu quero ver a visão:\n- v1: ler inteira\n- v2: saber o que falta'
const topics = (t: string): string[] => (readVision(t)?.topics ?? []).map((x) => `${x.id} ${x.text}`)
const set = (before: string, vision: string, whys: string[] = []) => changeBody(before, { vision }, whys.map((why, i) => ({ id: `d${i + 1}`, why })))

describe('writing the vision', () => {
  test('create puts it above the description, with or without the title and the labels; a block in the description gives way', () => {
    const want = ['v1 ler inteira', 'v2 saber o que falta']
    assert.deepEqual(topics(bornDescription(undefined, VISION)), want)
    assert.equal(bornDescription(undefined, BLOCK), `${BLOCK}\n`)
    assert.equal(bornDescription('o pedido', BLOCK), `${BLOCK}\n\n## Descrição\n\no pedido`)
    assert.equal(bornDescription('## Visão\n\noutra\n\n## Pedido\n\nx', BLOCK), `${BLOCK}\n\n## Pedido\n\nx`)
    assert.equal(bornDescription('o pedido', undefined), 'o pedido')
    assert.equal(bornDescription('o pedido', ''), 'o pedido')
  })

  test('set: what did not come goes; the same text keeps its id; a label given is honoured; a new one goes above every id in use', () => {
    const r = set(`${BLOCK}\n- v3: abrir\n`, 'Como Guga eu quero ver a visão:\n- abrir\n- nova\n- v1: ler tudo', ['v7 | x', 'v2'])
    assert.deepEqual(topics(r.description), ['v3 abrir', 'v8 nova', 'v1 ler tudo'])
    assert.match(r.notes.join('\n'), /Tópicos da visão: v3, v8, v1\.\nSaíram da visão: v2 \(d2 servia a ele\)\./)
    assert.deepEqual(topics(set(`${BLOCK}\n`, 'f\n- v1: a\n- v5: b\n- c').description), ['v1 a', 'v5 b', 'v6 c'])
    assert.deepEqual(topics(set(`${BLOCK}\n- v4: z\n`, 'f\n- v3: volta\n- z').description), ['v3 volta', 'v4 z'], 'a number between two others')
    assert.deepEqual(topics(set('', '- um\n- dois').description), ['v1 um', 'v2 dois'])
    assert.deepEqual(topics(set('', '- um\n- v2: dois').description), ['v3 um', 'v2 dois'], 'above the labels of the text too')
  })

  test('a text that the topics quote is never taken for a label being written', () => {
    assert.deepEqual(topics(set(`${BLOCK}\n`, 'f\n- v1: a\n- v9: cita v900001: e\n  - v900001: sub\n- outra').description), ['v1 a', 'v9 cita v900001: e\n- v900001: sub', 'v10 outra'])
  })

  test('the other paragraphs stay when the text brings none, and the answer says so; they go when it brings its own', () => {
    const before = `${BLOCK}\n\n### Notas\n\nnão perder\n\n## Pedido\n\nresto\n`
    const r = set(before, 'nova frase\n- v1: ler inteira')
    assert.equal(r.description, '## Visão\n\nnova frase\n- v1: ler inteira\n\n### Notas\n\nnão perder\n\n## Pedido\n\nresto\n')
    assert.match(r.notes.join('\n'), /Os outros parágrafos da visão ficaram como estavam/)
    const own = set(before, 'nova frase\n\n- v1: ler inteira\n\noutro parágrafo')
    assert.equal(readVision(own.description)!.rest, 'outro parágrafo')
    assert.doesNotMatch(own.notes.join('\n'), /Os outros parágrafos/)
    assert.ok(own.description.endsWith('\n\n## Pedido\n\nresto\n'))
  })

  test('the same vision changes nothing, whatever its labels, title and line ends; only "" takes it away', () => {
    for (const same of [BLOCK, VISION, BLOCK.replace(/\n/g, '\r\n'), `${BLOCK}\n\n`]) assert.deepEqual([set(`${BLOCK}\n\n## P\n\nx`, same).words, set(`${BLOCK}\n\n## P\n\nx`, same).description], [undefined, `${BLOCK}\n\n## P\n\nx`])
    const gone = set(`${BLOCK}\n\n## P\n\nx`, '')
    assert.deepEqual([gone.description, gone.words], ['## P\n\nx', 'tirou a visão'])
    assert.match(gone.notes.join('\n'), /ficou sem visão/)
    for (const bad of ['## Visão', '## Visão\n\nf\n\n## Outra\n\nx', 'antes\n\n## Visão\n\nf', 'f\n- ok\n  ```\n  aberto']) assert.throws(() => set(`${BLOCK}\n\n## P\n\nx`, bad), /Nada foi gravado/, bad)
  })

  test('a description without a vision keeps it and says so; with one it changes it; with `vision` too, that one counts', () => {
    const before = `${BLOCK}\n\n## Descrição\n\nvelha\n`
    const kept = changeBody(before, { description: 'nova' }, [])
    assert.deepEqual([kept.description, kept.words], [`${BLOCK}\n\n## Descrição\n\nnova`, 'mudou a descrição'])
    assert.match(kept.notes.join(), /A visão foi mantida/)
    assert.equal(changeBody(before, { description: 'velha' }, []).words, undefined, 'the body as `read` shows it')
    const swapped = changeBody(before, { description: '## Visão\n\noutra\n\n## Descrição\n\nvelha\n', why: 'ele disse' }, [])
    assert.deepEqual([readVision(swapped.description)!.phrase, swapped.words], ['outra', 'mudou a visão: ele disse'])
    const both = changeBody(before, { description: '## Visão\n\nignorada\n\n## Descrição\n\nnova', vision: 'a boa\n- v2: saber o que falta' }, [])
    assert.deepEqual([both.description, both.words], ['## Visão\n\na boa\n- v2: saber o que falta\n\n## Descrição\n\nnova', 'mudou a visão e a descrição'])
    assert.equal(changeBody(before, { description: 'só isto', vision: '' }, []).description, 'só isto')
  })

  test('a description that brings only the title of the vision keeps it, like one without the block; with text it swaps the description', () => {
    const before = `${BLOCK}\n\n## Descrição\n\nvelha`
    const only = changeBody(before, { description: '## Visão\n' }, [])
    assert.deepEqual([only.description, readVision(only.description)!.phrase !== ''], [`${BLOCK}\n`, true])
    assert.ok(only.notes.some((n) => n.startsWith('A visão foi mantida')))
    const text = changeBody(before, { description: '## Visão\n\nnova' }, [])
    assert.equal(readVision(text.description)!.phrase, 'nova')
    const body = changeBody(before, { description: '## Visão\n\n## Descrição\n\nnova' }, [])
    assert.deepEqual([body.description, body.words], [`${BLOCK}\n\n## Descrição\n\nnova`, 'mudou a descrição'])
    assert.ok(body.notes.some((n) => n.startsWith('A visão foi mantida')))
  })

  test('a text with only the topics keeps the phrase and says so, with or without other paragraphs, and in a new description too', () => {
    const before = `${BLOCK}\n\n## Pedido\n\nresto\n`
    const says = /A frase da visão foi mantida, porque o texto veio sem ela; para tirá-la, tire a visão com `vision: ""` e escreva-a de novo sem a frase\./
    const only = set(before, '- v1: ler tudo')
    assert.deepEqual([only.description, only.words], ['## Visão\n\nComo Guga eu quero ver a visão:\n- v1: ler tudo\n\n## Pedido\n\nresto\n', 'mudou a visão'])
    const more = set(before, '- v1: ler tudo\n\noutro parágrafo')
    assert.deepEqual([readVision(more.description)!.phrase, topics(more.description), readVision(more.description)!.rest], ['Como Guga eu quero ver a visão:', ['v1 ler tudo'], 'outro parágrafo'])
    const body = changeBody(before, { description: '## Visão\n\n- v1: ler tudo\n\n## Novo\n\nx' }, [])
    assert.deepEqual([body.description, body.words], ['## Visão\n\nComo Guga eu quero ver a visão:\n\n- v1: ler tudo\n\n## Novo\n\nx', 'mudou a visão e a descrição'])
    for (const r of [only, more, body]) assert.match(r.notes.join('\n'), says)
    const same = set(before, '- ler inteira\n- saber o que falta')
    assert.deepEqual([same.description, same.words], [before, undefined])
    assert.match(same.notes.join('\n'), says)
    assert.doesNotMatch(set(before, 'frase nova\n- ler inteira').notes.join('\n'), /A frase da visão/)
  })

  test('taking the vision away says so, with the reason; written again without the phrase, it has none', async () => {
    const { ok, acts, body } = await bench()
    await ok('create', { title: 'A', vision: VISION, description: 'o pedido' })
    const kept = await ok('set', { issue: 1, vision: '- v1: ler tudo', why: 'w' })
    assert.match(kept, /mudou a visão: w\.\nA frase da visão foi mantida/)
    assert.match(await ok('set', { issue: 1, vision: '', why: 'ele quer só os tópicos' }), /tirou a visão: ele quer só os tópicos\.\nA issue ficou sem visão\./)
    assert.equal((await acts())[0], 'tirou a visão: ele quer só os tópicos')
    assert.doesNotMatch(await ok('set', { issue: 1, vision: '- ler tudo', why: 'w' }), /A frase/)
    assert.deepEqual([readVision(await body())!.phrase, topics(await body())], ['', ['v1 ler tudo']])
    assert.equal(changeBody(BLOCK, { vision: '', description: 'outra' }, []).words, 'tirou a visão e mudou a descrição')
  })

  test('the person takes the phrase out by leaving it out; an agent that leaves it out keeps it', async () => {
    const before = `${BLOCK}\n\n### Notas\n\nficam\n\n## Pedido\n\nresto\n`
    const own = changeBody(before, { vision: '- v1: ler tudo' }, [], true)
    assert.deepEqual([own.description, own.words], ['## Visão\n\n- v1: ler tudo\n\n### Notas\n\nficam\n\n## Pedido\n\nresto\n', 'mudou a visão'])
    assert.doesNotMatch(own.notes.join('\n'), /A frase/)
    const { ctx, ok, body } = await bench()
    const { setProperties } = await import('../../extensions/issues/daemon/ops.ts')
    await ok('create', { title: 'A', vision: VISION })
    await ok('set', { issue: 1, vision: '- v1: ler tudo', why: 'w' })
    assert.equal(readVision(await body())!.phrase, 'Como Guga eu quero ver a visão:')
    await setProperties(ctx, { id: 'user', name: 'Guga' }, { issue: 1, vision: '- v1: ler tudo\n- nova' })
    assert.deepEqual([readVision(await body())!.phrase, topics(await body())], ['', ['v1 ler tudo', 'v2 nova']])
  })

  test('CRLF: the file keeps its line ends, in the vision and around it', () => {
    const before = `${BLOCK}\n\n## Pedido\n\nresto\n`.replace(/\n/g, '\r\n')
    const r = set(before, 'frase\n- ler inteira\n- nova')
    assert.equal(r.description, '## Visão\r\n\r\nfrase\r\n- v1: ler inteira\r\n- v3: nova\r\n\r\n## Pedido\r\n\r\nresto\r\n')
    assert.ok(!/[^\r]\n/.test(changeBody(before, { description: 'a\r\nb' }, []).description))
  })

  test('`why` goes to the activity with the change, and is refused where no vision changes', async () => {
    const { ok, refused, acts, delivered, notifier } = await bench()
    await ok('create', { title: 'A', vision: VISION })
    await ok('set', { issue: 1, vision: 'outra\n- v1: ler inteira', why: 'ele corrigiu' }, BIA)
    assert.equal((await acts())[0], 'mudou a visão: ele corrigiu')
    await notifier.settled()
    assert.match(delivered.at(-1)!.body, /bia mudou a visão: ele corrigiu/)
    assert.match(await refused('set', { issue: 1, title: 'B', why: 'x' }), /why é o motivo de a visão mudar/)
    assert.match(await refused('set', { issue: 1, description: 'sem bloco', why: 'x' }), /why é o motivo/)
    const before = [(await acts()).length, delivered.length]
    assert.match(await ok('set', { issue: 1, vision: 'outra\n- v1: ler inteira', why: 'de novo' }, BIA), /nada mudou/)
    await notifier.settled()
    assert.deepEqual([(await acts()).length, delivered.length], before)
  })
})

describe('the topics of a deliverable', () => {
  test('linkWhy: topics keep the reason, a reason keeps the topics, and topics written in the why count as they came', () => {
    assert.equal(linkWhy('porque sim', { topics: ['v1', 'v3', 'v1'] }), 'v1, v3 | porque sim')
    assert.equal(linkWhy('v1 | porque sim', { topics: [] }), 'porque sim')
    assert.equal(linkWhy('v1', { topics: [] }), undefined)
    assert.equal(linkWhy('v1 | a', { why: 'b' }), 'v1 | b')
    assert.equal(linkWhy('v1 | a', { why: '' }), 'v1')
    assert.equal(linkWhy('v1 | a', { why: 'v2: b' }), 'v2: b')
    assert.equal(linkWhy('v1 | a', { why: 'b', topics: ['v2'] }), 'v2 | b')
    for (const free of ['|solto', 'v1 é o principal', 'v9']) assert.equal(linkWhy(undefined, { why: free }), free)
  })

  test('create, item, add and deliver tie them; nothing new is written in items.json', async () => {
    const { ok, why, acts, file, ctx } = await bench()
    await ok('create', { title: 'A', vision: VISION, plan: 'um', deliverables: [{ text: 'tela', description: 'abra', why: 'para ler', topics: ['v1'] }, { text: 'b', description: 'c', why: 'v2' }] })
    assert.deepEqual([await why('d2'), await why('d3')], ['v1 | para ler', 'v2'])
    await ok('item', { issue: 1, ids: ['d2', 'd3'], topics: ['v1', 'v2'] })
    assert.deepEqual([await why('d2'), await why('d3')], ['v1, v2 | para ler', 'v1, v2'])
    assert.equal((await acts())[0], 'ligou "b" a v1, v2 da visão')
    await ok('item', { issue: 1, ids: ['d2'], why: 'outro motivo' })
    assert.equal(await why('d2'), 'v1, v2 | outro motivo')
    assert.match(await ok('item', { issue: 1, ids: ['d2'], why: 'v1, v2: outro motivo' }), /nada mudou/)
    await ok('item', { issue: 1, ids: ['d2'], description: 'abra já' })
    assert.equal(await why('d2'), 'v1, v2 | outro motivo')
    await ok('item', { issue: 1, ids: ['d3'], topics: [] })
    assert.equal(await why('d3'), undefined)
    await ok('item', { issue: 1, add: { section: 'deliverables', text: 'c', topics: ['v2'] } })
    await ok('item', { issue: 1, add: { section: 'deliverables', text: 'd', passlist: ['e'] } })
    for (const item of ['d5', 'd2']) {
      await ready(ctx, ME, 1, item)
      await ok('deliver', { issue: 1, item, topics: ['v1'] })
    }
    assert.deepEqual([await why('d4'), await why('d5'), await why('d2')], ['v2', 'v1', 'v1 | outro motivo'])
    if (TRAVELS) return
    const items = JSON.parse(await readFile(file('items.json'), 'utf8')) as { deliverables: object[] }
    const known = new Set(['id', 'text', 'why', 'description', 'passlist', 'milestone', 'state', 'round', 'at', 'by', 'byName', 'updated', 'updatedBy', 'updatedByName', 'deliveredAt', 'deliveredBy', 'deliveredByName'])
    assert.deepEqual(items.deliverables.flatMap((d) => Object.keys(d)).filter((k) => !known.has(k)), [])
    assert.deepEqual(Object.keys(items).sort(), ['deliverables', 'dev', 'next', 'plan', 'questions', 'rev', 'updated', 'updatedBy', 'updatedByName', 'version', 'workflow', 'yours'])
  })

  test('a topic the vision has not, or topics on what is no deliverable, refuse the whole act', async () => {
    const { ok, refused, why, ctx } = await bench()
    assert.match(await refused('create', { title: 'A', vision: VISION, deliverables: [{ text: 'a', topics: ['v9'] }] }), /não tem v9; ela tem v1, v2/)
    assert.equal((await ctx.store.list()).total, 0)
    await ok('create', { title: 'A', vision: VISION, plan: 'um', deliverables: [{ text: 'a', why: 'v9 | livre' }] })
    assert.match(await refused('item', { issue: 1, ids: ['d2'], topics: ['v1', 'v7'], text: 'x' }), /não tem v7; ela tem v1, v2/)
    await ready(ctx, ME, 1, 'd2')
    assert.match(await refused('deliver', { issue: 1, item: 'd2', topics: ['v7'] }), /ela tem v1, v2/)
    assert.match(await refused('item', { issue: 1, ids: ['p1'], topics: ['v1'] }), /p1 \(plano\) não aceita topics/)
    assert.match(await refused('item', { issue: 1, add: { section: 'yours', text: 'x', topics: ['v1'] } }), /não aceita topics/)
    assert.match(await refused('item', { issue: 1, ids: ['d2'], topics: ['tela'] }), /esperado id de tópico da visão, como v1/)
    assert.equal(await why('d2'), 'v9 | livre')
    await ok('create', { title: 'B', deliverables: [{ text: 'a' }] })
    assert.match(await refused('item', { issue: 2, ids: ['d1'], topics: ['v1'] }), /ainda não tem tópicos/)
  })
})

describe('reading', () => {
  test('the short read and the whole one bring the vision whole, before the description, which is cut without it', async () => {
    const { ok, ctx } = await bench()
    const long = `${'muito texto '.repeat(60)}fim`
    await ok('create', { title: 'A', vision: `Como Guga eu quero\n- ${long}\n- saber`, description: 'y'.repeat(500), deliverables: [{ text: 'tela', why: 'para ler', topics: ['v1'] }, { text: 'solta' }] })
    await ready(ctx, ME, 1, 'd1')
    await ok('deliver', { issue: 1, item: 'd1' })
    const r = await ok('read', { issue: 1 })
    assert.ok(r.includes(`\nVisão: Como Guga eu quero\n  v1: ${long}\n  v2: saber\nTópicos sem entrega: v2\nEntregas fora da visão: d2\nDescrição: ${'y'.repeat(400)}… (500 caracteres`), r)
    assert.match(r, /d1 \[espera aval, rodada 1\] tela\n {6}serve a v1\n {6}motivo: para ler\n/)
    const all = await ok('read', { issue: 1, all: true })
    assert.ok(all.includes(`  v1: ${long}\n`) && all.includes(`Descrição:\n${'y'.repeat(500)}\n`))
    assert.doesNotMatch(all, /## Visão|## Descrição/)
    assert.match(await ok('read', { issue: 1, section: 'deliverables' }), /d1 .*\n {4}serve a v1\n {4}motivo: para ler/)
  })

  test('no vision: one line says how to write it; all covered: no line about what is missing', async () => {
    const { ok } = await bench()
    await ok('create', { title: 'A', description: 'só o pedido' })
    for (const all of [false, true]) assert.match(await ok('read', { issue: 1, all }), /\nVisão: ainda não está escrita; `issues_set` com `vision` a escreve\.\nDescrição:\s?só o pedido/)
    await ok('set', { issue: 1, vision: 'f\n- a' })
    await ok('item', { issue: 1, add: { section: 'deliverables', text: 'x', topics: ['v1'] } })
    assert.doesNotMatch(await ok('read', { issue: 1 }), /sem entrega|fora da visão|ainda não está escrita/)
  })

  test('a topic by its id brings its deliverables; one taken away leaves a fact, and the why as it was', async () => {
    const { ok, why } = await bench()
    await ok('create', { title: 'A', vision: VISION, deliverables: [{ text: 'tela', description: 'abra', topics: ['v2'], why: 'r' }] })
    assert.match(await ok('read', { issue: 1, item: 'v2' }), /\nv2: saber o que falta\nEntregas que servem a ele:\n {2}d1 \[por entregar\] tela\n/)
    assert.match(await ok('read', { issue: 1, item: 'v1' }), /\nv1: ler inteira\nAinda sem entregável\./)
    assert.match(await ok('read', { issue: 1, item: 'v9' }), /v9: não existe na visão da issue #1; ela tem v1, v2/)
    assert.match(await ok('set', { issue: 1, vision: 'f\n- v1: ler inteira', why: 'w' }), /Saíram da visão: v2 \(d1 servia a ele\)/)
    assert.equal(await why('d1'), 'v2 | r')
    assert.match(await ok('read', { issue: 1 }), /Entregas fora da visão: d1\nEntregas que citam um tópico que saiu da visão: d1 \(v2\)/)
    assert.match(await ok('set', { issue: 1, vision: 'f\n- v1: ler inteira\n- outro', why: 'w' }), /Tópicos da visão: v1, v3\./, 'v2 is not used again while a deliverable names it')
  })

  test('an issue written before: the block in the description and the "v1" in the why are read, and a write keeps the rest', async () => {
    const { ctx, ok, body, file, home } = await bench()
    await ok('create', { title: 'A', description: 'x', deliverables: [{ text: 'tela', description: 'abra', why: 'v1: porque' }] })
    const old = '## Visão\r\n\r\nComo Guga eu quero:\r\n\r\n- ler\r\n- ver\r\n\r\n## O pedido\r\n\r\ntexto da pessoa  \r\n'
    if (TRAVELS) writeDescription(home, ID, old)
    else {
      const md = await readFile(file('ISSUE.md'), 'utf8')
      await writeFile(file('ISSUE.md'), md.slice(0, md.lastIndexOf('x')) + old)
    }
    assert.equal((await ctx.store.get(ID)).description, old)
    const r = await ok('read', { issue: 1 })
    assert.match(r, /Visão: Como Guga eu quero:\n {2}v1: ler\n {2}v2: ver\nTópicos sem entrega: v2\nDescrição: ## O pedido/)
    assert.match(await ok('read', { issue: 1, item: 'd1' }), /serve a v1\n {4}motivo: porque/)
    await ok('set', { issue: 1, vision: 'Como Guga eu quero:\n- ver\n- ler\n- usar', why: 'w' })
    assert.equal(await body(), old.replace('- ler\r\n- ver', '- v2: ver\r\n- v1: ler\r\n- v3: usar'))
  })
})

describe('the address of a topic', () => {
  test('link checks that it exists; the verbs that change an item refuse it and say the way', async () => {
    const { ok, refused, ctx } = await bench()
    await ok('create', { title: 'A', vision: VISION, plan: 'um', deliverables: [{ text: 'a', description: 'b' }] })
    const url = `tether://issue/${ID}?item=v1`
    assert.ok((await ok('link', { issue: 1, item: 'v1' })).startsWith(url))
    assert.match(await ok('read', { issue: url }), /\nv1: ler inteira/)
    assert.match(await refused('link', { issue: 1, item: 'v9' }), /v9 não existe na visão/)
    const way = /v1 é um tópico da visão.*`set` com `vision`/
    for (const [verb, args] of [
      ['item', { ids: ['v1'], text: 'x' }], ['item', { ids: ['v1'], remove: true }], ['item', { ids: ['v1'], state: 'doing' }], ['resolve', { item: 'v1', answer: 'x' }],
      ['deliver', { item: 'v1' }], ['approve', { items: ['v1'], said: 'Guga, no chat' }], ['return', { item: 'v1', note: 'x', said: 'Guga, no chat' }], ['block', { item: 'v1', text: 'x' }], ['block', { item: 'v1', text: '' }],
    ] as const) assert.match(await refused(verb, { issue: 1, ...args }), way, verb)
    assert.equal((await ctx.store.get(ID)).doc.rev, 1)
  })

  test('nobody who maps an id by its letter throws on one', () => {
    const url = `tether://issue/${ID}?item=v1`
    assert.deepEqual(parseTetherUrl(url), { kind: 'issue', id: ID, item: 'v1' })
    assert.deepEqual(citedQuestions(`veja ${url} e tether://issue/${ID}?item=q2`), [`tether://issue/${ID}?item=q2`])
    assert.deepEqual([kindOf('v1'), sectionOfId('v1')], ['topic', undefined])
    const doc = { summary: { id: ID, number: 1, title: 'A' }, description: BLOCK, rev: 1, questions: [], plan: [], yours: [], deliverables: [] } as unknown as IssueDocument
    assert.deepEqual([itemFacts(doc, 'v1'), quoteView(doc, 'v1')], [{ kind: 'topic', part: 'Visão', state: 'sem entrega', text: 'ler inteira' }, { head: '#1 · v1', state: 'sem entrega', text: 'ler inteira', tip: 'ler inteira' }])
  })
})
