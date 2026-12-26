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
import type { Channel } from '../../extensions/channels/rules.ts'
import { IssueError } from '../../extensions/issues/rules.ts'
import { openIssuesStore } from './issues-record.ts'
import { removeAll } from './temp-homes.ts'

const homes: string[] = []
after(() => removeAll(homes))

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

/** The channels as the issues use them: a few rooms, the owners' joins and the tether's lines, recorded. */
function fakeChannels(rooms: Record<string, { name: string; closed?: boolean }>) {
  const joins: string[] = []
  const said: { id: string; body: string; to?: string; forAgent?: string }[] = []
  const refuse = { join: undefined as string | undefined }
  const chan = (id: string): Channel | undefined => (rooms[id] ? ({ id, name: rooms[id]!.name, ...(rooms[id]!.closed ? { closed: { at: '' } } : {}) } as unknown as Channel) : undefined)
  const port = {
    nameOf: () => 'Guga',
    store: { get: chan, findOpen: (name: string) => chan(Object.keys(rooms).find((id) => rooms[id]!.name === name && !rooms[id]!.closed) ?? '') },
    join: async (who: string, id: string) => (refuse.join ? { ok: false, error: refuse.join } : (joins.push(`${who}@${id}`), { ok: true })),
    system: { say: async (id: string, i: { body: string; to?: string; forAgent?: string }) => { said.push({ id, body: i.body, ...(i.to ? { to: i.to } : {}), ...(i.forAgent ? { forAgent: i.forAgent } : {}) }); return { ok: true } } },
  } as unknown as ops.ChannelsPort
  return { port, joins, said, refuse }
}

async function bench(channels?: ops.ChannelsPort) {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-ops-'))
  homes.push(home)
  let n = 0
  const logs: string[] = []
  const delivery = fakeDelivery()
  const notifier: Notifier = createNotifier(delivery.port, (m) => logs.push(m))
  const ctx: ops.IssuesCtx = {
    store: openIssuesStore({ io: fsIo, home, random: () => (n++).toString(36).padStart(7, '0') }),
    slots: { get: (id) => SLOTS.find((s) => s.slotId === id), list: () => SLOTS },
    channels: () => (channels ? Promise.resolve(channels) : Promise.resolve({ nameOf: () => 'Guga' } as unknown as ops.ChannelsPort)), notifier,
  }
  return { ctx, delivery, notifier, logs }
}

