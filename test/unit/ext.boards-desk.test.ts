// The desk of a place (slice Q3): the pure rule (pin, else the pane's desk, else the active one), the condition "esta mesa" over
// summaries that carry a desk (the seam reads `Summary.desk`), and the tracker that listens to desks only while
// some place follows its desk.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { HERE, NONE, bornInDesk, currentDesk, followsPlace, issueDesk, passesDesk } from '../../extensions/boards/desk-rules.ts'
import { conds, lineOf, passes, type Filter } from '../../extensions/boards/filter-rules.ts'
import { PlaceDesks, type DeskSource } from '../../extensions/boards/renderer/place-desks.ts'
import { desksAndDrawers, drawersLast } from '../../extensions/boards/renderer/desk-names.ts'
import { rowView } from '../../extensions/boards/renderer/list-view.ts'
import { deskRows } from '../../extensions/boards/many-rules.ts'
import { groupsOf } from '../../extensions/boards/view-rules.ts'
import type { Summary } from '../../extensions/issues/schema.ts'

const sum = (id: string, desk?: string): Summary => ({
  id, number: 1, title: id, stage: 'doing', owner: 's_a', ownerName: 'Ana', to: 'user', toName: 'Você', openedBy: 's_a', openedByName: 'Ana', tags: [],
  created: '2026-12-01T10:00:00.000Z', updated: '2026-12-10T10:00:00.000Z', withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0,
  counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }, ...(desk ? { desk } : {}),
} as Summary)
/** The seam, plugged: reads the `desk` a summary will carry when the issues have it. */
const plugged = (s: Summary): string | undefined => (s as Summary & { desk?: string }).desk

describe('the current desk of a place', () => {
  test('pinned wins; else the pane\'s own desk; else the active desk', () => {
    assert.equal(currentDesk({ pinned: 'd_p', paneDesk: 'd_1', active: 'd_2' }), 'd_p')
    assert.equal(currentDesk({ paneDesk: 'd_1', active: 'd_2' }), 'd_1', 'a desk pad or the pad of a panel answers its desk, not the active one')
    assert.equal(currentDesk({ active: 'd_2' }), 'd_2', 'a pane of the global pad has none: the active desk')
    assert.equal(currentDesk({ pinned: undefined, paneDesk: undefined, active: 'd_2' }), 'd_2')
  })
  test('follows the place only when the filter says "esta mesa" and the board is not pinned', () => {
    assert.equal(followsPlace({ desk: [HERE] }, undefined), true)
    assert.equal(followsPlace({ desk: [HERE] }, 'd_p'), false)
    assert.equal(followsPlace({ desk: ['d_1'] }, undefined), false)
    assert.equal(followsPlace({}, undefined), false)
  })
})

describe('a board born in a desk', () => {
  const desks = ['d_1', 'd_2']
  const panes: Record<string, string | undefined> = { 'pad-d1': 'd_1', 'pad-global': undefined, 'browser-tab': 'd_browser', 'drawer-tab': 'drawer' }
  const deskOf = (id: string): string | undefined => panes[id]
  test('beside a pane of a desk pad it is born in that desk', () => {
    assert.equal(bornInDesk({ reference: 'pad-d1', deskId: 'd_2' }, deskOf, desks), true, 'the reference knows the pad; deskId does not count')
  })
  test('beside a pane of the global pad it is not, whatever place.deskId says', () => {
    assert.equal(bornInDesk({ reference: 'pad-global', deskId: 'd_1' }, deskOf, desks), false)
  })
  test('a system desk is not a desk with issues; a drawer is one', () => {
    assert.equal(bornInDesk({ reference: 'browser-tab' }, deskOf, desks), false)
    assert.equal(bornInDesk({ reference: 'drawer-tab' }, deskOf, desks), true)
    assert.equal(bornInDesk({ deskId: 'drawer' }, deskOf, desks), true)
    assert.equal(bornInDesk({ deskId: 'drawer-3' }, deskOf, desks), true)
  })
  test('with no reference only the place\'s desk id counts', () => {
    assert.equal(bornInDesk({ deskId: 'd_2' }, deskOf, desks), true)
    assert.equal(bornInDesk({}, deskOf, desks), false)
  })
})

