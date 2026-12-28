// The agent door on the renderer side: the one object app/renderer/main.ts hands its seams to. main.ts only calls in here
// (state applied, slots listed, layout saved, strip rendered, the two menus, the daemon's `desks` and `object` events) and
// the TetherUi blocks of the door (desks, pane emblems and menus, pick, objects) are served from here. The rules live in
// files of their own next to this one; this file wires them and stays free of DOM work at import, so the unit tests load it.
import { treeSignature } from '../desk-tree-rules.ts'
import type { ContextMenuRow, DeskSeal, DeskTree, DeskView, PaneHeadItem, PaneInfo, PaneSlotFacts, PickManySpec, PickSpec, TabEmblem, TabMenuPlace } from '../ext-api.ts'
import type { ExtObjects } from '../../shared/api.ts'
import type { DeskMap, Reply, SlotState } from '../../../src/daemon/protocol.ts'
import { toDisposable, type IDisposable } from '../../shared/vscode-lifecycle.ts'
import type { Layout } from '../layout.ts'
import { DeskMapSender, deskMapOf } from './desk-map.ts'
import { deskSeals } from './desk-seal-rules.ts'
import { collect } from './menus.ts'
import { HabitClient } from './habits.ts'
import { ObjectMirrors, rendererAsk, type DaemonAsk, type ObjectEventBody } from './objects.ts'
import { AgentDesks } from './agent-desks.ts'
import { ExtRequests, type ExtDaemon, type ExtEventBody } from './ext-requests.ts'
import { Picker, type PickRowMenus } from './picker.ts'
import { AttentionStamps, slotFactsOf } from './slot-facts.ts'
import type { Relabel } from '../../shared/label-rules.ts'
import { applyPaneRequests, type PaneRequestPort } from './pane-requests.ts'
import { HeadItemBoard, HeadItemPainter, TabEmblemBoard, TabEmblemPainter, type PlacedHeadItem } from './tab-emblem-rules.ts'

/** What main.ts gives the host so the daemon's pane requests and the desk map work (absent: both are inert). */
export interface DoorPort extends Omit<PaneRequestPort, 'resendMap'> {
  /** The desks are another screen's (afar.ts): the panes tetherd asks the app for are born there, never here. */
  desksElsewhere?: boolean
  /** A pane's head items changed: the tab strip that shows its pinned ones draws them again. */
  headsChanged?(paneId: string): void
  /** The layout as it would be saved now. */
  layout(): Layout
  /** The desk in front of the person, one open over another included. */
  frontDesk?(): string
  /** The type a pane of that component reports in the desk map ('terminal' for a slot's pane). */
  paneType(component: string): string
  /** The file a pane of that component shows, read off its params by its type (PaneLayout `fileOfParams`); undefined for any other. */
  paneFile?(component: string, params: unknown): string | undefined
  /** What a pane of that component shows that may leave the machine, read off its params by its type (PaneLayout `showsOfParams`); undefined for any other. */
  paneShows?(component: string, params: unknown): Record<string, string | number | boolean> | undefined
  systemDeskName(deskId: string): string | undefined
  /** Sends the map; the reply, when given back, says whether tetherd took it (`tellDesks`). */
  sendDeskMap(map: DeskMap): void | Promise<Reply>
  /** Marks the slot's pane asleep (`asleepPanes` and `deskSleptPanes`), saving the layout when that changed something. Its process is not touched. */
  sleep(slotId: string): void
  /** Every slot the app knows. */
  slots(): Iterable<SlotState>
  /** One slot by id. */
  slot(slotId: string): SlotState | undefined
  /** The name an agent's pane shows (the tooltip of an attention that waits for it). */
  ownerName(slotId: string): string | undefined
  /** Closes the pane of a slot with no question; 'stop' stops the process first. */
  closeGuide(paneId: string, process: 'keep' | 'stop'): Promise<void>
  /**
   * "Hibernar guia" with no question (an owner asked through the door): the process stops and the pane sleeps (`asleepPanes`).
   * 'already' when it sleeps already; 'no-pane' when the slot has no pane in the window. Absent: 'no-pane'.
   */
  hibernate?(slotId: string): Promise<PaneSleep>
  /**
   * Closes a pane with no slot as its tab's × does, with no question, once its content is saved. 'no-pane' when no such pane
   * is in the window; 'unsaved' when its content could not be saved (it stays open). Absent: 'no-pane'.
   */
  closeSlotless?(paneId: string): Promise<SlotlessClose>
  /**
   * Moves a pane of desk `from` to desk `to`, nothing brought forward and nothing woken: a pane its desk put to sleep stays
   * hibernated on its own. Absent: 'no-pane'.
   */
  moveQuiet?(paneId: string, from: string, to: string): Promise<PaneMove>
  /** Adds and removes labels of a pane by name (`agents label`). Absent: 'cannot'. */
  relabel?(paneId: string, change: Relabel): Promise<PaneRelabel>
  /** "Suspender guia" with no question (an owner asked through the door). Absent: 'no-pane'. */
  suspend?(slotId: string): Promise<PaneSuspend>
  /**
   * "Hibernar mesa" with no question and no switch of the visible desk, leaving `spare` as they are. With a spared pane in it
   * the desk is not marked asleep: only its other panes sleep. `panes`: the ones put to sleep. Absent: 'no-desk'.
   */
  hibernateDesk?(deskId: string, spare: readonly string[]): Promise<{ state: DeskSleep; panes: string[] }>
  /** Waking a desk without switching to it: the panes its sleep put down start again, but `spare`. `panes`: the ones started. */
  wakeDesk?(deskId: string, spare: readonly string[]): Promise<{ state: DeskWake; panes: string[] }>
}

