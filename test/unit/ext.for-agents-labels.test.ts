// Tether for agents: `agents label`, `agents labels` and the labels in `agents list`. The write is the app's, asked through the
// bridge of hibernate; reading takes layout.json and the slots. Real ownership rules over fake deps, no tetherd.
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, test } from 'node:test'
import type { ExtRequestHandler } from '../../src/daemon/door/types.ts'
import type { VerbCaller, VerbResult } from '../../src/daemon/ext-api.ts'
import { failOf, type VerbDeps } from '../../extensions/for-agents/daemon/verbs/common.ts'
import { SleepBridge } from '../../extensions/for-agents/daemon/verbs/hibernate.ts'
import { labelsVerb, labelVerb } from '../../extensions/for-agents/daemon/verbs/labels.ts'
import { effective, type PaneFacts } from '../../extensions/for-agents/rules.ts'
import { ownersOnly } from './ext.for-agents-fake-store.ts'

const OWNER = 'owner-1'
const SLOT = 'slot-1'
const NOTE = 'note:1'
const FOREIGN = 'slot-foreign'

describe('for-agents: labels', () => {
  let answer: string
  let emitted: Record<string, unknown>[]
  let deps: VerbDeps
  const caller = { slotId: OWNER, proven: true } as VerbCaller
  const codeOf = (r: VerbResult): unknown => (r.data as { error?: string } | undefined)?.error
  const label = (args: Record<string, unknown>): Promise<VerbResult> => labelVerb.run(deps, caller, args).catch(failOf)

  beforeEach(() => {
    answer = 'labeled'; emitted = []
    const home = mkdtempSync(join(tmpdir(), 'tether-labels-'))
    writeFileSync(join(home, 'layout.json'), JSON.stringify({
      labels: [{ id: 'l-1', name: 'Bug', color: 'red', icon: 'bug' }, { id: 'l-2', name: 'Ideia', color: 'blue', icon: 'tag' }],
      desks: [{ panels: { [NOTE]: { id: NOTE, params: { labels: ['l-1', 'gone'] } } } }],
    }))
    let handler: ExtRequestHandler<unknown>
    const facts = (id: string): PaneFacts => (id === FOREIGN ? { id } : { id, owner: { owner: OWNER, since: '', givenBy: 'user' } })
    const api = {
      events: {
        emit: (name: string, payload: unknown) => {
          const ev = payload as { ask: string }
          emitted.push({ name, ...(payload as object) })
          queueMicrotask(() => { void handler({ ask: ev.ask, state: answer }, { client: 'app' }) })
        },
      },
      requests: { handle: (_n: string, h: ExtRequestHandler<unknown>) => { handler = h; return { dispose() {} } } },
    }
    const bridge = new SleepBridge(api as never, 50)
    bridge.listen()
    deps = {
      api: {
        ...api, home,
        slots: { get: (id: string) => (id === SLOT || id === OWNER ? { slotId: id, kind: 'soul', name: id, cwd: '/x', labels: ['l-1'] } : undefined), userFree: () => true },
        desks: { map: () => ({ desks: [{ id: 'a', name: 'a', panes: [{ id: SLOT }, { id: NOTE }] }], drawer: [] }) },
        log: () => {},
      },
      store: ownersOnly({
        panesOf: () => new Set([OWNER, SLOT, NOTE]),
        paneFacts: facts, deskOfPane: () => undefined, frozen: () => new Set(),
        effectiveOf: (id: string) => effective(facts(id), undefined, new Set()),
        recordLast: async () => ({}),
      }),
      gate: { check: () => undefined },
      sleep: bridge,
    } as unknown as VerbDeps
  })

  test('the change goes to the app for a pane of the caller, its own included', async () => {
    for (const guia of [SLOT, OWNER]) { const r = await label({ guia, add: ['bug'], color: 'red' }); assert.equal(r.isError, undefined, r.text) }
    assert.deepEqual(emitted.map((e) => [e.name, e.pane, e.add, e.remove, e.color]), [SLOT, OWNER].map((p) => ['label-pane', p, ['bug'], [], 'red']))
  })

  test('refusals: not commanded, nothing to do, a bad colour; the app answers come back', async () => {
    assert.equal(codeOf(await label({ guia: FOREIGN, add: ['x'] })), 'not-commanded')
    assert.equal(codeOf(await label({ guia: SLOT })), 'bad-request')
    assert.equal(codeOf(await label({ guia: SLOT, add: ['x'], color: 'mauve' })), 'bad-request')
    assert.deepEqual(emitted, [])
    answer = 'bad-icon'
    assert.equal(codeOf(await label({ guia: SLOT, add: ['x'], icon: 'nope' })), 'bad-request')
  })

  test('the catalog with how many panes wear each, slot and slotless', async () => {
    const r = await labelsVerb.run(deps, caller, {})
    assert.deepEqual((r.data as { labels: { name: string; panes: number }[] }).labels.map((l) => [l.name, l.panes]), [['Bug', 2], ['Ideia', 0]])
  })
})
