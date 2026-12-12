// The desk of a place, as pure rules (slice Q3): the same board is open in several places (a tab, a pad), and each place has a
// desk of its own, so "esta mesa" is the place's, never the board's. No zod, no DOM, no clock: the screen resolves it on events.
//   the board's current desk = the desk the board is pinned to, else the desk of the pane that shows it (a desk pad answers its
//   desk, a panel pad the desk of its panel, a queue desk its own), else (a pane of the global pad has none) the ACTIVE desk.
// The issue does not carry a desk yet: `issueDesk` is the one seam where it will plug in (it answers nothing today), so the
// condition is built and tested but the screen offers no button for it and the daemon never tests it.
import type { Summary } from '../issues/schema.ts'
import type { Filter } from './filter-rules.ts'

/** In `Filter.desk`: the desk of the place the board is looked at (or the pinned one). */
export const HERE = 'here'
/** In `Filter.desk`: the issues that are in no desk. */
export const NONE = 'none'

/** The desk an issue is in. THE SEAM: the issue has no `desk` property yet, so nothing is answered; when it has, this is the only line to change. */
export function issueDesk(_s: Summary): string | undefined { return undefined }

export interface DeskFacts {
  /** The desk the board is pinned to (its record's `pinDesk`), if it is. */
  pinned?: string | undefined
  /** `ui.panes.deskOf(paneId)`: undefined for a pane of the global pad (it has no desk). */
  paneDesk?: string | undefined
  /** The active desk now. */
  active: string
}

/** The board's current desk in one place: the pin, else the pane's own desk, else the active one. A pinned board never follows the active desk. */
export function currentDesk(f: DeskFacts): string {
  return f.pinned ?? f.paneDesk ?? f.active
}

/** Whether the filter's desk condition (if any) lets the issue in, for a place whose desk is `here`. No condition: it always passes. `deskOf` is the seam (the tests plug a desk in). */
export function passesDesk(f: Filter, s: Summary, here: string | undefined, deskOf: (s: Summary) => string | undefined = issueDesk): boolean {
  if (!f.desk || f.desk.length === 0) return true
  const at = deskOf(s)
  return f.desk.some((d) => (d === HERE ? at !== undefined && at === here : d === NONE ? at === undefined : at === d))
}

/** The condition follows the place (its answer changes when the place's desk does): only then the screen must listen to desks. */
export const followsPlace = (f: Filter, pinned: string | undefined): boolean => pinned === undefined && (f.desk?.includes(HERE) ?? false)
