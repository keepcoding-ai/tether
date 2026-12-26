// The commands as functions (app/renderer/window-functions.ts): what is offered, and how a call runs and is answered.
import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { appCommands, type CommandHost } from '../../app/renderer/app-commands.ts'
import { commandFromContribution, CommandRegistry, type Command, type CommandContext } from '../../app/renderer/commands.ts'
import { commandFunction, offerCommands, runCommandFunction } from '../../app/renderer/window-functions.ts'
import { manifest as sync } from '../../extensions/sync/manifest.ts'
import { isFunctionId, type FunctionCall, type FunctionInfo, type FunctionResult } from '../../app/shared/functions.ts'

const cmd = (id: string, extra: Partial<Command> = {}): Command => ({ id, title: id, run: () => {}, ...extra })

function setup(ctx: Partial<CommandContext> = {}) {
  const saved: string[][] = []
  const registry = new CommandRegistry(() => ({ pane: false, desks: 1, drawerOpen: false, focus: 'none', ...ctx }), { load: () => [], save: ids => { saved.push(ids) } })
  const run = (id: string, input: Record<string, unknown> = {}): Promise<FunctionResult> => runCommandFunction(registry, { call: 'c', id: `command.${id}`, input }, 20)
  return { registry, run, saved }
}

/** The app's own commands, over a host that records what was called. */
function appRegistry(ctx: Partial<CommandContext> = {}, act: () => unknown = () => undefined) {
  const calls: unknown[][] = []
  const host = new Proxy({}, { get: (_t, name) => (...args: unknown[]) => {
    calls.push([name, ...args])
    if (name === 'activePane') return 'p1'
    if (name === 'renamePaneAs') return Promise.resolve(args[0] === 'p2' ? true : args[0] === 'own' ? false : undefined)
    return act()
  } }) as unknown as CommandHost
  const s = setup(ctx)
  s.registry.register(...appCommands(host))
  return { ...s, calls }
}

test('every command of the registry is offered, well formed, with what it takes', () => {
  const { registry } = appRegistry()
  registry.register(commandFromContribution({ command: 'x.y', title: 'Fazer', category: 'X', icon: 'plus' }, () => {}))
  const offered = registry.all().map(commandFunction)
  assert.ok(offered.length > 100)
  assert.ok(offered.every(f => isFunctionId(f.id) && f.host === 'window' && f.description))
  assert.match(offered.find(f => f.id === 'command.x.y')!.description, /"Fazer" \(X\).*active on the person's screen/)
  assert.deepEqual(offered.find(f => f.id === 'command.pane.rename')!.input.required, ['pane', 'name'])
  assert.deepEqual(offered.filter(f => f.houseEffect).map(f => f.id).sort(), ['app.quit-all', 'app.relaunch', 'app.reload-all', 'daemon.restart', 'pad.move-to-other-side', 'pad.reset-location'].map(id => `command.${id}`))
  const declared = commandFromContribution({ command: 'x.z', title: 'Z', category: 'X', icon: 'plus', houseEffect: 'Everyone.' }, () => {})
  assert.equal(commandFunction(declared).houseEffect, 'Everyone.')
})

test('a command that declares no scope is of the desk, and names nothing a being reaches; the house is declared', () => {
  const { registry } = appRegistry()
  registry.register(cmd('x.y'), commandFromContribution({ command: 'x.z', title: 'Z', category: 'X', icon: 'plus', scope: 'house', input: { type: 'object', properties: { room: {} } }, targets: { room: 'channel' } }, () => {}))
  const of = (id: string): FunctionInfo => commandFunction(registry.get(id)!)
  assert.deepEqual([of('x.y').scope, of('x.y').targets, of('x.y').undeclaredInput], ['desk', undefined, true])
  assert.equal('undeclaredInput' in of('x.z'), false)
  assert.deepEqual([of('x.z').scope, of('x.z').targets], ['house', { room: 'channel' }])
  assert.deepEqual([of('pane.rename').scope, of('pane.rename').targets], ['desk', { pane: 'pane' }])
  // Of the house among these: what makes a desk, takes the person to another, or acts on a drawer, on the card or on a pane that is gone.
  const house = registry.all().map(commandFunction).filter(f => f.scope === 'house').map(f => f.id.slice('command.'.length))
  assert.deepEqual(house.filter(id => /^(pane|frame|desk|drawer|peek)\./.test(id)), [
    'pane.reopen-closed', 'desk.new', 'desk.new-before', 'desk.new-empty', 'desk.next', 'desk.previous', ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `desk.go.${n}`), 'desk.builder',
    'drawer.toggle', ...[1, 2, 3, 4].map(n => `drawer.toggle.${n}`), 'drawer.quick-terminal', 'drawer.convert-to-desk', 'peek.close'])
  assert.deepEqual(['sessions.menu', 'sessions.manage', 'sessions.search', 'pause.start', 'peek.pick'].map(id => of(id).scope), ['house', 'house', 'house', 'desk', 'desk'])
})

