// The Workbench's pure rules (extensions/efforts/renderer/workbench-rules.ts): the filter (owner, status, several labels = any,
// the person's decisions), the counts "filtered/total", the done ones, the list's order, the relative time and the saved state.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Summary } from '../../extensions/efforts/rules.ts'
import {
  barOn, boardColumns, checklistSigns, columnCount, decisionCount, deskChoices, doneView, emptyFilter, foldDone, inDesk, isToday, nextSort, NO_DESK, ownerOptions, ownerState, passes,
  readState, relativeTime, soloLabel, sortList, stateParams, toggleLabel, visible, type Sort,
} from '../../extensions/efforts/renderer/workbench-rules.ts'

const NOW = new Date(2026, 10, 29, 15, 0, 0)
const at = (days: number, h = 10): string => new Date(2026, 10, 29 - days, h, 0, 0).toISOString()
let n = 0
const eff = (o: Partial<Summary> & { title: string }): Summary => ({
  id: `e_${++n}`, status: 'queued', owner: 'a1', ownerName: 'Ana', labels: [], openDecisions: 0, attachments: 0, updated: at(0), updatedBy: 'a1', ...o,
})

const A = eff({ title: 'Carta', status: 'doing', owner: 'a1', ownerName: 'Ana', labels: ['l1'], desk: 'd1', updated: at(0, 9) })
const B = eff({ title: 'banco', status: 'doing', owner: 'a2', ownerName: 'Bia', labels: ['l2', 'l3'], desk: 'd1', openDecisions: 2, updated: at(0, 12) })
const C = eff({ title: 'Álbum', status: 'queued', owner: 'a1', ownerName: 'Ana', labels: [], updated: at(3) })
const D = eff({ title: 'Zeta', status: 'done', owner: 'a2', ownerName: 'Bia', labels: ['l1'], desk: 'd2', updated: at(0, 8) })
const E = eff({ title: 'Ypsilon', status: 'done', owner: 'a1', ownerName: 'Ana', labels: [], desk: 'd2', updated: at(5) })
const ALL = [A, B, C, D, E]

