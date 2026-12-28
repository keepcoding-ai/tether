// The desk map of the agent door: the app tells the daemon which panes sit in which desk (`desk-map`), the daemon keeps it in
// <home>/desks.json (so it answers while the app is closed) and uses it for the `paneRequest` bookkeeping: a slot asked a pane
// in a desk keeps `paneRequest` until a map shows the slot in some desk. A hibernated desk changes nothing here: the process
// of a slot asked into it starts at once and only the pane sleeps (the renderer's job).
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { paneShows } from '../../../app/shared/pane-shows.ts'
import { HUE_NAMES } from '../../../app/shared/palette.ts'
import { toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { SlotMeta } from '../../core/event.ts'
import type { DeskMap, DeskMapDesk, DeskMapFrame, DeskMapPane, SlotState } from '../protocol.ts'
import { DoorError, type DoorReplyBody, type DoorRequestHandler, type SlotPort } from './port.ts'
import type { PaneAct, PaneVerdict } from '../asker-guard.ts'
import type { Reach } from './reach.ts'
import type { DoorAgentDesks, DoorDesks } from './types.ts'
import { HabitKeeper, type Habits } from './habits.ts'
import { placeFor, type DeskInfo, type Origin, type Placement } from '../../core/desk-affinity.ts'

export interface DeskServiceOptions {
  log: (msg: string) => void
  /** The folder's canonical form for the habits (the real one by default). */
  canonical?: (path: string) => string
  /** In a being's call, only the desks and panes it reaches are there. Absent: nothing is hidden. */
  reach?: Reach
}

export function desksPath(home: string): string {
  return join(home, 'desks.json')
}

const isPane = (p: unknown): p is { id: string; type: string } =>
  typeof p === 'object' && p !== null && typeof (p as { id?: unknown }).id === 'string' && typeof (p as { type?: unknown }).type === 'string'

/** The longest title and file path a pane of the map keeps (anything longer is not kept). */
const PANE_TITLE_MAX = 400
const PANE_FILE_MAX = 4096
const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v !== '' && v.length <= max ? v : undefined)

/**
 * A pane of the map, normalised: `asleep`, `suspended` and `noSuspend` kept only when they are `true`; `title` and `file`
 * only when they are non-empty text within their ceilings; `shows` by the rule of what may leave the machine (paneShows).
 */
const paneOf = (p: DeskMapPane): DeskMapPane => {
  const title = text(p.title, PANE_TITLE_MAX)
  const file = text(p.file, PANE_FILE_MAX)
  const shows = paneShows(p.shows)
  return { id: p.id, type: p.type, ...(p.asleep === true ? { asleep: true as const } : {}), ...(p.suspended === true ? { suspended: true as const } : {}), ...(p.noSuspend === true ? { noSuspend: true as const } : {}), ...(title !== undefined ? { title } : {}), ...(file !== undefined ? { file } : {}), ...(shows ? { shows } : {}) }
}

/**
 * The frames of a desk, normalised: only panes the desk has, each in one place (the first), and no empty group or frame. Undefined
 * when they are not frames: the map stays good without them, as an older app's.
 */
function framesOf(raw: unknown, panes: readonly DeskMapPane[]): DeskMapFrame[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const left = new Set(panes.map((p) => p.id))
  const out: DeskMapFrame[] = []
  for (const f of raw as ({ id?: unknown; groups?: unknown } | null)[]) {
    if (typeof f?.id !== 'string' || !Array.isArray(f.groups)) return undefined
    const groups: DeskMapFrame['groups'] = []
    for (const g of f.groups as ({ id?: unknown; panes?: unknown } | null)[]) {
      if (typeof g?.id !== 'string' || !Array.isArray(g.panes)) return undefined
      const ids = g.panes.filter((id): id is string => left.delete(id as string))
      if (ids.length > 0) groups.push({ id: g.id, panes: ids })
    }
    if (groups.length > 0) out.push({ id: f.id, groups })
  }
  return out
}

