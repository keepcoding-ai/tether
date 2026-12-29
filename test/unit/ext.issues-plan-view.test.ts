// The plan drawn in the page (issues-plan-rig.ts: a DOM and a layout of the test): how many rows are in the DOM, what a change
// repaints, what stays in place and where the keyboard goes. Counts, never time.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { El, mount, type Rig } from './issues-plan-rig.ts'
import { derivePlan, type PlanView } from '../../extensions/issues/plan-walk.ts'
import { OVERSCAN, type PlanFolds } from '../../extensions/issues/renderer/plan-rows.ts'
import type { PlanItem, PlanState } from '../../extensions/issues/schema.ts'

const AT = '2026-12-12T10:00:00.000Z'
const item = (id: string, parent?: string, state: PlanState = 'planned', more: Partial<PlanItem> = {}): PlanItem =>
  ({ id, text: `texto ${id}`, state, ...(parent ? { parent } : {}), at: AT, by: 'a1', byName: 'ana', updated: AT, ...more })
const flat = (n: number): PlanItem[] => Array.from({ length: n }, (_, i) => item(`p${i}`))
const big = (): PlanItem[] => Array.from({ length: 40 }, (_, m) => [item(`m${m}`), ...Array.from({ length: 49 }, (_, k) => item(`m${m}k${k}`, `m${m}`))]).flat()
const ALL: PlanFolds = Object.fromEntries(Array.from({ length: 40 }, (_, m) => [`m${m}`, true]))
const change = (plan: PlanItem[], id: string, patch: Partial<PlanItem>): PlanView => derivePlan(plan.map((p) => (p.id === id ? { ...p, ...patch } : p)))
/** Heights that are not the guess: one to four lines. */
const uneven = (key: string): number => 24 + 17 * ([...key].reduce((n, c) => n + c.charCodeAt(0), 0) % 4)
/** In view 600 px: the rows that fit, those kept on each side, the strip of the first card, the row of the keyboard. */
const MOST = Math.ceil(600 / 24) + 1 + 2 * OVERSCAN + 2
const inView = (r: Rig): string[] => r.drawn().filter((k) => r.top(k) > 0 && r.top(k) < 560)

test('2,000 items all open: the window is in the DOM, and the page has no hole wherever it is', () => {
  const r = mount({ folds: ALL, heights: uneven })
  r.view.update(derivePlan(big()), [])
  let most = 0
  let cost = 0
  for (let y = 0; y < 70_000; y += 450) {
    cost = Math.max(cost, r.layouts(() => r.scrollTo(y)))
    most = Math.max(most, r.drawn().length)
    for (const s of r.root.find('pa-sp')) { const b = s.getBoundingClientRect(); assert.ok(b.bottom <= 0 || b.top >= 600, `a hole at ${y}: ${b.top}..${b.bottom}`) }
  }
  for (const y of [61_234, 3_000, 33_333, 0]) { r.scrollTo(y); assert.ok(inView(r).length > 5, `jump to ${y}`) }
  console.log(`  rows in the DOM at most: ${most} of 2000; layouts per scroll at most: ${cost}`)
  assert.ok(most <= MOST, `${most} rows`)
  assert.ok(r.root.find('pa-sp').length <= 4)
  assert.ok(cost <= 2, `${cost} layouts in a scroll`)
})

test('scrolling back over rows never measured does not move what is in view', () => {
  const r = mount({ folds: ALL, heights: uneven })
  r.view.update(derivePlan(big()), [])
  r.scrollTo(30_000)
  let most = 0
  for (let k = 0; k < 60; k++) {
    // Tasks only: the strip of an open milestone sticks to the edge.
    const before = new Map(inView(r).filter((key) => key.includes('k')).map((key) => [key, r.top(key)]))
    r.page.scrollTop -= 120
    const still = [...before].filter(([key]) => r.top(key) < 560).map(([key, top]) => [key, top + 120] as const)
    r.frame()
    assert.ok(still.length > 2)
    for (const [key, top] of still) most = Math.max(most, Math.abs(r.top(key) - top))
  }
  console.log(`  moved at most: ${most} px in 60 scrolls`)
  assert.ok(most < 1)
})