export type DeskSleep = 'asleep' | 'partial' | 'already' | 'last-desk' | 'in-view' | 'no-desk'
export type SlotlessClose = 'closed' | 'no-pane' | 'unsaved'
export type PaneMove = 'moved' | 'already' | 'no-pane' | 'no-desk' | 'desk-asleep' | 'in-pad' | 'unsaved' | 'cannot'
export type DeskWake = 'woke' | 'already' | 'no-desk'
export type PaneRelabel = 'labeled' | 'no-pane' | 'bad-icon' | 'too-many' | 'cannot'

/** What hibernating a pane from an extension did. */
export type PaneSleep = 'asleep' | 'already' | 'no-pane'
export type PaneSuspend = 'suspended' | 'already' | 'no-pane' | 'cannot'

export class DoorHost {
  private readonly mapSender: DeskMapSender | undefined
  /** The answer to the last map sent. */
  private mapReply: Promise<Reply> | undefined

  private readonly port: DoorPort | undefined
  /** The extensions' object data, mirrored from tetherd. */
  private readonly objects: ObjectMirrors
  /** The extensions' requests to their daemon half and the listeners of its events. */
  private readonly extRequests: ExtRequests
  /** Asks tetherd where what an agent opens in the app is born (`place-for-agent`), and tells it once it was (`agent-opened`). */
  readonly agentDesks: AgentDesks
  /** Tells tetherd what the person opened and in which desk (`habit`), and reads the habits back (`habits`). */
  readonly habits: HabitClient
  /**
   * Slots whose pane entered asleep (a hibernated desk) and whose process is still coming up: the core wakes a pane when its
   * process goes stopped -> starting, and here the process is meant to run, so the sleep is set again until it is running.
   */
  private readonly sleepUntilRunning = new Set<string>()

  constructor(port?: DoorPort, ask: DaemonAsk = rendererAsk()) {
    this.port = port
    this.objects = new ObjectMirrors(ask)
    this.extRequests = new ExtRequests(ask)
    this.agentDesks = new AgentDesks(ask)
    this.habits = new HabitClient(ask)
    this.emblems = new TabEmblemBoard(paneId => { this.emblemPainter.repaint(paneId); this.marksChanged(paneId) })
    this.emblemPainter = new TabEmblemPainter(this.emblems)
    this.heads = new HeadItemBoard(paneId => { this.headPainter.repaint(paneId); port?.headsChanged?.(paneId); this.marksChanged(paneId) })
    this.headPainter = new HeadItemPainter(this.heads)
    this.mapSender = port && new DeskMapSender(map => { this.mapReply = port.sendDeskMap(map) as Promise<Reply> | undefined })
  }

