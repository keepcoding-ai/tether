// The view of a group (tabs or accordion, group-views.ts) and the collapsed boards survive a restart in every place
// that is a full Desk: a queue desk, the drawer and a system desk. The drawer is a desk of the DeskSet: it saves through
// DeskSet.toJSON's drawers and the file's `drawer` field (withDrawerDesks, pruneLayoutV2) and restores as the set mounts it
// (mountSystem over drawerDesksOf). No DOM: the real methods run over stand-in desks whose groups are plain objects with a classList.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { DeskSet } from '../../app/renderer/desk-set.ts'
import { GroupViews } from '../../app/renderer/group-views.ts'
import { readGroupViews } from '../../app/renderer/group-view-rules.ts'
import { drawerDesksOf, emptyDesk, emptyDrawer, migrateLayout, pruneLayoutV2, readSystemDesks, withDrawerDesks, type DeskLayout, type Layout } from '../../app/renderer/layout.ts'

/** A group element's classList, enough for GroupViews.paint. */
function fakeGroup(id: string): { id: string; element: { classList: { contains(c: string): boolean; toggle(c: string, on: boolean): void } } } {
  const set = new Set<string>()
  return { id, element: { classList: { contains: c => set.has(c), toggle: (c, on) => { if (on) set.add(c); else set.delete(c) } } } }
}

/** A desk stand-in: one frame `frame-1` with group `4` (the drawer's "4 painéis" group), and real GroupViews. */
function fakeDesk(): { groupViews: GroupViews; toJSON(): DeskLayout; fromJSON(d: DeskLayout): void; dispose(): void; loaded?: DeskLayout } {
  const frames = [{ id: 'frame-1', dock: { groups: [fakeGroup('4')] } }]
  const groupViews = new GroupViews({ frames: () => frames, changed: () => {} })
  const base = emptyDrawer()
  const desk = {
    groupViews,
    loaded: undefined as DeskLayout | undefined,
    toJSON(): DeskLayout {
      const gv = groupViews.saved()
      return { id: 'drawer', name: 'Gaveta', color: 'blue', frames: base.frames, activeFrame: 'frame-1', collapsed: ['frame-1/4'], ...(gv ? { groupViews: gv } : {}) }
    },
    fromJSON(d: DeskLayout): void { desk.loaded = d; groupViews.restore(readGroupViews(d.groupViews)) },
    dispose(): void {},
  }
  return desk
}

/** A DeskSet holding the drawer over a stand-in desk; mounting (a restart) puts a fresh stand-in there, as the real set mounts a fresh Desk. */
interface DrawerLike { current: ReturnType<typeof fakeDesk>; set: Pick<DeskSet, 'toJSON'> }
function drawerWith(desk: ReturnType<typeof fakeDesk>, saved: Record<string, unknown> = {}): DrawerLike {
  const info = { id: 'drawer', name: 'Gaveta', color: 'blue' }
  const mounted = new Map([['drawer', { desk }]])
  const set = Object.assign(Object.create(DeskSet.prototype) as object, { waiting: new Map(),
    row: [{ id: 'desk-1', name: 'Mesa 1', color: 'blue' }], activeId: 'desk-1', seq: 1, mru: ['desk-1'],
    system: new Map([['drawer', info]]), drawerIds: new Set(['drawer']), mounted, saved,
    paint: () => {},
    mount: () => { const m = { desk: fakeDesk() }; mounted.set('drawer', m); return m },
  }) as unknown as Pick<DeskSet, 'toJSON'> & { mountSystem(i: typeof info): void }
  const out: DrawerLike = { get current() { return mounted.get('drawer')!.desk }, set }
  if (Object.keys(saved).length) set.mountSystem(info)
  return out
}

