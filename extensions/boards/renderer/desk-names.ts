// The desks an issue can be in, as the screen names and offers them: the queue desks and the four drawers.
import { DRAWER_DESKS } from '../desk-rules.ts'

interface NamedDesk { id: string; name: string }

/** The queue desks, then the four drawers, each with the name in force (`ui.desks.list` and `ui.desks.drawers`). */
export function desksAndDrawers(desks: { list(): readonly NamedDesk[]; drawers(): readonly NamedDesk[] }): NamedDesk[] {
  return [...desks.list(), ...desks.drawers()].map((d) => ({ id: d.id, name: d.name }))
}

/** The groups by desk with the drawers after the desks, in the drawers' own order; "sem mesa" (key '') stays last. */
export function drawersLast<G extends { key: string }>(groups: readonly G[]): G[] {
  const rank = (key: string): number => (key === '' ? DRAWER_DESKS.length + 1 : DRAWER_DESKS.indexOf(key) + 1)
  return [...groups].sort((a, b) => rank(a.key) - rank(b.key))
}