  private readonly deskMenus = new Set<{ ext: string; fn: (deskId: string) => ContextMenuRow[] }>()
  private readonly paneMenus = new Set<{ ext: string; name: string; fn: (pane: PaneInfo) => ContextMenuRow[]; top: boolean }>()
  private readonly deskListeners = new Set<() => void>()
  private readonly markListeners = new Set<(paneId: string | undefined) => void>()
  /** When each slot's attention was first seen here (the daemon stamps none). */
  private readonly stamps = new AttentionStamps()
  /** The desks as the last strip drawing showed them. */
  private deskSignature: string | undefined
  private readonly treeListeners = new Set<() => void>()
  /** The tree of desks and panes as the last strip drawing showed it. */
  private treeSig: string | undefined

  // ---------- seams main.ts calls ----------

  /** A slot's state was applied (the daemon's `state` event), after the pane and the strip were updated. */
  stateApplied(slot: SlotState): void {
    if (this.stamps.observe(slot)) this.marksChanged(slot.slotId)
    if (this.afarChanged(slot)) this.marksChanged(slot.slotId)
    const port = this.port
    if (!port) return
    this.paneRequests([slot], port)
    if (!this.sleepUntilRunning.has(slot.slotId)) return
    port.sleep(slot.slotId)
    if (slot.status === 'running') this.sleepUntilRunning.delete(slot.slotId)
  }

  /** The one way the daemon's pane requests are carried out. */
  private paneRequests(slots: Iterable<SlotState>, port: DoorPort): void {
    if (!port.desksElsewhere) applyPaneRequests(slots, this.requestPort(port))
  }

  /** What applying a request needs: the port, the map resend, and the sleep of a pane that enters in a hibernated desk. */
  private requestPort(port: DoorPort): PaneRequestPort {
    return {
      ...port,
      resendMap: () => this.sendMap(true),
      addPane: (slot, deskId, asleep) => {
        port.addPane(slot, deskId, asleep)
        if (!asleep) return
        port.sleep(slot.slotId)
        if (slot.status !== 'running') this.sleepUntilRunning.add(slot.slotId)
      },
    }
  }

  /** The slots that are seen from afar now, with the last `typedAt` seen (so the views repaint when it moves). */
  private readonly afarSeen = new Map<string, number | null>()

  /** Takes the slot's `afar` in; returns whether it changed (appeared, went, or typed again). */
  private afarChanged(slot: SlotState): boolean {
    if (!slot.afar) return this.afarSeen.delete(slot.slotId)
    const typed = slot.afar.typedAt ?? null
    if (this.afarSeen.has(slot.slotId) && this.afarSeen.get(slot.slotId) === typed) return false
    this.afarSeen.set(slot.slotId, typed)
    return true
  }

  /** The slot list was read again (`list`: at start and on every reconnection). */
  slotsListed(slots: readonly SlotState[]): void {
    this.mapSender?.reconnected()
    for (const s of slots) { this.stamps.observe(s); this.afarChanged(s) }
    void this.objects.reload()
    this.extRequests.connected() // the reads that failed while tetherd was away try now
    this.restored(slots)
  }

  /** layout.json was restored (the first connection): the requests that waited for it run, and the map goes. */
  layoutRestored(): void { if (this.port) this.restored(this.port.slots()) }

  /** The requests, then the map (forced on a reconnection by `reconnected`); nothing before the layout is restored. */
  private restored(slots: Iterable<SlotState>): void {
    const port = this.port
    if (!port || !port.layoutRestored()) return
    this.paneRequests(slots, port)
    this.sendMap()
  }

