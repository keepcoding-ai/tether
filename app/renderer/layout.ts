// The persisted layout (<home>/layout.json), pure and unit-tested:
//   v1  a single SerializedDockview (the whole app was one frame);
//   v2  desks → frames (a gridview of frames, each frame its own dockview) → panes. `drawer` is the quick desk
//        (same shape as a desk without name/colour; null in files written before it existed).
//   v3  v2 plus the side bars (F10): which pad is open on each side, each side's width, the pads moved away from their
//        default side, and the state of the global pads; each desk may carry the state of its per-desk pads (`pads`).
//        Additive: a v2 file reads as v3 with closed side bars, everything else untouched (the caller keeps a
//        layout.v2.bak before the first v3 write, so an older build can be given its file back by hand).
//   v4  v3 plus `systemDesks`: desks that belong to an extension, not to the person's queue (see "system desks" below).
//        Additive: a v3 file reads as v4 with no system desks (the caller keeps a layout.v3.bak before the first v4 write).
// Reading migrates v1 → v2 without touching the frame's dockview JSON (byte for byte the old file: the user's
// panes come back exactly). Pruning drops the panes the daemon no longer knows, frame by frame, and the frames
// that end up empty; a frame's root must stay a branch (dockview refuses a leaf there).
import type { SerializedDockview, SerializedGridviewComponent } from 'dockview-core'
import type { Direction } from './create.ts'
import { isSlotlessPanelId } from '../shared/empty.ts'
import { type DeskHue, DEFAULT_DESK_HUE, readDeskColor } from './desks.ts'
import { emptySideBars, readSideBars, type PadArrangement, type SideBarsLayout } from './sidebar-rules.ts'
import type { WorkspaceState } from './workspace.ts'

export const LAYOUT_VERSION = 4
export const FRAME_COMPONENT = 'frame'

/** The gridview JSON of a desk (frames as leaves), as dockview-core serializes it. */
export type FrameGrid = SerializedGridviewComponent['grid']
type GridNode = FrameGrid['root']
type GridLeaf = { type: 'leaf'; data: { id: string; component: string; [k: string]: unknown }; size?: number; visible?: boolean }
type GridBranch = { type: 'branch'; data: GridNode[]; size?: number; visible?: boolean }

export interface DeskLayout {
  id: string
  name: string
  /** The desk's hue name (palette.ts). Files from before the 12-hue palette hold a number: an index of the old 8 (`readDeskColor`). */
  color: DeskHue
  /** The desk is hibernated (DeskInfo.asleep). */
  asleep?: boolean
  /**
   * Additive (no version bump): an agent's desk (DeskInfo.agent), a queue desk that opens as a popup. Absent = a common desk,
   * so a file from before it reads the same.
   */
  agent?: boolean
  /** Additive (no version bump): the default desk (DeskInfo.default), where the person's links open. At most one. */
  default?: boolean
  frames: { grid: FrameGrid; views: Record<string, SerializedDockview> }
  activeFrame?: string
  /** v3: the saved state of this desk's per-desk pads (pad id → what its view serialized). */
  pads?: Record<string, unknown>
  /**
   * Additive (no version bump): the desk's own side bars arrangement ("Arranjo próprio nesta mesa", sidebar-rules.ts
   * PadArrangement). Absent = the desk follows the general one (`sidebars`); read with tolerance (readArrangement).
   */
  padArrangement?: PadArrangement
  /**
   * Additive (no version bump): the collapsed boards, `<frame>/<group>` (board-rules.ts boardKey). Absent = none; read with
   * tolerance (readCollapsedBoards). A maximized board is never saved.
   */
  collapsed?: string[]
  /**
   * Additive (no version bump): the groups shown as an accordion, `<frame>/<group>` → `vertical` | `horizontal`
   * (group-view-rules.ts). Absent = every group shows tabs; read with tolerance (readGroupViews).
   */
  groupViews?: Record<string, 'vertical' | 'horizontal'>
}

/**
 * A desk's content without its identity: the frames, with the boards' state a desk saves (collapsed boards, group views), so
 * a group in the drawer, a system desk or a pad comes back as the person left it. The name is the drawer's, which saved it
 * first; the drawer itself now saves a `SystemDeskLayout` (this plus its desk pads and its arrangement).
 */
export interface DrawerLayout {
  frames: DeskLayout['frames']
  activeFrame?: string
  collapsed?: DeskLayout['collapsed']
  groupViews?: DeskLayout['groupViews']
}

/** A desk's content without its identity: what the drawer and a system desk save (Drawer.toJSON, DeskSet.toJSON). */
export function deskContent(desk: Pick<DeskLayout, 'frames' | 'activeFrame' | 'collapsed' | 'groupViews'>): DrawerLayout {
  return {
    frames: desk.frames,
    ...(desk.activeFrame ? { activeFrame: desk.activeFrame } : {}),
    ...(desk.collapsed ? { collapsed: desk.collapsed } : {}),
    ...(desk.groupViews ? { groupViews: desk.groupViews } : {}),
  }
}

