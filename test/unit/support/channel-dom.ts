// A stand-in for the page, with only what the channel's view, the effort's pane and the Regency's use: elements that hold children, text, classes, attributes and
// listeners, and a small selector. It has no layout, no caret drawing and no browser behaviour of its own (no blur on a
// removal, no Tab order): what depends on those is for the E2E.
import { fileURLToPath } from 'node:url'
import { build, type Plugin } from 'esbuild'

type Listener = (ev: Record<string, unknown>) => void

class FakeNode {
  parentElement: FakeElement | null = null
  text = ''
  get parentNode(): FakeElement | null { return this.parentElement }
  get isConnected(): boolean { return this.parentElement?.isConnected ?? false }
  get textContent(): string { return this.text }
  set textContent(v: string) { this.text = v }
  remove(): void {
    const p = this.parentElement
    if (!p) return
    p.childNodes.splice(p.childNodes.indexOf(this), 1)
    this.parentElement = null
  }
  replaceWith(next: FakeNode): void {
    const p = this.parentElement
    if (!p) return
    next.remove()
    p.childNodes.splice(p.childNodes.indexOf(this), 1, next)
    next.parentElement = p
    this.parentElement = null
  }
  after(next: FakeNode): void {
    const p = this.parentElement
    if (!p) return
    next.remove()
    p.childNodes.splice(p.childNodes.indexOf(this) + 1, 0, next)
    next.parentElement = p
  }
  before(prev: FakeNode): void {
    const p = this.parentElement
    if (!p) return
    prev.remove()
    p.childNodes.splice(p.childNodes.indexOf(this), 0, prev)
    prev.parentElement = p
  }
}

const FRAGMENT = '#FRAGMENT'
const dashed = (s: string): string => s.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)

export class FakeElement extends FakeNode {
  readonly tagName: string
  readonly childNodes: FakeNode[] = []
  readonly style: Record<string, unknown> & { setProperty(): void } = { setProperty() {} }
  readonly dataset: Record<string, string>
  readonly classList
  readonly content = { firstElementChild: undefined as FakeElement | undefined }
  id = ''
  title = ''
  hidden = false
  disabled = false
  selectionStart = 0
  selectionEnd = 0
  scrollTop = 0
  clientWidth = 0
  clientHeight = 0
  scrollHeight = 0
  tabIndex = -1
  private readonly attributes = new Map<string, string>()
  private classes = new Set<string>()
  private readonly listeners = new Map<string, Listener[]>()
  private current = ''

