// The row of desks when a layout is loaded (app/renderer/desk-set.ts): what each pane that comes would make the window read
// again, every pane of it, is told once, with all of them there. The cost is counted, never timed. The real DeskSet runs over
// desks that only hold panes: a pane told is a pane that calls the host, as dockview's add event does.
import assert from 'node:assert/strict'
import { afterEach, before, beforeEach, describe, test } from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import type { DeskSet, DeskSetLayout } from '../../app/renderer/desk-set.ts'

const DESK = `
  const live = new Set()
  export const mounts = []
  export const forget = () => { live.clear(); mounts.length = 0 }
  export const deskHolding = id => { for (const d of live) if (d.getPanel(id)) return d }
  export const transferPanel = () => true, transferFrame = () => true
  export class Desk {
    #panes = new Map()
    constructor(element, host) { this.element = element; this.host = host; live.add(this) }
    get panels() { return [...this.#panes.values()] }
    get activePanel() { return this.panels[0] }
    getPanel(id) { return this.#panes.get(id) }
    addPanel(o) { const p = { id: o.id, title: o.title, params: o.params }; this.#panes.set(o.id, p); this.host.onPanelsChange(); return p }
    removePanel(p) { this.#panes.delete(p.id); this.host.onPanelsChange() }
    fromEmpty() {}
    fromJSON(d) { mounts.push(d.id); this.saved = d; for (const v of Object.values(d.frames.views)) for (const p of Object.values(v.panels)) this.addPanel(p) }
    toJSON() { return { frames: this.saved?.frames ?? { views: {} } } }
    dispose() { live.delete(this) }
  }`

