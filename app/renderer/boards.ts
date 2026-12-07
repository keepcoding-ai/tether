// Collapsing and maximizing the boards of a desk (board-rules.ts has the rules). A board is a group's card: a frame with
// one group is a leaf of the desk's grid, and a frame split in two or more groups is a grid of its own whose leaves are
// its groups. A collapse acts in the grid the board is a leaf of: the desk's (the frame's size) or the frame's (the
// group's size), through dockview's constraints, so the grid itself hands the room to the neighbours and takes it back.
//
// Maximize is dockview's own: the desk's grid maximizes the frame and, in a split frame, the frame's dockview maximizes
// the group. Both keep the sizes of every hidden board and give them back when it ends; neither is ever saved (desk.ts
// drops `maximizedNode` from what it writes). A collapsed board that is maximized shows whole while it is, and is
// collapsed again after.
//
// What is drawn follows classes set here on the group's element (`board-collapsed`, `board-rail`, `board-stuck`,
// `board-max`) and on the frame (`board-short` while its only group is stuck): the strip of that group is told
// (`onBoardChange`) and repaints its two pins and its tabs. A collapsed board's content is not displayed, so its panes
// are out of view, as a hidden tab's: their terminals keep their grid and pay their fit when they show again.
//
// Cost: nothing at rest and nothing per pane; a pass walks the desk's frames and groups and runs only on a gesture or a
// change of the grids' structure (a group or frame added or removed), and only on the desks that have a board collapsed
// or maximized.
import type { DockviewApi, DockviewGroupPanel, GridviewPanel } from 'dockview-core'
import { BOARD_RAIL_SIZE, BOARD_STRIP_SIZE, boardKey, boardPlan, reopenSize, type BoardNode, type BoardOrientation, type BoardPlace } from './board-rules.ts'

/** What a board's strip reads of its board. */
export interface BoardView { collapsed: boolean; rail: boolean; maximized: boolean }

/** The strips listening, by their group's element: one call per board whose place changed. */
const listeners = new WeakMap<HTMLElement, () => void>()

/** A strip listens to the board of `groupEl`; returns the dispose. */
export function onBoardChange(groupEl: HTMLElement, changed: () => void): () => void {
  listeners.set(groupEl, changed)
  return () => { if (listeners.get(groupEl) === changed) listeners.delete(groupEl) }
}

/** The board of a group's element as the classes set here say it. */
export function boardViewOf(groupEl: HTMLElement | undefined): BoardView {
  const c = groupEl?.classList
  return { collapsed: !!c?.contains('board-collapsed') || !!c?.contains('board-rail'), rail: !!c?.contains('board-rail'), maximized: !!c?.contains('board-max') }
}

/** Counts for the e2e of a gesture: passes over a desk's boards and constraint writes. */
export const boardStats = { passes: 0, writes: 0 }

const MAX = Number.MAX_SAFE_INTEGER
/** dockview's least size of a group (MINIMUM_DOCKVIEW_GROUP_PANEL_WIDTH/HEIGHT). */
const GROUP_MIN = 100

/**
 * A group's constraints. dockview-core lays the grid out on the change before the group takes the new values (its
 * GridviewPanel listener runs before the DockviewGroupPanel one that stores them), so an empty change follows: the
 * layout that reads them.
 */
function groupConstraints(group: DockviewGroupPanel, c: { minimumWidth: number; maximumWidth: number; minimumHeight: number; maximumHeight: number }): void {
  group.api.setConstraints(c)
  group.api.setConstraints({})
}

/** A grid node as dockview-core keeps it (BranchNode / LeafNode); private in its types. */
interface GridNodeLike { children?: GridNodeLike[]; orientation?: BoardOrientation; view?: unknown }
interface GridComponentLike {
  gridview: { root: GridNodeLike; width: number; height: number }
  maximizeGroup(view: unknown): void
  exitMaximizedGroup(): void
  hasMaximizedGroup(): boolean
}

/** One frame of the desk as the boards see it. */
export interface BoardFrame {
  readonly id: string
  readonly element: HTMLElement
  readonly dock: DockviewApi
  readonly api: GridviewPanel['api']
  readonly width: number
  readonly height: number
}

/** What a desk gives its boards. */
export interface BoardsHost {
  frames(): Iterable<BoardFrame>
  /** The desk's grid component (its root and its maximize). */
  grid(): GridComponentLike
  /** A board was collapsed or opened by the person: the layout is saved with it. */
  changed(): void
}

