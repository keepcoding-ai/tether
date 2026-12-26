// A DOM for the issue tab's tests under plain Node: nodes with text, classes, dataset, listeners that bubble, `closest` and
// `querySelectorAll` for the simple selectors the tab uses. No layout: what is proven here is what is built, in what order, which
// element stays and which work was done; real heights, focus ring, animation and the frame's own scroll are proven only in the app.
type Fn = (ev: Ev) => void
export interface Ev { type: string; target: FNode; defaultPrevented: boolean; preventDefault(): void; [k: string]: unknown }

const camel = (s: string): string => s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())

export class FNode {
  readonly tag: string
  readonly isText: boolean
  data = ''
  parent: FNode | undefined
  nodes: FNode[] = []
  readonly dataset: Record<string, string> = {}
  readonly attrs = new Map<string, string>()
  readonly listeners = new Map<string, Set<Fn>>()
  /** The listeners of the way down (`addEventListener(…, true)`). */
  readonly captures = new Map<string, Set<Fn>>()
  private classes: string[] = []
  hidden = false
  value = ''
  checked = false
  disabled = false
  readOnly = false
  placeholder = ''
  rows = 0
  tabIndex = -1
  title = ''
  type = ''
  content: { firstElementChild: FNode } | undefined
  readonly style = { height: '', setProperty: (): void => {}, removeProperty: (): void => {} }
  readonly scrolled: { block: string }[] = []
  constructor(tag: string, isText = false) { this.tag = tag; this.isText = isText }

  get className(): string { return this.classes.join(' ') }
  set className(v: string) { this.classes = v.split(' ').filter(Boolean) }
  readonly classList = {
    add: (c: string): void => { if (!this.classes.includes(c)) this.classes.push(c) },
    remove: (c: string): void => { this.classes = this.classes.filter((x) => x !== c) },
    toggle: (c: string, on?: boolean): void => { if (on ?? !this.classes.includes(c)) this.classList.add(c); else this.classList.remove(c) },
    contains: (c: string): boolean => this.classes.includes(c),
  }
  set innerHTML(_: string) { const svg = new FNode('svg'); svg.append(new FNode('path')); this.content = { firstElementChild: svg } }

  get childNodes(): FNode[] { return [...this.nodes] }
  get children(): FNode[] { return this.nodes.filter((n) => !n.isText) }
  get nextSibling(): FNode | null { const at = this.parent?.nodes.indexOf(this) ?? -1; return at < 0 ? null : this.parent!.nodes[at + 1] ?? null }
  get firstElementChild(): FNode | null { return this.children[0] ?? null }
  get lastElementChild(): FNode | null { return this.children.at(-1) ?? null }
  get textContent(): string { return this.isText ? this.data : this.nodes.map((n) => n.textContent).join('') }
  set textContent(v: string) { for (const n of [...this.nodes]) n.remove(); if (v !== '') this.append(v) }
  append(...nodes: (FNode | string)[]): void { for (const n of nodes) this.insertBefore(n, null) }
  insertBefore(n: FNode | string, at: FNode | null): void {
    let node: FNode
    if (typeof n === 'string') { node = new FNode('#text', true); node.data = n } else { node = n; node.remove() }
    node.parent = this
    this.nodes.splice(at === null ? this.nodes.length : this.nodes.indexOf(at), 0, node)
  }
  remove(): void {
    if (!this.parent) return
    this.parent.nodes.splice(this.parent.nodes.indexOf(this), 1)
    this.parent = undefined
  }
  replaceChildren(...nodes: (FNode | string)[]): void { for (const n of [...this.nodes]) n.remove(); this.append(...nodes) }
  contains(e: unknown): boolean { for (let x = e as FNode | undefined; x; x = x.parent) if (x === this) return true; return false }
  matches(selector: string): boolean {
    if (this.isText) return false
    return selector.split(',').some((raw) => {
      const s = raw.trim()
      if (s.startsWith('.')) return this.classes.includes(s.slice(1))
      const data = /^\[data-([\w-]+)\]$/.exec(s)
      if (data) return camel(data[1]!) in this.dataset
      const role = /^\[role="([\w-]+)"\]$/.exec(s)
      if (role) return this.attrs.get('role') === role[1]
      const typed = /^([a-z]+)\.([\w-]+)$/.exec(s)
      if (typed) return this.tag === typed[1] && this.classes.includes(typed[2]!)
      return this.tag === s
    })
  }
  closest(selector: string): FNode | null { for (let e: FNode | undefined = this; e; e = e.parent) if (e.matches(selector)) return e; return null }
  all(): FNode[] { return [this, ...this.nodes.flatMap((c) => c.all())] }
  querySelectorAll(selector: string): FNode[] { return this.all().filter((e) => e !== this && e.matches(selector)) }
  querySelector(selector: string): FNode | null { return this.querySelectorAll(selector)[0] ?? null }
  setAttribute(k: string, v: string): void { this.attrs.set(k, v) }
  getAttribute(k: string): string | null { return this.attrs.get(k) ?? null }
  hasAttribute(k: string): boolean { return this.attrs.has(k) }
  removeAttribute(k: string): void { this.attrs.delete(k) }
  after(...nodes: FNode[]): void { for (const n of [...nodes].reverse()) this.parent!.insertBefore(n, this.nextSibling) }
  get nextElementSibling(): FNode | null { const all = this.parent?.children ?? []; return all[all.indexOf(this) + 1] ?? null }
  cloneNode(): FNode { const c = new FNode(this.tag, this.isText); c.className = this.className; c.data = this.data; for (const n of this.nodes) c.append(n.cloneNode()); return c }
  addEventListener(type: string, fn: Fn, o?: unknown): void { const m = o === true ? this.captures : this.listeners; let s = m.get(type); if (!s) m.set(type, (s = new Set())); s.add(fn) }
  removeEventListener(type: string, fn: Fn, o?: unknown): void { (o === true ? this.captures : this.listeners).get(type)?.delete(fn) }
  /** How many listeners of each type sit on this node. */
  get listening(): Record<string, number> { return Object.fromEntries([...this.listeners].filter(([, s]) => s.size > 0).map(([t, s]) => [t, s.size])) }
  focus(_options?: { preventScroll?: boolean }): void { doc.activeElement = this }
  select(): void {}
  getBoundingClientRect(): { left: number; top: number; bottom: number; height: number } { return { left: 0, top: 0, bottom: 20, height: 20 } }
  scrollIntoView(o: { block: string }): void { this.scrolled.push(o) }
  fire(type: string, init: object = {}): Ev {
    let stopped = false
    const ev: Ev = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, stopPropagation() { stopped = true }, ...init }
    const path: FNode[] = []
    for (let e: FNode | undefined = this; e; e = e.parent) path.push(e)
    for (const e of [...path].reverse()) { if (stopped) return ev; for (const fn of [...(e.captures.get(type) ?? [])]) fn(ev) }
    for (const e of path) { if (stopped) return ev; for (const fn of [...(e.listeners.get(type) ?? [])]) fn(ev) }
    return ev
  }
}

export const doc = { activeElement: new FNode('none'), createElement: (tag: string): FNode => new FNode(tag), createTextNode: (s: string): FNode => { const t = new FNode('#text', true); t.data = s; return t } }
Object.assign(globalThis, { document: doc })

/** Elements and texts under (and including) a node: the "DOM nodes" of an item. */
export const nodeCount = (n: FNode): number => 1 + n.nodes.reduce((sum, c) => sum + nodeCount(c), 0)