export interface LayoutV2 {
  v: 2
  desks: DeskLayout[]
  activeDesk: string
  /**
   * The drawer (the ⚡ desk, `DRAWER_DESK_ID`), shared by all desks. null = never used (files from before the drawer): reads as
   * an empty drawer (`migrateLayout`). Since the drawer is a desk it may also carry its desk pads and its own arrangement
   * (additive: the `SystemDeskLayout` fields, read with tolerance by `drawerOf`; an older build reads the frames and leaves them).
   */
  drawer: DrawerLayout | SystemDeskLayout | null
  /**
   * The other drawers (2…4, `DRAWER_DESK_IDS` after the first) by id, additive: the first stays in `drawer` (an older build
   * still finds it there and leaves this field alone). A missing or malformed entry is an empty drawer (`drawerDesksOf`).
   */
  moreDrawers?: Record<string, DrawerLayout | SystemDeskLayout>
}

/** v2 plus the side bars. */
export interface LayoutV3 extends Omit<LayoutV2, 'v'> {
  v: 3
  sidebars: SideBarsLayout
  /** F8, additive (no version bump): the pinned projects. Absent = none; read with tolerance (workspace.ts readWorkspace). */
  workspace?: WorkspaceState
  /** Additive (no version bump): the tab emblems' library (emblem-rules.ts readEmblems). Absent = the built-ins. */
  emblems?: unknown[]
  /** Additive (no version bump): the pane labels' catalog (app/shared/label-rules.ts readLabels). Absent = none. */
  labels?: unknown[]
}

/**
 * A system desk's content: what a desk holds (frames, per-desk pads), without name or colour (those come from whoever
 * declares the desk) and without a place in the queue. Same shape as the drawer plus the pads.
 */
export interface SystemDeskLayout extends DrawerLayout {
  pads?: Record<string, unknown>
  /** Its own side bars arrangement, as a queue desk keeps it (DeskLayout.padArrangement). */
  padArrangement?: PadArrangement
}

/** System desks by their stable id. Ids nobody declares in this run stay here untouched (an extension that is off keeps its data). */
export type SystemDesks = Record<string, SystemDeskLayout>

/** The current file (and what the app keeps in memory): v3 plus the system desks. */
export interface LayoutV4 extends Omit<LayoutV3, 'v'> {
  v: 4
  systemDesks: SystemDesks
  /** Hibernated panes (slot ids): stopped on purpose, not started when the app opens; a `start` wakes them. */
  asleepPanes?: string[]
  /**
   * The asleep panes a desk's hibernation put to sleep (slot ids); waking the desk starts only these. Always written,
   * so its absence marks a file from before it (every asleep pane of a sleeping desk then counts).
   */
  deskSleptPanes?: string[]
  /**
   * Panes suspended to save resources (slot ids): idle agents the app stopped (app/renderer/suspend.ts). Not started when the
   * app opens; any use of the pane resumes it. Separate from `asleepPanes`: a pane is in one or the other.
   */
  suspendedPanes?: string[]
  /** Panes the person marked "Não suspender" (slot ids): the sweep and the manual suspension skip them. Survives a restart. */
  noSuspendPanes?: string[]
  /**
   * Additive (no version bump): the highest N ever handed out as a desk's `desk-N` (app/renderer/desks.ts deskSeqOf). A
   * closed desk's id never comes back. Absent = the highest N in use.
   */
  deskSeq?: number
}

export type Layout = LayoutV4

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)

/** A v1 file: dockview's own serialization (a grid with a root, and a panels map). */
export function isLayoutV1(raw: unknown): raw is SerializedDockview {
  return isObject(raw) && !('v' in raw) && isObject(raw.grid) && isObject(raw.grid.root) && isObject(raw.panels)
}

export function isLayoutV2(raw: unknown): raw is LayoutV2 {
  return isObject(raw) && raw.v === 2 && Array.isArray(raw.desks) && typeof raw.activeDesk === 'string'
}

export function isLayoutV3(raw: unknown): raw is LayoutV3 {
  return isObject(raw) && raw.v === 3 && Array.isArray(raw.desks) && typeof raw.activeDesk === 'string'
}

export function isLayoutV4(raw: unknown): raw is LayoutV4 {
  return isObject(raw) && raw.v === LAYOUT_VERSION && Array.isArray(raw.desks) && typeof raw.activeDesk === 'string'
}

/** A grid with a single frame filling the desk; sizes follow dockview's convention (root size = the orthogonal extent). */
export function singleFrameGrid(frameId: string, width: number, height: number): FrameGrid {
  return {
    root: { type: 'branch', data: [{ type: 'leaf', data: { id: frameId, component: FRAME_COMPONENT }, size: width }], size: height },
    width, height,
    orientation: 'HORIZONTAL' as FrameGrid['orientation'],
  }
}

