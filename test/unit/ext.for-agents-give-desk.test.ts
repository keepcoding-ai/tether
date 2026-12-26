// Tether for agents: `agents give-desk`. The verb runs on fake deps (no tetherd) over the real OwnershipStore: the objects and
// the desk map are in memory, and the app's half of the bridge is played by the test (it hears `create-agent-desk`, adds the
// desk to the map a moment later and answers `hibernated { state: 'created', desk }`, as renderer/sleep.ts does). The
// refusals come before anything reaches the app.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { VerbCaller, VerbResult } from '../../src/daemon/ext-api.ts'
import type { DeskMap } from '../../src/daemon/protocol.ts'
import { OwnershipStore } from '../../extensions/for-agents/daemon/ownership.ts'
import { failOf, type VerbDeps } from '../../extensions/for-agents/daemon/verbs/common.ts'
import { giveDeskVerb } from '../../extensions/for-agents/daemon/verbs/give-desk.ts'
import { SleepBridge } from '../../extensions/for-agents/daemon/verbs/hibernate.ts'
import { CREATE_AGENT_DESK_EVENT, type CreateAgentDeskEvent } from '../../extensions/for-agents/sleep-names.ts'
import type { Ownership } from '../../extensions/for-agents/rules.ts'
import { fakeAppSide } from './ext.for-agents-app-side.ts'

// A owns desk "obra", where B's own pane sits; B owns desk "casa", where C's sits; D sits in a desk nobody owns.
const A = 'a', B = 'b', C = 'c', D = 'd'
const NAMES: Record<string, string> = { a: 'Atrium', b: 'Bia', c: 'Caio', d: 'Duda' }
const desk = (id: string, panes: string[], agent = false) => ({ id, name: id, kind: 'queue' as const, ...(agent ? { agent: true as const } : {}), panes: panes.map((p) => ({ id: p, type: 'terminal' })) })
const given = (owner: string): Ownership => ({ owner, since: 't0', givenBy: 'user' })

describe('for-agents: agents give-desk', () => {
  let side: ReturnType<typeof fakeAppSide>
  let map: DeskMap
  let objects: Map<string, unknown>
  let mapListeners: Set<(m: DeskMap) => void>
  let emitted: CreateAgentDeskEvent[]
  let deps: VerbDeps
  let store: OwnershipStore

  const caller = (slotId: string): VerbCaller => ({ slotId, proven: true } as VerbCaller)
  const give = (by: string, to: string): Promise<VerbResult> => giveDeskVerb.run(deps, caller(by), { to }).catch(failOf)
  const codeOf = (r: VerbResult): unknown => (r.data as { error?: string } | undefined)?.error

  beforeEach(() => {
    map = { desks: [desk('obra', [A, B]), desk('casa', [C]), desk('rua', [D])], drawer: [] }
    objects = new Map([['desk:obra:owner', given(A)], ['desk:casa:owner', given(B)]])
    mapListeners = new Set(); emitted = []
    const desks = {
      map: () => map,
      deskOf: (p: string) => map.desks.find((d) => d.panes.some((x) => x.id === p)),
      onDidChange: (l: (m: DeskMap) => void) => { mapListeners.add(l); return { dispose() { mapListeners.delete(l) } } },
      ready: Promise.resolve(),
    }
    const objs = {
      get: (kind: string, id: string, key: string) => objects.get(`${kind}:${id}:${key}`),
      set: async (kind: string, id: string, key: string, value: unknown) => { if (value === undefined) objects.delete(`${kind}:${id}:${key}`); else objects.set(`${kind}:${id}:${key}`, value) },
      entries: (kind: string, key: string) => [...objects].filter(([k]) => k.startsWith(`${kind}:`) && k.endsWith(`:${key}`)).map(([k, v]) => [k.split(':')[1], v]),
      ready: Promise.resolve(),
    }
    side = fakeAppSide()
    const api = {
      events: {
        emit: (name: string, payload: unknown) => {
          assert.equal(name, CREATE_AGENT_DESK_EVENT)
          const ev = payload as CreateAgentDeskEvent
          emitted.push(ev)
          // The app makes the desk, answers, and its map reaches the daemon a moment later (the layout's save).
          const id = `m${emitted.length}`
          queueMicrotask(() => { void side.answer({ ask: ev.ask, state: 'created', desk: id }) })
          setTimeout(() => {
            map = { ...map, desks: [...map.desks, { ...desk(id, [], true), name: `Mesa de ${NAMES[ev.agent]}` }] }
            for (const l of mapListeners) l(map)
          }, 5)
        },
      },
      requests: side.requests,
      log: () => {},
      desks,
      objects: objs,
      slots: {
        get: (id: string) => (NAMES[id] ? { slotId: id, kind: 'soul', name: NAMES[id], cwd: '/x', status: 'running' } : undefined),
        list: () => Object.keys(NAMES).map((id) => ({ slotId: id, kind: 'soul', name: NAMES[id], cwd: '/x', status: 'running' })),
      },
    }
    const sleep = new SleepBridge(api as never)
    sleep.listen()
    side.ready()
    store = new OwnershipStore(objs as never, desks as never, () => 't1')
    deps = { api, store, sleep } as unknown as VerbDeps
  })

  test('happy path: the app makes the desk, the agent it governs owns it, givenBy is the caller; the answer has id and name', async () => {
    const r = await give(A, 'Bia')
    assert.equal(r.isError, undefined, r.text)
    assert.deepEqual(emitted.map((e) => e.agent), [B])
    assert.deepEqual((r.data as { desk: unknown }).desk, { id: 'm1', name: 'Mesa de Bia' })
    assert.deepEqual(store.deskOwnership('m1'), { owner: B, since: 't1', givenBy: A })
    assert.match(r.text, /Mesa de Bia/)
  })

  test('to itself: self, by id, by name and as `self`; nothing reaches the app', async () => {
    for (const to of [A, 'Atrium', 'self']) assert.equal(codeOf(await give(A, to)), 'self', to)
    assert.equal(emitted.length, 0)
  })

  test('to an agent it does not govern: not-governed, also one step down the chain (A governs B, B governs C)', async () => {
    assert.equal(codeOf(await give(A, 'Caio')), 'not-governed')
    assert.equal(codeOf(await give(A, D)), 'not-governed')
    const r = await give(B, 'Caio')
    assert.equal(r.isError, undefined, r.text)
    assert.deepEqual(emitted.map((e) => e.agent), [C])
  })

  test('a second agent desk: one-agent-desk names the one it has, and nothing reaches the app', async () => {
    assert.equal((await give(A, B)).isError, undefined)
    const r = await give(A, B)
    assert.equal(codeOf(r), 'one-agent-desk')
    assert.match(r.text, /Mesa de Bia/)
    assert.deepEqual((r.data as { desk: unknown }).desk, { id: 'm1', name: 'Mesa de Bia' })
    assert.equal(emitted.length, 1)
  })

  test('unknown agent: unknown-agent; the app closed: no-app and no owner written', async () => {
    assert.equal(codeOf(await give(A, 'ninguém')), 'unknown-agent')
    side.connClosed()
    assert.equal(codeOf(await give(A, B)), 'no-app')
    assert.equal(store.agentDeskOf(B), undefined)
  })

  test('the store: an agent never gives a common desk nor passes a desk with an owner', async () => {
    await assert.rejects(store.giveDesk('rua', B, A), { code: 'not-owner' })
    map = { ...map, desks: [...map.desks, desk('mx', [], true)] }
    objects.set('desk:mx:owner', given(D))
    await assert.rejects(store.giveDesk('mx', B, A), { code: 'not-owner' })
  })
})