describe('the condition "esta mesa"', () => {
  test('the seam reads the issue\'s desk; the daemon\'s rules do not test the condition (it is the place\'s) and the sentence says it', () => {
    assert.equal(issueDesk(sum('i1', 'd_1')), 'd_1')
    assert.equal(issueDesk(sum('i2')), undefined)
    const f: Filter = { desk: [HERE] }
    assert.deepEqual(conds(f), ['desk'])
    assert.equal(lineOf(f, (x) => x), 'desta mesa')
    assert.equal(lineOf({ desk: [HERE, NONE, 'd_7'] }, (x) => x, (d) => `Mesa ${d}`), 'desta mesa, sem mesa ou da mesa Mesa d_7')
    assert.equal(passes(f, sum('i1'), 0), true, 'passes lets it through: the screen applies passesDesk')
  })
  test('given summaries with a desk, "esta mesa" filters by the place\'s desk; a named desk and "fora de mesa" by themselves; several are any-of', () => {
    const all = [sum('a', 'd_1'), sum('b', 'd_2'), sum('c')]
    const ids = (f: Filter, here: string | undefined): string[] => all.filter((s) => passesDesk(f, s, here, plugged)).map((s) => s.id)
    assert.deepEqual(ids({ desk: [HERE] }, 'd_1'), ['a'])
    assert.deepEqual(ids({ desk: [HERE] }, 'd_2'), ['b'], 'the same board in a place of another desk')
    assert.deepEqual(ids({ desk: ['d_2'] }, 'd_1'), ['b'])
    assert.deepEqual(ids({ desk: [NONE] }, 'd_1'), ['c'])
    assert.deepEqual(ids({ desk: [HERE, NONE] }, 'd_1'), ['a', 'c'])
    assert.deepEqual(ids({}, 'd_1'), ['a', 'b', 'c'], 'no condition: all')
    assert.deepEqual(ids({ desk: [] }, 'd_1'), ['a', 'b', 'c'])
  })
  test('a pinned board does not follow the active desk: its place\'s desk stays the pinned one', () => {
    const all = [sum('a', 'd_1'), sum('b', 'd_2')]
    const cut = (pinned: string | undefined, active: string): string[] => {
      const here = currentDesk({ pinned, active })
      return all.filter((s) => passesDesk({ desk: [HERE] }, s, here, plugged)).map((s) => s.id)
    }
    assert.deepEqual(cut(undefined, 'd_1'), ['a'])
    assert.deepEqual(cut(undefined, 'd_2'), ['b'], 'unpinned: the active desk moved, the cut moved')
    assert.deepEqual(cut('d_1', 'd_1'), ['a'])
    assert.deepEqual(cut('d_1', 'd_2'), ['a'], 'pinned: the active desk moved, the cut did not')
  })
})