/** A desk with one empty frame (a fresh app, or everything pruned). */
export function emptyDesk(id = 'desk-1', name = 'Mesa 1'): DeskLayout {
  const frameId = 'frame-1'
  return { id, name, color: DEFAULT_DESK_HUE, frames: { grid: singleFrameGrid(frameId, 1200, 800), views: {} }, activeFrame: frameId }
}

/** A drawer with one empty frame. */
export function emptyDrawer(): DrawerLayout {
  const d = emptyDesk('drawer', 'Gaveta')
  return { frames: d.frames, activeFrame: d.activeFrame }
}

export function isDrawerLayout(raw: unknown): raw is DrawerLayout {
  return isObject(raw) && isObject(raw.frames) && isObject(raw.frames.grid) && isObject(raw.frames.grid.root) && isObject(raw.frames.views)
}

/** The drawer of a layout, with its desk pads and arrangement when it has them; a missing or malformed one is an empty drawer. */
export function drawerOf(layout: Pick<LayoutV2, 'drawer'>): SystemDeskLayout {
  const raw = layout.drawer
  if (!isDrawerLayout(raw)) return emptyDrawer()
  // A well-formed drawer is the very same object (an untouched file stays byte for byte); stray fields are dropped.
  const { pads, padArrangement } = raw as SystemDeskLayout
  return (pads === undefined || isObject(pads)) && (padArrangement === undefined || isObject(padArrangement)) ? raw : readDeskEntry(raw)!
}

// ---------- drawers ----------
// A drawer is a desk of the core outside the queue: the ⚡ takes the window to it and the same gesture comes back
// (return-place-rules.ts). There are four, fixed (DRAWER_DESK_IDS), each mounted in the DeskSet like a system desk. The
// first is saved in the file's `drawer` field (where the one drawer always lived, so its content carries over and an older
// build still finds its frames); the others in `moreDrawers`, by id. `drawerDesksOf` and `withDrawerDesks` are the one
// place that reads and writes them.

/** The id of the drawer's desk (and of its scope in "Mover…", move-rules.ts DRAWER_SCOPE). */
export const DRAWER_DESK_ID = 'drawer'
export const DRAWER_DESK_NAME = 'Gaveta'
/** Every drawer of this build, in the capsule's order. */
export const DRAWER_DESK_IDS: readonly string[] = [DRAWER_DESK_ID, 'drawer-2', 'drawer-3', 'drawer-4']

export function isDrawerDeskId(id: string): boolean {
  return DRAWER_DESK_IDS.includes(id)
}

/** The drawers' content by id, as the DeskSet mounts them. */
export function drawerDesksOf(layout: Pick<LayoutV2, 'drawer' | 'moreDrawers'>): Record<string, SystemDeskLayout> {
  const out: Record<string, SystemDeskLayout> = { [DRAWER_DESK_ID]: drawerOf(layout) }
  const more = isObject(layout.moreDrawers) ? layout.moreDrawers : {}
  for (const id of DRAWER_DESK_IDS) if (id !== DRAWER_DESK_ID) out[id] = (Object.hasOwn(more, id) ? readDeskEntry(more[id]) : undefined) ?? emptyDrawer()
  return out
}

/** The layout with the drawers' content written back to where the file keeps them. */
export function withDrawerDesks<L extends Pick<LayoutV2, 'drawer' | 'moreDrawers'>>(layout: L, drawers: Record<string, SystemDeskLayout>): L {
  const d = drawers[DRAWER_DESK_ID]
  const more: Record<string, SystemDeskLayout> = {}
  for (const id of DRAWER_DESK_IDS) if (id !== DRAWER_DESK_ID && drawers[id]) more[id] = drawers[id]
  const out: L = d ? { ...layout, drawer: d } : { ...layout }
  return Object.keys(more).length ? { ...out, moreDrawers: { ...(isObject(layout.moreDrawers) ? layout.moreDrawers : {}), ...more } } : out
}

export function emptyLayout(): Layout {
  const desk = emptyDesk()
  return { v: 4, desks: [desk], activeDesk: desk.id, drawer: emptyDrawer(), sidebars: emptySideBars(), systemDesks: {} }
}

// ---------- system desks ----------
// A system desk is a complete desk (frames, panes, pads) that is not in the person's queue: it lives in
// `systemDesks`, keyed by a stable id its owner declares, and never in `desks[]`. So it is never counted in the queue,
// never reordered, closed or renamed (every such action gates on `isUserDesk`), and the core knows nothing about
// what it is for.
// "Active": `activeDesk` may hold a system desk's id, exactly as it holds a queue desk's id. One field, no second
// pointer; the id space is shared (a system id never collides with a queue desk: `ensureSystemDesk` refuses, and
// reading drops the system entry). The drawer is a desk outside the queue too, but of the core and saved in `drawer`
// (see "drawers" above); `activeDesk` never holds it (the file says the desk the person came from, DeskSet.toJSON).
// A system id that nobody declares in this run is kept in the file but resolves to the first queue desk.

const validSystemId = (id: string): boolean => id.length > 0 && id !== '__proto__'

/** A system desk with one empty frame. */
export function emptySystemDesk(): SystemDeskLayout {
  return emptyDrawer()
}

