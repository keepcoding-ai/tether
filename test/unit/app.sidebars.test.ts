// The side bars and their pads (F10, app/renderer/sidebar-rules.ts) and layout.json v3 (app/renderer/layout.ts):
//   - the pad registry (VS Code's ViewContainersRegistry): ids, duplicates, dispose, change events;
//   - where a pad is (custom placement over its default side; only non-default placements kept), strip order;
//   - the icon toggle (one pad open per side bar), Ctrl+B (the side bar reopens with its last pad), moving a pad to the
//     other side and "Restaurar posição padrão";
//   - reading the side bars tolerantly (an extension that is off keeps its pads' ids and states);
//   - the v2 → v3 migration with a synthetic v2 file: desks, frames, panes and the drawer come back intact, the side bars
//     closed; a v3 file with pad states round-trips.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  clampWidth, DEFAULT_SIDEBAR_WIDTH, emptySideBars, fitWidth, isMoved, MAX_SIDEBAR_WIDTH, MIN_DOCK_WIDTH, MIN_SIDEBAR_WIDTH, movePad, openPad, openPadOn,
  PadRegistry, padsOn, padToggleCommand, panelIdsOfPad, panelPadKey, readSideBars, restorePad, setWidth, sideOf, togglePad, toggleSideBar, type PadDescriptor, type SideBarsLayout,
  shownPadOn, togglePadFollowing, openPadFollowing, toggleSideBarFollowing, type PadOwners,
} from '../../app/renderer/sidebar-rules.ts'
import { allPanelIds, isLayoutV4, migrateLayout, planRestore, type LayoutV2 } from '../../app/renderer/layout.ts'

const desk: PadDescriptor = { id: 'frame-pads.desk', title: 'Prancheta da mesa', icon: 'clipboard-text', defaultSide: 'right', scope: 'desk', frames: true, order: 10 }
const panel: PadDescriptor = { id: 'frame-pads.panel', title: 'Prancheta do painel', icon: 'push-pin', defaultSide: 'right', scope: 'panel', frames: true, order: 5 }
const global: PadDescriptor = { id: 'frame-pads.global', title: 'Prancheta global', icon: 'globe-simple', defaultSide: 'right', scope: 'global', frames: true, order: 20 }
const files: PadDescriptor = { id: 'explorer.files', title: 'Arquivos', icon: 'folder', defaultSide: 'left', scope: 'global' }
const PADS = [global, desk, files]

describe('pad registry', () => {
  test('register, get, all in order; a duplicate or malformed id is refused; dispose takes the pad back; changes are told', () => {
    const r = new PadRegistry()
    let changes = 0
    r.onDidChange(() => changes++)
    const d1 = r.register(desk)
    r.register(global)
    assert.deepEqual(r.all().map(p => p.id), [desk.id, global.id])
    assert.equal(r.get(global.id), global)
    assert.throws(() => r.register(desk), /duas vezes/)
    assert.throws(() => r.register({ ...files, id: 'Bad Id' }), /malformado/)
    d1.dispose()
    assert.deepEqual(r.all().map(p => p.id), [global.id])
    assert.equal(changes, 3)
    assert.equal(padToggleCommand(desk.id), 'pad.toggle.frame-pads.desk')
  })
})

describe('where a pad is', () => {
  test('default side unless moved; the strip is ordered by `order`, then registration', () => {
    const s = emptySideBars()
    assert.equal(sideOf(s, desk), 'right')
    assert.deepEqual(padsOn(PADS, s, 'right').map(p => p.id), [desk.id, global.id])
    assert.deepEqual(padsOn(PADS, s, 'left').map(p => p.id), [files.id])
    assert.equal(sideOf({ placement: { [desk.id]: 'left' } }, desk), 'left')
    assert.equal(isMoved({ placement: { [desk.id]: 'left' } }, desk), true)
    assert.equal(isMoved(s, desk), false)
  })
})