test('a change of one item repaints its row and the groups above it; the others are the same elements', () => {
  const plan = [item('m'), ...Array.from({ length: 6 }, (_, i) => item(`a${i}`, 'm')), item('g', 'm'), item('g1', 'g'), item('g2', 'g'), item('n'), item('n1', 'n')]
  const r = mount({ folds: { m: true, g: true, n: true } })
  r.view.update(derivePlan(plan), [])
  const before = new Map(r.drawn().map((k) => [k, r.row(k)]))
  const main = new Map([...before].map(([k, e]) => [k, e.children[0]!.children[0]]))
  r.painted.length = 0
  r.view.update(change(plan, 'g1', { state: 'doing' }), ['g1'])
  assert.deepEqual([...new Set(r.painted)].sort(), ['texto g', 'texto g1', 'texto m'])
  assert.deepEqual(r.drawn(), [...before.keys()])
  const redone = [...before].filter(([k, e]) => { assert.ok(r.row(k) === e, `${k} is the same element`); return e.children[0]!.children[0] !== main.get(k) }).map(([k]) => k)
  console.log(`  rows repainted: ${redone.join(', ')} (${redone.length} of ${before.size})`)
  assert.deepEqual(redone, ['m', 'g', 'g1'])
  // Ids of other sections: no row is looked at.
  r.painted.length = 0
  assert.equal(r.layouts(() => r.view.update(derivePlan(plan), ['q3'])), 0)
  assert.equal(r.painted.length, 0)
})

test('five plain items: no machinery', () => {
  const r = mount()
  r.view.update(derivePlan(flat(5)), [])
  assert.equal(r.drawn().length, 5)
  assert.deepEqual([r.page.listening, r.observers(), r.root.find('pa-sp').length, r.root.find('pa-m').length], [[], 0, 0, 0])
  assert.deepEqual([...r.root.listening].sort(), ['animationend', 'click', 'contextmenu', 'focusin', 'keydown'])
  assert.ok(r.root.all().slice(1).every((e) => e.listening.length === 0), 'no listener on a row')
  assert.equal(r.layouts(() => r.view.update(change(flat(5), 'p2', { text: 'outro' }), ['p2'])), 1, 'only the layout of the frame')
  r.view.dispose()
  assert.deepEqual([r.root.listening, r.root.children.length], [[], 0])
})

test('crossing the limit starts and ends the window', () => {
  const r = mount()
  r.view.update(derivePlan(flat(60)), [])
  assert.deepEqual([r.drawn().length, r.observers()], [60, 0])
  r.view.update(derivePlan(flat(61)), ['p60'])
  assert.deepEqual([r.drawn().length <= MOST, r.observers(), r.page.listening], [true, 2, ['scroll']])
  r.view.update(derivePlan(flat(60)), ['p60'])
  assert.deepEqual([r.drawn().length, r.observers(), r.page.listening, r.root.find('pa-sp').length], [60, 0, [], 0])
})

for (const [name, count, batches] of [['without a window', 50, [1]], ['in a window', 1000, [1, 120]]] as const) {
  test(`items coming in above, ${name}, do not move what is in view`, () => {
    const plan = flat(count)
    const r = mount({ heights: uneven })
    r.view.update(derivePlan(plan), [])
    r.scrollTo(count * 20)
    const at = new Map(inView(r).map((k) => [k, r.top(k)]))
    assert.ok(at.size > 5)
    const still = (what: string): void => { for (const [k, top] of at) assert.ok(Math.abs(r.top(k) - top) < 0.5, `${what}: ${k} ${top} -> ${r.top(k)}`) }
    for (const many of batches) {
      const news = Array.from({ length: many }, (_, i) => item(`n${many}_${i}`))
      plan.splice(1, 0, ...news)
      const cost = r.layouts(() => r.view.update(derivePlan(plan), news.map((n) => n.id)))
      still(`${many} in`)
      assert.ok(cost <= 2, `${cost} layouts`)
      console.log(`  ${many} came in above: the rows in view moved 0 px, ${cost} layout(s)`)
    }
    const [gone] = plan.splice(1, 1)
    r.view.update(derivePlan(plan), [gone!.id])
    still('one out')
  })
}

test('with the start of the plan in view, a new first item shows up: nothing is scrolled', () => {
  const r = mount()
  r.view.update(derivePlan(flat(50)), [])
  r.scrollTo(100)
  r.view.update(derivePlan([item('new'), ...flat(50)]), ['new'])
  assert.deepEqual([r.page.scrollTop, r.top('new')], [100, 100])
})

