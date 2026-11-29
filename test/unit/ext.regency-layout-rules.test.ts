// The Regency's layout rules (extensions/regency/renderer/layout-rules.ts): reading params, toggles and the tier ruler.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  DEFAULT_LAYOUT, resetFilter, layoutOnTier, layoutParams, openSystem, openSystemOn, openingTab, otherSide, readLayout, rightColumnOf, selectChannel, setFilter,
  setNarrowTab, setTabletSide, setView, systemSectionOf, systemShownOf, tabletSideOf, tierOf, tierPlan, tierStep, toggleCollapsed, toggleMembers,
  foldAll, foldableIds, modeActionLabel, toggleGroup, toggleOneOpen, unfoldAll, toggleMode, toggleWaitingFolded, treeColumnOf, waitingSectionOf, type RegencyLayout,
} from '../../extensions/regency/renderer/layout-rules.ts'

describe('readLayout', () => {
  test('anything invalid gives the default', () => {
    for (const bad of [undefined, null, 5, 'x', [], {}]) assert.deepEqual(readLayout(bad), DEFAULT_LAYOUT)
    assert.deepEqual(readLayout({ mode: 'weird', narrowTab: 'nope', view: 3, membersOpen: 'yes', collapsed: 'd1', channelId: 7 }), DEFAULT_LAYOUT)
  })

  test('reads valid params and drops bad collapsed entries and repeats', () => {
    const l = readLayout({ channelId: 'c1', mode: 'immersion', membersOpen: true, collapsed: ['d1', 4, 'd1', '', 'd2'], narrowTab: 'tether', view: 'agent' })
    assert.deepEqual(l, { channelId: 'c1', mode: 'immersion', membersOpen: true, collapsed: ['d1', 'd2'], narrowTab: 'tether', view: 'agent', filter: 'awake' })
  })

  test('the filter: default "awake", invalid falls to it, valid is kept, and it round trips; the search is not kept', () => {
    assert.equal(DEFAULT_LAYOUT.filter, 'awake')
    for (const bad of ['', 'nope', 3, null, 'WAITING']) assert.equal(readLayout({ filter: bad }).filter, 'awake')
    for (const f of ['awake', 'waiting', 'busy', 'idle', 'asleep'] as const) assert.equal(readLayout({ filter: f }).filter, f)
    const l = setFilter(setView(DEFAULT_LAYOUT, 'agent'), 'asleep')
    assert.deepEqual(readLayout(JSON.parse(JSON.stringify(layoutParams(l)))), l)
    assert.equal('query' in layoutParams(readLayout({ filter: 'busy', query: 'obra' })), false)
    assert.equal(l.filter, 'asleep')
    assert.equal(DEFAULT_LAYOUT.filter, 'awake')
  })

  test('a saved "all" without the mark was the old default and reads as "awake"; a picked "all" stays and round trips', () => {
    assert.equal(readLayout({ filter: 'all' }).filter, 'awake')
    assert.equal(readLayout({ filter: 'all', filterChosen: false }).filter, 'awake')
    const picked = setFilter(DEFAULT_LAYOUT, 'all')
    assert.equal(picked.filter, 'all')
    assert.equal(picked.filterChosen, true)
    assert.equal(readLayout(JSON.parse(JSON.stringify(layoutParams(picked)))).filter, 'all')
    assert.equal(readLayout({ filter: 'all', filterChosen: true }).filter, 'all')
    // the mark is kept with any pick, and a layout never picked carries none
    assert.equal(readLayout({ filter: 'busy', filterChosen: true }).filterChosen, true)
    assert.equal('filterChosen' in readLayout({}), false)
  })

  test('resetFilter goes back to "awake" without writing the mark', () => {
    const r = resetFilter({ ...DEFAULT_LAYOUT, filter: 'busy' })
    assert.equal(r.filter, 'awake')
    assert.equal('filterChosen' in r, false)
  })

  test('the default does not alias: a read never shares the default array', () => {
    assert.notEqual(readLayout({}).collapsed, DEFAULT_LAYOUT.collapsed)
  })

  test('params round trip through JSON', () => {
    const l = toggleCollapsed(selectChannel(DEFAULT_LAYOUT, 'c9'), 'd1')
    assert.deepEqual(readLayout(JSON.parse(JSON.stringify(layoutParams(l)))), l)
  })
})

