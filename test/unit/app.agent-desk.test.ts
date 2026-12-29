// The agent desk (#67): a queue desk marked `agent` in the layout. It opens as a popup over the desk the person is on, as a
// drawer does, has no segment, position or place in the cycle, never counts as the last desk, and reaches the daemon as a
// queue desk with `agent: true`. The set here is the real DeskSet over stand-in layers and desks (no DOM in the unit
// battery), as app.special-popup.test.ts builds it; the way there and back runs through the real toggle rules.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { DeskSet } from '../../app/renderer/desk-set.ts'
import { closeDesk, commonDesks, cycleDesk, deskAt, type DeskInfo, moveCommonDesk, neighbourDesk, setDeskAgent } from '../../app/renderer/desks.ts'
import { deskMapOf } from '../../app/renderer/door/desk-map.ts'
import { emptyLayout, type DeskLayout, type Layout } from '../../app/renderer/layout.ts'
import { ReturnPlaces, toggleStep, type Place } from '../../app/renderer/return-place-rules.ts'
import { isInFront, type PillTarget } from '../../app/renderer/system-pill-rules.ts'
import { parseDeskMap } from '../../src/daemon/door/desks.ts'

const row = (...ids: string[]): DeskInfo[] => ids.map(id => ({ id: id.replace('*', ''), name: id, color: 'blue', ...(id.endsWith('*') ? { agent: true } : {}) }))

describe('the capsule shows the common desks only', () => {
  test('segments, positions and the cycle skip the agent desks', () => {
    const desks = row('a', 'x*', 'b', 'c')
    assert.deepEqual(commonDesks(desks).map(d => d.id), ['a', 'b', 'c'])
    assert.equal(deskAt(commonDesks(desks), 2), 'b', 'Ctrl+2 is the second segment')
    assert.equal(cycleDesk(commonDesks(desks), 'a', 1), 'b', 'Ctrl+Tab never lands on an agent desk')
  })

  test('moving a desk moves it among the segments; the agent desks keep their places', () => {
    const desks = row('a', 'x*', 'b', 'c')
    assert.deepEqual(moveCommonDesk(desks, 'c', 0).map(d => d.id), ['c', 'x', 'a', 'b'])
    assert.deepEqual(moveCommonDesk(desks, 'a', 1).map(d => d.id), ['b', 'x', 'a', 'c'])
  })

  test('the mark comes and goes', () => {
    const desks = row('a', 'b')
    const marked = setDeskAgent(desks, 'b', true)
    assert.equal(marked[1]!.agent, true)
    assert.equal('agent' in setDeskAgent(marked, 'b', false)[1]!, false, 'no mark: the very same entry as a common desk')
  })

  test('closing never goes to an agent desk', () => {
    const desks = row('a', 'x*', 'b')
    assert.equal(closeDesk(desks, 'a', 'a', [])!.active, 'b', 'the next common desk, past the agent desk')
    assert.equal(neighbourDesk(desks, 'a'), 'b', "a closing desk's panes go to a common desk")
    assert.equal(neighbourDesk(desks, 'x'), 'b')
  })
})

describe('the mark in the layout and in the daemon map', () => {
  const desk = (id: string, agent = false): DeskLayout => ({ id, name: id, color: 'blue', ...(agent ? { agent: true } : {}), frames: { grid: {} as never, views: {} } })
  const layoutOf = (desks: DeskLayout[]): Layout => ({ ...emptyLayout(), desks, activeDesk: desks[0]!.id })

  test('a marked desk goes to the daemon as a queue desk with agent: true; a common one carries no flag', () => {
    const map = deskMapOf(layoutOf([desk('d1'), desk('d2', true)]), () => 'terminal')
    assert.deepEqual(map.desks.map(d => [d.id, d.kind, d.agent]), [['d1', 'queue', undefined], ['d2', 'queue', true]])
    assert.equal('agent' in map.desks[0]!, false)
  })

  test('the daemon keeps the mark of a queue desk, drops it elsewhere, and reads a map without it the same', () => {
    const map = deskMapOf(layoutOf([desk('d1'), desk('d2', true)]), () => 'terminal')
    const parsed = parseDeskMap(JSON.parse(JSON.stringify(map)))!
    assert.equal(parsed.desks[1]!.agent, true)
    assert.equal('agent' in parsed.desks[0]!, false)
    const system = parseDeskMap({ desks: [{ id: 's', name: 'S', kind: 'system', agent: true, panes: [] }], drawer: [] })!
    assert.equal('agent' in system.desks[0]!, false, 'only a queue desk is an agent desk')
    const old = parseDeskMap({ desks: [{ id: 'd1', name: 'd1', kind: 'queue', panes: [] }], drawer: [] })!
    assert.deepEqual(old.desks[0], { id: 'd1', name: 'd1', kind: 'queue', panes: [] })
  })
})

