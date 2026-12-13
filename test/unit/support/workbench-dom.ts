// The real efforts extension (extensions/efforts/renderer.ts) on the stand-in page (channel-dom.ts): its Workbench is made by
// the type it registers, as the core makes it. The daemon's lists are answered at once, unless the test says otherwise; its
// acts wait until the test answers them.
import type { ContextMenuRow } from '../../../app/renderer/ext-api.ts'
import type { PaneWork, PaneWorkDeclaration } from '../../../app/renderer/pane-work.ts'
import type { Label, Status } from '../../../extensions/efforts/rules.ts'
import { FakeElement, loadView, page } from './channel-dom.ts'
import { at, monaco, settle, type Asked } from './effort-dom.ts'

export interface Bench extends Partial<PaneWork> {
  readonly element: FakeElement
  init(p: unknown): void
  dispose(): void
}

interface PaneType {
  id: string
  work?: PaneWorkDeclaration
  create(): Bench
  has(id: string): boolean
  focus(id: string): void
}

interface BenchModule {
  activate(ui: unknown): Array<{ dispose(): void }>
  effortEmbeds: { create(opener?: unknown): Promise<void>; dock(home: unknown): { dispose(): void } }
  setSelectMenu(host: (x: number, y: number, rows: ContextMenuRow[]) => undefined): void
}

export const BENCH = 'efforts:workbench'

let mod: BenchModule
/** The rows of the last select opened. */
let rows: ContextMenuRow[] = []

export async function loadWorkbench(): Promise<void> {
  mod = await loadView<BenchModule>('test/unit/support/workbench-entry.ts', [monaco])
  mod.setSelectMenu((_x, _y, menu) => { rows = menu; return undefined })
}

export const label = (id: string, over: Partial<Label> = {}): Label => ({ id, text: `Etiqueta ${id}`, fg: '#16181d', bg: '#ffffff', ...over })

export const summary = (id: string, status: Status = 'doing'): object => ({
  id, title: `Frente ${id}`, status, owner: 'a1', ownerName: 'ana', labels: [], openDecisions: 0, updated: '2026-01-01T00:00:00.000Z',
})

/** The app of a test, with the extension on. */
export class BenchHouse {
  agents = [{ id: 'a1', name: 'ana' }, { id: 'a2', name: 'bia' }]
  desks = [{ id: 'm1', name: 'Obra' }, { id: 'm2', name: 'Horta' }]
  desk = 'm1'
  labels = [label('l1'), label('l2', { pinned: true })]
  efforts = [summary('e_1')]
  asked: Asked[] = []
  /** The lists wait for `answerLists`. */
  loading = false
  /** The lists are refused with this. */
  broken: Error | undefined
  /** Every parameter a Workbench kept. */
  params: Array<Record<string, unknown>> = []
  /** The panes the extension opened or revealed. */
  opened: string[] = []
  type!: PaneType
  readonly hooks = new Map<string, (...args: never[]) => unknown>()
  private lists: Array<() => void> = []
  private readonly events = new Map<string, (payload: unknown) => void>()
  private readonly world = new Set<() => void>()
  private readonly alive = new Set<Bench>()
  private handles: Array<{ dispose(): void }> = []

