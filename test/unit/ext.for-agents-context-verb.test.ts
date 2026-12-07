// `agents context` (extensions/for-agents/daemon/verbs/context.ts) on stubs: the caller's own pane without `guia`, the gauge with
// its age and line, `unsupported` when the service does not read the pane. Ownership refusals run on the real daemon in
// ext.for-agents-verbs.test.ts.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { contextVerb } from '../../extensions/for-agents/daemon/verbs/context.ts'
import type { VerbDeps } from '../../extensions/for-agents/daemon/verbs/common.ts'
import type { ContextGauge } from '../../src/context/gauge.ts'

function deps(gauges: Record<string, ContextGauge>, asked: string[]): VerbDeps {
  return {
    api: {
      context: { get: () => undefined, list: () => ({ rev: 0, items: [] }), fresh: async (id: string) => { asked.push(id); return gauges[id] } },
      slots: { get: () => undefined },
    },
  } as unknown as VerbDeps
}
const caller = (slotId: string) => ({ slotId, state: { slotId, kind: 'claude' }, via: 'mcp', proven: true }) as never

describe('agents context', () => {
  test('without guia: the caller\'s own pane, the gauge with ageSeconds, the line as text', async () => {
    const asked: string[] = []
    const g: ContextGauge = { slotId: 'me', engine: 'claude', usedTokens: 40_000, windowTokens: 200_000, usedPercent: 20, leftPercent: 80, engineReported: { usedPercent: 59 }, discrepancy: true, compactions: { count: 2 }, measuredAt: new Date(Date.now() - 4_000).toISOString(), freshness: 'last-response', source: 'statusline', rev: 4 }
    const r = await contextVerb.run(deps({ me: g }, asked), caller('me'), {})
    assert.deepEqual(asked, ['me'])
    const d = r.data as Record<string, unknown>
    assert.equal(d.usedPercent, 20)
    assert.deepEqual(d.engineReported, { usedPercent: 59 })
    assert.equal(d.discrepancy, true)
    assert.ok((d.ageSeconds as number) >= 4)
    assert.match(r.text, /^contexto: 20,0% usado .*guie-se pelo maior \(59,0%\).*2 compactações nesta sessão$/)
    const own = await contextVerb.run(deps({ me: g }, asked), caller('me'), { guia: 'me' })
    assert.equal((own.data as Record<string, unknown>).usedPercent, 20, 'naming its own pane is the same')
  })

  test('a pane the service does not read: unsupported', async () => {
    await assert.rejects(contextVerb.run(deps({}, []), caller('shell'), {}), (e: { code?: string }) => e.code === 'unsupported')
  })
})
