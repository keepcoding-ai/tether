// The row of desks when a layout is loaded (app/renderer/desk-set.ts): what each pane that comes would make the window read
// again, every pane of it, is told once, with all of them there. The cost is counted, never timed. The real DeskSet runs over
// desks that only hold panes: a pane told is a pane that calls the host, as dockview's add event does.
import assert from 'node:assert/strict'
import { afterEach, before, beforeEach, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import type { DeskSet, DeskSetLayout } from '../../app/renderer/desk-set.ts'

const DESK = `
  const live = new Set()
  export const mounts = []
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

let lib: { DeskSet: typeof DeskSet; mounts: string[] }
const pageBefore = Object.getOwnPropertyDescriptor(globalThis, 'document')
before(async () => {
  const out = await build({
    stdin: { contents: `export { DeskSet } from './desk-set.ts'; export { mounts } from './desk.ts'`, resolveDir: fileURLToPath(new URL('../../app/renderer', import.meta.url)), loader: 'ts' },
    bundle: true, write: false, platform: 'browser', format: 'esm', loader: { '.svg': 'text' }, logLevel: 'silent',
    plugins: [{ name: 'desk', setup(b) {
      b.onResolve({ filter: /^\.\/desk\.ts$/ }, () => ({ path: 'desk', namespace: 'desk' }))
      b.onLoad({ filter: /.*/, namespace: 'desk' }, () => ({ contents: DESK }))
    } }],
  })
  lib = (await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0]!.contents).toString('base64')}`)) as typeof lib
})

const element = (): object => ({ className: '', dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, append() {}, remove() {}, addEventListener() {}, toggleAttribute() {}, getAttribute: () => null, setAttribute() {} })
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

let told: number[]
const open = (): DeskSet => {
  told = []
  lib.mounts.length = 0
  const set: DeskSet = new lib.DeskSet(element() as HTMLElement, {
    deskHost: () => ({ onPanelsChange: () => { told.push(set.panels.length) } }) as never,
    onDesksChange: () => {}, onSwitch: () => {}, paneOptions: (p) => p as never,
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