/** The frames with only the panes `keep` lets through. */
const framesWith = (frames: readonly DeskMapFrame[], keep: (paneId: string) => boolean): DeskMapFrame[] =>
  frames.map((f) => ({ id: f.id, groups: f.groups.map((g) => ({ id: g.id, panes: g.panes.filter(keep) })).filter((g) => g.panes.length > 0) })).filter((f) => f.groups.length > 0)

/** The map as it leaves tetherd (the `desks` event and `desks-get`): no pane says its file. */
export function withoutFiles(map: DeskMap): DeskMap {
  const bare = (p: DeskMapPane): DeskMapPane => { const { file: _f, ...rest } = p; return rest }
  return { ...map, desks: map.desks.map((d) => ({ ...d, panes: d.panes.map(bare) })), drawer: map.drawer.map(bare), ...(map.drawers ? { drawers: map.drawers.map((d) => ({ ...d, panes: d.panes.map(bare) })) } : {}) }
}

/**
 * What decides whether the map changed for its listeners: the map without `onScreen` and `front`, and without each pane's `title` and
 * `file`. A tab's title follows its agent's session (it changes while the agent works) and a note's file follows a rename:
 * neither moves a pane, so neither wakes the listeners nor the broadcast; the new map is still kept, and written to disk.
 * Nor is what only a screen draws in it (lookOf): that goes to the broadcast alone.
 */
const structureOf = (map: DeskMap): string => {
  const bare = (p: DeskMapPane): DeskMapPane => { const { title: _t, file: _f, shows: _s, ...rest } = p; return rest }
  const desk = (d: DeskMapDesk): DeskMapDesk => { const { color: _c, default: _d, frames: _f, ...rest } = d; return { ...rest, panes: d.panes.map(bare) } }
  return JSON.stringify({ desks: map.desks.map(desk), drawer: map.drawer.map(bare), drawers: map.drawers?.map((d) => ({ id: d.id, panes: d.panes.map(bare) })) })
}

/** What only a screen that draws the desks needs: colours, the default desk, the frames and what each pane shows. */
const lookOf = (map: DeskMap): string => {
  const shows = (panes: readonly DeskMapPane[]): unknown[] => panes.flatMap((p) => (p.shows ? [[p.id, p.shows]] : []))
  return JSON.stringify([map.desks.map((d) => [d.color, d.default, d.frames, shows(d.panes)]), shows(map.drawer), map.drawers?.map((d) => [d.frames, shows(d.panes)])])
}

/** Validates and normalises what the app sent (or what the disk holds); undefined when it is not a desk map. */
export function parseDeskMap(raw: unknown): DeskMap | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const r = raw as { desks?: unknown; drawer?: unknown }
  if (!Array.isArray(r.desks) || !Array.isArray(r.drawer) || !r.drawer.every(isPane)) return undefined
  const desks: DeskMapDesk[] = []
  for (const d of r.desks) {
    if (typeof d !== 'object' || d === null) return undefined
    const x = d as Partial<DeskMapDesk>
    if (typeof x.id !== 'string' || typeof x.name !== 'string' || (x.kind !== 'queue' && x.kind !== 'system')) return undefined
    if (!Array.isArray(x.panes) || !x.panes.every(isPane)) return undefined
    const panes = x.panes.map(paneOf)
    const frames = framesOf(x.frames, panes)
    const color = (HUE_NAMES as readonly unknown[]).includes(x.color) ? x.color : undefined
    desks.push({ id: x.id, name: x.name, kind: x.kind, ...(x.asleep === true ? { asleep: true as const } : {}), ...(x.kind === 'queue' && x.agent === true ? { agent: true as const } : {}), ...(color !== undefined ? { color } : {}), ...(x.kind === 'queue' && x.default === true ? { default: true as const } : {}), ...(frames ? { frames } : {}), panes })
  }
  const { onScreen, front } = r as { onScreen?: unknown; front?: unknown }
  const rawDrawers = (r as { drawers?: unknown }).drawers
  const drawers = Array.isArray(rawDrawers)
    ? rawDrawers.filter((d): d is { id: string; panes: unknown[] } => typeof d === 'object' && d !== null && typeof (d as { id?: unknown }).id === 'string' && Array.isArray((d as { panes?: unknown }).panes) && (d as { panes: unknown[] }).panes.every(isPane))
        .map((d) => {
          const panes = (d.panes as DeskMapPane[]).map(paneOf)
          const frames = framesOf((d as { frames?: unknown }).frames, panes)
          return { id: d.id, ...(frames ? { frames } : {}), panes }
        })
    : undefined
  return { desks, drawer: (r.drawer as DeskMapPane[]).map(paneOf), ...(drawers ? { drawers } : {}), ...(typeof onScreen === 'string' && onScreen ? { onScreen } : {}), ...(typeof front === 'string' && front ? { front } : {}) }
}

