// A page with the issue's plan in the middle of it, under plain Node: the few DOM calls plan-view.ts makes, and a layout that does
// what plan.css says in numbers (gaps, padding, borders, the strip stuck to the edge), with the height of each row given by the
// test. It counts what the tests talk about: layouts done (a reading after a write), texts painted, listeners. Simulated here
// and only proven in the app: real heights, the focus ring, the animation, the browser's own scroll anchoring.
import { ItemStrips } from '../../extensions/issues/renderer/item-strip.ts'
import { PlanAccordion, type PlanViewOptions } from '../../extensions/issues/renderer/plan-view.ts'

type Fn = (ev: Ev) => void
export interface Ev { type: string; target: El; defaultPrevented: boolean; preventDefault(): void; [k: string]: unknown }

const camel = (s: string): string => s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
let dirty = true

export class El {
  readonly tag: string
  parent: El | undefined
  nodes: (El | string)[] = []
  readonly dataset: Record<string, string> = {}
  readonly attributes = new Map<string, string>()
  readonly listeners = new Map<string, Set<Fn>>()
  private classes: string[] = []
  private px = ''
  tabIndex = -1
  title = ''
  type = ''
  content: { firstElementChild: El } | undefined
  constructor(tag: string) { this.tag = tag }

  get className(): string { return this.classes.join(' ') }
  set className(v: string) { this.classes = v.split(' ').filter(Boolean); dirty = true }
  readonly classList = {
    add: (c: string): void => { if (!this.classes.includes(c)) this.classes.push(c) },
    remove: (c: string): void => { this.classes = this.classes.filter((x) => x !== c) },
    toggle: (c: string, on: boolean): void => { if (on) this.classList.add(c); else this.classList.remove(c) },
    contains: (c: string): boolean => this.classes.includes(c),
  }
  readonly style = ((el: El) => ({
    width: '',
    get height(): string { return el.px },
    set height(v: string) { el.px = v; dirty = true },
    setProperty: (): void => {},
    removeProperty: (): void => {},
  }))(this)
  set innerHTML(_: string) { this.content = { firstElementChild: new El('svg') } }

  get children(): El[] { return this.nodes.filter((n) => n instanceof El) }
  get firstElementChild(): El | null { return this.children[0] ?? null }
  get nextElementSibling(): El | null { const all = this.parent?.children ?? []; return all[all.indexOf(this) + 1] ?? null }
  append(...nodes: (El | string)[]): void { for (const n of nodes) this.insertBefore(n, null) }
  insertBefore(n: El | string, at: El | null): void {
    if (n instanceof El) { n.remove(); n.parent = this }
    this.nodes.splice(at === null ? this.nodes.length : this.nodes.indexOf(at), 0, n)
    dirty = true
  }
  remove(): void {
    if (!this.parent) return
    this.parent.nodes.splice(this.parent.nodes.indexOf(this), 1)
    this.parent = undefined
    dirty = true
    // What the browser does to the keyboard of a node that leaves (or moves).
    if (this.contains(doc.activeElement)) doc.activeElement = doc.body
  }
  replaceChildren(...nodes: (El | string)[]): void { for (const c of this.children) c.remove(); this.nodes = []; this.append(...nodes) }
  contains(e: unknown): boolean { for (let x = e as El | undefined; x; x = x.parent) if (x === this) return true; return false }
  closest(selector: string): El | null {
    const data = /^\[data-([\w-]+)\]$/.exec(selector)
    const is = (e: El): boolean => (data ? camel(data[1]!) in e.dataset : selector.startsWith('.') ? e.classes.includes(selector.slice(1)) : e.tag === selector)
    for (let e: El | undefined = this; e; e = e.parent) if (is(e)) return e
    return null
  }
  all(): El[] { return [this, ...this.children.flatMap((c) => c.all())] }
  find(className: string): El[] { return this.all().filter((e) => e.classes.includes(className)) }
  setAttribute(k: string, v: string): void { this.attributes.set(k, v) }
  getAttribute(k: string): string | null { return this.attributes.get(k) ?? null }
  hasAttribute(k: string): boolean { return this.attributes.has(k) }
  removeAttribute(k: string): void { this.attributes.delete(k) }
  cloneNode(): El { const e = new El(this.tag); e.className = this.className; return e }
  addEventListener(type: string, fn: Fn): void { let s = this.listeners.get(type); if (!s) this.listeners.set(type, (s = new Set())); s.add(fn) }
  removeEventListener(type: string, fn: Fn): void { this.listeners.get(type)?.delete(fn) }
  get listening(): string[] { return [...this.listeners].flatMap(([t, s]) => [...s].map(() => t)) }
  focus(): void { if (!doc.body.contains(this)) return; doc.activeElement = this; this.fire('focusin') }
  fire(type: string, init: object = {}): Ev {
    const ev: Ev = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, ...init }
    for (let e: El | undefined = this; e; e = e.parent) for (const fn of [...(e.listeners.get(type) ?? [])]) fn(ev)
    return ev
  }
  getBoundingClientRect(): { top: number; bottom: number; height: number } { return rectOf(this) }
  scrollIntoView({ block }: { block: 'center' | 'nearest' }): void {
    const r = rectOf(this)
    if (block === 'center') page.scrollTop += r.top + r.height / 2 - page.height / 2
    else if (r.top < 40) page.scrollTop += r.top - 40
    else if (r.bottom > page.height) page.scrollTop += r.bottom - page.height
  }
}

class Scroller extends El {
  private y = 0
  height = 600
  get scrollTop(): number { return this.y }
  set scrollTop(v: number) { this.y = Math.max(0, Math.min(v, Math.max(0, heightOfPage() - this.height))) }
}

