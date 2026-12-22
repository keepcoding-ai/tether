// The rows of the extensions' sources in the toolbar's search (app/renderer/session-search-rules.ts), with fake sources and
// a fake scheduler: when each is asked, which answers count, how rows merge with the tabs and what stays selected.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { QUERY_WAIT_MS } from '../../app/renderer/chooser-feed.ts'
import type { SearchItem, SearchSource } from '../../app/renderer/ext-api.ts'
import {
  emptyText, keptSelection, SearchAnswers, searchList, searchPlaceholder, searchTabs, SOURCE_LIMIT, tabPlaceText,
  type SearchList, type SearchRow, type SearchTab, type SourceAnswer,
} from '../../app/renderer/session-search-rules.ts'

function harness() {
  const timers = new Map<number, { fn: () => void; ms: number }>()
  let next = 1
  const log = { settled: 0, errors: [] as string[] }
  const answers = new SearchAnswers({
    settle: () => { log.settled++ },
    report: (label, query, err) => { log.errors.push(`${label}|${query}|${err instanceof Error ? err.message : String(err)}`) },
    schedule: (fn, ms) => { const h = next++; timers.set(h, { fn, ms }); return h },
    cancel: h => { timers.delete(h as number) },
  })
  const fire = () => { const all = [...timers.values()]; timers.clear(); for (const t of all) t.fn() }
  return { answers, timers, log, fire }
}

const item = (id: string, extra: Partial<SearchItem> = {}): SearchItem => ({ id, name: id, ...extra })
const tick = () => new Promise<void>(r => setImmediate(r))

/** A source answered by hand: each call is kept until resolved. */
function manual(label: string, remote = true) {
  const asked: string[] = []
  const calls = new Map<string, { resolve(v: SearchItem[]): void; reject(e: unknown): void }>()
  const source: SearchSource = {
    label, noun: label.toLowerCase(), remote, open: () => {},
    items: q => { asked.push(q); return new Promise<SearchItem[]>((resolve, reject) => { calls.set(q, { resolve, reject }) }) },
  }
  const answer = async (q: string, ...items: SearchItem[]) => { calls.get(q)!.resolve(items); await tick() }
  return { source, asked, calls, answer }
}
const fixed = (label: string, items: readonly SearchItem[]): SearchSource => ({ label, noun: label.toLowerCase(), open: () => {}, items: () => items })

const names = (said: SourceAnswer[], query: string): string[] => searchList(query, [], said).rows.map(r => r.item!.name)
const keys = (list: SearchList): string[] => list.rows.map(r => r.tab ? `tab:${r.tab.id}` : `${r.source.label}:${r.item.id}`)

