// The afar mode: this screen is away from the PC (a browser, a phone), over the relay. The PC owns the desks; this screen reads
// them from tetherd (`desks-get`), draws them through the same Layout the app restores from layout.json, and keeps only its own
// arrangement: which desk and pane are in front here, and how the splits are sized here. Nothing it does on its own is written
// to the house. The whole mode is one fact, `TetherApi.afar`: whoever opens this page away from the PC gives it, the app's
// preload never does. Pure but for `isAfar`/`personIsHere`, which read the window when asked: the unit tests load this file.
import type { SerializedDockview } from 'dockview-core'
import type { AfarStore, RequestBody } from '../shared/api.ts'
import { paneShows } from '../shared/pane-shows.ts'
import { AFAR_PANE_PARAM } from '../shared/afar-file.ts'
import type { DeskMap, DeskMapDesk, DeskMapFrame, DeskMapPane, Reply } from '../../src/daemon/protocol.ts'
import { readDeskColor, type DeskInfo } from './desks.ts'
import { deskContent, drawerDesksOf, emptyDrawer, emptyLayout, FRAME_COMPONENT, singleFrameGrid, withDrawerDesks, type DeskLayout, type FrameGrid, type Layout, type SystemDeskLayout } from './layout.ts'
import { drawnOf, followPlan, type Drawn, type FollowPlan } from './afar-follow.ts'
import type { PaneLayout } from './pane-registry.ts'

// ---------- the mode ----------

/** Where this screen keeps its arrangement; undefined on the PC. */
export function afarStore(): AfarStore | undefined {
  return (globalThis as { window?: { tether?: { afar?: AfarStore } } }).window?.tether?.afar
}

/** This screen is away from the PC. What an extension's renderer does for the house on its own (answering tetherd's asks to the app, publishing the app's state) is the PC's alone: it asks here. */
export function isAfar(): boolean { return afarStore() !== undefined }

/**
 * Whether what is on screen counts as seen by the person. On the PC, always (the callers have their own rules of focus). Afar, only
 * after the first gesture on this page: opening it, or coming back to it, is not looking at what happened to be in front.
 */
export function personIsHere(): boolean {
  return !isAfar() || (globalThis as { navigator?: { userActivation?: { hasBeenActive: boolean } } }).navigator?.userActivation?.hasBeenActive === true
}

/** How long a page nobody sees, which has no frames, waits for one. */
const NO_FRAME_MS = 100

/** What was drawn so far is on the glass: heavy work that comes next does not hold it back. */
export function painted(): Promise<void> {
  return new Promise(resolve => {
    const late = setTimeout(resolve, NO_FRAME_MS)
    requestAnimationFrame(() => { clearTimeout(late); setTimeout(resolve, 0) }) // the frame is painted after its callbacks
  })
}

// ---------- the arrangement ----------

export const ARRANGEMENT_VERSION = 1

/** What this screen keeps of its own. It never says which desks or panes there are: an id it holds that is gone from the map means nothing. */
export interface AfarArrangement {
  v: typeof ARRANGEMENT_VERSION
  /** The desk in front. */
  desk?: string
  /** The pane in front of a desk, where it is not the desk's first one. */
  front?: Record<string, string>
  /** The share (0 to 1) of each frame (`<frame>`) and of each group of a split frame (`<frame>/<group>`), by desk, where they are not equal. */
  sizes?: Record<string, Record<string, number>>
}

/** Over these an entry is dropped: an arrangement is small, whoever wrote it. */
const MAX_DESKS = 200
const MAX_SIZES = 64
const MAX_ID = 256

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
const isId = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length <= MAX_ID
const own = <T>(o: Readonly<Record<string, T>> | undefined, key: string): T | undefined => (o && Object.hasOwn(o, key) ? o[key] : undefined)

