// The second pick of creating an issue (renderer/chooser.ts workflowRows): "Nenhum" first, names with their rule counts, no list no pick.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { workflowRows, NO_WORKFLOW } from '../../extensions/issues/renderer/chooser.ts'

const w = (name: string, rules: number) => ({ id: `w_${name}`, name, line: '', rules })

describe('workflow rows of a new issue', () => {
  test('no shared workflows: no rows, so no second pick', () => {
    assert.deepEqual(workflowRows([]), [])
  })
  test('"Nenhum" first (the empty value), then each name with its count', () => {
    const rows = workflowRows([w('Revisão', 3), w('Rápido', 1)])
    assert.equal(rows[0]!.label, 'Nenhum')
    assert.equal(rows[0]!.value, NO_WORKFLOW)
    assert.deepEqual(rows.slice(1).map((r) => r.value), ['Revisão', 'Rápido'])
    assert.equal(rows[1]!.detail, '3 regras')
    assert.equal(rows[2]!.detail, '1 regra')
  })
})
