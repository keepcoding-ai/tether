// The drawer is a desk (variant D of the study "Pranchetas na mesa gaveta"): the ⚡, Ctrl+` and Ctrl+Shift+G take the window
// to the drawer desk and the same gesture brings it back to the desk the person was on; the Browser's pill is the same toggle.
// The window here is a stand-in driven through the real rules main.ts runs (return-place-rules.ts toggleStep, system-pill-rules.ts
// isInFront/pillClick, the command table and the chords); the layout and the pads go through layout.ts, desk-set.ts,
// pad-link-rules.ts and sidebar-rules.ts as the window does.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { appCommands, type CommandHost } from '../../app/renderer/app-commands.ts'
import { CommandRegistry, type CommandContext } from '../../app/renderer/commands.ts'
import { DeskSet } from '../../app/renderer/desk-set.ts'
import {
  allPanelIds, DRAWER_DESK_ID, drawerDesksOf, emptyDesk, isDrawerDeskId, migrateLayout, pruneLayoutV2, withDrawerDesks,
  type DeskLayout, type DrawerLayout, type Layout,
} from '../../app/renderer/layout.ts'
import { planPadLink } from '../../app/renderer/pad-link-rules.ts'
import { ReturnPlaces, toggleStep, type Place, type PlaceWorld } from '../../app/renderer/return-place-rules.ts'
import { shortcutOf } from '../../app/renderer/shortcuts.ts'
import { emptySideBars, hasOwnArrangement, loadArrangements, setOwnArrangement, setPadWidth, showDeskArrangement, togglePad, type PadDescriptor } from '../../app/renderer/sidebar-rules.ts'
import { isInFront, pillClick, type PillTarget } from '../../app/renderer/system-pill-rules.ts'

const DRAWER: PillTarget = { kind: 'desk', id: DRAWER_DESK_ID }
const BROWSER: PillTarget = { kind: 'desk', id: 'browser.desk' }

/**
 * A window: two queue desks and the two desks outside the queue, one pane each. `toggle` is main.ts toggleTarget; `switchTo`
 * is a click on a desk (DeskSet.switchTo), after which the window notes where the person is (onSwitch → schedulePlaceNote).
 */
class Window {
  active = 'd1'
  readonly places = new ReturnPlaces()
  readonly targets: PillTarget[] = [DRAWER, BROWSER]
  readonly queue = ['d1', 'd2']
  readonly panes: Record<string, string[]> = { d1: ['a'], d2: ['b'], [DRAWER_DESK_ID]: ['sh'], 'browser.desk': ['web'] }
  switches = 0

  private now(): Place {
    const pane = this.panes[this.active]![0]
    return { desk: this.active, index: this.queue.indexOf(this.active), ...(pane ? { pane, deskPane: pane } : {}) }
  }

  private get world(): PlaceWorld {
    return {
      queue: this.queue.map(id => ({ id })), system: [DRAWER_DESK_ID, 'browser.desk'], returnDesk: 'd1',
      panes: d => this.panes[d] ?? [], active: d => this.panes[d]?.[0], inPad: () => false,
    }
  }

  switchTo(id: string): void {
    if (id !== this.active) this.switches++
    this.active = id
    this.places.note(this.now(), this.targets, 4)
  }

  toggle(id: string): void {
    const target = this.targets.find(t => t.id === id)!
    const pane = this.panes[this.active]![0]
    const step = toggleStep(this.places, target, this.targets, {
      now: this.now(), limit: 4, world: this.world,
      inFront: isInFront(target, this.targets, { desk: this.active, deskPane: pane, focused: pane }),
    })
    if (step.act === 'go') this.switchTo(id)
    else if (step.act === 'back') this.switchTo(step.to.desk)
  }
}