test('folding by hand: told, kept through a change, and the strip stays under the pointer', () => {
  const told: PlanFolds[] = []
  const r = mount({ folds: ALL, onFolds: (f) => { told.push(f) } })
  const plan = big()
  r.view.update(derivePlan(plan), [])
  r.scrollTo(4_500)
  const card = r.root.find('pa-m').find((c) => c.getBoundingClientRect().top < 0 && c.getBoundingClientRect().bottom > 200)!
  const strip = card.children[0]!
  const id = strip.dataset.key!
  assert.equal(strip.getBoundingClientRect().top, 0, 'stuck to the edge')
  strip.find('pa-ti')[0]!.fire('click')
  assert.ok(Math.abs(r.top(id)) < 1, `${r.top(id)}`)
  assert.deepEqual([told.length, told[0]![id], r.row(id).getAttribute('aria-expanded')], [1, false, 'false'])
  r.view.update(change(plan, `${id}k3`, { state: 'doing' }), [`${id}k3`])
  assert.equal(r.row(id).getAttribute('aria-expanded'), 'false', 'the current milestone opens by itself, not one she closed')
  assert.equal(r.view.folds[id], false)
})

test('reveal: opens, scrolls to and marks an item far down; the end of the animation takes the mark', () => {
  const r = mount({ heights: uneven })
  r.view.update(derivePlan(big()), [])
  assert.equal(r.drawn().length, 40, 'every milestone closed')
  assert.equal(r.view.reveal('m33k40'), true)
  assert.deepEqual(r.view.folds, { m33: true })
  const at = r.top('m33k40')
  assert.ok(at > 200 && at < 400, `${at}`)
  r.frame()
  assert.ok(Math.abs(r.top('m33k40') - at) < 1)
  assert.ok(r.row('m33k40').classList.contains('hit'))
  r.view.reveal('m2k48')
  assert.equal(r.root.find('hit').length, 1)
  r.row('m2k48').fire('animationend', { animationName: 'pa-hit' })
  assert.equal(r.root.find('hit').length, 0)
  assert.equal(r.view.reveal('m99'), false)
  assert.ok(r.drawn().length <= MOST + 2, `${r.drawn().length}`)
})

test('an item removed with the keyboard on it gives it to the neighbour', () => {
  const plan = flat(8)
  const r = mount()
  r.view.update(derivePlan(plan), [])
  r.row('p4').focus()
  r.view.update(derivePlan(plan.filter((p) => p.id !== 'p4')), ['p4'])
  assert.equal(r.focused(), 'p5')
  r.row('p7').focus()
  r.view.update(derivePlan(plan.filter((p) => p.id !== 'p4' && p.id !== 'p7')), ['p7'])
  assert.equal(r.focused(), 'p6')
  // Repainting the row that has it leaves it there.
  r.view.update(change(plan, 'p6', { text: 'x' }), ['p4', 'p6', 'p7'])
  assert.equal(r.focused(), 'p6')
  const away = mount()
  away.view.update(derivePlan(plan), [])
  away.view.update(derivePlan(plan.slice(1)), ['p0'])
  assert.equal(away.focused(), undefined, 'the keyboard elsewhere is not taken')
  assert.equal(away.row('p1').tabIndex, 0, 'the Tab key still has a way in')
})

test('the keyboard walks the window and survives being scrolled away', () => {
  const r = mount({ folds: ALL, heights: uneven })
  r.view.update(derivePlan(big()), [])
  r.row('m0').focus()
  for (let k = 0; k < 120; k++) {
    r.key('ArrowDown')
    r.frame()
    const top = r.top(r.focused()!)
    assert.ok(top >= 0 && top < 600, `${k}: ${top}`)
  }
  assert.equal(r.focused(), 'm2k19')
  const element = r.row('m2k19')
  r.scrollTo(40_000)
  assert.deepEqual([r.focused(), r.row('m2k19') === element, r.drawn().length <= MOST + 1], ['m2k19', true, true])
  r.key('ArrowUp'); r.frame()
  assert.equal(r.focused(), 'm2k18')
  assert.equal(r.drawn().includes('m39k48'), false)
  assert.deepEqual([r.key('End').defaultPrevented, r.drawn().includes('m39k48'), r.focused()], [false, true, 'm2k18'], 'the end is the page\'s: the last row is only there to be found')
  assert.equal(r.key('Home').defaultPrevented, false)
  r.scrollTo(0)
  r.row('m0').focus()
  r.key('ArrowLeft')
  assert.deepEqual([r.view.folds.m0, r.focused()], [false, 'm0'])
  r.key('ArrowRight'); r.key('ArrowRight')
  assert.equal(r.focused(), 'm0k0')
  r.key('ArrowLeft')
  assert.equal(r.focused(), 'm0')
  assert.equal(r.key('Enter').defaultPrevented, true)
  assert.equal(r.view.folds.m0, false)
  assert.equal(r.key('Enter', r.row('m0').find('is-lk')[0]!).defaultPrevented, false, 'Enter on the sign is the sign\'s')
  assert.deepEqual([r.root.getAttribute('role'), r.row('m1').getAttribute('role'), r.row('m1').getAttribute('aria-setsize'), r.row('m1').getAttribute('aria-posinset')], ['tree', 'treeitem', '40', '2'])
})