/** A new deliverable with one check, passed and delivered; answers the delivery. */
async function deliverNew(ctx: ops.IssuesCtx, text: string, milestone?: string) {
  const made = await ops.changeItems(ctx, ANA, { issue: 1, add: { section: 'deliverables', text, passlist: ['abra'], ...(milestone ? { milestone } : {}) } })
  const { id, passlist } = made.items[0] as { id: string; passlist: { id: string }[] }
  await ops.passItem(ctx, ANA, { issue: 1, check: passlist[0]!.id })
  return ops.deliverItem(ctx, ANA, { issue: 1, item: id })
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
    await assert.rejects(ops.readDocument(ctx, 7), code('no-issue', /a issue #7/))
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
    assert.equal((await deliverNew(ctx, 'a tela', 'p1')).summary.withYou, 1)
    const back = await ops.returnItem(ctx, GUGA, { issue: 1, item: 'd5', note: 'falta o rodapé' })
    assert.deepEqual([back.summary.stage, back.items.map((i) => i.id)], ['doing', ['p7', 'd5']])
    await assert.rejects(ops.deliverItem(ctx, ANA, { issue: 1, item: 'd5' }), code('bad-state', /c6 "abra"/))
    await ops.passItem(ctx, ANA, { issue: 1, check: 'c6' })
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

  test('a check taken out of a passlist is whole in the activity, up to the longest it may be', async () => {
    const { ctx } = await bench()
    const text = `${'palavra '.repeat(62)}fim!`
    assert.equal(text.length, 500)
    await ops.createIssue(ctx, ANA, { title: 'A', deliverables: [{ text: 'o pdf', passlist: [text, 'abra'] }] })
    const [d] = (await ops.readDocument(ctx, 1)).deliverables
    await ops.changeItems(ctx, ANA, { issue: 1, ids: [d!.passlist[0]!.id], remove: true })
    assert.deepEqual((await ops.readDocument(ctx, 1)).deliverables[0]!.passlist.map((c) => c.text), ['abra'])
    assert.ok((await ops.readActivity(ctx, { issue: 1 })).some((e) => e.text === `tirou da passlist de "o pdf" a verificação ${d!.passlist[0]!.id} "${text}"`))
  })

  test('the owner is told of what others decide, in one waiting notice; whoever acts is not', async () => {
    const { ctx, delivery, notifier } = await bench()
    const told = async (): Promise<string[][]> => { await notifier.settled(); return words(delivery.waiting()) }
    await ops.createIssue(ctx, GUGA, { title: 'Deploy', owner: 'ana' })
    assert.match((await told())[0]![0]!, /^#1 "Deploy": Guga passou a issue para você → issues_read/)
    delivery.arrive()

    await ops.ask(ctx, ANA, { issue: 1, question: 'qual?' })
    await deliverNew(ctx, 'a tela')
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

  test('the person answering again over an agent\'s answer is one write and one line to the owner', async () => {
    const { ctx, delivery, notifier } = await bench()
    await ops.createIssue(ctx, ANA, { title: 'Deploy' })
    await ops.ask(ctx, ANA, { issue: 1, question: 'onde?' })
    await ops.resolve(ctx, ANA, { issue: 1, item: 'q1', answer: 'aqui' })
    const before = (await ops.readDocument(ctx, 1)).rev
    const r = await ops.resolve(ctx, GUGA, { issue: 1, item: 'q1', answer: 'lá', reopen: true })
    assert.deepEqual([r.rev, r.entries.length], [before + 1, 1])
    await notifier.settled()
    assert.equal(delivery.sent.length, 1)
    assert.match(delivery.sent[0]!.msg.body, /^#1 "Deploy" q1: Guga respondeu de novo a pergunta "onde\?", no lugar da resposta de ana: lá → [^\n]*$/)
    assert.equal((await ops.readDocument(ctx, 1)).questions[0]!.answer, 'lá')
    await assert.rejects(ops.resolve(ctx, ANA, { issue: 1, item: 'q1', answer: 'x', reopen: true }), /se contradizem/)
  })

  test('the agent the issue is for hears of a delivery, with how many checks passed; the owner hears of her approval', async () => {
    const { ctx, delivery, notifier } = await bench()
    await ops.createIssue(ctx, ANA, { title: 'Deploy', to: 'bia' })
    await deliverNew(ctx, 'a tela')
    await notifier.settled()
    assert.deepEqual(delivery.sent.map((s) => s.slot), ['b1'])
    assert.match(delivery.sent[0]!.msg.body, /d1: ana .*entregou "a tela"\. Passou em 1 verificação/)
    await ops.approveItems(ctx, BIA, { issue: 1, items: ['d1'] })
    await notifier.settled()
    assert.match(delivery.waiting().find((w) => w.slot === 'a1')!.body, /d1: bia aprovou/)
    await ops.setProperties(ctx, ANA, { issue: 1, owner: 'bia' })
    await notifier.settled()
    assert.equal(delivery.waiting().find((w) => w.slot === 'b1')!.body.split('\n').length, 2)
  })

  test('whom the issue is for hears once of a step that waits for its answer, by either verb; not of a change that keeps the question, a refusal, a plain question or its own act', async () => {
    const { ctx, delivery, notifier } = await bench()
    const told = async (): Promise<[string, string][]> => { await notifier.settled(); const out = delivery.waiting().map((w): [string, string] => [w.slot, w.body]); delivery.arrive(); return out }
    await ops.createIssue(ctx, ANA, { title: 'Deploy', to: 'bia', plan: 'um\ndois' })
    await ops.ask(ctx, ANA, { issue: 1, question: 'solta?' })
    await assert.rejects(ops.ask(ctx, ANA, { issue: 1, question: 'x?', holds: 'p1', review: '40d' }), code('bad-hold'))
    assert.deepEqual(await told(), [])

    await ops.ask(ctx, ANA, { issue: 1, question: 'qual?', holds: 'p1' })
    const [first, ...others] = await told()
    assert.deepEqual([first![0], others.length, first![1].split('\n').length], ['b1', 0, 1])
    assert.match(first![1], /q4: ana precisa da sua resposta: "qual\?"\. A pergunta segura o passo p1 "um".*issues_resolve \{"issue":"#1","item":"q4"/)
    await ops.changeItems(ctx, ANA, { issue: 1, ids: ['p1'], hold: { review: '3h' } })
    assert.deepEqual(await told(), [])
    await ops.changeItems(ctx, ANA, { issue: 1, ids: ['p2'], state: 'blocked', hold: { reason: 'r', wait: { question: 'q3' } } })
    assert.deepEqual((await told()).map(([s, b]) => [s, b.split('\n').length, /q3: .*o passo p2 "dois", por este motivo: r\./.test(b)]), [['b1', 1, true]])

    await ops.resolve(ctx, BIA, { issue: 1, item: 'q4', answer: 'azul' })
    assert.deepEqual((await told()).map(([s, b]) => [s, /o passo p1 "um", que continua impedido: agora é a sua vez/.test(b)]), [['a1', true]])
    assert.equal((await ops.readDocument(ctx, 1)).plan[0]!.state, 'blocked')
    await ops.ask(ctx, BIA, { issue: 1, question: 'eu mesma?', holds: 'p1' })
    assert.deepEqual(await told(), [], 'the one who acted')
    await ops.setProperties(ctx, ANA, { issue: 1, to: '' })
    await ops.ask(ctx, ANA, { issue: 1, question: 'e você?', holds: 'p1' })
    assert.deepEqual(await told(), [], 'the person')
  })

  test('voltar a planejar ends the impediments in the same act; the open questions stay; a step doing refuses it all', async () => {
    const { ctx, delivery, notifier } = await bench()
    await ops.createIssue(ctx, ANA, { title: 'Deploy', plan: 'um\n> dois' })
    await ops.ask(ctx, ANA, { issue: 1, question: 'qual?', holds: 'p1' })
    await assert.rejects(ops.setProperties(ctx, GUGA, { issue: 1, started: false }), code('bad-state', /p2 "dois"/))
    assert.equal((await ops.readDocument(ctx, 1)).plan[0]!.state, 'blocked')
    await ops.changeItems(ctx, ANA, { issue: 1, ids: ['p2'], state: 'planned' })
    const r = await ops.setProperties(ctx, GUGA, { issue: 1, started: false, title: 'Outro' })
    assert.deepEqual([r.summary.started, r.summary.hold, r.summary.title, r.items.map((i) => i.id)], [false, undefined, 'Outro', ['p1']])
    assert.deepEqual(r.entries.map((e) => [e.act, e.by]), [['set', 'user'], ['set', 'user'], ['state', 'user']])
    assert.match(r.entries[2]!.text, /^marcou "um" como a fazer; estava \S+: qual\?; espera a resposta de q3/)
    const doc = await ops.readDocument(ctx, 1)
    assert.deepEqual([doc.plan[0]!.state, doc.plan[0]!.hold, doc.questions[0]!.state], ['planned', undefined, 'open'])
    // The owner is told, once; of its own gesture, not.
    await notifier.settled()
    assert.deepEqual(delivery.waiting(), [{ slot: 'a1', body: '#1 "Outro": Guga voltou a issue a planejar: os impedimentos acabaram, e os passos que estavam impedidos voltaram para "a fazer" → issues_read {"issue":"#1"}' }])
    delivery.arrive()
    await ops.changeItems(ctx, ANA, { issue: 1, ids: ['p1'], state: 'doing' })
    await ops.changeItems(ctx, ANA, { issue: 1, ids: ['p1'], state: 'planned' })
    await ops.setProperties(ctx, ANA, { issue: 1, started: false })
    await notifier.settled()
    assert.deepEqual(delivery.waiting(), [])
  })

  test('a delivery that fails does not fail the act: it is logged, and its line goes with the next', async () => {
    const { ctx, delivery, notifier, logs } = await bench()
    await ops.createIssue(ctx, ANA, { title: 'Deploy' })
    delivery.fails.next = true
    assert.equal((await ops.close(ctx, GUGA, { issue: 1 })).summary.stage, 'closed')
    await notifier.settled()
    assert.match(logs[0]!, /#1 \(i_0000000\).*a1.*porta fechada/)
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

describe('the issue and the channel', () => {
  const ROOMS = { c_obra: { name: 'obra' }, c_mesa: { name: 'mesa-x' }, c_velho: { name: 'velho', closed: true } }

  test('born in a channel: the owner joins by its own join, the issue keeps only the id, one line names it and goes to the owner only when another acted', async () => {
    const fc = fakeChannels(ROOMS)
    const { ctx } = await bench(fc.port)
    const own = await ops.createIssue(ctx, ANA, { title: 'Deploy', channel: '#obra' })
    assert.equal(own.summary.channel, 'c_obra')
    assert.deepEqual(fc.joins, ['a1@c_obra'])
    assert.equal(fc.said.length, 1)
    assert.match(fc.said[0]!.body, /^#1 ligada a este canal por ana\.$/)
    assert.equal(fc.said[0]!.forAgent, undefined, 'the owner is the one who acted: nothing extra')
    assert.equal(fc.said[0]!.to, undefined, 'the owner did it itself: no delivery')

    await ops.createIssue(ctx, GUGA, { title: 'Outra', owner: 'bia', channel: 'c_mesa' })
    assert.deepEqual(fc.joins, ['a1@c_obra', 'b1@c_mesa'])
    assert.equal(fc.said[1]!.to, 'b1')
    assert.equal(fc.said[1]!.body, '#2 ligada a este canal por Guga.')
    assert.equal(fc.said[1]!.forAgent, 'Leia com issues_read.')
    assert.equal(fc.said[1]!.id, 'c_mesa')
  })

  test('a channel that does not exist, is closed or is off refuses in words, and the issue is not born', async () => {
    const fc = fakeChannels(ROOMS)
    const { ctx } = await bench(fc.port)
    await assert.rejects(ops.createIssue(ctx, ANA, { title: 'X', channel: 'nada' }), code('no-channel', /"nada".*channels_list/))
    await assert.rejects(ops.createIssue(ctx, ANA, { title: 'X', channel: 'velho' }), code('no-channel'), 'a closed room is found by id only')
    await assert.rejects(ops.createIssue(ctx, ANA, { title: 'X', channel: 'c_velho' }), code('closed-channel', /#velho.*channels_reopen/))
    assert.equal((await ops.listIssues(ctx, { closed: true })).total, 0)
    ctx.channels = () => undefined
    await assert.rejects(ops.createIssue(ctx, ANA, { title: 'X', channel: 'obra' }), code('channels-off', /desligados/))
  })

  test('link, move and unlink: one channel at a time, a line in the channel left, the same channel changes nothing', async () => {
    const fc = fakeChannels(ROOMS)
    const { ctx } = await bench(fc.port)
    await ops.createIssue(ctx, ANA, { title: 'Deploy' })
    const linked = await ops.linkChannel(ctx, GUGA, { issue: 1, channel: 'obra' })
    assert.deepEqual([linked.acted, linked.summary.channel, linked.entries[0]!.text], [true, 'c_obra', 'ligou a issue ao canal #obra'])
    assert.equal(fc.said.at(-1)!.to, 'a1', 'the person acted: the owner is told')
    const same = await ops.linkChannel(ctx, GUGA, { issue: 1, channel: 'c_obra' })
    assert.equal(same.acted, false)
    assert.equal(fc.said.length, 1)

    const moved = await ops.linkChannel(ctx, GUGA, { issue: 1, channel: 'mesa-x' })
    assert.equal(moved.entries[0]!.text, 'trocou a issue do canal #obra para #mesa-x')
    assert.deepEqual(fc.said.slice(1).map((s) => [s.id, s.body.startsWith('#1 saiu deste canal') ? 'left' : 'tied']), [['c_obra', 'left'], ['c_mesa', 'tied']])
    assert.equal(fc.said[1]!.to, undefined, 'leaving is told to nobody')
    assert.deepEqual((await ops.listIssues(ctx, { channel: 'mesa-x' })).issues.map((s) => s.number), [1])
    assert.equal((await ops.listIssues(ctx, { channel: 'obra' })).total, 0)

    const untied = await ops.linkChannel(ctx, GUGA, { issue: 1, channel: '' })
    assert.deepEqual([untied.summary.channel, untied.entries[0]!.text], [undefined, 'desligou a issue do canal #mesa-x'])
    assert.equal(fc.said.at(-1)!.id, 'c_mesa')
  })

  test('the tie time: written at birth in a channel, on a tie and on a move, gone on untie; the list carries it, closed ones too', async () => {
    const fc = fakeChannels(ROOMS)
    const { ctx } = await bench(fc.port)
    const born = await ops.createIssue(ctx, ANA, { title: 'Deploy', channel: 'obra' })
    const file = async (): Promise<string | undefined> => (await ctx.store.get(born.summary.id)).issue.channelAt
    assert.equal(born.summary.channelAt, born.summary.created)
    assert.equal(await file(), born.summary.created)
    const moved = await ops.linkChannel(ctx, GUGA, { issue: 1, channel: 'mesa-x' })
    assert.ok(moved.summary.channelAt! >= born.summary.created)
    assert.equal(await file(), moved.summary.channelAt, 'read back from the file')
    await ops.close(ctx, GUGA, { issue: 1 })
    assert.equal((await ops.listIssues(ctx, { channel: 'mesa-x', stage: ['closed'] })).issues[0]!.channelAt, moved.summary.channelAt)
    const untied = await ops.linkChannel(ctx, GUGA, { issue: 1, channel: '' })
    assert.deepEqual([untied.summary.channelAt, await file()], [undefined, undefined])
  })

  test('a join the rules refuse leaves the link standing, with a note of the tether in the activity and no delivery', async () => {
    const fc = fakeChannels(ROOMS)
    fc.refuse.join = 'removed'
    const { ctx } = await bench(fc.port)
    await ops.createIssue(ctx, ANA, { title: 'Deploy' })
    const r = await ops.linkChannel(ctx, GUGA, { issue: 1, channel: 'obra' })
    assert.equal(r.summary.channel, 'c_obra')
    assert.equal(fc.said[0]!.to, undefined)
    const log = await ops.readActivity(ctx, { issue: 1 })
    assert.match(log[0]!.text, /não entrou no canal #obra: removed/)
    assert.equal(log[0]!.byName, 'tether')
  })

  test('a new owner of an issue in a channel joins it; the room is read live, "(fechado)" when closed', async () => {
    const rooms: Record<string, { name: string; closed?: boolean }> = { ...ROOMS }
    const fc = fakeChannels(rooms)
    const { ctx } = await bench(fc.port)
    await ops.createIssue(ctx, ANA, { title: 'Deploy', channel: 'obra' })
    await ops.setProperties(ctx, GUGA, { issue: 1, owner: 'bia' })
    assert.deepEqual(fc.joins, ['a1@c_obra', 'b1@c_obra'])
    assert.equal(await ops.channelLine(ctx, { channel: 'c_obra' }), 'canal #obra')
    rooms.c_obra!.closed = true
    assert.equal(await ops.channelLine(ctx, { channel: 'c_obra' }), 'canal #obra (fechado)')
    assert.equal(await ops.channelLine(ctx, {}), undefined)
  })
})
