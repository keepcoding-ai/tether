// The desk map the app tells the daemon (`desk-map`): which panes sit in which desk, read off the layout the app is about to
// save. Pure: no DOM, no daemon. The sender decides when the map goes (changed since the last one, or forced by a reconnection).
import type { DeskMap, DeskMapDesk, DeskMapFrame, DeskMapPane } from '../../../src/daemon/protocol.ts'
import { paneShows } from '../../shared/pane-shows.ts'
import { readDeskColor } from '../desks.ts'
import { drawerDesksOf, type DeskLayout, type DrawerLayout, type Layout } from '../layout.ts'

/** The type a pane reports: 'terminal' for a slot's pane, else the id of its pane type. */
export type PaneTypeOf = (component: string) => string
/** The file a pane shows, read off its params by its type (PaneLayout `fileOfParams`: the note's and the previews'); else undefined. */
export type PaneFileOf = (component: string, params: unknown) => string | undefined
/** What a pane shows that may leave the machine, read off its params by its type (PaneLayout `showsOfParams`); else undefined. */
export type PaneShowsOf = (component: string, params: unknown) => Record<string, string | number | boolean> | undefined

interface FramePanels { panels?: Record<string, { contentComponent?: string; title?: unknown; params?: unknown } | undefined> }

const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** How a pane of the layout is told: its type, the file it shows, and what it shows by id. */
interface PaneInfo { typeOf: PaneTypeOf; fileOf: PaneFileOf; showsOf: PaneShowsOf }

/**
 * Every pane of a desk's (or the drawer's) frames, in a stable order (by id), so the same panes always make the same text.
 * Each says its tab's title (when the layout keeps one) and, for a type that shows a file, the file; for a type that says what it shows, its ids.
 */