test('a link in a milestone\'s title: a click on it does not fold, open or closed; a click on the words beside it does', () => {
  // The title's words, and after them the link the app would have found.
  const linkify = (text: string): never => {
    const e = document.createElement('span'), a = document.createElement('a')
    a.append('https://obra.dev')
    e.append(text, a)
    return e as never
  }
  const r = mount({ folds: { m: true }, linkify })
  r.view.update(derivePlan([item('m'), item('a', 'm'), item('b', 'm')]), [])
  const link = () => r.row('m').all().find((e) => e.tag === 'a')!
  for (const open of [true, false]) {
    link().fire('click')
    assert.equal(r.view.folds.m ?? false, open, 'the link leaves it as it was')
    link().parent!.fire('click')
    assert.equal(r.view.folds.m ?? false, !open, 'the words fold it or open it')
  }
})

test('the signs copy and discuss, the right button asks for the menu; neither folds', () => {
  const r = mount({ folds: { m: true } })
  r.view.update(derivePlan([item('m'), item('a', 'm', 'done'), item('b', 'm', 'done'), item('c', 'm')]), [])
  r.row('c').find('is-lk')[0]!.fire('click')
  r.row('m').find('is-lk')[0]!.fire('click')
  r.row('m').find('is-tk')[0]!.fire('click')
  assert.deepEqual([r.copied, r.talked, r.view.folds], [['c', 'm'], ['m'], { m: true }])
  for (const b of r.row('c').find('is-ia')[0]!.children) assert.deepEqual(b.listening, [], 'no sign has a listener')
  assert.equal(r.row('c').fire('contextmenu', { clientX: 3, clientY: 4 }).defaultPrevented, true)
  assert.equal(r.row('a+').fire('contextmenu').defaultPrevented, false)
  assert.deepEqual(r.menus, [{ id: 'c', x: 3, y: 4 }])
})

test('a task that gets parts, and a milestone that loses them, change form and keep the keyboard', () => {
  const r = mount()
  r.view.update(derivePlan([item('a'), item('b')]), [])
  r.row('a').focus()
  r.view.update(derivePlan([item('a'), item('a1', 'a', 'doing'), item('b')]), ['a1'])
  assert.deepEqual([r.drawn(), r.root.find('pa-m').length, r.focused()], [['a', 'a1', 'b'], 1, 'a'])
  r.row('a1').focus()
  r.view.update(derivePlan([item('a'), item('b')]), ['a1'])
  assert.deepEqual([r.drawn(), r.root.find('pa-m').length, r.focused()], [['a', 'b'], 0, 'b'])
})

test('out of sight nothing is done; back on show it is paid once', () => {
  const plan = big()
  const r = mount({ folds: ALL })
  r.view.update(derivePlan(plan), [])
  r.view.setVisible(false)
  assert.deepEqual([r.page.listening, r.observers()], [[], 0])
  r.painted.length = 0
  const hidden = r.layouts(() => {
    for (let k = 0; k < 50; k++) r.view.update(change(plan, 'm0k1', { text: `t${k}` }), ['m0k1'])
    r.view.reveal('m20k5')
  })
  assert.deepEqual([hidden, r.painted.length], [0, 0])
  r.view.setVisible(true)
  assert.equal(r.painted.filter((t) => /^t\d/.test(t)).join(), 't49')
  assert.ok(r.row('m20k5').classList.contains('hit'))
  assert.equal(r.observers(), 2)
})