/** The whole file of a window whose drawer is this one (layoutJSON's path: DeskSet.toJSON, then the file's own field). */
function fileOf(drawer: DrawerLike): Layout {
  const live = drawer.set.toJSON()
  return withDrawerDesks({ v: 4, desks: [emptyDesk()], activeDesk: live.activeDesk, drawer: null, sidebars: { left: [], right: [], pads: {} }, systemDesks: {} } as unknown as Layout, live.drawers)
}

/** Save → file → read → prune → mount, as a restart does. */
function restart(drawer: DrawerLike): DrawerLike {
  const read = migrateLayout(JSON.parse(JSON.stringify(fileOf(drawer))))!.layout
  const { layout } = pruneLayoutV2(read, new Set(['note:central-de-regencia']))
  return drawerWith(fakeDesk(), drawerDesksOf(layout))
}

describe('a group in the drawer keeps its view across a restart', () => {
  test('accordion → restart → accordion', () => {
    const drawer = drawerWith(fakeDesk())
    drawer.current.groupViews.set('frame-1', '4', 'vertical')
    const after = restart(drawer)
    assert.equal(after.current.groupViews.viewOf('frame-1', '4'), 'vertical', `drawer saved ${JSON.stringify(fileOf(drawer).drawer)}`)
  })

  test('accordion → tabs → restart → tabs', () => {
    const drawer = drawerWith(fakeDesk())
    drawer.current.groupViews.set('frame-1', '4', 'vertical')
    restart(drawer)
    drawer.current.groupViews.set('frame-1', '4', 'tabs')
    const after = restart(drawer)
    assert.equal(after.current.groupViews.viewOf('frame-1', '4'), 'tabs')
  })

  test('a desk with the same key (`frame-1/4`) in accordion does not reach the drawer\'s group', () => {
    const llm = fakeDesk()
    llm.groupViews.set('frame-1', '4', 'vertical')
    const drawer = drawerWith(fakeDesk())
    drawer.current.groupViews.set('frame-1', '4', 'vertical')
    drawer.current.groupViews.set('frame-1', '4', 'tabs')
    const after = restart(drawer)
    assert.equal(after.current.groupViews.viewOf('frame-1', '4'), 'tabs')
    assert.equal(llm.groupViews.viewOf('frame-1', '4'), 'vertical')
  })

  test('the collapsed boards travel with it', () => {
    const drawer = drawerWith(fakeDesk())
    const after = restart(drawer)
    assert.deepEqual(after.current.loaded?.collapsed, ['frame-1/4'])
  })

  test('the whole-file prune keeps the drawer\'s views', () => {
    const drawer = drawerWith(fakeDesk())
    drawer.current.groupViews.set('frame-1', '4', 'horizontal')
    const { layout: out } = pruneLayoutV2(fileOf(drawer), new Set())
    assert.deepEqual(out.drawer?.groupViews, { 'frame-1/4': 'horizontal' })
  })
})

describe('a group in a system desk keeps its view in the saved file', () => {
  test('DeskSet.toJSON writes groupViews and collapsed of a system desk', () => {
    const desk = fakeDesk()
    desk.groupViews.set('frame-1', '4', 'vertical')
    const set = Object.assign(Object.create(DeskSet.prototype) as object, { waiting: new Map(),
      row: [], activeId: 'sys', seq: 1, drawerIds: new Set(),
      system: new Map([['sys', { id: 'sys', name: 'Sistema' }]]),
      mounted: new Map([['sys', { desk }]]),
    }) as unknown as Pick<DeskSet, 'toJSON'>
    const out = set.toJSON().systemDesks['sys']
    assert.deepEqual(out?.groupViews, { 'frame-1/4': 'vertical' })
    assert.deepEqual(out?.collapsed, ['frame-1/4'])
    const read = readSystemDesks(JSON.parse(JSON.stringify({ sys: out })))['sys']
    assert.deepEqual(read?.groupViews, { 'frame-1/4': 'vertical' }, 'reading the file keeps it')
    assert.deepEqual(read?.collapsed, ['frame-1/4'])
  })
})