test('a call allowed for one desk runs only while the window is on it', async () => {
  const { registry } = setup()
  let ran = 0
  registry.register(cmd('t.one', { run: () => { ran++ } }))
  const on = (hand: string | undefined) => runCommandFunction(registry, { call: 'c', id: 'command.t.one', input: {}, desk: 'd1' }, 20, () => hand)
  for (const hand of ['d2', undefined]) assert.equal((await on(hand) as { code?: string }).code, 'other-desk')
  assert.equal(ran, 0)
  assert.equal((await on('d1')).ok, true)
  assert.equal(ran, 1)
})

test('a command runs with and without arg, as an agent, answers only JSON, and is not "recently used"', async () => {
  const { registry, run, saved } = setup()
  const seen: unknown[][] = []
  registry.register(cmd('t.arg', { run: (...a) => { seen.push(a); return { n: a[1] } } }), cmd('t.void'), cmd('t.object', { run: () => new Map() }))
  assert.deepEqual(await run('t.arg', { arg: [1] }), { call: 'c', ok: true, output: { outcome: 'ran', result: { n: [1] } } })
  await run('t.arg')
  assert.deepEqual(seen, [['agent', [1], { call: 'c' }], ['agent', undefined, { call: 'c' }]])
  await runCommandFunction(registry, { call: 'w1', proof: 'f1', id: 'command.t.arg', input: {} })
  assert.deepEqual(seen.at(-1)![2], { call: 'f1' }, 'the name tetherd knows, when main gave the call another')
  for (const id of ['t.void', 't.object']) assert.deepEqual(await run(id), { call: 'c', ok: true, output: { outcome: 'ran' } })
  assert.deepEqual(saved, [])
})

test('one that cannot run now says so with its `when`; a throw and an unknown one are errors', async () => {
  const { registry, run } = setup()
  registry.register(commandFromContribution({ command: 't.when', title: 'W', category: 'X', icon: 'plus', when: 'markdown.note' }, () => assert.fail('ran')),
    cmd('t.sync', { run: () => { throw new Error('one') } }), cmd('t.async', { run: async () => { throw new Error('two') } }))
  const when = await run('t.when')
  assert.ok(!when.ok && when.code === 'unavailable' && when.message.includes('markdown.note'))
  assert.deepEqual(await run('t.sync'), { call: 'c', ok: false, code: 'failed', message: 'one' })
  assert.deepEqual(await run('t.async'), { call: 'c', ok: false, code: 'failed', message: 'two' })
  const none = await run('t.none')
  assert.ok(!none.ok && none.code === 'unknown-function')
})

test('a declared input that comes empty is the gesture of the person: it asks `when`, and no arg reaches the command', async () => {
  const seen: unknown[][] = []
  const declared = cmd('t.in', { input: { type: 'object', properties: { x: {} } }, when: ctx => ctx.pane, run: (...a) => { seen.push(a) } })
  const off = setup(), on = setup({ pane: true })
  off.registry.register(declared); on.registry.register(declared)
  assert.equal((await off.run('t.in') as { code?: string }).code, 'unavailable')
  await off.run('t.in', { x: 1 })
  await on.run('t.in')
  assert.deepEqual(seen, [['agent', { x: 1 }, { call: 'c' }], ['agent', undefined, { call: 'c' }]])
})