/** The arrangement as it was kept, with what cannot be read left out; undefined for another version or anything that is not one. */
export function readArrangement(raw: unknown): AfarArrangement | undefined {
  if (!isRecord(raw) || raw.v !== ARRANGEMENT_VERSION) return undefined
  const front = isRecord(raw.front) ? Object.entries(raw.front).filter((e): e is [string, string] => isId(e[0]) && isId(e[1])).slice(0, MAX_DESKS) : []
  const sizes = isRecord(raw.sizes) ? Object.entries(raw.sizes).slice(0, MAX_DESKS).flatMap(([desk, shares]): [string, Record<string, number>][] => {
    if (!isId(desk) || !isRecord(shares)) return []
    const kept = Object.entries(shares).filter((e): e is [string, number] => isId(e[0]) && typeof e[1] === 'number' && e[1] > 0 && e[1] < 1).slice(0, MAX_SIZES)
    return kept.length > 0 ? [[desk, Object.fromEntries(kept)]] : []
  }) : []
  return arrangement(isId(raw.desk) ? raw.desk : undefined, front, sizes)
}

function arrangement(desk: string | undefined, front: [string, string][], sizes: [string, Record<string, number>][]): AfarArrangement {
  return {
    v: ARRANGEMENT_VERSION, ...(desk !== undefined ? { desk } : {}),
    ...(front.length > 0 ? { front: Object.fromEntries(front) } : {}), ...(sizes.length > 0 ? { sizes: Object.fromEntries(sizes) } : {}),
  }
}

// ---------- a pane out of the map ----------

/** Why a pane has a stand-in here: `pc` it opens on the PC alone, `off` nothing here draws its type, `gone` its terminal is not in tetherd's list. */
export type AfarWhy = 'pc' | 'off' | 'gone'

export const AFAR_PANE_TYPE = 'afar.pane'
/** Marks a stand-in's params: its id is the PC's pane id, which alone would name the type that cannot open here. */
const AFAR_WHY = 'afarWhy'

/** Why the pane with these params is a stand-in; undefined for any other pane. */
export function afarWhyOf(params: unknown): AfarWhy | undefined {
  const why = isRecord(params) ? params[AFAR_WHY] : undefined
  return why === 'pc' || why === 'off' || why === 'gone' ? why : undefined
}

export const AFAR_TEXT: Readonly<Record<AfarWhy, string>> = {
  pc: 'Por enquanto, esta guia só abre no computador.',
  off: 'A extensão que mostra esta guia está desligada.',
  gone: 'Este terminal não está mais no computador.',
}

/** The stand-in of a pane that cannot open here: the pane's own id and title, so its tab stays where it is on the PC. */
export const afarPaneLayout: PaneLayout = {
  id: AFAR_PANE_TYPE, idPrefix: 'afar:', component: AFAR_PANE_TYPE, tabComponent: AFAR_PANE_TYPE, hasSlot: false, remote: 'pc-only',
  claims: pane => afarWhyOf(pane.params) !== undefined,
  optionsOf: p => ({ id: p.id, component: AFAR_PANE_TYPE, tabComponent: AFAR_PANE_TYPE, title: p.title ?? p.id, params: p.params ?? {} }),
}

/** What the map's panes are rebuilt from. */
export interface AfarPanes {
  /** The type registered on this screen under the id the map gives; undefined also while a stand-in holds its place (its extension is off). */
  type(id: string): PaneLayout | undefined
  /** tetherd lists this slot. */
  hasSlot(slotId: string): boolean
}

type PaneOptions = ReturnType<PaneLayout['optionsOf']>

/**
 * How a pane of the map opens here: by its type and what it says it shows, or as the stand-in. A type that shows a file opens by
 * the pane's id when it can (the path stays in tetherd); one that says what it shows does not open when this pane said nothing.
 */
