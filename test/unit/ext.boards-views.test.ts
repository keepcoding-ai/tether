// The list's and the panel's pure rules (extensions/boards/view-rules.ts): the panel's numbers against the approved page's, the order of a
// column, the groups, and that changing the way of looking never changes the issues. The fixture is the page's own data
// (test/unit/fixtures/boards-prototype-issues.json: each issue as the page computes it), turned into the issues' summaries.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import type { Summary } from '../../extensions/issues/schema.ts'
import { OPEN_STAGES, STAGES, fold, type Stage } from '../../extensions/boards/filter-rules.ts'
import {
  STALE_DAYS, groupsOf, isStale, listOf, nextReview, nextSort, panelOf, sortItems, tidyOf, whyStill, foldKey, type SortKey,
} from '../../extensions/boards/view-rules.ts'

interface Row {
  id: string; title: string; owner: string | null; to: string; desk: string | null; tags: string[]; closed: boolean; sleep: 'suspended' | 'hibernated' | null
  moment: Stage; withMe: number; q: number; d: number; blocked: number; doing: string | null; days: number; pz: boolean
}
const rows = (JSON.parse(readFileSync(new URL('./fixtures/boards-prototype-issues.json', import.meta.url), 'utf8')) as { issues: Row[] }).issues
const NOW = new Date(2026, 11, 12, 15, 0).getTime()
const NAMES: Record<string, string> = { knot: 'knot', god: 'tether-god', perf: 'tether-performance', kai: 'kai', ink: 'ink', rivet: 'rivet' }

const toSummary = (r: Row, n: number): Summary => ({
  id: `i_${r.id}`, number: n + 1, title: r.title, stage: r.moment, ...(r.sleep ? { rest: r.sleep } : {}),
  ...(r.owner ? { owner: r.owner, ownerName: NAMES[r.owner] ?? r.owner } : {}), to: r.to === 'me' ? 'user' : r.to, toName: r.to === 'me' ? 'você' : r.to,
  openedBy: 'user', openedByName: 'você', tags: r.tags, created: new Date(2026, 11, 1).toISOString(), updated: new Date(2026, 11, 12 - r.days, 12, 0).toISOString(),
  withYou: r.withMe, questions: r.q, delivered: r.d, approved: 0, deliverables: r.d, counts: { planned: 0, doing: r.moment === 'doing' ? 1 : 0, blocked: r.blocked, done: 0, parked: 0 },
  ...(r.doing ? { now: r.doing } : {}),
} as Summary)
const all = rows.map(toSummary)
const byId = new Map(all.map((s, i) => [s.id, rows[i]!]))

// The page's cut of each board. The summary has no desk yet (slice Q3), so the desk is the page's own, read from the fixture; the moment
// follows the page, where a resting issue is not in "em aberto" (the real filter keeps it, by its stage).
const open = (r: Row): boolean => (OPEN_STAGES as readonly string[]).includes(!r.closed && r.sleep ? r.sleep : r.moment)
const CUTS: Record<string, (r: Row) => boolean> = {
  tudo: () => true,
  mesa: (r) => r.desk === 'Tether' && open(r),
  fixo: (r) => r.desk === 'Tether' && open(r),
  foco: (r) => r.desk === 'Tether' && r.tags.some((t) => t === 'guias' || t === 'lentidão') && r.days <= 7 && open(r),
  knot: (r) => r.owner === 'knot' && open(r),
  comigo: (r) => r.withMe > 0,
}
const cut = (board: string): Summary[] => all.filter((s) => CUTS[board]!(byId.get(s.id)!))

