// The core's ask queue (src/daemon/ask.ts) on fake door parts: `person ask` and `person notify` return an id at once, the
// app's `ask:answer` closes the item and the outcome reaches the agent as a delivered notice (or nothing, for a notice with
// no actions); the 4th open item is refused; only the app answers; a late answer is dropped; dispose sends the open
// questions back as dismissed; and a door built with `ask` lists the two tools on its MCP server.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DisposableStore, toDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { ASK_ANSWER_REQUEST, ASK_ITEMS_EVENT, ASK_REPLY_MAX, type AskItemsEvent } from '../../app/shared/ask-rules.ts'
import { AskQueue, ASK_MAX_OPEN } from '../../src/daemon/ask.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { DeliveryMessage, ExtRequestHandler, VerbCaller, VerbContribution, VerbResult } from '../../src/daemon/door/types.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

function make() {
  const verbs = new Map<string, VerbContribution>()
  const handlers = new Map<string, ExtRequestHandler>()
  const delivered: { slotId: string; msg: DeliveryMessage }[] = []
  const events: AskItemsEvent[] = []
  let enabled = 0
  const queue = new AskQueue({
    verbs: { register: (v) => { verbs.set(`${v.ns}_${v.name}`, v); return toDisposable(() => verbs.delete(`${v.ns}_${v.name}`)) }, instructions: () => toDisposable(() => {}) },
    delivery: { deliver: async (slotId, msg) => { delivered.push({ slotId, msg }); return { id: 'd', slotId, state: 'inside', at: '' } }, enable: () => { enabled++; return toDisposable(() => { enabled-- }) } },
    events: { emit: (name, payload, opts) => { assert.equal(name, ASK_ITEMS_EVENT); assert.equal(opts?.to, 'person'); events.push(payload as AskItemsEvent) } },
    requests: { handle: (name, h) => { handlers.set(name, h as ExtRequestHandler); return toDisposable(() => handlers.delete(name)) } },
    log: () => {},
  })
  const own = new DisposableStore()
  queue.register(own)
  const caller = (slotId: string): VerbCaller => ({ slotId, state: { slotId } as SlotState, via: 'mcp', proven: true })
  const call = async (verb: 'person_ask' | 'person_notify', slotId: string, args: Record<string, unknown>): Promise<VerbResult> => verbs.get(verb)!.run(caller(slotId), args)
  const idOf = (r: VerbResult): string => { assert.ok(!r.isError, r.text); return (r.data as { id: string }).id }
  const answer = (args: unknown, client = 'app') => handlers.get(ASK_ANSWER_REQUEST)!(args, { client })
  return { queue, verbs, handlers, delivered, events, enabled: () => enabled, call, idOf, answer, own }
}

