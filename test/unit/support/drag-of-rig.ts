// Desks and pads to drag panes over: the real Desk with its own constructor (app/renderer/desk.ts), the real drag of an
// unborn pane, dockview's real transfer, and main.ts's own `beginDragOf`, `savedPadOf` and `dropOnDesk`, taken out of its
// source by name (main.ts runs the whole window and cannot be loaded). Stand-ins: the page (channel-dom.ts), the grid and the
// docks of dockview, the layout file and the quick view's card.
//
// Not proven here: what a browser and the real dockview do with the events (the overlays, the order of the events).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'esbuild'
import ts from 'typescript'
import { FakeElement, loadView, page } from './channel-dom.ts'

export interface Options { id: string; component: string; title?: string; params?: Record<string, unknown>; position?: Position }
interface Position { referenceGroup?: string; referencePanel?: string; direction?: string; index?: number }
interface Panel { id: string; component: string; group: Group; params: Record<string, unknown>; title: string | undefined; api: { setActive(): void } }
interface Group { id: string; panels: Panel[]; element: FakeElement; activePanel?: Panel }
export interface Transfer { viewId: string; groupId: string; panelId: string | null }
interface Emitter { (listener: (e: never) => void): void; emit(e?: unknown): void }

interface RealDesk {
  meta: { id: string; name: string; color: number }
  readonly frames: Map<string, { id: string; dock: Dock; element: FakeElement }>
  readonly panels: Panel[]
  readonly activePanel: Panel | undefined
  getPanel(id: string): Panel | undefined
  addPanel(o: Options, target?: { level: string; placement: string }): Panel
  fromJSON(desk: object): void
  fromEmpty(): void
  dispose(): void
}
interface Unborn { options: Options; resolve(): string; beforeBirth(): void }
interface Lib {
  LocalSelectionTransfer: { getInstance(): { getData(proto: object): Transfer[] | undefined; setData(data: Transfer[], proto: object): void; clearData(proto: object): void } }
  PanelTransfer: new (viewId: string, groupId: string, panelId: string) => Transfer
  Desk: new (el: FakeElement, host: object, theme: object) => RealDesk
  beginPaneDrag(id: string, ev: object): boolean
  deskHolding(id: string): RealDesk | undefined
  draggedPaneId(): string | undefined
  unbornDragged(): Unborn | undefined
  paneDropOnDesk(pane: string | undefined, deskId: string | undefined): { slotId: string; deskId: string } | undefined
}
interface MainCode {
  beginDragOf(options: Options, ev: object): boolean
  dropOnDesk(ask: { slotId: string; deskId: string }, unborn: Unborn | undefined): void
}

// ---------- dockview ----------

function emitter(): Emitter {
  const listeners: Array<(e: never) => void> = []
  return Object.assign((l: (e: never) => void) => { listeners.push(l) }, { emit: (e?: unknown) => { for (const l of listeners) l(e as never) } })
}

let views = 0
let groups = 0
/** Components the docks refuse to build. */
export const broken = new Set<string>()

/** A frame's dockview: groups of tabs, placed as `addPanel` says, and the two events of a drag that comes from outside. */
export class Dock {
  readonly id = `view-${++views}`
  groups: Group[] = []
  activePanel: Panel | undefined
  readonly onDidAddPanel = emitter()
  readonly onDidRemovePanel = emitter()
  readonly onDidAddGroup = emitter()
  readonly onDidRemoveGroup = emitter()
  readonly onDidMaximizedGroupChange = emitter()
  readonly onDidLayoutChange = emitter()
  readonly onDidActivePanelChange = emitter()
  readonly onUnhandledDragOver = emitter()
  readonly onDidDrop = emitter()
  readonly onDidMovePanel = emitter()

  get panels(): Panel[] { return this.groups.flatMap(g => g.panels) }
  getPanel(id: string): Panel | undefined { return this.panels.find(p => p.id === id) }
  getGroup(id: string): Group | undefined { return this.groups.find(g => g.id === id) }