describe('the icon toggle and Ctrl+B', () => {
  test('click opens; click again closes and remembers it; another pad on the same side takes its place (one open per side)', () => {
    let s = togglePad(emptySideBars(), PADS, desk.id)
    assert.equal(openPadOn(PADS, s, 'right')?.id, desk.id)
    s = togglePad(s, PADS, global.id)
    assert.equal(openPadOn(PADS, s, 'right')?.id, global.id, 'one pad per side bar')
    s = togglePad(s, PADS, global.id)
    assert.equal(openPadOn(PADS, s, 'right'), undefined)
    assert.equal(s.right.last, global.id)
    s = togglePad(s, PADS, files.id)
    assert.equal(openPadOn(PADS, s, 'left')?.id, files.id, 'the left side is independent')
    assert.equal(openPad(s, PADS, files.id), s, 'opening an open pad changes nothing')
    assert.equal(togglePad(s, PADS, 'nobody.pad'), s)
  })

  test('Ctrl+B: a closed side opens with its last pad (else the first); an open one closes; a side without pads stays as it is', () => {
    let s = toggleSideBar(emptySideBars(), PADS, 'right')
    assert.equal(s.right.open, desk.id, 'the first pad on the strip')
    s = togglePad(s, PADS, global.id)
    s = toggleSideBar(s, PADS, 'right')
    assert.equal(s.right.open, undefined)
    s = toggleSideBar(s, PADS, 'right')
    assert.equal(s.right.open, global.id, 'reopens with the pad it had')
    const none = emptySideBars()
    assert.equal(toggleSideBar(none, [desk], 'left'), none)
  })

  test('an open id nobody declares (an extension off) reads as closed, and Ctrl+B opens a declared pad over it', () => {
    const s: SideBarsLayout = { ...emptySideBars(), right: { open: 'gone.pad', last: 'gone.pad', width: 300 } }
    assert.equal(openPadOn(PADS, s, 'right'), undefined)
    assert.equal(toggleSideBar(s, PADS, 'right').right.open, desk.id)
  })
})

describe('moving a pad and restoring its default side', () => {
  test('to the other side: it opens there (in the place of what was open), leaves its old side; back home drops the placement', () => {
    let s = togglePad(emptySideBars(), PADS, desk.id)
    s = togglePad(s, PADS, files.id)
    s = movePad(s, PADS, desk.id)
    assert.deepEqual(s.placement, { [desk.id]: 'left' })
    assert.equal(openPadOn(PADS, s, 'left')?.id, desk.id)
    assert.equal(openPadOn(PADS, s, 'right'), undefined)
    assert.equal(s.right.last, undefined, 'not the right side\'s "last" any more')
    assert.deepEqual(padsOn(PADS, s, 'left').map(p => p.id), [files.id, desk.id], 'by order: files (0) before the desk pad (10)')
    assert.equal(movePad(s, PADS, desk.id, 'left'), s, 'already there')
    s = restorePad(s, PADS, desk.id)
    assert.deepEqual(s.placement, {}, 'only non-default placements are kept')
    assert.equal(openPadOn(PADS, s, 'right')?.id, desk.id)
    assert.equal(restorePad(s, PADS, desk.id), s)
  })
})

describe('widths and reading the file', () => {
  test('widths are clamped; on screen the desks keep their room', () => {
    assert.equal(clampWidth(10), MIN_SIDEBAR_WIDTH)
    assert.equal(clampWidth(99999), MAX_SIDEBAR_WIDTH)
    assert.equal(setWidth(emptySideBars(), 'left', 512.4).left.width, 512)
    assert.equal(fitWidth(600, 2000), 600)
    assert.equal(fitWidth(1800, 2000), 2000 - MIN_DOCK_WIDTH)
    assert.equal(fitWidth(600, 1000, 400), 1000 - MIN_DOCK_WIDTH - 400)
    assert.equal(fitWidth(600, 300), MIN_SIDEBAR_WIDTH, 'never under the minimum')
  })

  test('garbage reads as closed side bars; unknown pads keep their ids, sides and states', () => {
    assert.deepEqual(readSideBars(undefined), emptySideBars())
    assert.deepEqual(readSideBars({ left: 3, right: { width: 'x', open: 7 }, placement: [], pads: 'no' }), emptySideBars())
    const raw = { left: { open: 'gone.pad', width: 250 }, right: { last: desk.id, width: 99999 }, placement: { 'gone.pad': 'left', [desk.id]: 'up' }, pads: { 'gone.pad': { a: 1 } } }
    const s = readSideBars(raw)
    assert.deepEqual(s, { left: { open: 'gone.pad', width: 250 }, right: { last: desk.id, width: MAX_SIDEBAR_WIDTH }, placement: { 'gone.pad': 'left' }, pads: { 'gone.pad': { a: 1 } } })
    assert.equal(emptySideBars().left.width, DEFAULT_SIDEBAR_WIDTH)
  })
})

