// Who the clock of the silences (work-silence.ts) works for: the commands of a pane are followed while another agent commands it,
// the hand is with that agent and it is there to be told. What it finds goes to one listener, the notices (notices.ts).
//
// - `listeners` holds, for each pane with a command running, who would be told. When that one changes the silence starts over, so an
//   owner that arrives, or comes back, is told of a silence that began before it.
// - All panes are gone through only when an ownership object or the desk map changes, or when one that commands some pane comes or
//   goes; any other state touches its own pane.
// - It only looks, as the clock does: what it is handed (`FollowPorts`) reads and nothing else.
import { toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { DaemonIo, DoorDesks, DoorObjects, DoorSlots } from '../../../src/daemon/ext-api.ts'
import type { SlotState } from '../../../src/daemon/protocol.ts'
import type { Effective } from '../rules.ts'
import type { WatchTimers } from './watch.ts'
import { SilenceClock, type SilenceEdge, type SilenceState } from './work-silence.ts'

export interface FollowPorts {
  io: Pick<DaemonIo, 'realpath' | 'stat' | 'readTail' | 'holders'>
  slots: Pick<DoorSlots, 'list' | 'get'>
  effectiveOf(paneId: string): Effective
  /** Whether what is told to this agent reaches it now. */
  isThere(owner: string): boolean
  log(msg: string): void
}

export interface SilenceListener {
  /** A command of a pane `owner` commands went `stopped` or `waiting-input`: once per silence. */
  silent(owner: string, edge: SilenceEdge): void
  /** What was told of this command is no longer so: it ended, gave a sign again, or its pane is with another now. */
  over(slotId: string, id: string): void
}

type SlotWork = Pick<SlotState, 'slotId' | 'work'>

export class SilenceFollow {
  private readonly ports: FollowPorts
  private readonly clock: SilenceClock
  private readonly listeners = new Map<string, string>()
  /** Whether each agent that commands a pane with a command running was there when last asked. */
  private readonly there = new Map<string, boolean>()
  /** pane -> command -> the start of the silence that was told. */
  private readonly told = new Map<string, Map<string, string | undefined>>()
  private listener: SilenceListener | undefined

  constructor(ports: FollowPorts, opts: { timers?: WatchTimers; now?: () => number } = {}) {
    this.ports = ports
    this.clock = new SilenceClock(
      { io: ports.io, slots: { list: () => ports.slots.list() }, hasOwner: (id) => this.listeners.has(id), log: (m) => ports.log(m) },
      (edge) => this.edge(edge), opts,
    )
  }

  listen(listener: SilenceListener): void { this.listener = listener }

  /** What is known of a running command; undefined when it is not followed. */
  state(slotId: string, id: string): SilenceState | undefined { return this.clock.state(slotId, id) }

  stateChanged(s: SlotWork): void {
    const was = this.there.get(s.slotId)
    if (was !== undefined && was !== this.ports.isThere(s.slotId)) this.refresh()
    this.settle(s)
    this.clock.stateChanged(s)
    // A state of one that commands may be what lets its waiting notices in: the old ones go before that.
    if (was !== undefined) this.sweepAll()
    else this.sweep(s.slotId)
  }

  slotRemoved(slotId: string): void {
    this.listeners.delete(slotId)
    this.clock.slotRemoved(slotId)
    this.sweep(slotId)
    if (this.there.has(slotId)) this.refresh()
  }

  /** Goes through every pane: the ownership, the desks or who is there may have changed. */
  refresh(): void {
    this.there.clear()
    let changed = false
    for (const s of this.ports.slots.list()) changed = this.settle(s) || changed
    if (changed) this.clock.ownersChanged()
    this.sweepAll()
  }

  /** Writes down who is told of the pane now; when it is another, the tracks go and the next settling of the clock makes new ones. */
  private settle(s: SlotWork): boolean {
    const now = s.work?.some((w) => !w.end) ? this.listenerOf(s.slotId) : undefined
    const before = this.listeners.get(s.slotId)
    if (now === before) return false
    if (before !== undefined) {
      this.listeners.delete(s.slotId)
      this.clock.stateChanged({ slotId: s.slotId })
    }
    if (now !== undefined) this.listeners.set(s.slotId, now)
    return true
  }

  private listenerOf(slotId: string): string | undefined {
    const { commander, hand } = this.ports.effectiveOf(slotId)
    if (commander === undefined || commander === slotId || hand !== 'owner') return undefined
    const there = this.ports.isThere(commander)
    this.there.set(commander, there)
    return there ? commander : undefined
  }

  private edge(edge: SilenceEdge): void {
    // Asked again now. Not the same one: the silence has just started over, and is told to whoever is there at its end.
    const s = this.ports.slots.get(edge.slotId)
    if (this.settle(s ?? { slotId: edge.slotId })) {
      this.clock.ownersChanged()
      this.sweep(edge.slotId)
      return
    }
    const owner = this.listeners.get(edge.slotId)
    if (owner === undefined) return
    let mine = this.told.get(edge.slotId)
    if (!mine) this.told.set(edge.slotId, mine = new Map())
    mine.set(edge.id, edge.state.quietSince)
    this.listener?.silent(owner, edge)
  }

  /**
   * Says which of the told silences of the pane are over. One whose processes work again with no new output is not: the clock
   * tells a silence once, so taking its notice back would lose it.
   */
  private sweep(slotId: string): void {
    const mine = this.told.get(slotId)
    if (!mine) return
    for (const [id, since] of mine) {
      const now = this.clock.state(slotId, id)
      if (now && now.quietSince === since) continue
      mine.delete(id)
      this.listener?.over(slotId, id)
    }
    if (mine.size === 0) this.told.delete(slotId)
  }

  private sweepAll(): void { for (const slotId of [...this.told.keys()]) this.sweep(slotId) }

  dispose(): void {
    this.listener = undefined
    this.listeners.clear()
    this.told.clear()
    this.clock.dispose()
  }
}

/** What moves it: only events, none of them an act. */
export interface FollowEvents {
  slots: Pick<DoorSlots, 'onState'>
  objects: Pick<DoorObjects, 'ready' | 'onDidChange' | 'onDidDrop'>
  desks: Pick<DoorDesks, 'ready' | 'onDidChange'>
  onSlot(listener: (ev: { kind: string; slot: SlotState }) => void): IDisposable
}

/** The keys of the objects that decide who is told (rules.ts `OBJECT_KEYS`); `being` comes with a being that starts to exist. */
const KEYS: ReadonlySet<string> = new Set(['owner', 'hand', 'frozen', 'being'])

/** Wiring in daemon.ts, after the listener that keeps the ownership store up to date with the same events. */
export function registerSilenceFollow(on: FollowEvents, follow: SilenceFollow): IDisposable[] {
  let live = true
  Promise.all([on.objects.ready, on.desks.ready]).then(() => { if (live) follow.refresh() }).catch(() => {})
  return [
    on.slots.onState((s) => follow.stateChanged(s)),
    on.onSlot((ev) => { if (ev.kind === 'removed') follow.slotRemoved(ev.slot.slotId) }),
    on.objects.onDidChange((e) => { if (KEYS.has(e.key)) follow.refresh() }),
    on.objects.onDidDrop((e) => { if (Object.keys(e.data).some((k) => KEYS.has(k))) follow.refresh() }),
    on.desks.onDidChange(() => follow.refresh()),
    toDisposable(() => { live = false; follow.dispose() }),
  ]
}
