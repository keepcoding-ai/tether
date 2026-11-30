// Where a target's toggle goes back to (app/renderer/return-place-rules.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveReturn, ReturnPlaces, type Destination, type Place, type PlaceWorld } from '../../app/renderer/return-place-rules.ts'
import type { PillTarget } from '../../app/renderer/system-pill-rules.ts'

const browser: PillTarget = { kind: 'desk', id: 'browser' }
const regency: PillTarget = { kind: 'desk', id: 'regency', pane: 'R' }
const bench: PillTarget = { kind: 'pane', id: 'bench', pane: 'W', command: 'x.open', title: 'W', icon: 'x' }
const targets = [browser, regency, bench]

interface Setup {
  places: ReturnPlaces
  go(desk: string, pane?: string, extra?: Partial<Place>): void
  back(t: PillTarget): Destination | undefined
}

/** Desks as lists of panes, the active one first. */
function setup(over: Record<string, string[]> = {}, opts: { asleep?: string[]; queue?: string[]; returnDesk?: string; drawer?: string[]; pads?: string[] } = {}): Setup {
  const panes: Record<string, string[] | undefined> = { d1: ['a'], d2: ['b', 'b2'], d3: ['c'], browser: ['web'], regency: ['R', 'W', 'E'], ...over }
  const queue = opts.queue ?? ['d1', 'd2', 'd3']
  const world: PlaceWorld = {
    queue: queue.map(id => ({ id, asleep: opts.asleep?.includes(id) })), system: ['browser', 'regency'], returnDesk: opts.returnDesk ?? 'd1',
    panes: d => panes[d] ?? [], active: d => panes[d]?.[0],
    inDrawer: p => opts.drawer?.includes(p) ?? false, inPad: p => opts.pads?.includes(p) ?? false,
  }
  const places = new ReturnPlaces()
  return {
    places,
    go: (desk, pane, extra = {}) => {
      places.note({ desk, index: ['d1', 'd2', 'd3'].indexOf(desk), ...(pane ? { pane, deskPane: pane } : {}), ...extra }, targets, 5)
    },
    back: t => resolveReturn(places.latest(t), t, targets, world),
  }
}
const at = (desk: string, pane: string): Destination => ({ desk, in: 'desk', pane, deskPane: pane })

test('there and back: the desk and the pane', () => {
  const s = setup()
  s.go('d2', 'b2'); s.go('regency', 'R')
  assert.deepEqual(s.back(regency), at('d2', 'b2'))
  s.go('d3', 'c'); s.go('browser', 'web')
  assert.deepEqual(s.back(browser), at('d3', 'c'))
})

test('chained targets go back to the last real place; the browser is one', () => {
  const s = setup()
  s.go('d2', 'b'); s.go('regency', 'W'); s.go('regency', 'R')
  assert.deepEqual(s.back(regency), at('d2', 'b'))
  s.go('browser', 'web'); s.go('regency', 'W')
  assert.deepEqual(s.back(bench), at('browser', 'web'))
  s.go('browser', 'web')
  assert.deepEqual(s.back(browser), at('d2', 'b'))
  s.go('regency', 'E'); s.go('regency', 'W')
  assert.deepEqual(s.back(bench), at('regency', 'E'), 'another tab of the Regency desk is a place')
})

test('a pane that is gone: the desk as it is, unless a target would show', () => {
  const s = setup()
  s.go('d2', 'gone')
  assert.deepEqual(s.back(regency), at('d2', 'b'))
  const e = setup({ regency: ['R', 'W'] }, { returnDesk: 'd3' })
  e.go('d1', 'a'); e.go('regency', 'E')
  assert.deepEqual(e.back(regency), at('d3', 'c'))
})

test('a desk closed or asleep: the nearest awake one, the left on a tie, and nobody is woken', () => {
  const asleep = setup({}, { asleep: ['d2'] })
  asleep.go('d2', 'b')
  assert.deepEqual(asleep.back(regency), at('d1', 'a'))
  const two = setup({}, { asleep: ['d1', 'd2'] })
  two.go('d1', 'a')
  assert.deepEqual(two.back(regency), at('d3', 'c'))
  const closed = setup({}, { queue: ['d1', 'd3'] })
  closed.go('d2', 'b')
  assert.deepEqual(closed.back(regency), at('d3', 'c'), 'the one now in its position')
  const none = setup({}, { asleep: ['d1', 'd2', 'd3'] })
  none.go('d1', 'a')
  assert.equal(none.back(regency), undefined)
})

