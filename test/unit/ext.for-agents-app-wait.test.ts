// Tether for agents: how long a verb waits for the app, and what ends it. No deadline: the answer, or the app going. Clocks are
// moved by hand and the app is played by the test.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { VerbCaller, VerbResult } from '../../src/daemon/ext-api.ts'
import type { DeskMap } from '../../src/daemon/protocol.ts'
import { SLOW_WAIT_EVERY_MS, SLOW_WAIT_MS } from '../../src/daemon/slow-wait.ts'
import { failOf, type VerbDeps } from '../../extensions/for-agents/daemon/verbs/common.ts'
import { createDesk } from '../../extensions/for-agents/daemon/verbs/desks.ts'
import { askApp, SleepBridge } from '../../extensions/for-agents/daemon/verbs/hibernate.ts'
import { sleepBridge } from '../../extensions/for-agents/renderer/sleep.ts'
import { CREATE_AGENT_DESK_EVENT, HIBERNATED_REQUEST, HIBERNATE_EVENT, READY_REQUEST, SUSPEND_EVENT } from '../../extensions/for-agents/sleep-names.ts'
import { fakeAppSide, handClock, settled } from './ext.for-agents-app-side.ts'

const HOUR = 3_600_000

describe('for-agents: the wait for the app', () => {
  let side: ReturnType<typeof fakeAppSide>
  let clock: ReturnType<typeof handClock>
  let bridge: SleepBridge
  let logs: string[]
  let emitted: { name: string; ask: string }[]
  let deps: VerbDeps
  let map: DeskMap
  let mapListeners: Set<() => void>
  let born: string[]
  const caller = { slotId: 'owner-1', proven: true } as VerbCaller
  const being = { slotId: 'being-ana', proven: true, being: { id: 'being-ana', name: 'Ana' } } as VerbCaller

  beforeEach(() => {
    side = fakeAppSide(); clock = handClock(); logs = []; emitted = []; mapListeners = new Set(); born = []
    map = { desks: [], drawer: [] }
    const api = {
      requests: side.requests, log: (m: string) => logs.push(m),
      events: { emit: (name: string, payload: unknown) => { emitted.push({ name, ask: (payload as { ask: string }).ask }) } },
      desks: { map: () => map, onDidChange: (l: () => void) => { mapListeners.add(l); return { dispose() { mapListeners.delete(l) } } } },
    }
    bridge = new SleepBridge(api as never, clock)
    bridge.listen()
    deps = { api, sleep: bridge, store: { bornDesk: async (id: string, owner: string) => { born.push(`${id}:${owner}`) } } } as unknown as VerbDeps
  })

  /** An act under way: its result once there is one. */
  const act = (event = HIBERNATE_EVENT, by = caller) => under(askApp(deps, by, event, { pane: 'p-secret' }))
  const make = () => under(createDesk(deps, being, 'nome-secreto'))
  function under(p: Promise<unknown>): { r?: unknown; error?: VerbResult } {
    const seen: { r?: unknown; error?: VerbResult } = {}
    p.then((r) => { seen.r = r }, (e: unknown) => { seen.error = failOf(e) })
    return seen
  }
  const codeOf = (s: { error?: VerbResult }): unknown => (s.error?.data as { error?: string } | undefined)?.error
  const nothingLeft = (): void => { assert.deepEqual([bridge.size, clock.pending(), mapListeners.size], [0, 0, 0]) }
  const setMap = (...ids: string[]): void => {
    map = { desks: ids.map((id) => ({ id, name: id, kind: 'queue', panes: [] })), drawer: [] }
    for (const l of [...mapListeners]) l()
  }

  test('no app when asked: `no-app` at once, true, for nothing was asked of anybody', async () => {
    const s = act()
    await settled()
    assert.equal(codeOf(s), 'no-app')
    assert.match(s.error!.text, /nada foi feito/)
    assert.deepEqual(emitted, [])
    side.ready('page-1', 1, true)
    const off = act()
    await settled()
    assert.equal(codeOf(off), 'no-app', 'the app is there and its half of the extension is off')
    nothingLeft()
  })

  test('an answer that comes long after arrives, and is the answer', async () => {
    side.ready()
    const s = act()
    clock.pass(HOUR); await settled()
    assert.deepEqual(s, {})
    side.answer({ ask: 's1', state: 'asleep' })
    await settled()
    assert.equal((s.r as { state: string }).state, 'asleep')
    nothingLeft()
    assert.deepEqual(side.answer({ ask: 's1', state: 'already' }), {}, 'a second answer is dropped')
  })

  for (const [how, go] of [
    ['its connection closes', () => side.connClosed()],
    ['its window closes', () => side.windowGone()],
    ['its page is reloaded', () => side.ready('page-2')],
    ['the extension leaves', () => bridge.dispose()],
  ] as const) test(`the app goes in the middle (${how}): \`app-gone\`, which says that it may have been done`, async () => {
    side.ready()
    const s = act()
    await settled()
    go(); await settled()
    assert.equal(codeOf(s), 'app-gone')
    assert.match(s.error!.text, /pode ter sido feito.*confira com agents list antes de repetir/)
    assert.doesNotMatch(s.error!.text, /nada foi feito/)
    nothingLeft()
  })

  test('what does not end it: the same page saying again that it hears, its half turned off, another connection closing', async () => {
    side.ready()
    const s = act()
    side.ready(); side.ready('page-1', 1, true); side.connClosed(7); side.windowGone(7)
    await settled()
    assert.deepEqual(s, {})
    side.answer({ ask: 's1', state: 'asleep' }); await settled()
    assert.ok(s.r)
  })

  test('two windows: the first answer wins, and one that goes leaves the other to answer', async () => {
    side.ready('a', 1); side.ready('b', 2)
    const s = act()
    side.connClosed(1); await settled()
    assert.deepEqual(s, {})
    side.answer({ ask: 's1', state: 'asleep' }, 2); await settled()
    assert.ok(s.r)
    nothingLeft()
  })

  test('an act that broke off in the app, and an answer it cannot read, end as `failed`: it may have been done', async () => {
    side.ready()
    const broke = act(), odd = act()
    side.answer({ ask: 's1', state: 'failed' })
    assert.throws(() => side.answer({ ask: 's2', state: 'nope' }), { code: 'bad-request' })
    await settled()
    for (const s of [broke, odd]) { assert.equal(codeOf(s), 'failed'); assert.match(s.error!.text, /antes de repetir/) }
    nothingLeft()
  })

  test('one act that is stuck holds nobody else', async () => {
    side.ready()
    const stuck = make(), other = act(SUSPEND_EVENT)
    side.answer({ ask: 's2', state: 'suspended' }); await settled()
    assert.deepEqual(stuck, {})
    assert.ok(other.r)
  })

  test('the log: after 30 s, then at a steady pace, and at the end; the act and who asked, nothing of what was asked', async () => {
    side.ready()
    act()
    clock.pass(SLOW_WAIT_MS - 1)
    assert.deepEqual(logs, [])
    clock.pass(1)
    assert.equal(logs.length, 1)
    clock.pass(3 * SLOW_WAIT_EVERY_MS)
    assert.equal(logs.length, 4)
    side.answer({ ask: 's1', state: 'asleep' })
    clock.pass(HOUR)
    assert.equal(logs.length, 5)
    for (const l of logs) { assert.match(l, /^hibernate asked by owner-1 is /); assert.doesNotMatch(l, /secret/) }
    act(); side.answer({ ask: 's2', state: 'asleep' })
    assert.equal(logs.length, 5, 'one that ends soon says nothing')
  })

  test('a new desk waits for the map as long as it takes, and is owned then', async () => {
    side.ready()
    const s = make()
    assert.equal(emitted[0]!.name, CREATE_AGENT_DESK_EVENT)
    side.answer({ ask: 's1', state: 'created', desk: 'm1' }); await settled()
    clock.pass(HOUR); await settled()
    assert.deepEqual([s, born], [{}, []])
    assert.match(logs[0]!, /the desk m1 .*being-ana/)
    assert.doesNotMatch(logs.join(), /secret/)
    setMap('m1'); await settled()
    assert.deepEqual([s.r, born], [{ id: 'm1', name: 'm1' }, ['m1:being-ana']])
    nothingLeft()
  })

  for (const [how, go, text] of [
    ['the app goes', () => side.windowGone(), /app saiu/],
    ['the desk is closed', () => setMap('other'), /foi fechada/],
  ] as const) test(`the desk was made and ${how} before the map: \`no-map\`, with the desk's id`, async () => {
    side.ready()
    const s = make()
    side.answer({ ask: 's1', state: 'created', desk: 'm1' }); await settled()
    go(); await settled()
    assert.equal(codeOf(s), 'no-map')
    assert.match(s.error!.text, /mesa m1 nasceu/)
    assert.match(s.error!.text, text)
    assert.deepEqual((s.error!.data as { desk: unknown }).desk, { id: 'm1' })
    assert.deepEqual(born, [])
    nothingLeft()
  })

  test("the app's half: says it hears at once and on each connection, answers one that broke off, and says when it stops", async () => {
    const listeners = new Map<string, (p: unknown) => void>()
    const asked: { name: string; args: Record<string, unknown> }[] = []
    let connected = (): void => {}
    const subs = sleepBridge({
      daemon: {
        onEvent: (name: string, l: (p: unknown) => void) => { listeners.set(name, l); return { dispose() {} } },
        onConnected: (l: () => void) => { connected = l; return { dispose() {} } },
        request: async (name: string, args: Record<string, unknown>) => { asked.push({ name, args }) },
      },
      panes: { hibernate: async () => { throw new Error('broke') } },
    } as never)
    connected()
    listeners.get(HIBERNATE_EVENT)!({ ask: 's1', pane: 'p' })
    await settled()
    for (const d of subs) d.dispose()
    const page = asked[0]!.args.page
    assert.equal(typeof page, 'string')
    assert.deepEqual(asked, [
      { name: READY_REQUEST, args: { page } }, { name: READY_REQUEST, args: { page } },
      { name: HIBERNATED_REQUEST, args: { ask: 's1', state: 'failed' } },
      { name: READY_REQUEST, args: { page, away: true } },
    ])
  })
})