  addPanel(o: Options): Panel {
    if (broken.has(o.component)) throw new Error(`${o.component} does not build`)
    if (this.getPanel(o.id)) throw new Error(`two panes ${o.id}`)
    const { referenceGroup, referencePanel, direction, index } = o.position ?? {}
    const near = referenceGroup ? this.getGroup(referenceGroup) : referencePanel ? this.getPanel(referencePanel)?.group : undefined
    if ((referenceGroup || referencePanel) && !near) throw new Error('no such reference')
    const group = direction && direction !== 'within' ? this.newGroup(near, direction) : near ?? this.activePanel?.group ?? this.groups[0] ?? this.newGroup()
    const panel: Panel = { id: o.id, component: o.component, title: o.title, params: o.params ?? {}, group, api: { setActive: () => { this.activePanel = panel; this.onDidActivePanelChange.emit(panel) } } }
    group.panels.splice(index ?? group.panels.length, 0, panel)
    this.onDidAddPanel.emit(panel)
    panel.api.setActive()
    return panel
  }

  private newGroup(near?: Group, direction = 'right'): Group {
    const group: Group = { id: `group-${++groups}`, panels: [], element: new FakeElement('div') }
    const before = direction === 'left' || direction === 'above'
    const at = near ? this.groups.indexOf(near) + (before ? 0 : 1) : before ? 0 : this.groups.length
    this.groups.splice(at, 0, group)
    this.onDidAddGroup.emit(group)
    return group
  }

  removePanel(p: Panel): void {
    p.group.panels = p.group.panels.filter(x => x.id !== p.id)
    this.groups = this.groups.filter(g => g.panels.length > 0)
    if (this.activePanel?.id === p.id) this.activePanel = this.panels[0]
    this.onDidRemovePanel.emit(p)
  }

  fromJSON(view: { panels: Record<string, { id: string; contentComponent: string; title?: string; params?: Record<string, unknown> }> }): void {
    for (const p of Object.values(view.panels)) this.addPanel({ id: p.id, component: p.contentComponent, ...(p.title ? { title: p.title } : {}), ...(p.params ? { params: p.params } : {}) })
  }
  clear(): void { for (const p of this.panels) this.removePanel(p) }
  dispose(): void { this.groups = [] }
}

/** The grid of a desk: a row of frames. */
function createGridview(el: FakeElement, opts: { createComponent(o: { id: string }): object }): object {
  type Cell = { id: string; element: FakeElement; getComponent(): unknown }
  let cells: Cell[] = []
  const added = emitter()
  const removed = emitter()
  const add = ({ id }: { id: string }): Cell => {
    const cell = opts.createComponent({ id }) as Cell
    cells.push(cell)
    el.append(cell.element)
    cell.getComponent()
    added.emit(cell)
    return cell
  }
  const leaf = (id: string): object => ({ type: 'leaf', size: 1, data: { id, component: 'frame' } })
  const leaves = (node: { type: string; data: unknown }): string[] => (node.type === 'leaf' ? [(node.data as { id: string }).id] : (node.data as Array<typeof node>).flatMap(leaves))
  return {
    component: { onDidMaximizedChange() {}, gridview: { root: { children: [] }, insertOrthogonalSplitviewAtRoot() {} }, hasMaximizedGroup: () => false },
    get panels() { return cells },
    onDidAddPanel: added, onDidRemovePanel: removed, onDidActivePanelChange() {}, onDidLayoutChange() {},
    addPanel: add,
    removePanel: (c: Cell) => { cells = cells.filter(x => x.id !== c.id); c.element.remove(); removed.emit(c) },
    toJSON: () => ({ grid: { orientation: 'HORIZONTAL', width: 1, height: 1, root: { type: 'branch', data: cells.map(c => leaf(c.id)) } } }),
    fromJSON: (json: { grid: { root: { type: string; data: unknown } } }) => { for (const id of leaves(json.grid.root)) add({ id }) },
    clear: () => { for (const c of cells) removed.emit(c); cells = [] },
    dispose() {},
  }
}