/** A desk named by the caller (id first, else a name): the desk, or why none (`ids`: the desks that share the name). */
export type DeskLookup = { desk: DeskMapDesk } | { error: 'unknown' | 'ambiguous'; ids: string[] }

export function findDesk(map: DeskMap | undefined, ref: string): DeskLookup {
  const found = map?.desks.find((d) => d.id === ref)
  if (found) return { desk: found }
  const byName = map?.desks.filter((d) => d.name === ref) ?? []
  if (byName.length === 1) return { desk: byName[0]! }
  return byName.length > 1 ? { error: 'ambiguous', ids: byName.map((d) => d.id) } : { error: 'unknown', ids: [] }
}

/** `DoorAgentDesks` with what only the tether's own extension answers: outside the versioned API. One lookup: asked once per pane listed. */
type AgentDesks = DoorAgentDesks & { paneOwnerOf?(paneId: string): string | undefined }

export class DeskService implements DoorDesks {
  private readonly log: (msg: string) => void
  private readonly reach: Reach | undefined
  private port: SlotPort | undefined
  private current: DeskMap | undefined
  private currentText: string | undefined
  /** The map's text without `onScreen`: what decides whether the map changed at all. */
  private bodyText: string | undefined
  /** The map's text without `onScreen`, titles and files (structureOf): what decides whether the listeners hear of it. */
  private structureText: string | undefined
  /** What only a screen draws of the map (lookOf): with the structure, what decides whether the map is broadcast. */
  private lookText: string | undefined
  private byPane = new Map<string, DeskMapDesk>()
  /** Every desk and every pane of the map, by id: in a desk or in a drawer, with a process or not. */
  private deskIds = new Set<string>()
  private paneIds = new Set<string>()
  /** The slots whose terminal pane sits in a desk. */
  private shownSlots = new Set<string>()
  /** The terminal panes parked in the drawer. */
  private drawerSlots = new Set<string>()
  /** The drawer (its id) each terminal pane parked in a drawer sits in, when the map names them. */
  private drawerOfSlot = new Map<string, string>()
  /** The panes the app suspended to save resources (map `suspended`), in desks or in the drawer. */
  private suspendedPanes = new Set<string>()
  /** The last ordinary desk that was on the screen: where a result that would land on a system desk goes instead. */
  private lastQueue: string | undefined
  private readonly listeners = new Set<(map: DeskMap) => void>()
  private writing: Promise<void> = Promise.resolve()

  /** The folders and profiles opened lately, per desk and overall: the one keeper (see habits.ts). */
  readonly habits: HabitKeeper

  private resolveReady!: () => void

  constructor(opts: DeskServiceOptions) {
    this.log = opts.log
    this.reach = opts.reach
    this.habits = new HabitKeeper({ log: opts.log, ...(opts.canonical ? { canonical: opts.canonical } : {}) })
    this.ready = new Promise<void>((resolve) => { this.resolveReady = resolve })
  }

  /** The server's port arrived: the home is known, so the last map is read from disk. Once. */
  attach(port: SlotPort): void {
    this.port = port
    this.habits.attach(port.home)
    readFile(desksPath(port.home), 'utf8').then((text) => {
      const map = parseDeskMap(JSON.parse(text))
      if (map && this.current === undefined) this.adopt(map)
    }).catch((e: unknown) => {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.log(`door: desks.json ilegível, ignorado: ${(e as Error).message}`)
    }).finally(this.resolveReady)
  }

