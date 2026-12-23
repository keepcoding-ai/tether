// The toolbar's tab search (app/renderer/session-search-rules.ts), pure: matching, ranking, selection.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { activationOf, endedLabel, moveSelection, namesLabel, panesByLabel, rowChips, searchTabs, SEARCH_LIMIT, type SearchTab } from '../../app/renderer/session-search-rules.ts'
import type { Label } from '../../app/shared/label-rules.ts'

const S: SearchTab[] = [
  { id: 'a1b2c3', title: 'budget-management' },
  { id: 'd4e5f6', title: 'kai-aware' },
  { id: '9z8y7x', title: '' },
  { id: 'bb0000', title: 'Próxima entrega' },
]

describe('searchTabs', () => {
  test('empty query lists nothing', () => {
    assert.deepEqual(searchTabs('  ', S), [])
  })
  test('fuzzy match on the title, with positions', () => {
    const r = searchTabs('kaw', S)
    assert.equal(r.length, 1)
    assert.equal(r[0]!.id, 'd4e5f6')
    assert.deepEqual(r[0]!.positions, [0, 4, 5])
  })
  test('accents do not matter', () => {
    assert.equal(searchTabs('proxima', S)[0]!.id, 'bb0000')
  })
  test('no title falls back to the slot id as label', () => {
    const r = searchTabs('9z8', S)
    assert.equal(r[0]!.label, '9z8y7x')
    assert.deepEqual(r[0]!.positions, [0, 1, 2])
  })
  test('slot id prefix matches even when the title does not, and ranks first', () => {
    const r = searchTabs('a1b', S)
    assert.equal(r[0]!.id, 'a1b2c3')
    assert.deepEqual(r[0]!.positions, [])
    const b = searchTabs('b', S)
    assert.equal(b[0]!.id, 'bb0000')
    assert.ok(b.some(h => h.id === 'a1b2c3'))
  })
  test('no match is excluded; limit applies', () => {
    assert.deepEqual(searchTabs('qqq', S), [])
    assert.equal(searchTabs('e', S, 2).length, 2)
  })
})

describe('moveSelection', () => {
  test('wraps and starts at the ends', () => {
    assert.equal(moveSelection(-1, 1, 3), 0)
    assert.equal(moveSelection(-1, -1, 3), 2)
    assert.equal(moveSelection(2, 1, 3), 0)
    assert.equal(moveSelection(0, -1, 3), 2)
    assert.equal(moveSelection(0, 1, 0), -1)
  })
})

describe('searchTabs: any kind of tab', () => {
  const T: SearchTab[] = [
    { id: 'browser:1', title: 'Docs', extra: 'https://example.com/guide' },
    { id: 'note:abc', title: 'todo.md', extra: 'D:/work/todo.md' },
    { id: 'extensions', title: 'Extensões' },
    { id: 'empty:7', title: '' },
  ]
  test('the extra text finds a tab whose title does not match, ranked below title matches', () => {
    const r = searchTabs('example', T)
    assert.equal(r.length, 1)
    assert.equal(r[0]!.id, 'browser:1')
    assert.equal(r[0]!.label, 'Docs')
    assert.deepEqual(r[0]!.positions, [])
    const d = searchTabs('do', T)
    assert.equal(d[0]!.id, 'browser:1')
    assert.ok(d.some(h => h.id === 'note:abc'))
  })
  test('a file path in the extra text finds the note', () => {
    assert.equal(searchTabs('work/', T)[0]!.id, 'note:abc')
  })
  test('screens and empty tabs are found by title or id', () => {
    assert.equal(searchTabs('extens', T)[0]!.id, 'extensions')
    assert.equal(searchTabs('empty', T)[0]!.id, 'empty:7')
  })
})

