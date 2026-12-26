// The registry of functions (src/daemon/functions/registry.ts) and its validator, with no tetherd: the three sources in one
// catalog, the app's offer living as long as its connection, the calls to it, the search over hundreds of functions, and
// refusals that teach without ever repeating what a secret function received.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { z } from 'zod'
import { BOARD_VERBS, inputOf as boardInput } from '../../extensions/boards/daemon/verbs.ts'
import { CHANNEL_VERBS } from '../../extensions/channels/daemon/verbs.ts'
import { AGENT_VERBS } from '../../extensions/for-agents/daemon/verbs.ts'
import { inputOf as issueInput, ISSUE_VERBS } from '../../extensions/issues/daemon/verbs.ts'
import type { FunctionCall, FunctionInfo, FunctionOutcome } from '../../app/shared/functions.ts'
import type { DoorReplyBody, DoorRequestContext } from '../../src/daemon/door/port.ts'
import { SlotKeys } from '../../src/daemon/door/slot-key.ts'
import type { VerbContribution } from '../../src/daemon/door/types.ts'
import { VerbRegistry } from '../../src/daemon/door/verbs.ts'
import { beingFunctionCaller } from '../../src/daemon/beings/caller.ts'
import { Reach, teachCore } from '../../src/daemon/door/reach.ts'
import { callFunctionTool } from '../../src/daemon/functions/mcp.ts'
import { defineFunction, FunctionRegistry, type FunctionCaller, type FunctionRegistryOptions } from '../../src/daemon/functions/registry.ts'
import { unknownShape, validateInput } from '../../src/daemon/functions/validate.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { SLOW_WAIT_EVERY_MS, SLOW_WAIT_MS } from '../../src/daemon/slow-wait.ts'
import { handClock } from './ext.for-agents-app-side.ts'

const caller: FunctionCaller = { verb: { slotId: 's1', state: { slotId: 's1' } as SlotState, via: 'mcp', proven: true }, by: { slotId: 's1' } }
const verb = (name: string, over: Partial<VerbContribution> = {}): VerbContribution => ({
  ns: 'probe', name, description: `Use ${name} for this. More text.`, help: `verbo ${name}`,
  input: { type: 'object', properties: { text: { type: 'string' } } }, run: () => ({ text: name }), ...over,
})
const info = (id: string, over: Partial<FunctionInfo> = {}): FunctionInfo => ({
  id, title: `Título de ${id}`, description: 'When needed.', input: { type: 'object', properties: {} }, output: {}, host: 'main', scope: 'house', ...over,
})

function bench(log: (m: string) => void = () => {}, opts: Partial<FunctionRegistryOptions> = {}) {
  const verbs = new VerbRegistry({ keys: new SlotKeys(), stateOf: () => undefined, ...(opts.reach ? { reach: opts.reach } : {}) })
  const functions = new FunctionRegistry({ verbs, log, ...opts })
  const calls: (FunctionCall & { conn: number })[] = []
  const ctx = (conn: number, client = 'app'): DoorRequestContext => ({ client, conn, send: (e) => { if (e.t === 'function-call') calls.push({ call: e.call, id: e.id, input: e.input, ...(e.desk !== undefined ? { desk: e.desk } : {}), conn }) } })
  const offer = (list: FunctionInfo[], conn = 1, host = 'main', client = 'app') => functions.handleOffer({ t: 'functions-offer', id: 1, host, functions: list }, ctx(conn, client)) as DoorReplyBody
  const answer = (body: Record<string, unknown>, conn = 1) => functions.handleResult({ t: 'function-result', id: 1, ...body }, ctx(conn))
  return { verbs, functions, calls, offer, answer, ctx }
}
const failed = (r: FunctionOutcome) => { assert.equal(r.ok, false); return r as Extract<FunctionOutcome, { ok: false }> }