/**
 * The `systemDesks` field as read from a file, tolerant: anything that is not a map of desk-shaped entries is empty,
 * and one malformed entry (or one whose id is a queue desk's) is dropped without touching the others.
 */
export function readSystemDesks(raw: unknown, deskIds: ReadonlySet<string> = new Set()): SystemDesks {
  if (!isObject(raw)) return {}
  const out: SystemDesks = {}
  for (const [id, value] of Object.entries(raw)) {
    if (!validSystemId(id) || deskIds.has(id)) continue
    const entry = readDeskEntry(value)
    if (entry) out[id] = entry
  }
  return out
}

/** One desk-shaped entry outside the queue (a system desk, the drawer), tolerant: undefined when it has no frames. */
function readDeskEntry(value: unknown): SystemDeskLayout | undefined {
  if (!isDrawerLayout(value)) return undefined
  const v = value as SystemDeskLayout
  const pads = isObject(v.pads) ? { pads: v.pads } : {}
  // The boards' state goes through as saved: Desk.fromJSON reads it with tolerance (readCollapsedBoards, readGroupViews).
  const boards = { ...(v.collapsed !== undefined ? { collapsed: v.collapsed } : {}), ...(v.groupViews !== undefined ? { groupViews: v.groupViews } : {}) }
  const arrangement = isObject(v.padArrangement) ? { padArrangement: v.padArrangement } : {}
  return { frames: v.frames, ...(typeof v.activeFrame === 'string' ? { activeFrame: v.activeFrame } : {}), ...boards, ...pads, ...arrangement }
}

/** Is `id` a system desk of this layout (declared or not)? */
export function isSystemDeskId(layout: Pick<LayoutV4, 'systemDesks'>, id: string): boolean {
  return Object.hasOwn(layout.systemDesks, id)
}

/** Is `id` a desk of the person's queue? Reordering, closing and renaming are only for these. */
export function isUserDesk(layout: Pick<LayoutV4, 'desks' | 'systemDesks'>, id: string): boolean {
  return !isSystemDeskId(layout, id) && layout.desks.some(d => d.id === id)
}

/** The queue: the person's desks, whatever a half-written file holds in `desks[]`. */
export function queueDesks(layout: Pick<LayoutV4, 'desks' | 'systemDesks'>): DeskLayout[] {
  return layout.desks.filter(d => !isSystemDeskId(layout, d.id))
}

/** The system desk with this id; an empty one when the layout has none (the layout itself is not changed). */
export function systemDeskOf(layout: Pick<LayoutV4, 'systemDesks'>, id: string): SystemDeskLayout {
  return isSystemDeskId(layout, id) ? layout.systemDesks[id]! : emptySystemDesk()
}

/** The layout with the system desk `id` present (created empty); the very same layout when it already is. */
export function ensureSystemDesk<L extends LayoutV4>(layout: L, id: string): L {
  if (isSystemDeskId(layout, id)) return layout
  if (!validSystemId(id)) throw new Error(`invalid system desk id: ${JSON.stringify(id)}`)
  if (layout.desks.some(d => d.id === id)) throw new Error(`system desk id ${id} is a queue desk's id`)
  return { ...layout, systemDesks: { ...layout.systemDesks, [id]: emptySystemDesk() } }
}

/** The layout with the content of system desk `id` replaced (created if absent). */
export function withSystemDesk<L extends LayoutV4>(layout: L, id: string, desk: SystemDeskLayout): L {
  const ensured = ensureSystemDesk(layout, id)
  return { ...ensured, systemDesks: { ...ensured.systemDesks, [id]: desk } }
}

/** The layout with a new queue: a system desk's id never enters `desks[]`. */
export function withQueueDesks<L extends LayoutV4>(layout: L, desks: DeskLayout[]): L {
  return { ...layout, desks: desks.filter(d => !isSystemDeskId(layout, d.id)) }
}

/**
 * The system desks to show in this run: those in the file that `declared` names, in `declared` order. A desk in the
 * file that nobody declares stays in the file and out of sight.
 */
export function visibleSystemDesks(layout: Pick<LayoutV4, 'systemDesks'>, declared: Iterable<string>): string[] {
  return [...declared].filter(id => isSystemDeskId(layout, id))
}

/** The id `activeDesk` resolves to: a queue desk, or a system desk declared in this run; otherwise the first queue desk. */
export function resolveActiveDesk(layout: Pick<LayoutV4, 'desks' | 'systemDesks' | 'activeDesk'>, declared: ReadonlySet<string> = new Set()): string {
  const id = layout.activeDesk
  if (isSystemDeskId(layout, id)) { if (declared.has(id)) return id }
  else if (layout.desks.some(d => d.id === id)) return id
  return layout.desks[0]!.id
}

