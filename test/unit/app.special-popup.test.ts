// The special desks open as a popup over the desk the person is on (#509/#513, variant B of "mesa especial"): the four drawers
// and the Browser. The desk below is never hidden nor remounted; the popup, once mounted, stays mounted hidden between openings.
// The set here is the real DeskSet (desk-set.ts) over stand-in layers and desks (no DOM in the unit battery): every class and
// attribute it writes on a layer is recorded, so "nothing of the desk below changed" is a count. The way there and back runs
// through the real rules main.ts runs (return-place-rules.ts toggleStep, system-pill-rules.ts isInFront, the command table and
// the chords), and the native views (browser guides) through surface-panel-rules.ts hostVisible, as surface-host.ts reads it.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { appCommands, type CommandHost } from '../../app/renderer/app-commands.ts'
import { CommandRegistry, type CommandContext } from '../../app/renderer/commands.ts'
import { DeskSet } from '../../app/renderer/desk-set.ts'
import { escAction } from '../../app/renderer/drawer-rules.ts'
import { DRAWER_DESK_IDS } from '../../app/renderer/layout.ts'
import { ReturnPlaces, toggleStep, type Place } from '../../app/renderer/return-place-rules.ts'
import { shortcutOf } from '../../app/renderer/shortcuts.ts'
import { layerState, opensAsPopup, POPUP_SYSTEM_DESK_IDS, popupEscCloses, popupHeadText, underAfterSwitch } from '../../app/renderer/special-desk-rules.ts'
import { isInFront, type PillTarget } from '../../app/renderer/system-pill-rules.ts'
import { hostVisible } from '../../app/shared/surface-panel-rules.ts'

const [DRAWER, DRAWER_2] = DRAWER_DESK_IDS as unknown as [string, string]
const BROWSER = 'browser.desk'
const REGENCY = 'regency.main'

/** A desk layer as the set writes it: classes, attributes, and every change (a write to the same value records nothing). */
class Layer {
  readonly classes = new Set<string>()
  readonly attrs = new Map<string, string>()
  readonly changes: string[] = []
  readonly classList = {
    toggle: (c: string, on: boolean): boolean => {
      if (this.classes.has(c) !== on) { this.changes.push(`${on ? '+' : '-'}${c}`); if (on) this.classes.add(c); else this.classes.delete(c) }
      return on
    },
    contains: (c: string): boolean => this.classes.has(c),
  }

  toggleAttribute(name: string, on: boolean): boolean {
    if (this.attrs.has(name) !== on) { this.changes.push(`${on ? '+' : '-'}[${name}]`); if (on) this.attrs.set(name, ''); else this.attrs.delete(name) }
    return on
  }

  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null }
  setAttribute(name: string, value: string): void { if (this.attrs.get(name) !== value) this.changes.push(`[${name}=${value}]`); this.attrs.set(name, value) }
  hasAttribute(name: string): boolean { return this.attrs.has(name) }
  remove(): void { this.changes.push('removed') }
}

/** A mounted desk: what would remount or reload it is counted. */
class FakeDesk {
  loads = 0
  disposed = 0
  readonly panels: { id: string }[]
  constructor(panes: string[]) { this.panels = panes.map(id => ({ id })) }
  get activePanel(): { id: string } | undefined { return this.panels[0] }
  fromJSON(): void { this.loads++ }
  fromEmpty(): void { this.loads++ }
  dispose(): void { this.disposed++ }
  toJSON(): unknown { return { frames: { grid: {}, views: {} }, activeFrame: 'frame-1' } }
}

interface Head { back: { textContent: string; title: string }; name: { textContent: string }; key: { textContent: string; hidden: boolean }; close: { setKey(key: string): void } }

/** A popup's header as desk-set.ts paintHead uses it; `close.setKey` writes the chip the way popup-head.ts popupClose does. */
function fakeHead(): Head {
  const key = { textContent: '', hidden: false }
  return { back: { textContent: '', title: '' }, name: { textContent: '' }, key, close: { setKey: (k: string) => { key.textContent = k; key.hidden = k === '' } } }
}

