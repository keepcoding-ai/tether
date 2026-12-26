// `context.head`, for beings: what the "Contexto" pad shows of a pane, only to a being with the person's power, and to no pane.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { registerContextVerb } from '../../extensions/context/daemon.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { BeingsBench, type Being } from './daemon.beings-bench.ts'

let b: BeingsBench
let ana: Being, bia: Being

beforeEach(async () => {
  b = new BeingsBench()
  await b.start({ id: 'context', activate: (api: TetherDaemon) => [registerContextVerb({
    ...api, verbs: api.verbs, slots: api.slots, reach: api.reach,
    context: {
      fresh: async (id: string) => (id === 's1' ? { slotId: id, engine: 'claude', usedTokens: 40_000, windowTokens: 200_000, usedPercent: 20, leftPercent: 80, compactions: { count: 0 }, freshness: 'last-response', source: 'statusline', rev: 4 } : undefined),
      extras: () => ({ effort: 'high' }), composition: async () => ({ categories: [], maxTokens: 200_000, memoryFiles: [], skills: [], agents: [], mcpTools: [], at: 1 }),
    } as never,
  })] })
  await b.setMap({ desks: [{ id: 'p1', name: 'Obra', kind: 'queue', panes: [] }], drawer: [] })
  await b.addPane('s1', 'p1')
  await b.addPane('s2', 'p1')
  ana = await b.register('Ana', true)
  bia = await b.register('Bia Luz')
})
afterEach(() => b.stop())

test('a total being reads what the pad shows; a pane with no measured agent and one nobody has are refused', async () => {
  const head = await b.does(ana, 'context.head', { pane: 's1' })
  assert.deepEqual([head.context.usedPercent, head.extras.effort, head.composition.maxTokens], [20, 'high', 200_000])
  const code = async (pane: string): Promise<string | undefined> => { const r = await b.run(ana, 'context.head', { pane }); return r.ok ? undefined : r.code }
  assert.deepEqual([await code('s2'), await code('s9')], ['unsupported', 'unknown-pane'])
})

test('an isolated being does not find it, and no pane is offered it', async () => {
  const said = async (id: string): Promise<string> => JSON.stringify(await b.run(bia, id, { pane: 's1' })).replaceAll(id, 'X')
  assert.equal(await said('context.head'), await said('context.nope'))
  for (const exit of ['mcp', 'cli'] as const) assert.deepEqual(b.door.verbs.list(exit).filter((v) => v.verb.ns === 'context'), [])
})