  /**
   * Resolves once the map on disk was read (the loop never blocks on it); a map the app sent first wins over the disk's. One
   * promise for the life of the service: an extension takes it in activate(), before the server attaches the door, so it settles
   * only when `attach` finished the read. A door that is never attached (a satellite) never reads, and its `ready` stays pending.
   */
  readonly ready: Promise<void>

  // ---- DoorDesks ---------------------------------------------------------------------------------

  /** In a being's call, the part of the map it reaches. */
  map(): DeskMap | undefined {
    const map = this.current
    const reach = this.reach
    if (!map || reach?.current() === undefined) return map
    const reached = (p: DeskMapPane): boolean => !reach.hides('pane', p.id)
    const drawers = map.drawers?.map((d) => ({ id: d.id, ...(d.frames ? { frames: framesWith(d.frames, (id) => !reach.hides('pane', id)) } : {}), panes: d.panes.filter(reached) })).filter((d) => d.panes.length > 0)
    const onScreen = this.onScreen()
    return {
      desks: map.desks.filter((d) => !reach.hides('desk', d.id)),
      drawer: map.drawer.filter(reached),
      ...(drawers ? { drawers } : {}),
      ...(onScreen !== undefined ? { onScreen } : {}),
    }
  }

  /** `map()` as it leaves tetherd. */
  shown(): DeskMap | undefined {
    const map = this.map()
    return map && withoutFiles(map)
  }

  deskOf(paneId: string): DeskMapDesk | undefined {
    const desk = this.byPane.get(paneId)
    return desk && !this.reach?.hides('desk', desk.id) ? desk : undefined
  }

  /** The desk on the app's screen, as the last map said (machine state, never synced); undefined when it did not say. */
  onScreen(): string | undefined {
    const id = this.current?.onScreen
    return id !== undefined && !this.reach?.hides('desk', id) ? id : undefined
  }

  /** The desk whose panes a command of the window acts on: the one open over the screen's, else the screen's. Not cut by reach: who asks for a being checks it. */
  inFront(): string | undefined { return this.current?.front ?? this.current?.onScreen }
  /** The map has this desk, or this pane, whoever asks. */
  hasDesk(deskId: string): boolean { return this.deskIds.has(deskId) }
  hasPane(paneId: string): boolean { return this.paneIds.has(paneId) }

  /** The desk's live owner, as the agent extension says. */
  ownerOf(deskId: string): string | undefined { return this.agents?.ownerOf?.(deskId) }

  /** The live owner of the pane itself, as the agent extension says. */
  paneOwnerOf(paneId: string): string | undefined { return this.agents?.paneOwnerOf?.(paneId) }

  /** The app suspended this pane to save resources (map `suspended`): anything that needs it resumes it first. */
  isSuspended(paneId: string): boolean { return this.suspendedPanes.has(paneId) }

  onDidChange(listener: (map: DeskMap) => void): IDisposable {
    this.listeners.add(listener)
    return toDisposable(() => { this.listeners.delete(listener) })
  }

  /** Asks a terminal pane for an existing slot. A slot already shown in a desk is left where it is. */
  async requestPane(slotId: string, deskId: string): Promise<void> {
    const port = this.live()
    const meta = port.meta(slotId)
    if (!meta) throw new DoorError('unknown-slot', `slot desconhecido: ${slotId}`)
    const request = this.paneRequestFor(deskId)
    if (this.shownSlots.has(slotId)) return
    meta.paneRequest = request
    await port.saveMeta(slotId)
    port.broadcastState(slotId)
  }

  // ---- for the slots service ---------------------------------------------------------------------

  /**
   * The `paneRequest` a slot born in `deskId` carries. With a known map, an unknown desk is refused (`bad-request`); with no
   * map yet (the app never ran) the request is kept as asked, and a later map that lacks the desk drops it. A being is always
   * refused a desk it does not reach.
   */
  paneRequestFor(deskId: string): { deskId: string } {
    if (this.reach?.hides('desk', deskId) || (this.current && !this.current.desks.some((d) => d.id === deskId))) throw new DoorError('bad-request', `a mesa ${deskId} não existe`)
    return { deskId }
  }