/** The window: two queue desks, two drawers, the Browser and the Regency, one pane each; the popups with their header. */
function windowSet() {
  const calls = { before: 0, switched: [] as string[] }
  const keys: Record<string, string> = {}
  const host = { popupKey: (id: string) => keys[id] ?? '', onBeforeSwitch: () => { calls.before++ }, onDesksChange: () => {}, onSwitch: (id: string) => { calls.switched.push(id) } }
  const panes: Record<string, string[]> = { 'desk-1': ['a'], 'desk-2': ['b'], [DRAWER]: ['sh'], [DRAWER_2]: ['sh2'], [BROWSER]: ['web'], [REGENCY]: ['reg'] }
  const layers = new Map<string, Layer>()
  const deskOf = new Map<string, FakeDesk>()
  const heads = new Map<string, Head>()
  const drawerIds = new Set([DRAWER, DRAWER_2])
  const mounted = new Map(Object.keys(panes).map(id => {
    const layer = new Layer(); const desk = new FakeDesk(panes[id]!)
    layers.set(id, layer); deskOf.set(id, desk)
    const head: Head | undefined = opensAsPopup(id, drawerIds.has(id)) ? fakeHead() : undefined
    if (head) heads.set(id, head)
    return [id, { desk, layer, ...(head ? { head } : {}) }]
  }))
  const set = Object.assign(Object.create(DeskSet.prototype) as object, { waiting: new Map(),
    host, mounted, drawerIds, seq: 2, saved: {}, pendingActive: undefined, under: undefined,
    row: [{ id: 'desk-1', name: 'Mesa 1', color: 'blue' }, { id: 'desk-2', name: 'Tether', color: 'green' }],
    activeId: 'desk-1', mru: ['desk-1'],
    system: new Map([
      [DRAWER, { id: DRAWER, name: 'Gaveta', color: 'blue' }], [DRAWER_2, { id: DRAWER_2, name: 'Gaveta 2', color: 'blue' }],
      [BROWSER, { id: BROWSER, name: 'Navegador', color: 'blue' }], [REGENCY, { id: REGENCY, name: 'Regência', color: 'blue' }],
    ]),
  }) as unknown as DeskSet
  ;(set as unknown as { paint(): void }).paint()
  for (const l of layers.values()) l.changes.length = 0
  return { set, keys, calls, layers, desks: deskOf, heads, panes }
}

/** What surface-host.ts factsOf reads off a native view's host element inside desk `id`'s layer (sized, attached, displayed). */
function viewShown(layers: Map<string, Layer>, id: string): boolean {
  const l = layers.get(id)!
  return hostVisible({
    connected: true, width: 800, height: 600, displayed: true,
    cssVisible: !l.classes.has('inactive'),
    inert: l.attrs.has('inert') && !l.attrs.has('data-inert-onscreen'),
  })
}

/** The way there and back of main.ts toggleTarget over the set: the ⚡, a drawer's row, the Browser's pill, the shortcut. */
function toggler(w: ReturnType<typeof windowSet>) {
  const places = new ReturnPlaces()
  const targets: PillTarget[] = [...DRAWER_DESK_IDS.map((id): PillTarget => ({ kind: 'desk', id })), { kind: 'desk', id: BROWSER }, { kind: 'desk', id: REGENCY, pane: 'reg' }]
  const now = (): Place => {
    const desk = w.set.activeDeskId
    const pane = w.panes[desk]?.[0]
    return { desk, index: w.set.desks.findIndex(d => d.id === desk), ...(pane ? { pane, deskPane: pane } : {}) }
  }
  const switchTo = (id: string): void => { w.set.switchTo(id); places.note(now(), targets, 6) }
  const toggle = (id: string): void => {
    const target = targets.find(t => t.id === id)!
    const pane = w.panes[w.set.activeDeskId]?.[0]
    const step = toggleStep(places, target, targets, {
      now: now(), limit: 6,
      inFront: isInFront(target, targets, { desk: w.set.activeDeskId, ...(pane ? { deskPane: pane, focused: pane } : {}) }),
      world: {
        queue: w.set.desks, system: [...w.set.systemDesks, ...w.set.drawerDesks].map(d => d.id), returnDesk: w.set.returnDeskId,
        panes: d => w.panes[d] ?? [], active: d => w.panes[d]?.[0], inPad: () => false,
      },
    })
    if (step.act === 'go') switchTo(id)
    else if (step.act === 'back') switchTo(step.to.desk)
  }
  /** main.ts closePopupDesk: Esc and the header's "‹ <desk>". */
  const close = (): void => {
    const id = w.set.activeDeskId
    if (!w.set.isPopup(id)) return
    toggle(id)
    if (w.set.activeDeskId === id) switchTo(w.set.underDeskId ?? w.set.returnDeskId)
  }
  return { switchTo, toggle, close }
}

