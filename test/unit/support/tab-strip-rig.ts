// The real strip (TabStripActions, app/renderer/tab-strip.ts) under plain Node, on a DOM with the few calls it makes.
// There is no layout here: each tab has the width the test gives it, and the rig follows the rule styles.css must give
// (a tab keeps its natural width; only one with `.tab-alone` shrinks, down to its least). It proves what the strip
// decides, when, and what it writes. That the CSS does give those widths is only proven in the app.
import { registerHooks } from 'node:module'

/** The widths of what shares the row with the tabs. */
export const MORE = 40

type Listener = (ev: unknown) => void
interface Rec { type: string; target: Node; addedNodes: Node[]; removedNodes: Node[] }

/** What the strip wrote in the DOM since the last `reset()`. */
const writes: string[] = []
/** The records the strip's MutationObserver would get. */
let records: Rec[] = []
let observing = false
let filter: readonly string[] = []
let onMutations: ((records: Rec[]) => void) | undefined
let onResize: (() => void) | undefined
let frames: (() => void)[] = []

const record = (type: string, target: Node, addedNodes: Node[] = [], removedNodes: Node[] = []): void => {
  if (observing) records.push({ type, target, addedNodes, removedNodes })
}

class Node {
  parentElement: El | null = null
  contains(n: unknown): boolean { return n === this }
}

class Text extends Node {
  private value: string
  constructor(value: string) { super(); this.value = value }
  get data(): string { return this.value }
  set data(v: string) { this.value = v; writes.push(`text ${v}`); record('characterData', this) }
}

class El extends Node {
  readonly tag: string
  className = ''
  type = ''
  readonly dataset: Record<string, string> = {}
  readonly childNodes: Node[] = []
  private readonly attributes = new Map<string, string>()
  private readonly classes = new Set<string>()
  private isHidden = false
  constructor(tag: string) { super(); this.tag = tag }

  readonly classList = {
    contains: (c: string): boolean => this.classes.has(c),
    toggle: (c: string, on: boolean): void => {
      if (on) this.classes.add(c); else this.classes.delete(c)
      writes.push(`${this.dataset.tab ?? this.className} ${on ? '+' : '-'}${c}`)
      if (filter.includes('class')) record('attributes', this)
    },
  }
  get hidden(): boolean { return this.isHidden }
  set hidden(v: boolean) { this.isHidden = v; writes.push(`${this.className} hidden=${v}`) }
  get title(): string { return this.getAttribute('title') ?? '' }
  set title(v: string) { this.setAttribute('title', v) }
  getAttribute(k: string): string | null { return this.attributes.get(k) ?? null }
  setAttribute(k: string, v: string): void { this.attributes.set(k, v); writes.push(`${this.className} ${k}=${v}`) }

  override contains(n: unknown): boolean { return n === this || this.childNodes.some(c => c.contains(n)) }
  append(...nodes: Node[]): void { for (const n of nodes) this.put(n, this.childNodes.length) }
  replaceChildren(...nodes: Node[]): void { this.childNodes.length = 0; this.append(...nodes) }
  after(...nodes: Node[]): void {
    const parent = this.parentElement!
    for (const n of nodes) if (n instanceof El) n.remove()
    let at = parent.childNodes.indexOf(this) + 1
    for (const n of nodes) parent.put(n, at++)
  }
  remove(): void {
    const parent = this.parentElement
    if (!parent) return
    parent.childNodes.splice(parent.childNodes.indexOf(this), 1)
    this.parentElement = null
    record('childList', parent, [], [this])
  }
  private put(n: Node, at: number): void {
    this.childNodes.splice(at, 0, n)
    n.parentElement = this
    writes.push(`${this.className || this.tag} gets a child`)
    record('childList', this, [n])
  }
  get previousElementSibling(): Node | null {
    const all = this.parentElement?.childNodes ?? []
    return all[all.indexOf(this) - 1] ?? null
  }
  private all(): El[] { return this.childNodes.flatMap(c => (c instanceof El ? [c, ...c.all()] : [])) }
  closest(selector: string): El | null {
    if (selector !== '.dv-tabs-and-actions-container') throw new Error(`selector not simulated: ${selector}`)
    for (let e: El | null = this; e; e = e.parentElement) if (e.className === selector.slice(1)) return e
    return null
  }
  querySelector(selector: string): El | null {
    if (selector === '.dv-tabs-container') return this.all().find(e => e.className === 'dv-tabs-container') ?? null
    if (selector === '[data-slot]') return this.all().find(e => e.dataset.slot !== undefined) ?? null
    throw new Error(`selector not simulated: ${selector}`)
  }
  querySelectorAll(selector: string): El[] {
    if (selector !== '.dv-tabs-container > .dv-tab') throw new Error(`selector not simulated: ${selector}`)
    return this.all().filter(e => e.className === 'dv-tab' && e.parentElement?.className === 'dv-tabs-container')
  }
  addEventListener(_type: string, _fn: Listener): void {}
  focus(): void {}
}