test('something above the plan gets shorter with no scroll: the space that came into view is filled', () => {
  const r = mount({ folds: ALL })
  r.setAbove(5_000)
  r.view.update(derivePlan(big()), [])
  r.setAbove(0)
  r.frame()
  for (const s of r.root.find('pa-sp')) assert.ok(s.getBoundingClientRect().top >= 600)
  assert.ok(inView(r).length > 5)
})

test('a row whose block is being written stays on show when the plan would fold it by itself; what she folds stays folded; nothing of it is kept', () => {
  const plan = [item('m', undefined), item('a', 'm', 'done'), item('b', 'm', 'doing'), item('c', 'm')]
  let writing = ['b']
  const kept: PlanFolds[] = []
  const r = mount({ writing: () => writing, onFolds: (f) => { kept.push(f) } })
  r.view.update(derivePlan(plan), [])
  const row = r.row('b')
  // `b` ends: it would join `a` in a closed run, and the milestone would close when all is done.
  plan[2] = item('b', 'm', 'done')
  r.view.update(derivePlan(plan), ['b'])
  assert.ok(r.drawn().includes('b') && r.row('b') === row, 'the same row')
  plan[3] = item('c', 'm', 'done')
  r.view.update(derivePlan(plan), ['c'])
  assert.ok(r.drawn().includes('b') && r.row('b') === row)
  assert.deepEqual([kept, r.view.folds], [[], {}], 'the folds are still hers')
  r.row('m').children[0]!.fire('click')
  assert.deepEqual(r.drawn(), ['m'])
  r.view.update(derivePlan(plan.map((p) => (p.id === 'c' ? item('c', 'm') : p))), ['c'])
  assert.deepEqual(r.drawn(), ['m'], 'a change does not open what she folded')
  // With nothing being written the plan folds by itself, as always.
  writing = []
  const s = mount({ writing: () => writing })
  s.view.update(derivePlan([item('m'), item('a', 'm', 'doing')]), [])
  assert.deepEqual(s.drawn(), ['m', 'a'])
  s.view.update(derivePlan([item('m'), item('a', 'm', 'done')]), ['a'])
  assert.deepEqual(s.drawn(), ['m'])
})

test('news: a row gaining news flashes once and keeps the flash when the mark is taken (seen on show); folding tells onShown', () => {
  const plan = [item('m'), item('a', 'm'), item('b', 'm')]
  let shown = 0
  const r = mount({ folds: { m: true }, onShown: () => { shown++ } })
  r.view.update(derivePlan(plan), [], false, new Set())
  assert.equal(r.row('a').classList.contains('flash'), false)
  r.view.update(derivePlan(plan), [], false, new Set(['a']))
  assert.ok(r.row('a').classList.contains('news') && r.row('a').classList.contains('flash'), 'arrives: ring and flash')
  // She has seen it (the memory moved): the ring goes, the flash stays until its animation ends.
  r.view.update(derivePlan(plan), [], false, new Set())
  assert.equal(r.row('a').classList.contains('news'), false)
  assert.ok(r.row('a').classList.contains('flash'), 'the flash is not cut short')
  r.row('a').fire('animationend', { animationName: 'pa-flash' })
  assert.equal(r.row('a').classList.contains('flash'), false)
  // Folding the milestone tells that the rows on show changed.
  r.row('m').find('pa-ti')[0]!.fire('click')
  assert.equal(shown, 1)
})

test('the state word of a task says its state as title', () => {
  const r = mount()
  r.view.update(derivePlan([item('p0', undefined, 'blocked')]), [])
  const w = r.root.find('pa-st')[0]!
  assert.equal(w.nodes[0], 'impedido')
  assert.equal(w.title, 'impedido')
})

test('news arrives while hidden and is seen on return in the same update: the row flashes once, without the ring', () => {
  const plan = [item('m'), item('a', 'm'), item('b', 'm')]
  const r = mount({ folds: { m: true } })
  r.view.update(derivePlan(plan), [], false, new Set())
  r.view.setVisible(false)
  r.view.update(derivePlan(plan), [], false, new Set(['a']))
  r.view.update(derivePlan(plan), [], false, new Set())
  r.view.setVisible(true)
  assert.ok(r.row('a').classList.contains('flash'), 'flashes on its first drawing')
  assert.equal(r.row('a').classList.contains('news'), false)
  r.row('a').fire('animationend', { animationName: 'pa-flash' })
  r.view.update(derivePlan(plan), ['a'], false, new Set())
  assert.equal(r.row('a').classList.contains('flash'), false, 'only once')
})

