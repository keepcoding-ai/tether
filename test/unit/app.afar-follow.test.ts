// A screen afar follows the PC's desks (app/renderer/afar-follow.ts, afar-arrange.ts): each new map is compared with what is drawn
// and only the difference is acted on. The desks here are made up: they keep dockview's order of things (a group closes with its
// last pane, a new or gone part shares the split out equally, what is added or moved may take the front) and log every touch.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddPanelOptions } from 'dockview-core'
import { AfarScreen, afarPaneLayout, type AfarPanes } from '../../app/renderer/afar.ts'
import { arrangeDesk, rememberDesk, type ArrangeDesk, type DeskMemory } from '../../app/renderer/afar-arrange.ts'
import { applyFollow, drawnOf, followPlan, keptShares, nearestDesk, nearestPane, staying, type FollowPlan } from '../../app/renderer/afar-follow.ts'
import { CORE_PANE_LAYOUTS } from '../../app/renderer/core-pane-layouts.ts'
import type { DeskInfo } from '../../app/renderer/desks.ts'
import { PaneRegistry, type PaneLayout } from '../../app/renderer/pane-registry.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import type { DeskMap, DeskMapDesk, DeskMapPane, Reply } from '../../src/daemon/protocol.ts'

const types = new PaneRegistry<PaneLayout>()
for (const t of [...CORE_PANE_LAYOUTS, afarPaneLayout, ...manifests.flatMap(m => m.contributes?.paneTypes ?? [])]) types.register({ hasSlot: false, ...t } as PaneLayout)
const gone = new Set<string>()
const panes: AfarPanes = { type: id => types.get(id), hasSlot: id => !gone.has(id) }

// ---------- a made-up window ----------

interface Pane { id: string; title: string; draft?: string }
interface Group { id: string; panels: FakePanel[]; activePanel: FakePanel | undefined; size: number; api: object }
interface FakePanel { id: string; pane: Pane; group: Group; api: { setActive(): void; moveTo(to: { group: Group; index: number }): void } }

class FakeDock {
  groups: Group[] = []
  activeGroup: Group | undefined
  orientation = 'HORIZONTAL'
  readonly frame: string
  readonly log: string[]
  constructor(frame: string, log: string[]) { this.frame = frame; this.log = log }
  get panels(): FakePanel[] { return this.groups.flatMap(g => g.panels) }
  get activePanel(): FakePanel | undefined { return this.activeGroup?.activePanel }
  getPanel(id: string): FakePanel | undefined { return this.panels.find(p => p.id === id) }
  getGroup(id: string): Group | undefined { return this.groups.find(g => g.id === id) }
  private even(): void { for (const g of this.groups) g.size = 1200 / this.groups.length }
  private front(p: FakePanel): void { p.group.activePanel = p; this.activeGroup = p.group }
  private leave(p: FakePanel): void {
    const g = p.group
    g.panels = g.panels.filter(x => x !== p)
    if (g.activePanel === p) { g.activePanel = g.panels[0]; if (g.panels[0]) this.activeGroup = g }
    if (g.panels.length === 0) { this.groups = this.groups.filter(x => x !== g); this.even(); if (this.activeGroup === g) this.activeGroup = this.groups[0] }
  }
  addGroup(o: { id: string; direction: string; referenceGroup?: string }): Group {
    this.log.push(`group ${o.id}`)
    const group: Group = { id: o.id, panels: [], activePanel: undefined, size: 0, api: {
      setSize: (s: { width?: number; height?: number }) => {
        const size = s.width ?? s.height!
        const last = this.groups.at(-1)!
        if (last !== group) { last.size -= size - group.size; group.size = size }
      },
      moveTo: (to: { group: Group; position: string }) => {
        this.log.push(`move group ${o.id}`)
        this.groups = this.groups.filter(g => g !== group)
        this.groups.splice(this.groups.indexOf(to.group) + (to.position === 'right' || to.position === 'bottom' ? 1 : 0), 0, group)
        this.even()
      },
    } }
    if (o.direction === 'below' && this.groups.length === 1) this.orientation = 'VERTICAL'
    const at = o.referenceGroup === undefined ? this.groups.length : this.groups.findIndex(g => g.id === o.referenceGroup) + (o.direction === 'right' || o.direction === 'below' ? 1 : 0)
    this.groups.splice(at, 0, group)
    this.even()
    return group
  }
  addPanel(o: AddPanelOptions & { position?: { referenceGroup: string; index: number }; inactive?: boolean }): void {
    this.log.push(`build ${o.id}`)
    const group = this.getGroup(o.position!.referenceGroup)!
    const panel: FakePanel = { id: o.id, pane: { id: o.id, title: o.title ?? '' }, group, api: {
      setActive: () => { this.log.push(`front ${o.id}`); this.front(panel) },
      moveTo: to => {
        this.log.push(`move ${o.id}`)
        const target = to.group
        if (target === panel.group) target.panels = target.panels.filter(p => p !== panel)
        else this.leave(panel)
        target.panels.splice(to.index, 0, panel)
        panel.group = target
        target.activePanel ??= panel
      },
    } }
    group.panels.splice(o.position!.index, 0, panel)
    if (!o.inactive || group.panels.length === 1) group.activePanel = panel
    this.activeGroup ??= group
  }
  removePanel(id: string): void { this.log.push(`take ${id}`); this.leave(this.getPanel(id)!) }
  toJSON(): { grid: unknown } {
    return { grid: { orientation: this.orientation, root: { type: 'branch', data: this.groups.map(g => ({ type: 'leaf', data: { id: g.id }, size: g.size })) } } }
  }
}