describe('"Esperam você" fold', () => {
  test('folded: only the title with the count; open: the cards; nobody waiting: nothing to fold; the phone never folds', () => {
    assert.equal(waitingSectionOf(12, true, true), 'folded')
    assert.equal(waitingSectionOf(12, false, true), 'open')
    assert.equal(waitingSectionOf(0, true, true), 'empty')
    assert.equal(waitingSectionOf(12, true, false), 'static')
  })

  test('the action flips and flips back, without touching the input', () => {
    const l = readLayout({})
    const folded = toggleWaitingFolded(l)
    assert.equal(folded.waitingFolded, true)
    assert.equal(waitingSectionOf(3, folded.waitingFolded === true, true), 'folded')
    assert.deepEqual(toggleWaitingFolded(folded), DEFAULT_LAYOUT)
    assert.deepEqual(l, DEFAULT_LAYOUT)
  })

  test('the state is read back from the saved params; anything but true is open', () => {
    const l = toggleWaitingFolded(selectChannel(DEFAULT_LAYOUT, 'c1'))
    const back = readLayout(JSON.parse(JSON.stringify(layoutParams(l))))
    assert.deepEqual(back, l)
    assert.equal(back.waitingFolded, true)
    for (const bad of [false, 'true', 1, null]) assert.equal('waitingFolded' in readLayout({ waitingFolded: bad }), false)
  })
})

describe('folding every group and "Uma de cada vez"', () => {
  const model = {
    tree: [{ target: { kind: 'desk', id: 'd1' }, paneCount: 2 }, { target: { kind: 'desk', id: 'd2' }, paneCount: 0 }, { target: { kind: 'desk', id: 'd3' }, paneCount: 1 }],
    byAgent: [{ target: { kind: 'agent', id: 'a1' }, paneCount: 3 }, { target: { kind: 'agent', id: 'you' }, paneCount: 1 }],
  } as unknown as Parameters<typeof foldableIds>[0]

  test('the foldable ids are the groups with panes of the view in use', () => {
    assert.deepEqual(foldableIds(model, 'desk'), ['d1', 'd3'])
    assert.deepEqual(foldableIds(model, 'agent'), ['a1', 'you'])
  })

  test('fold all and unfold all act on the given ids only, without touching the input', () => {
    const l = { ...DEFAULT_LAYOUT, collapsed: ['a1', 'closed:open'] }
    const folded = foldAll(l, ['d1', 'd3', 'a1'])
    assert.deepEqual(folded.collapsed, ['a1', 'closed:open', 'd1', 'd3'])
    assert.deepEqual(unfoldAll(folded, ['d1', 'd3']).collapsed, ['a1', 'closed:open'])
    assert.deepEqual(l.collapsed, ['a1', 'closed:open'])
  })

  test('opening a folded group folds the others only with the mode on', () => {
    const l = foldAll(DEFAULT_LAYOUT, ['d1'])
    const off = toggleGroup(l, 'd1', ['d1', 'd3'])
    assert.deepEqual(off.collapsed, [])
    const on = toggleGroup(toggleOneOpen(l), 'd1', ['d1', 'd3'])
    assert.deepEqual(on.collapsed, ['d3'])
    // folding an open group is the plain toggle, mode on or off
    assert.deepEqual(toggleGroup(toggleOneOpen(DEFAULT_LAYOUT), 'd1', ['d1', 'd3']).collapsed, ['d1'])
    // other ids (the view not in use, "Fechadas") stay
    assert.deepEqual(toggleGroup({ ...toggleOneOpen(l), collapsed: ['d1', 'a1'] }, 'd1', ['d1', 'd3']).collapsed, ['a1', 'd3'])
  })

  test('turning the mode on changes nothing else; it flips back and is read back from the params', () => {
    const l = toggleOneOpen(DEFAULT_LAYOUT)
    assert.deepEqual(l, { ...DEFAULT_LAYOUT, oneOpen: true })
    assert.deepEqual(toggleOneOpen(l), DEFAULT_LAYOUT)
    assert.deepEqual(readLayout(JSON.parse(JSON.stringify(layoutParams(l)))), l)
    for (const bad of [false, 'true', 1, null]) assert.equal('oneOpen' in readLayout({ oneOpen: bad }), false)
  })
})