describe('the ⚡ is a toggle: there and back to the desk the person was on', () => {
  test('from a desk to the drawer and, the same gesture, back to that desk', () => {
    const w = new Window()
    w.switchTo('d2')
    w.toggle(DRAWER_DESK_ID)
    assert.equal(w.active, DRAWER_DESK_ID)
    w.toggle(DRAWER_DESK_ID)
    assert.equal(w.active, 'd2', 'back where she was')
    w.toggle(DRAWER_DESK_ID); w.toggle(DRAWER_DESK_ID)
    assert.equal(w.active, 'd2', 'every round trip lands on the same desk')
  })

  test('the desk before the drawer is the one kept, whatever happened in the drawer', () => {
    const w = new Window()
    w.toggle(DRAWER_DESK_ID)
    w.panes[DRAWER_DESK_ID] = ['sh2', 'sh'] // a pane born in the drawer
    w.switchTo(DRAWER_DESK_ID)
    w.toggle(DRAWER_DESK_ID)
    assert.equal(w.active, 'd1')
  })

  test('a desk chosen from the drawer is the new place to come back to', () => {
    const w = new Window()
    w.toggle(DRAWER_DESK_ID)
    w.switchTo('d2') // the pill of another desk, Ctrl+2, the cycle
    w.toggle(DRAWER_DESK_ID); w.toggle(DRAWER_DESK_ID)
    assert.equal(w.active, 'd2')
  })

  test('each gesture is one desk switch: nothing in between is shown', () => {
    const w = new Window()
    w.toggle(DRAWER_DESK_ID); w.toggle(DRAWER_DESK_ID)
    assert.equal(w.switches, 2)
  })
})

describe('Ctrl+` and Ctrl+Shift+G go and come back', () => {
  const ev = (code: string, mods: { shift?: boolean } = {}): Parameters<typeof shortcutOf>[0] => ({ code, ctrlKey: true, shiftKey: !!mods.shift, altKey: false, metaKey: false })
  const keys = (w: Window): ((code: string, shift?: boolean) => Promise<void>) => {
    // Only toggleDrawer matters here; every other host member is never called by the chords pressed.
    const host = new Proxy({ toggleDrawer: () => { w.toggle(DRAWER_DESK_ID) } } as Partial<CommandHost>, {
      get: (t, k) => (k in t ? t[k as keyof CommandHost] : () => undefined),
    }) as CommandHost
    const ctx: CommandContext = { pane: true, desks: 2, drawerOpen: false, focus: 'terminal' }
    const registry = new CommandRegistry(() => ({ ...ctx, drawerOpen: w.active === DRAWER_DESK_ID }))
    registry.register(...appCommands(host))
    return async (code, shift = false) => {
      const id = shortcutOf(ev(code, { shift }))
      assert.equal(id, 'drawer.toggle')
      await registry.run(id!, 'key')
    }
  }

  test('Ctrl+` there, Ctrl+` back', async () => {
    const w = new Window()
    w.switchTo('d2')
    const press = keys(w)
    await press('Backquote')
    assert.equal(w.active, DRAWER_DESK_ID)
    await press('Backquote')
    assert.equal(w.active, 'd2')
  })

  test('the alias does the same, and mixes with the ⚡', async () => {
    const w = new Window()
    const press = keys(w)
    await press('KeyG', true)
    assert.equal(w.active, DRAWER_DESK_ID)
    w.toggle(DRAWER_DESK_ID) // the ⚡
    assert.equal(w.active, 'd1')
  })
})

describe('the Browser desk is the same toggle', () => {
  test('its pill toggles: there, and again back to the desk the person was on', () => {
    assert.equal(pillClick(BROWSER), 'toggle')
    assert.equal(pillClick({ kind: 'desk', id: 'regency.main', pane: 'regency:main' }), 'go', 'the Regency pill only switches desk')
    const w = new Window()
    w.switchTo('d2')
    w.toggle('browser.desk')
    assert.equal(w.active, 'browser.desk')
    w.toggle('browser.desk')
    assert.equal(w.active, 'd2')
  })

  test('between the two (D): the way back skips the other special desk', () => {
    const w = new Window()
    w.switchTo('d2')
    w.toggle(DRAWER_DESK_ID); w.toggle('browser.desk')
    assert.equal(w.active, 'browser.desk')
    w.toggle('browser.desk')
    assert.equal(w.active, 'd2', 'drawer → Browser → Browser: the desk before both')
    w.toggle('browser.desk'); w.toggle(DRAWER_DESK_ID)
    assert.equal(w.active, DRAWER_DESK_ID)
    w.toggle(DRAWER_DESK_ID)
    assert.equal(w.active, 'd2', 'Browser → drawer → drawer: the desk before both')
  })
})

