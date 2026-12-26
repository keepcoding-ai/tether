// The window's half of the steps of the background commands (extensions/for-agents/renderer/work-steps.ts), over a fake `ui`
// whose requests are answered by hand.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { PaneWorkSource, TetherUi } from '../../app/renderer/ext-api.ts'
import { COMMANDS_MAX, workSteps } from '../../extensions/for-agents/renderer/work-steps.ts'
import { WORK_SIGNS_REQUEST, WORK_STEPS_EVENT, WORK_WATCH_REQUEST } from '../../extensions/for-agents/work-steps-names.ts'

const T1 = '2026-01-01T10:00:00.000Z'
const T2 = '2026-01-01T10:00:05.000Z'
const item = (slotId: string, id: string, done: number, signAt = T1) => ({ slotId, id, done, total: 21, signAt })
const flush = (): Promise<void> => new Promise(go => { setImmediate(go) })

interface Asked { name: string; args: unknown; answer(v: unknown): Promise<void>; fail(): Promise<void> }

function setup() {
  const asked: Asked[] = []
  const told: string[] = []
  const gone: string[] = []
  let source!: PaneWorkSource
  let event: ((p: unknown) => void) | undefined
  let connect: (() => void) | undefined
  let agent: ((p: { slotId: string; alive: boolean }) => void) | undefined
  const sub = (what: string) => ({ dispose: () => { gone.push(what) } })
  const ui = {
    daemon: {
      request: (name: string, args?: unknown) => new Promise((ok, no) => {
        asked.push({ name, args, answer: v => { ok(v); return flush() }, fail: () => { no(new Error('unknown-request')); return flush() } })
      }),
      onEvent: (name: string, l: (p: unknown) => void) => { assert.equal(name, WORK_STEPS_EVENT); event = l; return sub('event') },
      onConnected: (l: () => void) => { connect = l; return sub('connected') },
    },
    agents: { onDidChange: (l: typeof agent) => { agent = l; return sub('agents') } },
    panes: {
      registerWorkSource: (s: PaneWorkSource) => {
        source = s
        s.onDidChange(slot => { told.push(slot) })
        return sub('source')
      },
    },
  }
  const all = workSteps(ui as unknown as TetherUi)
  return {
    asked, told, gone,
    last: (name = WORK_WATCH_REQUEST) => asked.filter(a => a.name === name).at(-1)!,
    watches: () => asked.filter(a => a.name === WORK_WATCH_REQUEST).length,
    read: (slot: string) => [...source.read(slot)].sort((a, b) => a.id.localeCompare(b.id)),
    look: (slot: string) => source.look!(slot),
    event: (...items: unknown[]) => event!({ items }),
    connect: () => connect!(),
    exit: (slotId: string, alive = false) => agent!({ slotId, alive }),
    dispose: () => { for (const d of all) d.dispose() },
  }
}

const counted = (id: string, done: number, signAt = T1) => ({ id, done, total: 21, signAt })

