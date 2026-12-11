// Where a place's toggle (the drawer's ⚡, the Browser, the Regency, the Workbench) goes back to, as pure rules (no DOM,
// unit-tested): the places the person was in, latest first and one per desk, and how a remembered place is found again when
// its pane or desk is gone or asleep. Nothing here ever answers an asleep desk: entering one wakes it.
//
// A desk that is itself a target with no main pane (the drawer, the Browser) is never a place: it is where a toggle took the
// person, so going from one to the other and toggling back lands on the desk she came from, not on the other target.
import type { PillTarget } from './system-pill-rules.ts'

export interface Place {
  desk: string
  /** The pane with the focus: the desk's or a pad's. */
  pane?: string
  /** The desk's own active pane; it differs from `pane` when a pad has the focus. */
  deskPane?: string
  /** The desk's position in the queue when noted; -1 for a system desk. */
  index: number
}

/** Going to this desk with this pane in front would show a target: the pane is one, or the desk's owner makes one on entering. */
function pinnedFront(desk: string, pane: string | undefined, targets: readonly PillTarget[]): boolean {
  return pane === undefined
    ? targets.some(t => t.kind === 'desk' && t.id === desk && t.pane !== undefined)
    : targets.some(t => t.pane === pane)
}

/** The desk is a target with no main pane (the drawer, the Browser): being there is never a place to go back to. */
export function isDeskTarget(desk: string, targets: readonly PillTarget[]): boolean {
  return targets.some(t => t.kind === 'desk' && t.id === desk && t.pane === undefined)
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
    const place = now
    if (isDeskTarget(place.desk, targets)) return
    if (place.pane !== undefined && pinnedFront(place.desk, place.pane, targets)) return
    if (pinnedFront(place.desk, place.deskPane, targets)) return
    // One more than the desks: the place of a desk just closed still says which desk is the nearest.
    this.places = [place, ...this.places.filter(p => p.desk !== place.desk)].slice(0, limit + 1)
  }

  /** The target is still opening: what shows until something moves is not a place. */
  hold(now: Place): void { this.passing = keyOf(now) }

  /** The place to go back to from a target. A desk without a main pane is left for another desk. */
  latest(target: PillTarget): Place | undefined {
    return target.pane !== undefined ? this.places[0] : this.places.find(p => p.desk !== target.id)
  }
}

function keyOf(p: Place): string { return JSON.stringify([p.desk, p.pane ?? null, p.deskPane ?? null]) }

/** What is there now. */
export interface PlaceWorld {
  queue: readonly { id: string; asleep?: boolean | undefined }[]
  system: readonly string[]
  /** The queue desk the person was on last (DeskSet.returnDeskId). */
  returnDesk: string
  /** The panes in the desk's frames. */
  panes(desk: string): readonly string[]
  active(desk: string): string | undefined
  /** A pad can show the pane over this desk, with `deskPane` as its active pane. */
  inPad(pane: string, desk: string, deskPane: string | undefined): boolean
}

export interface Destination {
  desk: string
  /** The desk's pane to make active. */
  deskPane?: string
  /** The pane that takes the focus. */
  pane?: string
  in: 'desk' | 'pad'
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
    const inPad = pane !== undefined && pane !== place.deskPane
    const base = fit(desk, inPad ? place.deskPane : pane)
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

export type ToggleStep = { act: 'go' } | { act: 'back'; to: Destination } | { act: 'stay' }

/**
 * One press of a target's toggle (the ⚡ and Ctrl+`, a desk's pill, a toggle command): where the person is now is noted
 * first (`now`; absent while the layout is not restored), then the target comes forward unless it is already in front, in
 * which case the person goes back to the latest place that is not it (`stay`: there is none).
 */
export function toggleStep(places: ReturnPlaces, target: PillTarget, targets: readonly PillTarget[], at: { now?: Place; limit: number; inFront: boolean; world: PlaceWorld }): ToggleStep {
  if (at.now) places.note(at.now, targets, at.limit)
  if (!at.inFront) return { act: 'go' }
  const to = resolveReturn(places.latest(target), target, targets, at.world)
  return to ? { act: 'back', to } : { act: 'stay' }
}
