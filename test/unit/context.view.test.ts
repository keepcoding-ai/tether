// The age and the line the ports of the context service answer with (src/context/view.ts).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { ContextGauge } from '../../src/context/gauge.ts'
import { contextLine, withAge } from '../../src/context/view.ts'

const base: ContextGauge = {
  slotId: 's1', engine: 'claude', usedTokens: 46_800, windowTokens: 200_000, usedPercent: 23.4, leftPercent: 76.6,
  measuredAt: '2026-12-07T10:00:00.000Z', freshness: 'last-response', source: 'statusline', rev: 3,
}
const now = Date.parse('2026-12-07T10:00:12.400Z')

describe('context view', () => {
  test('age is computed at the answer, whole seconds; absent without measuredAt', () => {
    assert.equal(withAge(base, now).ageSeconds, 12)
    assert.equal(withAge({ ...base, measuredAt: undefined }, now).ageSeconds, undefined)
    assert.equal('ageSeconds' in base, false, 'the stored gauge is not touched')
  })

  test('the line: used, tokens, threshold, freshness, age, compactions', () => {
    const g = withAge({ ...base, autoCompact: { enabled: true, thresholdPercent: 83.5 }, compactions: { count: 1 } }, now)
    assert.equal(contextLine(g), 'contexto: 23,4% usado (46.800 de 200.000 tokens), autocompacta em 83,5%; dado da última resposta, há 12 s; 1 compactação nesta sessão')
  })

  test('the engine number apart; a discrepancy says to go by the larger', () => {
    assert.match(contextLine(withAge({ ...base, engineReported: { usedPercent: 24 } }, now)), /o motor mostra 24,0%;/)
    const d = contextLine(withAge({ ...base, engineReported: { usedPercent: 59 }, discrepancy: true }, now))
    assert.match(d, /o motor mostra 59,0%, divergente da régua: guie-se pelo maior \(59,0%\)/)
  })

  test('unknown says why', () => {
    assert.equal(contextLine({ slotId: 's1', engine: 'claude', freshness: 'unknown', source: 'statusline', rev: 0 }), 'contexto: desconhecido (ainda sem leitura do motor)')
  })
})