/** The component behind a dockview api (private in its types). */
function componentOf(dock: DockviewApi): GridComponentLike {
  return (dock as unknown as { component: GridComponentLike }).component
}

/** A grid's shape for the rules, its leaves named by `name` (undefined: the leaf is left out). */
function shapeOf(node: GridNodeLike, name: (view: unknown) => string | undefined): BoardNode | undefined {
  if (node.children) {
    const children = node.children.map(c => shapeOf(c, name)).filter((c): c is BoardNode => c !== undefined)
    return { orientation: node.orientation ?? 'HORIZONTAL', children }
  }
  const id = name(node.view)
  return id === undefined ? undefined : { leaf: id }
}

/** How many leaves share each leaf's parent: the even share a board reopens to when its old size is unknown. */
function siblingsOf(node: BoardNode, out = new Map<string, number>()): Map<string, number> {
  if ('leaf' in node) { if (!out.has(node.leaf)) out.set(node.leaf, 1); return out }
  for (const c of node.children) {
    if ('leaf' in c) out.set(c.leaf, node.children.length)
    else siblingsOf(c, out)
  }
  return out
}

interface Applied extends BoardPlace { level: 'desk' | 'frame'; frame: string; group: string }

export class Boards {
  private readonly host: BoardsHost
  /** The collapsed boards by key (board-rules.ts boardKey). */
  private readonly collapsed = new Set<string>()
  /** The board on screen alone, if any. */
  private maximized: string | undefined
  /** What the last pass applied, by key. */
  private applied = new Map<string, Applied>()
  /** The board whose element carries `board-max`. */
  private paintedMax: string | undefined
  /** The size each board had before it collapsed (height) or turned into a rail (width). */
  private readonly before = new Map<string, { h?: number; w?: number }>()

  constructor(host: BoardsHost) {
    this.host = host
  }

  /** The keys of the collapsed boards, for the saved layout (none: undefined). */
  collapsedKeys(): string[] | undefined {
    return this.collapsed.size ? [...this.collapsed].sort() : undefined
  }

  /** Restores the collapsed boards of a saved layout (the grids are already there). */
  restore(keys: readonly string[]): void {
    this.collapsed.clear()
    this.maximized = undefined
    for (const k of keys) this.collapsed.add(k)
    this.apply()
  }

  isCollapsed(frameId: string, groupId: string): boolean { return this.collapsed.has(boardKey(frameId, groupId)) }
  isMaximized(frameId: string, groupId: string): boolean { return this.maximized === boardKey(frameId, groupId) }
  get hasMaximized(): boolean { return this.maximized !== undefined }

  /** Collapses or opens a board. A maximized board is restored first (the desk comes back, then the gesture). */
  setCollapsed(frameId: string, groupId: string, collapsed: boolean): void {
    const key = boardKey(frameId, groupId)
    if (this.collapsed.has(key) === collapsed) return
    if (this.maximized) this.exitMaximized()
    if (collapsed) this.collapsed.add(key); else this.collapsed.delete(key)
    this.apply()
    this.host.changed()
  }

  /** The board alone on the desk, or (false) the desk back as it was. */
  setMaximized(frameId: string, groupId: string, on: boolean): void {
    const key = boardKey(frameId, groupId)
    if (!on) { if (this.maximized === key) this.exitMaximized(); return }
    if (this.maximized === key) return
    if (this.maximized) this.exitMaximized()
    const frame = this.frame(frameId)
    const group = frame?.dock.groups.find(g => g.id === groupId) as DockviewGroupPanel | undefined
    if (!frame || !group) return
    this.maximized = key
    // Whole while it is maximized: its constraints are lifted before the grid lays it out alone.
    this.apply()
    const grid = this.host.grid()
    if ([...this.host.frames()].length > 1) grid.maximizeGroup(frame)
    if (frame.dock.groups.length > 1 && group.activePanel) frame.dock.maximizeGroup(group.activePanel)
  }

  /** Leaves the maximized board, if any: the grids give every board its size back. True when one was. */
  exitMaximized(): boolean {
    const key = this.maximized
    if (!key) return false
    this.maximized = undefined
    for (const f of this.host.frames()) if (f.dock.hasMaximizedGroup()) f.dock.exitMaximizedGroup()
    const grid = this.host.grid()
    if (grid.hasMaximizedGroup()) grid.exitMaximizedGroup()
    this.apply()
    return true
  }