/** A desk layer as the set writes it: only its classes and attributes. */
class Layer {
  readonly classes = new Set<string>()
  readonly attrs = new Map<string, string>()
  readonly classList = {
    toggle: (c: string, on: boolean): boolean => { if (on) this.classes.add(c); else this.classes.delete(c); return on },
    contains: (c: string): boolean => this.classes.has(c),
  }

  toggleAttribute(name: string, on: boolean): boolean { if (on) this.attrs.set(name, ''); else this.attrs.delete(name); return on }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null }
  setAttribute(name: string, value: string): void { this.attrs.set(name, value) }
  remove(): void {}
}

class FakeDesk {
  loads = 0
  readonly panels: { id: string }[]
  meta: unknown
  constructor(panes: string[]) { this.panels = panes.map(id => ({ id })) }
  get activePanel(): { id: string } | undefined { return this.panels[0] }
  fromJSON(): void { this.loads++ }
  fromEmpty(): void { this.loads++ }
  dispose(): void {}
  toJSON(): unknown { return { frames: { grid: {}, views: {} }, activeFrame: 'frame-1' } }
}

interface Head { back: { textContent: string; title: string }; name: { textContent: string }; close: { setKey(k: string): void } }

/** The window: two common desks, the agent desks of `agents`; one pane each; a popup's header for the agent desks. */
function windowSet(agents: string[] = ['agent-1', 'agent-2']) {
  const desks: DeskInfo[] = [{ id: 'desk-1', name: 'Mesa 1', color: 'blue' }, { id: 'desk-2', name: 'Tether', color: 'green' }, ...agents.map(id => ({ id, name: `Mesa de ${id}`, color: 'blue' as const, agent: true }))]
  const layers = new Map<string, Layer>()
  const heads = new Map<string, Head>()
  const mounted = new Map<string, { desk: FakeDesk; layer: Layer; head?: Head }>()
  const mountOne = (info: DeskInfo): { desk: FakeDesk; layer: Layer; head?: Head } => {
    const layer = new Layer()
    const head: Head | undefined = info.agent ? { back: { textContent: '', title: '' }, name: { textContent: '' }, close: { setKey: () => {} } } : undefined
    layers.set(info.id, layer)
    if (head) heads.set(info.id, head)
    const m = { desk: new FakeDesk([`p-${info.id}`]), layer, ...(head ? { head } : {}) }
    mounted.set(info.id, m)
    return m
  }
  for (const d of desks) mountOne(d)
  const changes = { count: 0 }
  const set = Object.assign(Object.create(DeskSet.prototype) as object, { waiting: new Map(),
    host: { popupKey: () => '', onDesksChange: () => { changes.count++ }, onSwitch: () => {} },
    mounted, drawerIds: new Set<string>(), seq: 2, saved: {}, pendingActive: undefined, under: undefined, lastAgent: undefined,
    row: desks, activeId: 'desk-1', mru: ['desk-1'], system: new Map(),
    // No DOM here: the layer's reshape and the mount are the DOM's part.
    reshape: () => {},
    mount: (info: DeskInfo) => mountOne(info),
  }) as unknown as DeskSet
  ;(set as unknown as { paint(): void }).paint()
  return { set, layers, heads, mounted, changes }
}

