// A pane suspended to save resources: the app stops the process of an idle agent the person is not using, keeps the pane
// in place with its last screen, and resumes it (the slot's `start`, which resumes the session) as soon as anything uses
// it. It is not hibernation: a hibernated pane was put away on purpose and waits for an explicit wake; a suspended pane
// still counts as working and comes back on its own. Pure rules here; main.ts runs ONE sweep for every pane.
import type { SlotState } from '../../src/daemon/protocol.ts'
import type { SuspendSettings } from '../shared/suspend-settings.ts'

export { DEFAULT_SUSPEND, normalizeSuspend, SUSPEND_ENABLED_KEY, SUSPEND_IDLE_KEY, type SuspendSettings } from '../shared/suspend-settings.ts'

// FIXME: the automatic (idle) suspension is turned off for now and must be fixed before it comes back.
// What was seen (28/11/2026): it suspended every pane, and a pane just opened with its first order
// still in the inbox was suspended, its process died and the session was lost.
export const AUTO_SUSPEND_OFF = true

/** How often the single sweep looks at every pane. */
export const SUSPEND_SWEEP_MS = 60_000

/** The person's keys typed while the pane resumes wait at most this much (they go once the agent is up). */
export const RESUME_INPUT_MAX = 64 * 1024

/** What the pane shows and says. */
export const SUSPENDED_LABEL = 'Suspensa'
export const SUSPENDED_TIP = 'Suspensa para economizar recursos — retoma ao usar'
export const RESUMING_LABEL = 'Retomando…'

/** The "Não suspender" mark: the menu's pair of labels, the palette's pair of titles and the tab's tip. */
export const NO_SUSPEND_LABEL = 'Não suspender'
export const ALLOW_SUSPEND_LABEL = 'Permitir suspender'
export const NO_SUSPEND_TIP = 'Não suspende'

/** One pane as the sweep sees it. */
export interface SuspendCandidate {
  slot: SlotState
  /** When the person last used the pane (key, paste, click, scroll, focus), ms epoch; undefined = not since the app opened. */
  lastUse: number | undefined
  /** The pane has the focus (the active desk's active pane, or the keyboard). */
  focused: boolean
  /** Hibernated (layout `asleepPanes`). */
  asleep: boolean
  /** Already suspended. */
  suspended: boolean
  /** The person marked the pane "Não suspender" (layout `noSuspendPanes`). */
  noSuspend?: boolean
}

/**
 * Whether the sweep suspends this pane now. Only an agent that is up, can resume its session in place (`canRestart`:
 * an engine that resumes, a session reported in this run, not restarting or stopping) and has been idle — no turn, no
 * background subagents, no permission card — for the whole limit, in a pane the person has not used for the same time and
 * that does not have the focus. `appStart` stands in for an unknown last use (the app just opened).
 */
export function shouldSuspend(c: SuspendCandidate, settings: SuspendSettings, now: number, appStart: number): boolean {
  if (!settings.enabled || c.focused || c.asleep || c.suspended || c.noSuspend) return false
  const s = c.slot
  if (s.kind === 'shell' || s.status !== 'running' || s.restarting || s.stopping || s.canRestart !== true) return false
  if (s.turn === 'busy' || (s.background ?? 0) > 0) return false
  if ((s.attention ?? s.attentionFor?.value) === 'waiting') return false
  const limit = settings.idleMinutes * 60_000
  const idleSince = s.idleSince ? Date.parse(s.idleSince) : NaN
  if (!Number.isFinite(idleSince) || now - idleSince < limit) return false
  return now - (c.lastUse ?? appStart) >= limit
}

/**
 * Whether the person (or an owner agent) may suspend this pane by hand, as the alternative to hibernating it: an agent that
 * is up and resumes its session in place (the sweep's own conditions on the slot), not hibernated, not suspended already.
 * Idle time, focus and a busy turn do not matter here: a busy turn is only asked about (see `isBusyTurn`). A pane marked
 * "Não suspender" (`noSuspend`) is never suspended, by the sweep or by hand.
 */
export function canSuspendNow(slot: SlotState | undefined, asleep: boolean, suspended: boolean, noSuspend = false): boolean {
  if (!slot || asleep || suspended || noSuspend) return false
  return slot.kind !== 'shell' && slot.status === 'running' && !slot.restarting && !slot.stopping && slot.canRestart === true
}

/** The agent is mid-turn (or has background subagents): stopping it now cuts the work. */
export const isBusyTurn = (s: SlotState): boolean => s.turn === 'busy' || (s.background ?? 0) > 0