describe('the tracker of places', () => {
  function source() {
    const s = { active: 'd_1', desks: new Map<string, string>(), subs: 0, fns: new Set<() => void>(), reads: 0 }
    const src: DeskSource = {
      deskOf: (id) => { s.reads++; return s.desks.get(id) },
      activeId: () => s.active,
      onChange: (fn) => { s.subs++; s.fns.add(fn); return { dispose: () => { s.fns.delete(fn) } } },
    }
    return { s, src, fire: () => { for (const f of [...s.fns]) f() } }
  }

  test('no place follows: nothing is listened to and nothing is read; one listener serves every place, and the last to leave lets it go', () => {
    const { s, src, fire } = source()
    const t = new PlaceDesks(src)
    assert.equal(s.fns.size, 0)
    fire(); assert.equal(s.reads, 0)
    const a = t.follow('p1', () => undefined, () => {})
    const b = t.follow('p2', () => undefined, () => {})
    assert.equal(s.fns.size, 1)
    assert.equal(s.subs, 1)
    a.dispose()
    assert.equal(s.fns.size, 1)
    b.dispose()
    assert.equal(s.fns.size, 0)
    assert.equal(t.following, 0)
  })

  test('each place is told only when its own desk changed: the active desk moves a global pad, not a desk pad; a moved pane is told', () => {
    const { s, src, fire } = source()
    s.desks.set('tab', 'd_1')
    const t = new PlaceDesks(src)
    const told: string[] = []
    t.follow('tab', () => undefined, (d) => told.push(`tab:${d}`))
    t.follow('global', () => undefined, (d) => told.push(`global:${d}`))
    fire()
    assert.deepEqual(told, [], 'nothing changed: nobody is told')
    s.active = 'd_2'; fire()
    assert.deepEqual(told, ['global:d_2'], 'the tab is in d_1 whatever is active')
    s.desks.set('tab', 'd_3'); fire()
    assert.deepEqual(told, ['global:d_2', 'tab:d_3'], 'the pane moved to another desk')
    fire()
    assert.equal(told.length, 2, 'told once per change')
    assert.equal(t.now('tab'), 'd_3')
    assert.equal(t.now('tab', 'd_p'), 'd_p')
  })

  test('a pinned place is never told when the active desk changes', () => {
    const { s, src, fire } = source()
    const t = new PlaceDesks(src)
    const told: string[] = []
    let pin: string | undefined = 'd_1'
    t.follow('global', () => pin, (d) => told.push(d))
    s.active = 'd_2'; fire()
    assert.deepEqual(told, [])
    pin = undefined; fire()
    assert.deepEqual(told, ['d_2'], 'unpinned: it follows the active desk from then on')
  })
})

describe('the drawers are named and offered as desks', () => {
  const drawers = [{ id: 'drawer', name: 'Gaveta' }, { id: 'drawer-2', name: 'Arquivo' }, { id: 'drawer-3', name: 'Gaveta 3' }, { id: 'drawer-4', name: 'Gaveta 4' }]
  const all = desksAndDrawers({ list: () => [{ id: 'd_1', name: 'Loja' }, { id: 'd_2', name: 'Site' }], drawers: () => drawers })
  const nameOf = (id: string): string => all.find((d) => d.id === id)?.name ?? id
  const now = Date.parse('2026-12-11T10:00:00.000Z')

  test('the list shows the name of a default and of a renamed drawer', () => {
    assert.equal(rowView(sum('a', 'drawer'), now, false, undefined, nameOf).desk, 'Gaveta')
    assert.equal(rowView(sum('b', 'drawer-2'), now, false, undefined, nameOf).desk, 'Arquivo')
    assert.match(lineOf({ desk: ['drawer-2'] }, nameOf, nameOf), /da mesa Arquivo/)
  })
  test('by desk: only the drawers with issues, after the desks and in their order, before "sem mesa"', () => {
    const items = [sum('a', 'drawer-2'), sum('b'), sum('c', 'd_2'), sum('d', 'drawer'), sum('e', 'd_1')]
    assert.deepEqual(drawersLast(groupsOf(items, 'desk', now, nameOf)).map((g) => g.label), ['Loja', 'Site', 'Gaveta', 'Arquivo', 'sem mesa'])
  })
  test('the picker offers the four drawers after the desks, the current one marked', () => {
    const rows = deskRows([sum('a', 'drawer-2')], '', all)
    assert.deepEqual(rows.map((r) => r.t), ['Sem mesa', 'Loja', 'Site', 'Gaveta', 'Arquivo', 'Gaveta 3', 'Gaveta 4'])
    assert.deepEqual(rows.filter((r) => r.on).map((r) => r.v), ['drawer-2'])
  })
})