  private sendMap(force = false): void {
    const port = this.port
    if (!port) return
    const map = deskMapOf(port.layout(), port.paneType, port.systemDeskName, port.paneFile, port.paneShows)
    const front = port.frontDesk?.()
    this.mapSender!.offer(front !== undefined && front !== map.onScreen ? { ...map, front } : map, force)
  }

  /** layout.json was just handed to main (the save timer fired, after the layout was restored). */
  layoutSaved(): void { this.sendMap() }

  /** Sends the map now, changed or not, and resolves once tetherd holds it; rejects when it refused it or is not there. */
  async tellDesks(): Promise<void> {
    if (!this.port?.layoutRestored()) throw new Error('as mesas ainda não foram restauradas')
    this.sendMap(true)
    const reply = await this.mapReply
    if (reply?.t === 'error') throw new Error(reply.message)
  }

  /**
   * The desk strip was drawn again: the queue, the visible desk, a name (a drawer's too), a colour, a desk's sleep or its panes
   * may have changed. The listeners hear only an actual change.
   */
  stripRendered(view: () => { desks: readonly DeskView[]; activeId: string; drawers?: readonly { id: string; name: string }[] }, tree?: () => DeskTree): void {
    const signature = JSON.stringify(view())
    if (signature !== this.deskSignature) {
      this.deskSignature = signature
      for (const l of [...this.deskListeners]) { try { l() } catch (err) { console.error('desks.onDidChange', err) } }
    }
    // The tree has its own signature: a title, an attention or a busy state change it with no change of the desks above.
    if (!tree || this.treeListeners.size === 0) return
    const sig = treeSignature(tree())
    if (sig === this.treeSig) return
    this.treeSig = sig
    for (const l of [...this.treeListeners]) { try { l() } catch (err) { console.error('desks.onDidChangeTree', err) } }
  }

  /** The daemon's `desks` event. */
  desksEvent(_map: DeskMap): void {}

  /** The daemon's `object` event. */
  objectEvent(e: ObjectEventBody): void { this.objects.apply(e) }

  /** The extensions' rows for a desk pill's menu (empty when none registered). */
  deskMenuItems(deskId: string): ContextMenuRow[] {
    return collect(this.deskMenus, deskId, 'desks.menu')
  }

  /** The extensions' rows for a pane's menu, before its floor (empty when none registered). */
  paneMenuItems(pane: PaneInfo | undefined, forManager = false): ContextMenuRow[] {
    return pane ? collect([...this.paneMenus].filter(p => !p.top && !(forManager && this.isTopCompanion(p))), pane, 'panes.tabMenu') : []
  }

  /**
   * A provider of an extension that also has a `place: 'top'` one. The tab's menu draws its rows in a group (e.g. "Agente");
   * a manager's menu has no groups, so they follow the extension's top rows, as one column (`paneMenuTop(pane, true)`).
   */
  private isTopCompanion(p: { ext: string; top: boolean }): boolean {
    return !p.top && [...this.paneMenus].some(q => q.top && q.ext === p.ext)
  }

  /** The same rows as `paneMenuItems`, a provider at a time with its extension's name (an agent tab's menu groups them). */
  paneMenuSources(pane: PaneInfo | undefined): { name: string; rows: ContextMenuRow[] }[] {
    if (!pane) return []
    return [...this.paneMenus].filter(p => !p.top).map(p => ({ name: p.name, rows: collect([p], pane, 'panes.tabMenu') }))
  }

  /** The extensions' rows for the top of a pane's menu (`place: 'top'`; empty when none registered). */
  paneMenuTop(pane: PaneInfo | undefined, forManager = false): ContextMenuRow[] {
    if (!pane) return []
    const top = collect([...this.paneMenus].filter(p => p.top), pane, 'panes.tabMenu')
    if (!forManager) return top
    const companion = collect([...this.paneMenus].filter(p => this.isTopCompanion(p)), pane, 'panes.tabMenu')
    return top.length > 0 && companion.length > 0 ? [...top, 'sep', ...companion] : [...top, ...companion]
  }

  // ---------- what TetherUi serves from here ----------

