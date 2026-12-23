// The real Desk (app/renderer/desk.ts) over a made-up dock and grid, for the tests of what closes and moves panes. The
// dock keeps real shells, which the test builds, and follows dockview's order on removal: off the page, off the list, the
// event, then the content is disposed. It knows nothing of drafts: it carries what dockview carries (the options).
export interface Options {
  id: string
  title?: string
  component?: string
  tabComponent?: string
  params?: Record<string, unknown>
  position?: { referencePanel?: string; direction?: string; referenceGroup?: Group }
}
export interface Group { id: string; panels: Panel[] }
export interface PanelApi {
  readonly id: string
  readonly title: string | undefined
  setTitle(title: string): void
  updateParameters(params: Record<string, unknown>): void
  setActive(): void
  moveTo(to: { group: Group; position: string }): void
}
export interface Panel {
  id: string
  readonly title: string | undefined
  readonly params: Record<string, unknown>
  component: string | undefined
  group: Group
  shell: Shell
  api: PanelApi
}
export interface Shell { readonly content: object; init(p: unknown): void; dispose(): void }
interface SavedView { id: string; title?: string | undefined; contentComponent?: string | undefined; tabComponent?: string | undefined; params: Record<string, unknown> }
export interface View { panels: Record<string, SavedView>; group: string; grid?: Record<string, unknown> }
export interface Frame { id: string; dock: Dock; element: { classList: { toggle(): void } }; dockEl: { classList: { toggle(): void } } }
export interface Desk {
  frames: Map<string, Frame>
  readonly panels: Panel[]
  readonly activeFrame: Frame | undefined
  getPanel(id: string): Panel | undefined
  frameOf(id: string): Frame | undefined
  addPanel(o: Options): Panel
  removePanel(p: Panel): void
  wireFrame(f: Frame): void
}

/** What the test gives the docks of a desk. */
export interface DockHost {
  log(line: string): void
  /** A new shell for a pane, as main.ts `createComponent` makes it; the dock calls its `init`. */
  build(options: Options): Shell
  /** The pane's shell goes on the page (before its `init`). */
  show?(shell: Shell): void
  /** A removal starts: the shell leaves the page here. */
  hide?(shell: Shell, id: string): void
  /** A pane kept these params. */
  kept?(params: Record<string, unknown>): void
}

let groups = 0

/** A frame's dockview. */
export class Dock {
  groups: Group[] = []
  /** Panes it refuses to build. */
  refuses = new Set<string>()
  /** How often it refuses (fewer than one attempt each when it should recover). */
  refusals = Infinity
  private readonly removed: Array<() => void> = []
  private readonly name: string
  private readonly host: DockHost
  constructor(name: string, host: DockHost) { this.name = name; this.host = host }

  get panels(): Panel[] { return this.groups.flatMap(g => g.panels) }
  getPanel(id: string): Panel | undefined { return this.panels.find(p => p.id === id) }

  addPanel(o: Options): Panel {
    const { referencePanel, referenceGroup, direction } = o.position ?? {}
    const where = referenceGroup ? ` in ${referenceGroup.id}` : referencePanel ? ` ${direction} ${referencePanel}` : ''
    if (this.refuses.has(o.id) && this.refusals-- > 0) { this.host.log(`refuse ${o.id} @${this.name}${where}`); throw new Error(`no room for ${o.id}`) }
    this.host.log(`add ${o.id} @${this.name}${where}`)
    const near = referenceGroup ?? (referencePanel ? (direction === 'within' ? this.getPanel(referencePanel)?.group : undefined) : this.groups[0])
    return this.put(o, near ?? this.newGroup(`g${++groups}`))
  }

  private newGroup(id: string): Group { const g: Group = { id, panels: [] }; this.groups.push(g); return g }

  private put(o: Options, group: Group): Panel {
    const { id, component } = o
    let title = o.title
    let params = { ...o.params }
    const shell = this.host.build(o)
    const panel: Panel = {
      id, component, group, shell,
      get title() { return title },
      get params() { return params },
      api: {
        id,
        get title() { return title },
        setTitle: t => { title = t },
        updateParameters: p => { params = { ...params, ...p }; this.host.kept?.(p) },
        setActive: () => { this.host.log(`active ${id}`) },
        moveTo: to => { this.host.log(`moveTo ${id} ${to.position} ${to.group.id}`) },
      },
    }
    this.host.show?.(shell)
    shell.init({ api: panel.api, title, params })
    group.panels.push(panel)
    return panel
  }