test('news: a ringed row that changed again flashes again; the same drawing without it does not', () => {
  const plan = [item('m'), item('a', 'm'), item('b', 'm')]
  const r = mount({ folds: { m: true } })
  const news = new Set(['a'])
  r.view.update(derivePlan(plan), [], false, news)
  assert.equal(r.row('a').classList.contains('flash'), false)
  r.view.update(derivePlan(plan), [], false, news, new Set(['a']))
  assert.ok(r.row('a').classList.contains('news') && r.row('a').classList.contains('flash'))
  r.row('a').fire('animationend', { animationName: 'pa-flash' })
  r.view.update(derivePlan(plan), ['a'], false, news, new Set())
  assert.equal(r.row('a').classList.contains('flash'), false)
})

// ---- what a task has inside ------------------------------------------------------------------

/** The blocks as the plan asks of them: `stuck` ones cannot be saved, so they do not close. */
function fakeBlocks(row: (id: string) => El) {
  const open = new Map<string, El>()
  const stuck = new Set<string>()
  const listeners = new Set<(id: string, open: boolean) => void>()
  const told = (id: string, is: boolean): void => { for (const l of [...listeners]) l(id, is) }
  const blocks = {
    show: (id: string) => { if (!open.has(id)) { const e = new El('div'); e.className = 'is-blk'; open.set(id, e); row(id).append(e); told(id, true) } return undefined },
    close: async (id: string) => { if (stuck.has(id) || !open.has(id)) return; open.get(id)!.remove(); open.delete(id); told(id, false) },
    elementOf: (id: string) => open.get(id) as never,
    get open() { return [...open.keys()] },
    onDidFold: (l: (id: string, is: boolean) => void) => { listeners.add(l); return { dispose: () => { listeners.delete(l) } } },
  }
  return { blocks, stuck, listeners }
}
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
const expanded = (r: Rig, id: string): string | null => r.row(id).getAttribute('aria-expanded')
function withBlocks(o: Parameters<typeof mount>[0] = {}) {
  let r: Rig
  const f = fakeBlocks((id) => r.row(id))
  r = mount({ blocks: f.blocks, ...o })
  return { r, ...f }
}

test('a task with a reason: closed it is one line with the whole text in the tip; its line opens it and closes it, and a link in it does not', () => {
  const linkify = (text: string): never => { const e = document.createElement('span'), a = document.createElement('a'); e.append(text, a); return e as never }
  const r = mount({ linkify })
  r.view.update(derivePlan([item('a', undefined, 'planned', { why: 'porque sim' }), item('b')]), [])
  assert.deepEqual([expanded(r, 'a'), expanded(r, 'b'), r.row('a').classList.contains('shut')], ['false', null, true])
  assert.deepEqual([r.row('a').find('pa-why').length, r.row('a').find('pa-tx')[0]!.title, r.row('a').find('pa-car').length, r.row('b').find('pa-car').length], [0, 'texto a', 1, 0])
  r.row('a').all().find((e) => e.tag === 'a')!.fire('click')
  assert.equal(expanded(r, 'a'), 'false')
  r.row('a').find('pa-g')[0]!.fire('click')
  assert.deepEqual([expanded(r, 'a'), r.row('a').find('pa-why').length, r.view.folds], ['true', 1, { a: true }])
  r.row('a').find('pa-main')[0]!.fire('click')
  assert.deepEqual([expanded(r, 'a'), r.row('a').find('pa-in').length], ['false', 0])
  r.row('b').find('pa-main')[0]!.fire('click')
  assert.deepEqual(r.view.folds, { a: false }, 'nothing inside: nothing to fold')
})

