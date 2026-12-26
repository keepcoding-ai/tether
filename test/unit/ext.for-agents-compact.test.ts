// `agents compact` (extensions/for-agents/daemon/verbs/compact.ts): the compaction command written for each engine, codex's
// refusal of a file or instructions, and the verb on stubs (de si deferred into PendingCommands, codex refused before anything
// is queued, `pendingCompact` of `agents context` while the compaction waits). The whole loop on a real tetherd is in
// ext.for-agents-compact-loop.test.ts.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { compactCommand, compactVerb } from '../../extensions/for-agents/daemon/verbs/compact.ts'
import { contextVerb } from '../../extensions/for-agents/daemon/verbs/context.ts'
import { PendingCommands } from '../../extensions/for-agents/daemon/verbs/command.ts'
import { conductorRegistry, type Conductor } from '../../extensions/for-agents/conductor-api.ts'
import type { VerbDeps } from '../../extensions/for-agents/daemon/verbs/common.ts'
import type { ContextGauge } from '../../src/context/gauge.ts'
import { ownersOnly } from './ext.for-agents-fake-store.ts'

const FILE = 'C:/atrium/.tmp/context-atrium.md'
const codeOf = (fn: () => unknown): string | undefined => { try { fn(); return undefined } catch (e) { return (e as { code?: string }).code } }

describe('compactCommand: the translation by engine', () => {
  for (const engine of ['claude', 'soul', 'hands']) {
    test(`${engine}: /compact with the file and the instructions, each part only when given`, () => {
      assert.deepEqual(compactCommand(engine, FILE, 'Keep the milestone list.'), { name: 'compact', args: `Also retain the information in ${FILE}. Keep the milestone list.` })
      assert.deepEqual(compactCommand(engine, FILE), { name: 'compact', args: `Also retain the information in ${FILE}.` })
      assert.deepEqual(compactCommand(engine, undefined, 'Keep the decisions.'), { name: 'compact', args: 'Keep the decisions.' })
      assert.deepEqual(compactCommand(engine), { name: 'compact' })
      assert.deepEqual(compactCommand(engine, '  ', ' \n '), { name: 'compact' }, 'blank parts are absent')
      assert.deepEqual(compactCommand(engine, undefined, 'line one\nline two'), { name: 'compact', args: 'line one line two' }, 'instructions fit one line')
    })
  }

  test('codex: bare /compact; a file or instructions refuse with unsupported-instructions', () => {
    assert.deepEqual(compactCommand('codex'), { name: 'compact' })
    assert.equal(codeOf(() => compactCommand('codex', FILE)), 'unsupported-instructions')
    assert.equal(codeOf(() => compactCommand('codex', undefined, 'keep it')), 'unsupported-instructions')
    assert.equal(codeOf(() => compactCommand('codex', FILE, 'keep it')), 'unsupported-instructions')
  })

  test('a pane with no engine the tether compacts: unsupported; a file over two lines: bad-request', () => {
    assert.equal(codeOf(() => compactCommand('shell')), 'unsupported')
    assert.equal(codeOf(() => compactCommand(undefined)), 'unsupported')
    assert.equal(codeOf(() => compactCommand('claude', 'a\nb')), 'bad-request')
  })
})

describe('agents compact on stubs', () => {
  const fake: Conductor = {
    id: 'cpfake',
    match: (t) => (t.paneId.startsWith('cp-') ? 1000 : undefined),
    capabilities: [{ id: 'command', label: 'c' }],
    command: async () => ({ value: undefined, proven: true }),
  }

  /** One pane `cp-<kind>` given to itself ("de si"), with a gauge the service serves. */
  function make(kind: string): { deps: VerbDeps; pending: PendingCommands; pane: string; dispose(): void } {
    const pane = `cp-${kind}`
    const reg = conductorRegistry.register(fake)
    const pending = new PendingCommands()
    const slot = { slotId: pane, kind, status: 'running', turn: 'busy' }
    const gauge: ContextGauge = { slotId: pane, engine: kind as ContextGauge['engine'], usedTokens: 600_000, windowTokens: 1_000_000, usedPercent: 60, leftPercent: 40, measuredAt: new Date().toISOString(), freshness: 'live', source: 'events:context-state', rev: 1 }
    const deps = {
      api: {
        slots: { get: (id: string) => (id === pane ? slot : undefined) },
        desks: { map: () => undefined },
        delivery: { claim: () => ({ release: () => {} }), quiet: () => true },
        context: { fresh: async (id: string) => (id === pane ? gauge : undefined) },
        log: () => {},
      },
      store: ownersOnly({
        panesOf: () => new Set([pane]),
        effectiveOf: () => ({ commander: pane, via: 'self', hand: 'owner' }),
        inventoryOf: () => ({}),
        recordLast: async () => {},
      }),
      gate: { check: () => undefined },
      pending,
    } as unknown as VerbDeps
    pending.bind(deps)
    return { deps, pending, pane, dispose: () => { pending.dispose().dispose(); reg.dispose() } }
  }
  const caller = (slotId: string) => ({ slotId, state: { slotId, kind: 'soul' }, via: 'mcp', proven: true }) as never

  test('de si: deferred into the queue with the translated arguments; agents context shows pendingCompact until it runs', async () => {
    const t = make('soul')
    try {
      const before = await contextVerb.run(t.deps, caller(t.pane), {})
      assert.equal((before.data as Record<string, unknown>).pendingCompact, undefined)
      const r = await compactVerb.run(t.deps, caller(t.pane), { file: FILE, instructions: 'Keep M7.' })
      assert.deepEqual([(r.data as Record<string, unknown>).deferred, (r.data as Record<string, unknown>).return], [true, true])
      assert.equal(t.pending.has(t.pane, 'compact'), true)
      const queued = (t.pending as unknown as { byPane: Map<string, { args?: string }[]> }).byPane.get(t.pane)!
      assert.equal(queued[0]!.args, `Also retain the information in ${FILE}. Keep M7.`)
      const during = await contextVerb.run(t.deps, caller(t.pane), {})
      assert.equal((during.data as Record<string, unknown>).pendingCompact, true)
      assert.match(during.text, /compactação pendente/)
    } finally { t.dispose() }
  })

  test('codex with a file: unsupported-instructions, and nothing is queued; bare: deferred', async () => {
    const t = make('codex')
    try {
      await assert.rejects(compactVerb.run(t.deps, caller(t.pane), { file: FILE }), (e: { code?: string }) => e.code === 'unsupported-instructions')
      assert.equal(t.pending.count(t.pane), 0)
      const r = await compactVerb.run(t.deps, caller(t.pane), {})
      assert.equal((r.data as Record<string, unknown>).deferred, true)
      const queued = (t.pending as unknown as { byPane: Map<string, { args?: string }[]> }).byPane.get(t.pane)!
      assert.equal(queued[0]!.args, undefined, 'codex gets /compact bare')
    } finally { t.dispose() }
  })
})