describe('the panel against the approved page', () => {
  // board: [paradas, blocked, suspended], as the page shows them
  const PAGE: Record<string, [number, number, number]> = { tudo: [8, 4, 1], mesa: [1, 3, 0], fixo: [1, 3, 0], foco: [0, 2, 0], knot: [0, 2, 0], comigo: [2, 1, 0] }
  for (const [board, want] of Object.entries(PAGE)) {
    test(`"${board}": ${want.join('/')}`, () => {
      const p = panelOf(cut(board), STAGES, NOW)
      assert.deepEqual([p.stop.length, p.blk.length, p.sus.length], want)
    })
  }

  test('a stale issue is open, awake and untouched for STALE_DAYS or more', () => {
    assert.equal(STALE_DAYS, 5)
    const base = all.find((s) => s.stage === 'doing' && !s.rest)!
    const aged = (days: number, over: Partial<Summary> = {}): Summary => ({ ...base, ...over, updated: new Date(2026, 11, 12 - days, 9, 0).toISOString() })
    assert.equal(isStale(aged(4), NOW), false)
    assert.equal(isStale(aged(5), NOW), true)
    assert.equal(isStale(aged(9, { stage: 'closed' }), NOW), false)
    assert.equal(isStale(aged(9, { rest: 'hibernated' }), NOW), false)
  })

  test('the numbers per column are the board\'s stages, and a stage a board does not show has none', () => {
    const p = panelOf(cut('mesa'), ['planning', 'doing', 'presenting'], NOW)
    assert.equal(p.by.closed.length, 0)
    assert.equal(listOf(p, 'doing').length, p.by.doing.length)
    assert.equal(p.go.length, cut('mesa').filter((s) => s.stage === 'doing' && !s.rest).length, 'with a step impeded or not')
  })

  test('"Parou" says why: suspended, or the days and the moment', () => {
    const p = panelOf(all, STAGES, NOW)
    for (const s of p.still) {
      const w = whyStill(s, NOW)
      if (s.rest === 'suspended') assert.equal(w.kind, 'suspended')
      else assert.ok(w.kind === 'stale' && w.days >= STALE_DAYS)
    }
    assert.equal(p.still.length, new Set([...p.stop, ...p.sus]).size)
  })

  test('an impeded issue is in one section only: "Impedidas", "Espera por você" when it waits for the person, "Parou" when it rests', () => {
    const base = { ...all.find((s) => s.stage === 'doing' && !s.rest)!, stage: 'impeded' as const, owner: 's9', ownerName: 'Nilo', questions: 0, withYou: 0, delivered: 0, counts: { planned: 1, doing: 0, blocked: 1, done: 1, parked: 0 }, updated: new Date(NOW).toISOString() }
    const at = (s: Summary): number[] => { const p = panelOf([s], STAGES, NOW); return [p.by.impeded, p.me, p.imp, p.still, p.go].map((x) => x.length) }
    assert.deepEqual(at(base), [1, 0, 1, 0, 0])
    assert.deepEqual(at({ ...base, questions: 1, withYou: 1 }), [1, 1, 0, 0, 0])
    assert.deepEqual(at({ ...base, updated: new Date(2026, 11, 1).toISOString() }), [1, 0, 1, 0, 0], 'still for days: it is impeded all the same')
    const called = (calls: number, o: Partial<Summary> = {}): Summary => ({ ...base, to: 'user', hold: { item: 'p1', text: 'a', reason: 'r', turn: 'machine', resource: 'memory', review: new Date(NOW - 1).toISOString(), calls }, ...o })
    assert.deepEqual(at(called(1)), [1, 0, 1, 0, 0])
    assert.deepEqual(at(called(2)), [1, 1, 0, 0, 0], 'the owner did not answer: the turn is hers, with nothing in `withYou`')
    assert.deepEqual(at(called(2, { to: 'b1', toName: 'bia' })), [1, 0, 1, 0, 0], 'for an agent')
    assert.deepEqual(at({ ...base, rest: 'suspended' }), [1, 0, 0, 1, 0])
    assert.equal(panelOf([base], STAGES, NOW).blk.length, 0, 'it has the number of its moment, not "com passo impedido"')
    assert.equal(panelOf([{ ...base, stage: 'doing' }], STAGES, NOW).blk.length, 1, 'another moment with a blocked step is counted there')
    assert.deepEqual(sortItems([{ ...base, id: 'i_c', stage: 'doing' }, { ...base, id: 'i_b' }, { ...base, id: 'i_a', stage: 'planning' }], { sort: 'moment', desc: false }).map((s) => s.stage), ['planning', 'impeded', 'doing'])
  })

  test('the next deadline: the nearest still to come, of impeded issues only', () => {
    const base = { ...all[0]!, stage: 'impeded' as const }
    const due = (ms: number, stage: Stage = 'impeded'): Summary => ({ ...base, stage, hold: { item: 'p1', text: 'a', reason: 'r', turn: 'owner', review: new Date(NOW + ms).toISOString() } })
    assert.equal(nextReview([due(9000), due(5000), due(0), due(-1), due(1000, 'doing'), base], NOW), NOW + 5000)
    assert.equal(nextReview([due(0), base], NOW), undefined)
    const asks = (ms: number, calls?: number): Summary => ({ ...base, ask: { at: new Date(NOW + ms).toISOString(), ...(calls ? { calls } : {}) } })
    assert.equal(nextReview([due(9000), asks(5000), asks(3000, 1), asks(0), { ...asks(1000), stage: 'doing' }], NOW), NOW + 5000, 'the hour the owner will be asked counts')
    assert.equal(nextReview([{ ...due(9000), ask: asks(5000).ask! }], NOW), NOW + 9000, 'the impediment\'s own deadline is the one shown')
  })

  test('who drives: the awake issues per owner, with the count per open stage', () => {
    const p = panelOf(all, STAGES, NOW)
    const total = p.owners.reduce((n, o) => n + o.n, 0)
    assert.equal(total, all.filter((s) => s.stage !== 'closed' && !s.rest).length)
    assert.ok(p.owners.every((o, i, a) => i === 0 || a[i - 1]!.n >= o.n))
    for (const o of p.owners) assert.equal(Object.values(o.by).reduce((n, x) => n + (x ?? 0), 0), o.n)
  })
})

