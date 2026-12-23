// An extension's foot under a pane's terminal (`TetherUi.panes.setFoot`): the real TerminalPanel (app/renderer/panel.ts) and the
// real PaneFeet (app/renderer/pane-feet.ts), wired as main.ts wires them, on the stand-in page (channel-dom.ts) with a stand-in
// xterm. The test says when a pane is on screen. What the terminal's refit and the browser's focus do is for the real app.
import { beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import type { Plugin } from 'esbuild'
import { FakeElement, loadView, page } from './support/channel-dom.ts'
import { PaneFeet } from '../../app/renderer/pane-feet.ts'
import type { PaneFoot } from '../../app/renderer/ext-api.ts'

interface Panel {
  readonly element: FakeElement
  slotId: string
  init(p: unknown): void
  dispose(): void
  focus(): void
  syncFoot(): void
  lend(notice: FakeElement, lost: () => void): FakeElement
  takeBack(): void
}

const stubs: Plugin = {
  name: 'xterm',
  setup(b) {
    b.onResolve({ filter: /^@xterm\// }, a => ({ path: a.path, namespace: 'xterm' }))
    b.onLoad({ filter: /.*/, namespace: 'xterm' }, () => ({ contents: `
      const none = () => ({ dispose() {} })
      export class Terminal {
        options = {}; cols = 80; rows = 24; unicode = {}; parser = { registerOscHandler: none }
        loadAddon() {} registerLinkProvider = none; onData = none; attachCustomKeyEventHandler() {} write() {} writeln() {} refresh() {} resize() {}
        open(host) { this.element = document.createElement('div'); this.element.className = 'xterm'; host.append(this.element) }
        focus() { this.element?.focus() }
        dispose() { this.element?.remove() }
      }
      export class Unicode11Addon {}
      export class WebglAddon {}
      export class LigaturesAddon {}` }))
    b.onResolve({ filter: /^\.\/action-bar\.ts$/ }, () => ({ path: 'bar', namespace: 'bar' }))
    b.onLoad({ filter: /.*/, namespace: 'bar' }, () => ({ contents: `
      export const createActionBar = () => ({ element: document.createElement('div'), refresh() {}, dispose() {} })` }))
    b.onResolve({ filter: /^\.\/terminal-theme\.ts$/ }, () => ({ path: 'theme', namespace: 'theme' }))
    b.onLoad({ filter: /.*/, namespace: 'theme' }, () => ({ contents: `
      export class TerminalAddons { setVisible() {} start() {} update() {} dispose() {} }
      export const applyAppearance = () => {}, loadTerminalFonts = async () => {}, terminalFontsLoaded = () => true` }))
  },
}

/** The visibility reports, by the element each one watches. */
const watched = new Map<FakeElement, Set<(entries: unknown[]) => void>>()
class Intersection {
  private el: FakeElement | undefined
  private readonly fn: (entries: unknown[]) => void
  constructor(fn: (entries: unknown[]) => void) { this.fn = fn }
  observe(el: FakeElement): void { this.el = el; watched.set(el, (watched.get(el) ?? new Set()).add(this.fn)) }
  disconnect(): void { if (this.el) watched.get(this.el)?.delete(this.fn) }
}
/** The pane comes on screen or leaves it: every report under it hears, and hiding waits its delay. */
function show(p: Panel, on: boolean): void {
  for (const [el, fns] of [...watched]) if (p.element.contains(el)) for (const fn of [...fns]) fn([{ isIntersecting: on, boundingClientRect: { width: on ? 9 : 0, height: on ? 9 : 0 } }])
  if (!on) mock.timers.tick(1000)
}

Object.assign(globalThis, { location: { search: '' }, IntersectionObserver: Intersection })
const { TerminalPanel } = await loadView<{ TerminalPanel: new (host: unknown) => Panel }>('app/renderer/panel.ts', [stubs])
Object.assign(globalThis.window, { tether: { request: () => new Promise(() => {}), notice() {}, panelVisible() {} } })
// The page stand-in tells nobody of a focus: here it bubbles, as the browser's does.
const plainFocus = FakeElement.prototype.focus
FakeElement.prototype.focus = function (this: FakeElement): void { plainFocus.call(this); if (page.activeElement === this) this.fire('focusin') }

const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)) }