/** dockview's tab list, with the widths of the test. */
class List extends El {
  /** The room for the tabs and the "+N". */
  room = 0
  more: El | undefined
  /** Every time the strip measured, the tabs that could shrink then. */
  readonly measured: string[][] = []
  tabs(): Tab[] { return this.childNodes.filter((n): n is Tab => n instanceof Tab) }
  get clientWidth(): number { return this.room - (this.more && !this.more.hidden ? MORE : 0) }
  /** The widths on screen: each tab its own, and one that may shrink takes what is missing, down to its least. */
  widths(): Map<string, number> {
    const shown = this.tabs().filter(t => !t.classList.contains('tab-hidden'))
    let missing = Math.max(0, shown.reduce((sum, t) => sum + t.natural, 0) - this.clientWidth)
    return new Map(shown.map(t => {
      const cut = t.classList.contains('tab-alone') ? Math.min(missing, t.natural - t.least) : 0
      missing -= cut
      return [t.id, t.natural - cut]
    }))
  }
  get scrollWidth(): number {
    this.measured.push(this.tabs().filter(t => t.classList.contains('tab-alone')).map(t => t.id))
    return Math.max(this.clientWidth, [...this.widths().values()].reduce((a, b) => a + b, 0))
  }
}

class Tab extends El {
  readonly id: string
  natural: number
  readonly least: number
  constructor(id: string, natural: number, least: number) {
    super('div')
    this.id = id; this.natural = natural; this.least = least
    this.className = 'dv-tab'
    this.dataset.tab = id
    const inner = new El('div')
    inner.className = 'tether-tab'
    inner.dataset.slot = id
    this.append(inner)
  }
}

const g = globalThis as unknown as Record<string, unknown>
g.document = { createElement: (tag: string) => new El(tag), createTextNode: (v: string) => new Text(v), activeElement: null }
g.requestAnimationFrame = (fn: () => void) => frames.push(fn)
g.cancelAnimationFrame = () => {}
g.MutationObserver = class {
  constructor(fn: (records: Rec[]) => void) { onMutations = fn }
  observe(_target: unknown, options: { attributeFilter: string[] }): void { observing = true; filter = options.attributeFilter }
  takeRecords(): Rec[] { const r = records; records = []; return r }
  disconnect(): void { observing = false }
}
g.ResizeObserver = class {
  constructor(fn: () => void) { onResize = fn }
  observe(): void {}
  disconnect(): void {}
}
/** The options the strip gave its action bar last, and the preset the fake bar answers (the real one resolves it: action-bar.ts). */
export const barSeen: { options?: Record<string, unknown>; preset: readonly unknown[] } = { preset: [] }
g.__tabStripRig = { icon: () => new El('svg'), bar: (o: Record<string, unknown>) => { barSeen.options = o; return { element: Object.assign(new El('div'), { querySelector: () => null }), refresh() {}, changed() {}, fit() {}, preset: () => barSeen.preset, dispose() {} } } }

registerHooks({
  resolve: (specifier, context, next) => {
    if (!context.parentURL?.endsWith('/app/renderer/tab-strip.ts')) return next(specifier, context)
    // The strip's own logic is under test, not the icons nor the action bar (which needs a real window).
    if (specifier === './icons.ts') return { url: 'data:text/javascript,export const icon = globalThis.__tabStripRig.icon; export const ICON_NAMES = []', shortCircuit: true }
    if (specifier === './action-bar.ts') return { url: 'data:text/javascript,export const barStats = { tabFits: 0 }; export const createActionBar = o => globalThis.__tabStripRig.bar(o)', shortCircuit: true }
    return next(specifier, context)
  },
})
interface Strip { element: El; init(params: unknown): void; hiddenIds(): readonly string[]; dispose(): void }
// Not a literal: the strip imports the icons, which the root typecheck does not have.
const mod = await import(new URL('../../../app/renderer/tab-strip.ts', import.meta.url).href) as {
  TabStripActions: new (host: unknown) => Strip
  remeasureTabStrips?: () => void
}