  /**
   * The desk a pane born through the pipe's `create` goes to, and what to do once it is born.
   * `ref` (id or unique name) is the desk pointed at: it must exist, and a system desk takes no pane from the pipe.
   * Without `ref`, `auto` asks the affinity rule: an agent asking (`asker`) is placed by `placeForAgent`, the person (no asker)
   * by her screen; without `auto` nothing is asked. With no map yet a pointed desk is taken as asked for the person and refused
   * for an agent; the rule with no map answers nothing (the pane is born as before).
   * An agent's pane also needs the desk's "open and close" capability, and once born it is remembered as the agent's `lastUsed`.
   */
  requestForTarget(ref: string | undefined, asker?: string, auto = false): { paneRequest: { deskId: string }; opened?: () => void } | undefined {
    if (ref === undefined && !auto) return undefined
    let deskId: string
    if (ref !== undefined) {
      if (!this.current) {
        if (asker !== undefined) throw new DoorError('bad-request', `a mesa ${ref} não existe`)
        return { paneRequest: { deskId: ref } }
      }
      const desk = this.pointed(ref)
      if (desk.kind === 'system') throw new DoorError('bad-request', `a mesa "${desk.name}" é de sistema`)
      deskId = desk.id
    } else {
      const placed = asker !== undefined ? this.placeForAgent(asker) : this.placeForPerson()
      if (!placed) return undefined
      deskId = placed.deskId
    }
    if (asker === undefined) return { paneRequest: { deskId } }
    if (!(this.agents?.mayOpen(deskId) ?? true)) throw new DoorError('door-denied', `abrir e fechar guias está desligado na mesa ${this.nameOf(deskId)}`)
    return { paneRequest: { deskId }, opened: () => this.agentOpened(asker, deskId) }
  }

  /** The desk the caller pointed at (id or unique name); a `DoorError` when there is none, or several (it says their ids). */
  pointed(ref: string): DeskMapDesk {
    const found = findDesk(this.map(), ref)
    if ('desk' in found) return found.desk
    throw new DoorError('bad-request', found.error === 'ambiguous' ? `há mais de uma mesa chamada "${ref}": use o id (${found.ids.join(', ')})` : `a mesa ${ref} não existe`)
  }

  private nameOf(deskId: string): string { return this.current?.desks.find((d) => d.id === deskId)?.name ?? deskId }

  /** The desks as the rule sees them; empty before the first map. */
  private infos(): DeskInfo[] {
    return (this.map()?.desks ?? []).map((d) => ({ id: d.id, kind: d.kind, ...(d.asleep ? { asleep: true } : {}) }))
  }

  /** The one answer to "in which desk is born what this agent opens": the rule, fed with what the agent has right now. */
  placeForAgent(slotId: string, pointed?: string): Placement {
    const own = this.deskOf(slotId)?.id
    const last = this.agents?.lastUsed(slotId)
    const screen = this.onScreen()
    const origin: Origin = {
      by: 'agent', commands: this.agents?.commands(slotId) ?? [],
      ...(pointed !== undefined ? { pointed } : {}), ...(own ? { ownPane: own } : {}), ...(last ? { lastUsed: last } : {}), ...(screen ? { onScreen: screen } : {}),
    }
    return placeFor(origin, this.infos(), this.lastQueue)
  }

  /** Where the person's pane is born when she points at nothing: the desk on her screen. */
  placeForPerson(pointed?: string): Placement {
    const here = this.onScreen()
    return placeFor({ by: 'person', ...(pointed !== undefined ? { pointed } : {}), ...(here ? { here } : {}) }, this.infos(), this.lastQueue)
  }

  /** A pane was born in the desk by the agent: it is where the agent's next one goes by default (when it commands several). */
  agentOpened(slotId: string, deskId: string): void { this.agents?.opened(slotId, deskId) }

