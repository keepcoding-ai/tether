// The real browser extension (extensions/browser/renderer.ts) on the stand-in page (channel-dom.ts): its tab's pane is made by
// the type it registers, as the core makes it. Main is a stand-in that answers when the test says so; no page is ever loaded.
import type { PaneWork, PaneWorkDeclaration } from '../../../app/renderer/pane-work.ts'
import type { ControlView } from '../../../extensions/browser/control.ts'
import type { PageDialogAsk } from '../../../extensions/browser/page-rules.ts'
import type { TabInfo } from '../../../extensions/browser/tab-rules.ts'
import { FakeElement, loadView, page } from './channel-dom.ts'

export interface WebPane extends Partial<PaneWork> {
  readonly element: FakeElement
  init(p: unknown): void
  dispose(): void
  startEdit(): void
}

interface PaneType { id: string; focus?(id: string): void;work?: PaneWorkDeclaration; create(): WebPane }

export interface Asked { name: string; args: unknown[]; resolve(v?: unknown): void; reject(e: Error): void }

let activate: (ui: unknown) => Array<{ dispose(): void }>

export async function loadBrowser(): Promise<void> {
  ({ activate } = await loadView<{ activate: typeof activate }>('extensions/browser/renderer.ts'))
  Object.assign(page, { createElementNS: (_ns: string, tag: string) => new FakeElement(tag) })
}

/** Lets what was answered run, and the timers of 0 ms. */
export const settle = (): Promise<void> => new Promise(resolve => { setTimeout(resolve, 5) })

/** Anything the extension calls and no test looks at. */
const anything: unknown = new Proxy(() => {}, {
  get: (_t, k) => (k === 'then' || typeof k === 'symbol' ? undefined : anything),
  apply: () => ({ dispose() {} }),
})
const withRest = (known: object): unknown => new Proxy(known, { get: (t, k) => (k in t ? (t as Record<PropertyKey, unknown>)[k] : anything) })

/** The app of a test, with the extension on. */
export class BrowserHouse {
  tabs = new Map<string, TabInfo>()
  /** Main has not answered for the tabs yet. */
  loading = false
  asked: Asked[] = []
  /** Whatever a pane kept in the layout. */
  kept: unknown[] = []
  /** The panes on screen. */
  readonly open = new Set<string>()
  type!: PaneType
  private readonly events = new Map<string, (...args: unknown[]) => void>()
  private keys: Array<(ev: unknown) => void> = []
  readonly windowFocused = new Set<() => void>()
  private readonly waiting:Array<() => void> = []
  private handles: Array<{ dispose(): void }> = []

  start(): void {
    const none = { dispose() {} }
    page.hasFocus = () => true
    Object.assign(window, {
      // The menus' state (app/renderer/menu-state.ts) of a main that never answers: the bars keep their defaults.
      tether: { onUi: () => () => {}, getUi: () => new Promise(() => {}) },
      addEventListener: (type: string, l: () => void) => { if (type === 'focus') this.windowFocused.add(l) },
      removeEventListener: (type: string, l: () => void) => { if (type === 'focus') this.windowFocused.delete(l) },
    })
    Object.assign(page, { addEventListener: (type: string, l: (ev: unknown) => void) => { if (type === 'keydown') this.keys.push(l) } })
    const lists = new Set(['agents', 'controls', 'localNetworkOpen', 'uploadOpen', 'pageDialogOpen', 'downloads', 'closedList', 'fileFolderOpen', 'leases'])
    this.handles = activate(withRest({
      ipc: () => ({
        proxy: () => anything,
        on: (name: string, l: (...args: unknown[]) => void) => { this.events.set(name, l); return none },
        invoke: (name: string, ...args: unknown[]) => {
          if (lists.has(name)) return Promise.resolve([])
          if (name === 'resourceCounts') return Promise.resolve({ active: 0, closed: 0, reserved: 0 })
          if (name === 'status') return Promise.resolve({ persistentLogins: true })
          if (name === 'get') {
            return new Promise(resolve => {
              const answer = (): void => { resolve(this.tabs.get(args[0] as string) ?? null) }
              if (this.loading) this.waiting.push(answer); else answer()
            })
          }
          return new Promise((resolve, reject) => { this.asked.push({ name, args, resolve: resolve as Asked['resolve'], reject }) })
        },
      }),
      panes: withRest({
        onDidChangeActive: (l: (...args: unknown[]) => void) => { if (!this.events.has('active')) this.events.set('active', l); return none },
        register: (t: PaneType) => { if (t.id === 'web') this.type = t; return none },
        all: () => [], describe: () => undefined, deskOf: () => undefined, personEmblem: () => undefined, refreshTab() {},
        find: (id: string) => (this.open.has(id) ? { id, api: { isMaximized: () => true } } : undefined),
      }),
      agents: withRest({ list: () => [], get: (id: string) => ({ name: id, alive: true, kind: 'claude' }), nameOf: (id: string) => id }),
      settings: withRest({ get: () => undefined }),
      surfaces: withRest({ attach: () => ({ dispose() {}, onShieldInput: () => none, state: () => undefined }) }),
      attention: { raise: () => ({ onDidActivate: () => none, update() {}, resolve() {} }) },
      layout: { scheduleSave() {} },
    }))
  }

  stop(): void { for (const h of this.handles) h?.dispose?.() }

  /** An event of main; `active` is the core's (the pane that came to the front). */
  emit(name: 'tab' | 'control' | 'pageDialog' | 'pageDialogClosed' | 'pageKey' | 'active', payload: TabInfo | ControlView | PageDialogAsk | { id: string } | string, more?: string): void {
    this.events.get(name)!(payload, more)
  }

  /** The app's window loses or gets the keyboard; losing it blurs the focused field, which stays the active element. */
  windowFocus(on: boolean): void {
    page.hasFocus = () => on
    if (on) for (const l of [...this.windowFocused]) l()
    else page.activeElement?.fire('blur')
  }

  /** Ctrl and this key, in the app. */
  key(key: string): void { for (const l of this.keys) l({ key, ctrlKey: true, preventDefault() {} }) }

  /** Main answers for the tabs it was asked about. */
  answerTabs(): void { this.loading = false; for (const go of this.waiting.splice(0)) go() }

  /** A pane of this tab, as the core makes it (and again after a move). */
  pane(tabId: string): WebPane {
    const pane = this.type.create()
    const info = this.tabs.get(tabId)!
    const id = `web:${tabId}`
    this.open.add(id)
    page.body.append(pane.element)
    pane.init({
      params: { tabId, ownerSlotId: info.ownerSlotId, url: info.url, title: info.title },
      api: {
        id, setTitle: (t: string) => { this.kept.push(t) }, updateParameters: (p: unknown) => { this.kept.push(p) },
        onDidVisibilityChange: () => ({ dispose() {} }),
      },
    })
    return pane
  }

  /** The core takes the pane out; the focused field is blurred on the way, as a browser may do. */
  take(pane: WebPane): void {
    const focused = page.activeElement
    if (focused && pane.element.contains(focused)) focused.blur()
    pane.element.remove()
    pane.dispose()
  }

  last(name: string): Asked {
    const a = this.asked.findLast(x => x.name === name)
    if (!a) throw new Error(`nothing asked: ${name}`)
    return a
  }
}