describe('for-agents work steps in the window', () => {
  test('the first picture, then events; only the slots that changed are told, once each', async () => {
    const s = setup()
    assert.equal(s.watches(), 1)
    await s.last().answer({ items: [item('a', 'x', 1), item('a', 'y', 2), item('b', 'z', 3)] })
    assert.deepEqual(s.read('a'), [counted('x', 1), counted('y', 2)])
    assert.deepEqual(s.told.splice(0), ['a', 'b'])
    s.event(item('a', 'x', 17), item('a', 'y', 2), item('b', 'z', 3))
    assert.deepEqual(s.read('a'), [counted('x', 17), counted('y', 2)])
    assert.deepEqual(s.told, ['a'])
  })

  test('an event while the picture is pending is shown at once and stays over it', async () => {
    const s = setup()
    s.event(item('a', 'x', 5))
    assert.deepEqual(s.read('a'), [counted('x', 5)])
    await s.last().answer({ items: [item('a', 'x', 4), item('a', 'y', 1)] })
    assert.deepEqual(s.read('a'), [counted('x', 5), counted('y', 1)])
    assert.deepEqual(s.told, ['a', 'a'])
  })

  test('the first connection does not ask twice; if the first request fails, it asks once more', async () => {
    const s = setup()
    s.connect()
    assert.equal(s.watches(), 1)
    await s.last().fail()
    assert.equal(s.watches(), 2)
    await s.last().fail()
    assert.equal(s.watches(), 2)
  })

  test('a reconnection replaces all that was known, and only the last request counts', async () => {
    const s = setup()
    await s.last().answer({ items: [item('a', 'x', 1), item('b', 'z', 3)] })
    s.connect()
    const old = s.last()
    s.connect()
    assert.equal(s.watches(), 3)
    s.told.length = 0
    await old.answer({ items: [item('a', 'x', 20)] })
    assert.deepEqual(s.read('a'), [counted('x', 1)])
    await s.last().answer({ items: [item('a', 'x', 1)] })
    assert.deepEqual(s.read('b'), [])
    assert.deepEqual(s.told, ['b'])
  })

  test('a failed, unknown or malformed answer keeps what was known and does not loop', async () => {
    const s = setup()
    await s.last().answer({ items: [item('a', 'x', 1)] })
    for (const bad of [undefined, null, 7, {}, { items: 'no' }]) {
      s.connect()
      await s.last().answer(bad)
    }
    s.connect()
    await s.last().fail()
    s.event(null, { slotId: 'a' }, { ...item('a', 'x', -1) }, { ...item('a', 'x', 2), total: 0 })
    s.look('a')
    await s.last(WORK_SIGNS_REQUEST).answer({ items: [null, { id: 'x', signAt: 'never' }] })
    s.look('a')
    await s.last(WORK_SIGNS_REQUEST).fail()
    assert.deepEqual(s.read('a'), [counted('x', 1)])
    assert.equal(s.watches(), 7)
    assert.deepEqual(s.told, ['a'])
  })

  test('look: one in flight per slot, the newer sign wins, a command with no steps comes with its sign only', async () => {
    const s = setup()
    await s.last().answer({ items: [item('a', 'x', 1, T2), item('a', 'y', 1, T1)] })
    s.look('a')
    s.look('a')
    s.look('b')
    assert.equal(s.asked.length, 3)
    assert.deepEqual(s.asked[1]!.args, { slot: 'a' })
    await s.asked[1]!.answer({ items: [{ id: 'x', signAt: T1 }, { id: 'y', signAt: T2 }, { id: 'w', signAt: T1 }] })
    assert.deepEqual(s.read('a'), [{ id: 'w', signAt: T1 }, counted('x', 1, T2), counted('y', 1, T2)])
    s.event(item('a', 'y', 2, T1))
    assert.deepEqual(s.read('a')[2], counted('y', 2, T2))
    s.look('a')
    assert.equal(s.asked.length, 4)
  })

  test('a look answered while the picture is pending stays over it', async () => {
    const s = setup()
    s.look('a')
    await s.last(WORK_SIGNS_REQUEST).answer({ items: [{ id: 'w', signAt: T2 }] })
    await s.last().answer({ items: [item('a', 'x', 1)] })
    assert.deepEqual(s.read('a'), [{ id: 'w', signAt: T2 }, counted('x', 1)])
  })

  test('a look over a command the picture no longer has leaves only the sign', async () => {
    const s = setup()
    await s.last().answer({ items: [item('a', 'x', 1)] })
    s.connect()
    s.connect()
    s.look('a')
    await s.last(WORK_SIGNS_REQUEST).answer({ items: [{ id: 'x', signAt: T2 }] })
    await s.last().answer({ items: [] })
    assert.deepEqual(s.read('a'), [{ id: 'x', signAt: T2 }])
  })

  test('a pane whose agent went is forgotten, late answers included', async () => {
    const s = setup()
    s.event(item('a', 'x', 1))
    s.look('a')
    s.exit('a', true)
    assert.equal(s.read('a').length, 1)
    s.exit('a')
    await s.last(WORK_SIGNS_REQUEST).answer({ items: [{ id: 'x', signAt: T2 }] })
    await s.last().answer({ items: [item('a', 'x', 1), item('b', 'z', 3)] })
    assert.deepEqual(s.read('a'), [])
    assert.deepEqual(s.told, ['a', 'a', 'b'])
  })

  test('the commands of a slot have a ceiling: the one unchanged for the longest leaves', () => {
    const s = setup()
    for (let i = 0; i < COMMANDS_MAX; i++) s.event(item('a', `c${i}`, 1))
    s.event(item('a', 'c0', 2))
    s.event(item('a', 'new', 1))
    const ids = new Set(s.read('a').map(p => p.id))
    assert.equal(ids.size, COMMANDS_MAX)
    assert.deepEqual([ids.has('c0'), ids.has('c1'), ids.has('new')], [true, false, true])
  })

  test('dispose lets everything go, and what answers later tells nobody', async () => {
    const s = setup()
    s.look('a')
    s.dispose()
    assert.deepEqual(s.gone.sort(), ['agents', 'connected', 'event', 'source'])
    await s.last(WORK_SIGNS_REQUEST).answer({ items: [{ id: 'x', signAt: T1 }] })
    await s.last().answer({ items: [item('a', 'x', 1)] })
    assert.deepEqual(s.told, [])
    assert.deepEqual(s.read('a'), [])
  })
})
