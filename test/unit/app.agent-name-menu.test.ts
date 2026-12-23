// The shared menu of an agent's name: its rows with and without a pane, the identity rows in place, the caller's ids and runs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentNameRows } from '../../app/renderer/agent-name-menu.ts'
import type { ContextMenuRow } from '../../app/renderer/ext-api.ts'

const calls: string[] = []
const build = (noDesk?: boolean): ContextMenuRow[] => agentNameRows({
  name: 'Ana',
  ...(noDesk === undefined ? {} : { noDesk }),
  ids: { go: 'x.go', peek: 'x.peek', copy: 'x.copy' },
  run: { go: () => calls.push('go'), peek: () => calls.push('peek'), copy: () => calls.push('copy') },
  identity: () => [{ id: 'core.rename', icon: 'pencil', label: 'Renomear…', run: () => {} }],
})
const shape = (rows: ContextMenuRow[]): string[] =>
  rows.map(r => (r === 'sep' ? 'sep' : 'heading' in r ? `# ${r.heading}` : [r.id, r.label, r.hint ?? ''].join('|')))
const runAll = (rows: ContextMenuRow[]): string[] => {
  calls.length = 0
  for (const r of rows) if (r !== 'sep' && !('heading' in r)) r.run()
  return [...calls]
}

test('with a pane: go, peek, the identity rows in place, the link', () => {
  assert.deepEqual(shape(build()), ['# Ana', 'x.go|Ir para a guia|Clique', 'x.peek|Espiar|Alt+clique', 'core.rename|Renomear…|', 'sep', 'x.copy|Copiar link|'])
})

test('without a pane: no go row, and peek is the click', () => {
  assert.deepEqual(shape(build(true)), ['# Ana', 'x.peek|Espiar|Clique', 'core.rename|Renomear…|', 'sep', 'x.copy|Copiar link|'])
})

test('each row runs what the caller gave', () => {
  assert.deepEqual(runAll(build()), ['go', 'peek', 'copy'])
  assert.deepEqual(runAll(build(true)), ['peek', 'copy'])
})