interface FakeFrame { id: string; dock: FakeDock; size: number; api: object }

class FakeDesk {
  row: FakeFrame[] = []
  focused: string | undefined
  readonly name: string
  readonly log: string[]
  constructor(name: string, log: string[]) { this.name = name; this.log = log; this.putFrameAfter('frame-1', undefined) }
  get frames(): Map<string, FakeFrame> { return new Map(this.row.map(f => [f.id, f])) }
  get frameIds(): string[] { return this.row.map(f => f.id) }
  get activeFrame(): FakeFrame | undefined { return this.row.find(f => f.id === this.focused) ?? this.row[0] }
  gridJSON(): unknown { return { orientation: 'HORIZONTAL', root: { type: 'branch', data: this.row.map(f => ({ type: 'leaf', data: { id: f.id }, size: f.size })) } } }
  private even(): void { for (const f of this.row) f.size = 1200 / this.row.length }
  putFrameAfter(id: string, after: string | undefined): void {
    let frame = this.frames.get(id)
    this.log.push(`${frame ? 'move ' : ''}frame ${this.name}/${id}`)
    if (!frame) {
      const made: FakeFrame = { id, dock: new FakeDock(id, this.log), size: 0, api: { setSize: ({ width }: { width: number }) => { this.row.at(-1)!.size -= width - made.size; made.size = width } } }
      frame = made
    }
    const others = this.row.filter(f => f !== frame)
    others.splice(after === undefined ? 0 : others.findIndex(f => f.id === after) + 1, 0, frame)
    this.row = others
    this.focused = id // the grid activates what it adds
    this.even()
  }
  dropFrame(id: string): void { this.row = this.row.filter(f => f.id !== id); this.even() }
  focusFrame(id: string): void { this.focused = id }
  get front(): string | undefined { return this.activeFrame?.dock.activePanel?.id }
  shape(): string { return this.row.map(f => `${f.id}(${f.dock.groups.map(g => `${g.id}:${g.panels.map(p => p.id).join(',')}`).join(' | ')})`).join(' ') }
}