  /** Remembers what was opened (folder, profile) in the desk where the pane was born and overall; a failure is logged, never thrown. */
  noteHabit(deskId: string | undefined, what: { folder?: string; profileId?: string }): void {
    this.habits.note({ ...(deskId !== undefined ? { deskId } : {}), ...what }).catch((e: unknown) => this.log(`door: hábito não gravado: ${(e as Error).message}`))
  }

  /** The habits of the desk and the overall ones; empty (and logged) when they cannot be read. */
  async habitsOf(deskId?: string): Promise<Habits> {
    try { return await this.seenHabits(deskId) } catch (e) {
      this.log(`door: hábitos não lidos: ${(e as Error).message}`)
      return { desk: { folders: [], profiles: [] }, global: { folders: [], profiles: [] } }
    }
  }

  /** What was opened overall is the house's: one that does not reach the house gets the desk's part alone, of a desk it reaches. */
  private async seenHabits(deskId?: string): Promise<Habits> {
    const reach = this.reach
    const known = deskId !== undefined && reach?.hides('desk', deskId) === true ? undefined : deskId
    const all = await this.habits.habits(known)
    return reach?.hides('house', 'house') ? { desk: all.desk, global: { folders: [], profiles: [] } } : all
  }

  /** The pipe's `habits`. */
  readonly handleHabits: DoorRequestHandler = async (req, ctx): Promise<DoorReplyBody> => {
    if (this.reach?.current() === undefined) return this.habits.handleHabits(req, ctx)
    const { deskId } = req
    if (deskId !== undefined && typeof deskId !== 'string') throw new DoorError('bad-request', 'habits: deskId precisa ser texto')
    this.live()
    return { habits: await this.seenHabits(deskId) }
  }

  /** What the agent extension registered (`DoorDesks.useAgentDesks`). */
  private agents: AgentDesks | undefined

  /** Whether the agent may act on another's pane: the extension's answer; without one no agent commands anything. */
  actOn(slotId: string, paneId: string, act: PaneAct): PaneVerdict { return this.agents?.actOn?.(slotId, paneId, act) ?? 'not-commanded' }

  commanderOf(paneId: string): string | undefined { return this.agents?.commanderOf?.(paneId) }

  useAgentDesks(provider: DoorAgentDesks): IDisposable {
    if (this.agents) throw new Error('as mesas dos agentes já têm quem responda')
    this.agents = provider
    return toDisposable(() => { if (this.agents === provider) this.agents = undefined })
  }

  // ---- the pipe's `desk-map` ---------------------------------------------------------------------

  readonly handleMap: DoorRequestHandler = async (req): Promise<DoorReplyBody> => {
    const map = parseDeskMap((req as { map?: unknown }).map)
    if (!map) throw new DoorError('bad-request', 'desk-map precisa de um mapa de mesas válido')
    const port = this.live()
    await this.ready
    const before = this.snapshot()
    const change = this.adopt(map)
    if (change === 'labels' || change === 'look') this.persist(port.home)
    // A screen that draws the desks hears it; no pane moved, so the listeners do not.
    if (change === 'look') port.broadcast({ t: 'desks', map: withoutFiles(map) })
    if (change === 'changed') {
      this.persist(port.home)
      this.habits.prune(map).catch((e: unknown) => this.log(`door: hábitos não podados: ${(e as Error).message}`))
      port.broadcast({ t: 'desks', map: withoutFiles(map) })
      for (const l of [...this.listeners]) l(map) // the app's request: never in a being's scope
      await this.noteDeskChanges(port, before)
    }
    await this.settleRequests(port, map)
    return {}
  }

  /** The pipe's `desks-get`: the map a screen draws the desks from; null before the first one. In a being's call, the part it reaches. */
  readonly handleGet: DoorRequestHandler = async (): Promise<DoorReplyBody> => {
    this.live()
    await this.ready
    return { desks: this.shown() ?? null }
  }