/** desk.ts's dockview: the real transfer, and the grid and docks of this file. */
const dockview: Plugin = {
  name: 'dockview-stand-in',
  setup: build => {
    build.onResolve({ filter: /^dockview-core$/ }, a => (a.namespace === 'stand-in' ? undefined : { path: 'dockview-core', namespace: 'stand-in' }))
    build.onLoad({ filter: /.*/, namespace: 'stand-in' }, () => ({
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
      contents: `
        export { LocalSelectionTransfer, PanelTransfer } from 'dockview-core'
        export const createGridview = (...a) => globalThis.dragOfDockview.createGridview(...a)
        export const createDockview = (...a) => globalThis.dragOfDockview.createDockview(...a)
        export class GridviewPanel { constructor(id) { this.id = id; this.element = document.createElement('div') } }
      `,
    }))
  },
}

// ---------- the page ----------

const heard = new Map<string, Array<(ev: object) => void>>()
/** Who listens on the document, by event. */
export const listening = (): string[] => [...heard].filter(([, l]) => l.length > 0).map(([type, l]) => `${type} ${l.length}`).sort()
/** An event that reaches the document. */
export function onPage(type: string, ev: object = {}): void { for (const l of [...heard.get(type) ?? []]) l(ev) }

const box = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0 }

let lib: Lib
export async function loadDrag(): Promise<void> {
  Object.assign(globalThis, { dragOfDockview: { createGridview, createDockview: () => new Dock() } })
  lib = await loadView<Lib>('test/unit/support/drag-of-entry.ts', [dockview])
  Object.assign(page, {
    addEventListener: (type: string, l: (ev: object) => void) => { if (!heard.get(type)?.includes(l)) heard.set(type, [...heard.get(type) ?? [], l]) },
    removeEventListener: (type: string, l: (ev: object) => void) => { heard.set(type, (heard.get(type) ?? []).filter(x => x !== l)) },
    querySelector: (s: string) => page.body.querySelector(s),
  })
}

// ---------- main.ts's own code ----------

const NAMES = ['beginDragOf', 'savedPadOf', 'dropOnDesk', 'scopePad', 'padScope', 'frameKeyOf', 'frameSourcesOf']
let code: string | undefined
function mainCode(): string {
  const text = readFileSync(new URL('../../../app/renderer/main.ts', import.meta.url), 'utf8')
  const source = ts.createSourceFile('main.ts', text, ts.ScriptTarget.Latest)
  const found = source.statements.filter(s => ts.isFunctionDeclaration(s) && NAMES.includes(s.name?.text ?? ''))
  if (found.length !== NAMES.length) throw new Error('a function of main.ts changed its name')
  return ts.transpileModule(found.map(s => text.slice(s.getStart(source), s.end)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } }).outputText
}

// ---------- the window ----------

class FramesPad {
  readonly desk: RealDesk
  constructor(desk: RealDesk) { this.desk = desk }
}

/** A saved pad or desk: one frame with these panes, as layout.json keeps it. */
export function saved(...ids: string[]): object {
  const panels = Object.fromEntries(ids.map(id => [id, { id, contentComponent: 'paper', title: id }]))
  const grid = { orientation: 'HORIZONTAL', width: 1, height: 1, root: { type: 'branch', data: [{ type: 'leaf', size: 1, data: { id: 'frame-1', component: 'frame' } }] } }
  return { frames: { grid, views: { 'frame-1': { grid: { orientation: 'HORIZONTAL', width: 1, height: 1, root: { type: 'branch', data: [{ type: 'leaf', data: { id: '1', views: ids } }] } }, panels } } } }
}

export interface Place { desk: RealDesk; el: FakeElement }

