// The real askDialog (app/renderer/dialog.ts) under plain Node. Simulated here, after Chromium's documented order, and
// only proven in the app: the event path (window capture, document capture, target and ancestors, document), what the
// browser does when nobody prevents a key (Enter clicks a button on keypress, Space on keyup after a keydown on it, both
// with `detail` 0; Tab moves the focus; Esc raises `cancel`, and closes the dialog if that is not prevented), the focus
// showModal gives and gives back, and key events themselves. The icons are stubs.
import { registerHooks } from 'node:module'

type Listener = (ev: Ev) => void
interface Entry { fn: Listener; capture: boolean }

export class Ev {
  readonly type: string
  readonly bubbles: boolean
  target: Target | undefined
  defaultPrevented = false
  stopped = false
  stoppedNow = false
  key = ''
  code = ''
  keyCode = 0
  repeat = false
  isComposing = false
  ctrlKey = false; altKey = false; metaKey = false; shiftKey = false
  detail = 0
  constructor(type: string, bubbles: boolean, init: Partial<Ev> = {}) { this.type = type; this.bubbles = bubbles; Object.assign(this, init) }
  preventDefault(): void { this.defaultPrevented = true }
  stopPropagation(): void { this.stopped = true }
  stopImmediatePropagation(): void { this.stopped = true; this.stoppedNow = true }
}

class Target {
  private readonly listeners = new Map<string, Entry[]>()
  addEventListener(type: string, fn: Listener, opts?: boolean | { capture?: boolean }): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), { fn, capture: typeof opts === 'object' ? !!opts.capture : !!opts }])
  }
  removeEventListener(type: string, fn: Listener, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === 'object' ? !!opts.capture : !!opts
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter(e => e.fn !== fn || e.capture !== capture))
  }
  run(ev: Ev, phase: 'capture' | 'bubble' | 'target'): void {
    for (const e of this.listeners.get(ev.type) ?? []) {
      if (ev.stoppedNow) return
      if (phase === 'target' || e.capture === (phase === 'capture')) e.fn(ev)
    }
  }
  count(): number { return [...this.listeners.values()].reduce((n, l) => n + l.length, 0) }
}

export class El extends Target {
  readonly tagName: string
  parent: El | undefined
  readonly children: El[] = []
  readonly dataset: Record<string, string> = {}
  readonly attributes = new Map<string, string>()
  readonly classes = new Set<string>()
  textContent = ''
  id = ''
  tabIndex: number
  disabled = false
  open = false
  readonly classList = { add: (c: string): void => { this.classes.add(c) }, toggle: (c: string, on: boolean): void => { if (on) this.classes.add(c); else this.classes.delete(c) } }
  constructor(tag: string) { super(); this.tagName = tag; this.tabIndex = tag === 'button' || tag === 'input' ? 0 : -1 }
  set className(v: string) { this.classes.clear(); for (const c of v.split(' ')) if (c) this.classes.add(c) }
  get className(): string { return [...this.classes].join(' ') }
  append(...nodes: unknown[]): void { for (const n of nodes) if (n instanceof El) { n.parent = this; this.children.push(n) } }
  remove(): void { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = undefined }
  setAttribute(k: string, v: string): void { this.attributes.set(k, v) }
  getAttribute(k: string): string | null { return this.attributes.get(k) ?? null }
  contains(el: unknown): boolean { for (let e = el as El | undefined; e; e = e.parent) if (e === this) return true; return false }
  all(): El[] { return [this, ...this.children.flatMap(c => c.all())] }
  private is(selector: string): boolean {
    const m = /^([a-z]*)(?:\.([\w.-]+))?(?:\[data-choice="([^"]+)"\])?(\[open\])?$/.exec(selector)
    if (!m) throw new Error(`selector not simulated: ${selector}`)
    return (!m[1] || m[1] === this.tagName) && (m[2] ?? '').split('.').every(c => !c || this.classes.has(c))
      && (!m[3] || this.dataset.choice === m[3]) && (!m[4] || this.open)
  }
  querySelectorAll(selector: string): El[] { return this.all().slice(1).filter(e => e.is(selector)) }
  querySelector(selector: string): El | null { return this.querySelectorAll(selector)[0] ?? null }
  closest(selector: string): El | null { for (let e: El | undefined = this; e; e = e.parent) if (e.is(selector)) return e; return null }
  focus(): void { if (!this.disabled) doc.activeElement = this }
  /** Assistive technology and scripts: a click with no pointer. */
  click(): void { dispatch(this, new Ev('click', true, { detail: 0 })) }
  private before: El | undefined
  showModal(): void { this.open = true; this.before = doc.activeElement; this.querySelector('button')?.focus() }
  close(): void {
    if (!this.open) return
    this.open = false
    doc.activeElement = this.before ?? doc.body
    queueMicrotask(() => this.run(new Ev('close', false), 'target'))
  }
}

class Doc extends Target {
  readonly body = new El('body')
  activeElement: El = this.body
  createElement(tag: string): El { return tag === 'button' ? new Button() : tag === 'input' ? new Input() : new El(tag) }
  createTextNode(): object { return {} }
}
class Button extends El { constructor() { super('button') } }
class Input extends El { constructor() { super('input') } }