  /**
   * The pipe's `place-for-agent`: the app asks where what an agent opens there is born (`placeForAgent`). An unknown slot, or no
   * ordinary desk, answers `null` and the app does what it did before. Changes nothing: the app tells `agent-opened` once it was born.
   */
  readonly handlePlace: DoorRequestHandler = async (req): Promise<DoorReplyBody> => {
    const slotId = req.slotId
    if (typeof slotId !== 'string' || !slotId) throw new DoorError('bad-request', 'place-for-agent precisa de slotId')
    const port = this.live()
    await this.ready
    const placed = port.stateOf(slotId) && !this.reach?.hides('pane', slotId) ? this.placeForAgent(slotId) : undefined
    return { placement: placed ? { deskId: placed.deskId, why: placed.why } : null }
  }

  /** The pipe's `agent-opened`: what the agent asked was born in the desk, which becomes its last used. An unknown slot or desk changes nothing. */
  readonly handleOpened: DoorRequestHandler = async (req): Promise<DoorReplyBody> => {
    const { slotId, deskId } = req
    if (typeof slotId !== 'string' || !slotId || typeof deskId !== 'string' || !deskId) throw new DoorError('bad-request', 'agent-opened precisa de slotId e deskId')
    const port = this.live()
    await this.ready
    if (port.stateOf(slotId) && this.current?.desks.some((d) => d.id === deskId)) this.agentOpened(slotId, deskId)
    return {}
  }

  /** A slot shown in a desk loses its request; a request for a desk the map no longer has is dropped with a log line. */
  private async settleRequests(port: SlotPort, map: DeskMap): Promise<void> {
    for (const state of port.list()) {
      const meta = port.meta(state.slotId)
      const request = meta?.paneRequest
      if (!meta || !request) continue
      const shown = this.shownSlots.has(state.slotId)
      if (!shown && map.desks.some((d) => d.id === request.deskId)) continue
      if (!shown) this.log(`door: a mesa ${request.deskId} não existe; o slot ${state.slotId} fica sem guia`)
      delete meta.paneRequest
      await port.saveMeta(state.slotId)
      port.broadcastState(state.slotId)
    }
  }

  // ---- where a slot's pane is (SlotState.desk / noDesk / inDrawer / originDesk) -------------------

  /** What `decorate` reads, kept by reference: `adopt` builds new ones, so a snapshot stays as it was. */
  private snapshot() { return { known: this.current !== undefined, byPane: this.byPane, shown: this.shownSlots, drawer: this.drawerSlots, drawerOf: this.drawerOfSlot } }

  /** The slot's place as one comparable string: a desk (id and name), the drawer, none, or unknown (no map yet). */
  private static place(s: ReturnType<DeskService['snapshot']>, slotId: string): string {
    if (!s.known) return '?'
    if (s.shown.has(slotId)) { const d = s.byPane.get(slotId); return d ? `d:${d.id}
${d.name}` : 'n' }
    return s.drawer.has(slotId) ? `w:${s.drawerOf.get(slotId) ?? ''}` : 'n'
  }

  /** Mirrors the slot's place and origin desk into its state; one set lookup, whatever the number of slots. */
  decorate(meta: SlotMeta, state: SlotState): void {
    if (meta.originDesk) state.originDesk = meta.originDesk
    if (!this.current) return
    const desk = this.shownSlots.has(meta.slotId) ? this.byPane.get(meta.slotId) : undefined
    if (desk) state.desk = { id: desk.id, name: desk.name }
    else if (this.drawerSlots.has(meta.slotId)) { state.inDrawer = true; const w = this.drawerOfSlot.get(meta.slotId); if (w) state.drawer = w }
    else if (!meta.paneRequest) state.noDesk = true
  }

  /** The `originDesk` meta for a slot born now: the desk it asked for, or pending until a map shows it. */
  originFor(deskId: string | undefined): Pick<SlotMeta, 'originDesk' | 'originPending'> {
    const desk = deskId === undefined ? undefined : this.current?.desks.find((d) => d.id === deskId)
    return desk ? { originDesk: { id: desk.id, name: desk.name } } : { originPending: true }
  }