  constructor(tag: string) {
    super()
    this.tagName = tag.toUpperCase()
    if (tag === 'template') this.content.firstElementChild = new FakeElement('svg')
    const attributes = this.attributes
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_t, k) => attributes.get(`data-${dashed(String(k))}`),
      set: (_t, k, v) => { attributes.set(`data-${dashed(String(k))}`, String(v)); return true },
      deleteProperty: (_t, k) => { attributes.delete(`data-${dashed(String(k))}`); return true },
    })
    this.classList = {
      add: (...c: string[]): void => { for (const x of c) this.classes.add(x) },
      remove: (...c: string[]): void => { for (const x of c) this.classes.delete(x) },
      contains: (c: string): boolean => this.classes.has(c),
      toggle: (c: string, on = !this.classes.has(c)): boolean => { if (on) this.classes.add(c); else this.classes.delete(c); return on },
    }
  }

  get className(): string { return [...this.classes].join(' ') }
  set className(v: string) { this.classes = new Set(v.split(/\s+/).filter(Boolean)) }
  /** Setting it puts the caret at the end, as a real field does. */
  get value(): string { return this.current }
  set value(v: string) { if (v !== this.current) { this.current = v; this.setSelectionRange(v.length, v.length) } }
  override get isConnected(): boolean { return this === page.body || super.isConnected }
  override get textContent(): string { return this.childNodes.map(n => n.textContent).join('') }
  override set textContent(v: string) { this.replaceChildren(...(v === '' ? [] : [v])) }
  get children(): FakeElement[] { return this.childNodes.filter(n => n instanceof FakeElement) }
  get firstChild(): FakeNode | null { return this.childNodes[0] ?? null }
  get firstElementChild(): FakeElement | null { return this.children[0] ?? null }
  get lastElementChild(): FakeElement | null { return this.children.at(-1) ?? null }
  get childElementCount(): number { return this.children.length }

  private insert(at: number, nodes: ReadonlyArray<FakeNode | string>): void {
    for (const n of nodes) {
      if (n instanceof FakeElement && n.tagName === FRAGMENT) {
        const inside = [...n.childNodes]
        this.insert(at, inside)
        at += inside.length
        continue
      }
      let node: FakeNode
      if (typeof n === 'string') { node = new FakeNode(); node.text = n } else { node = n; node.remove() }
      this.childNodes.splice(Math.min(at++, this.childNodes.length), 0, node)
      node.parentElement = this
    }
  }
  append(...nodes: Array<FakeNode | string>): void { this.insert(this.childNodes.length, nodes) }
  prepend(...nodes: Array<FakeNode | string>): void { this.insert(0, nodes) }
  insertBefore(node: FakeNode, before: FakeNode | null): void { this.insert(before ? this.childNodes.indexOf(before) : this.childNodes.length, [node]) }
  replaceChildren(...nodes: Array<FakeNode | string>): void {
    for (const n of [...this.childNodes]) n.remove()
    this.append(...nodes)
  }
  contains(n: FakeNode | null): boolean {
    for (let at = n; at; at = at.parentElement) if (at === this) return true
    return false
  }
  cloneNode(): FakeElement {
    const out = new FakeElement(this.tagName.toLowerCase())
    out.className = this.className
    return out
  }

  setAttribute(k: string, v: string): void { this.attributes.set(k, v) }
  getAttribute(k: string): string | null { return this.attributes.get(k) ?? null }
  hasAttribute(k: string): boolean { return this.attributes.has(k) }
  removeAttribute(k: string): void { this.attributes.delete(k) }

  addEventListener(type: string, fn: Listener): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]) }
  removeEventListener(): void {}
  /** Runs the listeners of this element only, then of the ones above it. */
  fire(type: string, ev: Record<string, unknown> = {}): void {
    let stopped = false
    const event = { target: this, preventDefault() {}, stopPropagation() { stopped = true }, ...ev }
    for (let at: FakeElement | null = this; at && !stopped; at = at.parentElement) for (const fn of at.listeners.get(type) ?? []) fn(event)
  }
  click(): void { if (!this.disabled) this.fire('click') }
  focus(): void { if (this.isConnected) page.activeElement = this }
  /** Only on a direct call: taking an element out, or giving the focus to another one, tells nobody here. */
  blur(): void {
    if (page.activeElement === this) page.activeElement = null
    this.fire('blur')
  }
  select(): void { this.setSelectionRange(0, this.current.length) }
  setSelectionRange(a: number, b: number): void { this.selectionStart = a; this.selectionEnd = b }
  scrollIntoView(): void {}
  getClientRects(): unknown[] { return [] }
  getBoundingClientRect(): Record<string, number> { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 } }

  /** A list of selectors, each with descendants (` `) and children (` > `). */
  matches(selectors: string): boolean {
    return selectors.split(',').some(one => {
      const parts = one.trim().split(/\s+/)
      if (!this.is(parts.pop()!)) return false
      let up = this.parentElement
      while (parts.length > 0) {
        let part = parts.pop()!
        if (part === '>') {
          part = parts.pop()!
          if (!up?.is(part)) return false
        } else while (up && !up.is(part)) up = up.parentElement
        if (!up) return false
        up = up.parentElement
      }
      return true
    })
  }
  private is(compound: string): boolean {
    for (const m of compound.matchAll(/^[a-zA-Z]+|\.[\w-]+|#[\w-]+|\[[^\]]+\]/g)) {
      const part = m[0]
      const [, name = '', value] = /^\[([\w-]+)(?:="?(.*?)"?)?\]$/.exec(part) ?? []
      const ok = part[0] === '.' ? this.classes.has(part.slice(1))
        : part[0] === '#' ? this.id === part.slice(1)
          : part[0] === '[' ? this.attributes.has(name) && (value === undefined || this.attributes.get(name) === value)
            : this.tagName === part.toUpperCase()
      if (!ok) return false
    }
    return true
  }
  closest(selector: string): FakeElement | null {
    for (let at: FakeElement | null = this; at; at = at.parentElement) if (at.matches(selector)) return at
    return null
  }
  querySelectorAll(selectors: string): FakeElement[] {
    const all: FakeElement[] = []
    const walk = (e: FakeElement): void => { for (const c of e.children) { all.push(c); walk(c) } }
    walk(this)
    return all.filter(e => selectors.split(',').some(one => {
      const selector = one.trim()
      if (selector.startsWith(':scope > ')) return e.parentElement === this && e.matches(selector.slice(9))
      return e.matches(selector)
    }))
  }
  querySelector(selectors: string): FakeElement | null { return this.querySelectorAll(selectors)[0] ?? null }
}

