// The pure rules of the agent-resources pad mold (app/renderer/resource-pad-rules.ts): grouping and ordering, sorted
// insert/remove by binary search, the virtual window's arithmetic, the texts, and the adapter contract against the
// in-memory reference adapter.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  clampScroll, closedDetail, closedLead, compareClosed, compareGroups, compareRecords, contextText, countWord, crumbItem, fadeText, findSorted,
  formatBytes, groupRequests, idsByOwner, insertSorted, isFiltering, locate, matchesView, type PadRequest, prefixOf, removeSorted, requestAct,
  requestDetail, requestGroupTitle, type RequestKind, requestStripText, type ResourceRecord, type ResourceWords, sameRecord, sortedIndex,
  viewIsDefault, windowOf, groupedLayout, uniformLayout, windowIn, shownRows, compareRecords as cmpRecords,
} from '../../app/renderer/resource-pad-rules.ts'
import { memoryAdapter, syntheticRecords } from '../fixtures/resource-pad/memory-adapter.ts'
import { checkResourceAdapter } from './resource-pad.contract.ts'

const rec = (id: string, state: ResourceRecord['state'], at: number, title = id, owner = 'a'): ResourceRecord => ({ id, owner, state, at, title })
const TABS: ResourceWords = { active: ['aberta', 'abertas'], closed: ['fechada', 'fechadas'], reserved: ['reservada', 'reservadas'] }

test('records: active first, then newest first; by name the title orders; the id breaks every tie', () => {
  const list = [rec('c-old', 'closed', 1), rec('a-old', 'active', 2), rec('c-new', 'closed', 9), rec('a-new', 'active', 8)]
  assert.deepEqual([...list].sort(compareRecords('recent')).map(r => r.id), ['a-new', 'a-old', 'c-new', 'c-old'])
  const named = [rec('1', 'closed', 1, 'beta'), rec('2', 'active', 1, 'Zeta'), rec('3', 'closed', 5, 'alfa'), rec('4', 'active', 1, 'ária')]
  assert.deepEqual([...named].sort(compareRecords('name')).map(r => r.id), ['4', '2', '3', '1'])
  const tie = [rec('b', 'closed', 1, 'x'), rec('a', 'closed', 1, 'x')]
  assert.deepEqual([...tie].sort(compareRecords('recent')).map(r => r.id), ['a', 'b'])
  assert.equal(compareRecords('recent')(tie[0]!, { ...tie[0]! }), 0, 'equal only for the same id and keys')
})

test('groups: those with something active first, then by the agent\'s name (stable while agents act)', () => {
  const g = [
    { owner: 's3', name: 'Bia', active: 0 },
    { owner: 's1', name: 'Caio', active: 2 },
    { owner: 's2', name: 'Ana', active: 0 },
    { owner: 's4', name: 'ana', active: 1 },
  ]
  assert.deepEqual([...g].sort(compareGroups).map(x => x.owner), ['s4', 's1', 's2', 's3'])
})

test('sorted arrays: insert, find and remove by binary search, the record found by its old keys', () => {
  const cmp = compareRecords('recent')
  const arr: ResourceRecord[] = []
  const all = syntheticRecords(1, 200)
  for (const r of [...all].reverse()) insertSorted(arr, r, cmp)
  assert.deepEqual(arr.map(r => r.id), [...all].sort(cmp).map(r => r.id))
  const target = arr[57]!
  assert.equal(findSorted(arr, target, cmp), 57)
  assert.equal(findSorted(arr, { ...target, at: target.at + 0.5 }, cmp), -1, 'a record with other keys is not found')
  assert.equal(removeSorted(arr, target, cmp), 57)
  assert.equal(arr.length, 199)
  assert.equal(removeSorted(arr, target, cmp), -1)
  assert.equal(sortedIndex([], target, cmp), 0)
})