/** main.ts toggleTarget over the set: the agent desks are desk targets with no main pane, as the drawers. */
function toggler(w: ReturnType<typeof windowSet>) {
  const places = new ReturnPlaces()
  const targets = (): PillTarget[] => w.set.agentDesks.map((d): PillTarget => ({ kind: 'desk', id: d.id }))
  const pane = (desk: string): string => `p-${desk}`
  const now = (): Place => { const desk = w.set.activeDeskId; return { desk, index: w.set.commonDesks.findIndex(d => d.id === desk), pane: pane(desk), deskPane: pane(desk) } }
  const switchTo = (id: string): void => { w.set.switchTo(id); places.note(now(), targets(), 4) }
  const toggle = (id: string): void => {
    const all = targets()
    const target = all.find(t => t.id === id)!
    const step = toggleStep(places, target, all, {
      now: now(), limit: 4,
      inFront: isInFront(target, all, { desk: w.set.activeDeskId, deskPane: pane(w.set.activeDeskId), focused: pane(w.set.activeDeskId) }),
      world: { queue: w.set.commonDesks, system: [], returnDesk: w.set.returnDeskId, panes: d => [pane(d)], active: d => pane(d), inPad: () => false },
    })
    if (step.act === 'go') switchTo(id)
    else if (step.act === 'back') switchTo(step.to.desk)
  }
  return { switchTo, toggle }
}

describe('the default desk in layout.json', () => {
  test('saved with its desk, at most one, never an agent desk or a system one; an agent mark takes it away', () => {
    const w = windowSet()
    w.set.setDefault('agent-1', true)
    w.set.setDefault('desk-2', true)
    assert.deepEqual(w.set.toJSON().desks.filter(d => d.default).map(d => d.id), ['desk-2'])
    w.set.setAgent('desk-2', true)
    assert.deepEqual(w.set.toJSON().desks.filter(d => d.default), [])
  })

  test('restored through the load: the first common desk that says so', () => {
    const w = windowSet([])
    const desk = (id: string, extra: object): DeskLayout => ({ id, name: id, color: 'blue', frames: { grid: {}, views: {} }, ...extra }) as DeskLayout
    Object.assign(w.set as object, { disposeAll: () => { (w.set as unknown as { row: DeskInfo[] }).row = [] } })
    w.set.load({ desks: [desk('desk-1', { agent: true, default: true }), desk('desk-2', { default: true }), desk('desk-3', { default: true })], activeDesk: 'desk-2' })
    assert.deepEqual(w.set.toJSON().desks.filter(d => d.default).map(d => d.id), ['desk-2'])
  })
})

describe('an agent desk opens as a popup', () => {
  test('over the desk the person is on, which stays the saved active desk and the way back', () => {
    const w = windowSet()
    w.set.switchTo('desk-2')
    w.set.switchTo('agent-1')
    assert.ok(w.set.isPopup('agent-1') && !w.set.isPopup('desk-2'))
    assert.equal(w.set.underDeskId, 'desk-2')
    assert.equal(w.set.openAgentDeskId, 'agent-1')
    assert.equal(w.set.returnDeskId, 'desk-2', 'an agent desk is never the way back')
    assert.ok(w.layers.get('desk-2')!.classes.has('under') && !w.layers.get('desk-2')!.classes.has('inactive'), 'the desk below stays on screen')
    const saved = w.set.toJSON()
    assert.equal(saved.activeDesk, 'desk-2', 'the file opens on the desk below')
    assert.equal(saved.desks.find(d => d.id === 'agent-1')!.agent, true, 'the mark is saved')
    assert.equal('agent' in saved.desks.find(d => d.id === 'desk-2')!, false)
  })

  test('the header says "Mesa de <agent>" and the way back', () => {
    const w = windowSet()
    w.set.switchTo('desk-2')
    w.set.switchTo('agent-1')
    const head = w.heads.get('agent-1')!
    assert.equal(head.name.textContent, 'Mesa de agent-1')
    assert.equal(head.back.textContent, '‹ Tether')
  })

  test('the same gesture closes it and goes back; one agent desk to another keeps the desk below', () => {
    const w = windowSet()
    const t = toggler(w)
    t.switchTo('desk-2')
    t.toggle('agent-1')
    assert.equal(w.set.activeDeskId, 'agent-1')
    t.toggle('agent-2')
    assert.equal(w.set.activeDeskId, 'agent-2')
    assert.equal(w.set.underDeskId, 'desk-2', 'the desk below stays the same')
    assert.equal(w.set.lastAgentDeskId, 'agent-2')
    t.toggle('agent-2')
    assert.equal(w.set.activeDeskId, 'desk-2', 'back where the person was, not on the other agent desk')
    assert.equal(w.set.openAgentDeskId, undefined)
    assert.equal(w.set.lastAgentDeskId, 'agent-2', 'the last one used is remembered')
  })
})

