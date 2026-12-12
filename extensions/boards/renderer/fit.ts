// How a kanban is read across. Where all the columns do not fit, one or two stay open and the others stand as rails: still there,
// in their place, with their count and one stroke for each issue. Nothing ever runs past the edge. Pure: the width comes from the
// ResizeObserver's entry (never read from the DOM) and the answer is which stages stay open.
import type { Stage } from '../filter-rules.ts'

/** The width a column needs to be read, and the width of a rail (narrower still in a very narrow tab). */
export const ROOM = 200
export const RAIL = 38
export const RAIL_THIN = 26
export const THIN_BELOW = 230
/** Which column opens first when the others tie: the one at work, then what waits for the person, then what is planned, then what is over. */
export const PRIORITY: readonly Stage[] = ['doing', 'presenting', 'planning', 'closed']

export const railWidth = (width: number): number => (width < THIN_BELOW ? RAIL_THIN : RAIL)

/** The stages in the order they take the room: the ones the person opened (last first), then the ones with issues, then by priority. */
export function readingOrder(stages: readonly Stage[], count: (s: Stage) => number, chosen: readonly Stage[]): Stage[] {
  const picked = chosen.filter((s) => stages.includes(s))
  const rest = stages.filter((s) => !picked.includes(s))
  rest.sort((a, b) => (count(b) > 0 ? 1 : 0) - (count(a) > 0 ? 1 : 0) || PRIORITY.indexOf(a) - PRIORITY.indexOf(b))
  return [...picked, ...rest]
}

/** How many columns stay open in `width`: all that fit with the others as rails, and at least one. */
export function openCount(width: number, columns: number): number {
  if (columns <= 1) return columns
  const rail = railWidth(width)
  let k = columns
  while (k > 1 && k * ROOM + (columns - k) * rail > width) k--
  return k
}

/** The stages that stay open: the first `openCount` of the order. Width 0 (not laid out): all stay open. */
export function openStages(width: number, order: readonly Stage[]): Set<Stage> {
  if (width <= 0) return new Set(order)
  return new Set(order.slice(0, openCount(width, order.length)))
}

/** The person opened a rail: that stage goes first, and the ones opened before follow it (the last two stay at hand). */
export function choose(chosen: readonly Stage[], stage: Stage): Stage[] {
  return [stage, ...chosen.filter((s) => s !== stage)].slice(0, 3)
}
