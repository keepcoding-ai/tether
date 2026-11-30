// The Kanban's and the List's rules by tier (board-rules.ts), and the Kanban tab kept in the pane's state.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activeTab, kanbanUsesTabs, LIST_COLUMNS } from '../../extensions/efforts/renderer/board-rules.ts'
import { readState, stateParams } from '../../extensions/efforts/renderer/workbench-rules.ts'

const col = (status: 'queued' | 'doing' | 'stalled' | 'review' | 'done', total: number, filtered = total) => ({ status, total, filtered })

test('only the mobile Kanban uses tabs', () => {
  assert.equal(kanbanUsesTabs('mobile'), true)
  for (const t of ['tablet', 'desktop', 'wide'] as const) assert.equal(kanbanUsesTabs(t), false)
})

test('the open tab: the remembered one, else the first column with someone, else the first', () => {
  const cols = [col('queued', 0), col('doing', 2), col('stalled', 0), col('review', 1), col('done', 0)]
  assert.equal(activeTab(cols, 'review'), 'review')
  assert.equal(activeTab(cols, undefined), 'doing')
  assert.equal(activeTab(cols, 'nope'), 'doing')
  assert.equal(activeTab([col('queued', 0), col('doing', 3, 0)], undefined), 'doing', 'filtered out but present')
  assert.equal(activeTab([col('queued', 0), col('doing', 0)], undefined), 'queued')
})

test('the List columns grow with the tier and always start with the title', () => {
  assert.deepEqual(LIST_COLUMNS.tablet, ['title', 'status', 'owner', 'decision'])
  assert.equal(LIST_COLUMNS.desktop.length, 7)
  assert.equal(LIST_COLUMNS.wide.length, 8)
  assert.ok(LIST_COLUMNS.wide.includes('now') && !LIST_COLUMNS.desktop.includes('now'))
  for (const cols of Object.values(LIST_COLUMNS)) assert.equal(cols[0], 'title')
})

test('the remembered tab survives the pane params, and a bad one is dropped', () => {
  const s = readState(stateParams({ ...readState(undefined), tab: 'stalled' }))
  assert.equal(s.tab, 'stalled')
  assert.equal(readState({ wb: { tab: 'zzz' } }).tab, undefined)
  assert.equal('tab' in (stateParams(readState(undefined)).wb as object), false)
})