/** main.ts's wiring: the panels by id, the feet, and which pane is the current one. */
class House {
  panels = new Map<string, Panel>()
  apis = new Map<string, { isActive: boolean; fire(): void }>()
  current: string | undefined
  renaming = false
  face: { mount(host: FakeElement): { focus(): void; dispose(): void } } | undefined
  feet = new PaneFeet({ hasTerminal: id => this.panels.has(id), changed: id => this.panels.get(id)?.syncFoot() })
  private readonly host = {
    getSlot: () => undefined, getStartError: () => undefined, isStartPending: () => false, isDaemonReady: () => false,
    getScheme: () => 'dark', getAppearance: () => ({ font: 'x', scrollback: 10 }), queuePosition: () => undefined,
    fontsReady: async () => {}, daemonReady: async () => {}, tabEntries: () => [], onKey: () => false,
    renameHoldsKeyboard: () => this.renaming,
    faceOf: () => this.face,
    footOf: (id: string) => this.feet.of(id),
    isCurrentPane: (id: string) => this.current === id,
    onGone: (id: string) => { queueMicrotask(() => { if (!this.panels.has(id)) this.feet.forget(id) }) },
  }

  /** A pane is born, on screen. */
  async open(id: string, params: Record<string, unknown> = {}): Promise<Panel> {
    const p = new TerminalPanel(this.host)
    const heard: Array<(e: { isActive: boolean }) => void> = []
    const api = {
      id, isActive: false, onDidParametersChange: () => ({ dispose() {} }),
      onDidActiveChange: (fn: (e: { isActive: boolean }) => void) => { heard.push(fn); return { dispose() {} } },
      fire: () => { for (const fn of heard) fn({ isActive: api.isActive }) },
    }
    page.body.append(p.element)
    p.init({ api, params: { slotId: id, ...params } })
    this.panels.set(id, p)
    this.apis.set(id, api)
    await settle()
    show(p, true)
    await settle()
    return p
  }
  /** The person goes to a pane; `tab`: the one she leaves was in front of it, so one hides and the other shows. */
  async go(id: string, tab = false): Promise<void> {
    const before = this.current
    this.current = id
    for (const [k, api] of this.apis) if (api.isActive !== (k === id)) { api.isActive = k === id; api.fire() }
    if (tab && before) show(this.panels.get(before)!, false)
    await settle()
    if (tab) show(this.panels.get(id)!, true)
    await settle()
  }
  close(id: string): void {
    const p = this.panels.get(id)!
    p.dispose(); p.element.remove(); this.panels.delete(id); this.apis.delete(id)
  }
}

/** A foot with one field, and what was asked of it. */
function box(name = 'foot'): PaneFoot & { log: string[] } {
  const log: string[] = []
  return {
    log,
    mount(host, paneId) {
      log.push(`mount ${paneId}`)
      const field = page.createElement('textarea')
      field.className = name
      ;(host as unknown as FakeElement).append(field)
      return { focus() { field.focus() }, dispose() { log.push('dispose') } }
    },
  }
}
const hostOf = (p: Panel): FakeElement | null => p.element.querySelector('.panel-foot')
/** Who has the keyboard: 'xterm', the class of a foot's field, or nobody on the page. */
const keyboard = (): string => (page.activeElement?.isConnected ? page.activeElement.className : 'none')
const clickTerminal = (p: Panel): void => { const x = p.element.querySelector('.xterm')!; x.fire('pointerdown'); x.focus() }
const placed = async (h: House, p: Panel, foot: PaneFoot, ext = 'issues'): Promise<void> => {
  assert.equal(h.feet.set(ext, p.slotId, foot), true)
  show(p, true)
  await settle()
}

let h: House
beforeEach(() => {
  mock.timers.reset()
  mock.timers.enable({ apis: ['setTimeout'] })
  page.body.replaceChildren(); page.activeElement = null; watched.clear()
  h = new House()
})