/** A system desk restricted to `known` panel ids (an empty result is an empty frame; the pads' frames are pruned too). */
export function pruneSystemDesk(desk: SystemDeskLayout, known: Set<string>): SystemDeskLayout {
  const d = pruneDrawer(desk, known)
  return { ...d, ...(desk.pads ? { pads: prunePadStates(desk.pads, known) } : {}), ...(desk.padArrangement ? { padArrangement: desk.padArrangement } : {}) }
}

/**
 * Every desk with its colour read as a hue name (a number is the old palette's index, anything unknown is blue).
 * The same array comes back when nothing needed reading, so an up-to-date file stays the very same object.
 */
export function readDeskColors(desks: readonly DeskLayout[]): DeskLayout[] {
  if (desks.every(d => readDeskColor(d.color) === d.color)) return desks as DeskLayout[]
  return desks.map(d => readDeskColor(d.color) === d.color ? d : { ...d, color: readDeskColor(d.color) })
}

/**
 * The layout in v4 form, and the version it was read from. A v1 file becomes "Mesa 1" with one frame whose view IS the
 * old file; `migrated` says the caller must keep a `layout.v1.bak` before the first write. A v2 file gains closed side
 * bars and a v3 file gains an empty `systemDesks`; nothing else changes (desks and drawer are the very same objects);
 * the caller keeps a `layout.v<from>.bak`. A v4 file keeps every well-formed system desk, declared or not.
 * Anything else (empty, corrupt) is null.
 */
export function migrateLayout(raw: unknown): { layout: Layout; migrated: boolean; from: 1 | 2 | 3 | 4 } | null {
  if (isLayoutV4(raw)) {
    const desks = readDeskColors(raw.desks)
    return { layout: { ...raw, desks, drawer: drawerOf(raw), sidebars: readSideBars(raw.sidebars), systemDesks: readSystemDesks(raw.systemDesks, new Set(desks.map(d => d.id))) }, migrated: false, from: 4 }
  }
  if (isLayoutV3(raw)) return { layout: { ...raw, v: 4, desks: readDeskColors(raw.desks), drawer: drawerOf(raw), sidebars: readSideBars(raw.sidebars), systemDesks: {} }, migrated: false, from: 3 }
  if (isLayoutV2(raw)) return { layout: { v: 4, desks: readDeskColors(raw.desks), activeDesk: raw.activeDesk, drawer: drawerOf(raw), sidebars: emptySideBars(), systemDesks: {} }, migrated: false, from: 2 }
  if (isLayoutV1(raw)) {
    const frameId = 'frame-1'
    const width = typeof raw.grid.width === 'number' && raw.grid.width > 0 ? raw.grid.width : 1200
    const height = typeof raw.grid.height === 'number' && raw.grid.height > 0 ? raw.grid.height : 800
    const desk: DeskLayout = { id: 'desk-1', name: 'Mesa 1', color: DEFAULT_DESK_HUE, frames: { grid: singleFrameGrid(frameId, width, height), views: { [frameId]: raw } }, activeFrame: frameId }
    return { layout: { v: 4, desks: [desk], activeDesk: desk.id, drawer: emptyDrawer(), sidebars: emptySideBars(), systemDesks: {} }, migrated: true, from: 1 }
  }
  return null
}

// ---------- pruning ----------

type DockNode = SerializedDockview['grid']['root']
type DockLeaf = { type: 'leaf'; data: { views: string[]; activeView?: string; id: string }; size?: number; visible?: boolean }

/** `root`: the grid root must stay a branch (dockview refuses a leaf there), even with a single child left. */
function pruneDock(node: DockNode, known: Set<string>, root = false): DockNode | null {
  if (node.type === 'leaf') {
    const leaf = node as DockLeaf
    const views = leaf.data.views.filter(v => known.has(v))
    if (views.length === 0) return null
    const activeView = leaf.data.activeView && views.includes(leaf.data.activeView) ? leaf.data.activeView : views[0]!
    return { ...leaf, data: { ...leaf.data, views, activeView } }
  }
  const children = (node.data as DockNode[]).map(c => pruneDock(c, known)).filter((c): c is DockNode => c !== null)
  if (children.length === 0) return null
  if (children.length === 1 && !root) return { ...children[0]!, ...(node.size !== undefined ? { size: node.size } : {}) }
  return { ...node, data: children }
}

/** A frame's dockview restricted to `known` panel ids, or null when nothing survives. */
export function pruneLayout(layout: SerializedDockview, known: Set<string>): SerializedDockview | null {
  const root = pruneDock(layout.grid.root, known, true)
  if (!root) return null
  const panels: SerializedDockview['panels'] = {}
  for (const [id, p] of Object.entries(layout.panels)) if (known.has(id)) panels[id] = p
  const groupIds = new Set<string>()
  const collect = (n: DockNode): void => {
    if (n.type === 'leaf') groupIds.add((n as DockLeaf).data.id)
    else for (const c of n.data as DockNode[]) collect(c)
  }
  collect(root)
  const out: SerializedDockview = { grid: { ...layout.grid, root }, panels }
  if (layout.activeGroup && groupIds.has(layout.activeGroup)) out.activeGroup = layout.activeGroup
  return out
}

