// The desk of a place, as pure rules (slice Q3): the same board is open in several places (a tab, a pad), and each place has a
// desk of its own, so "esta mesa" is the place's, never the board's. No zod, no DOM, no clock: the screen resolves it on events.
//   the board's current desk = the desk the board is pinned to, else the desk of the pane that shows it (a desk pad answers its
//   desk, a panel pad the desk of its panel, a queue desk its own), else (a pane of the global pad has none) the ACTIVE desk.
// The issue carries its desk (`Summary.desk`, the id `panes.deskOf` answers; absent = in no desk): `issueDesk` is the one seam that
// reads it. The condition is tested by the screen, on what it shows, never by the daemon (it depends on the place).
import type { Summary } from '../issues/schema.ts'
import type { Filter } from './filter-rules.ts'

/** In `Filter.desk`: the desk of the place the board is looked at (or the pinned one). */
export const HERE = 'here'
/** In `Filter.desk`: the issues that are in no desk. */
export const NONE = 'none'

/** The desk an issue is in (absent: in no desk). THE SEAM: the one line that reads it. */
export function issueDesk(s: Summary): string | undefined { return s.desk || undefined }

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

/** The four drawers are desks with issues of their own (`panes.deskOf` answers their ids; the daemon records them as the desk of a pane in one). */
export const DRAWER_DESKS: readonly string[] = ['drawer', 'drawer-2', 'drawer-3', 'drawer-4']

/**
 * Whether a board born at a place is born "in a desk": the desk of the pane the `+` was opened beside when there is one (a desk
 * pad answers its desk, the global pad none; `place.deskId` does not know the pads), else the place's own desk id. It counts only
 * if it is a desk with issues (a queue desk or a drawer; the system desks, like the Browser's, are not).
 */
export function bornInDesk(place: { reference?: string | undefined; deskId?: string | undefined }, deskOf: (paneId: string) => string | undefined, desks: readonly string[]): boolean {
  const id = place.reference ? deskOf(place.reference) : place.deskId
  return id !== undefined && (desks.includes(id) || DRAWER_DESKS.includes(id))
}

/** The condition follows the place (its answer changes when the place's desk does): only then the screen must listen to desks. */
export const followsPlace = (f: Filter, pinned: string | undefined): boolean => pinned === undefined && (f.desk?.includes(HERE) ?? false)