describe('asking the sources', () => {
  test('a remote source is asked once per pause, never per key, with the trimmed text', () => {
    const h = harness()
    const s = manual('Canais')
    for (const q of ['r', 're', 'reg ']) h.answers.read([s.source], q)
    assert.deepEqual(s.asked, [])
    assert.equal(h.timers.size, 1)
    assert.equal([...h.timers.values()][0]!.ms, QUERY_WAIT_MS)
    h.fire()
    assert.deepEqual(s.asked, ['reg'])
    h.answers.read([s.source], 'reg')
    assert.equal(h.timers.size, 0)
    assert.deepEqual(s.asked, ['reg'])
  })

  test('an empty text asks nobody and drops the wait', () => {
    const h = harness()
    const s = manual('Canais')
    const sync: string[] = []
    const now: SearchSource = { label: 'Mesas', noun: 'mesa', open: () => {}, items: q => { sync.push(q); return [] } }
    assert.deepEqual(h.answers.read([s.source, now], '   '), [])
    h.answers.read([s.source], 'a')
    h.answers.read([s.source, now], '')
    assert.equal(h.timers.size, 0)
    assert.deepEqual([s.asked, sync], [[], []])
  })

  test('closing cancels the wait, and what arrives afterwards draws nothing', async () => {
    const h = harness()
    const s = manual('Canais')
    h.answers.read([s.source], 'a')
    h.answers.close()
    assert.equal(h.timers.size, 0)
    h.answers.read([s.source], 'b'); h.fire()
    h.answers.close()
    await s.answer('b', item('B'))
    assert.equal(h.log.settled, 0)
  })

  test('the answer of an old text is dropped, even while the new one is still waiting to be asked', async () => {
    const h = harness()
    const s = manual('Canais')
    h.answers.read([s.source], 'a'); h.fire()
    h.answers.read([s.source], 'ab')
    await s.answer('a', item('ab-old'))
    assert.equal(h.log.settled, 0)
    assert.deepEqual(names(h.answers.read([s.source], 'ab'), 'ab'), [])
  })

  test('back to a text whose answer was dropped: it is asked again, not awaited forever', async () => {
    const h = harness()
    const s = manual('Canais')
    h.answers.read([s.source], 'a'); h.fire()
    h.answers.read([s.source], 'ab')
    await s.answer('a', item('a1'))
    h.answers.read([s.source], 'a'); h.fire()
    assert.deepEqual(s.asked, ['a', 'a'])
    await s.answer('a', item('a1'))
    const said = h.answers.read([s.source], 'a')
    assert.equal(said[0]!.waiting, false)
    assert.deepEqual(names(said, 'a'), ['a1'])
  })

  test('while the new answer is awaited, only the rows that hold every word stay (accents and case folded)', async () => {
    const h = harness()
    const s = manual('Canais')
    h.answers.read([s.source], 'sa'); h.fire()
    await s.answer('sa', item('1', { name: 'Sala Próxima' }), item('2', { name: 'Sala antiga' }))
    assert.deepEqual(names(h.answers.read([s.source], 'sa'), 'sa'), ['Sala Próxima', 'Sala antiga'])
    assert.deepEqual(names(h.answers.read([s.source], 'PROXIMA sala'), 'PROXIMA sala'), ['Sala Próxima'])
    h.fire()
    // the answer for the text typed is taken as it is: a source may match on more than the name
    await s.answer('PROXIMA sala', item('3', { name: 'outra' }))
    assert.deepEqual(names(h.answers.read([s.source], 'PROXIMA sala'), 'PROXIMA sala'), ['outra'])
  })

  test('a source that answers at once and then later keeps its rows through the wait', () => {
    const h = harness()
    let later = false
    const source: SearchSource = { label: 'Mesas', noun: 'mesa', open: () => {}, items: () => later ? new Promise<SearchItem[]>(() => {}) : [item('mesa um')] }
    h.answers.read([source], 'me')
    later = true
    const said = h.answers.read([source], 'mes')
    assert.equal(said[0]!.waiting, true)
    assert.deepEqual(names(said, 'mes'), ['mesa um'])
  })

  test('a source that throws or rejects has no rows, names the cause, and the others keep working', async () => {
    const h = harness()
    const thrown: SearchSource = { label: 'A', noun: 'a', open: () => {}, items: () => { throw new Error('quebrou') } }
    const s = manual('B', false)
    const sources = [thrown, s.source, fixed('C', [item('c1')])]
    h.answers.read(sources, 'c')
    s.calls.get('c')!.reject(new Error('sem rede')); await tick()
    assert.deepEqual(h.log.errors, ['A|c|quebrou', 'B|c|sem rede'])
    const said = h.answers.read(sources, 'c')
    assert.deepEqual(said.map(a => a.waiting), [false, false, false])
    assert.deepEqual(keys(searchList('c', [], said)), ['C:c1'])
  })
})

const TABS: SearchTab[] = [{ id: 'p1', title: 'sala um' }, { id: 'p2', title: 'sala dois' }]
const answer = (source: SearchSource, waiting = false): SourceAnswer => ({ source, items: source.items('sala') as readonly SearchItem[], waiting })

