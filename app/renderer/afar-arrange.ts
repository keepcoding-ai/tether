// A desk of a screen afar takes the frames, groups and tabs the PC's desk has now, with the fewest moves: what is already in
// its place is not touched, so its element, its scroll and what is typed in it stay. The panes that left were taken out before
// (afar-follow.ts applyFollow). The direction a frame is split in is this screen's own, and stays the one it has.
import type { AddPanelOptions, DockviewApi, DockviewGroupPanel } from 'dockview-core'
import type { DeskMapFrame } from '../../src/daemon/protocol.ts'
import { rowOf, splitOf, type Split } from './afar.ts'
import { keptShares, nearestPane, staying } from './afar-follow.ts'

type Side = 'left' | 'right' | 'top' | 'bottom'
interface Sized { api: { setSize(size: { width?: number; height?: number }): void } }

/** What is used of a desk (desk.ts Desk). */
export interface ArrangeDesk {
  readonly frameIds: readonly string[]
  readonly frames: ReadonlyMap<string, Sized & { dock: DockviewApi }>
  readonly activeFrame: { id: string } | undefined
  /** The grid of the frames, as saved. */
  gridJSON(): unknown
  /** A new frame, or one that is here, right after frame `after` (undefined: before every other). */
  putFrameAfter(id: string, after: string | undefined): void
  dropFrame(id: string): void
  focusFrame(id: string): void
}

interface GroupMemory { frame: string; id: string; panes: readonly string[]; front: string | undefined; /** The group in front of its frame. */ lead: boolean }
/** A desk as it was before anything left it. */
export interface DeskMemory {
  frames: ReadonlyMap<string, number>
  /** By frame, the size of each of its groups. */
  sizes: ReadonlyMap<string, ReadonlyMap<string, number>>
  groups: readonly GroupMemory[]
  /** The pane in front of the desk. */
  front: string | undefined
}

const sizesOf = (grid: unknown): Map<string, number> => new Map((rowOf(grid) ?? []).map(l => [String(l.data.id), l.size]))

export function rememberDesk(desk: ArrangeDesk): DeskMemory {
  const docks = [...desk.frames].map(([id, f]) => ({ id, dock: f.dock }))
  return {
    frames: sizesOf(desk.gridJSON()),
    sizes: new Map(docks.map(({ id, dock }) => [id, sizesOf(dock.toJSON().grid)])),
    groups: docks.flatMap(({ id, dock }) => dock.groups.map(g => ({ frame: id, id: g.id, panes: g.panels.map(p => p.id), front: g.activePanel?.id, lead: g.id === dock.activePanel?.group.id }))),
    front: desk.activeFrame && desk.frames.get(desk.activeFrame.id)?.dock.activePanel?.id,
  }
}

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i])

/** Puts the ids of `now` in the order of `want`, one `place(id, previous)` for each that is new or out of order. */
function reorder(now: readonly string[], want: readonly string[], place: (id: string, after: string | undefined) => void): void {
  const stay = staying(now, want)
  want.forEach((id, i) => { if (!stay.has(id)) place(id, want[i - 1]) })
}

/** Gives a split its sizes back (dockview shares it out equally on every change): what is new takes an equal part. */
function resize(ids: readonly string[], before: ReadonlyMap<string, number>, grid: unknown, split: Split, view: (id: string) => Sized | undefined): void {
  const row = rowOf(grid)
  if (ids.length < 2 || !row || row.length !== ids.length) return
  const total = row.reduce((a, l) => a + l.size, 0)
  if (total <= 0) return
  // Left to right, all but the last: each takes from the ones after it.
  keptShares(ids, before).slice(0, -1).forEach((share, i) => {
    const size = Math.round(share * total)
    view(ids[i]!)?.api.setSize(split === 'HORIZONTAL' ? { width: size } : { height: size })
  })
}