const term = (id: string, more: Partial<DeskMapPane> = {}): DeskMapPane => ({ id, type: 'terminal', title: `Agente ${id}`, ...more })
/** A desk of the map: each frame a list of groups, each group a list of pane ids; the ids of the groups are 1, 2, … */
const desk = (id: string, frames: Record<string, string[][]>, more: Partial<DeskMapDesk> = {}): DeskMapDesk => ({
  id, name: `Mesa ${id}`, kind: 'queue', ...more, panes: Object.values(frames).flat(2).map(p => term(p)),
  frames: Object.entries(frames).map(([f, groups]) => ({ id: f, groups: groups.map((g, i) => ({ id: String(i + 1), panes: g })) })),
})
const mapOf = (...desks: DeskMapDesk[]): DeskMap => ({ desks, drawer: [] })

/** The window over the first map, and what each next one does to it. */
class Window {
  readonly log: string[] = []
  readonly told: string[] = []
  desks = new Map<string, FakeDesk>()
  row: readonly DeskInfo[] = []
  active: string
  drawn
  constructor(map: DeskMap, active: string) {
    this.active = active
    this.drawn = drawnOf({ desks: [], drawer: [] }, panes)
    this.follow(map)
    this.active = active
    this.reset()
  }
  reset(): void { this.log.length = 0; this.told.length = 0 }
  get front(): FakeDesk { return this.desks.get(this.active)! }
  dockOf(pane: string): FakeDock | undefined { return [...this.desks.values()].flatMap(d => d.row).find(f => f.dock.getPanel(pane))?.dock }
  pane(id: string): FakePanel { return this.dockOf(id)!.getPanel(id)! }
  look(id: string): void { for (const [name, d] of this.desks) for (const f of d.row) { const p = f.dock.getPanel(id); if (p) { this.active = name; d.focused = f.id; p.api.setActive() } } this.log.length = 0 }
  follow(map: DeskMap): FollowPlan | undefined {
    const now = drawnOf(map, panes)
    const plan = followPlan(this.drawn, now)
    this.drawn = now
    if (!plan) return undefined
    const memories = new Map<string, DeskMemory>()
    applyFollow(plan, {
      front: () => ({ desk: this.active, ...(this.desks.get(this.active)?.front ? { pane: this.front.front! } : {}) }),
      goTo: id => { this.log.push(`go ${id}`); assert.ok(this.desks.has(id)); this.active = id },
      remember: id => { memories.set(id, rememberDesk(this.desks.get(id) as unknown as ArrangeDesk)) },
      take: id => { this.dockOf(id)?.removePanel(id) },
      setRow: row => {
        this.log.push('row')
        for (const d of row) if (!this.desks.has(d.id)) this.desks.set(d.id, new FakeDesk(d.id, this.log))
        for (const id of [...this.desks.keys()]) if (!row.some(d => d.id === id)) this.desks.delete(id)
        this.row = row
      },
      arrange: (id, frames, optionsOf) => {
        const d = this.desks.get(id) as unknown as ArrangeDesk | undefined
        if (d) { this.log.push(`arrange ${id}`); arrangeDesk(d, frames, optionsOf, memories.get(id) ?? rememberDesk(d)) }
      },
      setTitle: (id, title) => { this.log.push(`title ${id}`); this.pane(id).pane.title = title },
      setNoSuspend: (id, on) => { this.log.push(`no-suspend ${id} ${on}`) },
      tell: text => { this.told.push(text) },
    })
    return plan
  }
}

// ---------- the tests ----------