describe('one list says which special desks are popups', () => {
  test('every drawer and the listed system desks; the Regency is not listed', () => {
    assert.deepEqual([...POPUP_SYSTEM_DESK_IDS], [BROWSER])
    for (const id of DRAWER_DESK_IDS) assert.ok(opensAsPopup(id, true))
    assert.ok(opensAsPopup(BROWSER, false))
    assert.ok(!opensAsPopup(REGENCY, false))
    const w = windowSet()
    assert.ok(w.set.isPopup(DRAWER) && w.set.isPopup(DRAWER_2) && w.set.isPopup(BROWSER))
    assert.ok(!w.set.isPopup(REGENCY) && !w.set.isPopup('desk-1'), 'a queue desk is never a popup')
  })
})

describe('opening a special desk does not switch desks', () => {
  test('the desk below stays the active desk saved, on screen and live; the popup works over it', () => {
    const w = windowSet()
    w.set.switchTo('desk-2')
    for (const l of w.layers.values()) l.changes.length = 0
    w.set.switchTo(DRAWER)
    assert.equal(w.set.baseDeskId, 'desk-2', 'the desk the person is on did not change')
    assert.equal(w.set.underDeskId, 'desk-2')
    assert.equal(w.set.toJSON().activeDesk, 'desk-2', 'the layout file keeps the desk below as the active desk')
    assert.equal(w.set.returnDeskId, 'desk-2')
    const below = w.layers.get('desk-2')!
    assert.ok(!below.classes.has('inactive'), 'the desk below is never hidden: no pause, no WebGL dropped')
    assert.ok(below.classes.has('under') && below.attrs.has('inert'), 'only stepped back and out of play')
    assert.deepEqual(below.changes, ['+under', '+[inert]', '[aria-hidden=true]'])
    const popup = w.layers.get(DRAWER)!
    assert.ok(!popup.classes.has('inactive') && !popup.attrs.has('inert'), 'the popup is where the person works')
    assert.equal(w.set.activeDeskId, DRAWER, 'new panes, the focus and the pads go to the popup')
    assert.ok(w.layers.get('desk-1')!.classes.has('inactive'), 'any other desk stays hidden')
  })

  test('the header names the desk below and the special desk', () => {
    const w = windowSet()
    w.set.switchTo('desk-2')
    w.set.switchTo(BROWSER)
    const head = w.heads.get(BROWSER)!
    assert.equal(head.back.textContent, '‹ Tether')
    assert.equal(head.name.textContent, 'Navegador')
    assert.equal(head.back.title, 'Voltar para Tether (Esc)')
    w.set.rename('desk-2', 'Tether 2')
    assert.equal(head.back.textContent, '‹ Tether 2', 'a rename while it is open reaches the header')
    assert.equal(head.key.textContent, '', 'no key at all: no chip')
    assert.ok(head.key.hidden)
    w.keys[BROWSER] = 'F3'
    w.set.repaintHead()
    assert.equal(head.key.textContent, 'F3', 'the key changed while it is open: the chip follows')
    assert.ok(!head.key.hidden)
    assert.deepEqual(popupHeadText('Mesa 1', 'Gaveta 2'), { back: '‹ Mesa 1', backTitle: 'Voltar para Mesa 1 (Esc)', name: 'Gaveta 2', key: 'Esc' })
  })
})

describe('closing goes back without remounting the desk below', () => {
  test('there and back: the desk below never hid, nothing remounted or reloaded; the popup stays mounted hidden', () => {
    const w = windowSet()
    const t = toggler(w)
    t.switchTo('desk-2')
    for (const l of w.layers.values()) l.changes.length = 0
    t.toggle(DRAWER)
    t.close()
    assert.equal(w.set.activeDeskId, 'desk-2')
    assert.equal(w.set.underDeskId, undefined)
    const below = w.layers.get('desk-2')!
    assert.ok(!below.changes.includes('+inactive'), 'not hidden at any moment')
    assert.deepEqual(below.changes, ['+under', '+[inert]', '[aria-hidden=true]', '-under', '-[inert]', '[aria-hidden=false]'])
    for (const d of w.desks.values()) assert.deepEqual([d.loads, d.disposed], [0, 0], 'no desk remounted, reloaded or disposed')
    const popup = w.layers.get(DRAWER)!
    assert.ok(popup.classes.has('inactive') && popup.attrs.has('inert'), 'hidden as any hidden place, still mounted')
    assert.ok(!popup.changes.includes('removed'))
    t.toggle(DRAWER); t.close(); t.toggle(DRAWER); t.close()
    for (const d of w.desks.values()) assert.equal(d.loads + d.disposed, 0, 'every round trip shows the same mounted desks')
  })
})