/** `optionsOf`: how a pane that is not here is built. */
export function arrangeDesk(desk: ArrangeDesk, frames: readonly DeskMapFrame[], optionsOf: (pane: string) => AddPanelOptions, was: DeskMemory): void {
  const want = frames.map(f => f.id)
  // A frame left with nothing goes, unless it is all the desk has.
  const leaving = (): string[] => (want.length === 0 ? [] : desk.frameIds.filter(id => !want.includes(id) && desk.frames.get(id)!.dock.panels.length === 0))
  const changed = leaving().length > 0 || !sameList(desk.frameIds.filter(id => want.includes(id)), want)
  if (changed) {
    reorder(desk.frameIds, want, (id, after) => desk.putFrameAfter(id, after))
    for (const id of leaving()) desk.dropFrame(id)
    resize(desk.frameIds, was.frames, desk.gridJSON(), 'HORIZONTAL', id => desk.frames.get(id))
  }
  for (const f of frames) arrangeFrame(desk.frames.get(f.id)!.dock, f, frames.length === 1 ? 'HORIZONTAL' : 'VERTICAL', optionsOf, was)

  const groups = frames.flatMap(f => f.groups.map(g => ({ frame: f.id, ...g })))
  const at = was.front === undefined ? undefined : was.groups.find(g => g.panes.includes(was.front!))
  const beside = at && groups.find(g => g.frame === at.frame && g.id === at.id)
  const all = groups.flatMap(g => g.panes)
  const front = was.front === undefined ? all[0]
    : all.includes(was.front) || !beside ? nearestPane(was.groups.flatMap(g => g.panes), was.front, all)
    : nearestPane(at.panes, was.front, beside.panes)
  const home = front === undefined ? undefined : groups.find(g => g.panes.includes(front))
  if (!home || front === undefined) return
  const dock = desk.frames.get(home.frame)!.dock
  if (dock.activePanel?.id !== front) dock.getPanel(front)?.api.setActive()
  if (desk.activeFrame?.id !== home.frame) desk.focusFrame(home.frame)
}

/** A group as `moveTo` takes it (the api's getter gives the narrower type of the same object). */
const groupIn = (dock: DockviewApi, id: string): DockviewGroupPanel | undefined => dock.getGroup(id) as DockviewGroupPanel | undefined

function arrangeFrame(dock: DockviewApi, frame: DeskMapFrame, born: Split, optionsOf: (pane: string) => AddPanelOptions, was: DeskMemory): void {
  const want = frame.groups.map(g => g.id)
  const grid = dock.toJSON().grid
  const live = (rowOf(grid)?.map(l => String(l.data.id)) ?? dock.groups.map(g => g.id)).filter(id => dock.getGroup(id))
  if (sameList(live, want) && frame.groups.every(g => sameList(dock.getGroup(g.id)!.panels.map(p => p.id), g.panes))) return
  const split = splitOf(grid) ?? born
  const [first, next]: [Side, Side] = split === 'HORIZONTAL' ? ['left', 'right'] : ['top', 'bottom']
  const direction = { left: 'left', right: 'right', top: 'above', bottom: 'below' } as const

  reorder(live, want, (id, after) => {
    const group = dock.getGroup(id)
    const ref = after ?? live.find(other => other !== id && dock.getGroup(other))
    const side = after === undefined ? first : next
    if (!group) dock.addGroup({ id, direction: direction[side], ...(ref !== undefined ? { referenceGroup: ref } : {}), skipSetActive: true })
    else if (ref !== undefined) group.api.moveTo({ group: groupIn(dock, ref)!, position: side, skipSetActive: true })
  })
  frame.groups.forEach((g, i) => {
    // A group every pane of which went to another one closed itself: it is made again where it was.
    if (!dock.getGroup(g.id)) {
      const ref = want[i - 1] ?? want.slice(i + 1).find(id => dock.getGroup(id))
      dock.addGroup({ id: g.id, direction: direction[i > 0 ? next : first], ...(ref !== undefined ? { referenceGroup: ref } : {}), skipSetActive: true })
    }
    const group = groupIn(dock, g.id)!
    reorder(group.panels.map(p => p.id), g.panes, (id, after) => {
      const index = after === undefined ? 0 : group.panels.filter(p => p.id !== id).findIndex(p => p.id === after) + 1
      const panel = dock.getPanel(id)
      if (panel) panel.api.moveTo({ group, index, skipSetActive: true })
      else dock.addPanel({ ...optionsOf(id), inactive: true, position: { referenceGroup: g.id, index } } as AddPanelOptions)
    })
    const old = was.groups.find(o => o.frame === frame.id && o.id === g.id)
    const front = was.front !== undefined && g.panes.includes(was.front) ? was.front : old?.front !== undefined ? nearestPane(old.panes, old.front, g.panes) : g.panes[0]
    if (front !== undefined && group.activePanel?.id !== front) dock.getPanel(front)?.api.setActive()
  })
  const after = dock.toJSON().grid
  const now = rowOf(after)?.map(l => String(l.data.id)) ?? []
  if (!sameList(live, now)) resize(now, was.sizes.get(frame.id) ?? new Map(), after, split, id => dock.getGroup(id))
  // Filling a group, or a pane leaving another, may have brought it forward: the one that was in front of the frame is again.
  const lead = was.groups.find(g => g.frame === frame.id && g.lead)
  const front = lead?.front !== undefined && dock.getPanel(lead.front) ? lead.front : lead && dock.getGroup(lead.id)?.activePanel?.id
  if (front !== undefined && dock.activePanel?.id !== front) dock.getPanel(front)?.api.setActive()
}