  /**
   * dockview left a maximized view on its own (a pane added, moved or removed ends it): the board follows. Called on the
   * grids' maximize events; nothing to do while they agree.
   */
  syncMaximized(): void {
    if (!this.maximized) return
    const grid = this.host.grid()
    const anyInner = [...this.host.frames()].some(f => f.dock.hasMaximizedGroup())
    if (!grid.hasMaximizedGroup() && !anyInner) { this.maximized = undefined; this.apply() }
  }

  /** The structure of a grid changed (a group or frame added or removed): the boards are placed again, if any is not open. */
  structureChanged(): void {
    if (this.collapsed.size === 0 && !this.maximized && ![...this.applied.values()].some(p => p.mode !== 'open' || p.stuck)) return
    this.apply()
  }

  private frame(id: string): BoardFrame | undefined {
    for (const f of this.host.frames()) if (f.id === id) return f
    return undefined
  }

  /**
   * One pass: the plan of every grid, then every size read (dockview keeps them, no layout is forced), then the writes of
   * the boards whose place changed only, then their classes.
   */
  apply(): void {
    boardStats.passes++
    const frames = [...this.host.frames()]
    const groupsOf = new Map(frames.map(f => [f.id, f.dock.groups as DockviewGroupPanel[]]))
    // Keys of boards that no longer exist leave (a frame closed, a group merged away).
    const live = new Set<string>()
    for (const f of frames) for (const g of groupsOf.get(f.id)!) live.add(boardKey(f.id, g.id))
    for (const k of [...this.collapsed]) if (!live.has(k)) this.collapsed.delete(k)
    if (this.maximized && !live.has(this.maximized)) this.maximized = undefined
    const folded = new Set([...this.collapsed].filter(k => k !== this.maximized))

    const plan = new Map<string, Applied>()
    const byId = new Map(frames.map(f => [f.id, f]))
    const deskShape = shapeOf(this.host.grid().gridview.root, v => (v as BoardFrame | undefined)?.id) ?? { orientation: 'HORIZONTAL', children: [] }
    const deskFolded = new Set(frames.filter(f => groupsOf.get(f.id)!.length === 1 && folded.has(boardKey(f.id, groupsOf.get(f.id)![0]!.id))).map(f => f.id))
    const deskPlan = boardPlan(deskShape, deskFolded)
    const deskSiblings = siblingsOf(deskShape)
    const innerSiblings = new Map<string, Map<string, number>>()
    for (const f of frames) {
      const groups = groupsOf.get(f.id)!
      if (groups.length === 1) {
        const place = deskPlan.get(f.id) ?? { mode: 'open', stuck: false }
        plan.set(boardKey(f.id, groups[0]!.id), { ...place, level: 'desk', frame: f.id, group: groups[0]!.id })
        continue
      }
      if (groups.length === 0) continue
      const shape = shapeOf(componentOf(f.dock).gridview.root, v => (v as DockviewGroupPanel | undefined)?.id)
      if (!shape) continue
      innerSiblings.set(f.id, siblingsOf(shape))
      const inner = boardPlan(shape, new Set(groups.filter(g => folded.has(boardKey(f.id, g.id))).map(g => g.id)))
      for (const g of groups) plan.set(boardKey(f.id, g.id), { ...(inner.get(g.id) ?? { mode: 'open', stuck: false }), level: 'frame', frame: f.id, group: g.id })
    }

    // Reads first: the size of every board about to collapse or turn into a rail.
    const changed: string[] = []
    for (const [key, p] of plan) {
      const was = this.applied.get(key)
      const neutral = p.mode === 'open' && !p.stuck
      if (!was ? neutral : was.mode === p.mode && was.stuck === p.stuck && was.level === p.level) continue
      changed.push(key)
      const f = byId.get(p.frame)!
      const target = p.level === 'desk' ? f : groupsOf.get(p.frame)!.find(g => g.id === p.group)
      if (!target) continue
      const keep = this.before.get(key) ?? {}
      if (p.mode === 'collapsed' && !p.stuck && (!was || was.mode !== 'collapsed' || was.stuck)) keep.h = target.height
      if (p.mode === 'rail' && was?.mode !== 'rail') keep.w = target.width
      this.before.set(key, keep)
    }
    const gridSize = (level: 'desk' | 'frame', f: BoardFrame): { w: number; h: number } => {
      if (level === 'frame') return { w: f.dock.width, h: f.dock.height }
      const g = this.host.grid().gridview
      return { w: g.width, h: g.height }
    }

    // Writes: constraints, then the sizes boards take back.
    for (const key of changed) {
      const p = plan.get(key)!
      const was = this.applied.get(key)
      const f = byId.get(p.frame)!
      const group = groupsOf.get(p.frame)!.find(g => g.id === p.group)
      if (!group) continue
      // A board that changed level (its frame was split or merged): the old level's constraints go first.
      if (was && was.level !== p.level) this.constrain(was.level, f, group, { mode: 'open', stuck: false })
      this.constrain(p.level, f, group, p)
      const target = p.level === 'desk' ? f : group
      const keep = this.before.get(key)
      const size = gridSize(p.level, f)
      const siblings = (p.level === 'desk' ? deskSiblings.get(p.frame) : innerSiblings.get(p.frame)?.get(p.group)) ?? 1
      const sameLevel = !!was && was.level === p.level
      if (sameLevel && was.mode === 'collapsed' && !was.stuck && !(p.mode === 'collapsed' && !p.stuck)) {
        target.api.setSize({ height: reopenSize(keep?.h, size.h, siblings) }); boardStats.writes++
        if (keep) delete keep.h
      }
      if (sameLevel && was.mode === 'rail' && p.mode !== 'rail') {
        target.api.setSize({ width: reopenSize(keep?.w, size.w, siblings) }); boardStats.writes++
        if (keep) delete keep.w
      }
    }
    this.applied = plan
    // Painted: the boards whose place changed, the maximized one and the one that just stopped being it.
    const paint = new Set(changed)
    if (this.maximized) paint.add(this.maximized)
    if (this.paintedMax && this.paintedMax !== this.maximized) paint.add(this.paintedMax)
    this.paintedMax = this.maximized
    for (const key of paint) {
      const p = plan.get(key)
      const group = p ? groupsOf.get(p.frame)!.find(g => g.id === p.group) : undefined
      if (p && group) this.paint(key, group, byId.get(p.frame)!)
    }
  }