export const doc = new Doc()
export const win = new Target()
export const editor = new El('textarea')
doc.body.append(editor)

/** The keys an open dialog let through to the app's shortcuts (document, capture) and to the editor. */
export const leaked: string[] = []
for (const type of ['keydown', 'keyup', 'keypress']) {
  doc.addEventListener(type, ev => leaked.push(`app ${ev.type} ${ev.key}`), true)
  editor.addEventListener(type, ev => leaked.push(`editor ${ev.type} ${ev.key}`))
}

function dispatch(target: El, ev: Ev): Ev {
  ev.target = target
  const up: El[] = []
  for (let e = target.parent; e; e = e.parent) up.push(e)
  const steps: [Target, 'capture' | 'bubble' | 'target'][] = [
    [win, 'capture'], [doc, 'capture'], ...[...up].reverse().map(e => [e, 'capture'] as [Target, 'capture']),
    [target, 'target'], ...(ev.bubbles ? [...up, doc, win].map(e => [e, 'bubble'] as [Target, 'bubble']) : []),
  ]
  for (const [t, phase] of steps) { if (ev.stopped) break; t.run(ev, phase) }
  return ev
}

/** The button a Space keydown made active (its keyup clicks it). */
let active: El | undefined
export interface Press { repeat?: boolean; isComposing?: boolean; keyCode?: number; code?: string; ctrlKey?: boolean }
const CODES: Record<string, string> = { ' ': 'Space' }
const init = (key: string, o: Press): Partial<Ev> => ({ key, code: o.code ?? CODES[key] ?? key, ...o })

export function down(key: string, o: Press = {}): Ev {
  const target = doc.activeElement
  const ev = dispatch(target, new Ev('keydown', true, init(key, o)))
  if (ev.defaultPrevented) return ev
  if (key === 'Escape') { requestClose(); return ev }
  if (key === 'Tab') {
    const dlg = target.closest('dialog[open]')
    const stops = dlg?.all().filter(e => e.tabIndex >= 0 && !e.disabled) ?? []
    stops[(stops.indexOf(target) + 1) % Math.max(1, stops.length)]?.focus()
    return ev
  }
  if (target.tagName === 'button' && key === ' ') active = target
  if (key === 'Enter' || key === ' ') {
    const press = dispatch(doc.activeElement, new Ev('keypress', true, init(key, o)))
    if (!press.defaultPrevented && key === 'Enter' && target.tagName === 'button' && target === doc.activeElement) target.click()
  }
  return ev
}

export function up(key: string, o: Press = {}): Ev {
  const target = doc.activeElement
  const ev = dispatch(target, new Ev('keyup', true, init(key, o)))
  if (key === ' ') {
    const was = active
    active = undefined
    if (!ev.defaultPrevented && was && was === target) target.click()
  }
  return ev
}

export function press(key: string, o: Press = {}): void { down(key, o); up(key, o) }
export function mouse(el: El): void { dispatch(el, new Ev('click', true, { detail: 1 })) }
export function compose(type: 'compositionstart' | 'compositionend'): void { dispatch(doc.activeElement, new Ev(type, true)) }
export function windowEvent(type: 'blur' | 'focus'): void { win.run(new Ev(type, false), 'target') }

export const theDialog = (): El | undefined => doc.body.children.filter(e => e.tagName === 'dialog').at(-1)

/** The browser's own request to close the dialog (Esc, or the system). */
export function requestClose(): void {
  const dlg = doc.activeElement.closest('dialog[open]') ?? theDialog()
  if (!dlg) return
  const ev = new Ev('cancel', false)
  dlg.run(ev, 'target')
  if (!ev.defaultPrevented) dlg.close()
}

/** Chromium closing the dialog with no `cancel` that can be prevented. */
export function forceClose(): void { theDialog()?.close() }

Object.assign(globalThis, {
  document: doc, window: win, Node: El, Element: El, HTMLElement: El, HTMLButtonElement: Button, HTMLInputElement: Input, CSS: { escape: (s: string) => s },
})

const source = (code: string): string => `data:text/javascript,${encodeURIComponent(code)}`
const STUBS: Record<string, string> = {
  './icons.ts': source('export const icon = () => ({}); export const iconByName = icon; export const ICON_NAMES = []'),
  './agent-identity.ts': source('export const markOf = () => ({})'),
}
registerHooks({
  resolve: (specifier, context, next) => {
    const stub = context.parentURL?.endsWith('/app/renderer/dialog.ts') ? STUBS[specifier] : undefined
    return stub ? { url: stub, shortCircuit: true } : next(specifier, context)
  },
})
// Not a literal: the module needs the DOM's types, which the root typecheck does not have.
export const { askDialog } = await import(new URL('../../../app/renderer/dialog.ts', import.meta.url).href) as {
  askDialog(spec: object): Promise<{ choice: string }>
}

/** Lets the promises already on their way finish (no timer runs). */
export async function drain(): Promise<void> { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)) }

/** Back to an editor with the keyboard and no dialog. */
export function reset(): void {
  for (const d of [...doc.body.children]) if (d.tagName === 'dialog') d.close()
  doc.body.children.splice(0, doc.body.children.length, editor)
  active = undefined
  leaked.length = 0
  editor.focus()
}