export function paneOptionsOf(pane: DeskMapPane, panes: AfarPanes): PaneOptions {
  const standIn = (why: AfarWhy): PaneOptions => afarPaneLayout.optionsOf({ id: pane.id, title: pane.title, params: { [AFAR_WHY]: why } })
  const type = panes.type(pane.type)
  if (pane.type === 'terminal') return type && panes.hasSlot(pane.id) ? type.optionsOf({ id: pane.id, title: pane.title, params: { slotId: pane.id } }) : standIn('gone')
  if (!type) return standIn('off')
  const shows = paneShows(pane.shows)
  if (type.fileOfParams && type.remote !== 'pc-only') {
    const byPane = type.optionsOf({ id: pane.id, title: pane.title, params: { [AFAR_PANE_PARAM]: pane.id } })
    return type.fileOfParams(byPane.params) === undefined ? standIn('pc') : byPane
  }
  if (type.remote === 'pc-only' || (type.showsOfParams && !shows)) return standIn('pc')
  return type.optionsOf({ id: pane.id, title: pane.title, params: shows ?? {} })
}

// ---------- the map as a Layout ----------

/** The nominal box the grids are written for: the screen lays them out again in its own. */
const WIDTH = 1200
const HEIGHT = 800
export type Split = 'HORIZONTAL' | 'VERTICAL'

const shareKey = (frame: string, group?: string): string => (group === undefined ? frame : `${frame}/${group}`)

/** The share of each of `keys`, as kept; equal when one of them has none (a split the arrangement does not know) . */
function sharesOf(keys: readonly string[], kept: Record<string, number> | undefined): number[] {
  const shares = keys.map(k => own(kept, k))
  const total = shares.reduce<number>((a, s) => a + (s ?? 0), 0)
  return shares.every((s): s is number => s !== undefined) && total > 0 ? shares.map(s => s / total) : keys.map(() => 1 / keys.length)
}

/** A grid of one split: `leaves` in a row (HORIZONTAL) or stacked (VERTICAL), each with its share. */
function gridOf<T>(split: Split, leaves: readonly T[], shares: readonly number[]): unknown {
  const [along, across] = split === 'HORIZONTAL' ? [WIDTH, HEIGHT] : [HEIGHT, WIDTH]
  return { root: { type: 'branch', data: leaves.map((data, i) => ({ type: 'leaf', data, size: Math.round(along * shares[i]!) })), size: across }, width: WIDTH, height: HEIGHT, orientation: split }
}

export interface DeskPanes { id: string; panes: readonly DeskMapPane[]; frames?: readonly DeskMapFrame[] | undefined }

/** The frames to draw of a desk: as the map says, each pane once; from an app that says no frames, every pane in one. */
export function framesOf(desk: DeskPanes): DeskMapFrame[] {
  const left = new Set(desk.panes.map(p => p.id))
  const frames = desk.frames ?? [{ id: 'frame-1', groups: [{ id: '1', panes: desk.panes.map(p => p.id) }] }]
  return frames.flatMap(f => {
    const groups = f.groups.map(g => ({ id: g.id, panes: g.panes.filter(id => left.delete(id)) })).filter(g => g.panes.length > 0)
    return groups.length > 0 ? [{ id: f.id, groups }] : []
  })
}

/**
 * A desk's content: its frames side by side; the groups of a split frame side by side when the desk has that frame alone, else
 * stacked. The map says the order and not the direction of a split, so this is the screen's own choice.
 */
function contentOf(desk: DeskPanes, kept: AfarArrangement | undefined, wide: boolean, panes: AfarPanes): SystemDeskLayout {
  const frames = framesOf(desk)
  if (frames.length === 0) return emptyDrawer()
  const byId = new Map(desk.panes.map(p => [p.id, p]))
  const sizes = wide ? own(kept?.sizes, desk.id) : undefined
  const front = own(kept?.front, desk.id)
  const frontFrame = frames.find(f => f.groups.some(g => g.panes.includes(front ?? ''))) ?? frames[0]!
  const split: Split = frames.length === 1 ? 'HORIZONTAL' : 'VERTICAL'
  const views = frames.map((f): [string, SerializedDockview] => {
    const frontGroup = f.groups.find(g => g.panes.includes(front ?? '')) ?? f.groups[0]!
    const leaves = f.groups.map(g => ({ id: g.id, views: g.panes, activeView: g === frontGroup && front !== undefined && g.panes.includes(front) ? front : g.panes[0]! }))
    const panels = Object.fromEntries(f.groups.flatMap(g => g.panes).map(id => {
      const o = paneOptionsOf(byId.get(id)!, panes) as PaneOptions & { renderer?: string }
      return [id, { id, contentComponent: o.component, tabComponent: o.tabComponent, title: o.title, params: o.params, ...(o.renderer ? { renderer: o.renderer } : {}) }]
    }))
    const grid = gridOf(split, leaves, sharesOf(f.groups.map(g => shareKey(f.id, g.id)), sizes))
    return [f.id, { grid, panels, activeGroup: frontGroup.id } as unknown as SerializedDockview]
  })
  const grid = frames.length === 1 ? singleFrameGrid(frames[0]!.id, WIDTH, HEIGHT)
    : gridOf('HORIZONTAL', frames.map(f => ({ id: f.id, component: FRAME_COMPONENT })), sharesOf(frames.map(f => shareKey(f.id)), sizes)) as FrameGrid
  return { frames: { grid, views: Object.fromEntries(views) }, activeFrame: frontFrame.id }
}