describe('placing, replacing and taking away', () => {
  test('the foot stands after the terminal; `undefined` takes it away', async () => {
    const p = await h.open('a')
    const foot = box()
    await placed(h, p, foot)
    assert.deepEqual(p.element.children.map(c => c.className), ['panel-details', 'panel-body', 'panel-foot'])
    assert.deepEqual(foot.log, ['mount a'])
    assert.equal(h.feet.set('issues', 'a', undefined), true)
    assert.ok(hostOf(p) === null)
    assert.deepEqual(foot.log, ['mount a', 'dispose'])
    assert.equal(h.feet.set('issues', 'a', undefined), true, 'nothing to take away is no error')
  })

  test('a second foot of the same extension replaces the first, even the same object', async () => {
    const p = await h.open('a')
    const one = box('one'), two = box('two')
    await placed(h, p, one)
    await placed(h, p, two)
    assert.deepEqual(one.log, ['mount a', 'dispose'])
    assert.deepEqual(p.element.querySelectorAll('.panel-foot textarea').map(e => e.className), ['two'])
    await placed(h, p, two)
    assert.deepEqual(two.log, ['mount a', 'dispose', 'mount a'])
  })

  test("another extension's foot is neither replaced nor taken away; a pane that does not exist answers false", async () => {
    const p = await h.open('a')
    const foot = box()
    await placed(h, p, foot)
    assert.equal(h.feet.set('other', 'a', box('theirs')), false)
    assert.equal(h.feet.set('other', 'a', undefined), false)
    assert.deepEqual(foot.log, ['mount a'])
    assert.equal(h.feet.set('issues', 'nobody', box()), false)
  })

  test("the extension goes: its feet go, the other's stays", async () => {
    const a = await h.open('a'), b = await h.open('b')
    const mine = box(), theirs = box('theirs')
    await placed(h, a, mine)
    await placed(h, b, theirs, 'other')
    h.feet.removeOwner('issues')
    assert.ok(hostOf(a) === null)
    assert.deepEqual(mine.log, ['mount a', 'dispose'])
    assert.deepEqual(theirs.log, ['mount b'])
  })

  test('the pane closes: the foot goes and does not come back with the pane; moved, it does', async () => {
    const foot = box()
    await placed(h, await h.open('a'), foot)
    h.close('a')
    const moved = await h.open('a') // born in the same go
    assert.ok(hostOf(moved) !== null)
    assert.deepEqual(foot.log, ['mount a', 'dispose', 'mount a'])
    h.close('a')
    await settle()
    assert.equal(h.feet.of('a'), undefined)
    assert.ok(hostOf(await h.open('a')) === null)
    assert.deepEqual(foot.log, ['mount a', 'dispose', 'mount a', 'dispose'])
  })

  test('off screen the view goes, and it is mounted again when the pane shows', async () => {
    const p = await h.open('a')
    const foot = box()
    await placed(h, p, foot)
    show(p, false)
    assert.deepEqual(foot.log, ['mount a', 'dispose'])
    show(p, true)
    assert.deepEqual(foot.log, ['mount a', 'dispose', 'mount a'])
  })

  test('the peek card borrows the terminal: the foot stays in the tab, and the terminal comes back above it', async () => {
    const p = await h.open('a')
    await placed(h, p, box())
    const notice = page.createElement('div')
    const body = p.lend(notice, () => {})
    assert.ok(body.querySelector('.panel-foot') === null)
    page.body.append(body)
    p.focus()
    assert.equal(keyboard(), 'xterm', 'the card asks for the terminal')
    notice.remove()
    p.takeBack()
    assert.deepEqual(p.element.children.map(c => c.className), ['panel-details', 'panel-body', 'panel-foot'])
    p.focus()
    assert.equal(keyboard(), 'foot', 'the card did not change who had it in the tab')
  })
})

