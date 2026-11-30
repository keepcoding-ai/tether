// The real empty pane (app/renderer/empty-panel.ts) with the real chooser inside it (app/renderer/chooser.ts), on the
// stand-in page (channel-dom.ts), against a made-up host: the daemon, the layout and the person's folders are never
// reached. Every fill waits until the test answers it; the habits too. Bundled in memory by esbuild.
import { fileURLToPath } from 'node:url'
import { mock } from 'node:test'
import type { Plugin } from 'esbuild'
import { FakeElement, loadView, page } from './channel-dom.ts'
import { withEmpty } from '../../../app/shared/empty.ts'
import type { PaneWork } from '../../../app/renderer/pane-work.ts'

export { FakeElement, page }

export interface FakeChoice { kind: string; profile?: { id: string } }
type Destination = { options: Array<{ id: string; label: string; folder: 'edit' | 'fixed'; suffix?: readonly string[] }>; initial(): Promise<{ id: string; folder?: string }>; fixedFolder(id: string): Promise<string>; configure(id: string): void }

/** What the test reads of a pane, and the parts of its API it calls. */
export interface Pane extends Partial<PaneWork> {
  readonly element: FakeElement
  id: string
  blank: boolean
  readonly cwd: string
  init(p: unknown): void
  dispose(): void
  setState(s: Record<string, unknown>): void
  /** What the popup calls when the person opens from it (main.ts: `ctx.panel.fill`). */
  fill(choice: FakeChoice, cwd: string, destination?: string): Promise<string | undefined>
  renderProfiles(): void
  focus(): void
  snapshot(): { folder: string; touched: boolean; query: string; highlight: string | undefined; where: unknown; folderEdit: { text: string; base: string; rev: number } | undefined; busy: boolean; error: string | undefined; blank: boolean; recentsOpen: boolean }
}
interface Bundle {
  EmptyPanel: new (host: unknown) => Pane
  Chooser: new (host: unknown, opts: Record<string, unknown>) => { element: FakeElement; snapshot(): Pane['snapshot'] extends () => infer R ? R : never; setState(s: Record<string, unknown>): void; dispose(): void; focus(): void }
  contributeChooser(c: unknown): () => void
  registerAgentUi(ui: unknown): void
  claudeUi: unknown
  soulUi: unknown
}

let bundle: Bundle

/** The chooser and the profiles list ask the terminal's module for two labels only: they come from where they are defined. */
const slim: Plugin = {
  name: 'slim',
  setup(build) {
    build.onResolve({ filter: /\/panel\.ts$/ }, args => (args.importer.includes('app/renderer') || args.importer.includes('app\\renderer')
      ? { path: fileURLToPath(new URL('../../../app/renderer/slot-text.ts', import.meta.url)) } : undefined))
  },
}

export async function loadEmpty(): Promise<void> {
  bundle = await loadView<Bundle>('test/unit/support/empty-entry.ts', [slim])
  // The agent extensions' lists of profiles, as the renderer host registers them at startup.
  bundle.registerAgentUi(bundle.claudeUi)
  bundle.registerAgentUi(bundle.soulUi)
  // The page stand-in has no `toggleAttribute`.
  const proto = FakeElement.prototype as unknown as { toggleAttribute?(name: string, force?: boolean): boolean }
  proto.toggleAttribute ??= function (this: FakeElement, name: string, force?: boolean): boolean {
    const on = force ?? !this.hasAttribute(name)
    if (on) this.setAttribute(name, ''); else this.removeAttribute(name)
    return on
  }
}

export const PROFILES = [
  { id: 'claude', name: 'Claude', agent: 'claude', args: [], default: true },
  { id: 'soul', name: 'Soul', agent: 'soul', args: [], default: true, cwd: 'D:\\do-perfil' },
  { id: 'powershell', name: 'PowerShell', agent: 'shell', args: [], default: true },
]

export const ITEM_CLAUDE = 'claude'
export const ITEM_SOUL = 'soul'

export interface PaneOptions { cwd?: string; origin?: 'add' | 'layout'; blank?: boolean; suggest?: string; id?: string }

/** A fill that waits for its answer. */
export interface Fill { choice: FakeChoice; cwd: string; destination: string | undefined; panelId: string; reply(error?: string): Promise<void>; fail(): Promise<void>
  /** Answers at once and lets the test look before the promises run. */
  answer(error?: string): void }