test('one that waits for the person is answered `waiting`', async () => {
  const { registry, run } = setup()
  registry.register(cmd('t.box', { run: () => new Promise(() => {}) }))
  const r = await run('t.box')
  assert.ok(r.ok && (r.output as { outcome: string }).outcome === 'waiting')
})

test('given its input, a command is waited for until it ends, whatever it takes; with none, or with a box it opened, `waiting` comes at 3 s', async () => {
  const { registry } = setup()
  let boxes: unknown[] = []
  const box = {}
  const after = (ms: number, act: () => unknown) => new Promise(done => setTimeout(() => done(act()), ms))
  const input = { type: 'object', properties: { ms: {}, box: {} } } as const
  registry.register(cmd('t.make', { input, run: (_s, arg) => {
    const { ms = 60_000, box: opens } = (arg ?? {}) as { ms?: number; box?: number }
    if (opens !== undefined) setTimeout(() => { boxes = [...boxes, box] }, opens)
    return after(ms, () => ({ pane: 'n1' }))
  } }), cmd('t.fail', { input, run: () => new Promise((_done, no) => setTimeout(() => no(new Error('no folder')), 5_000)) }))
  const flush = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve() }
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  try {
    const go = (given: Record<string, unknown>, id = 't.make') => {
      const seen: { answer?: FunctionResult; settled: FunctionResult[] } = { settled: [] }
      void runCommandFunction(registry, { call: 'c', id: `command.${id}`, input: given }, undefined, undefined, r => seen.settled.push(r), { boxes: () => boxes }).then(r => { seen.answer = r })
      return seen
    }
    const pass = async (ms: number): Promise<void> => { mock.timers.tick(ms); await flush() }
    const noteOf = (r: FunctionResult | undefined): string => {
      assert.ok(r?.ok && r.pending)
      const o = r.output as { outcome: string; note: string }
      assert.equal(o.outcome, 'waiting')
      return o.note
    }

    boxes = [{}] // One the person had open already does not count.
    const made = go({ ms: 5_000 }), failed = go({ ms: 1 }, 't.fail')
    await pass(4_999)
    assert.deepEqual([made.answer, failed.answer], [undefined, undefined])
    await pass(1)
    assert.deepEqual(made.answer, { call: 'c', ok: true, output: { outcome: 'ran', result: { pane: 'n1' } } })
    assert.deepEqual(failed.answer, { call: 'c', ok: false, code: 'failed', message: 'no folder' })
    await pass(30_000)
    assert.deepEqual([made.settled, failed.settled], [[], []])

    const bare = go({})
    await pass(2_999)
    assert.equal(bare.answer, undefined)
    await pass(1)
    assert.match(noteOf(bare.answer), /open on the person's screen/)

    for (const [opens, answered] of [[10, 3_000], [4_000, 6_000]] as const) {
      boxes = []
      const boxed = go({ box: opens })
      await pass(opens)
      await pass(answered - opens - 1)
      assert.equal(boxed.answer, undefined)
      await pass(1)
      assert.match(noteOf(boxed.answer), /open on the person's screen/)
    }

    boxes = []
    const slow = go({ ms: 3_600_000 })
    await pass(3_599_999)
    assert.equal(slow.answer, undefined)
    await pass(1)
    assert.deepEqual(slow.answer, { call: 'c', ok: true, output: { outcome: 'ran', result: { pane: 'n1' } } })
    const late = go({ ms: 7_200_000, box: 3_600_000 })
    await pass(3_603_000)
    assert.match(noteOf(late.answer), /open on the person's screen/, 'a box that opens an hour later')
    assert.deepEqual(late.settled, [], 'the call still says who acts')
    await pass(3_600_000)
    assert.deepEqual(late.settled, [{ call: 'c', ok: true, output: null }])
  } finally { mock.timers.reset() }
})

test('one answered `waiting` is told settled once, when it ends, done or failed; one that ended in time is not', async () => {
  const { registry } = setup()
  let end: { done(): void; fail(e: Error): void } | undefined
  registry.register(cmd('t.slow', { run: () => new Promise<void>((done, fail) => { end = { done, fail } }) }), cmd('t.fast', { run: () => 1 }))
  const told: unknown[] = []
  const go = (id: string) => runCommandFunction(registry, { call: 'c', id: `command.${id}`, input: {} }, 5, undefined, r => told.push(r))
  const logged = mock.method(console, 'error', () => {})
  try {
    assert.equal((await go('t.slow')).pending, true)
    assert.deepEqual(told, [])
    end!.done()
    await new Promise(r => setImmediate(r))
    assert.deepEqual(told.splice(0), [{ call: 'c', ok: true, output: null }])
    await go('t.slow')
    end!.fail(new Error('why'))
    await new Promise(r => setImmediate(r))
    assert.deepEqual(told.splice(0), [{ call: 'c', ok: false, code: 'failed', message: '' }])
    assert.equal((await go('t.fast')).pending, undefined)
    await new Promise(r => setTimeout(r, 15))
    assert.deepEqual(told, [])
  } finally { logged.mock.restore() }
})

test('a secret command: marked in the offer, and what it was given comes out of no answer and no log', async () => {
  const secret = (sync.contributes?.commands ?? []).filter(c => commandFunction(commandFromContribution(c, () => {})).secret)
  assert.deepEqual(secret.map(c => c.command), ['sync.connect', 'sync.passphrase'])
  const given = 'palavras que ninguem le'
  const { registry, run } = setup()
  const throws = (arg: unknown): never => { throw new Error(`bad: ${String(arg)}`) }
  registry.register(
    cmd('s.sync', { secret: true, run: (_s, arg) => throws(arg) }), cmd('s.async', { secret: true, run: async (_s, arg) => throws(arg) }),
    cmd('s.echo', { secret: true, run: (_s, arg) => ({ arg }) }),
    cmd('s.late', { secret: true, run: async (_s, arg) => { await new Promise(r => setTimeout(r, 40)); throws(arg) } }))
  const logged = mock.method(console, 'error', () => {})
  try {
    for (const id of ['s.sync', 's.async']) {
      const r = await run(id, { arg: given })
      assert.ok(!r.ok && r.code === 'failed' && !r.message.includes(given))
    }
    assert.deepEqual(await run('s.echo', { arg: given }), { call: 'c', ok: true, output: { outcome: 'ran' } })
    const late = await run('s.late', { arg: given })
    assert.ok(late.ok && !JSON.stringify(late).includes(given))
    await new Promise(r => setTimeout(r, 60))
    assert.equal(logged.mock.callCount(), 1)
    assert.ok(!logged.mock.calls[0]!.arguments.map(String).join(' ').includes(given))
  } finally { logged.mock.restore() }
})

test('a core command that opens a box waits for its end; its failure is the answer of the agent, and the person\'s run logs it', async () => {
  const boxes = ['desk.close', 'pane.new', 'pane.duplicate.pane.right', 'pane.rename', 'pane.switch-profile', 'pane.restart', 'pane.suspend', 'pane.hibernate', 'pane.mark-unread',
    'pane.open-folder', 'pane.move', 'pane.close', 'frame.close-tabs', 'drawer.quick-terminal', 'peek.pick', 'terminal.theme', 'profiles.manage', 'sessions.manage', 'links.associate', 'theme.pick']
  const ctx = { pane: true, desks: 2, unread: false }
  const open = appRegistry(ctx, () => new Promise(() => {}))
  const broken = appRegistry(ctx, () => Promise.reject(new Error('refused')))
  const logged = mock.method(console, 'error', () => {})
  try {
    for (const id of boxes) {
      const waits = await open.run(id)
      assert.ok(waits.ok && (waits.output as { outcome: string }).outcome === 'waiting', id)
      const fails = await broken.run(id)
      assert.ok(!fails.ok && fails.code === 'failed' && fails.message === 'refused', id)
      assert.equal(await open.registry.run(id, 'palette'), 'ran', 'the person\'s run does not wait for the box')
      assert.equal(logged.mock.callCount(), 0)
      // An unhandled rejection here would fail the test by itself.
      for (const source of ['palette', 'key', 'menu'] as const) assert.equal(await broken.registry.run(id, source), 'ran')
      await new Promise(r => setImmediate(r))
      assert.equal(logged.mock.callCount(), 3, id)
      logged.mock.resetCalls()
    }
  } finally { logged.mock.restore() }
})

test('the failure of a secret command run by the person is logged without its error', async () => {
  const { registry } = setup()
  registry.register(cmd('s.async', { secret: true, run: async () => { throw new Error('palavras que ninguem le') } }))
  const logged = mock.method(console, 'error', () => {})
  try {
    await registry.run('s.async', 'palette')
    await new Promise(r => setImmediate(r))
    assert.deepEqual(logged.mock.calls.map(c => c.arguments), [['command s.async failed']])
  } finally { logged.mock.restore() }
})

test('pane.rename: with input it renames that pane, with no pane active; without, the gesture of today', async () => {
  const off = appRegistry()
  assert.deepEqual(await off.run('pane.rename', { pane: 'p2', name: 'n' }), { call: 'c', ok: true, output: { outcome: 'ran', result: { renamed: true } } })
  assert.deepEqual(off.calls, [['renamePaneAs', 'p2', 'n']])
  assert.deepEqual((await off.run('pane.rename', { pane: 'own', name: 'n' }) as { output: unknown }).output, { outcome: 'ran', result: { renamed: false } })
  const none = await off.run('pane.rename', { pane: 'zz', name: 'n' })
  assert.ok(!none.ok && none.message.includes('"zz"'))
  assert.equal(await off.registry.run('pane.rename', 'key'), 'unavailable')
  const on = appRegistry({ pane: true })
  for (const source of ['palette', 'key', 'menu'] as const) assert.equal(await on.registry.run('pane.rename', source), 'ran')
  assert.deepEqual(on.calls.filter(c => c[0] !== 'activePane'), [['renamePane', 'p1'], ['renamePane', 'p1'], ['renamePane', 'p1']])
})

test('the list is offered at once and after a burst of changes, once; the same list is not offered again', async () => {
  const { registry } = setup()
  registry.register(cmd('t.one'))
  const offers: string[][] = []
  const results: FunctionResult[] = []
  let call: (c: FunctionCall) => void = () => {}
  const stop = offerCommands(registry, {
    offerFunctions: (f: FunctionInfo[]) => { offers.push(f.map(x => x.id)) }, onFunctionCall: l => { call = l; return () => {} }, functionResult: r => { results.push(r) },
  }, () => 'd1', { delayMs: 5 })
  const pause = (): Promise<unknown> => new Promise(r => setTimeout(r, 40))
  const remove = registry.register(cmd('t.two')); registry.register(cmd('t.three'))
  await pause()
  assert.deepEqual(offers, [['command.t.one'], ['command.t.one', 'command.t.two', 'command.t.three']])
  registry.register(cmd('t.four'))()
  await pause()
  assert.equal(offers.length, 2)
  remove()
  await pause()
  assert.equal(offers.length, 3)
  call({ call: 'z', id: 'command.t.one', input: {} })
  await pause()
  assert.deepEqual(results, [{ call: 'z', ok: true, output: { outcome: 'ran' } }])
  call({ call: 'y', id: 'command.t.one', input: {}, desk: 'd2' })
  await pause()
  assert.deepEqual((results[1] as { code: string }).code, 'other-desk')
  stop()
})