/** The panes to suspend in this sweep. */
export function sweepSuspend(candidates: Iterable<SuspendCandidate>, settings: SuspendSettings, now: number, appStart: number): string[] {
  if (!settings.enabled) return []
  const out: string[] = []
  for (const c of candidates) if (shouldSuspend(c, settings, now, appStart)) out.push(c.slot.slotId)
  return out
}

/** Whether the slot of a suspended pane is up again (the pane stops being suspended on this edge). */
export const isLiveStatus = (s: SlotState): boolean => s.status === 'running' || s.status === 'starting' || s.status === 'queued'

/**
 * The person's input to a suspended pane while it resumes: kept in order, per pane, up to RESUME_INPUT_MAX (what passes
 * the cap is dropped, never a reorder), and handed back once the agent is up.
 */
export class ResumeInput {
  private readonly held = new Map<string, string>()

  hold(slotId: string, data: string): void {
    const now = this.held.get(slotId) ?? ''
    const room = RESUME_INPUT_MAX - now.length
    if (room <= 0) return
    this.held.set(slotId, now + data.slice(0, room))
  }

  has(slotId: string): boolean { return this.held.has(slotId) }

  /** The held input, removed. */
  take(slotId: string): string | undefined {
    const data = this.held.get(slotId)
    this.held.delete(slotId)
    return data
  }

  drop(slotId: string): void { this.held.delete(slotId) }
}

/**
 * Terminal mouse reports that are only movement (the pointer hovering, or dragging with a button already down): SGR
 * `CSI < b ; x ; y M|m` and X10 `CSI M b x y`, with the motion bit (32) in `b` and not the wheel bit (64). A program that
 * turns the mouse mode on (Claude Code) gets one per pointer move; they are not use of the pane (they neither resume it
 * nor renew its last use) and are dropped while the pane is suspended. Clicks, the wheel, keys and paste are not motion.
 */