describe('merging with the tabs', () => {
  test('with no source the rows are the tabs, as ranked', () => {
    const hits = searchTabs('sala', TABS)
    const list = searchList('sala', hits, [])
    assert.deepEqual(list.rows.map(r => r.tab), hits)
    assert.deepEqual(list.groups, [])
  })

  test('tabs first, then a group per source in registration order, five rows each; an empty group is not drawn', () => {
    const many = fixed('Canais', Array.from({ length: 8 }, (_, i) => item(`sala ${7 - i}`)))
    const list = searchList('sala', searchTabs('sala', TABS), [answer(many), answer(fixed('Vazia', [])), answer(fixed('Mesas', [item('m')]))])
    assert.deepEqual(list.groups.map(g => g.label), ['Canais', 'Mesas'])
    assert.equal(list.groups[0]!.rows.length, SOURCE_LIMIT)
    assert.deepEqual(keys(list), ['tab:p1', 'tab:p2', 'Canais:sala 7', 'Canais:sala 6', 'Canais:sala 5', 'Canais:sala 4', 'Canais:sala 3', 'Mesas:m'])
  })

  test('an item of a listed tab is not repeated: its detail goes to the tab, and leaves the group its five rows', () => {
    const src = fixed('Canais', [item('a', { paneId: 'p2', detail: '2 novas' }), item('b', { paneId: 'p9' }), ...['c', 'd', 'e', 'f'].map(id => item(id)), item('g', { paneId: 'p2', detail: 'fechado' })])
    const list = searchList('sala', searchTabs('sala', TABS), [answer(src)])
    assert.deepEqual(keys(list), ['tab:p1', 'tab:p2', 'Canais:b', 'Canais:c', 'Canais:d', 'Canais:e', 'Canais:f'])
    assert.deepEqual(list.tabs.map(t => t.detail), [undefined, '2 novas · fechado'])
  })

  test('a tab keeps its detail while the new answer is awaited, whatever the item is called', () => {
    const list = searchList('sala', searchTabs('sala', TABS), [answer(fixed('Canais', [item('outro', { paneId: 'p1', detail: 'd' })]), true)])
    assert.equal(list.tabs[0]!.detail, 'd')
  })

  test('a listed-only row has no pane open: the item stays', () => {
    const hits = searchTabs('sala', [{ id: 'gone', title: 'sala velha', ended: true, listOnly: true }])
    assert.deepEqual(keys(searchList('sala', hits, [answer(fixed('Canais', [item('x', { paneId: 'gone' })]))])), ['tab:gone', 'Canais:x'])
  })

  test('the right text of a tab', () => {
    assert.equal(tabPlaceText('Mesa 1', undefined, undefined), 'Mesa 1')
    assert.equal(tabPlaceText('Mesa 1', undefined, 'aberta'), 'Mesa 1 · aberta')
    assert.equal(tabPlaceText(undefined, undefined, 'aberta'), 'aberta')
    assert.equal(tabPlaceText('Mesa 1', true, undefined), 'Mesa 1 · encerrada')
    assert.equal(tabPlaceText(undefined, true, undefined), 'encerrada')
    assert.equal(tabPlaceText(undefined, undefined, undefined), '')
  })
})

describe('the selection', () => {
  const first = fixed('A', [item('x')])
  const second = fixed('B', [item('x'), item('y')])
  const before = searchList('sala', [], [answer(second)]).rows

  test('nothing selected takes the first row; no rows, none', () => {
    assert.equal(keptSelection(before, undefined), 0)
    assert.equal(keptSelection([], before[0]), -1)
  })

  test('the selected row stays selected by identity when rows arrive above it: the same id of another source is another row', () => {
    const after: SearchRow[] = searchList('sala', [], [answer(first), answer(second)]).rows
    assert.equal(keptSelection(after, before[0]), 1)
    assert.equal(keptSelection(after, before[1]), 2)
  })

  test('a tab is kept by its pane, and a row that is gone gives way to the first', () => {
    const tabs = searchList('sala', searchTabs('sala', TABS), []).rows
    const again = searchList('sala', searchTabs('sala', TABS), [answer(first)]).rows
    assert.equal(keptSelection(again, tabs[1]), 1)
    assert.equal(keptSelection(tabs, again[2]), 0)
  })
})

describe('what the box says', () => {
  test('the placeholder names the tabs and each noun', () => {
    assert.equal(searchPlaceholder([]), 'Buscar guia…')
    assert.equal(searchPlaceholder(['canal']), 'Buscar guia ou canal…')
    assert.equal(searchPlaceholder(['canal', 'mesa']), 'Buscar guia, canal ou mesa…')
    assert.equal(searchPlaceholder(['canal', 'canal']), 'Buscar guia ou canal…')
  })

  test('the text of a list with no row', () => {
    assert.equal(emptyText(1, true, 1), undefined)
    assert.equal(emptyText(0, true, 1), 'Buscando…')
    assert.equal(emptyText(0, false, 0), 'Nenhuma guia encontrada')
    assert.equal(emptyText(0, false, 2), 'Nada encontrado')
  })
})
