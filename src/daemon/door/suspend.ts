// The daemon's half of a suspended pane. The app suspends an idle agent's pane to save resources: it stops the slot (the
// same `stop` hibernation uses) and marks the pane `suspended` in the desk map. Unlike a hibernated pane, a suspended one
// still counts as working: anything from outside that needs it (a delivery, a verb of its owner, its ronda) resumes it
// first with the slot's `start` (which resumes the session), and the act goes on once the agent is up.
//
// The map is the only source of "suspended" (the daemon keeps it in desks.json, so this works with the app closed). A
// resume that arrives while the slot is still stopping is remembered and runs when the process is gone. A wait has no
// deadline: it lasts while something is under way for the slot (`underWay`) and ends by a fact, heard on the `stateChanged`
// edge the server already fires, when a start answers, when the slot is forgotten or when tetherd closes. A slow one is told
// in the log (slow-wait.ts), one watch per slot.
import type { SlotState } from '../protocol.ts'
import { tellSlow, type WaitClock } from '../slow-wait.ts'
import type { SlotPort } from './port.ts'

/** What resuming a suspended pane needs to know of the desk map. */
export interface SuspendedPanes {
  isSuspended(paneId: string): boolean
}

export interface SuspendWakerOptions {
  port(): SlotPort | undefined
  panes(): SuspendedPanes | undefined
  log(msg: string): void
  /** The clock of the slow wait's log lines. */
  clock?: WaitClock
}

const LIVE = new Set(['running', 'starting', 'queued'])

/** The callers waiting for one slot, and the end of the watch that tells the log of a slow wait. */
interface Wait { resolves: ((s: SlotState | undefined) => void)[]; heard: () => void }

export class SuspendWaker {
  private readonly opts: SuspendWakerOptions
  /** Slots whose start is in flight: one start per slot, however many callers asked. */
  private readonly starting = new Set<string>()
  /** Slots asked to resume while their process was still going away (the stop of the suspension under way). */
  private readonly pendingAfterExit = new Set<string>()
  /** Callers waiting for a resumed slot to be up, by slot. */
  private readonly waits = new Map<string, Wait>()
  private closed = false

  constructor(opts: SuspendWakerOptions) {
    this.opts = opts
  }

  /** The pane is suspended in the app (desk map), or the slot itself wants to stay suspended (an agent without a pane). */
  isSuspended(slotId: string): boolean {
    return this.opts.panes()?.isSuspended(slotId) === true || this.opts.port()?.stateOf(slotId)?.want === 'suspended'
  }

  /**
   * Resumes the slot when its pane is suspended and its process is gone; nothing otherwise. Returns whether a resume is
   * under way (started now, already starting, or deferred until the stopping process exits).
   */
  resume(slotId: string, why: string): boolean {
    const port = this.opts.port()
    if (this.closed || !port || !this.isSuspended(slotId)) return false
    if (this.starting.has(slotId)) return true
    const state = port.stateOf(slotId)
    if (!state) return false
    if (port.isAlive(slotId) || LIVE.has(state.status)) {
      // The agent is booting and nobody asked it to stop: it is already coming back, and its exit would be a failed boot.
      if (state.status !== 'running' && !this.leaving(slotId, state)) return true
      // Live and marked suspended: the suspension's stop is still under way. Resume once the process is gone.
      if (state.stopping || port.isAlive(slotId)) { this.pendingAfterExit.add(slotId); return true }
      return false
    }
    this.opts.log(`door: guia suspensa ${slotId} retomada (${why})`)
    this.starting.add(slotId)
    port.start(slotId).catch((e: unknown) => {
      this.opts.log(`door: retomar a guia suspensa ${slotId} falhou: ${e instanceof Error ? e.message : String(e)}`)
    }).then(() => {
      this.starting.delete(slotId)
      this.look(slotId, port.stateOf(slotId))
    })
    return true
  }

  /**
   * Resumes a suspended pane and resolves once its agent is up ('running') or nothing is under way for it any more (the start
   * failed or was undone, the agent left while booting, the pane is no longer to be resumed, the slot is gone, tetherd
   * closes), however long that takes; then with the slot's state at that moment, which the caller must read. A pane that is
   * not suspended (or a slot that is already running) resolves at once with its state; one that is starting, once it runs.
   */
  awake(slotId: string, why: string): Promise<SlotState | undefined> {
    const now = this.opts.port()?.stateOf(slotId)
    if (!now || this.isUp(slotId, now)) return Promise.resolve(now)
    this.resume(slotId, why)
    if (this.closed || !this.underWay(slotId, now)) return Promise.resolve(now)
    return new Promise((resolve) => {
      const wait = this.waits.get(slotId)
      if (wait) { wait.resolves.push(resolve); return }
      this.waits.set(slotId, { resolves: [resolve], heard: tellSlow((text) => this.opts.log(`door: slot ${slotId} (${why}) ${text}`), this.opts.clock) })
    })
  }

  /** The server's `stateChanged`: a deferred resume runs once the process is gone; waiters settle once nothing is left to wait for. */
  stateChanged(state: SlotState): void {
    const slotId = state.slotId
    if (this.pendingAfterExit.has(slotId) && !LIVE.has(state.status) && !this.opts.port()?.isAlive(slotId)) {
      this.pendingAfterExit.delete(slotId)
      this.resume(slotId, 'pedido durante a suspensão')
    }
    this.look(slotId, state)
  }

  /** The slot was forgotten: nothing of it stays here. */
  forgotten(slotId: string): void {
    this.pendingAfterExit.delete(slotId)
    this.settle(slotId, undefined)
  }

  /** tetherd closes: nothing is resumed any more, and whoever waits gets the slot as it is. */
  closing(): void {
    this.closed = true
    this.pendingAfterExit.clear()
    for (const slotId of [...this.waits.keys()]) this.settle(slotId, this.opts.port()?.stateOf(slotId))
  }

  /** The live process of a suspended pane was asked to stop: `stopping` shows only while the stop waits, the intent all along. */
  private leaving(slotId: string, state: SlotState): boolean {
    if (state.stopping) return true
    return state.want !== undefined && state.want !== 'run' && (this.pendingAfterExit.has(slotId) || this.isSuspended(slotId))
  }

  private isUp(slotId: string, state: SlotState): boolean {
    return state.status === 'running' && !this.leaving(slotId, state)
  }

  /** Something is on its way that will change the slot's state: a start, a place in the queue, a restart, or a stop with a resume after it. */
  private underWay(slotId: string, state: SlotState): boolean {
    return this.starting.has(slotId) || this.pendingAfterExit.has(slotId) || state.restarting === true || state.status === 'starting' || state.status === 'queued'
  }

  /** Settles the slot's waiters when its agent is up, or when waiting longer brings nothing. */
  private look(slotId: string, state: SlotState | undefined): void {
    if (!state || this.isUp(slotId, state) || !this.underWay(slotId, state)) this.settle(slotId, state)
  }

  private settle(slotId: string, state: SlotState | undefined): void {
    const wait = this.waits.get(slotId)
    if (!wait) return
    this.waits.delete(slotId)
    wait.heard()
    for (const resolve of wait.resolves) resolve(state)
  }
}
