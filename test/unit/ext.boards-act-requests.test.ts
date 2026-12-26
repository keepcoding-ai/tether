// The two requests the list's "one by one" needs (extensions/boards/daemon): `peek` reads ONE issue whole through the issues' door, and
// `act` does the person's own act on a request through the same door (answer, take the answer back, approve, return). Person only;
// the board decides nothing: the request carries the issue and the item, and the door's operation does the rest. A door without the
// acts refuses in words.
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { wire } from '../../extensions/boards/daemon.ts'
import type { BoardDoor } from '../../extensions/boards/daemon/ops.ts'
import { removeAll } from './temp-homes.ts'

const homes: string[] = []
after(() => removeAll(homes))

type Handler = (args: unknown, ctx: { client?: string; conn?: number }) => Promise<unknown>
const summary = { stage: 'doing', withYou: 1 }

async function setup(withActs: boolean) {
  const home = await mkdtemp(join(tmpdir(), 'tether-boards-act-'))
  homes.push(home)
  const calls: [string, unknown][] = []
  const rec = (n: string) => (a: unknown): Promise<unknown> => { calls.push([n, a]); return Promise.resolve({ summary }) }
  const door = {
    list: () => Promise.resolve({ issues: [], total: 0, counts: {}, broken: 0 }), onChange: () => () => {},
    ...(withActs ? { read: (i: unknown) => { calls.push(['read', i]); return Promise.resolve({ summary, questions: [], deliverables: [] }) }, resolve: rec('resolve'), approve: rec('approve'), returnItem: rec('returnItem'), set: rec('set'), desk: (i: unknown, d: unknown) => { calls.push(['desk', [i, d]]); return Promise.resolve({ summary }) }, close: rec('close'), reopen: rec('reopen'), suspend: (a: unknown) => { calls.push(['suspend', a]); return Promise.resolve({ outcomes: [{ summary }] }) }, resume: (a: unknown) => { calls.push(['resume', a]); return Promise.resolve({ outcomes: [{ summary }] }) } } : {}),
  } as unknown as BoardDoor
  const handlers = new Map<string, Handler>()
  const none = { dispose: () => {} }
  let started: (() => void) | undefined
  const api = {
    io: fsIo, home, log: () => {}, events: { emit: () => {} },
    requests: { handle: (name: string, fn: Handler) => { handlers.set(name, fn); return none }, onConnClosed: () => none },
    onStarted: (l: () => void) => { started = l; return none }, slots: { get: () => undefined }, verbs: { register: () => none, instructions: () => none },
  } as unknown as TetherDaemon
  const disposables = wire(api, () => Promise.resolve(door))
  started!()
  const ask = (name: string, args: unknown, ctx: { client?: string; conn?: number } = { client: 'app', conn: 1 }): Promise<any> => handlers.get(name)!(args, ctx) as Promise<any>
  return { ask, calls, disposables }
}