export function panelIdsOf(layout: SerializedDockview): string[] {
  return Object.keys(layout.panels)
}

/** The frame ids in a grid, in reading order. */
export function frameIdsOf(grid: FrameGrid): string[] {
  const out: string[] = []
  const walk = (n: GridNode): void => {
    if (n.type === 'leaf') out.push((n as GridLeaf).data.id)
    else for (const c of (n as GridBranch).data) walk(c)
  }
  walk(grid.root)
  return out
}

/** Same collapse as the dockview prune: a leaf stays when `keep` says so; the root stays a branch. */
function pruneGrid(node: GridNode, keep: (frameId: string) => boolean, root = false): GridNode | null {
  if (node.type === 'leaf') return keep((node as GridLeaf).data.id) ? node : null
  const children = (node as GridBranch).data.map(c => pruneGrid(c, keep)).filter((c): c is GridNode => c !== null)
  if (children.length === 0) return null
  if (children.length === 1 && !root) return { ...children[0]!, ...(node.size !== undefined ? { size: node.size } : {}) }
  return { ...node, data: children }
}

/**
 * The desk restricted to `known` panel ids: every frame's dockview is pruned; a frame left without panels (or
 * without a view at all) is removed from the grid; when no frame survives, the desk is one empty frame.
 */
export function pruneDesk(desk: DeskLayout, known: Set<string>): DeskLayout {
  const views: Record<string, SerializedDockview> = {}
  for (const id of frameIdsOf(desk.frames.grid)) {
    const view = desk.frames.views[id]
    if (!view || !isLayoutV1(view)) continue
    const pruned = pruneLayout(view, known)
    if (pruned) views[id] = pruned
  }
  const root = pruneGrid(desk.frames.grid.root, id => id in views, true)
  if (!root) return { ...desk, frames: emptyDesk(desk.id, desk.name).frames, activeFrame: 'frame-1' }
  const grid: FrameGrid = { ...desk.frames.grid, root }
  const activeFrame = desk.activeFrame && desk.activeFrame in views ? desk.activeFrame : frameIdsOf(grid)[0]
  return { ...desk, frames: { grid, views }, activeFrame }
}

/** The drawer restricted to `known` panel ids (an empty result is an empty drawer). */
export function pruneDrawer(drawer: DrawerLayout, known: Set<string>): DrawerLayout {
  return deskContent(pruneDesk({ ...deskContent(drawer), id: 'drawer', name: 'Gaveta', color: DEFAULT_DESK_HUE }, known))
}

/** The panel ids of a set of frames' views. */
function viewIds(frames: DeskLayout['frames']): string[] {
  return Object.values(frames.views).flatMap(v => (isLayoutV1(v) ? panelIdsOf(v) : []))
}

/**
 * The layout restricted to `known` panel ids, desk by desk, then the drawer, then the pads' frames; `kept` = how many
 * panels survived in total. A pane lives in one place only: an id the desks hold is dropped from the drawer and the
 * pads (a hand-edited or half-written file must not mount one terminal twice).
 */
export function pruneLayoutV2<L extends LayoutV2 | LayoutV3 | LayoutV4>(layout: L, known: Set<string>): { layout: L; kept: number; total: number } {
  const total = allPanelIds(layout).length
  // A pane lives in one place: desks first, then the drawer, then the pads (desk pads in desk order, then the global ones).
  const taken = new Set<string>()
  const claim = (ids: string[]): void => { for (const id of ids) taken.add(id) }
  const free = (): Set<string> => new Set([...known].filter(id => !taken.has(id)))
  const desks = layout.desks.map(d => pruneDesk(d, known))
  claim(desks.flatMap(d => viewIds(d.frames)))
  const systemIn = 'systemDesks' in layout && layout.systemDesks ? layout.systemDesks : undefined
  const activeDesk = desks.some(d => d.id === layout.activeDesk) || (systemIn && Object.hasOwn(systemIn, layout.activeDesk)) ? layout.activeDesk : desks[0]!.id
  const drawer = pruneSystemDesk(drawerOf(layout), free())
  claim(viewIds(drawer.frames))
  claim(padPanelIds(drawer.pads))
  let moreDrawers: Record<string, SystemDeskLayout> | undefined
  if (layout.moreDrawers !== undefined) {
    moreDrawers = {}
    for (const [id, content] of Object.entries(drawerDesksOf(layout))) {
      if (id === DRAWER_DESK_ID) continue
      const pruned = pruneSystemDesk(content, free())
      claim(viewIds(pruned.frames))
      claim(padPanelIds(pruned.pads))
      moreDrawers[id] = pruned
    }
  }
  let systemDesks: SystemDesks | undefined
  if (systemIn) {
    systemDesks = {}
    for (const [id, sd] of Object.entries(systemIn)) {
      const pruned = pruneSystemDesk(sd, free())
      claim(viewIds(pruned.frames))
      claim(padPanelIds(pruned.pads))
      systemDesks[id] = pruned
    }
  }
  const withPads = desks.map(d => {
    if (!d.pads) return d
    const pads = prunePadStates(d.pads, free())
    claim(Object.values(pads).flatMap(s => isDrawerLayout(s) ? viewIds(s.frames) : []))
    return { ...d, pads }
  })
  const sidebars = 'sidebars' in layout && layout.sidebars ? { ...layout.sidebars, pads: prunePadStates(layout.sidebars.pads, free()) } : undefined
  const pruned: L = { ...layout, desks: withPads, activeDesk, drawer, ...(moreDrawers ? { moreDrawers } : {}), ...(systemDesks ? { systemDesks } : {}), ...(sidebars ? { sidebars } : {}) }
  // A per-panel pad's state is keyed `<pad id>@<panel id>`: one whose panel is gone for good (no slot, not in the layout) and
  // that holds no pane any more is dropped. A closed slot is still known, so its pad waits for the slot to be reopened.
  if (sidebars) {
    const alive = new Set([...known, ...allPanelIds(pruned)])
    sidebars.pads = Object.fromEntries(Object.entries(sidebars.pads).filter(([key, state]) => {
      const at = key.indexOf('@')
      return at === -1 || alive.has(key.slice(at + 1)) || (isDrawerLayout(state) && viewIds(state.frames).length > 0)
    }))
  }
  return { layout: pruned, kept: allPanelIds(pruned).length, total }
}