  /** The constraints of a board at its level for its place. */
  private constrain(level: 'desk' | 'frame', f: BoardFrame, group: DockviewGroupPanel, p: BoardPlace): void {
    boardStats.writes++
    const open = { minimumWidth: GROUP_MIN, maximumWidth: MAX, minimumHeight: GROUP_MIN, maximumHeight: MAX }
    if (level === 'frame') {
      if (p.mode === 'collapsed' && !p.stuck) groupConstraints(group, { ...open, minimumHeight: BOARD_STRIP_SIZE, maximumHeight: BOARD_STRIP_SIZE })
      else if (p.mode === 'rail') groupConstraints(group, { ...open, minimumWidth: BOARD_RAIL_SIZE, maximumWidth: BOARD_RAIL_SIZE })
      else groupConstraints(group, open)
      return
    }
    // The desk's grid sizes the frame; its one group is let shrink with it, so the strip fits the card.
    const frameOpen = { minimumWidth: 0, maximumWidth: MAX, minimumHeight: 0, maximumHeight: MAX }
    if (p.mode === 'collapsed' && !p.stuck) {
      f.api.setConstraints({ ...frameOpen, minimumHeight: BOARD_STRIP_SIZE, maximumHeight: BOARD_STRIP_SIZE })
      groupConstraints(group, { ...open, minimumHeight: 0 })
    } else if (p.mode === 'rail') {
      f.api.setConstraints({ ...frameOpen, minimumWidth: BOARD_RAIL_SIZE, maximumWidth: BOARD_RAIL_SIZE })
      groupConstraints(group, { ...open, minimumWidth: 0 })
    } else {
      f.api.setConstraints(frameOpen)
      groupConstraints(group, open)
    }
  }

  /** The classes of a board (and of its frame, when the board is the frame's only group), then its strip is told. */
  private paint(key: string, group: DockviewGroupPanel, f: BoardFrame): void {
    const p = this.applied.get(key)
    const max = this.maximized === key
    const mode = max ? 'open' : p?.mode ?? (this.collapsed.has(key) ? 'collapsed' : 'open')
    const stuck = !max && !!p?.stuck
    const el = group.element
    const set = (c: string, on: boolean): void => { if (el.classList.contains(c) !== on) el.classList.toggle(c, on) }
    set('board-collapsed', mode === 'collapsed')
    set('board-rail', mode === 'rail')
    set('board-stuck', mode === 'collapsed' && stuck)
    set('board-max', max)
    const short = mode === 'collapsed' && stuck && f.dock.groups.length === 1
    if (f.element.classList.contains('board-short') !== short) f.element.classList.toggle('board-short', short)
    listeners.get(el)?.()
  }
}