describe('Esc, the shortcut and the click close it', () => {
  test('the click on the ⚡ (or the Browser\'s pill) again closes it, back to the desk below', () => {
    const w = windowSet()
    const t = toggler(w)
    t.switchTo('desk-2')
    t.toggle(DRAWER)
    assert.equal(w.set.activeDeskId, DRAWER)
    t.toggle(DRAWER)
    assert.equal(w.set.activeDeskId, 'desk-2')
    t.toggle(BROWSER)
    assert.equal(w.set.activeDeskId, BROWSER)
    t.toggle(BROWSER)
    assert.equal(w.set.activeDeskId, 'desk-2')
  })

  test('Ctrl+` opens and, again, closes', async () => {
    const w = windowSet()
    const t = toggler(w)
    t.switchTo('desk-2')
    const host = new Proxy({ toggleDrawer: () => { t.toggle(DRAWER) } } as Partial<CommandHost>, {
      get: (o, k) => (k in o ? o[k as keyof CommandHost] : () => undefined),
    }) as CommandHost
    const ctx: CommandContext = { pane: true, desks: 2, drawerOpen: false, focus: 'terminal' }
    const registry = new CommandRegistry(() => ({ ...ctx, drawerOpen: w.set.activeDeskId === DRAWER }))
    registry.register(...appCommands(host))
    const id = shortcutOf({ code: 'Backquote', ctrlKey: true, shiftKey: false, altKey: false, metaKey: false })
    assert.equal(id, 'drawer.toggle')
    await registry.run(id!, 'key')
    assert.equal(w.set.activeDeskId, DRAWER)
    assert.equal(w.set.baseDeskId, 'desk-2')
    await registry.run(id!, 'key')
    assert.equal(w.set.activeDeskId, 'desk-2')
  })

  test('Esc and the header\'s "‹ <desk>" close it (main.ts closePopupDesk)', () => {
    const w = windowSet()
    const t = toggler(w)
    t.switchTo('desk-2')
    t.toggle(BROWSER)
    t.close()
    assert.equal(w.set.activeDeskId, 'desk-2')
    assert.ok(!w.layers.get('desk-2')!.classes.has('under'))
  })

  test('the Esc rule: on the chrome or with nothing focused it closes; in the content it is the content\'s', () => {
    const base = { open: true, taken: false, modifiers: false } as const
    assert.ok(popupEscCloses({ ...base, at: 'chrome' }))
    assert.ok(popupEscCloses({ ...base, at: 'none' }))
    assert.ok(!popupEscCloses({ ...base, at: 'content' }), 'an editor, a field: their Esc')
    assert.ok(!popupEscCloses({ ...base, at: 'elsewhere' }), 'a side pad keeps its own Esc')
    assert.ok(!popupEscCloses({ ...base, at: 'chrome', taken: true }), 'a dialog, a menu, the quick view, the builder mode first')
    assert.ok(!popupEscCloses({ ...base, at: 'chrome', modifiers: true }))
    assert.ok(!popupEscCloses({ ...base, open: false, at: 'chrome' }))
    // In a terminal of the popup: the old drawer card's rule. An agent's Esc interrupts it, never closes; a shell at its prompt, twice.
    const term = (kind: 'claude' | 'shell', lastEsc?: number, programOwnsScreen = false) => escAction({ open: true, blocked: false, focus: { in: 'terminal', kind, programOwnsScreen }, now: 1000, lastEsc })
    assert.equal(term('claude'), 'pass')
    assert.equal(term('claude', 900), 'pass')
    assert.equal(term('shell'), 'arm')
    assert.equal(term('shell', 900), 'close')
    assert.equal(term('shell', 900, true), 'pass', 'vim, less: their Esc')
  })
})