describe('the order of a column', () => {
  const keyOf = (s: Summary, k: SortKey): string | number =>
    k === 'title' ? fold(s.title) : k === 'owner' ? fold(s.ownerName ?? 'sem dono') : k === 'changed' ? -Date.parse(s.updated) : k === 'me' ? (s.withYou > 0 && !s.rest ? 0 : 1) : ['planning', 'doing', 'presenting', 'closed', 'suspended', 'hibernated'].indexOf(s.rest && s.stage !== 'closed' ? s.rest : s.stage)
  for (const k of ['title', 'moment', 'owner', 'changed', 'me'] as const) {
    test(`${k}: ascending and descending are mirrors, and nothing is lost`, () => {
      const items = cut('tudo')
      const up = sortItems(items, { sort: k, desc: false }), down = sortItems(items, { sort: k, desc: true })
      assert.equal(up.length, items.length)
      assert.deepEqual(new Set(up.map((s) => s.id)), new Set(items.map((s) => s.id)))
      const keys = up.map((s) => keyOf(s, k))
      for (let i = 1; i < keys.length; i++) assert.ok(keys[i - 1]! <= keys[i]!, `${k} out of order at ${i}`)
      const kd = down.map((s) => keyOf(s, k))
      for (let i = 1; i < kd.length; i++) assert.ok(kd[i - 1]! >= kd[i]!, `${k} desc out of order at ${i}`)
    })
  }

  test('stable: equal keys keep the order they came in, both ways', () => {
    const mk = (id: string, owner: string): Summary => ({ ...all[0]!, id, ownerName: owner, owner, updated: '2026-12-10T10:00:00.000Z' })
    const items = [mk('i_a', 'x'), mk('i_b', 'x'), mk('i_c', 'a'), mk('i_d', 'x')]
    assert.deepEqual(sortItems(items, { sort: 'owner', desc: false }).map((s) => s.id), ['i_c', 'i_a', 'i_b', 'i_d'])
    assert.deepEqual(sortItems(items, { sort: 'owner', desc: true }).map((s) => s.id), ['i_a', 'i_b', 'i_d', 'i_c'])
  })

  test('a click sorts, again reverses, once more goes back; another column starts ascending', () => {
    const a = nextSort(undefined, 'title')
    assert.deepEqual(a, { sort: 'title', desc: false })
    const b = nextSort(a, 'title')
    assert.deepEqual(b, { sort: 'title', desc: true })
    assert.equal(nextSort(b, 'title'), undefined)
    assert.deepEqual(nextSort(b, 'owner'), { sort: 'owner', desc: false })
  })

  test('sorting is passing: the input is not changed', () => {
    const items = cut('mesa'), before = items.map((s) => s.id)
    sortItems(items, { sort: 'title', desc: true })
    assert.deepEqual(items.map((s) => s.id), before)
  })
})