/**
 * The pads' states with every frames state (a pad declared `frames: true` saves the drawer's shape: frames → panes)
 * restricted to `known`. Recognized by shape, not by the manifest: a pad whose extension is off keeps its panes listed
 * (their slots are not taken for orphans) and pruned like any frame.
 */
export function prunePadStates(pads: Record<string, unknown>, known: Set<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [id, state] of Object.entries(pads)) out[id] = isDrawerLayout(state) ? pruneDrawer(state, known) : state
  return out
}

/** The panel ids of the frames states among a set of pad states. */
export function padPanelIds(pads: Record<string, unknown> | undefined): string[] {
  return pads ? Object.values(pads).flatMap(s => (isDrawerLayout(s) ? viewIds(s.frames) : [])) : []
}

/** Every panel id in the layout, across desks, frames, the drawer, the system desks and the pads' frames. */
export function allPanelIds(layout: Pick<LayoutV2, 'desks' | 'drawer' | 'moreDrawers'> & { sidebars?: Pick<SideBarsLayout, 'pads'>; systemDesks?: SystemDesks }): string[] {
  const out: string[] = []
  for (const d of layout.desks) out.push(...viewIds(d.frames))
  if (isDrawerLayout(layout.drawer)) out.push(...viewIds(layout.drawer.frames), ...padPanelIds((layout.drawer as SystemDeskLayout).pads))
  if (isObject(layout.moreDrawers)) for (const d of Object.values(layout.moreDrawers)) if (isDrawerLayout(d)) out.push(...viewIds(d.frames), ...padPanelIds((d as SystemDeskLayout).pads))
  for (const sd of Object.values(layout.systemDesks ?? {})) out.push(...viewIds(sd.frames), ...padPanelIds(sd.pads))
  for (const d of layout.desks) out.push(...padPanelIds(d.pads))
  out.push(...padPanelIds(layout.sidebars?.pads))
  return out
}

// ---------- inserting a frame at a desk edge ----------

type Orientation = 'HORIZONTAL' | 'VERTICAL'
const orthogonal = (o: Orientation): Orientation => o === 'HORIZONTAL' ? 'VERTICAL' : 'HORIZONTAL'
const orientationOf = (d: Direction): Orientation => d === 'left' || d === 'right' ? 'HORIZONTAL' : 'VERTICAL'
const after = (d: Direction): boolean => d === 'right' || d === 'below'

/**
 * How to add a frame at a desk edge so it spans the whole desk (gridview's `addPanel` only knows "beside a
 * frame" or "at a location"): `location` is a gridview path; `wrapRoot` first puts the root inside a new
 * orthogonal branch (the same move dockview makes for its own edge drops); `beside` splits a lone frame.
 */
export type FrameInsertion =
  | { kind: 'location'; location: number[]; wrapRoot: boolean }
  | { kind: 'beside'; referenceFrame: string; direction: Direction }

export function frameInsertion(grid: FrameGrid, direction: Direction): FrameInsertion {
  const wanted = orientationOf(direction)
  const rootOrientation = grid.orientation as Orientation
  // Descend through single-child wrappers (a branch whose only child is a branch): the visible grid is the inner one.
  let node: GridNode = grid.root
  let path: number[] = []
  while (node.type === 'branch' && (node as GridBranch).data.length === 1 && (node as GridBranch).data[0]!.type === 'branch') {
    node = (node as GridBranch).data[0]!
    path = [...path, 0]
  }
  if (node.type === 'leaf') return { kind: 'beside', referenceFrame: (node as GridLeaf).data.id, direction }
  const children = (node as GridBranch).data
  const orientation = path.length % 2 === 0 ? rootOrientation : orthogonal(rootOrientation)
  if (children.length === 0) return { kind: 'location', location: [...path, 0], wrapRoot: false }
  if (orientation === wanted) return { kind: 'location', location: [...path, after(direction) ? children.length : 0], wrapRoot: false }
  if (children.length === 1) return { kind: 'beside', referenceFrame: (children[0] as GridLeaf).data.id, direction }
  // ≥ 2 frames laid out across the wanted axis: the new frame must sit beside all of them, as a sibling of this node.
  if (path.length > 0) {
    const parent = path.slice(0, -1)
    return { kind: 'location', location: [...parent, after(direction) ? 1 : 0], wrapRoot: false }
  }
  return { kind: 'location', location: [after(direction) ? 1 : 0], wrapRoot: true }
}