/** The desk this screen opens on: the one it had in front, else the PC's, else the first. Never a sleeping one (nobody woke it here) nor an agent's (it opens over another). */
function deskInFront(map: DeskMap, kept: AfarArrangement | undefined): string | undefined {
  const opens = (d: DeskMapDesk): boolean => !d.asleep && !d.agent
  for (const id of [kept?.desk, map.onScreen]) if (map.desks.some(d => d.id === id && opens(d))) return id
  const queue = map.desks.filter(d => d.kind === 'queue')
  return (queue.find(opens) ?? queue.find(d => !d.agent) ?? queue[0])?.id
}

/** A desk of the map as the row of desks keeps it. */
export const deskInfoOf = (d: DeskMapDesk): DeskInfo => ({ id: d.id, name: d.name, color: readDeskColor(d.color), ...(d.asleep ? { asleep: true } : {}), ...(d.agent ? { agent: true } : {}), ...(d.default ? { default: true } : {}) })

/**
 * The Layout the normal restore draws, out of the PC's map and this screen's arrangement. The desks, their ids, names, colours and
 * panes are the map's; only what is in front and the splits' shares (`wide`: there is room for them) are the arrangement's. Undefined
 * for a map with no desk of the queue: there is nothing to draw.
 */
export function layoutOfMap(map: DeskMap, kept: AfarArrangement | undefined, wide: boolean, panes: AfarPanes): Layout | undefined {
  const active = deskInFront(map, kept)
  if (active === undefined) return undefined
  const content = (d: DeskPanes): SystemDeskLayout => contentOf(d, kept, wide, panes)
  const desks = map.desks.filter(d => d.kind === 'queue').map((d): DeskLayout => ({ ...deskInfoOf(d), ...content(d) }))
  const all = [...map.desks.flatMap(d => d.panes), ...(map.drawers?.flatMap(d => d.panes) ?? map.drawer)]
  const marked = (mark: 'asleep' | 'suspended' | 'noSuspend'): string[] => all.filter(p => p[mark]).map(p => p.id)
  const layout: Layout = {
    ...emptyLayout(), desks, activeDesk: active,
    systemDesks: Object.fromEntries(map.desks.filter(d => d.kind === 'system').map(d => [d.id, content(d)])),
    asleepPanes: marked('asleep'), suspendedPanes: marked('suspended'), noSuspendPanes: marked('noSuspend'),
  }
  const drawers = map.drawers ?? [{ id: 'drawer', panes: map.drawer }]
  return withDrawerDesks(layout, Object.fromEntries(drawers.map(d => [d.id, content(d)])))
}

// ---------- the arrangement of what is on screen ----------

/** Closer than this to an equal split, a share says nothing. */
const EVEN = 0.01
const share = (n: number): number => Math.round(n * 1000) / 1000

