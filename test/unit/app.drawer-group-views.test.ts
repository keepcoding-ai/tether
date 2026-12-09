// The view of a group (tabs or accordion, group-views.ts) and the collapsed boards survive a restart in every place
// that is a full Desk: a queue desk, the drawer and a system desk. Each place saves through its own path (Drawer.toJSON,
// pruneDrawer, DeskSet.toJSON's systemDesks) and the drawer restores through Drawer.load. No DOM: the real methods run
// over stand-in desks whose groups are plain objects with a classList.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { Drawer } from '../../app/renderer/drawer.ts'
import { DeskSet } from '../../app/renderer/desk-set.ts'
import { GroupViews } from '../../app/renderer/group-views.ts'
import { readGroupViews } from '../../app/renderer/group-view-rules.ts'
import { emptyDesk, emptyDrawer, pruneDrawer, pruneLayoutV2, readSystemDesks, type DeskLayout, type DrawerLayout, type Layout } from '../../app/renderer/layout.ts'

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

/** A Drawer over a stand-in desk; `load` mounts a fresh stand-in, as the real one mounts a fresh Desk. */
interface DrawerLike extends Pick<Drawer, 'toJSON' | 'load'> { current: ReturnType<typeof fakeDesk>; mountDesk(): void }
function drawerWith(desk: ReturnType<typeof fakeDesk>): DrawerLike {
  const d = Object.create(Drawer.prototype) as DrawerLike
  d.current = desk
  d.mountDesk = () => { d.current = fakeDesk() }
  return d
}

/** Save → file → prune → restore, as a restart does. */
function restart(drawer: ReturnType<typeof drawerWith>): ReturnType<typeof drawerWith> {
  const file = JSON.parse(JSON.stringify(drawer.toJSON())) as DrawerLayout
  const pruned = pruneDrawer(file, new Set(['note:central-de-regencia']))
  const next = drawerWith(fakeDesk())
  next.load(pruned)
  return next
}

describe('a group in the drawer keeps its view across a restart', () => {
  test('accordion → restart → accordion', () => {
    const drawer = drawerWith(fakeDesk())
    drawer.current.groupViews.set('frame-1', '4', 'vertical')
    const after = restart(drawer)
    assert.equal(after.current.groupViews.viewOf('frame-1', '4'), 'vertical', `drawer saved ${JSON.stringify(drawer.toJSON())}`)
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
    const saved = drawer.toJSON()
    const layout = { v: 4, desks: [emptyDesk()], activeDesk: 'desk-1', drawer: saved, sidebars: { left: [], right: [], pads: {} }, systemDesks: {} } as unknown as Layout
    const { layout: out } = pruneLayoutV2(layout, new Set())
    assert.deepEqual(out.drawer?.groupViews, { 'frame-1/4': 'horizontal' })
  })
})

describe('a group in a system desk keeps its view in the saved file', () => {
  test('DeskSet.toJSON writes groupViews and collapsed of a system desk', () => {
    const desk = fakeDesk()
    desk.groupViews.set('frame-1', '4', 'vertical')
    const set = Object.assign(Object.create(DeskSet.prototype) as object, {
      row: [], activeId: 'sys', seq: 1,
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
