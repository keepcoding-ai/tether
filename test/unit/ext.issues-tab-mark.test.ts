// The discreet mark on a row of the pad whose issue has its tab open: hidden with no tab, shown with one, gone after, and the
// title, the pill and the button of the first line stay where they were.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import './issues-pane-rig.ts'
import type { FNode } from './issues-pane-rig.ts'
import { bindRow, createRow, type IssueItem, type RowEnv } from '../../extensions/issues/renderer/pad-rows.ts'
import type { Summary } from '../../extensions/issues/schema.ts'

const summary: Summary = {
  id: 'i_0000001', number: 1, title: 'Uma issue', stage: 'doing', to: 'user', toName: 'Você', openedBy: 's_a', openedByName: 'Ana', tags: [],
  created: '2026-12-01T10:00:00.000Z', updated: '2026-12-10T10:00:00.000Z', withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0,
  counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 },
}
const item: IssueItem = { kind: 'issue', key: 'g|i_0000001', id: 'i_0000001', you: false, closed: false }

const open = new Set<string>()
const env: RowEnv = {
  summary: () => summary,
  now: () => Date.parse('2026-12-14T10:00:00.000Z'),
  terms: () => [],
  loose: () => false,
  chip: () => ({ key: 'none', build: () => undefined }),
  tabOpen: (id) => open.has(id),
  picked: () => false,
  groupPicked: () => false,
  box: () => undefined,
  linkify: (t) => document.createTextNode(t),
}

test('the number comes before the title, quiet to a screen reader; the title keeps its words and its accessible name says the number once', () => {
  const row = createRow('issue') as unknown as FNode
  const [no, title] = row.children[0]!.children[0]!.children as [FNode, FNode]
  bindRow(row as never, item, env)
  assert.equal(no.textContent, '#1')
  assert.equal(no.getAttribute('aria-hidden'), 'true')
  assert.equal(title.textContent, 'Uma issue')
  assert.equal(title.getAttribute('aria-label'), 'issue 1: Uma issue')
  assert.equal(title.title, 'issue 1: Uma issue')

  bindRow(row as never, { ...item, closed: true }, { ...env, terms: () => [{ w: 'issue' }] })
  assert.equal(no.textContent, '#1', 'the closed ones too')
  assert.deepEqual(title.querySelectorAll('mark').map((m) => m.textContent), ['issue'], 'the search still lights the title')
  assert.equal(title.textContent, 'Uma issue')
})

test('the tab mark follows the tab and the first line keeps its order', () => {
  const row = createRow('issue') as unknown as FNode
  const line = row.children[0]!.children[0]!
  const classes = (): string[] => line.children.map((c) => c.className.split(' ')[0]!)
  assert.deepEqual(classes(), ['ip-no', 'ip-rt', 'ip-tabon', 'ip-ask', 'ip-res'])

  bindRow(row as never, item, env)
  const mark = line.children[2]!
  assert.equal(mark.hidden, true)
  assert.equal(line.children[1]!.textContent, 'Uma issue')

  open.add(item.id)
  bindRow(row as never, item, env)
  assert.equal(mark.hidden, false)
  assert.equal(mark.title, 'Já aberta numa guia')
  assert.equal(mark.textContent, 'Já aberta numa guia')
  assert.equal(line.children[1]!.textContent, 'Uma issue')
  assert.deepEqual(classes(), ['ip-no', 'ip-rt', 'ip-tabon', 'ip-ask', 'ip-res'])

  open.delete(item.id)
  bindRow(row as never, item, env)
  assert.equal(mark.hidden, true)
})
