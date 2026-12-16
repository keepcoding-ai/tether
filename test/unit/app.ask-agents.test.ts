// The renderer half of the agents' asks (app/renderer/ask-agents.ts) on a fake carousel and a fake daemon: `ask:items` is
// reconciled (new ids added with the slot's identity, gone ones removed), a connection reads the list, and an outcome of an
// agent's item goes back as `ask:answer` while a toast's does not.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { toDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { ASK_ANSWER_REQUEST, ASK_ITEMS_EVENT, type AskAnswer, type AskItem, type AskItemsEvent } from '../../app/shared/ask-rules.ts'
import { wireAgentAsks } from '../../app/renderer/ask-agents.ts'
import type { AskCarousel } from '../../app/renderer/ask-card.ts'
import { ExtRequestError, type ExtDaemon } from '../../app/renderer/door/ext-requests.ts'

test('ask:items reconciles the carousel; outcomes of agent items go back as ask:answer', async () => {
  const added: AskItem[] = []
  const removed: string[] = []
  let outcome: ((a: AskAnswer) => void) | undefined
  let opener: ((slotId: string) => void) | undefined
  const carousel = {
    add: (item: AskItem) => { added.push(item); return { dismiss: () => {} } },
    remove: (id: string) => { removed.push(id) },
    onOutcome: (l: (a: AskAnswer) => void) => { outcome = l; return { dispose: () => { outcome = undefined } } },
    setOpenAgent: (o: ((slotId: string) => void) | undefined) => { opener = o },
    setLinkify: () => {},
    snapshot: () => ({ visible: undefined, label: undefined, ids: [] }),
  } satisfies AskCarousel
  let onItems: ((p: AskItemsEvent) => void) | undefined
  let onConnected: (() => void) | undefined
  const requests: { name: string; args: unknown }[] = []
  const daemon: ExtDaemon = {
    request: async <T>(name: string, args?: unknown): Promise<T> => {
      requests.push({ name, args })
      return (name === ASK_ITEMS_EVENT ? { items: [{ id: 'q1', kind: 'question', slotId: 's1', title: 'Q', actions: [{ id: 'y', label: 'Sim' }] }] } : {}) as T
    },
    onEvent: <T>(name: string, l: (p: T) => void) => { assert.equal(name, ASK_ITEMS_EVENT); onItems = l as (p: AskItemsEvent) => void; return toDisposable(() => { onItems = undefined }) },
    retrier: () => ({ failed: () => false, succeeded: () => {}, dispose: () => {} }),
    onConnected: (l: () => void) => { onConnected = l; return toDisposable(() => { onConnected = undefined }) },
  }
  const opened: string[] = []
  const sub = wireAgentAsks({ daemon, carousel, identityOf: (slotId) => ({ kind: 'claude', name: `agent ${slotId}`, seed: slotId }), openAgent: (s) => opened.push(s) })

  onConnected!()
  await new Promise((r) => setImmediate(r))
  assert.equal(added.length, 1)
  assert.deepEqual(added[0]!.agent, { identity: { kind: 'claude', name: 'agent s1', seed: 's1' }, slotId: 's1' })
  assert.ok(!('slotId' in added[0]!))
  opener!('s1')
  assert.deepEqual(opened, ['s1'])

  onItems!({ items: [{ id: 'q1', kind: 'question', slotId: 's1', title: 'Q', actions: [{ id: 'y', label: 'Sim' }] }, { id: 'n1', kind: 'notice', slotId: 's2', title: 'N' }] })
  assert.deepEqual(added.map((i) => i.id), ['q1', 'n1'], 'q1 is not added twice')
  onItems!({ items: [{ id: 'n1', kind: 'notice', slotId: 's2', title: 'N' }] })
  assert.deepEqual(removed, ['q1'])

  outcome!({ id: 'toast-1', outcome: 'expired' })
  outcome!({ id: 'n1', outcome: 'dismissed' })
  assert.deepEqual(requests.filter((r) => r.name === ASK_ANSWER_REQUEST), [{ name: ASK_ANSWER_REQUEST, args: { id: 'n1', outcome: 'dismissed' } }])

  sub.dispose()
  assert.equal(onItems, undefined)
  assert.equal(opener, undefined)
})

for (const [code, logged] of [['unknown-request', 0], ['boom', 1]] as const) {
  test(`ask:items and ask:answer refused with ${code}: console.error called ${logged} time(s) each`, async () => {
    const added: AskItem[] = []
    let outcome: ((a: AskAnswer) => void) | undefined
    let onConnected: (() => void) | undefined
    let onItems: ((p: AskItemsEvent) => void) | undefined
    const carousel = {
      add: (item: AskItem) => { added.push(item); return { dismiss: () => {} } },
      remove: () => {},
      onOutcome: (l: (a: AskAnswer) => void) => { outcome = l; return toDisposable(() => {}) },
      setOpenAgent: () => {},
      setLinkify: () => {},
      snapshot: () => ({ visible: undefined, label: undefined, ids: [] }),
    } satisfies AskCarousel
    const daemon: ExtDaemon = {
      request: async () => { throw new ExtRequestError(code, 'refused') },
      onEvent: <T>(_n: string, l: (p: T) => void) => { onItems = l as (p: AskItemsEvent) => void; return toDisposable(() => {}) },
      retrier: () => ({ failed: () => false, succeeded: () => {}, dispose: () => {} }),
      onConnected: (l: () => void) => { onConnected = l; return toDisposable(() => {}) },
    }
    const logs: unknown[][] = []
    const original = console.error
    console.error = (...a: unknown[]) => { logs.push(a) }
    try {
      const sub = wireAgentAsks({ daemon, carousel, identityOf: (s) => ({ kind: 'claude', name: s, seed: s }), openAgent: () => {} })
      onConnected!()
      await new Promise((r) => setImmediate(r))
      assert.equal(logs.length, logged, 'ask:items')
      assert.equal(added.length, 0)
      onItems!({ items: [{ id: 'n1', kind: 'notice', slotId: 's1', title: 'N' }] })
      outcome!({ id: 'n1', outcome: 'dismissed' })
      await new Promise((r) => setImmediate(r))
      assert.equal(logs.length, logged * 2, 'ask:answer')
      sub.dispose()
    } finally { console.error = original }
  })
}