/** A frame id not used by the grid. */
export function nextFrameId(grid: FrameGrid): string {
  const used = new Set(frameIdsOf(grid))
  for (let i = 1; ; i++) if (!used.has(`frame-${i}`)) return `frame-${i}`
}

// ---------- restore policy ----------
// layout.json is the person's arrangement and the one file the app cannot rebuild. A slot the daemon does not
// list right now is not a change the person made: pruning is for display only and is never written back by the
// app; an empty (or failed) list is not trusted at all.

/** The slots the sync could not create here yet; null when that could not be read (then no pane is an orphan). */
export type WaitingSlots = ReadonlySet<string> | null
const NONE_WAITING: WaitingSlots = new Set()

/**
 * Panel ids the daemon does not know, given what it answered. An empty list is never trusted: a daemon that
 * just came back (or a `list` that failed upstream) must not make the app drop every panel it is showing.
 * A note pane (app/shared/notes.ts) or an empty pane (app/shared/empty.ts) has no slot by design: never an orphan.
 * `slotless` is the pane-type registry's rule (PaneRegistry.isSlotless); the default knows the core's prefixes.
 * `waiting`: slots the sync could not create here yet; their panes stay. It is not part of `known`: it says nothing about
 * whether the daemon's list can be trusted.
 */
export function orphanedPanels(panelIds: Iterable<string>, known: Set<string>, slotless: (id: string) => boolean = isSlotlessPanelId, waiting: WaitingSlots = NONE_WAITING): string[] {
  if (known.size === 0 || waiting === null) return []
  return [...panelIds].filter(id => !known.has(id) && !waiting.has(id) && !slotless(id))
}

/** Every pane of the layout that is not an orphan (known, waiting or slotless): what pruning keeps. */
function keptPanels(layout: Layout, known: Set<string>, orphaned: readonly string[]): Set<string> {
  const out = new Set([...known, ...allPanelIds(layout)])
  for (const id of orphaned) out.delete(id)
  return out
}

export interface RestorePlan {
  /** What to show (v4; an older file migrated); null when there is nothing restorable. */
  layout: Layout | null
  /** The file was v1 (the caller keeps a layout.v1.bak copy; the file itself is not rewritten for it). */
  migrated: boolean
  /** The version the file was read from (a v1 or v2 file gets its backup before the first write). */
  from?: 1 | 2 | 3 | 4
  /** Panels left out of the display because the daemon does not know their slot. Never a reason to save. */
  orphaned: string[]
}

/**
 * Decides what the saved layout (v1, v2 or v3) becomes on screen. Every pane known: the layout as read (the same
 * object). Some unknown: pruned desk by desk and frame by frame (pruneLayoutV2) for display, the input left
 * untouched. A pane whose slot is `waiting` (the sync could not create it here yet) stays. No known slot at all: shown untouched (each pane says "slot desconhecido" until the daemon knows it).
 */
export function planRestore(saved: unknown, known: Set<string>, slotless: (id: string) => boolean = isSlotlessPanelId, waiting: WaitingSlots = NONE_WAITING): RestorePlan {
  const read = migrateLayout(saved)
  if (!read) return { layout: null, migrated: false, orphaned: [] }
  const orphaned = orphanedPanels(allPanelIds(read.layout), known, slotless, waiting)
  // Nothing to prune: the layout as read (a v3 file whose desks needed no reading keeps its desks and drawer objects).
  if (orphaned.length === 0) return { layout: read.layout, migrated: read.migrated, from: read.from, orphaned }
  return { layout: pruneLayoutV2(read.layout, keptPanels(read.layout, known, orphaned)).layout, migrated: read.migrated, from: read.from, orphaned }
}

/**
 * Layout-change reasons that come from the app, not the person: a pane's parameters (the loading hint kept in
 * step with the slot) and its title (the agent's session title). Alone they never schedule a save; they are
 * written along with the next change the person makes. No reasons (the desk's own frame removal) = a change.
 */
const APP_REASONS: ReadonlySet<string> = new Set(['panelParameters', 'panelTitle'])

export function isPersonChange(reasons: ReadonlySet<string> | undefined): boolean {
  if (!reasons || reasons.size === 0) return true
  for (const r of reasons) if (!APP_REASONS.has(r)) return true
  return false
}