describe('switching drawers with one open switches the popup\'s content', () => {
  test('drawer to drawer to Browser: the desk below stays the same and never hides', () => {
    const w = windowSet()
    w.set.switchTo('desk-2')
    w.set.switchTo(DRAWER)
    for (const l of w.layers.values()) l.changes.length = 0
    w.set.switchTo(DRAWER_2)
    assert.equal(w.set.underDeskId, 'desk-2')
    assert.deepEqual(w.layers.get('desk-2')!.changes, [], 'the desk below is not touched')
    assert.ok(w.layers.get(DRAWER)!.classes.has('inactive'), 'the first drawer hides')
    assert.ok(!w.layers.get(DRAWER_2)!.classes.has('inactive'))
    assert.equal(w.heads.get(DRAWER_2)!.back.textContent, '‹ Tether')
    w.set.switchTo(BROWSER)
    assert.equal(w.set.underDeskId, 'desk-2')
    assert.deepEqual(w.layers.get('desk-2')!.changes, [])
    assert.equal(underAfterSwitch({ active: DRAWER, under: 'desk-2' }, DRAWER_2, id => id.startsWith('drawer')), 'desk-2')
  })

  test('a queue desk chosen while a popup is open closes it and shows that desk', () => {
    const w = windowSet()
    w.set.switchTo('desk-2')
    w.set.switchTo(DRAWER)
    w.set.switchTo('desk-1')
    assert.equal(w.set.underDeskId, undefined)
    assert.ok(w.layers.get('desk-2')!.classes.has('inactive') && !w.layers.get('desk-2')!.classes.has('under'))
    assert.ok(w.layers.get(DRAWER)!.classes.has('inactive'))
  })
})

describe('the Regency still switches desks', () => {
  test('entering it hides the desk the person was on, as a desk switch', () => {
    const w = windowSet()
    w.set.switchTo('desk-2')
    w.set.switchTo(REGENCY)
    assert.equal(w.set.underDeskId, undefined)
    assert.ok(w.layers.get('desk-2')!.classes.has('inactive'))
    assert.ok(!w.layers.get(REGENCY)!.classes.has('popup'))
    assert.equal(w.set.toJSON().activeDesk, REGENCY, 'saved as the active desk, as today')
  })

  test('a drawer opened over the Regency keeps the Regency below', () => {
    const w = windowSet()
    w.set.switchTo(REGENCY)
    w.set.switchTo(DRAWER)
    assert.equal(w.set.underDeskId, REGENCY)
    assert.ok(!w.layers.get(REGENCY)!.classes.has('inactive'))
    assert.equal(w.heads.get(DRAWER)!.back.textContent, '‹ Regência')
  })
})

describe('the browser\'s native views follow the popup', () => {
  test('the views of the desk below hide while the popup is up and come back; the popup\'s show only while it is open', () => {
    const w = windowSet()
    const t = toggler(w)
    t.switchTo('desk-2')
    assert.ok(viewShown(w.layers, 'desk-2') && !viewShown(w.layers, BROWSER))
    const before = w.calls.before
    t.toggle(BROWSER)
    assert.equal(w.calls.before, before + 1, 'every view is taken off first (surfaceHosts.suspendAll), before anything repaints')
    assert.ok(viewShown(w.layers, BROWSER), 'the Browser\'s guides are placed in the popup')
    assert.ok(!viewShown(w.layers, 'desk-2'), 'a native view of the desk below would be drawn over the popup: it hides (inert, not on screen)')
    t.close()
    assert.equal(w.calls.before, before + 2)
    assert.ok(viewShown(w.layers, 'desk-2'), 'back: the desk below shows its guides again')
    assert.ok(!viewShown(w.layers, BROWSER), 'the popup\'s guides hide with it')
  })

  test('the layer states the views read', () => {
    assert.deepEqual(layerState('desk-2', BROWSER, 'desk-2'), { inactive: false, under: true, inert: true })
    assert.deepEqual(layerState(BROWSER, BROWSER, 'desk-2'), { inactive: false, under: false, inert: false })
    assert.deepEqual(layerState('desk-1', BROWSER, 'desk-2'), { inactive: true, under: false, inert: true })
    assert.deepEqual(layerState('desk-1', 'desk-1', undefined), { inactive: false, under: false, inert: false })
  })
})