  /** The extension is turned on. */
  start(): void {
    const none = { dispose() {} }
    const onWorld = (l: () => void): { dispose(): void } => { this.world.add(l); return { dispose: () => { this.world.delete(l) } } }
    this.handles = mod.activate({
      daemon: {
        request: (name: string, args: Record<string, unknown>) => this.request(name, args),
        onEvent: (name: string, l: (payload: unknown) => void) => { this.events.set(name, l); return none },
      },
      panes: {
        register: (t: PaneType) => { if (t.id === 'efforts-workbench') this.type = t; return none },
        find: () => undefined, close() {},
        agent: () => undefined, personEmblem: () => undefined, onDidChangeEmblems: () => none, moderatorName: () => undefined,
        open: (spec: { id: string }) => { this.opened.push(spec.id) },
        reveal: (id: string) => { this.opened.push(id) },
        peekNew: (_type: string, spec: { id: string }) => { this.opened.push(spec.id) },
      },
      agents: {
        list: () => this.agents.map(a => ({ slotId: a.id, name: a.name, alive: true })),
        get: () => undefined, nameOf: (id: string) => id, onDidChange: onWorld,
      },
      desks: { list: () => this.desks, tree: () => ({ desks: [] }), activeId: () => this.desk, onDidChange: onWorld, onDidChangeTree: () => none },
      commands: { registerCommand: () => none },
      test: { expose: (name: string, fn: (...args: never[]) => unknown) => { this.hooks.set(name, fn) } },
    })
  }

  private request(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (name === 'code_many') return Promise.resolve({ efforts: [] })
    if (name !== 'labels' && name !== 'list') return new Promise((resolve, reject) => { this.asked.push({ name, args, resolve: v => { resolve(v ?? {}) }, reject }) })
    if (this.broken) return Promise.reject(this.broken)
    const answer = (): unknown => structuredClone(name === 'labels' ? { labels: this.labels } : { efforts: this.efforts })
    return this.loading ? new Promise(resolve => { this.lists.push(() => { resolve(answer()) }) }) : Promise.resolve(answer())
  }

  /** The lists that wait are answered, and the ones after them. */
  async answerLists(): Promise<void> {
    this.loading = false
    for (const l of this.lists.splice(0)) l()
    await settle()
  }

  /** The last act asked, with this name. */
  last(name: string): Asked {
    const a = this.asked.findLast(x => x.name === name)
    if (!a) throw new Error(`nothing asked: ${name}`)
    return a
  }

  /** The labels are these now: the daemon's event. */
  async setLabels(labels: Label[]): Promise<void> {
    this.labels = labels
    this.events.get('labels')!({ labels: structuredClone(labels) })
    await settle()
  }

  /** An effort was made or changed: the daemon's event. */
  async setEffort(effort: object): Promise<void> {
    this.efforts = [effort]
    this.events.get('effort')!({ id: (effort as { id: string }).id, summary: structuredClone(effort) })
    await settle()
  }

  /** The agents or the desks are these now. */
  async setWorld(world: Partial<Pick<BenchHouse, 'agents' | 'desks'>>): Promise<void> {
    Object.assign(this, world)
    for (const l of [...this.world]) l()
    await settle()
  }

  async open(params: object = {}): Promise<Bench> {
    const bench = this.type.create()
    this.alive.add(bench)
    page.body.append(bench.element)
    bench.init({ params, title: 'Bancada', api: { id: BENCH, title: '', updateParameters: (p: Record<string, unknown>) => { this.params.push(p) } } })
    await settle()
    return bench
  }

  gone(bench: Bench): void {
    this.alive.delete(bench)
    bench.dispose()
    bench.element.remove()
  }

  end(): void {
    for (const b of [...this.alive]) this.gone(b)
    for (const h of this.handles) h.dispose()
  }

  /** "Nova frente" from elsewhere (the Regency). */
  createElsewhere(): void { void mod.effortEmbeds.create() }

  /** The Regency gives the Workbench a home: it is a fixed tab there. */
  dock(): { dispose(): void } { return mod.effortEmbeds.dock({ reveal: () => true, openEffort: () => true }) }
}

/** Picks an option of a select by its words. */
export function pick(select: FakeElement, words: string): void {
  rows = []
  select.click()
  const row = rows.find(r => r !== 'sep' && 'run' in r && r.label === words)
  if (!row) throw new Error(`no option ${words}: ${JSON.stringify(rows.map(r => (r !== 'sep' && 'label' in r ? r.label : '')))}`)
  ;(row as { run(): void }).run()
}

export { at, FakeElement, page, settle }