  deskMenu(ext: string, fn: (deskId: string) => ContextMenuRow[]): IDisposable {
    const entry = { ext, fn }
    this.deskMenus.add(entry)
    return toDisposable(() => { this.deskMenus.delete(entry) })
  }

  /** `name`: what the Extensions screen calls the extension (the label of its submenu in an agent tab's menu). */
  paneMenu(ext: string, fn: (pane: PaneInfo) => ContextMenuRow[], opts?: TabMenuPlace, name = ext): IDisposable {
    const entry = { ext, name, fn, top: opts?.place === 'top' }
    this.paneMenus.add(entry)
    return toDisposable(() => { this.paneMenus.delete(entry) })
  }

  onTreeChange(listener: () => void): IDisposable {
    this.treeListeners.add(listener)
    return toDisposable(() => { this.treeListeners.delete(listener) })
  }

  onDesksChange(listener: () => void): IDisposable {
    this.deskListeners.add(listener)
    return toDisposable(() => { this.deskListeners.delete(listener) })
  }

  /** An extension's seal on a queue desk's pill: the board is read by the desk switch, which draws again on a change. */
  setSeal(ext: string, deskId: string, seal: DeskSeal | undefined): void { deskSeals.set(ext, deskId, seal) }

  /** An extension's emblem on a pane's tab (its `.ext-emblems`): the painter fills every tab of that pane, now and when one appears. */
  setEmblem(ext: string, paneId: string, emblem: TabEmblem | undefined): void { this.emblems.set(ext, paneId, emblem) }

  /** An extension's emblems on a pane's tab, in order (up to three). */
  setEmblems(ext: string, paneId: string, emblems: readonly TabEmblem[] | undefined): void { this.emblems.setMany(ext, paneId, emblems) }

  /** An extension's line under a pane's tab, in a hue. */
  setTabLine(ext: string, paneId: string, hue: number | undefined): void { this.emblems.setLine(ext, paneId, hue) }

  /** An extension's line in a pane's status bar (a terminal panel draws it). */
  setHeadItem(ext: string, paneId: string, item: PaneHeadItem | undefined): void { this.heads.set(ext, paneId, item) }

  /** Every extension's emblems on a pane's tab, in stable order. */
  emblemsOf(paneId: string): readonly TabEmblem[] { return this.emblems.of(paneId).map(p => p.emblem) }

  /** The hue of the line under a pane's tab. */
  tabLineOf(paneId: string): number | undefined { return this.emblems.lineOf(paneId) }

  /** A mark of a pane changed (an emblem, a line, a status-bar line, an attention that waits for an owner). */
  onMarksChange(listener: (paneId: string | undefined) => void): IDisposable {
    this.markListeners.add(listener)
    return toDisposable(() => { this.markListeners.delete(listener) })
  }

  /** Tells the listeners a mark of a pane changed (also the emblem the person put on its tab); undefined: any pane may have changed. */
  marksChanged(paneId: string | undefined): void {
    for (const l of [...this.markListeners]) { try { l(paneId) } catch (err) { console.error('panes.onDidChangeMarks', err) } }
  }

  /** What the app knows of the slot behind a pane (created by, attention); undefined without a port or a slot. */
  slotFacts(paneId: string): PaneSlotFacts | undefined {
    const port = this.port
    return port ? slotFactsOf(port.slot(paneId), this.stamps, port.ownerName) : undefined
  }

  /** Closes the pane of a slot with no question (the extension asked already). */
  closeGuide(paneId: string, process: 'keep' | 'stop' = 'keep'): Promise<void> {
    return this.port ? this.port.closeGuide(paneId, process) : Promise.resolve()
  }

  /** Hibernates the pane of a slot with no question (an owner asked through the door). */
  hibernate(paneId: string): Promise<PaneSleep> {
    return this.port?.hibernate ? this.port.hibernate(paneId) : Promise.resolve('no-pane')
  }

  /** Closes a pane with no slot, its content saved first (an owner asked through the door). */
  closeSlotless(paneId: string): Promise<SlotlessClose> {
    return this.port?.closeSlotless ? this.port.closeSlotless(paneId) : Promise.resolve('no-pane')
  }