describe('the invariants', () => {
  test('the last common desk never closes; an agent desk does not count and always may', () => {
    const w = windowSet()
    assert.ok(w.set.remove('desk-2'))
    assert.equal(w.set.remove('desk-1'), false, 'the last common desk stays, with agent desks around')
    assert.ok(w.set.remove('agent-1'))
  })

  test('closing the open agent desk goes back to a common desk', () => {
    const w = windowSet()
    w.set.switchTo('desk-2')
    w.set.switchTo('agent-1')
    assert.ok(w.set.remove('agent-1'))
    assert.equal(w.set.activeDeskId, 'desk-2')
  })

  test('closing another desk while an agent desk is open leaves it open', () => {
    const w = windowSet()
    w.set.switchTo('desk-2')
    w.set.switchTo('agent-1')
    assert.ok(w.set.remove('desk-1'))
    assert.equal(w.set.activeDeskId, 'agent-1')
  })

  test('marking the last awake common desk is refused; the mark comes off without closing anything', () => {
    const w = windowSet()
    w.set.setAsleep('desk-2', true)
    assert.equal(w.set.setAgent('desk-1', true), false, 'it would leave no awake common desk')
    assert.ok(w.set.setAgent('agent-1', false))
    assert.ok(!w.set.isAgent('agent-1') && !w.set.isPopup('agent-1'))
    assert.ok(w.mounted.has('agent-1'), 'still mounted, its panes in it')
    assert.deepEqual(w.set.commonDesks.map(d => d.id), ['desk-1', 'desk-2', 'agent-1'])
  })

  test('taking the mark off the open agent desk leaves the person on it, as a common desk', () => {
    const w = windowSet()
    w.set.switchTo('desk-2')
    w.set.switchTo('agent-1')
    assert.ok(w.set.setAgent('agent-1', false))
    assert.equal(w.set.activeDeskId, 'agent-1')
    assert.equal(w.set.underDeskId, undefined)
    assert.equal(w.set.toJSON().activeDesk, 'agent-1')
    assert.equal(w.set.returnDeskId, 'agent-1')
  })

  test('an agent desk sleeps as any queue desk', () => {
    const w = windowSet()
    w.set.setAsleep('agent-1', true)
    assert.equal(w.set.desks.find(d => d.id === 'agent-1')!.asleep, true)
  })

  test('a new agent desk is born marked, mounted as a popup and not in front', () => {
    const w = windowSet([])
    const id = w.set.create('after', 'desk-2', { activate: false, agent: true, name: 'Mesa de knot' })
    assert.ok(w.set.isAgent(id) && w.set.isPopup(id))
    assert.equal(w.set.activeDeskId, 'desk-1')
    assert.equal(w.set.desks.find(d => d.id === id)!.name, 'Mesa de knot')
    assert.ok(w.heads.has(id), 'mounted with the popup header')
  })
})

describe('on load', () => {
  const file = (desks: DeskLayout[], activeDesk: string): Parameters<DeskSet['load']>[0] => ({ desks, activeDesk, systemDesks: {} })
  const d = (id: string, agent = false): DeskLayout => ({ id, name: id, color: 'blue', ...(agent ? { agent: true } : {}), frames: { grid: {} as never, views: {} } })

  test('the mark comes back; a file left on an agent desk opens on the first common desk', () => {
    const w = windowSet([])
    w.set.load(file([d('desk-1'), d('desk-5', true), d('desk-2')], 'desk-5'))
    assert.ok(w.set.isAgent('desk-5'))
    assert.equal(w.set.activeDeskId, 'desk-1')
    assert.equal(w.set.returnDeskId, 'desk-1')
  })

  test('a file from before the mark reads the same', () => {
    const w = windowSet([])
    w.set.load(file([d('desk-1'), d('desk-2')], 'desk-2'))
    assert.deepEqual(w.set.agentDesks, [])
    assert.equal(w.set.activeDeskId, 'desk-2')
  })

  test('only agent desks: a fresh common desk comes first, and the app opens on it', () => {
    const w = windowSet([])
    w.set.load(file([d('desk-3', true)], 'desk-3'))
    assert.equal(w.set.commonDesks.length, 1)
    assert.equal(w.set.activeDeskId, w.set.commonDesks[0]!.id)
    assert.notEqual(w.set.activeDeskId, 'desk-3')
    assert.equal(w.set.desks[0]!.id, w.set.activeDeskId)
  })
})