describe('layout.json v3: a v2 file migrates intact', () => {
  const text = readFileSync(join(import.meta.dirname, 'fixtures', 'layout-v2-synthetic.json'), 'utf8')
  const SLOTS = ['slot-a', 'slot-b', 'slot-c', 'slot-d', 'slot-e']

  test('the synthetic v2 file (2 desks, 3 frames, a note, an empty pane, the drawer) reads as v3 with every desk, frame, pane and the drawer as they were', () => {
    const v2 = JSON.parse(text) as LayoutV2
    const out = migrateLayout(JSON.parse(text))!
    assert.equal(out.from, 2)
    assert.equal(out.migrated, false, 'no v1 backup: the v2 one is the caller\'s (from === 2)')
    assert.equal(out.layout.v, 4)
    assert.deepEqual(out.layout.desks, v2.desks, 'desks, frames and panes byte for byte')
    assert.deepEqual(out.layout.drawer, v2.drawer)
    assert.equal(out.layout.activeDesk, 'desk-2')
    assert.deepEqual(out.layout.sidebars, emptySideBars())
    assert.deepEqual(allPanelIds(out.layout).sort(), [...SLOTS, 'note:00mh1k2a3-0x1y', 'empty:00mh1k2d0-3ghi'].sort())
  })

  test('restored with every slot known: nothing orphaned, the desks as read; with a slot missing only that pane leaves the display', () => {
    const all = planRestore(JSON.parse(text), new Set(SLOTS))
    assert.deepEqual(all.orphaned, [])
    assert.equal(all.from, 2)
    assert.deepEqual(all.layout!.desks, (JSON.parse(text) as LayoutV2).desks)
    const some = planRestore(JSON.parse(text), new Set(SLOTS.filter(s => s !== 'slot-c')))
    assert.deepEqual(some.orphaned, ['slot-c'])
    assert.ok(!allPanelIds(some.layout!).includes('slot-c'))
    assert.deepEqual(some.layout!.desks[0]!.frames.views['frame-2'], undefined, 'its frame went with it')
    assert.deepEqual(some.layout!.sidebars, emptySideBars())
  })

  test('the v3 written from it reads back the same, with side bars, placements, global and per-desk pad states', () => {
    const v3 = migrateLayout(JSON.parse(text))!.layout
    v3.sidebars = movePad(togglePad(v3.sidebars, PADS, desk.id), PADS, global.id)
    v3.sidebars = { ...setWidth(v3.sidebars, 'left', 420), pads: { [global.id]: { frames: 'G' } } }
    v3.desks[1] = { ...v3.desks[1]!, pads: { [desk.id]: { frames: 'D2' } } }
    const written = JSON.parse(JSON.stringify(v3))
    assert.ok(isLayoutV4(written))
    const back = migrateLayout(written)!
    assert.equal(back.from, 4)
    assert.deepEqual(back.layout, v3)
    assert.deepEqual(back.layout.sidebars.placement, { [global.id]: 'left' })
    assert.equal(back.layout.sidebars.right.open, desk.id)
    assert.equal(back.layout.sidebars.left.open, global.id)
  })
})

describe('the per-panel pad', () => {
  test('is first on its strip: panel, desk, global', () => {
    const l = emptySideBars()
    assert.deepEqual(padsOn([global, desk, panel], l, 'right').map(p => p.id), [panel.id, desk.id, global.id])
  })

  test('its state is keyed by the panel inside the pad states and read back per pad', () => {
    assert.equal(panelPadKey(panel.id, 'p1'), 'frame-pads.panel@p1')
    const pads = { [global.id]: { a: 1 }, [panelPadKey(panel.id, 'p1')]: { b: 1 }, [panelPadKey(panel.id, 'p2')]: { b: 2 }, [panelPadKey(desk.id, 'p9')]: {} }
    assert.deepEqual(panelIdsOfPad(pads, panel.id), ['p1', 'p2'])
    assert.deepEqual(panelIdsOfPad(pads, global.id), [], 'a global pad id is not a prefix of itself without the @')
  })

  test('toggles, moves and restores like any pad', () => {
    const pads = [panel, desk, global]
    let l = togglePad(emptySideBars(), pads, panel.id)
    assert.equal(openPadOn(pads, l, 'right')?.id, panel.id)
    l = movePad(l, pads, panel.id)
    assert.equal(sideOf(l, panel), 'left')
    assert.equal(isMoved(l, panel), true)
    l = restorePad(l, pads, panel.id)
    assert.equal(sideOf(l, panel), 'right')
  })
})