describe('ask queue', () => {
  test('ask returns an id at once; the answer reaches the agent as a notice naming the id, option and values', async () => {
    const t = make()
    assert.equal(t.enabled(), 1, 'the delivery is on')
    const id = t.idOf(await t.call('person_ask', 's1', {
      title: 'Qual branch?', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
      advanced: { options: [{ id: 'force', label: 'Forçar', type: 'check', value: false }] },
    }))
    assert.equal(t.events.at(-1)!.items.length, 1)
    assert.equal(t.events.at(-1)!.items[0]!.slotId, 's1')
    assert.equal(t.delivered.length, 0, 'nothing until the answer')
    await t.answer({ id, outcome: 'answered', optionId: 'b', values: { force: true } })
    assert.equal(t.events.at(-1)!.items.length, 0)
    assert.equal(t.delivered.length, 1)
    const d = t.delivered[0]!
    assert.equal(d.slotId, 's1')
    assert.equal(d.msg.kind, 'notice')
    assert.equal(d.msg.from.role, 'system')
    assert.match(d.msg.body, new RegExp(`${id}.*answered.*option b`))
    assert.match(d.msg.body, /"force":true/)
  })

  test('Recusar: declined is delivered', async () => {
    const t = make()
    const id = t.idOf(await t.call('person_ask', 's1', { title: 'Posso?', actions: [{ id: 'yes', label: 'Sim' }] }))
    await t.answer({ id, outcome: 'declined' })
    assert.match(t.delivered[0]!.msg.body, new RegExp(`${id}.*declined`))
  })

  test('replied: the text reaches the agent, as neither an approval nor a refusal, with no option or action', async () => {
    const t = make()
    const id = t.idOf(await t.call('person_ask', 's1', { title: 'Posso?', options: [{ id: 'a', label: 'A' }], actions: [{ id: 'yes', label: 'Sim' }] }))
    await t.answer({ id, outcome: 'replied', text: ' Usa a janela.\r\nSem o mouse.\u001b ', actionId: 'yes', optionId: 'a' })
    assert.equal(t.events.at(-1)!.items.length, 0, 'the request is closed')
    const body = t.delivered[0]!.msg.body
    assert.match(body, new RegExp(`${id}.*replied.*neither an approval nor a plain refusal.*nothing was granted`))
    assert.ok(body.endsWith('\nUsa a janela.\nSem o mouse.'), body)
    assert.doesNotMatch(body, /answered|declined|action yes|option a/)
  })

  test('replied is checked at the door: no text, too long a text or a notice is refused and the item stays open', async () => {
    const t = make()
    const id = t.idOf(await t.call('person_ask', 's1', { title: 'Posso?', actions: [{ id: 'yes', label: 'Sim' }] }))
    for (const text of [undefined, 7, '  \n ', 'x'.repeat(ASK_REPLY_MAX + 1)]) await assert.rejects(async () => t.answer({ id, outcome: 'replied', text }), /replied needs a text/)
    const n = t.idOf(await t.call('person_notify', 's1', { title: 'Pronto', actions: [{ id: 'open', label: 'Abrir' }] }))
    await assert.rejects(async () => t.answer({ id: n, outcome: 'replied', text: 'oi' }), /does not fit/)
    assert.equal(t.delivered.length, 0)
    await t.answer({ id, outcome: 'replied', text: 'x'.repeat(ASK_REPLY_MAX) })
    assert.equal(t.delivered.length, 1)
  })

  test('replied to an in-process question resolves with the text and delivers nothing', async () => {
    const t = make()
    const p = t.queue.ask('s1', { title: 'Posso?', actions: [{ id: 'yes', label: 'Sim' }] })
    const id = t.queue.snapshot().items[0]!.id
    await t.answer({ id, outcome: 'replied', text: 'agora não' })
    assert.deepEqual(await p, { id, outcome: 'replied', text: 'agora não' })
    assert.equal(t.delivered.length, 0)
  })

  test('a question needs options or actions', async () => {
    const t = make()
    const r = await t.call('person_ask', 's1', { title: 'Hein?' })
    assert.equal(r.isError, true)
  })

  test('a notice with actions reports expired; one without actions reports nothing', async () => {
    const t = make()
    const withAction = t.idOf(await t.call('person_notify', 's1', { title: 'Pronto', actions: [{ id: 'open', label: 'Abrir' }], ttlMs: 5000 }))
    assert.equal(t.events.at(-1)!.items[0]!.ttlMs, 5000)
    await t.answer({ id: withAction, outcome: 'expired' })
    assert.equal(t.delivered.length, 1)
    assert.match(t.delivered[0]!.msg.body, new RegExp(`${withAction}.*expired`))
    const plain = t.idOf(await t.call('person_notify', 's1', { title: 'Só avisando', persistent: true }))
    assert.equal(t.events.at(-1)!.items[0]!.ttlMs, null)
    await t.answer({ id: plain, outcome: 'dismissed' })
    assert.equal(t.delivered.length, 1, 'nothing more')
    assert.equal(t.events.at(-1)!.items.length, 0)
  })

  test('the 4th open item of one agent is refused; another agent is not counted', async () => {
    const t = make()
    for (let i = 0; i < ASK_MAX_OPEN; i++) t.idOf(await t.call('person_notify', 's1', { title: `n${i}` }))
    const fourth = await t.call('person_ask', 's1', { title: 'mais uma', options: [{ id: 'a', label: 'A' }] })
    assert.equal(fourth.isError, true)
    assert.match(fourth.text, /3 open/)
    t.idOf(await t.call('person_notify', 's2', { title: 'outro' }))
  })

  test('only the app and the person\'s devices answer, these never what the tether asks for an agent; a late or unknown answer is dropped', async () => {
    const t = make()
    const id = t.idOf(await t.call('person_ask', 's1', { title: 'Posso?', actions: [{ id: 'yes', label: 'Sim' }] }))
    await assert.rejects(async () => t.answer({ id, outcome: 'declined' }, 'cli'), /app/)
    void t.queue.ask('s2', { title: 'Controlar o computador?', options: [{ id: 'a', label: 'Sim' }] })
    const grants = t.events.at(-1)!.items.find((i) => i.atPc)!.id
    await assert.rejects(async () => t.answer({ id: grants, outcome: 'answered', optionId: 'a' }, 'remote'), /computador/)
    assert.equal(t.delivered.length, 0)
    await t.answer({ id, outcome: 'answered', actionId: 'yes' }, 'remote')
    await t.answer({ id, outcome: 'declined' })
    await t.answer({ id: 'nope', outcome: 'declined' })
    assert.equal(t.delivered.length, 1, 'the second answer and the unknown id were dropped')
  })

  test('a forgotten slot drops its items silently', async () => {
    const t = make()
    const id = t.idOf(await t.call('person_ask', 's1', { title: 'Posso?', actions: [{ id: 'yes', label: 'Sim' }] }))
    t.idOf(await t.call('person_notify', 's2', { title: 'fica' }))
    t.queue.forgotten('s1')
    assert.deepEqual(t.events.at(-1)!.items.map((i) => i.slotId), ['s2'])
    await t.answer({ id, outcome: 'declined' })
    assert.equal(t.delivered.length, 0)
  })

  test('dispose: the open questions go back as dismissed, notices do not; in-process asks resolve dismissed', async () => {
    const t = make()
    const q = t.idOf(await t.call('person_ask', 's1', { title: 'Posso?', actions: [{ id: 'yes', label: 'Sim' }] }))
    t.idOf(await t.call('person_notify', 's1', { title: 'aviso', actions: [{ id: 'x', label: 'X' }] }))
    const inProcess = t.queue.ask('s2', { title: 'Computador?', options: [{ id: 'a', label: 'A' }] })
    await t.queue.dispose()
    assert.equal(t.delivered.length, 1)
    assert.match(t.delivered[0]!.msg.body, new RegExp(`${q}.*dismissed`))
    assert.deepEqual(await inProcess, { id: (await inProcess).id, outcome: 'dismissed' })
    const after = await t.call('person_notify', 's1', { title: 'tarde' })
    assert.equal(after.isError, true)
  })

  test('in-process ask resolves with the answer and delivers nothing', async () => {
    const t = make()
    const p = t.queue.ask('s3', { title: 'Qual?', options: [{ id: 'a', label: 'A' }] })
    const id = t.events.at(-1)!.items[0]!.id
    await t.answer({ id, outcome: 'answered', optionId: 'a' })
    assert.deepEqual(await p, { id, outcome: 'answered', optionId: 'a' })
    assert.equal(t.delivered.length, 0)
  })

  test('a connecting app reads the open items', async () => {
    const t = make()
    t.idOf(await t.call('person_notify', 's1', { title: 'oi' }))
    const r = await t.handlers.get(ASK_ITEMS_EVENT)!(undefined, { client: 'app' }) as AskItemsEvent
    assert.equal(r.items.length, 1)
  })
})

describe('the door with the ask queue', () => {
  test('its MCP server lists person_notify and person_ask; a door without it does not', async () => {
    const door = new DoorHost({ log: () => {}, ask: true })
    const names = door.mcp.tools().map((t) => t.name)
    assert.ok(names.includes('person_notify'))
    assert.ok(names.includes('person_ask'))
    assert.ok(door.mcp.wanted)
    const plain = new DoorHost({ log: () => {} })
    assert.deepEqual(plain.mcp.tools(), [])
    await door.closing()
  })
})