test('filter: the words over title, address and badge (the list shows only open records: no state filter)', () => {
  const r: ResourceRecord = { id: '1', owner: 'a', state: 'active', at: 1, title: 'Relatório de vendas', sub: 'https://exemplo.test/painel', badge: ':5173' }
  assert.equal(matchesView(r, { sort: 'recent', text: '' }), true)
  assert.equal(matchesView(r, { sort: 'recent', text: 'relatorio' }), true, 'accents fold')
  assert.equal(matchesView(r, { sort: 'recent', text: 'painel' }), true)
  assert.equal(matchesView(r, { sort: 'recent', text: '5173' }), true)
  assert.equal(matchesView(r, { sort: 'recent', text: 'compras' }), false)
  assert.equal(isFiltering({ sort: 'name', text: '  ' }), false)
  assert.equal(isFiltering({ sort: 'recent', text: 'x' }), true)
  assert.equal(viewIsDefault({ sort: 'name', text: '' }), false)
  assert.equal(viewIsDefault({ sort: 'name', text: '' }, 'name'), true)
})

test('same record: field by field (no serialization); sig carries what the pad\'s own row shows', () => {
  const a: ResourceRecord = { id: '1', owner: 'a', state: 'active', at: 1, title: 't', sig: 'x' }
  assert.equal(sameRecord(a, { ...a }), true)
  assert.equal(sameRecord(a, { ...a, sig: 'y' }), false)
  assert.equal(sameRecord(a, { ...a, sub: 'u' }), false)
})

test('virtual window: the rows in view plus the overscan, clamped to the list', () => {
  assert.deepEqual(windowOf(0, 280, 28, 5000, 6), { start: 0, end: 16 })
  assert.deepEqual(windowOf(2800, 280, 28, 5000, 6), { start: 94, end: 116 })
  assert.deepEqual(windowOf(2810, 280, 28, 5000, 6), { start: 94, end: 117 }, 'a row cut at each edge')
  assert.deepEqual(windowOf(10 ** 9, 280, 28, 5000, 6), { start: 4984, end: 5000 }, 'past the end: the last screen')
  assert.deepEqual(windowOf(0, 280, 28, 3, 6), { start: 0, end: 3 })
  assert.deepEqual(windowOf(0, 0, 28, 5000, 6), { start: 0, end: 0 }, 'no room, no rows')
  assert.deepEqual(windowOf(0, 280, 28, 0, 6), { start: 0, end: 0 })
  assert.equal(shownRows(uniformLayout(28), 0, 280, 5000), 11)
  assert.equal(clampScroll(-5, 280, 28, 100), 0)
  assert.equal(clampScroll(5000, 280, 28, 100), 2520)
  assert.equal(clampScroll(NaN, 280, 28, 100), 0)
  // The DOM never holds more than the screen and twice the overscan.
  for (const top of [0, 1234, 55_555, 139_000]) {
    const s = windowOf(top, 600, 28, 5025, 6)
    assert.ok(s.end - s.start <= Math.ceil(600 / 28) + 1 + 12)
    assert.deepEqual(windowIn(uniformLayout(28), top, 600, 5025, 6), s, 'the uniform layout is the same window')
  }
})

test('a group header of its own height: tops, the row at a height and the window, by arithmetic', () => {
  // Three groups: open with 2 rows, folded, open with 3 rows. Headers 28 px, rows 96 px.
  const prefix = prefixOf([3, 1, 4])
  const l = groupedLayout(() => prefix, 28, 96)
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(i => l.top(i)), [0, 28, 124, 220, 248, 276, 372, 468])
  assert.equal(l.total(8), 564)
  assert.deepEqual([0, 27, 28, 123, 124, 230, 250, 300, 563, 9999].map(px => l.at(px, 8)), [0, 0, 1, 1, 2, 3, 4, 5, 7, 7])
  assert.deepEqual(windowIn(l, 0, 100, 8, 0), { start: 0, end: 2 })
  assert.deepEqual(windowIn(l, 230, 40, 8, 1), { start: 2, end: 6 }, 'a folded header and the next one, the overscan around')
  assert.equal(shownRows(l, 230, 40, 8), 2)
  assert.deepEqual(windowIn(groupedLayout(() => [0], 28, 96), 0, 100, 0, 2), { start: 0, end: 0 })
  assert.equal(cmpRecords('size')({ id: 'a', owner: 'o', state: 'active', title: 'a', at: 1, bytes: 10 }, { id: 'b', owner: 'o', state: 'active', title: 'b', at: 1, bytes: 20 }) > 0, true, 'size: the heaviest first')
})