describe('pads that follow their owner (ui.padsFollowFocus)', () => {
  const ALL = [panel, desk, global]
  const at = (panelId: string | undefined, deskId = 'd1'): PadOwners => ({ deskId, ...(panelId ? { panelId } : {}) })

  test('off (no owners): the open scoped pad stays shown whatever the panel or desk', () => {
    const s = togglePad(emptySideBars(), ALL, panel.id)
    assert.equal(shownPadOn(ALL, s, 'right')?.id, panel.id)
    assert.equal(s.following, undefined, 'the default behaviour writes no follow keys')
  })

  test('on: a panel pad shows only on the panel it was opened on, and comes back there', () => {
    let s = togglePadFollowing(emptySideBars(), ALL, panel.id, at('p1'))
    assert.deepEqual(s.following, [`${panel.id}@p1`])
    assert.equal(shownPadOn(ALL, s, 'right', at('p1'))?.id, panel.id)
    assert.equal(shownPadOn(ALL, s, 'right', at('p2')), undefined, 'another panel: the bar is closed')
    assert.equal(shownPadOn(ALL, s, 'right', at(undefined)), undefined, 'no focused panel: closed')
    s = togglePadFollowing(s, ALL, panel.id, at('p2'))
    assert.equal(shownPadOn(ALL, s, 'right', at('p2'))?.id, panel.id)
    s = togglePadFollowing(s, ALL, panel.id, at('p2'))
    assert.equal(shownPadOn(ALL, s, 'right', at('p2')), undefined, 'the icon closes it for this panel only')
    assert.equal(shownPadOn(ALL, s, 'right', at('p1'))?.id, panel.id)
    s = togglePadFollowing(s, ALL, panel.id, at('p1'))
    assert.equal(s.right.open, undefined, 'no owner left: the side closes')
    assert.equal(s.following, undefined)
  })

  test('on: a desk pad follows the desk; Ctrl+B and open act on the current desk', () => {
    let s = openPadFollowing(emptySideBars(), ALL, desk.id, at('p1', 'd1'))
    assert.equal(shownPadOn(ALL, s, 'right', at('p9', 'd1'))?.id, desk.id, 'any panel of the same desk')
    assert.equal(shownPadOn(ALL, s, 'right', at('p1', 'd2')), undefined)
    assert.equal(openPadFollowing(s, ALL, desk.id, at('p1', 'd1')), s, 'already shown: no-op')
    s = toggleSideBarFollowing(s, ALL, 'right', at(undefined, 'd2'))
    assert.equal(shownPadOn(ALL, s, 'right', at(undefined, 'd2'))?.id, desk.id, 'Ctrl+B reopens the last pad for this desk')
    s = toggleSideBarFollowing(s, ALL, 'right', at(undefined, 'd2'))
    assert.equal(shownPadOn(ALL, s, 'right', at(undefined, 'd2')), undefined)
    assert.equal(shownPadOn(ALL, s, 'right', at(undefined, 'd1'))?.id, desk.id)
  })

  test('on: global pads behave as before', () => {
    let s = togglePadFollowing(emptySideBars(), ALL, global.id, at('p1'))
    assert.equal(shownPadOn(ALL, s, 'right', at('p2', 'd2'))?.id, global.id)
    assert.equal(s.following, undefined)
    s = togglePadFollowing(s, ALL, global.id, at('p2'))
    assert.equal(s.right.open, undefined)
  })

  test('the follow keys survive a read; malformed entries are dropped', () => {
    const s = readSideBars({ following: ['frame-pads.panel@p1', 3, 'bad', 'frame-pads.panel@p1'] })
    assert.deepEqual(s.following, ['frame-pads.panel@p1'])
    assert.equal(readSideBars({}).following, undefined)
  })
})

