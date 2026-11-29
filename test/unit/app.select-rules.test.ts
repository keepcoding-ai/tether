// The select button's pure rules (app/renderer/select-rules.ts).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { FILTER_FROM, buttonText, filterLine, filterRows, filterable, nextQuery, startIndex } from '../../app/renderer/select-rules.ts'
import type { SelectRow } from '../../app/renderer/select-rules.ts'

const opt = (value: string, label = value) => ({ value, label })
const many: SelectRow[] = Array.from({ length: FILTER_FROM + 1 }, (_, i) => opt(`v${i}`, `Agente ${i}`))
const labels = (rows: readonly SelectRow[]): string[] => rows.map(r => (r === 'sep' ? '--' : 'heading' in r ? `# ${r.heading}` : r.label))

describe('select rules', () => {
  test('the filter shows only above eight options', () => {
    assert.equal(filterable(many.slice(0, FILTER_FROM)), false)
    assert.equal(filterable(many), true)
    assert.equal(filterable([{ heading: 'A' }, 'sep', ...many.slice(0, FILTER_FROM)]), false)
  })

  test('button text: the option, else the stand-in, else the placeholder', () => {
    const rows = [opt('a', 'Alfa')]
    assert.equal(buttonText(rows, 'a'), 'Alfa')
    assert.equal(buttonText(rows, 'x', { value: 'x', label: 'mesa apagada' }), 'mesa apagada')
    assert.equal(buttonText(rows, 'x', undefined, 'Escolha'), 'Escolha')
    assert.equal(buttonText(rows, 'x'), '')
  })

  test('a query keeps matching options, with accents and case ignored and letters apart', () => {
    const rows: SelectRow[] = [opt('1', 'Atrium'), opt('2', 'Prima'), opt('3', 'Árvore')]
    assert.deepEqual(labels(filterRows(rows, 'arv')), ['Árvore'])
    assert.deepEqual(labels(filterRows(rows, 'ptm')), [])
    assert.deepEqual(labels(filterRows(rows, '')), ['Atrium', 'Prima', 'Árvore'])
  })

  test('headings and separators with nothing under them go', () => {
    const rows: SelectRow[] = [{ heading: 'Vivos' }, opt('1', 'Atrium'), 'sep', { heading: 'Parados' }, opt('2', 'Prima'), 'sep', opt('3', 'Zeta')]
    assert.deepEqual(labels(filterRows(rows, 'prim')), ['# Parados', 'Prima'])
    assert.deepEqual(labels(filterRows(rows, 'z')), ['Zeta'])
    assert.deepEqual(labels(filterRows(rows, 'a')), ['# Vivos', 'Atrium', '--', '# Parados', 'Prima', '--', 'Zeta'])
  })

  test('the keyboard starts on the current option, else the first enabled one', () => {
    const rows: SelectRow[] = [{ heading: 'G' }, { value: 'a', label: 'A', disabled: true }, opt('b'), opt('c')]
    assert.equal(startIndex(rows, 'c'), 2)
    assert.equal(startIndex(rows, 'a'), 1)
    assert.equal(startIndex(rows, 'zzz'), 1)
    assert.equal(startIndex([], 'a'), -1)
  })

  test('which keys feed the filter', () => {
    assert.equal(nextQuery('', { key: 'a' }), 'a')
    assert.equal(nextQuery('ab', { key: 'Backspace' }), 'a')
    assert.equal(nextQuery('', { key: ' ' }), undefined)
    assert.equal(nextQuery('ab', { key: ' ' }), 'ab ')
    assert.equal(nextQuery('', { key: 'ArrowDown' }), undefined)
    assert.equal(nextQuery('', { key: 'c', ctrlKey: true }), undefined)
  })

  test('the filter line', () => {
    assert.equal(filterLine('', 5), 'Digite para filtrar')
    assert.equal(filterLine('ab', 0), 'Nada com “ab”')
    assert.equal(filterLine('ab', 2), 'Filtro: ab')
  })
})