function panesOf(frames: DeskLayout['frames'] | DrawerLayout['frames'] | undefined, info: PaneInfo): DeskMapPane[] {
  const out: DeskMapPane[] = []
  for (const view of Object.values(frames?.views ?? {})) {
    const panels = (view as FramePanels | undefined)?.panels ?? {}
    for (const [id, p] of Object.entries(panels)) {
      const component = p?.contentComponent ?? 'terminal'
      const title = typeof p?.title === 'string' && p.title !== '' ? p.title : undefined
      const file = info.fileOf(component, p?.params)
      const shows = paneShows(info.showsOf(component, p?.params))
      out.push({ id, type: info.typeOf(component), ...(title !== undefined ? { title } : {}), ...(file ? { file } : {}), ...(shows ? { shows } : {}) })
    }
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/** The leaves of a saved grid (the desk's grid of frames, or a frame's grid of groups), in the order they are laid out. */
function leavesOf(node: unknown): { id?: unknown; views?: unknown }[] {
  const n = node as { type?: unknown; data?: unknown } | null | undefined
  if (n?.type === 'branch' && Array.isArray(n.data)) return n.data.flatMap(leavesOf)
  return n?.type === 'leaf' && typeof n.data === 'object' && n.data !== null ? [n.data] : []
}

/**
 * The frames of a desk (or a drawer) in the order its grid lays them out, each with its groups and each group with its panes in
 * the order of its tabs. A frame or a group with no pane is left out: there is nothing of it to draw.
 */
function framesOf(frames: DeskLayout['frames'] | DrawerLayout['frames'] | undefined): DeskMapFrame[] {
  const views = (frames?.views ?? {}) as Record<string, { grid?: { root?: unknown }; panels?: Record<string, unknown> } | undefined>
  return leavesOf(frames?.grid?.root).flatMap(({ id }) => {
    const view = typeof id === 'string' && Object.hasOwn(views, id) ? views[id] : undefined
    if (!view) return []
    const has = (pane: unknown): pane is string => typeof pane === 'string' && Object.hasOwn(view.panels ?? {}, pane)
    const groups = leavesOf(view.grid?.root).map((g) => ({ id: String(g.id), panes: Array.isArray(g.views) ? g.views.filter(has) : [] })).filter(g => g.panes.length > 0)
    return groups.length > 0 ? [{ id: id as string, groups }] : []
  })
}

/** The frames a saved pad state holds (what a frames pad serializes), or none. */
function padFrames(state: unknown): DrawerLayout['frames'] | undefined {
  const frames = (state as { frames?: DrawerLayout['frames'] } | null | undefined)?.frames
  return frames && typeof frames === 'object' ? frames : undefined
}

/**
 * The panes a desk holds in its pads: those of its desk pads, and those of the panel pads of its panels (a guide of a pad belongs to
 * the desk of its panel). Panel pads are saved with the side bars, under `<pad id>@<panel id>`.
 */
function padPanesOf(desk: { pads?: Record<string, unknown>; frames?: DeskLayout['frames'] }, layout: Layout, info: PaneInfo): DeskMapPane[] {
  const out = Object.values(desk.pads ?? {}).flatMap(state => panesOf(padFrames(state), info))
  const own = new Set(panesOf(desk.frames, info).map(p => p.id))
  for (const [key, state] of Object.entries(layout.sidebars?.pads ?? {})) {
    const at = key.lastIndexOf('@')
    if (at > 0 && own.has(key.slice(at + 1))) out.push(...panesOf(padFrames(state), info))
  }
  return out
}

/**
 * The map of a layout: the queue desks, then the system desks, then the drawer. `nameOf` names a system desk (the layout
 * keeps no name for it); a desk with no name falls back to its id.
 */
export function deskMapOf(layout: Layout, typeOf: PaneTypeOf, nameOf: (systemDeskId: string) => string | undefined = () => undefined, fileOf: PaneFileOf = () => undefined, showsOf: PaneShowsOf = () => undefined): DeskMap {
  const info: PaneInfo = { typeOf, fileOf, showsOf }
  // A hibernated pane (layout `asleepPanes`) says so in the map: the daemon has no other way to know.
  // A suspended pane (layout `suspendedPanes`) too: whatever needs it from outside resumes it first.
  const asleep = new Set(layout.asleepPanes ?? [])
  const suspended = new Set(layout.suspendedPanes ?? [])
  // A pane marked "Não suspender" (layout `noSuspendPanes`) says so too, whatever else it is.
  const noSuspend = new Set(layout.noSuspendPanes ?? [])
  const mark = (panes: DeskMapPane[]): DeskMapPane[] => panes.map(p => {
    const q = asleep.has(p.id) ? { ...p, asleep: true as const } : suspended.has(p.id) ? { ...p, suspended: true as const } : p
    return noSuspend.has(p.id) ? { ...q, noSuspend: true as const } : q
  })
  const desks: DeskMapDesk[] = layout.desks.map(d => ({
    id: d.id,
    name: d.name || d.id,
    kind: 'queue' as const,
    color: readDeskColor(d.color),
    ...(d.default === true ? { default: true as const } : {}),
    ...(d.asleep === true ? { asleep: true as const } : {}),
    ...(d.agent === true ? { agent: true as const } : {}),
    panes: mark([...panesOf(d.frames, info), ...padPanesOf(d, layout, info)].sort(byId)),
    frames: framesOf(d.frames),
  }))
  for (const [id, sd] of Object.entries(layout.systemDesks ?? {})) {
    desks.push({ id, name: nameOf(id) || id, kind: 'system', panes: mark([...panesOf(sd.frames, info), ...padPanesOf(sd, layout, info)].sort(byId)), frames: framesOf(sd.frames) })
  }
  const drawers = Object.entries(drawerDesksOf(layout)).map(([id, d]) => ({ id, panes: mark(panesOf(d.frames, info)), frames: framesOf(d.frames) }))
  return { desks, drawer: layout.drawer ? mark(panesOf(layout.drawer.frames, info)) : [], drawers, ...(layout.activeDesk ? { onScreen: layout.activeDesk } : {}) }
}

/** The text two maps are compared by. */
export const mapSignature = (map: DeskMap): string => JSON.stringify(map)

/** Whether the map goes to the daemon: it changed since the last one that went, or the connection was renewed (`force`). */
export function shouldSendMap(lastSent: string | undefined, map: DeskMap, force = false): boolean {
  return force || lastSent === undefined || mapSignature(map) !== lastSent
}

/** Remembers the last map that went and says whether the next one must. */
export class DeskMapSender {
  private last: string | undefined

  private readonly send: (map: DeskMap) => void

  constructor(send: (map: DeskMap) => void) { this.send = send }

  /** The layout was saved (or the app has just restored it): sends `map` when it changed, or always when `force`. */
  offer(map: DeskMap, force = false): boolean {
    if (!shouldSendMap(this.last, map, force)) return false
    this.last = mapSignature(map)
    this.send(map)
    return true
  }

  /** A reconnection: the daemon may have lost the map (a new tetherd), so the next offer goes whatever it holds. */
  reconnected(): void { this.last = undefined }
}