/** The few DOM calls the header's context and the identity piece make; `writes` counts what touched the tree. */
let writes = 0
class El {
  parent: El | undefined
  nodes: (El | string)[] = []
  className = ''
  tabIndex = -1
  type = ''
  readonly dataset: Record<string, string> = {}
  readonly attributes = new Map<string, string>()
  readonly style = { setProperty: (): void => {} }
  readonly listeners = new Map<string, (ev: unknown) => void>()
  readonly tag: string
  private tip = ''
  constructor(tag: string) { this.tag = tag }
  get title(): string { return this.tip }
  set title(v: string) { writes++; this.tip = v }
  readonly classList = {
    add: (...c: string[]): void => { this.className = [this.className, ...c].filter(Boolean).join(' ') },
    remove: (...c: string[]): void => { this.className = this.className.split(' ').filter(x => !c.includes(x)).join(' ') },
    toggle: (c: string, on: boolean): void => { if (on) this.classList.add(c); else this.classList.remove(c) },
  }
  set innerHTML(_: string) { this.nodes = [] }
  get content(): { firstElementChild: El } { return { firstElementChild: new El('svg') } }
  cloneNode(): El { return new El(this.tag) }
  get textContent(): string { return this.nodes.map(n => (typeof n === 'string' ? n : n.textContent)).join('') }
  set textContent(v: string) { writes++; this.nodes = [v] }
  setAttribute(k: string, v: string): void { this.attributes.set(k, v) }
  removeAttribute(k: string): void { this.attributes.delete(k) }
  get children(): El[] { return this.nodes.filter((n): n is El => n instanceof El) }
  get firstElementChild(): El | undefined { return this.children[0] }
  addEventListener(type: string, fn: (ev: unknown) => void): void { this.listeners.set(type, fn) }
  append(...nodes: (El | string)[]): void { writes++; for (const n of nodes) { if (n instanceof El) n.parent = this; this.nodes.push(n) } }
  after(node: El): void { writes++; const p = this.parent!; node.parent = p; p.nodes.splice(p.nodes.indexOf(this) + 1, 0, node) }
  remove(): void { writes++; if (this.parent) this.parent.nodes.splice(this.parent.nodes.indexOf(this), 1); this.parent = undefined }
  get isConnected(): boolean { return true }
  find(cls: string): El | undefined {
    for (const n of this.nodes) {
      if (!(n instanceof El)) continue
      if (n.className.split(' ').includes(cls)) return n
      const deep = n.find(cls)
      if (deep) return deep
    }
    return undefined
  }
  querySelector(selector: string): El | null { return this.find(selector.slice(selector.lastIndexOf('.') + 1)) ?? null }
}