test('groups as rows: a header, then the open group\'s items; locate maps a row back by binary search', () => {
  const prefix = prefixOf([1, 4, 1, 3]) // closed, open (3 items), closed, open (2 items)
  assert.deepEqual(prefix, [0, 1, 5, 6, 9])
  const where = Array.from({ length: 9 }, (_, i) => locate(prefix, i))
  assert.deepEqual(where.map(w => `${w.group}:${w.item}`), ['0:-1', '1:-1', '1:0', '1:1', '1:2', '2:-1', '3:-1', '3:0', '3:1'])
  assert.deepEqual(locate(prefixOf([1]), 0), { group: 0, item: -1 })
})

test('texts: the bar\'s context, sizes', () => {
  assert.equal(contextText(3, TABS), '3 abertas')
  assert.equal(contextText(1, TABS), '1 aberta')
  assert.equal(contextText(0, TABS), '', 'nothing at zero: the empty list says it')
  assert.deepEqual([0, 512, 1536, 150 * 1024, 1.1 * 1024 ** 3].map(formatBytes), ['0 B', '512 B', '1,5 KB', '150 KB', '1,1 GB'])
  assert.equal(countWord(1, TABS.reserved), '1 reservada')
})

test('inner views: the bar\'s trail names the view; the list has none', () => {
  assert.equal(crumbItem('list', 'x'), undefined)
  assert.equal(crumbItem('detail', 'stacking-input'), 'stacking-input')
  assert.equal(crumbItem('detail', undefined), '…')
  assert.equal(crumbItem('closed', undefined), 'Fechados')
  assert.equal(crumbItem('requests', undefined), 'Pedidos')
})

test('closed: footer and lead texts with the retention, who closed and why, newest first, ids by owner for "Limpar"', () => {
  assert.equal(fadeText(7), 'somem em 7 dias')
  assert.equal(fadeText(1), 'somem em 1 dia')
  assert.equal(closedLead(30), 'Fechados pelo agente, por prazo vencido ou por você. Somem sozinhos em 30 dias.')
  const now = new Date(2026, 11, 6, 15, 0).getTime()
  const r: ResourceRecord = { id: 'c', owner: 'k', state: 'closed', at: new Date(2026, 11, 6, 14, 2).getTime(), title: 'docs', closedNote: 'prazo vencido' }
  assert.equal(closedDetail(r, 'knot-m7', now), 'knot-m7 · prazo vencido · 14:02')
  assert.equal(closedDetail({ ...r, closedNote: undefined }, 'knot-m7', now), 'knot-m7 · fechado · 14:02', 'no reason known: "fechado"')
  assert.equal(closedDetail({ ...r, sub: '12 min' }, 'knot-m7', now), 'knot-m7 · 12 min · prazo vencido · 14:02', 'what it was, from the record')
  assert.equal(closedDetail({ ...r, sub: '12 min' }, 'knot-m7', now, '5 ações · 1 min'), 'knot-m7 · 5 ações · 1 min · prazo vencido · 14:02', 'what the pad says it was takes the record\'s place')
  const list = [rec('a', 'closed', 1, 'a', 'x'), rec('b', 'closed', 9, 'b', 'y'), rec('c', 'closed', 9, 'c', 'x')]
  assert.deepEqual([...list].sort(compareClosed).map(x => x.id), ['b', 'c', 'a'], 'newest first, the id breaks the tie')
  assert.deepEqual([...idsByOwner(list)], [['x', ['a', 'c']], ['y', ['b']]])
  assert.equal(sameRecord(r, { ...r, closedNote: 'você fechou' }), false, 'a new reason redraws the row')
})