export class Window {
  /** What happened, in order. */
  readonly story: string[] = []
  readonly places = new Map<string, Place>()
  readonly types = [{ component: 'paper' }, { component: 'blank' }]
  /** The panel pad, the desk pad and the global one, as the file keeps them. */
  readonly layout = { desks: [] as Array<{ id: string; pads?: Record<string, unknown> }>, sidebars: { pads: {} as Record<string, unknown> } }
  readonly card = {
    screenId: undefined as string | undefined,
    close: (): void => { this.story.push(`card closes ${this.card.screenId}`); this.card.screenId = undefined },
  }
  private readonly main: MainCode

  constructor(...desks: string[]) {
    broken.clear()
    for (const id of desks) this.place(id).desk.fromEmpty()
    this.main = this.assemble()
    this.story.length = 0
  }

  /** A desk, or a pad of `panel` (which never takes that panel in), or any single-frame pad. */
  place(id: string, opts: { single?: boolean; panel?: string } = {}): Place {
    const el = new FakeElement('div')
    el.getBoundingClientRect = () => box
    page.body.append(el)
    const desk = new lib.Desk(el, {
      dockviewOptions: () => ({}),
      onLayoutChange() {}, onEdge() {}, onPanelsChange() {},
      ...(opts.single ? { singleFrame: true } : {}),
      paneOptions: (p: Panel) => ({ id: p.id, component: p.component, title: p.title, params: p.params }),
      carryPanes: (unit: { ids: string[]; remove(): void; add(): void }, moved: () => void) => { this.story.push(`carry ${unit.ids.join()}`); unit.remove(); unit.add(); moved() },
      isBlankPane: (pane: string) => pane.startsWith('blank'),
      ...(opts.panel ? { refusePane: (pane: string) => (pane === opts.panel ? 'its own pad' : undefined) } : {}),
      onPaneDropped: (pane: string) => { this.story.push(`dropped ${pane} on ${id}`) },
    }, { name: 'test', className: 'test' })
    desk.meta = { id, name: id, color: 0 }
    const at = { desk, el }
    this.places.set(id, at)
    return at
  }

  private assemble(): MainCode {
    const { places, layout } = this
    const pads = [{ id: 'panel-pad', scope: 'panel', frames: true }, { id: 'desk-pad', scope: 'desk', frames: true }, { id: 'all-pad', scope: 'global', frames: true }, { id: 'list', scope: 'global' }]
    const env: Record<string, unknown> = {
      ...lib, FramesPad,
      findPanel: (id: string) => lib.deskHolding(id)?.getPanel(id),
      layoutJSON: () => layout,
      deskPadsOf: () => layout.desks,
      padRegistry: { all: () => pads, get: (id: string) => pads.find(p => p.id === id) },
      paneTypes: { all: () => this.types },
      framePadFor: () => undefined,
      empties: new Map(),
      // As the side bars build a view that never showed: from what the file keeps (none when no extension registered the pad).
      sidebars: { viewOf: (padId: string, owner?: string) => {
        this.story.push(`mount ${padId}${owner ? `@${owner}` : ''}`)
        if (this.unregistered.has(padId)) return undefined
        const state = padId === 'desk-pad' ? layout.desks.find(d => d.id === owner)?.pads?.[padId] : layout.sidebars.pads[owner ? `${padId}@${owner}` : padId]
        const { desk } = this.place(`pad:${padId}`, { single: true, ...(padId === 'panel-pad' && owner ? { panel: owner } : {}) })
        desk.fromJSON({ ...desk.meta, ...(state as object) })
        return new FramesPad(desk)
      } },
      peekCard: this.card,
      desks: { desk: (id: string) => places.get(id)?.desk, activeDeskId: 'desk-1' },
      openMove: (pane: string, _from: undefined, desk: string) => { this.story.push(`Mover… ${pane} ${desk}`) },
      focusPane: (id: string) => { this.story.push(`keyboard ${id}`) },
      refreshSessions() {}, renderStrip() {}, scheduleSave: () => { this.story.push('saved') },
    }
    return new Function(...Object.keys(env), `${code ??= mainCode()}\nreturn { beginDragOf, dropOnDesk }`)(...Object.values(env)) as MainCode
  }
  /** Pads whose extension is not there: their views are not built. */
  readonly unregistered = new Set<string>()