const turn = (): Promise<void> => new Promise(resolve => setImmediate(resolve))
/** Lets the promises that are already answered finish (and the frames). */
export async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    // The chooser asks for the habits in a zero timer: the test's clock (mock timers on `setTimeout`) lets it go by.
    try { mock.timers.tick(1) } catch { /* the test did not mock the clock */ }
    await turn()
  }
}

export class EmptyHouse {
  fills: Fill[] = []
  changes: string[] = []
  cancels: string[] = []
  expands: Array<Record<string, unknown>> = []
  unblanks = 0
  /** The host's own view of the layout: what `onCwdChange` would have written. */
  layout = new Map<string, string>()
  habits: { folders: string[] } = { folders: [] }
  /** The habits wait for `answerHabits` when true. */
  holdHabits = false
  picked: string | null = null
  destinations = new Map<string, Destination>()
  private waiting: Array<() => void> = []
  private count = 0
  private readonly alive = new Set<Pane>()
  private stop: (() => void) | undefined
  private suggested: string | undefined
  readonly host: Record<string, unknown>

  constructor() {
    this.host = {
      profiles: () => PROFILES,
      recentProfiles: () => [],
      habits: () => this.asked(),
      pickFolder: () => Promise.resolve(this.picked),
      openProfiles: () => {},
      destinations: (kind: string) => this.destinations.get(kind),
      deskOf: () => 'desk-1',
      suggestFolder: () => this.suggested,
      fill: (panel: Pane, choice: FakeChoice, cwd: string, destination?: string) => new Promise<string | undefined>((resolve, reject) => {
        this.fills.push({
          choice, cwd, destination, panelId: panel.id,
          reply: async (error?: string) => { resolve(error); await settle() },
          fail: async () => { reject(new Error('the daemon went away')); await settle() },
          answer: (error?: string) => { resolve(error) },
        })
      }),
      cancel: (panel: Pane, origin: string) => { this.cancels.push(`${panel.id}:${origin}`) },
      expand: (_panel: Pane, state: Record<string, unknown>) => { this.expands.push(state) },
      onUnblank: () => { this.unblanks++ },
      onCwdChange: (panel: Pane) => { this.changes.push(panel.cwd); this.layout.set(panel.id, panel.cwd) },
    }
  }

  start(): void { this.stop = undefined }
  end(): void { for (const p of [...this.alive]) this.gone(p) }

  private asked(): Promise<{ desk: { folders: string[]; profiles: string[] }; global: { folders: string[]; profiles: string[] } }> {
    const set = (): { desk: { folders: string[]; profiles: string[] }; global: { folders: string[]; profiles: string[] } } =>
      ({ desk: { folders: [...this.habits.folders], profiles: [] }, global: { folders: [], profiles: [] } })
    return this.holdHabits ? new Promise(resolve => { this.waiting.push(() => { resolve(set()) }) }) : Promise.resolve(set())
  }
  async answerHabits(): Promise<void> { const all = this.waiting.splice(0); for (const a of all) a(); await settle() }

  /** A new pane, as dockview makes it. `cwd` is what its params carry. */
  async open(opts: PaneOptions = {}): Promise<Pane> {
    const pane = this.create(opts)
    await settle()
    return pane
  }

  /** The same, in one synchronous stretch (a move builds the pane there). */
  create(opts: PaneOptions = {}): Pane {
    this.suggested = opts.suggest
    const pane = new bundle.EmptyPanel(this.host)
    const id = opts.id ?? `empty:test-${++this.count}`
    pane.init({ api: { id, isActive: false, onDidActiveChange: () => ({ dispose() {} }) }, params: withEmpty(opts.cwd, opts.origin ?? 'layout', opts.blank ?? false) })
    this.alive.add(pane)
    page.body.append(pane.element)
    this.layout.set(id, pane.cwd)
    return pane
  }

  /** A pane that was never given to dockview (no `init`). */
  unmounted(): Pane { return new bundle.EmptyPanel(this.host) }

  gone(pane: Pane): void { this.alive.delete(pane); pane.dispose(); pane.element.remove() }