describe('what did not change is not touched', () => {
  /** The size of a real house: 41 desks, 295 panes. */
  const house = (): DeskMap => {
    let n = 0
    return mapOf(...Array.from({ length: 41 }, (_, i) => desk(`d${i}`, { 'frame-1': [Array.from({ length: 4 }, () => `p${n++}`), Array.from({ length: i < 8 ? 4 : 3 }, () => `p${n++}`)] })))
  }

  test('41 desks and 295 panes: the same map again is no plan at all, and one renamed pane is one touch', () => {
    const map = house()
    assert.deepEqual([map.desks.length, map.desks.reduce((a, d) => a + d.panes.length, 0)], [41, 295])
    const w = new Window(map, 'd0')
    assert.equal(w.follow(house()), undefined)
    assert.deepEqual(w.log, [])
    const next = house()
    next.desks[20]!.panes[2]!.title = 'Outro nome'
    w.follow(next)
    assert.deepEqual(w.log, [`title ${next.desks[20]!.panes[2]!.id}`])
  })

  test('41 desks and 295 panes: a pane that is born and one that moves desk touch only themselves and their desks', () => {
    const w = new Window(house(), 'd0')
    const next = house()
    next.desks[3]!.panes.push(term('new'))
    next.desks[3]!.frames![0]!.groups[1]!.panes.push('new')
    w.follow(next)
    assert.deepEqual(w.log, ['arrange d3', 'build new'])
    w.reset()
    const moved = structuredClone(next)
    const id = moved.desks[5]!.frames![0]!.groups[0]!.panes.pop()!
    moved.desks[5]!.panes = moved.desks[5]!.panes.filter(p => p.id !== id)
    moved.desks[6]!.panes.push(term(id))
    moved.desks[6]!.frames![0]!.groups[0]!.panes.push(id)
    w.follow(moved)
    assert.deepEqual(w.log.filter(l => !l.startsWith('arrange')), [`take ${id}`, `build ${id}`])
    assert.deepEqual(w.log.filter(l => l.startsWith('arrange')).sort(), ['arrange d5', 'arrange d6'])
  })

  test('the screen reads the map and gives a plan only for a difference, and none for a map with no desk to stand on', async () => {
    let map = house()
    const screen = new AfarScreen({ store: { loadArrangement: async () => undefined, saveArrangement: async () => {} } as never, ask: async () => ({ t: 'ok', id: 0, desks: map }) as unknown as Reply, panes, wide: () => true })
    assert.equal(screen.follow(), undefined)
    await screen.read()
    assert.equal(screen.drawing, true)
    screen.desksTold(house())
    assert.equal(screen.follow(), undefined)
    screen.desksTold({ desks: [], drawer: [] })
    assert.equal(screen.follow(), undefined)
    map = { ...house(), desks: house().desks.slice(1) }
    await screen.reread()
    assert.equal(screen.follow()?.row, true)
    assert.equal(screen.follow(), undefined)
  })
})

describe('the row of desks', () => {
  const A = desk('a', { f: [['s1']] }), B = desk('b', { f: [['s2']] }), C = desk('c', { f: [['s3']] })

  test('created, renamed, recoloured and reordered: the row changes once and no pane that stayed is touched', () => {
    const w = new Window(mapOf(A, B), 'a')
    w.follow(mapOf(C, { ...B, name: 'Obra', color: 'orange' }, A))
    assert.deepEqual(w.row.map(d => [d.id, d.name, d.color]), [['c', 'Mesa c', 'blue'], ['b', 'Obra', 'orange'], ['a', 'Mesa a', 'blue']])
    assert.deepEqual(w.log.filter(l => /build|take|move s/.test(l)), ['build s3'])
    assert.deepEqual([w.active, w.told], ['a', []])
  })

  test('the desk she is on closed: she lands on the next one and is told', () => {
    const w = new Window(mapOf(A, B, C), 'b')
    w.follow(mapOf(A, C))
    assert.deepEqual([w.active, w.told], ['c', ['A mesa "Mesa b" foi fechada no computador.']])
  })

  test('it was put to sleep: the nearest awake one, and the desk stays in the row', () => {
    const w = new Window(mapOf(A, B, C), 'c')
    w.follow(mapOf(A, { ...B, asleep: true }, { ...C, asleep: true }))
    assert.deepEqual([w.active, w.told, w.row.length], ['a', ['A mesa "Mesa c" foi hibernada no computador.'], 3])
  })

  test('every desk she knew closed: she lands on a new one', () => {
    const w = new Window(mapOf(A), 'a')
    w.follow(mapOf(C))
    assert.deepEqual([w.active, w.told.length], ['c', 1])
  })

  test('another desk closing says nothing', () => {
    const w = new Window(mapOf(A, B), 'a')
    w.follow(mapOf(A))
    assert.deepEqual([w.active, w.told, w.log], ['a', [], ['take s2', 'row']])
  })

  test('the nearest desk is never an agent\'s, nor a sleeping one while another is awake', () => {
    const row = (...ids: string[]): DeskInfo[] => ids.map(x => ({ id: x[0]!, name: x, color: 'blue', ...(x.includes('z') ? { asleep: true } : {}), ...(x.includes('g') ? { agent: true } : {}) }))
    assert.equal(nearestDesk(row('a', 'b', 'c', 'd'), row('a', 'cg', 'dz'), 'b'), 'a')
    assert.equal(nearestDesk(row('a', 'b'), row('az'), 'b'), 'a')
  })
})