describe('workbench rules', () => {
  test('filter: owner, status, several labels (any of them) and the person\'s decisions', () => {
    const f = emptyFilter()
    assert.equal(ALL.filter(e => passes(e, f)).length, 5)
    assert.deepEqual(ALL.filter(e => passes(e, { ...f, owner: 'a2' })), [B, D])
    assert.deepEqual(ALL.filter(e => passes(e, { ...f, status: 'doing' })), [A, B])
    assert.deepEqual(ALL.filter(e => passes(e, { ...f, labels: ['l1'] })), [A, D])
    assert.deepEqual(ALL.filter(e => passes(e, { ...f, labels: ['l1', 'l3'] })), [A, B, D], 'two labels: those with ANY of them')
    assert.deepEqual(ALL.filter(e => passes(e, { ...f, decisions: true })), [B])
    assert.deepEqual(ALL.filter(e => passes(e, { ...f, owner: 'a1', status: 'done', labels: ['l1'] })), [], 'the controls add up')
    assert.equal(barOn(f), false)
    assert.equal(barOn({ ...f, labels: ['l1'] }), true)
    assert.equal(barOn({ ...f, decisions: true }), false, 'the pill is not a control of the bar')
  })

  test('desks: the base of the counts is the chosen desk; none, one, all', () => {
    assert.equal(inDesk(A, ''), true)
    assert.equal(inDesk(C, NO_DESK), true)
    assert.equal(inDesk(A, NO_DESK), false)
    assert.equal(inDesk(A, 'd1'), true)
    const v = visible(ALL, { desk: 'd1', filter: { ...emptyFilter(), status: 'doing', owner: 'a2' } })
    assert.deepEqual(v.base, [A, B])
    assert.deepEqual(v.shown, [B])
    assert.equal(decisionCount(ALL, ''), 1)
    assert.equal(decisionCount(ALL, 'd2'), 0)
    const ch = deskChoices(ALL, [{ id: 'd1', name: 'Obra' }, { id: 'd3', name: 'Vazia' }])
    assert.deepEqual(ch, { total: 5, none: 1, desks: [{ id: 'd1', name: 'Obra', count: 2 }, { id: 'd3', name: 'Vazia', count: 0 }, { id: 'd2', name: 'd2', count: 2 }] })
  })

  test('label gestures: click adds and removes; solo leaves one and brings all back', () => {
    assert.deepEqual(toggleLabel(['a'], 'b'), ['a', 'b'])
    assert.deepEqual(toggleLabel(['a', 'b'], 'a'), ['b'])
    assert.deepEqual(soloLabel(['a', 'b'], 'a'), ['a'])
    assert.deepEqual(soloLabel(['a'], 'a'), [])
    assert.deepEqual(soloLabel([], 'c'), ['c'])
  })

  test('board: five columns in order, counts "filtered/total", the empty ones narrow', () => {
    const cols = boardColumns(ALL, { desk: '', filter: { ...emptyFilter(), owner: 'a1' }, allDone: false }, NOW)
    assert.deepEqual(cols.map(c => c.status), ['queued', 'doing', 'stalled', 'review', 'done'])
    assert.deepEqual(cols.map(c => [c.total, c.filtered]), [[1, 1], [2, 1], [0, 0], [0, 0], [2, 1]])
    assert.deepEqual(cols.map(c => c.empty), [false, false, true, true, false])
    assert.equal(columnCount(cols[1]!, true), '1/2')
    assert.equal(columnCount(cols[1]!, false), '2')
    assert.equal(columnCount(cols[2]!, true), '0', 'an empty column shows only its zero')
    const plain = boardColumns(ALL, { desk: '', filter: emptyFilter(), allDone: false }, NOW)
    assert.deepEqual(plain[1]!.cards.map(c => c.title), ['banco', 'Carta'], 'newest first')
  })

  test('board: Done draws the latest five as cards; open, none, and the view holds every one', () => {
    const ago = (days: number, title: string): Summary => eff({ title, status: 'done', closedAt: at(days), updated: at(0) })
    const done = [ago(1, 'r1'), ago(2, 'r2'), ago(3, 'r3'), ago(4, 'r4'), ago(5, 'r5'), ago(6, 'r6'), ...Array.from({ length: 23 }, (_, i) => ago(8 + i, `old${i}`))]
    const col = (allDone: boolean, limit?: number) => boardColumns(done, { desk: '', filter: emptyFilter(), allDone }, NOW, limit)[4]!
    const shut = col(false)
    assert.deepEqual(shut.cards.map(c => c.title), ['r1', 'r2', 'r3', 'r4', 'r5'], 'by the day of completion, not of the last touch')
    assert.deepEqual([shut.filtered, shut.done!.total, shut.done!.link, shut.done!.open, shut.done!.noneRecent], [29, 29, true, false, false])
    const open = col(true)
    assert.deepEqual([open.cards.length, open.done!.recent.length, open.done!.older.length, open.done!.archivedTotal], [0, 6, 20, 23])
    assert.equal(col(true, 40).done!.older.length, 23)
  })

  test('done: nothing recent but an archive; few and recent have no link', () => {
    const old = eff({ title: 'old', status: 'done', closedAt: at(9) })
    const none = doneView([old], NOW, false)
    assert.deepEqual([none.shown.length, none.noneRecent, none.link, none.total], [0, true, true, 1])
    const few = doneView([eff({ title: 'new', status: 'done', closedAt: at(1) })], NOW, true)
    assert.deepEqual([few.link, few.open, few.noneRecent], [false, false, false], '"open" with nothing more is the plain screen')
  })

  test('done in a list that mixes the statuses: the latest five stay; open, they all leave it', () => {
    const done = Array.from({ length: 7 }, (_, i) => eff({ title: `d${i}`, status: 'done', closedAt: at(i) }))
    assert.deepEqual(foldDone([A, ...done], NOW, false).rest.map(e => e.title), ['Carta', 'd0', 'd1', 'd2', 'd3', 'd4'])
    assert.deepEqual(foldDone([A, ...done], NOW, true).rest, [A])
  })

  test('the same day, in the clock\'s zone', () => {
    assert.equal(isToday(at(0, 1), NOW), true)
    assert.equal(isToday(at(1, 23), NOW), false)
  })

  test('list: sorting by each header, the empty desk and labels last, a click flips', () => {
    const names = { desk: (id: string | undefined) => ({ d1: 'Obra', d2: 'Casa' })[id ?? ''] ?? '', label: (id: string) => ({ l1: 'zebra', l2: 'abelha', l3: 'cão' })[id] ?? '' }
    const titles = (s: Sort): string[] => sortList(ALL, s, names).map(e => e.title)
    assert.deepEqual(titles({ key: 'title', dir: 'asc' }), ['Álbum', 'banco', 'Carta', 'Ypsilon', 'Zeta'], 'accents and case do not break the order')
    assert.deepEqual(titles({ key: 'title', dir: 'desc' }), ['Zeta', 'Ypsilon', 'Carta', 'banco', 'Álbum'])
    assert.deepEqual(titles({ key: 'owner', dir: 'asc' }).slice(0, 3), ['Carta', 'Álbum', 'Ypsilon'], 'Ana first, her efforts newest first')
    assert.deepEqual(titles({ key: 'status', dir: 'asc' }).slice(0, 1), ['Álbum'])
    assert.equal(titles({ key: 'decision', dir: 'desc' })[0], 'banco')
    assert.deepEqual(titles({ key: 'updated', dir: 'desc' }).slice(0, 2), ['banco', 'Carta'])
    assert.deepEqual(titles({ key: 'updated', dir: 'asc' }).slice(0, 1), ['Ypsilon'])
    assert.equal(titles({ key: 'desk', dir: 'asc' })[4], 'Álbum', 'no desk comes last')
    assert.equal(titles({ key: 'desk', dir: 'desc' })[4], 'Álbum', 'and last again when descending')
    assert.deepEqual(titles({ key: 'labels', dir: 'asc' }).slice(0, 2), ['banco', 'Carta'], 'abelha before zebra')
    assert.deepEqual(nextSort({ key: 'title', dir: 'asc' }, 'title'), { key: 'title', dir: 'desc' })
    assert.deepEqual(nextSort({ key: 'title', dir: 'desc' }, 'updated'), { key: 'updated', dir: 'desc' })
    assert.deepEqual(nextSort({ key: 'updated', dir: 'desc' }, 'owner'), { key: 'owner', dir: 'asc' })
  })

  test('relative time in Portuguese', () => {
    const ago = (ms: number): string => relativeTime(new Date(NOW.getTime() - ms).toISOString(), NOW)
    assert.equal(ago(10_000), 'agora')
    assert.equal(ago(5 * 60_000), 'há 5 min')
    assert.equal(ago(3 * 3_600_000), 'há 3 h')
    assert.equal(relativeTime(at(1, 23), NOW), 'ontem')
    assert.equal(relativeTime(at(4), NOW), 'há 4 d')
    assert.equal(relativeTime(new Date(2026, 8, 3, 10).toISOString(), NOW), '03/09/2026')
    assert.equal(relativeTime('lixo', NOW), '')
  })

  test('the owner: the state of the tab, the options of the bar', () => {
    assert.equal(ownerState(undefined).text, 'encerrado')
    assert.equal(ownerState({ alive: false, busy: false }).text, 'encerrado')
    assert.equal(ownerState({ alive: true, busy: true }).state, 'busy')
    assert.equal(ownerState({ alive: true, busy: false }).text, 'livre')
    assert.equal(ownerState({ alive: true, busy: true, attention: 'waiting' }).state, 'waiting')
    assert.equal(ownerState({ alive: true, busy: false, asleep: true }).state, 'asleep')
    assert.deepEqual(ownerOptions(ALL, [{ id: 'a1', name: 'Ana viva' }, { id: 'a9', name: 'Caio' }]), [{ id: 'a1', name: 'Ana viva' }, { id: 'a2', name: 'Bia' }, { id: 'a9', name: 'Caio' }])
  })

  test('the saved state: kept as it is, and anything malformed falls back field by field', () => {
    const s = readState(stateParams({ view: 'list', desk: 'd1', filter: { owner: 'a1', status: 'review', labels: ['l1'], decisions: true }, sort: { key: 'title', dir: 'asc' }, allDone: true }))
    assert.equal(s.view, 'list')
    assert.deepEqual(s.filter, { owner: 'a1', status: 'review', labels: ['l1'], decisions: true })
    assert.deepEqual(s.sort, { key: 'title', dir: 'asc' })
    assert.equal(s.allDone, true)
    const bad = readState({ wb: { view: 'gallery', desk: 7, filter: { status: 'nope', labels: [1, 'x'] }, sort: { key: 'zzz', dir: 'sideways' } } })
    assert.equal(bad.view, 'kanban')
    assert.equal(bad.desk, '')
    assert.equal(bad.filter.status, '')
    assert.deepEqual(bad.filter.labels, ['x'])
    assert.deepEqual(bad.sort, { key: 'updated', dir: 'desc' })
    assert.equal(readState(undefined).view, 'kanban')
    assert.equal(readState({ wb: 'x' }).view, 'kanban')
  })
})

describe('checklistSigns', () => {
  const c = (a: [number, number], u: [number, number]) => ({ checklist: { agent: { done: a[0], total: a[1] }, user: { done: u[0], total: u[1] } } })
  test('nothing without a checklist', () => { assert.deepEqual(checklistSigns({}), {}) })
  test('milestones as "done de total"', () => { assert.deepEqual(checklistSigns(c([3, 7], [0, 0])), { marks: '3 de 7' }) })
  test('what the person still owes; gone at zero', () => {
    assert.deepEqual(checklistSigns(c([0, 0], [1, 3])), { user: '2 para você' })
    assert.deepEqual(checklistSigns(c([0, 0], [3, 3])), {})
  })
})