/** The one split of a grid and its direction: a branch with a branch alone inside says nothing (what a split of a lone group leaves). */
function splitIn(grid: unknown): { nodes: { type?: unknown; data?: unknown; size?: unknown }[]; split: Split } | undefined {
  const g = grid as { root?: { data?: unknown }; orientation?: unknown } | undefined
  let nodes = g?.root?.data
  let split: Split = g?.orientation === 'VERTICAL' ? 'VERTICAL' : 'HORIZONTAL'
  while (Array.isArray(nodes) && nodes.length === 1 && Array.isArray((nodes[0] as { data?: unknown } | undefined)?.data)) {
    nodes = (nodes[0] as { data: unknown[] }).data
    split = split === 'VERTICAL' ? 'HORIZONTAL' : 'VERTICAL'
  }
  return Array.isArray(nodes) ? { nodes, split } : undefined
}

/** The direction the leaves of a grid are split in; undefined for a grid with fewer than two. */
export function splitOf(grid: unknown): Split | undefined {
  const at = splitIn(grid)
  return at && at.nodes.length > 1 ? at.split : undefined
}

/** The leaves of a grid that is one split, with their sizes; undefined when it was split again inside. */
export function rowOf(grid: unknown): { data: { id?: unknown; views?: unknown; activeView?: unknown }; size: number }[] | undefined {
  const leaves = splitIn(grid)?.nodes
  if (!leaves) return undefined
  return leaves.every(l => l.type === 'leaf' && isRecord(l.data)) ? leaves.map(l => ({ data: l.data as { id?: unknown }, size: typeof l.size === 'number' ? l.size : 0 })) : undefined
}

/** The shares of a row that is the map's own (`ids`), by `key`; none when it is equal or another. */
function rowShares(row: ReturnType<typeof rowOf>, ids: readonly string[], key: (id: string) => string): [string, number][] {
  if (!row || ids.length < 2 || row.length !== ids.length || row.some((l, i) => l.data.id !== ids[i] || l.size <= 0)) return []
  const total = row.reduce((a, l) => a + l.size, 0)
  return row.every(l => Math.abs(l.size / total - 1 / row.length) < EVEN) ? [] : row.map((l, i) => [key(ids[i]!), share(l.size / total)])
}

/** The pane in front of a desk as it is mounted: the active one of its active frame's active group. */
function frontOf(content: Pick<SystemDeskLayout, 'frames' | 'activeFrame'>): string | undefined {
  const view = content.activeFrame !== undefined ? own(content.frames.views, content.activeFrame) : undefined
  const leaves = (node: unknown): { id?: unknown; activeView?: unknown }[] => {
    const n = node as { type?: unknown; data?: unknown } | undefined
    return Array.isArray(n?.data) ? n.data.flatMap(leaves) : isRecord(n?.data) ? [n.data] : []
  }
  const front = leaves(view?.grid.root).find(l => l.id === view?.activeGroup)?.activeView
  return typeof front === 'string' ? front : undefined
}

/**
 * What to keep of the screen as it is now (`layout`: what the PC would save). Only desks and panes of the PC's map are named. The
 * shares are read when there is room for them; on a narrow screen the ones already kept stay.
 */
export function arrangementOf(layout: Layout, map: DeskMap, wide: boolean, before: AfarArrangement | undefined): AfarArrangement {
  const live: Record<string, Pick<SystemDeskLayout, 'frames' | 'activeFrame'>> = { ...layout.systemDesks, ...drawerDesksOf(layout), ...Object.fromEntries(layout.desks.map(d => [d.id, deskContent(d)])) }
  const front: [string, string][] = []
  const sizes: [string, Record<string, number>][] = []
  for (const desk of [...map.desks, ...(map.drawers ?? [])]) {
    const content = own(live, desk.id)
    if (!content) continue
    const frames = framesOf(desk)
    const ids = frames.flatMap(f => f.groups.flatMap(g => g.panes))
    const now = frontOf(content)
    if (now !== undefined && now !== ids[0] && ids.includes(now)) front.push([desk.id, now])
    const shares = wide ? Object.fromEntries([
      ...rowShares(rowOf(content.frames.grid), frames.map(f => f.id), id => shareKey(id)),
      ...frames.flatMap(f => rowShares(rowOf(own(content.frames.views, f.id)?.grid), f.groups.map(g => g.id), id => shareKey(f.id, id))),
    ]) : own(before?.sizes, desk.id) ?? {}
    if (Object.keys(shares).length > 0) sizes.push([desk.id, shares])
  }
  return arrangement(map.desks.some(d => d.id === layout.activeDesk) ? layout.activeDesk : before?.desk, front, sizes)
}