/** A drawer frame holding these panes (a dockview layout the way the file keeps it). */
function drawerWith(ids: string[]): DrawerLayout {
  const d = emptyDesk(DRAWER_DESK_ID, 'Gaveta')
  if (!ids.length) return { frames: d.frames, activeFrame: d.activeFrame }
  const panels = Object.fromEntries(ids.map(id => [id, { id, contentComponent: 'terminal', title: id }]))
  const view = { grid: { root: { type: 'branch', data: [{ type: 'leaf', data: { views: ids, activeView: ids[0], id: '1' }, size: 800 }], size: 1200 }, width: 1200, height: 800, orientation: 'HORIZONTAL' }, panels }
  return { frames: { grid: d.frames.grid, views: { 'frame-1': view as unknown as DrawerLayout['frames']['views'][string] } }, activeFrame: 'frame-1' }
}

/** The file an older build wrote: the drawer as frames only, in its own field. */
function oldFile(): Layout {
  const desk: DeskLayout = emptyDesk()
  return { v: 4, desks: [desk], activeDesk: desk.id, drawer: drawerWith(['x', 'y']), sidebars: emptySideBars(), systemDesks: {} }
}

describe('the drawer saved by the popup reads as the drawer desk, with nothing lost', () => {
  test('the old field becomes the drawer desk\'s content, frames untouched', () => {
    const raw = JSON.parse(JSON.stringify(oldFile())) as unknown
    const { layout } = migrateLayout(raw)!
    const drawers = drawerDesksOf(layout)
    assert.deepEqual(Object.keys(drawers), [DRAWER_DESK_ID, 'drawer-2', 'drawer-3', 'drawer-4'], 'four drawers: the old one is the first')
    assert.deepEqual(drawers[DRAWER_DESK_ID], (raw as Layout).drawer, 'the same frames, panes and active frame')
    assert.ok(isDrawerDeskId(DRAWER_DESK_ID) && !isDrawerDeskId('desk-1'))
    const pruned = pruneLayoutV2(layout, new Set(['x', 'y']))
    assert.equal(pruned.kept, 2)
    assert.deepEqual(Object.keys(drawerDesksOf(pruned.layout)[DRAWER_DESK_ID]!.frames.views['frame-1']!.panels).sort(), ['x', 'y'])
  })

  test('saved back where it always lived, now with its desk pads and own arrangement; an older build still finds its frames', () => {
    const { layout } = migrateLayout(JSON.parse(JSON.stringify(oldFile())))!
    const content = { ...drawerDesksOf(layout)[DRAWER_DESK_ID]!, pads: { 'frame-pads.desk': drawerWith(['p']) }, padArrangement: { left: { open: null }, right: { open: 'notes' } } as never }
    const out = withDrawerDesks(layout, { [DRAWER_DESK_ID]: content })
    assert.deepEqual(out.drawer?.frames, layout.drawer?.frames)
    const again = migrateLayout(JSON.parse(JSON.stringify(out)))!.layout
    const back = drawerDesksOf(again)[DRAWER_DESK_ID]!
    assert.deepEqual(back.padArrangement, content.padArrangement)
    assert.deepEqual(allPanelIds(again).sort(), ['p', 'x', 'y'], 'the panes of its pads count as the layout\'s')
    const pruned = pruneLayoutV2(again, new Set(['x', 'p']))
    const kept = drawerDesksOf(pruned.layout)[DRAWER_DESK_ID]!
    assert.deepEqual(kept.padArrangement, content.padArrangement, 'pruning keeps the arrangement')
    assert.deepEqual(Object.keys((kept.pads!['frame-pads.desk'] as DrawerLayout).frames.views['frame-1']!.panels), ['p'])
  })

  test('the set saves the drawer apart from the system desks, and never as the active desk', () => {
    const desk = (n: string) => ({ toJSON: (): DeskLayout => ({ ...drawerWith([n]), id: n, name: n, color: 'blue' }) })
    const set = Object.assign(Object.create(DeskSet.prototype) as object, { waiting: new Map(),
      row: [{ id: 'desk-1', name: 'Mesa 1', color: 'blue' }], activeId: DRAWER_DESK_ID, seq: 1, mru: ['desk-1'],
      system: new Map([[DRAWER_DESK_ID, { id: DRAWER_DESK_ID, name: 'Gaveta', color: 'blue' }], ['browser.desk', { id: 'browser.desk', name: 'Navegador', color: 'blue' }]]),
      drawerIds: new Set([DRAWER_DESK_ID]),
      mounted: new Map([['desk-1', { desk: desk('a') }], [DRAWER_DESK_ID, { desk: desk('sh') }], ['browser.desk', { desk: desk('web') }]]),
    }) as unknown as DeskSet
    const out = set.toJSON()
    assert.deepEqual(Object.keys(out.systemDesks), ['browser.desk'])
    assert.deepEqual(Object.keys(out.drawers), [DRAWER_DESK_ID])
    assert.equal(out.activeDesk, 'desk-1', 'the app opens on the desk the person came from')
    assert.deepEqual(set.systemDesks.map(d => d.id), ['browser.desk'], 'the drawer has no pill of a system desk')
    assert.deepEqual(set.drawerDesks.map(d => d.id), [DRAWER_DESK_ID])
    assert.ok(set.isSystem(DRAWER_DESK_ID) && set.isDrawer(DRAWER_DESK_ID), 'outside the queue: no rename, no close, no cycle')
  })
})

