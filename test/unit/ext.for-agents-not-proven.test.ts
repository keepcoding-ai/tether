// Who does not prove its identity does not touch what a slot owns: the CLI runs an `agents` verb in the name of any slot it is
// told, so everything but a pure read is refused before it runs (`not-proven`). By the door's real registry and the real
// ownership store, with objects and desks in memory.
import assert from 'node:assert/strict'
import { after, beforeEach, describe, test } from 'node:test'
import { OwnershipStore } from '../../extensions/for-agents/daemon/ownership.ts'
import { AGENT_VERBS, registerVerbs } from '../../extensions/for-agents/daemon/verbs.ts'
import type { Ownership } from '../../extensions/for-agents/rules.ts'
import { assertRefused, codeOf, data, doorFor, failsClosed, sweep, type Gated } from './not-proven-rig.ts'

// A owns desk "obra", where B's own pane sits.
const A = 'a', B = 'b'
const NAMES: Record<string, string> = { a: 'Atrium', b: 'Bia' }
const FREE = ['list', 'context', 'labels']
const PROOF = ['open', 'send', 'interrupt', 'read-screen', 'last-answer', 'answer', 'command', 'type', 'keys', 'close', 'restart', 'computer', 'hibernate', 'suspend', 'wake', 'move', 'give', 'give-desk', 'revoke', 'hand', 'inventory', 'controls', 'compact', 'request', 'label']

describe('agents: without the proof of identity only reading runs', () => {
  let door: ReturnType<typeof doorFor>
  let objects: Map<string, unknown>
  let store: OwnershipStore
  const logs: string[] = []
  const disposables: { dispose(): void }[] = []
  const drop = (): void => { for (const d of disposables.splice(0)) d.dispose() }
  after(drop)

  beforeEach(() => {
    drop()
    logs.length = 0
    const map = { desks: [{ id: 'obra', name: 'obra', kind: 'queue', panes: [{ id: A, type: 'terminal' }, { id: B, type: 'terminal' }] }], drawer: [] }
    objects = new Map([['desk:obra:owner', { owner: A, since: 't0', givenBy: 'user' } satisfies Ownership]])
    const none = { dispose: () => {} }
    const desks = { map: () => map, deskOf: (p: string) => map.desks.find((d) => d.panes.some((x) => x.id === p)), onDidChange: () => none, ready: Promise.resolve() }
    const objs = {
      get: (kind: string, id: string, key: string) => objects.get(`${kind}:${id}:${key}`),
      set: async (kind: string, id: string, key: string, value: unknown) => { if (value === undefined) objects.delete(`${kind}:${id}:${key}`); else objects.set(`${kind}:${id}:${key}`, value) },
      entries: (kind: string, key: string) => [...objects].filter(([k]) => k.startsWith(`${kind}:`) && k.endsWith(`:${key}`)).map(([k, v]) => [k.split(':')[1], v]),
      onDidChange: () => none, ready: Promise.resolve(),
    }
    const slot = (id: string) => (NAMES[id] ? { slotId: id, kind: 'claude', name: NAMES[id], cwd: '/x', status: 'running' } : undefined)
    door = doorFor('agents', slot)
    store = new OwnershipStore(objs as never, desks as never, () => 't1')
    const api = {
      desks, objects: objs, onSlot: () => none, log: (m: string) => { logs.push(m) },
      slots: { get: slot, list: () => [slot(A), slot(B)], onState: () => none },
      events: { emit: () => {} }, requests: { handle: () => none, onConnClosed: () => none }, delivery: { pathOf: () => 'inside', pending: () => [] },
      context: { fresh: async (slotId: string) => ({ slotId, engine: 'claude', usedTokens: 1000, windowTokens: 200_000, usedPercent: 0.5, at: new Date().toISOString() }) }, verbs: door.verbs,
    }
    disposables.push(...registerVerbs(api as never, { store, gate: {} as never }))
  })

  const snapshot = (): string => JSON.stringify([...objects])

  test('every verb: refused without proof unless it is one of the free reads', async () => {
    await sweep({ ns: 'agents', defs: AGENT_VERBS as readonly Gated[], run: door.run, logs, who: A, other: B, free: FREE, proof: PROOF })
  })

  test('a verb that does not say, or whose rule throws, is refused', async () => {
    await failsClosed({ ns: 'agents', def: AGENT_VERBS.find((v) => v.name === 'list') as Gated, run: door.run, logs, who: A })
  })

  test('the reads run marked', async () => {
    const was = snapshot()
    for (const name of FREE) {
      const r = await door.run(A, name)
      assert.equal(codeOf(r), 'ok', r.text)
      assert.equal(data(r).proven, false, name)
    }
    assert.equal(snapshot(), was)
  })

  test('attack: B names A\'s slot to give itself a pane of A\'s desk: refused, the ownership stays; A with its key does it', async () => {
    const args = { guia: B, to: B }
    const was = snapshot()
    for (const key of [undefined, 'wrong', `key-${B}`]) {
      for (const [name, a] of [['give', args], ['revoke', { guia: B }]] as const) assertRefused(await door.run(A, name, a, key), 'agents', name, A, logs)
      assert.equal(snapshot(), was)
    }
    const r = await door.run(A, 'give', args, `key-${A}`)
    assert.equal(codeOf(r), 'ok', r.text)
    assert.notEqual(snapshot(), was)
    assert.equal(store.effectiveOf(B).commander, B)
  })
})