describe('toggles', () => {
  test('the mode action says where a click goes', () => {
    assert.equal(modeActionLabel('manage'), 'Imersão: só a conversa')
    assert.equal(modeActionLabel('immersion'), 'Voltar a Gerir')
  })

  test('mode, members and collapsed flip and flip back, without touching the input', () => {
    const l = readLayout({})
    assert.equal(toggleMode(l).mode, 'immersion')
    assert.equal(toggleMode(toggleMode(l)).mode, 'manage')
    assert.equal(toggleMembers(l).membersOpen, true)
    assert.deepEqual(toggleCollapsed(l, 'd1').collapsed, ['d1'])
    assert.deepEqual(toggleCollapsed(toggleCollapsed(l, 'd1'), 'd1').collapsed, [])
    assert.deepEqual(l, DEFAULT_LAYOUT)
  })

  test('selectChannel sets and clears; narrow tab and view set', () => {
    const l = selectChannel(DEFAULT_LAYOUT, 'c1')
    assert.equal(l.channelId, 'c1')
    assert.equal('channelId' in selectChannel(l, undefined), false)
    assert.equal(setNarrowTab(l, 'conversation').narrowTab, 'conversation')
    assert.equal(setView(l, 'agent').view, 'agent')
  })
})

describe('openingTab', () => {
  test('someone waiting opens "Esperam você", whatever was kept', () => {
    for (const saved of ['waiting', 'conversation', 'tether'] as const) assert.equal(openingTab(saved, 2), 'waiting')
  })

  test('nobody waiting: the conversation, or "Tether" when it was kept', () => {
    assert.equal(openingTab('waiting', 0), 'conversation')
    assert.equal(openingTab('conversation', 0), 'conversation')
    assert.equal(openingTab('tether', 0), 'tether')
  })
})

describe('tierOf', () => {
  test('the four tiers and their edges (768, 1280, 2560)', () => {
    assert.equal(tierOf(0), 'mobile')
    assert.equal(tierOf(420), 'mobile')
    assert.equal(tierOf(767), 'mobile')
    assert.equal(tierOf(768), 'tablet')
    assert.equal(tierOf(1279), 'tablet')
    assert.equal(tierOf(1280), 'desktop')
    assert.equal(tierOf(2559), 'desktop')
    assert.equal(tierOf(2560), 'wide')
    assert.equal(tierOf(5000), 'wide')
  })

  test('nonsense widths fall to mobile', () => {
    assert.equal(tierOf(NaN), 'mobile')
    assert.equal(tierOf(-5), 'mobile')
  })
})