const SGR_REPORT = /^\x1b\[<(\d+);\d+;\d+[Mm]/
const motionCode = (b: number): boolean => (b & 32) !== 0 && (b & 64) === 0
export function isMouseMotion(data: string): boolean {
  let i = 0
  if (!data) return false
  while (i < data.length) {
    const rest = data.slice(i)
    const sgr = SGR_REPORT.exec(rest)
    if (sgr) { if (!motionCode(Number(sgr[1]))) return false; i += sgr[0].length; continue }
    // X10: ESC [ M, then button, column and row, each a character of code value + 32.
    if (rest.startsWith('\x1b[M') && rest.length >= 6) { if (!motionCode(rest.charCodeAt(3) - 32)) return false; i += 6; continue }
    return false
  }
  return true
}

/**
 * Focus reports (a program that turns DECSET 1004 on, as PowerShell and Claude Code do, gets `CSI I` when the terminal
 * takes the keyboard and `CSI O` when it loses it): they say where the keyboard went, not that the person used the pane.
 * Like mouse motion they never resume a suspended pane (a pane shown or focused would wake on its own) and are dropped
 * while it is suspended.
 */
const FOCUS_REPORTS = /^(?:\x1b\[[IO])+$/
export function isFocusReport(data: string): boolean { return FOCUS_REPORTS.test(data) }

/** What the panes' suspension asks of main.ts after an event. */
export interface SuspendOutcome {
  /** The set of suspended panes changed: the layout (and the desk map) must be saved. */
  changed: boolean
  /** Start the slot now (the pane resumes). */
  resume?: boolean
  /** The person's input held during the resume: write it to the slot now, in order. */
  flush?: string
}

const NOTHING: SuspendOutcome = { changed: false }

/**
 * The suspended panes of the app (layout `suspendedPanes`) and their resume. Separate from hibernation (`asleepPanes`):
 * hibernating a suspended pane makes it hibernated, and a hibernated pane is never suspended. A pane leaves the set on the
 * stopped → live edge of its slot, whoever started it (the person's use here, or the daemon for a delivery, a verb or the
 * ronda), so the set survives a restart of the app and a pane only comes up when used.
 */
export class SuspendBook {
  private suspended = new Set<string>()
  /** Panes the person marked "Não suspender" (layout `noSuspendPanes`): the sweep and the manual suspension skip them. */
  private noSuspend = new Set<string>()
  /** Panes whose resume this app started and whose agent is not up yet: the person's input waits meanwhile. */
  private readonly resuming = new Set<string>()
  private readonly input = new ResumeInput()

  /** From the layout file: the ids that still have a pane. */
  load(ids: readonly string[] | undefined, keep: (id: string) => boolean): void {
    this.suspended = new Set((ids ?? []).filter(keep))
  }

  /** For the layout file; undefined when none is suspended (the key stays out). */
  toLayout(): string[] | undefined { return this.suspended.size ? [...this.suspended] : undefined }

  /** From the layout file: the ids marked "Não suspender" that still have a pane. */
  loadNoSuspend(ids: readonly string[] | undefined, keep: (id: string) => boolean): void {
    this.noSuspend = new Set((ids ?? []).filter(keep))
  }

  /** For the layout file; undefined when none is marked. */
  noSuspendToLayout(): string[] | undefined { return this.noSuspend.size ? [...this.noSuspend] : undefined }

  isNoSuspend(id: string): boolean { return this.noSuspend.has(id) }

  /** Marks or unmarks "Não suspender". Marking a suspended pane resumes it (the mark is saved either way). */
  setNoSuspend(id: string, on: boolean): SuspendOutcome {
    if (on === this.noSuspend.has(id)) return NOTHING
    if (!on) { this.noSuspend.delete(id); return { changed: true } }
    this.noSuspend.add(id)
    if (!this.suspended.has(id) || this.resuming.has(id)) return { changed: true }
    this.resuming.add(id)
    return { changed: true, resume: true }
  }

  has(id: string): boolean { return this.suspended.has(id) }
  isResuming(id: string): boolean { return this.resuming.has(id) }
  get size(): number { return this.suspended.size }

  /** The sweep suspended the pane (its process stops next). */
  suspend(id: string): SuspendOutcome {
    if (this.suspended.has(id)) return NOTHING
    this.suspended.add(id)
    return { changed: true }
  }

  /** A manual suspension (the menu, the palette or an owner's `agents suspend`): the same state the sweep sets. */
  suspendNow(id: string): SuspendOutcome { return this.suspend(id) }

  /** The pane was hibernated: it is asleep now, not suspended. */
  hibernated(id: string): SuspendOutcome {
    this.resuming.delete(id)
    this.input.drop(id)
    return { changed: this.suspended.delete(id) }
  }

  /** The slot's intent says it is no longer suspended (it turned to run or ended while stopped): the mark goes. */
  unsuspended(id: string): SuspendOutcome {
    if (this.resuming.has(id)) return NOTHING
    return { changed: this.suspended.delete(id) }
  }

  /** The person typed or pasted into the pane: held while it resumes; the first input of a suspended pane resumes it. */
  userInput(id: string, data: string): SuspendOutcome & { held: boolean } {
    if (this.resuming.has(id)) { this.input.hold(id, data); return { changed: false, held: true } }
    if (!this.suspended.has(id)) return { changed: false, held: false }
    this.resuming.add(id)
    this.input.hold(id, data)
    return { changed: false, held: true, resume: true }
  }

  /** The person clicked or scrolled in the pane's terminal: a suspended pane resumes. */
  use(id: string): SuspendOutcome {
    if (!this.suspended.has(id) || this.resuming.has(id)) return NOTHING
    this.resuming.add(id)
    return { changed: false, resume: true }
  }

  /** A state of the pane's slot arrived (`before`: the one the app had). */
  stateChanged(before: SlotState | undefined, now: SlotState): SuspendOutcome {
    const id = now.slotId
    let changed = false
    if (before && !isLiveStatus(before) && isLiveStatus(now)) changed = this.suspended.delete(id)
    if (!this.resuming.has(id)) return { changed }
    if (now.status === 'running' && !now.stopping) {
      this.resuming.delete(id)
      const flush = this.input.take(id)
      return flush ? { changed, flush } : { changed }
    }
    if (now.status === 'error' || now.status === 'unconfirmed') return { changed: this.startFailed(id).changed || changed }
    return { changed }
  }

  /** The resume's `start` was refused: the pane shows the error as any stopped pane would; the held input goes. */
  startFailed(id: string): SuspendOutcome {
    this.resuming.delete(id)
    this.input.drop(id)
    return { changed: this.suspended.delete(id) }
  }

  /** The pane is gone. */
  forget(id: string): SuspendOutcome {
    this.resuming.delete(id)
    this.input.drop(id)
    const unmarked = this.noSuspend.delete(id)
    return { changed: this.suspended.delete(id) || unmarked }
  }
}