  /** After a new map: records the origin of slots first seen in a desk, and sends the state of only the slots whose place changed. */
  private async noteDeskChanges(port: SlotPort, before: ReturnType<DeskService['snapshot']>): Promise<void> {
    const now = this.snapshot()
    const changed = new Set<string>()
    if (!before.known) for (const s of port.list()) changed.add(s.slotId)
    else for (const id of new Set([...before.shown, ...before.drawer, ...now.shown, ...now.drawer])) if (DeskService.place(before, id) !== DeskService.place(now, id)) changed.add(id)
    for (const id of this.shownSlots) {
      const meta = port.meta(id)
      const desk = this.byPane.get(id)
      if (meta?.originPending && desk) {
        delete meta.originPending
        meta.originDesk = { id: desk.id, name: desk.name }
        changed.add(id)
        await port.saveMeta(id)
      }
    }
    for (const id of changed) if (port.meta(id)) port.broadcastState(id)
  }

  // ---- internals ---------------------------------------------------------------------------------

  private live(): SlotPort {
    if (!this.port) throw new DoorError('door-unavailable', 'a porta do agente não está disponível neste processo (desks)')
    return this.port
  }

  /**
   * Takes the map as the current one; false when it is the same as before. A map that differs only in `onScreen` or `front` (the
   * person switched desks) is kept for `onScreen()` and `inFront()` and reported as unchanged: nothing is persisted, broadcast or heard.
   * `labels`: only titles or files changed. `look`: only what a screen draws did (lookOf), and maybe those too.
   */
  private adopt(map: DeskMap): 'same' | 'labels' | 'look' | 'changed' {
    const { onScreen: screen, front: _front, ...body } = map
    if (screen && map.desks.some((d) => d.id === screen && d.kind === 'queue')) this.lastQueue = screen
    const bodyText = JSON.stringify(body)
    if (bodyText === this.bodyText) {
      this.current = map
      return 'same'
    }
    const text = JSON.stringify(map)
    const structure = structureOf(map)
    const look = lookOf(map)
    const moved = structure !== this.structureText
    if (!moved && look === this.lookText) {
      // Only a title or a file changed: the panes sit where they sat, so the indexes below stay as they are.
      this.bodyText = bodyText
      this.current = map
      this.currentText = text
      return 'labels'
    }
    this.structureText = structure
    this.lookText = look
    this.bodyText = bodyText
    this.current = map
    this.currentText = text
    this.byPane = new Map()
    this.deskIds = new Set(map.desks.map((d) => d.id))
    this.paneIds = new Set([...map.desks, { panes: map.drawer }, ...(map.drawers ?? [])].flatMap((d) => d.panes.map((p) => p.id)))
    this.shownSlots = new Set()
    this.drawerSlots = new Set()
    this.drawerOfSlot = new Map()
    this.suspendedPanes = new Set()
    for (const d of map.desks) for (const p of d.panes) { this.byPane.set(p.id, d); if (p.type === 'terminal') this.shownSlots.add(p.id); if (p.suspended) this.suspendedPanes.add(p.id) }
    for (const p of map.drawer) { if (p.type === 'terminal') this.drawerSlots.add(p.id); if (p.suspended) this.suspendedPanes.add(p.id) }
    for (const d of map.drawers ?? []) for (const p of d.panes) { if (p.type === 'terminal') { this.drawerSlots.add(p.id); this.drawerOfSlot.set(p.id, d.id) } if (p.suspended) this.suspendedPanes.add(p.id) }
    return moved ? 'changed' : 'look'
  }

  /** Whole file, temp + rename, one write at a time (the last map wins). */
  private persist(home: string): void {
    const text = this.currentText ?? ''
    this.writing = this.writing.then(async () => {
      const path = desksPath(home)
      const tmp = `${path}.${process.pid}.tmp`
      try {
        await mkdir(home, { recursive: true })
        await writeFile(tmp, text + '\n')
        await rename(tmp, path)
      } catch (e) {
        this.log(`door: não gravei desks.json: ${(e as Error).message}`)
      }
    })
  }

  /** Resolves when every map handed to `persist` is on disk. */
  flush(): Promise<void> { return this.writing }
}