class FakeObserver { observe(): void {} unobserve(): void {} disconnect(): void {} }

/** The one page of the process. */
export const page: {
  body: FakeElement
  activeElement: FakeElement | null
  visibilityState: string
  createElement(tag: string): FakeElement
  createDocumentFragment(): FakeElement
  createTextNode(text: string): FakeNode
  getElementById(): null
  hasFocus(): boolean
  addEventListener(): void
  removeEventListener(): void
} = {
  body: undefined as unknown as FakeElement,
  activeElement: null,
  visibilityState: 'hidden',
  createElement: tag => new FakeElement(tag),
  createDocumentFragment: () => new FakeElement(FRAGMENT),
  createTextNode: text => { const n = new FakeNode(); n.text = text; return n },
  getElementById: () => null,
  hasFocus: () => false,
  addEventListener() {},
  removeEventListener() {},
}

/** Puts the stand-in page in place, once. */
function installPage(): void {
  if (page.body) return
  page.body = new FakeElement('body')
  const globals: Record<string, unknown> = {
    document: page, window: { addEventListener() {}, removeEventListener() {}, innerWidth: 0, innerHeight: 0 },
    Element: FakeElement, HTMLElement: FakeElement, HTMLInputElement: FakeElement, HTMLTextAreaElement: FakeElement, HTMLButtonElement: FakeElement, Node: FakeNode,
    ResizeObserver: FakeObserver, MutationObserver: FakeObserver, CSS: { escape: (s: string) => s },
    localStorage: { getItem: () => null, setItem() {} },
    getComputedStyle: () => ({ colorScheme: 'dark', getPropertyValue: () => '' }),
    requestAnimationFrame: (fn: () => void) => setImmediate(fn), cancelAnimationFrame: (frame: NodeJS.Immediate) => { clearImmediate(frame) },
  }
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
}

/** What a module of the renderer exports, with the stand-in page in place (it pulls the icons, so it is bundled in memory). */
export async function loadView<T>(path: string, plugins: Plugin[] = []): Promise<T> {
  installPage()
  const out = await build({
    entryPoints: [fileURLToPath(new URL(`../../../${path}`, import.meta.url))], plugins,
    bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'bundled', loader: { '.svg': 'text' }, logLevel: 'silent',
  })
  // Not a `data:` import: the whole bundle would be in every line of an error's stack.
  return new Function(`${out.outputFiles[0]!.text}\nreturn bundled`)() as T
}

export const loadChannelViews = (): Promise<{ createChannelViews(host: unknown): unknown }> => loadView('extensions/channels/renderer/channel-pane.ts')