  // ---------- what the person does ----------

  /** A `dragstart` on some row, which asks for the drag of this pane. */
  start(options: Options): boolean {
    onPage('dragstart')
    return this.main.beginDragOf(options, this.event())
  }
  /** The `dragstart` of the pane's own tab, as the panel pad's manager asks for it. */
  startTab(id: string): boolean {
    onPage('dragstart')
    return lib.beginPaneDrag(id, this.event())
  }
  readonly data: string[] = []
  private event(): object { return { dataTransfer: { setData: (_t: string, v: string) => { this.data.push(v) }, effectAllowed: '' } } }

  dock(desk: string, frame = 'frame-1'): Dock { return this.places.get(desk)!.desk.frames.get(frame)!.dock }

  /** Whether the frame's dockview shows a drop target, then the drop there. `pane`: the one whose group is under the pointer. */
  drop(desk: string, pane: string, position = 'center', index?: number): boolean {
    const dock = [...this.places.get(desk)!.desk.frames.values()].find(f => f.dock.getPanel(pane))!.dock
    const getData = (): Transfer | undefined => this.transfer()
    let accepted = false
    dock.onUnhandledDragOver.emit({ getData, accept: () => { accepted = true } })
    if (!accepted) return false
    onPage('drop')
    dock.onDidDrop.emit({ getData, position, group: dock.getPanel(pane)!.group, index })
    return true
  }

  /** Over the desk itself at this point, then the drop there: its outer edge or an empty frame. Says which zone showed. */
  dropAt(desk: string, x: number, y: number): string | undefined {
    const { el } = this.places.get(desk)!
    for (const f of this.places.get(desk)!.desk.frames.values()) f.element.getBoundingClientRect = () => box
    el.fire('dragover', { clientX: x, clientY: y })
    const zone = el.querySelector('.desk-drop-hint')?.dataset.zone
    onPage('drop')
    el.fire('drop', { clientX: x, clientY: y })
    return zone
  }

  /** On a desk's name in the capsule, as main.ts `dropPane` hears it. */
  dropOnName(desk: string): void {
    const ask = lib.paneDropOnDesk(lib.draggedPaneId(), desk)
    const unborn = lib.unbornDragged()
    onPage('drop')
    if (ask) setTimeout(() => { this.main.dropOnDesk(ask, unborn) }, 0)
  }

  // ---------- what there is ----------

  transfer(): Transfer | undefined { return lib.LocalSelectionTransfer.getInstance().getData(lib.PanelTransfer.prototype)?.[0] }
  /** Another drag's transfer, put by dockview itself. */
  takeOver(id: string): void { lib.LocalSelectionTransfer.getInstance().setData([new lib.PanelTransfer('v', 'g', id)], lib.PanelTransfer.prototype) }
  dragged(): string | undefined { return lib.draggedPaneId() }
  unborn(): boolean { return lib.unbornDragged() !== undefined }
  /** Each place's frames, each a list of groups, each the ids of its tabs. */
  shape(desk: string): string[][][] { return [...this.places.get(desk)!.desk.frames.values()].map(f => f.dock.groups.map(g => g.panels.map(p => p.id))) }
  /** Every place with a pane of this id, one entry for each pane. */
  where(id: string): string[] { return [...this.places].flatMap(([name, p]) => p.desk.panels.filter(x => x.id === id).map(() => name)) }
  count(): number { return [...this.places.values()].reduce((n, p) => n + p.desk.panels.length, 0) }
  end(): void {
    onPage('dragend')
    lib.LocalSelectionTransfer.getInstance().clearData(lib.PanelTransfer.prototype)
    for (const { desk } of this.places.values()) desk.dispose()
  }
}