test('the arrows at the edges of the plan are left to the list around it', () => {
  const r = mount({ folds: { m: true } })
  r.view.update(derivePlan([item('m'), item('a', 'm'), item('z', undefined, 'planned', { why: 'x' })]), [])
  r.row('m').focus()
  assert.deepEqual([r.key('ArrowUp').defaultPrevented, r.key('Home').defaultPrevented, r.focused()], [false, false, 'm'])
  assert.deepEqual([r.key('ArrowDown').defaultPrevented, r.focused()], [true, 'a'])
  assert.deepEqual([r.key('End').defaultPrevented, r.key('Home').defaultPrevented, r.focused()], [false, false, 'a'], 'the ends are the page\'s')
  assert.deepEqual([r.key('ArrowDown').defaultPrevented, r.focused()], [true, 'z'])
  assert.deepEqual([r.key('ArrowDown').defaultPrevented, r.key('End').defaultPrevented, r.key('ArrowLeft').defaultPrevented], [false, false, false])
  assert.deepEqual([r.key('ArrowRight').defaultPrevented, expanded(r, 'z')], [true, 'true'])
  assert.equal(r.key('ArrowRight').defaultPrevented, false, 'open, and the last one')
  assert.deepEqual([r.key('ArrowLeft').defaultPrevented, expanded(r, 'z')], [true, 'false'])
  assert.ok(r.drawn().every((k) => 'line' in r.row(k).dataset))
})

test('a task with a block: its row opens it and closes it, and follows the sign and the menu', async () => {
  const { r, blocks } = withBlocks()
  r.view.update(derivePlan([item('a', undefined, 'planned', { block: true }), item('b', undefined, 'planned', { block: true, why: 'x' })]), [])
  r.row('a').find('pa-main')[0]!.fire('click')
  assert.deepEqual([blocks.open, expanded(r, 'a'), r.observers()], [['a'], 'true', 0])
  r.row('a').find('pa-main')[0]!.fire('click'); await settle()
  assert.deepEqual([blocks.open, expanded(r, 'a')], [[], 'false'])
  blocks.show('a')
  assert.deepEqual([expanded(r, 'a'), r.view.folds.a], ['true', true])
  await blocks.close('a')
  assert.deepEqual([expanded(r, 'a'), r.view.folds.a], ['false', false], 'nothing else inside: the row closes with it')
  r.row('b').find('pa-main')[0]!.fire('click')
  await blocks.close('b')
  assert.equal(expanded(r, 'b'), 'true', 'the reason is still there')
  r.view.update(derivePlan([item('a', undefined, 'planned', { block: true }), item('b', undefined, 'doing', { block: true, why: 'x' })]), ['b'])
  r.frame()
  assert.deepEqual(blocks.open, [], 'and the block she closed does not come back by itself')
})

test('a block that could not be saved stays open, with its row', async () => {
  const { r, blocks, stuck } = withBlocks()
  r.view.update(derivePlan([item('m'), item('a', 'm', 'planned', { block: true })]), [])
  r.view.foldAll(true)
  r.frame()
  stuck.add('a')
  r.row('a').find('pa-main')[0]!.fire('click'); await settle()
  assert.deepEqual([blocks.open, expanded(r, 'a')], [['a'], 'true'])
  r.view.foldAll(false); await settle()
  assert.deepEqual([blocks.open, r.drawn(), expanded(r, 'a')], [['a'], ['m', 'a'], 'true'])
  stuck.clear()
  r.view.foldAll(false); await settle()
  assert.deepEqual([blocks.open, r.drawn()], [[], ['m']])
})

test('everything at once: the blocks come as their rows are seen, never all together', async () => {
  const plan = Array.from({ length: 50 }, (_, i) => item(`p${i}`, undefined, 'planned', { block: true }))
  let shown = 0
  const { r, blocks, listeners } = withBlocks({ onShown: () => { shown++ } })
  r.view.update(derivePlan(plan), [])
  assert.deepEqual([r.view.hasFolds(), r.view.anyOpen(), r.observers()], [true, false, 0])
  r.view.foldAll(true)
  assert.deepEqual([r.view.anyOpen(), blocks.open.length, shown], [true, 0, 1])
  r.frame()
  const first = blocks.open.length
  assert.ok(first > 0 && first < 25, `${first} blocks of 50`)
  r.scrollTo(400)
  assert.ok(blocks.open.length > first && blocks.open.length < 50, `${blocks.open.length}`)
  r.view.foldAll(false); await settle()
  assert.deepEqual([blocks.open, r.view.anyOpen(), r.observers()], [[], false, 0])
  r.view.dispose()
  assert.equal(listeners.size, 0)
})

test('reveal opens the item it goes to', () => {
  const r = mount()
  r.view.update(derivePlan([item('m'), item('a', 'm', 'planned', { why: 'x' })]), [])
  r.view.reveal('a')
  assert.deepEqual([expanded(r, 'a'), r.view.folds], ['true', { m: true, a: true }])
})