describe('the keyboard', () => {
  test('placed on the active pane, the foot takes it; a click gives it to the terminal', async () => {
    const p = await h.open('a')
    await h.go('a')
    assert.equal(keyboard(), 'xterm')
    await placed(h, p, box())
    assert.equal(keyboard(), 'foot')
    clickTerminal(p)
    p.focus()
    assert.equal(keyboard(), 'xterm')
  })

  test('back to the tab, it goes to the last of the two that had it', async () => {
    const a = await h.open('a')
    await h.open('b')
    await h.go('a')
    await placed(h, a, box())
    await h.go('b', true)
    assert.equal(keyboard(), 'xterm')
    await h.go('a', true)
    assert.equal(keyboard(), 'foot')
    clickTerminal(a)
    await h.go('b', true)
    await h.go('a', true)
    assert.equal(keyboard(), 'xterm')
    assert.ok(a.element.contains(page.activeElement))
    hostOf(a)!.querySelector('.foot')!.focus()
    await h.go('b', true)
    await h.go('a', true)
    assert.equal(keyboard(), 'foot')
  })

  test('placed on a pane that is not active it takes nothing, and has it when the person goes there', async () => {
    const a = await h.open('a'), b = await h.open('b')
    await h.go('b')
    await placed(h, a, box())
    assert.ok(b.element.contains(page.activeElement))
    await h.go('a')
    assert.equal(keyboard(), 'foot')
  })

  test('the active pane of a desk that is not the place in use (the drawer is) is not active', async () => {
    const a = await h.open('a'), drawer = await h.open('drawer')
    await h.go('a')
    h.current = 'drawer'
    drawer.focus()
    await placed(h, a, box())
    assert.ok(drawer.element.contains(page.activeElement))
  })

  test('a rename that has the keyboard keeps it', async () => {
    const p = await h.open('a')
    await h.go('a')
    h.renaming = true
    await placed(h, p, box())
    assert.equal(keyboard(), 'xterm')
  })

  test('taken away with the keyboard in it, the terminal has it; without, the focus stays where it is', async () => {
    const p = await h.open('a')
    await h.go('a')
    await placed(h, p, box())
    h.feet.set('issues', 'a', undefined)
    assert.equal(keyboard(), 'xterm')
    await placed(h, p, box())
    const elsewhere = page.createElement('input')
    elsewhere.className = 'elsewhere'
    page.body.append(elsewhere)
    elsewhere.focus()
    h.feet.set('issues', 'a', undefined)
    assert.equal(keyboard(), 'elsewhere')
  })

  test('with a face over the terminal, the foot that had the keyboard keeps it when the pane shows again', async () => {
    h.face = { mount(host) { const f = page.createElement('div'); f.className = 'face'; host.append(f); return { focus() { f.focus() }, dispose() {} } } }
    const p = await h.open('a', { face: 'direct' })
    await h.go('a')
    assert.equal(keyboard(), 'face')
    await placed(h, p, box())
    show(p, false)
    show(p, true)
    assert.equal(keyboard(), 'foot')
    p.element.querySelector('.face')!.focus()
    show(p, false)
    show(p, true)
    assert.equal(keyboard(), 'face')
  })
})

describe('an extension that throws', () => {
  test('in mount: the panel goes on, with the keyboard in the terminal', async t => {
    const error = t.mock.method(console, 'error', () => {})
    const p = await h.open('a')
    await h.go('a')
    await placed(h, p, { mount(host) { (host as unknown as FakeElement).append(page.createElement('p')); throw new Error('no') } })
    assert.equal(error.mock.callCount(), 1)
    assert.equal(hostOf(p)!.childElementCount, 0)
    assert.equal(keyboard(), 'xterm')
    page.activeElement = null
    p.focus()
    assert.equal(keyboard(), 'xterm')
  })

  test('in focus and in dispose: the foot goes all the same', async t => {
    const error = t.mock.method(console, 'error', () => {})
    const p = await h.open('a')
    await h.go('a')
    await placed(h, p, { mount: () => ({ focus() { throw new Error('no') }, dispose() { throw new Error('no') } }) })
    assert.equal(h.feet.set('issues', 'a', undefined), true)
    assert.ok(hostOf(p) === null)
    assert.equal(error.mock.callCount(), 2)
  })
})
