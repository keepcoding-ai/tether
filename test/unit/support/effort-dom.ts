// The real effort pane (extensions/efforts/renderer/effort-pane.ts) on the stand-in page (channel-dom.ts), over a daemon that
// answers when the test says so. Monaco is a stand-in too: a model that holds a text, found in the editor's place.
import type { Plugin } from 'esbuild'
import type { PaneWork } from '../../../app/renderer/pane-work.ts'
import type { Decision, Effort } from '../../../extensions/efforts/rules.ts'
import type { EffortRead } from '../../../extensions/efforts/renderer/effort-rules.ts'
import { FakeElement, loadView, page } from './channel-dom.ts'

const MONACO = `
export const monaco = {
  KeyMod: { CtrlCmd: 1 }, KeyCode: { KeyS: 2 },
  editor: {
    createModel(text) {
      let value = text, gone = false
      return {
        getValue() { if (gone) throw new Error('disposed model'); return value },
        setValue(v) { value = v },
        dispose() { gone = true },
      }
    },
    create(place, { model }) {
      place.model = model
      return { getContentHeight: () => 100, layout() {}, onDidContentSizeChange() {}, addCommand() {}, focus() {}, dispose() { place.model = undefined } }
    },
  },
}
export const colorizeCode = async () => ''
export const defineTheme = () => ''
export const THEME_NAME = {}
export const tokenColorsCss = () => ''
`
export const monaco: Plugin = {
  name: 'monaco',
  setup(b) { b.onLoad({ filter: /app[\\/]renderer[\\/]monaco\.ts$/ }, () => ({ contents: MONACO, loader: 'js' })) },
}

export interface Pane { readonly element: FakeElement; init(p: unknown): void; dispose(): void }
export interface EffortModule {
  EffortPane: new (host: unknown, effortId: string) => Pane
  EffortPaneShell: new (host: unknown, live: Set<unknown>) => Pane & Required<Pick<PaneWork, 'pending' | 'capture' | 'restore' | 'leaving'>>
}
export const loadEffortPane = (): Promise<EffortModule> => loadView('extensions/efforts/renderer/effort-pane.ts', [monaco])

/** A request the daemon has not answered. */
export interface Asked { name: string; args: Record<string, unknown>; resolve(v?: unknown): void; reject(e: Error): void }

export const EFFORT = 'e_1'

export const effort = (over: Partial<Effort> = {}): Effort => ({
  id: EFFORT, title: 'Obra', status: 'doing', owner: 'a1', ownerName: 'ana', labels: [], now: 'medindo',
  created: '2026-01-01T00:00:00.000Z', createdBy: 'a1', createdByName: 'ana', updated: '2026-01-01T00:00:00.000Z', updatedBy: 'a1', updatedByName: 'ana',
  ...over,
} as Effort)

export const decision = (id: string, over: Partial<Decision> = {}): Decision => ({
  id, question: `Pergunta ${id}`, askedBy: 'a1', askedByName: 'ana', askedAt: `2026-01-01T00:00:0${id.slice(1)}.000Z`, ...over,
})

export const attachment = (name: string, modified = '1'): object => ({ name, size: 5, modified })

/** The daemon of a test: `now` is what a read gives; every act waits in `asked`. */
export class FakeDaemon {
  now: EffortRead = { effort: effort(), body: 'texto', decisions: [], attachments: [], activity: [] }
  asked: Asked[] = []
  /** The reads wait too. */
  loading = false
  /** The reads are refused with this. */
  broken: (Error & { code?: string }) | undefined
  private readonly listeners = new Set<(c: unknown) => void>()

  request(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (name === 'read' && this.broken) return Promise.reject(this.broken)
    if (name === 'read' && !this.loading) return Promise.resolve(structuredClone(this.now))
    if (name === 'path') return Promise.resolve({ path: `C:\\frentes\\${EFFORT}\\EFFORT.md` })
    return new Promise((resolve, reject) => {
      this.asked.push({ name, args, resolve: v => { resolve(v ?? (name === 'read' ? structuredClone(this.now) : {})) }, reject })
    })
  }

  /** The acts asked so far (no reads). */
  get acts(): string[] { return this.asked.filter(a => a.name !== 'read').map(a => a.name) }

  /** The last act asked, with this name. */
  last(name: string): Asked {
    const a = this.asked.findLast(x => x.name === name)
    if (!a) throw new Error(`nothing asked: ${name}`)
    return a
  }

  /** The `effort` event after a change. */
  async change(over: Partial<EffortRead>): Promise<void> {
    this.now = { ...this.now, ...over }
    for (const l of [...this.listeners]) l({ kind: 'effort', id: EFFORT })
    await settle()
  }

  readonly client = {
    request: (name: string, args: Record<string, unknown>) => this.request(name, args),
    readCode: async () => [],
    get: () => undefined, labels: () => [], label: () => undefined,
    onDidChange: (l: (c: unknown) => void) => { this.listeners.add(l); return { dispose: () => { this.listeners.delete(l) } } },
  }
}

/** Lets every promise already answered, and the frame of a repaint, run. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await new Promise(resolve => { setImmediate(resolve) })
}

export function at(root: { element: FakeElement }, selector: string): FakeElement {
  const e = root.element.querySelector(selector)
  if (!e) throw new Error(`nothing at ${selector}`)
  return e
}

/** What typing does: the focus, the value and the event. */
export function type(root: { element: FakeElement }, selector: string, text: string): FakeElement {
  const e = at(root, selector)
  e.focus()
  e.value = text
  e.fire('input')
  return e
}

/** The body's text in the editor (undefined: not editing). */
export const model = (root: { element: FakeElement }): { getValue(): string; setValue(v: string): void } | undefined =>
  (at(root, '.ef-bd-editor') as unknown as { model?: { getValue(): string; setValue(v: string): void } }).model

export { FakeElement, page }