describe('panes, groups and frames', () => {
  test('a tab born, one closed and one out of order: the pane she is in is the same object, in front, untouched', () => {
    const w = new Window(mapOf(desk('a', { f: [['s1', 's2', 's3', 's4']] })), 'a')
    w.look('s2')
    const mine = w.pane('s2')
    mine.pane.draft = 'texto'
    w.follow(mapOf(desk('a', { f: [['s4', 's1', 's2', 's5']] })))
    assert.equal(w.front.shape(), 'f(1:s4,s1,s2,s5)')
    assert.equal(w.pane('s2'), mine)
    assert.deepEqual([w.front.front, mine.pane.draft, w.told], ['s2', 'texto', []])
    assert.deepEqual(w.log, ['take s3', 'arrange a', 'move s4', 'build s5'])
  })

  test('the pane she is in closed: the next one comes forward, and she is told', () => {
    const w = new Window(mapOf(desk('a', { f: [['s1', 's2', 's3']] })), 'a')
    w.look('s2')
    w.follow(mapOf(desk('a', { f: [['s1', 's3']] })))
    assert.deepEqual([w.front.front, w.told], ['s3', ['A guia "Agente s2" foi fechada no computador.']])
  })

  test('it went to another desk: she stays on hers and is told where it went', () => {
    const w = new Window(mapOf(desk('a', { f: [['s1', 's2']] }), desk('b', { f: [['s3']] })), 'a')
    w.look('s2')
    w.follow(mapOf(desk('a', { f: [['s1']] }), desk('b', { f: [['s3', 's2']] })))
    assert.deepEqual([w.active, w.front.front, w.told], ['a', 's1', ['A guia "Agente s2" foi para a mesa "Mesa b".']])
    assert.equal(w.desks.get('b')!.front, 's3')
  })

  test('a group splits, another joins: the panes move inside the frame and are never built again', () => {
    const w = new Window(mapOf(desk('a', { f: [['s1', 's2'], ['s3']] })), 'a')
    w.look('s1')
    w.follow(mapOf(desk('a', { f: [['s1'], ['s2', 's3']] })))
    assert.equal(w.front.shape(), 'f(1:s1 | 2:s2,s3)')
    assert.deepEqual([w.front.front, w.log], ['s1', ['arrange a', 'move s2']])
    w.reset()
    w.follow(mapOf(desk('a', { f: [['s3'], ['s1'], ['s2']] })))
    assert.equal(w.front.shape(), 'f(1:s3 | 2:s1 | 3:s2)')
    assert.deepEqual([w.front.front, w.log.filter(l => /build|take/.test(l))], ['s1', []])
  })

  test('two groups trade every pane they have', () => {
    const w = new Window(mapOf(desk('a', { f: [['s1'], ['s2']] })), 'a')
    w.follow(mapOf(desk('a', { f: [['s2'], ['s1']] })))
    assert.equal(w.front.shape(), 'f(1:s2 | 2:s1)')
  })

  test('a frame is born, one goes, one changes place', () => {
    const w = new Window(mapOf(desk('a', { f: [['s1']], g: [['s2']], h: [['s3']] })), 'a')
    w.look('s3')
    w.follow(mapOf(desk('a', { h: [['s3']], f: [['s1']], i: [['s4'], ['s5']] })))
    assert.equal(w.front.shape(), 'h(1:s3) f(1:s1) i(1:s4 | 2:s5)')
    assert.deepEqual([w.front.front, w.told], ['s3', []])
    assert.equal(w.front.row[2]!.dock.orientation, 'VERTICAL')
  })

  test('the sizes she gave stay: a part that is born takes an equal share from the others', () => {
    const w = new Window(mapOf(desk('a', { f: [['s1']], g: [['s2'], ['s3']] })), 'a')
    const [f, g] = w.front.row as [FakeFrame, FakeFrame]
    f.size = 900; g.size = 300
    g.dock.groups[0]!.size = 1000; g.dock.groups[1]!.size = 200
    w.follow(mapOf(desk('a', { f: [['s1']], g: [['s2', 's9'], ['s3']] })))
    assert.deepEqual([f.size, g.size, ...g.dock.groups.map(x => x.size)], [900, 300, 1000, 200])
    w.follow(mapOf(desk('a', { f: [['s1']], g: [['s2', 's9'], ['s3']], h: [['s4']] })))
    assert.deepEqual(w.front.row.map(x => x.size), [600, 200, 400])
  })

  test('a desk that empties keeps a frame, and takes panes again', () => {
    const w = new Window(mapOf(desk('a', { f: [['s1']] })), 'a')
    w.follow(mapOf(desk('a', {})))
    assert.deepEqual([w.front.row.length, w.told.length], [1, 1])
    w.follow(mapOf(desk('a', { k: [['s2']] })))
    assert.equal(w.front.shape(), 'k(1:s2)')
  })

  test('a terminal tetherd no longer lists becomes its stand-in where it is, and goes when the PC takes it out', () => {
    const map = mapOf(desk('a', { f: [['s1', 's2']] }))
    const w = new Window(map, 'a')
    gone.add('s1')
    try {
      w.follow(map)
      assert.equal(w.front.shape(), 'f(1:s1,s2)')
      assert.deepEqual([w.log.filter(l => l.includes('s1')), w.front.front, w.told], [['take s1', 'build s1', 'front s1'], 's1', []])
    } finally { gone.clear() }
  })

  test('the mark "Não suspender" follows', () => {
    const map = mapOf(desk('a', { f: [['s1']] }))
    const w = new Window(map, 'a')
    const next = structuredClone(map)
    next.desks[0]!.panes[0]!.noSuspend = true
    w.follow(next)
    assert.deepEqual(w.log, ['no-suspend s1 true'])
  })
})

test('the small rules: what stays in a new order, the neighbour of a pane, the shares of a split', () => {
  assert.deepEqual([...staying(['a', 'b', 'c', 'd'], ['d', 'a', 'x', 'c', 'b'])].length, 2)
  assert.deepEqual([...staying(['a', 'b', 'c'], ['c', 'a', 'b'])].sort(), ['a', 'b'])
  assert.deepEqual([nearestPane(['a', 'b', 'c'], 'b', ['a', 'c']), nearestPane(['a', 'b'], 'b', ['x', 'a']), nearestPane(['a'], 'a', ['x']), nearestPane(['a'], 'a', [])], ['c', 'a', 'x', undefined])
  assert.deepEqual(keptShares(['a', 'b'], new Map([['a', 300], ['b', 100], ['c', 400]])), [0.75, 0.25])
  assert.deepEqual(keptShares(['a', 'b'], new Map()), [0.5, 0.5])
})