  removePanel(p: Panel): void {
    this.host.hide?.(p.shell, p.id)
    p.group.panels = p.group.panels.filter(x => x !== p)
    this.host.log(`remove ${p.id} @${this.name}`)
    for (const l of this.removed) l()
    p.shell.dispose()
    this.groups = this.groups.filter(g => g.panels.length > 0)
  }

  toJSON(): View {
    return {
      panels: Object.fromEntries(this.panels.map(p => [p.id, { id: p.id, title: p.title, contentComponent: p.component, params: p.params }])),
      group: this.groups[0]?.id ?? '',
      grid: {},
    }
  }
  fromJSON(view: View): void {
    this.host.log(`load ${Object.keys(view.panels).join(',')} @${this.name}`)
    if (Object.keys(view.panels).some(id => this.refuses.has(id))) throw new Error('view refused')
    const g = this.newGroup(view.group)
    for (const { id, title, contentComponent, params } of Object.values(view.panels)) {
      this.put({ id, params, ...(title ? { title } : {}), ...(contentComponent ? { component: contentComponent } : {}) }, g)
    }
  }
  clear(): void { for (const p of this.panels) this.removePanel(p) }

  onDidRemovePanel(l: () => void): void { this.removed.push(l) }
  onDidAddPanel(): void {}
  onDidLayoutChange(): void {}
  onDidActivePanelChange(): void {}
  onUnhandledDragOver(): void {}
  onDidDrop(): void {}
  onDidMovePanel(): void {}
  onDidAddGroup(): void {}
  onDidRemoveGroup(): void {}
  onDidMaximizedGroupChange(): void {}
}

/** A real Desk (`proto`: the bundle's `Desk.prototype`) without its constructor, with these frames and panes. */
export function makeDesk(proto: object, host: DockHost, name: string, frames: Record<string, readonly Options[]>): Desk {
  const map = new Map<string, Frame>()
  const desk = Object.create(proto) as Desk
  const newFrame = (id: string): Frame => {
    host.log(`new frame ${name}/${id}`)
    const f: Frame = { id, dock: new Dock(`${name}/${id}`, host), element: { classList: { toggle() {} } }, dockEl: { classList: { toggle() {} } } }
    desk.wireFrame(f)
    return f
  }
  // The grid a `fromJSON` loaded, given back by `toJSON` while its frames are the ones in the desk (sizes and nesting kept).
  let loaded: { root: unknown; ids: string } | undefined
  const leafIds = (n: { type: string; data: unknown }): string[] => n.type === 'leaf' ? [(n.data as { id: string }).id] : (n.data as Array<{ type: string; data: unknown }>).flatMap(leafIds)
  Object.assign(desk, {
    frames: map,
    pendingViews: {},
    meta: { id: name, name, color: 'blue' },
    boards: { structureChanged() {}, syncMaximized() {}, collapsedKeys: () => undefined, restore() {} },
    groupViews: { structureChanged() {}, saved: () => undefined, restore() {} },
    host: { onPanelsChange: () => { host.log('panels changed') }, onLayoutChange() {} },
    grid: {
      get panels() { return [...map.values()] },
      toJSON: () => ({ grid: { orientation: 'HORIZONTAL', root: loaded && loaded.ids === [...map.keys()].join(',') ? loaded.root : { type: 'branch', data: [...map.keys()].map(id => ({ type: 'leaf', data: { id } })) } } }),
      fromJSON: (o: { grid: { root: { type: string; data: unknown } } }) => {
        for (const f of [...map.values()]) { for (const p of [...f.dock.panels]) f.dock.removePanel(p); map.delete(f.id) }
        const ids = leafIds(o.grid.root)
        loaded = { root: o.grid.root, ids: ids.join(',') }
        for (const id of ids) newFrame(id)
      },
      clear: () => { for (const f of [...map.values()]) map.delete(f.id) },
      addPanel: (o: { id: string }) => newFrame(o.id),
      removePanel: (f: Frame) => { host.log(`frame gone ${name}/${f.id}`); map.delete(f.id) },
    },
  })
  for (const [id, panes] of Object.entries(frames)) {
    const f = newFrame(id)
    for (const p of panes) f.dock.addPanel(p)
  }
  return desk
}