const KINDS: RequestKind[] = [
  { id: 'login', label: ['login', 'logins'], act: 'Entrar', actMerged: 'Entrar uma vez', batch: 'Abrir todos' },
  { id: 'confirm', label: ['confirmação', 'confirmações'], title: 'Confirmações', batch: 'Recusar todas' },
]
const ask = (id: string, kind: string, owner: string, title: string, key?: string, sub?: string): PadRequest => ({ id, kind, owner, title, ...(key ? { key } : {}), ...(sub ? { sub } : {}) })

test('requests: grouped by kind in the pad\'s order, identical asks merged, the strip counts asks', () => {
  const list = [
    ask('1', 'confirm', 'soul', 'Enviar formulário', undefined, 'criar a máquina'),
    ask('2', 'login', 'knot', 'github.com', 'github.com'),
    ask('3', 'login', 'soul', 'github.com', 'github.com'),
    ask('4', 'login', 'knot', 'github.com', 'github.com'),
    ask('5', 'login', 'cdp', 'npmjs.com', 'npmjs.com', 'publicar o pacote'),
    ask('6', 'memory', 'tetherd', 'Memória baixa'),
  ]
  const groups = groupRequests(list, KINDS)
  assert.deepEqual(groups.map(g => [g.kind.id, g.count, g.rows.length]), [['login', 4, 2], ['confirm', 1, 1], ['memory', 1, 1]], 'unknown kinds after, counts are asks')
  const gh = groups[0]!.rows[0]!
  assert.deepEqual([gh.title, gh.ids, gh.owners], ['github.com', ['2', '3', '4'], ['knot', 'soul']], 'one row, every id, each owner once')
  assert.equal(requestAct(KINDS[0]!, gh), 'Entrar uma vez')
  assert.equal(requestAct(KINDS[0]!, groups[0]!.rows[1]!), 'Entrar')
  assert.equal(requestAct(KINDS[1]!, groups[1]!.rows[0]!), undefined, 'a kind with no row button')
  const name = (o: string): string => `@${o}`
  assert.equal(requestDetail(gh, name), '@knot, @soul')
  assert.equal(requestDetail(groups[0]!.rows[1]!, name), '@cdp · publicar o pacote')
  assert.equal(requestGroupTitle(KINDS[0]!), 'Logins')
  assert.equal(requestGroupTitle(KINDS[1]!), 'Confirmações')
  assert.equal(requestGroupTitle(groups[2]!.kind), 'Pedidos', 'an unknown kind is a "pedido"')
  assert.equal(requestStripText(groups), '⚠ 6 pedidos · 4 logins · 1 confirmação · 1 pedido')
  assert.equal(requestStripText(groupRequests([], KINDS)), '', 'none: the strip hides')
  assert.deepEqual(groupRequests([], KINDS), [], 'kinds with no ask leave no group')
})

test('adapter contract: the in-memory reference adapter keeps it', async () => {
  const world = (): ResourceRecord[] => [
    rec('c1', 'closed', 10), rec('c2', 'closed', 20), rec('x1', 'active', 30), rec('d1', 'deleted', 40), rec('d2', 'deleted', 50),
  ]
  await checkResourceAdapter(() => memoryAdapter(world()))
})

test('adapter: release and restore tell the pad through its own events', async () => {
  const a = memoryAdapter([rec('c1', 'closed', 10), rec('c2', 'closed', 20), rec('d1', 'deleted', 5)], () => 99)
  const heard: string[] = []
  a.onChange = r => heard.push(`${r.id}:${r.state}`)
  assert.equal(await a.release('a', ['c1', 'c2']), 2)
  assert.equal(await a.restore('d1'), true)
  assert.deepEqual(heard, ['c1:deleted', 'c2:deleted', 'd1:closed'])
  assert.deepEqual(a.calls, ['release a 2', 'restore d1'])
})