describe('the pads work in the drawer, with no rule of their own', () => {
  test('a note link opens the panel pad and the desk pad of a pane in the drawer', () => {
    const world = { deskOf: (id: string) => (id === 'sh' ? DRAWER_DESK_ID : id === 'a' ? 'desk-1' : undefined), activeDeskId: DRAWER_DESK_ID, focusablePanelId: 'sh' }
    assert.deepEqual(planPadLink({ scope: 'panel' }, world), { ok: true, padId: 'frame-pads.panel', panelId: 'sh' })
    assert.deepEqual(planPadLink({ scope: 'panel', slot: 'sh' }, world), { ok: true, padId: 'frame-pads.panel', panelId: 'sh' })
    assert.deepEqual(planPadLink({ scope: 'desk' }, world), { ok: true, padId: 'frame-pads.desk', deskId: DRAWER_DESK_ID })
    assert.deepEqual(planPadLink({ scope: 'desk', slot: 'sh' }, world), { ok: true, padId: 'frame-pads.desk', deskId: DRAWER_DESK_ID })
  })

  test('the drawer keeps its own arrangement ("Arranjo próprio nesta mesa"), and going back shows the desk\'s', () => {
    const notes: PadDescriptor = { id: 'notes', title: 'Notas', icon: 'note-pencil', defaultSide: 'right', scope: 'global' }
    let { layout, arr } = loadArrangements(emptySideBars(), {}, 'desk-1')
    ;({ arr, layout } = showDeskArrangement(arr, layout, 'desk-1', DRAWER_DESK_ID))
    ;({ arr, layout } = setOwnArrangement(arr, layout, DRAWER_DESK_ID, true))
    layout = setPadWidth(togglePad(layout, [notes], 'notes'), 'right', 'notes', 420)
    assert.ok(hasOwnArrangement(arr, DRAWER_DESK_ID))
    ;({ arr, layout } = showDeskArrangement(arr, layout, DRAWER_DESK_ID, 'desk-1'))
    assert.ok(!layout.right.open, 'the desk shows the general arrangement')
    ;({ arr, layout } = showDeskArrangement(arr, layout, 'desk-1', DRAWER_DESK_ID))
    assert.equal(layout.right.open, 'notes', 'the drawer shows its own')
  })
})