describe('the tablet and the TV', () => {
  const manage: RegencyLayout = { ...DEFAULT_LAYOUT, mode: 'manage' }

  test('tierStep: only the tablet has one, denser from 1024', () => {
    assert.equal(tierStep(767), undefined)
    assert.equal(tierStep(768), 'sm')
    assert.equal(tierStep(1023), 'sm')
    assert.equal(tierStep(1024), 'lg')
    assert.equal(tierStep(1279), 'lg')
    assert.equal(tierStep(1280), undefined)
    assert.equal(tierStep(2560), undefined)
  })

  test('the tablet side: default "waiting", kept in the layout and round trips; nonsense falls to the default', () => {
    assert.equal(tabletSideOf(manage), 'waiting')
    const t = setTabletSide(manage, 'tether')
    assert.equal(tabletSideOf(t), 'tether')
    assert.deepEqual(readLayout(JSON.parse(JSON.stringify(layoutParams(t)))), t)
    assert.equal('side' in setTabletSide(t, 'waiting'), false)
    assert.equal(readLayout({ side: 'nope' }).side, undefined)
    assert.equal(otherSide('waiting'), 'tether')
    assert.equal(otherSide('tether'), 'waiting')
  })

  test('tierPlan: phone one place, tablet two columns and the other on demand, desktop three, TV five', () => {
    assert.deepEqual(tierPlan('mobile', manage).columns.length, 1)
    assert.equal(tierPlan('mobile', manage).bottomBar, true)
    assert.deepEqual(tierPlan('tablet', manage), { columns: ['waiting', 'conversation'], sheet: 'tether', quick: 'card', system: 'swap', bottomBar: false })
    assert.deepEqual(tierPlan('tablet', setTabletSide(manage, 'tether')).columns, ['tether', 'conversation'])
    assert.equal(tierPlan('tablet', setTabletSide(manage, 'tether')).sheet, 'waiting')
    assert.deepEqual(tierPlan('tablet', setTabletSide(openSystem(manage), 'tether')).columns, ['system', 'conversation'])
    assert.deepEqual(tierPlan('desktop', manage).columns, ['waiting', 'conversation', 'tether'])
    const tv = tierPlan('wide', manage)
    assert.deepEqual(tv, { columns: ['waiting', 'conversation', 'quick', 'tether', 'system'], quick: 'column', system: 'rail', bottomBar: false })
    // The TV keeps the tree even when the layout says "Sistema" took its column: the rail holds "Sistema".
    assert.deepEqual(tierPlan('wide', openSystem(manage)).columns, tv.columns)
  })

  test('immersion keeps only the conversation on every tier but the phone', () => {
    const imm = toggleMode(manage)
    for (const t of ['tablet', 'desktop', 'wide'] as const) assert.deepEqual(tierPlan(t, imm).columns, ['conversation'])
    assert.equal(tierPlan('mobile', imm).bottomBar, true)
  })

  test('the tree column and "Sistema" shown, by tier', () => {
    const sys = openSystem(manage)
    assert.equal(treeColumnOf(sys, 'desktop'), 'system')
    assert.equal(treeColumnOf(sys, 'tablet'), 'system')
    assert.equal(treeColumnOf(sys, 'wide'), 'tether')
    assert.equal(systemShownOf(manage, 'desktop'), false)
    assert.equal(systemShownOf(sys, 'desktop'), true)
    assert.equal(systemShownOf(manage, 'wide'), true)
    assert.equal(systemShownOf(toggleMode(manage), 'wide'), false)
  })

  test('openSystemOn: TV changes only the section; tablet turns the side to "Tether"; desktop takes the column', () => {
    const tv = openSystemOn(manage, 'wide', 'ronda')
    assert.equal(rightColumnOf(tv), 'tether')
    assert.equal(systemSectionOf(tv), 'ronda')
    const tab = openSystemOn(manage, 'tablet', 'processes')
    assert.equal(rightColumnOf(tab), 'system')
    assert.equal(tabletSideOf(tab), 'tether')
    const desk = openSystemOn(manage, 'desktop')
    assert.equal(rightColumnOf(desk), 'system')
    assert.equal(desk.side, undefined)
  })

  test('layoutOnTier: the place with the keyboard stays in view', () => {
    assert.equal(layoutOnTier(manage, 'tablet', undefined), manage)
    assert.equal(layoutOnTier(manage, 'mobile', 'tether'), manage)
    assert.equal(layoutOnTier(manage, 'wide', 'system'), manage)
    assert.equal(layoutOnTier(toggleMode(manage), 'tablet', 'tether').side, undefined)
    assert.equal(tabletSideOf(layoutOnTier(manage, 'tablet', 'tether')), 'tether')
    assert.equal(tabletSideOf(layoutOnTier(setTabletSide(manage, 'tether'), 'tablet', 'waiting')), 'waiting')
    // Leaving the TV with the keyboard in the rail: "Sistema" takes the tree's column (on the tablet, by the side column).
    const toDesk = layoutOnTier(manage, 'desktop', 'system')
    assert.equal(rightColumnOf(toDesk), 'system')
    const toTab = layoutOnTier(manage, 'tablet', 'system')
    assert.equal(rightColumnOf(toTab), 'system')
    assert.equal(tabletSideOf(toTab), 'tether')
  })
})