  /** Moves a pane to another desk, nothing brought forward and nothing woken (an owner asked through the door). */
  moveQuiet(paneId: string, from: string, to: string): Promise<PaneMove> {
    return this.port?.moveQuiet ? this.port.moveQuiet(paneId, from, to) : Promise.resolve('no-pane')
  }

  /** Puts on and takes off labels of a pane (`agents label`). */
  relabel(paneId: string, change: Relabel): Promise<PaneRelabel> {
    return this.port?.relabel ? this.port.relabel(paneId, change) : Promise.resolve('cannot')
  }

  /** Suspends the pane of a slot with no question (an owner asked through the door). */
  suspend(paneId: string): Promise<PaneSuspend> {
    return this.port?.suspend ? this.port.suspend(paneId) : Promise.resolve('no-pane')
  }

  /** Hibernates a desk with no question, sparing `spare` (an owner asked through the door). */
  hibernateDesk(deskId: string, spare: readonly string[] = []): Promise<{ state: DeskSleep; panes: string[] }> {
    return this.port?.hibernateDesk ? this.port.hibernateDesk(deskId, spare) : Promise.resolve({ state: 'no-desk', panes: [] })
  }

  /** Wakes a desk without switching to it, sparing `spare`. */
  wakeDesk(deskId: string, spare: readonly string[] = []): Promise<{ state: DeskWake; panes: string[] }> {
    return this.port?.wakeDesk ? this.port.wakeDesk(deskId, spare) : Promise.resolve({ state: 'no-desk', panes: [] })
  }

  /** A slot went away. */
  slotRemoved(slotId: string): void { this.stamps.forget(slotId) }

  /** Every extension's status-bar line of a pane. */
  headItems(paneId: string): readonly PaneHeadItem[] { return this.heads.of(paneId) }

  /** The pane's pinned head items, for the tab strip's end. */
  pinnedHeads(paneId: string): readonly PlacedHeadItem[] { return this.heads.placedIn(paneId, true) }

  private readonly emblemPainter: TabEmblemPainter
  private readonly emblems: TabEmblemBoard
  private readonly headPainter: HeadItemPainter
  private readonly heads: HeadItemBoard

  /** Everything an extension put through the door goes with it. */
  removeOwner(ext: string): void {
    for (const e of [...this.deskMenus]) if (e.ext === ext) this.deskMenus.delete(e)
    for (const e of [...this.paneMenus]) if (e.ext === ext) this.paneMenus.delete(e)
    deskSeals.removeOwner(ext)
    this.emblems.removeOwner(ext)
    this.heads.removeOwner(ext)
  }

  /** The list picker, drawn on first use (in a process with no document a pick resolves as closed). */
  private readonly picker = new Picker()

  /** `menu`: the menus of the asking extension, for a row's bar and menu (`PickSpec.rowMenu`); without it no row has them. */
  pickList<T>(spec: PickSpec<T>, menu?: PickRowMenus): Promise<T | undefined> { return this.picker.list(spec, menu) }

  pickSteps<A, B>(first: PickSpec<A>, second: (a: A) => PickSpec<B>, menu?: PickRowMenus): Promise<{ first: A; second: B } | undefined> {
    return this.picker.steps(first, second, menu)
  }

  pickMany<T>(spec: PickManySpec<T>, menu?: PickRowMenus): Promise<T[] | undefined> { return this.picker.many(spec, menu) }

  /** An extension's data on desks and panes. */
  objectsFor(ext: string): ExtObjects { return this.objects.apiFor(ext) }

  /** An extension's way to its daemon half (requests and events, N1). */
  daemonFor(ext: string): ExtDaemon { return this.extRequests.apiFor(ext) }

  /** The daemon's `ext-event`. */
  extEvent(e: ExtEventBody): void { this.extRequests.apply(e) }
}

export { withDeskMenuGroup, withPaneMenuItems, withPaneMenuTop } from './menus.ts'