// ---------- the screen ----------

/** From this width up a desk's splits have room: their shares are applied and kept. */
export const WIDE_PX = 768

export interface AfarScreenDeps {
  store: AfarStore
  ask(body: RequestBody): Promise<Reply>
  panes: AfarPanes
  /** Whether the screen has room for the splits now. */
  wide(): boolean
}

/** What a request that only the PC makes answers here, with nothing sent. */
export const desksAreThePcs = (): Reply => ({ t: 'error', id: 0, code: 'app-only', message: 'as mesas são do computador' })

/** This screen's side of the desks: reads the PC's map, builds what to draw, keeps the arrangement. The only thing it writes is the arrangement. */
export class AfarScreen {
  private readonly deps: AfarScreenDeps
  private heard: DeskMap | undefined
  private kept: AfarArrangement | undefined
  /** The last arrangement handed to the store, as text: an equal one is not written again. */
  private written = ''
  /** What is on screen of the PC's desks: the last map drawn or followed. */
  private drawn: Drawn | undefined

  constructor(deps: AfarScreenDeps) { this.deps = deps }

  /** The PC's desks as last told; undefined before the first map. */
  get map(): DeskMap | undefined { return this.heard }

  /** The PC's desks are on screen: there is something to follow. */
  get drawing(): boolean { return this.drawn !== undefined }

  /** tetherd told the desks again (`desks`): kept, and drawn by whoever asks for `follow`. */
  desksTold(map: DeskMap): void { this.heard = map }

  /** Reads the desks again (a reconnection: maps may have been missed). Rejects when tetherd did not answer. */
  async reread(): Promise<void> {
    const reply = await this.deps.ask({ t: 'desks-get' })
    if (reply.t === 'error') throw new Error(reply.message)
    if (reply.desks) this.heard = reply.desks // here and not after another wait: a `desks` that comes next is newer
  }

  /** What to draw now; null when the PC never told its desks. Rejects when tetherd did not answer. */
  async read(): Promise<Layout | null> {
    const [, raw] = await Promise.all([this.reread(), this.deps.store.loadArrangement().catch(() => undefined)])
    this.kept = readArrangement(raw)
    this.written = JSON.stringify(this.kept)
    const layout = this.layoutNow()
    this.drawn = layout && drawnOf(this.heard!, this.deps.panes)
    return layout ?? null
  }

  /** The desks last told, as a layout. */
  layoutNow(): Layout | undefined { return this.heard && layoutOfMap(this.heard, this.kept, this.deps.wide(), this.deps.panes) }

  /**
   * What changed between the desks on screen and the ones last told, taken as drawn from now on; undefined when nothing did, when
   * nothing was drawn yet, or for a map with no desk of the queue (there would be nothing to stand on).
   */
  follow(): FollowPlan | undefined {
    if (!this.drawn || !this.heard?.desks.some(d => d.kind === 'queue')) return undefined
    const now = drawnOf(this.heard, this.deps.panes)
    const plan = followPlan(this.drawn, now)
    this.drawn = now
    return plan
  }

  /** Where the PC saves layout.json, this screen keeps its arrangement; nothing before it has the desks. Never rejects. */
  async save(layout: Layout): Promise<void> {
    if (!this.heard) return
    const next = arrangementOf(layout, this.heard, this.deps.wide(), this.kept)
    const text = JSON.stringify(next)
    if (text === this.written) return
    this.kept = next
    this.written = text
    try { await this.deps.store.saveArrangement(next) } catch (e) { console.warn(`o arranjo desta tela não foi guardado: ${(e as Error).message}`) }
  }
}