test('no history: the nearest awake desk to the last queue desk', () => {
  assert.deepEqual(setup({}, { returnDesk: 'd3' }).back(regency), at('d3', 'c'))
  assert.deepEqual(setup({}, { returnDesk: 'd3', asleep: ['d3'] }).back(browser), at('d2', 'b'))
  assert.deepEqual(setup({ d1: [] }).back(regency), { desk: 'd1', in: 'desk' }, 'an empty desk will do')
})

test('the Workbench loose on a queue desk: back to the pane beside it, else another desk, else stay', () => {
  const s = setup({ d2: ['W', 'b'] }, { returnDesk: 'd2' })
  assert.deepEqual(s.back(bench), at('d2', 'b'))
  s.go('d2', 'b'); s.go('d2', 'W')
  assert.deepEqual(s.back(bench), at('d2', 'b'))
  assert.deepEqual(setup({ d2: ['W'] }, { returnDesk: 'd2' }).back(bench), at('d1', 'a'))
  assert.equal(setup({ d1: ['W'] }, { queue: ['d1'] }).back(bench), undefined)
})

test('the drawer reopens on its pane; without it only the desk comes back', () => {
  const s = setup({}, { drawer: ['sh'] })
  s.go('d2', 'sh', { deskPane: 'b2', drawer: true }); s.go('regency', 'W')
  assert.deepEqual(s.back(bench), { desk: 'd2', in: 'drawer', pane: 'sh', deskPane: 'b2' })
  const gone = setup()
  gone.go('d2', 'sh', { deskPane: 'b2', drawer: true })
  assert.deepEqual(gone.back(bench), at('d2', 'b2'))
  const empty = setup()
  empty.go('d2', undefined, { deskPane: 'b', drawer: true })
  assert.deepEqual(empty.back(bench), at('d2', 'b'))
})

test('a drawer the person closed over a target is forgotten', () => {
  const s = setup({}, { drawer: ['sh'] })
  s.go('d2', 'b'); s.go('regency', 'R'); s.go('regency', 'sh', { deskPane: 'R', drawer: true })
  assert.equal(s.back(regency)?.in, 'drawer')
  s.places.forgetDrawer('regency'); s.go('regency', 'R')
  assert.deepEqual(s.back(regency), at('d2', 'b'))
})

test('a pad\'s pane takes the focus back over the desk\'s own pane', () => {
  const s = setup({ d2: ['W', 'b', 'b2'] }, { pads: ['p'] })
  s.go('d2', 'p', { deskPane: 'b2' }); s.go('d2', 'W')
  assert.deepEqual(s.back(bench), { desk: 'd2', in: 'pad', pane: 'p', deskPane: 'b2' })
  const gone = setup()
  gone.go('d2', 'p', { deskPane: 'b2' })
  assert.deepEqual(gone.back(bench), at('d2', 'b2'))
  const over = setup({}, { pads: ['p'] })
  over.go('d2', 'b'); over.go('regency', 'p', { deskPane: 'R' })
  assert.deepEqual(over.back(regency), at('d2', 'b'), 'over a target it is not a place')
})

test('what shows while a target opens is not a place, until something moves', () => {
  const s = setup()
  s.go('d2', 'b')
  s.places.hold({ desk: 'regency', pane: 'E', deskPane: 'E', index: -1 })
  s.go('regency', 'E'); s.go('regency', 'E')
  assert.deepEqual(s.back(bench), at('d2', 'b'))
  s.go('regency', 'W'); s.go('regency', 'E')
  assert.deepEqual(s.back(bench), at('regency', 'E'))
})

test('an empty desk whose owner makes a main pane is not a place', () => {
  const s = setup()
  s.go('d2', 'b'); s.go('regency')
  assert.deepEqual(s.back(regency), at('d2', 'b'))
})

test('the history is bounded by the desks', () => {
  const places = new ReturnPlaces()
  for (let i = 0; i < 9; i++) places.note({ desk: `x${i}`, pane: 'p', deskPane: 'p', index: i }, targets, 2)
  assert.equal((places as unknown as { places: Place[] }).places.length, 3)
})