describe('ended sessions (listed only)', () => {
  const live: SearchTab[] = Array.from({ length: 14 }, (_, i) => ({ id: `live${i}`, title: `projeto ${i}` }))
  const gone: SearchTab = { id: 'zz9900', title: 'projeto antigo', ended: true, listOnly: true }

  test('an ended row ranks below every live tab, even with a better score', () => {
    const r = searchTabs('projeto antigo', [gone, { id: 'x1', title: 'a projeto b antigo' }])
    assert.deepEqual(r.map(h => h.id), ['x1', 'zz9900'])
  })
  test('ended rows never push a live tab out of the limit', () => {
    const r = searchTabs('projeto', [gone, ...live])
    assert.equal(r.length, SEARCH_LIMIT)
    assert.ok(r.every(h => h.id.startsWith('live')))
  })
  test('ended rows fill the room the live ones leave, matching by label and id prefix', () => {
    const r = searchTabs('zz99', [gone, { id: 'live', title: 'zz99 viva' }])
    assert.deepEqual(r.map(h => h.id), ['live', 'zz9900'])
    assert.equal(searchTabs('antigo', [gone])[0]!.id, 'zz9900')
  })
  test('the hit carries the marks; a live tab carries none', () => {
    const [a, b] = searchTabs('projeto', [{ id: 'op', title: 'projeto aberto', ended: true }, gone])
    assert.equal(a!.ended, true)
    assert.equal(a!.listOnly, undefined)
    assert.equal(b!.listOnly, true)
  })
  test('an open pane of an ended slot keeps its place among the live ones', () => {
    const r = searchTabs('projeto', [{ id: 'op', title: 'projeto aberto', ended: true }, { id: 'l2', title: 'projeto vivo' }])
    assert.equal(r[0]!.id, 'op')
  })
  test('activation: a listed-only row shows the id and never jumps; others jump', () => {
    const hits = searchTabs('projeto', [gone, { id: 'op', title: 'projeto aberto', ended: true }])
    const byId = Object.fromEntries(hits.map(h => [h.id, h]))
    assert.equal(activationOf(byId.zz9900!), 'show-id')
    assert.equal(activationOf(byId.op!), 'jump')
  })
  test('endedLabel: name > title > last seen > folder', () => {
    assert.equal(endedLabel({ name: 'N', title: 'T', cwd: '/a/pasta' }, 'L'), 'N')
    assert.equal(endedLabel({ title: 'T', cwd: '/a/pasta' }, 'L'), 'T')
    assert.equal(endedLabel({ cwd: '/a/pasta' }, 'L'), 'L')
    assert.equal(endedLabel({ cwd: '/a/pasta' }, undefined), 'pasta')
  })
})

describe('labels in the search', () => {
  const L = (id: string, name: string) => ({ id, name, color: 'red' as const, icon: 'tag' })
  const rev = L('r', 'revisão'), urg = L('u', 'urgente'), cli = L('c', 'cliente')
  const tabs: SearchTab[] = [
    { id: 'p1', title: 'atrium', labels: [urg] },
    { id: 'p2', title: 'notas', labels: [rev, urg, cli] },
    { id: 'p3', title: 'revista', extra: 'x' },
    { id: 'p4', title: 'outra', extra: 'revisao.md' },
  ]

  test('a label name finds the tab, below the titles and above the extra text, without accents', () => {
    assert.deepEqual(searchTabs('revis', tabs).map(h => h.id), ['p3', 'p2', 'p4'])
  })
  test('a filter lists only who wears the label, even with no text, and the text narrows it', () => {
    assert.deepEqual(searchTabs('', tabs, SEARCH_LIMIT, 'u').map(h => h.id), ['p1', 'p2'])
    assert.deepEqual(searchTabs('not', tabs, SEARCH_LIMIT, 'u').map(h => h.id), ['p2'])
    assert.deepEqual(searchTabs('client', tabs, SEARCH_LIMIT, 'u').map(h => h.id), ['p2'])
  })
  test('two chips and "+N"; the filtering or typed label comes first', () => {
    const all = [rev, urg, cli]
    assert.deepEqual(rowChips(all, ''), { shown: [rev, urg], more: 1, rest: 'cliente' })
    assert.deepEqual(rowChips(all, 'cli').shown, [cli, rev])
    assert.deepEqual(rowChips(all, 'cli', 'u').shown, [urg, cli])
    assert.deepEqual(rowChips([urg], ''), { shown: [urg], more: 0, rest: '' })
  })
})

test('panesByLabel: only a label name counts, ended rows with no pane are left out', () => {
  const review: Label = { id: 'r', name: 'revisão', color: 'purple', icon: 'eye' }
  const tabs = [
    { id: 'a', title: 'atrium', labels: [review] },
    { id: 'b', title: 'revisão do texto' },
    { id: 'c', title: 'old', labels: [review], listOnly: true as const },
  ]
  assert.deepEqual(panesByLabel(' REVISAO ', tabs).map(p => [p.tab.id, p.label.id]), [['a', 'r']])
  assert.deepEqual(panesByLabel('atrium', tabs), [])
  assert.deepEqual(panesByLabel('', tabs), [])
  assert.equal(namesLabel('rev', [review]), true)
  assert.equal(namesLabel('', [review]), false)
})