  /** A popup chooser, as main.ts makes it for the pane's ⤢: the same state object, no pane in it. */
  popup(state: Record<string, unknown>, onOpen: (choice: FakeChoice, cwd: string) => Promise<string | undefined> = () => Promise.resolve(undefined)): ReturnType<typeof makePopup> {
    return makePopup(this.host, state, onOpen)
  }
}

function makePopup(host: unknown, state: Record<string, unknown>, onOpen: (choice: FakeChoice, cwd: string) => Promise<string | undefined>) {
  const chooser = new bundle.Chooser(host, { mode: 'popup', origin: 'add', folder: state.folder, state, onOpen, onCancel() {} })
  page.body.append(chooser.element)
  return chooser
}

export function chooserOf(host: Record<string, unknown>, opts: Record<string, unknown>): ReturnType<typeof makePopup> {
  const chooser = new bundle.Chooser(host, opts)
  page.body.append(chooser.element)
  return chooser
}

export function contribute(c: unknown): () => void { return bundle.contributeChooser(c) }

// ---- the person's hands (as the page would call the listeners)

const at = (root: { element: FakeElement } | FakeElement, selector: string): FakeElement => {
  const e = ('element' in root ? root.element : root).querySelector(selector)
  if (!e) throw new Error(`no ${selector}`)
  return e
}
export const field = (p: { element: FakeElement } | FakeElement): FakeElement => at(p, '.ch-path-input')
export const folderText = (p: { element: FakeElement } | FakeElement): string => field(p).value

/** The keyboard goes into the folder field, which then shows the folder that applies (as its `focus` does). */
export function focusFolder(p: { element: FakeElement } | FakeElement): FakeElement {
  const f = field(p)
  f.focus()
  f.fire('focus')
  return f
}
/** Types the whole text in the folder field. */
export function type(p: { element: FakeElement } | FakeElement, text: string): void {
  const f = focusFolder(p)
  f.value = text
  f.fire('input')
}
/** The field loses the keyboard: `change` (the value differs from when it got it) and then `blur`. */
export function leaveFolder(p: { element: FakeElement } | FakeElement, changed = true): void {
  const f = field(p)
  page.activeElement = null
  if (changed) f.fire('change')
  f.fire('blur')
}
export function open(p: { element: FakeElement } | FakeElement): void { at(p, '.go').click() }
export function search(p: { element: FakeElement } | FakeElement, text: string): void { const q = at(p, '.ch-q'); q.value = text; q.fire('input') }
export function press(p: { element: FakeElement } | FakeElement, key: string): void { at(p, '.ch-q').fire('keydown', { key }) }
export function highlight(p: { element: FakeElement } | FakeElement, id: string): void {
  const row = ('element' in p ? p.element : p).querySelectorAll('.ch-item').find(r => r.dataset.id === id)
  if (!row) throw new Error(`no item ${id}`)
  row.fire('click', { detail: 1 })
}
export function highlightKind(p: { element: FakeElement } | FakeElement, kind: string): void {
  const row = ('element' in p ? p.element : p).querySelectorAll('.ch-item').find(r => r.dataset.kind === kind)
  if (!row) throw new Error(`no item of kind ${kind}`)
  row.fire('click', { detail: 1 })
}
/** A folder of the recent list, by the mouse. */
export function pickRecent(p: { element: FakeElement } | FakeElement, folder: string): void {
  const li = ('element' in p ? p.element : p).querySelectorAll('li').find(l => l.dataset.folder === folder)
  if (!li) throw new Error(`no recent ${folder}`)
  li.fire('mousedown')
}
export function openRecents(p: { element: FakeElement } | FakeElement): void { at(p, '.ch-rec').fire('mousedown') }
export const browse = (p: { element: FakeElement } | FakeElement): void => { at(p, '.ch-browse').click() }
export const expand = (p: { element: FakeElement } | FakeElement): void => { at(p, '.ch-expand').click() }
export const cancelButton = (p: { element: FakeElement } | FakeElement): void => { at(p, '.cancel').click() }
export const errorText = (p: { element: FakeElement } | FakeElement): string => at(p, '.ch-err').textContent
export const isBusy = (p: { element: FakeElement } | FakeElement): boolean => at(p, '.go').disabled
export const blankAction = (p: { element: FakeElement } | FakeElement): FakeElement => at(p, '.blank-action')