describe('the registry of functions', () => {
  test('three sources, one catalog: a core function, a verb read live, an offer; an id has one owner', async () => {
    const { verbs, functions, offer } = bench()
    functions.declare([defineFunction({ id: 'core.add', title: 'Somar', description: 'Add.', scope: 'house', input: z.object({ a: z.number().int(), b: z.number().int().optional() }), output: z.object({ sum: z.number() }), run: (_c, a) => ({ sum: a.a + (a.b ?? 0) }) })])
    assert.deepEqual(await functions.run(caller, 'core.add', { a: 2, b: 3 }), { ok: true, output: { sum: 5 } })
    assert.equal(functions.get('probe.say'), undefined)
    let asked: unknown
    const reg = verbs.register('ext', verb('say', { run: (c, a) => { asked = [c.slotId, a]; return { text: 'dito', data: { n: 1 } } } }))
    verbs.register('ext', verb('cli-only', { exits: ['cli'] }))
    verbs.register('ext', verb('typed', { outputSchema: { type: 'object' }, run: () => ({ text: 'x', data: { n: 2 } }) }))
    verbs.register('ext', verb('no', { run: () => ({ text: 'not-found: não há', data: { error: 'not-found' }, isError: true }) }))
    assert.equal(functions.get('probe.say')!.title, 'verbo say')
    assert.deepEqual(await functions.run(caller, 'probe.say', { text: 'a' }), { ok: true, output: { text: 'dito', data: { n: 1 } } })
    assert.deepEqual(asked, ['s1', { text: 'a' }])
    assert.deepEqual(await functions.run(caller, 'probe.typed'), { ok: true, output: { n: 2 } })
    assert.equal(failed(await functions.run(caller, 'probe.no')).code, 'not-found')
    const reply = offer([info('setting.ui.deskLine'), info('core.add'), info('probe.say'), info('Bad'), info('command.x', { input: { type: 'object', oneOf: [] } })])
    assert.deepEqual(reply.refused!.map((r) => r.id), ['core.add', 'probe.say', 'Bad', 'command.x'])
    assert.deepEqual(functions.list().map((f) => f.id), ['core.add', 'probe.no', 'probe.say', 'probe.typed', 'setting.ui.deskLine'])
    reg.dispose()
    assert.equal(functions.get('probe.say'), undefined)
    assert.equal(failed(await functions.run(caller, 'probe.say')).code, 'unknown-function')
  })

  test('only the app offers; a call goes to the connection that offered and takes only its answer', async () => {
    const { functions, calls, offer, answer } = bench()
    assert.throws(() => offer([info('command.a')], 1, 'main', 'cli'), { code: 'app-only' })
    offer([info('command.a')], 1)
    offer([info('command.b', { host: 'window' })], 2, 'window')
    const running = functions.run(caller, 'command.a')
    assert.deepEqual(calls.map((c) => [c.conn, c.id]), [[1, 'command.a']])
    answer({ call: calls[0]!.call, ok: true, output: 'fake' }, 2)
    answer({ call: calls[0]!.call, ok: true, output: { done: true } })
    assert.deepEqual(await running, { ok: true, output: { done: true } })
    answer({ call: calls[0]!.call, ok: true }) // late or repeated: ignored
    const refused = functions.run(caller, 'command.b')
    answer({ call: calls[1]!.call, ok: false, code: 'waiting', message: 'a box is open' }, 2)
    assert.deepEqual(await refused, { ok: false, code: 'waiting', message: 'a box is open' })
  })

  test('a call under way says who made it, only on its connection; one that ended or was invented says nobody', async () => {
    const { functions, calls, offer, answer } = bench()
    offer([info('command.a')], 1)
    const being = { id: 'b_1', name: 'Ana' }
    const agent: FunctionCaller = { verb: { ...caller.verb, state: { slotId: 's1', name: 'Bia' } as SlotState }, by: { slotId: 's1' } }
    const first = functions.run(agent, 'command.a')
    const call = calls[0]!.call
    assert.deepEqual(functions.authorOf(1, call), { id: 's1', name: 'Bia' })
    for (const [conn, name] of [[2, call], [undefined, call], [1, 'f1'], [1, undefined], [1, 7]] as const) assert.equal(functions.authorOf(conn, name), undefined)
    answer({ call, ok: true })
    await first
    assert.equal(functions.authorOf(1, call), undefined)

    const whole = bench(() => {}, { reach: { sees: () => true } as unknown as Reach })
    whole.offer([info('command.a')], 1)
    const second = whole.functions.run(beingFunctionCaller(being), 'command.a')
    assert.deepEqual(whole.functions.authorOf(1, whole.calls[0]!.call), { ...being, being: true })
    assert.notEqual(whole.calls[0]!.call, call, 'no call of one tetherd is ever taken for one of another')
    whole.functions.connClosed(1)
    await second
    assert.equal(whole.functions.authorOf(1, whole.calls[0]!.call), undefined)
  })

  test('the author lasts until the command settles, long after the caller was answered: `pending`; then the call says nobody', async () => {
    const { functions, calls, offer, answer } = bench()
    offer([info('command.a')], 1)
    const boxed = functions.run(caller, 'command.a')
    const call = calls[0]!.call
    answer({ call, pending: true, ok: true, output: 'waiting' })
    assert.deepEqual(await boxed, { ok: true, output: 'waiting' })
    answer({ call, ok: true }, 2)
    assert.equal(functions.authorOf(1, call)?.id, 's1', 'the box is still on the screen, and another connection does not settle it')
    assert.equal(functions.authorOf(2, call), undefined)
    assert.throws(() => answer({ call, pending: 'yes', ok: true }), { code: 'bad-request' })
    answer({ call, ok: true })
    assert.equal(functions.authorOf(1, call), undefined)

    void functions.run(caller, 'command.a')
    answer({ call: calls[1]!.call, pending: true, ok: true })
    functions.connClosed(1)
    assert.equal(functions.authorOf(1, calls[1]!.call), undefined, 'the calls go with the connection')
  })

  test('the offer ends with its connection: still findable, `no-app` when run, a call under way ends at once; a new connection is not undone by the old one closing', async () => {
    const { functions, offer } = bench()
    offer([info('command.a'), info('command.old')], 1)
    const running = functions.run(caller, 'command.a')
    functions.connClosed(1)
    assert.equal(failed(await running).code, 'app-gone')
    assert.equal(functions.search(caller, 'command.a', 5)!.found[0]!.id, 'command.a')
    const r = failed(await functions.run(caller, 'command.a'))
    assert.equal(r.code, 'no-app')
    assert.match(r.message, /not open/)
    offer([info('command.a')], 2)
    offer([info('command.a')], 3)
    functions.connClosed(2)
    assert.equal(functions.get('command.old'), undefined)
    const again = functions.run(caller, 'command.a')
    functions.connClosed(3)
    assert.equal(failed(await again).code, 'app-gone')
  })

  test('a side that says it is away: findable, `no-app` with what to open, a call under way still answered; its next offer brings it back', async () => {
    const { functions, offer, answer, calls, ctx } = bench()
    const window = [info('command.a', { host: 'window' })]
    offer([info('setting.a')], 1)
    offer(window, 1, 'window')
    const running = functions.run(caller, 'command.a')
    const away = (conn: number) => functions.handleOffer({ t: 'functions-offer', id: 1, host: 'window', functions: window, away: true }, ctx(conn))
    away(1)
    assert.equal(functions.search(caller, 'command.a', 5)!.found[0]!.id, 'command.a')
    const r = failed(await functions.run(caller, 'command.a'))
    assert.equal(r.code, 'no-app')
    assert.match(r.message, /window of the tether app, which is not open/)
    answer({ call: calls[0]!.call, ok: false, code: 'app-gone', message: 'closed' })
    assert.equal(failed(await running).code, 'app-gone')
    const other = functions.run(caller, 'setting.a')
    answer({ call: calls[1]!.call, ok: true, output: 1 })
    assert.deepEqual(await other, { ok: true, output: 1 }, 'the other side of the same connection is there')
    offer(window, 1, 'window')
    const back = functions.run(caller, 'command.a')
    answer({ call: calls[2]!.call, ok: true, output: 2 })
    assert.deepEqual(await back, { ok: true, output: 2 })
    away(2)
    assert.equal(failed(await functions.run(caller, 'command.a')).code, 'no-app')
    assert.throws(() => functions.handleOffer({ t: 'functions-offer', id: 1, host: 'window', functions: window, away: 'yes' }, ctx(1)), { code: 'bad-request' })
  })

  test('a call lasts as long as the function: answered after an hour, its author all along; told in the log by who and what, and nothing it was given', async () => {
    const logs: string[] = []
    const clock = handClock()
    const { functions, offer, answer, calls } = bench((m) => logs.push(m), { clock })
    const list = [info('command.a', { input: { type: 'object', properties: { text: {} } } }), info('command.b')]
    offer(list)
    logs.length = 0
    let ended: FunctionOutcome | undefined
    const slow = functions.run(caller, 'command.a', { text: 's3cret' }).then((r) => { ended = r })
    clock.pass(SLOW_WAIT_MS - 1)
    assert.deepEqual(logs, [])
    clock.pass(1)
    assert.deepEqual(logs, ['functions: (s1): command.a is still waited for after 30 s'])
    const other = functions.run(caller, 'command.b')
    answer({ call: calls[1]!.call, ok: true, output: 1 })
    assert.deepEqual(await other, { ok: true, output: 1 }, 'the one that lasts holds no other')
    clock.pass(2 * SLOW_WAIT_EVERY_MS)
    assert.equal(logs.length, 3)
    clock.pass(3_600_000)
    await Promise.resolve()
    assert.equal(ended, undefined)
    assert.equal(functions.authorOf(1, calls[0]!.call)?.id, 's1')
    answer({ call: calls[0]!.call, ok: true, output: { pane: 'n1' } })
    await slow
    assert.deepEqual(ended, { ok: true, output: { pane: 'n1' } })
    assert.equal(functions.authorOf(1, calls[0]!.call), undefined)
    assert.match(logs.at(-1)!, /^functions: \(s1\): command\.a is no longer waited for/)
    assert.doesNotMatch(logs.join(), /s3cret/)

    void functions.run(caller, 'command.a')
    answer({ call: calls[2]!.call, pending: true, ok: true })
    assert.equal(clock.pending(), 0, 'one that waits for the person was answered: nobody waits')
    const gone = functions.run(caller, 'command.a')
    functions.connClosed(1)
    assert.equal(failed(await gone).code, 'app-gone')
    assert.equal(clock.pending(), 0)
  })

  test('a window that says it is away is told, by its connection; the other side of the app is not', () => {
    const gone: number[] = []
    const { functions, ctx } = bench(undefined, { windowGone: (conn) => gone.push(conn) })
    const offer = (host: string, away?: true) => functions.handleOffer({ t: 'functions-offer', id: 1, host, functions: [], ...(away ? { away } : {}) }, ctx(4))
    offer('window'); offer('main', true)
    assert.deepEqual(gone, [])
    offer('window', true)
    assert.deepEqual(gone, [4])
  })

  test('a function with an effect on the house is marked, and each run is logged with who, what and how it ended', async () => {
    const logs: string[] = []
    const { functions, offer, answer, calls } = bench((m) => logs.push(m))
    const input = { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] }
    offer([info('setting.a', { houseEffect: 'Changes it for all.', input }), info('setting.b', { houseEffect: 'Same.', secret: true, input }), info('setting.c', { input })])
    assert.match(functions.search(caller, 'setting.a', 1)!.found[0]!.line, /affects the whole house/)
    assert.doesNotMatch(functions.search(caller, 'setting.c', 1)!.found[0]!.line, /house/)
    assert.equal(functions.get('setting.a')!.houseEffect, 'Changes it for all.')
    logs.length = 0
    for (const [i, id] of ['setting.a', 'setting.b', 'setting.c'].entries()) {
      const running = functions.run(caller, id, { value: 'v4lue' })
      answer({ call: calls[i]!.call, ok: i !== 1, code: 'nope', message: 'v4lue' })
      await running
    }
    await functions.run(caller, 'setting.b', { v4lue: 1 })
    assert.deepEqual(logs, [
      'functions: (s1): setting.a runs with {"value":"v4lue"}', 'functions: (s1): setting.a ended ok',
      'functions: (s1): setting.b runs with fields value', 'functions: (s1): setting.b ended "nope"',
      'functions: (s1): setting.b refused, invalid input fields (none)',
    ])
  })

  test('a verb with an effect on the house: a being that runs it leaves one line with its name, the verb and the target, never the rest', async () => {
    const logs: string[] = []
    const reach = new Reach()
    reach.teach('person', (being) => being === 'being-ana')
    const { verbs, functions } = bench((m) => logs.push(m), { reach })
    const input = { type: 'object', properties: { issue: {}, text: { type: 'string' } }, required: ['issue'] }
    verbs.register('ext', verb('shout', { beings: true, houseEffect: 'Everyone hears it.', houseTargets: ['issue'], input, run: (_c, a) => (a.text === 'no' ? { text: 'x: y', data: { error: 'nope' }, isError: true } : { text: 'ok' }) }))
    verbs.register('ext', verb('whole', { beings: 'total', houseEffect: 'All of it.' }))
    verbs.register('ext', verb('calm', { beings: true }))
    const as = (id: string, name: string): FunctionCaller => ({ verb: { slotId: id, state: { slotId: id, name } as SlotState, via: 'mcp', proven: true, being: { id, name } }, by: { slotId: id } })
    const ana = as('being-ana', 'Ana'), bia = as('being-bia', 'Bia')
    assert.equal(functions.get('probe.shout')!.houseEffect, 'Everyone hears it.')
    assert.match(functions.search(caller, 'shout', 1)!.found[0]!.line, /affects the whole house/)
    await functions.run(ana, 'probe.shout', { issue: '#3', text: 's3cret' })
    await functions.run(bia, 'probe.shout', { issue: ['#1', { s3cret: 1 }], text: 'no' })
    await functions.run(bia, 'probe.shout', { text: 's3cret' })
    await functions.run(caller, 'probe.shout', { issue: '#3' })
    assert.equal(logs.length, 3)
    assert.match(logs[0]!, /Ana.*: probe\.shout on issue "#3": ended ok$/)
    assert.match(logs[1]!, /Bia.*: probe\.shout on issue "#1", …: ended "nope"$/)
    assert.match(logs[2]!, /Bia.*: probe\.shout refused, invalid input$/)
    assert.doesNotMatch(logs.join(), /s3cret/)
    // Offered only to one with the person's power: for another it does not exist.
    assert.ok(functions.describe(ana, 'probe.whole') && !functions.describe(bia, 'probe.whole'))
    assert.deepEqual(functions.search(bia, 'whole', 5)?.found ?? [], [])
    const blank = (r: unknown, id: string): string => JSON.stringify(r).replaceAll(id, 'X')
    assert.equal(blank(await functions.run(bia, 'probe.whole'), 'probe.whole'), blank(await functions.run(bia, 'probe.nope'), 'probe.nope'))
    assert.equal((await functions.run(ana, 'probe.whole')).ok, true)
  })

  test('a function without an effect on the house: a being leaves one line with the id and how it ended, a pane none', async () => {
    const logs: string[] = []
    const reach = new Reach()
    for (const kind of ['person', 'house']) reach.teach(kind, () => true)
    const { verbs, functions, offer, answer, calls } = bench((m) => logs.push(m), { reach })
    verbs.register('ext', verb('read', { beings: true, run: () => ({ text: 's3cret-out' }) }))
    offer([info('command.a', { input: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } })])
    logs.length = 0
    const ana = beingFunctionCaller({ id: 'being-ana', name: 'Ana' })
    for (const who of [ana, caller]) {
      await functions.run(who, 'probe.read', { text: 's3cret' })
      await functions.run(who, 'command.a', { s3cret: 's3cret' })
      await functions.run(who, 's3cret.id', { text: 's3cret' })
    }
    assert.deepEqual(logs, [
      'functions: "Ana" (being-ana): probe.read ended ok',
      'functions: "Ana" (being-ana): command.a ended "invalid-input"',
      'functions: "Ana" (being-ana): an unknown function was asked',
    ])
    logs.length = 0
    for (const who of [ana, caller]) {
      const running = functions.run(who, 'command.a', { text: 's3cret' })
      answer({ call: calls.at(-1)!.call, ok: false, code: 'nope', message: 's3cret' })
      await running
    }
    assert.deepEqual(logs, ['functions: "Ana" (being-ana): command.a ended "nope"'])
  })

  test('the search: every word, no accents nor case, id and title before the description, in pages', () => {
    const { functions, offer } = bench()
    offer([
      ...Array.from({ length: 500 }, (_, i) => info(`setting.group.key${i}`, { title: `Configuração número ${i}` })),
      info('command.aaa', { title: 'Outra coisa', description: 'It can also rename a pane.' }),
      info('command.pane.rename', { title: 'Renomear a guia', description: 'Give a pane a name.' }),
    ])
    assert.deepEqual(functions.search(caller, 'RENAME pane', 10)!.found.map((f) => f.id), ['command.pane.rename', 'command.aaa'])
    assert.equal(functions.search(caller, 'rename nothing', 10)!.total, 0)
    const first = functions.search(caller, 'configuracao', 50)!
    assert.deepEqual([first.found.length, first.total], [50, 500])
    const seen = new Set(first.found.map((f) => f.id))
    for (let next = first.next; next;) { const p = functions.search(caller, 'configuracao', 50, next)!; for (const f of p.found) seen.add(f.id); next = p.next }
    assert.equal(seen.size, 500)
    assert.equal(functions.search(caller, 'configuracao', 5, 'command.gone'), undefined)
    assert.equal(functions.search(caller, '', 5)!.total, 502)
  })
})

