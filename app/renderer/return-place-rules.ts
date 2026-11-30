// Where a place's toggle (the Regency, the Workbench, the browser) goes back to, as pure rules (no DOM, unit-tested):
// the places the person was in, latest first and one per desk, and how a remembered place is found again when its pane
// or desk is gone or asleep. Nothing here ever answers an asleep desk: entering one wakes it.
import type { PillTarget } from './system-pill-rules.ts'

export interface Place {
  desk: string
  /** The pane with the focus: the desk's, a pad's or the drawer's. */
  pane?: string
  /** The desk's own active pane; it differs from `pane` when a pad or the drawer has the focus. */
  deskPane?: string
  drawer?: true
  /** The desk's position in the queue when noted; -1 for a system desk. */
  index: number
}

/** Going to this desk with this pane in front would show a target: the pane is one, or the desk's owner makes one on entering. */
function pinnedFront(desk: string, pane: string | undefined, targets: readonly PillTarget[]): boolean {
  return pane === undefined
    ? targets.some(t => t.kind === 'desk' && t.id === desk && t.pane !== undefined)
    : targets.some(t => t.pane === pane)
}

export class ReturnPlaces {
  private places: Place[] = []
  /** Where a target's slow opening left the person meanwhile: not a place while nothing moves. */
  private passing: string | undefined

  /** Notes where the person is, unless a target is in front there. `limit`: how many desks there are. */
  note(now: Place, targets: readonly PillTarget[], limit: number): void {
    if (this.passing !== undefined) {
      if (this.passing === keyOf(now)) return
      this.passing = undefined
    }
    let place = now
    if (now.drawer && now.pane === undefined) { // an empty drawer is never reopened: only the desk counts
      place = { desk: now.desk, index: now.index, ...(now.deskPane !== undefined ? { pane: now.deskPane, deskPane: now.deskPane } : {}) }
    }
    if (place.pane !== undefined && pinnedFront(place.desk, place.pane, targets)) return
    if (!place.drawer && pinnedFront(place.desk, place.deskPane, targets)) return
    // One more than the desks: the place of a desk just closed still says which desk is the nearest.
    this.places = [place, ...this.places.filter(p => p.desk !== place.desk)].slice(0, limit + 1)
  }

  /** The target is still opening: what shows until something moves is not a place. */
  hold(now: Place): void { this.passing = keyOf(now) }

  /** The person closed the drawer over this desk: going back does not reopen it. */
  forgetDrawer(desk: string): void { this.places = this.places.filter(p => p.desk !== desk || !p.drawer) }

  /** The place to go back to from a target. A desk without a main pane is left for another desk. */
  latest(target: PillTarget): Place | undefined {
    return target.pane !== undefined ? this.places[0] : this.places.find(p => p.desk !== target.id)
  }
}

function keyOf(p: Place): string { return JSON.stringify([p.desk, p.pane ?? null, p.deskPane ?? null, p.drawer === true]) }

/** What is there now. */
export interface PlaceWorld {
  queue: readonly { id: string; asleep?: boolean | undefined }[]
  system: readonly string[]
  /** The queue desk the person was on last (DeskSet.returnDeskId). */
  returnDesk: string
  /** The panes in the desk's frames. */
  panes(desk: string): readonly string[]
  active(desk: string): string | undefined
  inDrawer(pane: string): boolean
  /** A pad can show the pane over this desk, with `deskPane` as its active pane. */
  inPad(pane: string, desk: string, deskPane: string | undefined): boolean
}

export interface Destination {
  desk: string
  /** The desk's pane to make active. */
  deskPane?: string
  /** The pane that takes the focus. */
  pane?: string
  in: 'desk' | 'pad' | 'drawer'
}

/** Where leaving `target` goes; undefined: stay put. */
export function resolveReturn(place: Place | undefined, target: PillTarget, targets: readonly PillTarget[], world: PlaceWorld): Destination | undefined {
  const usable = (desk: string): boolean => {
    if (target.pane === undefined && desk === target.id) return false
    return world.system.includes(desk) || world.queue.some(d => d.id === desk && !d.asleep)
  }
  const onDesk = (desk: string, pane: string | undefined): Destination => ({ desk, in: 'desk', ...(pane !== undefined ? { pane, deskPane: pane } : {}) })
  /** The desk with the wanted pane, else with its active one, as long as no target ends up in front. */
  const fit = (desk: string, want: string | undefined): Destination | undefined => {
    if (want !== undefined && world.panes(desk).includes(want) && !pinnedFront(desk, want, targets)) return onDesk(desk, want)
    const active = world.active(desk)
    return pinnedFront(desk, active, targets) ? undefined : onDesk(desk, active)
  }

  if (place && usable(place.desk)) {
    const { desk, pane } = place
    if (place.drawer && pane !== undefined && world.inDrawer(pane)) {
      // The drawer is what shows; behind it, the desk's pane goes back too when it is still there.
      const under = place.deskPane !== undefined && world.panes(desk).includes(place.deskPane) ? { deskPane: place.deskPane } : {}
      return { desk, in: 'drawer', pane, ...under }
    }
    const inPad = !place.drawer && pane !== undefined && pane !== place.deskPane
    const base = fit(desk, place.drawer || inPad ? place.deskPane : pane)
    if (base && inPad && world.inPad(pane, desk, base.deskPane)) return { ...base, in: 'pad', pane }
    if (base) return base
  }

  const at = place && place.index >= 0 ? place.index : Math.max(0, world.queue.findIndex(d => d.id === world.returnDesk))
  const near = world.queue.map((d, i) => ({ id: d.id, away: Math.abs(i - at), i })).sort((a, b) => a.away - b.away || a.i - b.i)
  for (const { id } of near) {
    if (!usable(id)) continue
    const found = fit(id, undefined)
    if (found) return found
    const other = world.panes(id).find(p => !pinnedFront(id, p, targets))
    if (other !== undefined) return onDesk(id, other)
  }
  return undefined
}
