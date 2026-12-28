// The limit of a pane: the isolated being whose reach it never goes beyond. It is the being the pane comes from (beings/origin.ts),
// whoever it was given to since; else whoever may command it, and what those are limited by, up the owners. Two may: the pane's
// own live owner, and the live owner of the desk it is in. The desk's counts also for a pane given to another: it sees that pane's
// screen and may give it to itself or take it back at any time (extensions/for-agents, `mayGive`). Where the hand is does not count.
//
// It is asked at each call. `Limits` also keeps the last answer for each agent's pane, only to tell what changed.
import { isBeingId } from '../beings/id.ts'

/** `by`, `owner`: whose ownership limits it, the nearest one. Absent: it comes from the being. */
export interface Limit { being: string; by?: 'pane' | 'desk'; owner?: string }

export interface LimitFacts {
  /** The being the pane comes from. */
  originOf(paneId: string): string | undefined
  paneOwnerOf(paneId: string): string | undefined
  /** The live owner of the desk the pane is in. */
  deskOwnerOf(paneId: string): string | undefined
  registered(beingId: string): boolean
  isolated(beingId: string): boolean
  /** Whether any being is registered: with none, no owner is asked about. */
  any(): boolean
}

/** How many owners up a pane is asked about. */
const OWNERS_UP = 8
/** Whose sight a pane has when its owners go further up than that: no being's (no id has this shape), so it reaches nothing. */
const NOBODY = 'being-'

export class Limits {
  private readonly facts: LimitFacts
  /** Every agent's pane known, with its limit as last told. */
  private readonly told = new Map<string, Limit | undefined>()

  constructor(facts: LimitFacts) { this.facts = facts }

  of(paneId: string): Limit | undefined { return this.up(paneId, 0, new Set()) }

  /** `passed`: the panes already asked about, so a loop ends and none is asked twice. */
  private up(paneId: string, depth: number, passed: Set<string>): Limit | undefined {
    const { facts } = this
    if (depth > OWNERS_UP) return { being: NOBODY }
    passed.add(paneId)
    const origin = facts.originOf(paneId)
    if (origin !== undefined && facts.isolated(origin)) return { being: origin }
    if (!facts.any()) return undefined
    for (const by of ['pane', 'desk'] as const) {
      const owner = by === 'pane' ? facts.paneOwnerOf(paneId) : facts.deskOwnerOf(paneId)
      if (owner === undefined || passed.has(owner)) continue
      // What was given to a being that was removed is the person's again.
      const being = !isBeingId(owner) ? this.up(owner, depth + 1, passed)?.being : facts.registered(owner) && facts.isolated(owner) ? owner : undefined
      if (being !== undefined) return { being, by, owner }
    }
    return undefined
  }

  /** A pane seen for the first time: how it is now is no change. */
  meet(paneId: string): void { if (!this.told.has(paneId)) this.told.set(paneId, this.of(paneId)) }

  forget(paneId: string): void { this.told.delete(paneId) }

  /** The panes whose limit is not the one last told; from here on it is. */
  changes(): { paneId: string; was: Limit | undefined; now: Limit | undefined }[] {
    const out: { paneId: string; was: Limit | undefined; now: Limit | undefined }[] = []
    for (const [paneId, was] of this.told) {
      const now = this.of(paneId)
      if (was?.being === now?.being && was?.by === now?.by && was?.owner === now?.owner) continue
      this.told.set(paneId, now)
      out.push({ paneId, was, now })
    }
    return out
  }
}