describe('what a being reaches', () => {
  const ana = beingFunctionCaller({ id: 'being-ana', name: 'Ana' }) // has the house
  const bia = beingFunctionCaller({ id: 'being-bia', name: 'Bia' }) // has not
  /** Ana owns the desk d1 and the pane p1; Bia, d2 and p2. */
  function lab(logs: string[] = []) {
    const reach = new Reach()
    const own: Record<string, readonly string[]> = { 'being-ana': ['desk d1', 'pane p1', 'house house'], 'being-bia': ['desk d2', 'pane p2'] }
    for (const kind of ['desk', 'pane', 'house']) reach.teach(kind, (being, id) => own[being]!.includes(`${kind} ${id}`))
    const screen = { desk: undefined as string | undefined }
    const b = bench((m) => logs.push(m), { reach, inFront: () => screen.desk })
    const say = (caller: FunctionCaller, tool: string, args: Record<string, unknown>) => callFunctionTool(b.functions, caller, tool, args)
    return { ...b, reach, screen, say }
  }
  const input = { type: 'object', properties: { pane: { type: 'string' }, panes: { type: 'array', items: { type: 'string' } } } }
  const like = (answer: unknown, id: string): string => JSON.stringify(answer).replaceAll(id, 'X')

  test('of the house, and a verb not offered: they are there or answer in everything as an invented id', async () => {
    const logs: string[] = []
    const { functions, verbs, offer, answer, calls, say } = lab(logs)
    verbs.register('ext', verb('closed'))
    verbs.register('ext', verb('open', { beings: true, run: (c) => ({ text: c.being!.id }) }))
    functions.declare([defineFunction({ id: 'core.all', title: 'Tudo', description: 'All.', scope: 'house', input: z.object({ must: z.string() }), output: z.object({}), run: () => ({}) })])
    offer([info('setting.a', { houseEffect: 'All of it.', input: { type: 'object', properties: { must: { type: 'string' } }, required: ['must'] } }), info('command.here', { scope: 'desk' })])
    logs.length = 0
    assert.deepEqual(functions.search(ana, '', 9)!.found.map((f) => f.id), ['command.here', 'core.all', 'probe.open', 'setting.a'])
    const page = functions.search(bia, '', 1)!
    assert.deepEqual([page.found.map((f) => f.id), page.total, functions.search(bia, '', 9, page.next)!.found.map((f) => f.id)], [['command.here'], 2, ['probe.open']])
    assert.equal(functions.search(bia, '', 9, 'setting.a'), undefined, 'not a page to go on from')
    for (const [caller, id] of [[bia, 'setting.a'], [bia, 'core.all'], [bia, 'probe.closed'], [ana, 'probe.closed']] as const) {
      for (const [tool, args] of [['describe', {}], ['run', {}], ['run', { input: { must: 'x' } }], ['run', { input: { wrong: 1 } }]] as const) {
        assert.equal(like(await say(caller, tool, { id, ...args }), id), like(await say(caller, tool, { id: 'no.such', ...args }), 'no.such'), `${tool} ${id}`)
      }
    }
    assert.equal(calls.length, 0)
    // A house function keeps its line; any other asked by a being leaves its id and code, an invented id not even that.
    assert.deepEqual([...new Set(logs)], [
      'functions: "Bia" (being-bia): setting.a refused, out of reach',
      'functions: "Bia" (being-bia): an unknown function was asked',
      'functions: "Bia" (being-bia): core.all ended "unknown-function"',
      'functions: "Bia" (being-bia): probe.closed ended "unknown-function"',
      'functions: "Ana" (being-ana): probe.closed ended "unknown-function"',
      'functions: "Ana" (being-ana): an unknown function was asked',
    ])
    logs.length = 0
    const running = functions.run(ana, 'setting.a', { must: 'x' })
    answer({ call: calls[0]!.call, ok: true, output: 1 })
    assert.deepEqual(await running, { ok: true, output: 1 })
    assert.deepEqual(logs, ['functions: "Ana" (being-ana): setting.a runs with {"must":"x"}', 'functions: "Ana" (being-ana): setting.a ended ok'])
    assert.deepEqual(await functions.run(bia, 'probe.open'), { ok: true, output: { text: 'being-bia' } })
  })

  test('with nobody to answer for the house, no being has it', () => {
    const { functions, offer } = bench()
    offer([info('setting.a')])
    assert.equal(functions.describe(ana, 'setting.a'), undefined)
    assert.ok(functions.describe(caller, 'setting.a'))
  })

  test('a target of another answers as an invented one and never reaches the app; its own does, whatever is on the screen', async () => {
    const { functions, offer, answer, calls, screen } = lab()
    offer([info('command.rename', { scope: 'desk', input, targets: { pane: 'pane', panes: 'pane' } })])
    screen.desk = 'd1'
    const [others, none] = [failed(await functions.run(ana, 'command.rename', { pane: 'p2' })), failed(await functions.run(ana, 'command.rename', { pane: 'zz' }))]
    assert.deepEqual([others.code, like(others, 'p2')], ['unknown-target', like(none, 'zz')])
    assert.equal(failed(await functions.run(ana, 'command.rename', { panes: ['p1', 'p2'] })).code, 'unknown-target')
    assert.equal(calls.length, 0)
    screen.desk = 'd2'
    const running = functions.run(ana, 'command.rename', { pane: 'p1' })
    assert.deepEqual(calls.map(({ id, desk }) => [id, desk]), [['command.rename', undefined]])
    answer({ call: calls[0]!.call, ok: true })
    assert.equal((await running).ok, true)
  })

  test('with no target it acts on the screen: only while the desk there is its own, and the call says which', async () => {
    const { functions, offer, answer, calls, screen } = lab()
    offer([info('command.close', { scope: 'desk', input, targets: { panes: 'pane' } })])
    for (const desk of [undefined, 'd2', 'gone']) {
      screen.desk = desk
      for (const args of [{}, { panes: [] }]) {
        const r = failed(await functions.run(ana, 'command.close', args))
        assert.equal(r.code, 'other-desk')
        assert.match(r.message, /Nothing was run.*desk on the person's screen.*not yours/)
      }
    }
    assert.equal(calls.length, 0)
    screen.desk = 'd1'
    const running = functions.run(ana, 'command.close')
    assert.equal(calls[0]!.desk, 'd1')
    answer({ call: calls[0]!.call, ok: true })
    assert.equal((await running).ok, true)
    screen.desk = undefined
    void functions.run(caller, 'command.close') // no being: as ever
    assert.equal(calls.length, 2)
  })

  test('an input nobody declared: with its own desk in front, a being runs it only without arg; of the house, with it', async () => {
    const { functions, offer, calls, screen } = lab()
    const generic = { input: { type: 'object', properties: { arg: {} } }, undeclaredInput: true as const }
    offer([info('command.channels.rename', { scope: 'desk', ...generic }), info('command.theme.pick', generic)])
    screen.desk = 'd1'
    for (const arg of ['channel-of-bia', { room: 'channel-of-bia' }, 'p1', null]) {
      const r = failed(await functions.run(ana, 'command.channels.rename', { arg }))
      assert.equal(r.code, 'undeclared-input')
      assert.match(r.message, /^Nothing was run: .* does not declare what it accepts, so it runs only without arg\.$/)
    }
    assert.equal(calls.length, 0)
    void functions.run(ana, 'command.channels.rename')
    void functions.run(ana, 'command.theme.pick', { arg: 'x' })
    void functions.run(caller, 'command.channels.rename', { arg: 'channel-of-bia' }) // no being: as ever
    assert.deepEqual(calls.map((c) => c.input), [{}, { arg: 'x' }, { arg: 'channel-of-bia' }])
  })

  test('total reach is refused nothing, on any desk; half of it is not total, and the isolated is refused as ever', async () => {
    const records = {
      'being-total': { desks: 'all', house: 'yes' }, 'being-desks': { desks: 'all', house: 'no' },
      'being-house': { desks: 'own', house: 'yes' }, 'being-alone': { desks: 'own', house: 'no' },
    } as const
    const reach = new Reach()
    teachCore(reach, {
      recordOf: (id) => records[id as keyof typeof records], deskExists: (id) => id === 'd1', ownerOf: () => undefined,
      paneExists: (id) => id === 'p1', deskOf: () => 'd1', openerOf: () => undefined, paneOwnerOf: () => undefined,
    })
    const screen = { desk: 'd1' as string | undefined }
    const logs: string[] = []
    const { functions, offer, calls } = bench((m) => logs.push(m), { reach, inFront: () => screen.desk })
    offer([
      info('command.loose', { scope: 'desk', input: { type: 'object', properties: { arg: {} } }, undeclaredInput: true }),
      info('command.channel', { scope: 'desk', input: { type: 'object', properties: { channel: { type: 'string' } } }, targets: { channel: 'channel' }, houseEffect: 'It closes.' }),
      info('command.rename', { scope: 'desk', input, targets: { pane: 'pane', panes: 'pane' } }),
      info('command.here', { scope: 'desk' }),
      info('command.hers', { scope: 'person' }),
    ])
    const who = (id: string) => beingFunctionCaller({ id: `being-${id}`, name: id })
    for (const being of ['desks', 'house', 'alone']) {
      assert.equal(failed(await functions.run(who(being), 'command.hers')).code, 'unknown-function', being)
      assert.equal(functions.describe(who(being), 'command.hers'), undefined)
    }
    assert.ok(functions.describe(who('total'), 'command.hers'))
    void functions.run(who('total'), 'command.hers')
    void functions.run(caller, 'command.hers')
    assert.deepEqual(calls.splice(0).map((c) => c.id), ['command.hers', 'command.hers'])
    const asks: [string, Record<string, unknown>, string][] = [
      ['command.loose', { arg: 'x' }, 'undeclared-input'],
      ['command.channel', { channel: 'c1' }, 'unknown-target'],
      ['command.rename', { pane: 'zz' }, 'unknown-target'],
      ['command.here', {}, 'other-desk'],
    ]
    screen.desk = undefined // no being reaches a desk nobody knows
    for (const being of ['desks', 'house', 'alone']) {
      for (const [id, args, code] of asks) assert.equal(failed(await functions.run(who(being), id, args)).code, code, `${being} ${id}`)
    }
    assert.equal(calls.length, 0)
    logs.length = 0
    for (const desk of [undefined, 'd1', 'd2']) {
      screen.desk = desk
      calls.length = 0
      for (const [id, args] of asks) void functions.run(who('total'), id, args)
      assert.deepEqual(calls.map((c) => [c.id, c.input, c.desk]), asks.map(([id, args]) => [id, args, undefined]), `with ${desk} on the screen`)
    }
    assert.deepEqual([...new Set(logs)], ['functions: "total" (being-total): command.channel runs with {"channel":"c1"}'])
  })

  test('targets that are not fields of the input are refused in an offer', () => {
    const { offer } = bench()
    const reply = offer([info('command.a', { input, targets: { nope: 'pane' } }), info('command.b', { input, targets: { pane: '' } }), info('command.c', { input, targets: { pane: 'pane' } })])
    assert.deepEqual(reply.refused!.map((r) => r.id), ['command.a', 'command.b'])
  })
})

describe('the validator', () => {
  const schema = {
    type: 'object', required: ['name'],
    properties: {
      name: { type: 'string' }, n: { type: 'integer', minimum: 1, maximum: 5 }, kind: { type: 'string', enum: ['a', 'b'] }, ref: { type: ['string', 'number'] },
      list: { type: 'array', items: { type: 'object', properties: { who: { type: 'string' } }, required: ['who'] } }, env: { type: 'object', additionalProperties: { type: 'string' } }, any: { description: 'free' },
      from: { anyOf: [{ type: 'object', properties: { seq: { type: 'integer' } }, required: ['seq'] }, { type: 'array', items: { type: 'integer' } }] },
    },
  }

  test('good inputs pass; each problem names its field, what came and what is expected', () => {
    for (const any of [null, 1, 'x', [1], { a: { b: 1 } }]) assert.deepEqual(validateInput(schema, { name: 'x', n: 5, kind: 'a', ref: 1, list: [{ who: 'y' }], env: { A: '1' }, any, from: [1] }), [])
    const fields = validateInput(schema, { n: 9, kind: 'c', ref: true, list: [{}], env: { A: 1 }, from: { seq: 'x' }, nmae: 'x' })
    assert.deepEqual(fields.map((f) => f.path), ['name', 'n', 'kind', 'ref', 'list[0].who', 'env.A', 'from.seq', 'nmae'])
    const by = Object.fromEntries(fields.map((f) => [f.path, `${f.problem} / ${f.expected}`]))
    assert.equal(by.name, 'missing / string')
    assert.equal(by.n, 'got number 9 / integer from 1 to 5')
    assert.equal(by.kind, 'got string "c" / one of "a", "b"')
    assert.match(by.nmae!, /^unknown property \/ only name, n, /)
    assert.deepEqual(validateInput(schema, 'x').map((f) => f.path), [''])
  })

  test('a secret function: no value and no undeclared name comes back', async () => {
    const S = 's3cr3t-value'
    const bad = { name: 1, n: S, kind: S, ref: [S], list: S, env: { [S]: 1 }, from: S, [S]: S }
    const { functions, offer } = bench()
    offer([info('setting.token', { secret: true, input: schema })])
    const r = failed(await functions.run(caller, 'setting.token', bad))
    assert.equal(r.code, 'invalid-input')
    assert.ok(r.fields!.length >= 8)
    assert.ok(!JSON.stringify(r).includes(S))
    assert.match(r.message, /describe/)
  })

  test('the schemas of the verbs of this repository are all known to it', () => {
    for (const d of ISSUE_VERBS) assert.equal(unknownShape(issueInput(d)), undefined, d.name)
    for (const d of BOARD_VERBS) assert.equal(unknownShape(boardInput(d)), undefined, d.name)
    for (const d of [...CHANNEL_VERBS, ...AGENT_VERBS]) assert.equal(unknownShape(d.input), undefined, d.name)
  })
})