/** The strips on screen measure again (what the core asks when every tab changes width at once). */
export const remeasureTabStrips = (): void => mod.remeasureTabStrips?.()

/** One group's strip. `tabs`: id, natural width, and the least it may shrink to. */
export class StripRig {
  readonly strip: Strip
  readonly asleep = new Set<string>()
  private readonly list = new List('div')
  private active: string
  private onActive: () => void = () => {}

  private constructor(room: number, active: string, tabs: readonly (readonly [string, number, number])[], host: Record<string, unknown>) {
    writes.length = 0; records = []; frames = []; observing = false
    this.active = active
    this.list.room = room
    this.list.className = 'dv-tabs-container'
    this.list.append(...tabs.map(t => new Tab(...t)))
    const head = new El('div')
    head.className = 'dv-tabs-and-actions-container'
    this.strip = new mod.TabStripActions({
      describe: (id: string) => ({ icon: 'terminal', label: id, attention: false }),
      isAsleep: (id: string) => this.asleep.has(id),
      canPreview: () => false,
      ...host,
    })
    head.append(this.list, this.strip.element)
    const rig = this
    const group = {
      // The element the board and view classes live on (a strip of a board listens through it).
      element: new El('div'),
      get activePanel() { return { id: rig.active, params: {}, api: { onDidParametersChange: () => ({ dispose() {} }) } } },
      get panels() { return rig.list.tabs().map(t => ({ id: t.id })) },
    }
    this.strip.init({
      group,
      api: { onDidActivePanelChange: (fn: () => void) => { this.onActive = fn; return { dispose() {} } } },
      containerApi: { onDidRemovePanel: () => ({ dispose() {} }) },
    })
    this.list.more = head.childNodes.find((n): n is El => n instanceof El && n.dataset.action === 'more')
  }

  /** `host`: more of the strip's host (the pane's menu rows, the "⋯"), for a test of the header's bar. */
  static async open(room: number, active: string, tabs: readonly (readonly [string, number, number])[], host: Record<string, unknown> = {}): Promise<StripRig> {
    const rig = new StripRig(room, active, tabs, host)
    await new Promise(resolve => setImmediate(resolve))
    rig.settle()
    rig.reset()
    return rig
  }

  /** Delivers the records and runs the frames until nothing is left; returns how many frames it took (a loop throws). */
  settle(): number {
    let ran = 0
    for (;;) {
      if (records.length > 0) { const r = records; records = []; onMutations?.(r) }
      const due = frames
      frames = []
      if (due.length === 0) return ran
      for (const fn of due) { ran++; fn() }
      if (ran > 20) throw new Error('the strip measures in a loop')
    }
  }

  reset(): void { writes.length = 0; this.list.measured.length = 0 }
  /** What the strip wrote since `reset()`. */
  get writes(): readonly string[] { return writes }
  /** Each measure since `reset()`, as the tabs that could shrink at that moment. */
  get measured(): readonly (readonly string[])[] { return this.list.measured }
  /** The tabs on screen and their widths. */
  get shown(): Record<string, number> { return Object.fromEntries(this.list.widths()) }
  /** The tabs that may shrink. */
  get mayShrink(): string[] { return this.list.tabs().filter(t => t.classList.contains('tab-alone')).map(t => t.id) }

  /** The header changed width. */
  resize(room: number): void { this.list.room = room; onResize?.(); this.settle() }
  /** The header told its size, the same one. */
  sameSize(): number { onResize?.(); return this.settle() }
  activate(id: string): void { this.active = id; this.onActive(); this.settle() }
  /** A tab's content changed, and so did its width. */
  grow(id: string, natural: number): void {
    const tab = this.list.tabs().find(t => t.id === id)!
    tab.natural = natural
    record('childList', tab, [new El('span')])
    this.settle()
  }
  /** A tab's width changed by a rule of the whole window: nothing in the strip did. */
  widen(id: string, natural: number): void { this.list.tabs().find(t => t.id === id)!.natural = natural }
  close(): void { this.strip.dispose() }
}