describe('the groups', () => {
  test('by agent: one group per owner, "sem dono" last, every issue once', () => {
    const items = cut('tudo').filter((s) => s.stage !== 'closed')
    const g = groupsOf(items, 'agent', NOW)
    assert.equal(g.reduce((n, x) => n + x.items.length, 0), items.length)
    if (g.some((x) => x.key === '')) assert.equal(g.at(-1)!.key, '')
    assert.deepEqual(new Set(g.map((x) => x.key)), new Set(items.map((s) => s.owner ?? '')))
  })

  test('by tag: an issue with two tags is in two groups; no tag goes to "sem tag", last', () => {
    const items = cut('tudo')
    const two = items.find((s) => s.tags.length >= 2)!
    const g = groupsOf(items, 'tag', NOW)
    assert.equal(g.filter((x) => x.items.some((s) => s.id === two.id)).length, two.tags.length)
    const none = g.find((x) => x.key === '')
    assert.equal(none?.label, 'sem etiqueta')
    assert.equal(g.at(-1)!.key, '')
    assert.equal(g.reduce((n, x) => n + x.items.length, 0), items.reduce((n, s) => n + Math.max(1, s.tags.length), 0))
  })

  test('tidy: sem tag, sem dono, paradas, in that order, only for the awake open ones', () => {
    const items = cut('tudo')
    const g = groupsOf(items, 'tidy', NOW)
    const order = ['tag', 'owner', 'stale']
    assert.deepEqual(g.map((x) => x.key), order.filter((k) => g.some((x) => x.key === k)))
    for (const s of items) {
      const keys = tidyOf(s, NOW)
      if (s.stage === 'closed' || s.rest) assert.deepEqual(keys, [])
      for (const k of keys) assert.ok(g.find((x) => x.key === k)!.items.includes(s))
    }
    assert.deepEqual(g.find((x) => x.key === 'stale')?.items.map((s) => s.id).sort(), panelOf(items, STAGES, NOW).stop.map((s) => s.id).sort())
  })

  test('the order inside a group is the order given', () => {
    const items = sortItems(cut('tudo'), { sort: 'title', desc: false })
    for (const g of groupsOf(items, 'tag', NOW)) {
      const at = g.items.map((s) => items.indexOf(s))
      assert.deepEqual(at, [...at].sort((a, b) => a - b))
    }
  })

  test('the fold key says the grouping and the group', () => { assert.equal(foldKey('tag', 'guias'), 'tag.guias') })
})

describe('changing the way of looking keeps the cut', () => {
  test('list (sorted, grouped) and panel hold the very same ids as the kanban', () => {
    for (const board of Object.keys(CUTS)) {
      const items = cut(board)
      const ids = new Set(items.map((s) => s.id))
      const sorted = sortItems(items, { sort: 'changed', desc: true })
      assert.deepEqual(new Set(sorted.map((s) => s.id)), ids)
      const flat = new Set(groupsOf(items, 'tag', NOW).flatMap((g) => g.items.map((s) => s.id)))
      assert.deepEqual(flat, ids, 'by tag every issue is in some group')
      const p = panelOf(items, STAGES, NOW)
      assert.equal(STAGES.reduce((n, s) => n + p.by[s].length, 0), items.length, 'the numbers per column add up to the cut')
    }
  })
})