describe('peek and act', () => {
  test('peek reads one issue through the door; act goes to the door\'s operation of each kind, with the item', async () => {
    const t = await setup(true)
    assert.deepEqual((await t.ask('peek', { issue: 'i_0000001' })).doc.summary, summary)
    await t.ask('act', { issue: 'i_0000001', do: 'answer', item: 'q1', text: 'azul' })
    await t.ask('act', { issue: 'i_0000001', do: 'answer', item: 'q1' })
    await t.ask('act', { issue: 'i_0000001', do: 'unanswer', item: 'q1' })
    await t.ask('act', { issue: 'i_0000001', do: 'approve', item: 'd2' })
    await t.ask('act', { issue: 'i_0000001', do: 'return', item: 'd2', text: 'falta o rodapé' })
    assert.deepEqual(t.calls, [
      ['read', 'i_0000001'],
      ['resolve', { issue: 'i_0000001', item: 'q1', answer: 'azul' }],
      ['resolve', { issue: 'i_0000001', item: 'q1' }],
      ['resolve', { issue: 'i_0000001', item: 'q1', reopen: true }],
      ['approve', { issue: 'i_0000001', items: ['d2'] }],
      ['returnItem', { issue: 'i_0000001', item: 'd2', note: 'falta o rodapé' }],
    ])
    assert.deepEqual(await t.ask('act', { issue: 'i_0000001', do: 'approve', item: 'd2' }), { stage: 'doing', withYou: 1 })
    for (const d of t.disposables) d.dispose()
  })

  test('desk goes to the door\'s own act; "" takes the issue out of every desk', async () => {
    const t = await setup(true)
    await t.ask('act', { issue: 'i_0000001', do: 'desk', desk: 'd_1' })
    await t.ask('act', { issue: 'i_0000001', do: 'desk', desk: '' })
    assert.deepEqual(t.calls, [['desk', ['i_0000001', 'd_1']], ['desk', ['i_0000001', '']]])
    for (const d of t.disposables) d.dispose()
  })

  test('only the person asks; what is unknown is refused in words; a door without the acts says so', async () => {
    const t = await setup(true)
    for (const client of ['cli', 'test', undefined]) {
      await assert.rejects(t.ask('act', { issue: 'x', do: 'approve', item: 'd1' }, { client }), (e: { code?: string }) => e.code === 'not-moderator')
      await assert.rejects(t.ask('peek', { issue: 'x' }, { client }), (e: { code?: string }) => e.code === 'not-moderator')
    }
    await assert.rejects(t.ask('act', { issue: 'x', do: 'hibernate', item: 'd1' }), (e: { code?: string }) => e.code === 'bad-arg')
    await assert.rejects(t.ask('act', { issue: 'x', do: 'tags' }), (e: { code?: string }) => e.code === 'bad-arg')
    await assert.rejects(t.ask('act', { issue: 'x', do: 'owner' }), (e: { code?: string }) => e.code === 'bad-arg')
    await assert.rejects(t.ask('act', { issue: 'x', do: 'approve' }), (e: { code?: string }) => e.code === 'bad-arg')
    await assert.rejects(t.ask('act', { issue: 'x', do: 'desk' }), (e: { code?: string }) => e.code === 'bad-arg')
    assert.equal(t.calls.length, 0, 'nothing reached the door')
    const old = await setup(false)
    await assert.rejects(old.ask('act', { issue: 'x', do: 'approve', item: 'd1' }), (e: { message: string }) => /não traz os atos/.test(e.message))
    await assert.rejects(old.ask('peek', { issue: 'x' }), (e: { message: string }) => /não traz os atos/.test(e.message))
  })

  test('suspend goes to the door as one issue with the reason she wrote (none when empty), resume takes the pause off; one request, one issue', async () => {
    const t = await setup(true)
    assert.deepEqual(await t.ask('act', { issue: 'i_0000001', do: 'suspend', text: 'espera o cliente' }), { stage: 'doing', withYou: 1 })
    await t.ask('act', { issue: 'i_0000001', do: 'suspend' })
    await t.ask('act', { issue: 'i_0000002', do: 'suspend', text: '  ' })
    await t.ask('act', { issue: 'i_0000001', do: 'resume' })
    assert.deepEqual(t.calls, [
      ['suspend', { issue: 'i_0000001', reason: 'espera o cliente' }], ['suspend', { issue: 'i_0000001' }], ['suspend', { issue: 'i_0000002' }], ['resume', { issue: 'i_0000001' }],
    ])
    const old = await setup(false)
    await assert.rejects(old.ask('act', { issue: 'x', do: 'suspend' }), (e: { message: string }) => /não traz os atos/.test(e.message))
    for (const d of [...t.disposables, ...old.disposables]) d.dispose()
  })

  test('the acts on the issue itself: tags, who directs (empty takes it off), close and reopen, each one request to one door operation', async () => {
    const t = await setup(true)
    await t.ask('act', { issue: 'i_0000001', do: 'tags', tags: ['a', 'b'] })
    await t.ask('act', { issue: 'i_0000001', do: 'tags', tags: [] })
    await t.ask('act', { issue: 'i_0000001', do: 'owner', owner: 'slot1' })
    await t.ask('act', { issue: 'i_0000001', do: 'owner', owner: '' })
    await t.ask('act', { issue: 'i_0000001', do: 'close' })
    await t.ask('act', { issue: 'i_0000001', do: 'reopen' })
    assert.deepEqual(t.calls, [
      ['set', { issue: 'i_0000001', tags: ['a', 'b'] }], ['set', { issue: 'i_0000001', tags: [] }],
      ['set', { issue: 'i_0000001', owner: 'slot1' }], ['set', { issue: 'i_0000001', owner: '' }],
      ['close', { issue: 'i_0000001' }], ['reopen', { issue: 'i_0000001' }],
    ])
    for (const client of ['cli', undefined]) await assert.rejects(t.ask('act', { issue: 'x', do: 'close' }, { client }), (e: { code?: string }) => e.code === 'not-moderator')
    const old = await setup(false)
    await assert.rejects(old.ask('act', { issue: 'x', do: 'close' }), (e: { message: string }) => /não traz os atos/.test(e.message))
    for (const d of [...t.disposables, ...old.disposables]) d.dispose()
  })

  test('from afar (remote) only close, reopen, answer, approve, return and tags; the rest is refused before the door; the app is unaffected', async () => {
    const t = await setup(true)
    const remote = { client: 'remote', conn: 2 }
    await t.ask('act', { issue: 'i_0000001', do: 'close' }, remote)
    await t.ask('act', { issue: 'i_0000001', do: 'reopen' }, remote)
    await t.ask('act', { issue: 'i_0000001', do: 'answer', item: 'q1', text: 'azul' }, remote)
    await t.ask('act', { issue: 'i_0000001', do: 'approve', item: 'd1' }, remote)
    await t.ask('act', { issue: 'i_0000001', do: 'return', item: 'd1', text: 'refaz' }, remote)
    await t.ask('act', { issue: 'i_0000001', do: 'tags', tags: ['a'] }, remote)
    assert.deepEqual(t.calls.map((c) => c[0]), ['close', 'reopen', 'resolve', 'approve', 'returnItem', 'set'])
    t.calls.length = 0
    const refused = (e: { code?: string; message?: string }): boolean => e.code === 'bad-arg' && /de longe só/.test(e.message ?? '')
    for (const a of [{ do: 'desk', desk: 'd_1' }, { do: 'owner', owner: 'slot1' }, { do: 'suspend' }, { do: 'resume' }, { do: 'unanswer', item: 'q1' }, { do: 'hibernate' }, {}])
      await assert.rejects(t.ask('act', { issue: 'i_0000001', ...a }, remote), refused, JSON.stringify(a))
    assert.deepEqual(t.calls, [], 'nothing reached the door')
    await t.ask('act', { issue: 'i_0000001', do: 'owner', owner: 'slot1' })
    await t.ask('act', { issue: 'i_0000001', do: 'unanswer', item: 'q1' })
    await t.ask('act', { issue: 'i_0000001', do: 'suspend' })
    assert.deepEqual(t.calls.map((c) => c[0]), ['set', 'resolve', 'suspend'], 'the app still does them all')
    for (const d of t.disposables) d.dispose()
  })
})