let lib: { DeskSet: typeof DeskSet; mounts: string[]; forget(): void }
const pageBefore = Object.getOwnPropertyDescriptor(globalThis, 'document')
before(async () => {
  const out = await build({
    stdin: { contents: `export { DeskSet } from './desk-set.ts'; export { mounts, forget } from './desk.ts'`, resolveDir: fileURLToPath(new URL('../../app/renderer', import.meta.url)), loader: 'ts' },
    bundle: true, write: false, platform: 'browser', format: 'esm', loader: { '.svg': 'text' }, logLevel: 'silent',
    plugins: [{ name: 'desk', setup(b) {
      b.onResolve({ filter: /^\.\/desk\.ts$/ }, () => ({ path: 'desk', namespace: 'desk' }))
      b.onLoad({ filter: /.*/, namespace: 'desk' }, () => ({ contents: DESK }))
    } }],
  })
  lib = (await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0]!.contents).toString('base64')}`)) as typeof lib
})

const element = (): object => ({ textContent: '', title: '', className: '', dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, append() {}, remove() {}, addEventListener() {}, toggleAttribute() {}, getAttribute: () => null, setAttribute() {} })
beforeEach(() => { Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: element, createTextNode: element } }) })
afterEach(() => { if (pageBefore) Object.defineProperty(globalThis, 'document', pageBefore); else Reflect.deleteProperty(globalThis, 'document') })

const pane = (id: string): object => ({ id, title: `Agente ${id}`, params: { slotId: id } })
const layoutOf = (desks: number, each: number): DeskSetLayout => ({
  activeDesk: 'd1',
  desks: Array.from({ length: desks }, (_, d) => ({
    id: `d${d}`, name: `Mesa ${d}`, color: 'blue',
    frames: { grid: {}, views: { f1: { panels: Object.fromEntries(Array.from({ length: each }, (_, i) => [`p${d}-${i}`, pane(`p${d}-${i}`)])) } } },
  })),
} as unknown as DeskSetLayout)

let told: number[], ready: string[]
const open = (): DeskSet => {
  told = []
  ready = []
  lib.forget()
  const set: DeskSet = new lib.DeskSet(element() as HTMLElement, {
    deskHost: () => ({ onPanelsChange: () => { told.push(set.panels.length) } }) as never,
    onDesksChange: () => {}, onSwitch: () => {}, onDeskMounted: (d) => { ready.push(String(d.panels[0]?.id)) }, paneOptions: (p) => p as never,
  }, {} as never)
  return set
}

describe('a layout loaded', () => {
  test('1000 panes in 50 desks: told once, when every one of them is there', () => {
    const set = open()
    set.load(layoutOf(50, 20))
    assert.equal(set.panels.length, 1000)
    assert.deepEqual(told, [1000])
  })

  test('after it, each pane that comes or goes is told, as before; and a load that fails half way does not leave the desks silent', () => {
    const set = open()
    set.load(layoutOf(2, 1))
    set.addPanel(pane('x') as never)
    set.removePanel(set.getPanel('x')!)
    assert.deepEqual(told, [2, 3, 2])
    assert.throws(() => set.load({ desks: [{ id: 'd1', name: 'x' }], activeDesk: 'd1' } as never))
    told = []
    set.desk('d1')!.addPanel(pane('y') as never)
    assert.equal(told.length, 1)
  })
})

describe('a layout loaded with only the desk in front (a screen afar)', () => {
  const afar = (desks: number, each: number): DeskSet => { const set = open(); set.load(layoutOf(desks, each), true); return set }

  test('1000 panes in 50 desks: one desk is mounted, and where every pane is, its title and how many there are is known with no other', () => {
    const set = afar(50, 20)
    assert.deepEqual([lib.mounts, set.activeDeskId, set.panels.length], [['d1'], 'd1', 20])
    assert.equal(set.panes.length, 1000)
    assert.deepEqual(new Set(set.panes.map(p => set.deskOf(p.id))).size, 50)
    assert.deepEqual([set.paneFacts('p49-3')?.title, set.paneFacts('p49-3')?.params, set.paneFacts('no')], ['Agente p49-3', { slotId: 'p49-3' }, undefined])
    assert.deepEqual([set.panesOf('d7').length, set.has('d7'), set.isWaiting('d7'), set.mountedPanel('p7-0')], [20, true, true, undefined])
    assert.deepEqual(set.toJSON().desks.map(d => Object.keys(d.frames.views.f1!.panels).length), Array(50).fill(20), 'what is kept of the screen has them all')
    assert.deepEqual([lib.mounts, told], [['d1'], [20]])
  })

  test('going to a desk mounts that one alone, once, and its panes are told once', () => {
    const set = afar(50, 20)
    set.switchTo('d9')
    set.switchTo('d1')
    set.switchTo('d9')
    assert.deepEqual([lib.mounts, set.activeDeskId, set.active.panels.length], [['d1', 'd9'], 'd9', 20])
    assert.deepEqual([told, ready], [[20, 40], ['p1-0', 'p9-0']])
    assert.equal(set.panes.length, 1000, 'none is counted twice')
  })

  test('whoever asks for a pane itself gets it: its desk is mounted, and the one in front stays', () => {
    const set = afar(50, 20)
    assert.equal(set.getPanel('p30-5')?.id, 'p30-5')
    assert.deepEqual([lib.mounts, set.activeDeskId], [['d1', 'd30'], 'd1'])
    assert.equal(set.getPanel('nowhere'), undefined)
    assert.equal(lib.mounts.length, 2)
  })

  test('the PC changed its desks: one not opened holds the news and is not mounted; one that left is gone', () => {
    const set = afar(4, 2)
    const now = layoutOf(4, 3)
    set.refreshWaiting(now)
    set.setRow([{ id: 'd0', name: 'Outro nome', color: 'blue', asleep: true }, { id: 'd1', name: 'Mesa 1', color: 'blue' }, { id: 'd2', name: 'Mesa 2', color: 'blue' }] as never)
    assert.deepEqual([set.panesOf('d0').length, set.panesOf('d1').length, set.has('d3'), set.deskOf('p3-0')], [3, 2, false, undefined])
    assert.equal(set.toJSON().desks[0]!.name, 'Outro nome')
    set.setRow([{ id: 'd0', name: 'Outro nome', color: 'blue' }, { id: 'd1', name: 'Mesa 1', color: 'blue' }] as never)
    assert.equal('asleep' in set.toJSON().desks[0]!, false, 'awake again')
    assert.deepEqual(lib.mounts, ['d1'])
    set.switchTo('d0')
    assert.equal(set.active.panels.length, 3)
  })

  test('on the PC the same load mounts every desk at once, in the order of the row', () => {
    const set = open()
    set.load(layoutOf(5, 1))
    assert.deepEqual(lib.mounts, ['d0', 'd1', 'd2', 'd3', 'd4'])
  })
})

test('main.ts opens so afar alone, and what it draws or searches at each change reads the panes with no desk mounted for it', () => {
  const main = readFileSync(new URL('../../app/renderer/main.ts', import.meta.url), 'utf8')
  assert.ok(main.includes('desks.load(deskSetLayout(result.layout), afar !== undefined)'))
  for (const name of ['paneSources', 'deskPanes', 'deskViews', 'treeFactsOf', 'liveSearchableTabs', 'deskTree', 'savedFrameTabs', 'livePanelMap', 'agentPanes', 'agentPaneFor', 'closedSessions', 'drawerAttention', 'placeOf', 'describePane', 'retitle', 'updateHint']) {
    const from = main.indexOf(`\nfunction ${name}(`)
    assert.ok(from > 0, name)
    const body = main.slice(from, main.indexOf('\n}', from))
    assert.doesNotMatch(body, /findPanel\(|desks\.(desk|getPanel|frameOf)\(|allPanels\(|drawer\.desk/, name)
  }
})