const doc = { body: new El('body'), activeElement: new El('none'), createElement: (tag: string): El => new El(tag) }
let page = new Scroller('div')
let root = new El('div')
/** What is above the plan in the page, and below it. */
const around = { above: 200, below: 300 }
let heightOf: (key: string) => number = () => 24
let layouts = 0
let boxes = new Map<El, { top: number; height: number }>()

function layout(): void {
  if (!dirty) return
  dirty = false
  layouts++
  boxes = new Map()
  const row = (e: El, top: number): number => {
    let h: number
    if (e.classList.contains('pa-sp')) h = Number.parseFloat(e.style.height)
    else if (e.classList.contains('pa-why')) h = 20
    else if (e.classList.contains('pa-m')) {
      const [strip, body] = e.children
      let y = top + 1
      y += row(strip!, y)
      if (body) {
        const from = y
        y += 5
        for (const c of body.children) y += row(c, y)
        y += 6
        boxes.set(body, { top: from, height: y - from })
      }
      h = y + 1 - top
    } else h = heightOf(e.dataset.key!)
    boxes.set(e, { top, height: h })
    return h
  }
  let y = around.above
  for (const [i, c] of root.children.entries()) { y += i > 0 ? 5 : 0; y += row(c, y) }
  boxes.set(root, { top: around.above, height: y - around.above })
}
function heightOfPage(): number { layout(); const r = boxes.get(root)!; return r.top + r.height + around.below }
function rectOf(e: El): { top: number; bottom: number; height: number } {
  if (e === page) return { top: 0, bottom: page.height, height: page.height }
  layout()
  const b = boxes.get(e)
  if (!b) throw new Error(`rig: no box for <${e.tag} class="${e.className}">; only the plan's rows, cards and spaces have one`)
  let top = b.top - page.scrollTop
  const card = e.parent
  if (card?.classList.contains('pa-m') && card.classList.contains('open') && e === card.children[0]) {
    const c = boxes.get(card)!
    top = Math.max(top, Math.min(0, c.top + c.height - page.scrollTop - b.height))
  }
  return { top, bottom: top + b.height, height: b.height }
}

type Tell = (e: { isIntersecting: boolean; target: El }[]) => void
class Observer {
  static live = new Set<Observer>()
  readonly seen = new Set<El>()
  readonly tell: Tell
  constructor(tell: Tell) { this.tell = tell; Observer.live.add(this) }
  observe(e: El): void { this.seen.add(e) }
  unobserve(e: El): void { this.seen.delete(e) }
  disconnect(): void { this.seen.clear(); Observer.live.delete(this) }
}
class Spaces extends Observer {}
Object.assign(globalThis, { document: doc, ResizeObserver: class extends Observer {}, IntersectionObserver: Spaces })

export interface Rig {
  view: PlanAccordion
  root: El
  page: Scroller
  copied: string[]
  /** The items whose "Discutir esse assunto" was pressed. */
  talked: string[]
  menus: { id: string; x: number; y: number }[]
  /** Every text given to linkify: the rows painted. */
  painted: string[]
  row(key: string): El
  drawn(): string[]
  top(key: string): number
  /** The layouts a gesture costs, the frame's own included. */
  layouts(run: () => void): number
  scrollTo(y: number): void
  /** What is above the plan becomes this tall, with no scroll. */
  setAbove(px: number): void
  /** The browser's next frame: a scroll not told yet, and the spaces that came into view. */
  frame(): void
  key(name: string, at?: El): Ev
  focused(): string | undefined
  observers(): number
}

export function mount(o: Partial<PlanViewOptions> & { heights?: (key: string) => number } = {}): Rig {
  Observer.live.clear()
  page = new Scroller('div')
  root = new El('div')
  page.append(root)
  doc.body = new El('body')
  doc.body.append(page)
  doc.activeElement = doc.body
  const { heights, ...options } = o
  heightOf = heights ?? (() => 24)
  around.above = 200
  let told = 0
  const copied: string[] = []
  const talked: string[] = []
  const menus: Rig['menus'] = []
  const painted: string[] = []
  const view = new PlanAccordion({
    root: root as never, scroller: page as never,
    linkify: (text) => { painted.push(text); const e = new El('span'); e.append(text); return e as never },
    strips: new ItemStrips({ root: root as never, visible: () => true, template: () => [], rows: () => [], discuss: (id) => talked.push(id), other: () => {}, copy: async (id) => { copied.push(id); return true } }), onMenu: (id, at) => menus.push({ id, ...at }), ...options,
  })
  const row = (key: string): El => {
    const e = root.all().find((x) => x.dataset.key === key)
    if (!e) throw new Error(`rig: the row ${key} is not in the DOM`)
    return e
  }
  const rig: Rig = {
    view, root, page, copied, talked, menus, painted, row,
    drawn: () => root.all().flatMap((e) => (e.dataset.key ? [e.dataset.key] : [])),
    top: (key) => rectOf(row(key)).top,
    layouts: (run) => { layout(); const from = layouts; run(); layout(); return layouts - from },
    scrollTo: (y) => { page.scrollTop = y; rig.frame() },
    setAbove: (px) => { around.above = px; dirty = true },
    frame: () => {
      if (told !== page.scrollTop) { told = page.scrollTop; page.fire('scroll') }
      layout()
      for (const ob of [...Observer.live]) {
        if (!(ob instanceof Spaces)) continue
        ob.tell([...ob.seen].filter((e) => boxes.has(e)).map((e) => { const r = rectOf(e); return { target: e, isIntersecting: r.bottom > 0 && r.top < page.height } }))
      }
    },
    key: (name, at) => (at ?? doc.activeElement).fire('keydown', { key: name }),
    focused: () => doc.activeElement.closest('[data-key]')?.dataset.key,
    observers: () => Observer.live.size,
  }
  return rig
}
