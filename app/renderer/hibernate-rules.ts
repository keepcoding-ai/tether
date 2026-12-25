// "Hibernar guia" while its stop is on its way. The pane is marked asleep before its process ends, and until the daemon
// answers the slot still reads live: without this the menu offers to hibernate a pane already going to sleep. Kept apart from
// the mark on purpose: an error cannot be told from a lost connection mid-stop, so the mark stays and only this ends, with
// any answer. Memory only. Pure: no DOM, no daemon.
import type { SlotState } from '../../src/daemon/protocol.ts'
import { isLiveStatus } from './suspend.ts'

/** The panes whose hibernation's stop has no answer yet. */
export class HibernationStops {
  /** By pane, how many stops wait (a second hibernation may be asked before the first one's answer). */
  private readonly waiting = new Map<string, number>()

  has(id: string): boolean { return this.waiting.has(id) }

  /**
   * Runs the stop of one pane: the pane waits from now until any answer (done, refused, or thrown as the connection goes),
   * each pane on its own. `settled` runs once it no longer waits.
   */
  async run<T>(id: string, stop: () => Promise<T>, settled: () => void): Promise<T> {
    this.waiting.set(id, (this.waiting.get(id) ?? 0) + 1)
    try {
      return await stop()
    } finally {
      const left = this.waiting.get(id)! - 1
      if (left > 0) this.waiting.set(id, left)
      else { this.waiting.delete(id); settled() }
    }
  }
}

/** The menu offers "Hibernar guia": a live or suspended pane, not restarting or stopping, whose hibernation is not on its way. */
export function offersHibernate(slot: SlotState | undefined, suspended: boolean, hibernating: boolean): boolean {
  return slot !== undefined && (isLiveStatus(slot) || suspended) && !slot.restarting && !slot.stopping && !hibernating
}

/** An owner's "Hibernar mesa" (the door) read against the desk. */
export interface OwnerDeskSleep {
  /**
   * A spared pane sits on the desk: the desk stays awake and only `targets` sleep, as panes hibernated one by one. They get
   * no desk mark (`deskSleptPanes`), so no wake of the desk resumes them: each is woken on its own.
   */
  partial: boolean
  /** The panes to put down: the ones with a process, not spared, not asleep already. */
  targets: string[]
}

/** `sleeps`: the pane has a slot and is not hibernated yet. */
export function ownerDeskSleep(panes: readonly string[], spare: readonly string[], sleeps: (id: string) => boolean): OwnerDeskSleep {
  const keep = new Set(spare)
  const targets = panes.filter(p => !keep.has(p) && sleeps(p))
  return { partial: panes.some(p => keep.has(p)), targets }
}

/**
 * Waking a desk: the panes that start. Only the ones the desk's hibernation put down (`deskSlept`, consumed here for every pane
 * not spared) and still asleep; a pane hibernated one by one carries no such mark and stays asleep.
 */
export function deskWakeStarts(panes: readonly string[], spare: ReadonlySet<string>, deskSlept: Set<string>, asleep: ReadonlySet<string>): string[] {
  const started: string[] = []
  for (const p of panes) {
    if (spare.has(p) || !deskSlept.delete(p)) continue
    if (asleep.has(p)) started.push(p)
  }
  return started
}