describe('a panel pad header: the agent\'s whole identity', async () => {
  ;(globalThis as { document?: unknown }).document = { body: new El('body'), createElement: (tag: string) => new El(tag), createElementNS: (_: string, tag: string) => new El(tag) }
  const { SideBars } = await import('../../app/renderer/sidebars.ts')
  const { padAgent } = await import('../../app/renderer/pad-identity.ts')

  const calls: string[] = []
  const gestures = {
    open: () => { calls.push('open') },
    peek: () => { calls.push('peek') },
    menu: (x: number, y: number) => { calls.push(`menu ${x},${y}`) },
  }
  const emblem = { name: 'Revisor', color: 'teal' as const, icon: 'eye' }
  function rig() {
    const state = { agent: true, name: 'god', emblem: undefined as typeof emblem | undefined }
    const head = new El('header')
    const title = new El('span')
    title.className = 'pad-title'
    head.append(title)
    const bars = Object.create(SideBars.prototype)
    bars.host = {
      deskName: () => 'Mesa',
      panelName: () => state.name,
      panelAgent: () => (state.agent ? padAgent({ kind: 'claude', name: state.name, seed: 's1', emblem: state.emblem }, gestures) : undefined),
    }
    const wrapper = {}
    bars.views = new Map([['k', { panelId: 's1', wrapper }]])
    bars.heads = new Map([[wrapper, head]])
    bars.contexts = new Map<object, string>()
    const paint = (): void => { bars.repaintPanel('s1') }
    const context = (text: string): void => { bars.contexts.set(wrapper, text); paint() }
    return { state, head, bars, paint, context }
  }
  const fire = (el: El, type: string, init: object = {}) => {
    const ev = { stopped: false, prevented: false, stopPropagation() { this.stopped = true }, preventDefault() { this.prevented = true }, ...init }
    el.listeners.get(type)?.(ev)
    return ev
  }

  test('an agent\'s panel draws the identity; the view\'s context comes before it as text', () => {
    const r = rig()
    r.paint()
    const who = r.head.find('pad-who')!
    assert.equal(who.tag, 'button')
    assert.ok(who.find('aid-view'))
    assert.equal(who.find('aid-name')!.textContent, 'god')
    assert.equal(who.title, 'claude: god')
    assert.equal(who.attributes.get('aria-label'), 'claude: god')
    r.context('3 rodando')
    assert.equal(r.head.find('pad-agent-context')!.textContent, '3 rodando · ')
    assert.equal(r.head.find('aid-name')!.textContent, 'god')
    assert.equal(r.head.nodes.length, 2, 'one context element after the title')
  })

  test('the same key touches nothing; a new emblem or name redraws', () => {
    const r = rig()
    r.paint()
    writes = 0
    r.paint()
    assert.equal(writes, 0)
    r.state.emblem = emblem
    r.paint()
    assert.equal(r.head.find('pad-who')!.title, 'claude, emblema Revisor: god')
    r.state.name = 'ana'
    r.paint()
    assert.equal(r.head.find('aid-name')!.textContent, 'ana')
    r.bars.repaintPanel('other')
    r.bars.repaintPanel()
    assert.equal(r.head.nodes.length, 2)
  })

  test('a shell keeps the text, and the same text twice touches nothing; shell and agent swap forms', () => {
    const r = rig()
    r.state.agent = false
    r.context('3 rodando')
    assert.equal(r.head.find('pad-context')!.textContent, '3 rodando · god')
    assert.equal(r.head.find('pad-who') === undefined, true)
    writes = 0
    r.paint()
    assert.equal(writes, 0)
    r.state.agent = true
    r.paint()
    assert.equal(r.head.find('pad-who') !== undefined, true)
    r.state.agent = false
    r.paint()
    assert.equal(r.head.find('pad-who') === undefined, true)
    assert.equal(r.head.find('pad-context')!.textContent, '3 rodando · god')
    assert.equal(r.head.nodes.length, 2)
  })

  test('click, Alt+click, right click and the keys call their gesture and nothing else', () => {
    const r = rig()
    r.paint()
    const who = r.head.find('pad-who')!
    const after = (type: string, init: object) => { calls.length = 0; return fire(who, type, init) }
    assert.equal(after('click', { altKey: false }).stopped, true)
    assert.deepEqual(calls, ['open'])
    after('click', { altKey: true })
    assert.deepEqual(calls, ['peek'])
    const menu = after('contextmenu', { clientX: 3, clientY: 4 })
    assert.deepEqual([calls, menu.stopped, menu.prevented], [['menu 3,4'], true, true])
    for (const key of ['Enter', ' ']) {
      const ev = after('keydown', { key })
      assert.deepEqual([ev.stopped, ev.prevented, calls.length], [true, false, 0], 'the button clicks by itself')
    }
    assert.equal(after('keydown', { key: 'Escape' }).stopped, false)
  })
})

test('a pad\'s counter that waits for the person wears the "com você" colour, halo included', () => {
  const css = readFileSync(join(import.meta.dirname, '../../app/renderer/styles.css'), 'utf8')
  assert.match(css, /^\.sb-badge\.waiting \{ background: var\(--x-alert\); color: var\(--x-alert-foreground\); \}/m)
  assert.match(css, /^\.sb-badge\.pip \{[^}]*box-shadow: 0 0 0 2px color-mix\(in srgb, var\(--x-alert\) 30%, transparent\); \}/m)
})

test('a panel pad\'s agent name stands out from the dim words around it', () => {
  const css = readFileSync(join(import.meta.dirname, '../../app/renderer/styles.css'), 'utf8')
  assert.match(css, /^\.pad-who \.aid-name \{ color: var\(--fg\); font-weight: 500; \}/m)
})
