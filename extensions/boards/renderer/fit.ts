// How a kanban is read across. Where all the columns do not fit, the board's own choice says how they give way (the same three
// as the pane groups', app/renderer/group-view-rules.ts): a sanfona horizontal (the default: one or two columns open, the others
// as 24 px rails: still there, in their place, with their count, their name standing up and what waits for the person), a sanfona
// vertical (one open column between thin bars) or guias (one column behind a strip of tabs). Nothing ever runs past the edge.
// Pure: the width comes from the ResizeObserver's entry (never read from the DOM) and the answer is which stages stay open.
import { ACCORDION_BAR, GROUP_VIEW_CHOICES, type GroupView } from '../../../app/renderer/group-view-rules.ts'
import type { Stage } from '../filter-rules.ts'

/** The width a column needs to be read, and the width of a rail: the thickness of a closed bar of the pane groups. */
export const ROOM = 200
export const RAIL = ACCORDION_BAR

/** How a narrow kanban shows its columns: the pane groups' own type. */
export type KnMode = GroupView
/** The heading of the choice in the board's menu (the choices themselves are the panes': same names, same icons). */
export const KN_LABEL = 'Mostrar colunas como'
export const KN_CHOICES = GROUP_VIEW_CHOICES
/** The icon of each choice, as the panes' menu draws them (app-commands.ts, tab-strip.ts). */
export const knIcon = (view: KnMode): 'tabs' | 'rows' | 'columns' => (view === 'tabs' ? 'tabs' : view === 'vertical' ? 'rows' : 'columns')
/** The mode a record keeps: tabs or vertical; anything else (an old record, no field) is the horizontal one. */
export const knOf = (kn: unknown): KnMode => (kn === 'tabs' || kn === 'vertical' ? kn : 'horizontal')
/** Whether the width cannot hold every column open: only then a mode applies. */
export const isNarrow = (width: number, columns: number): boolean => width > 0 && columns > 1 && openCount(width, columns) < columns
/** The mode in force: the board's own where it is narrow, the plain open columns where it is not. */
export const knNow = (width: number, columns: number, kn: unknown): KnMode => (isNarrow(width, columns) ? knOf(kn) : 'horizontal')

/** Which column opens first when the others tie: the one at work, then what is impeded, then what waits for the person, then what is planned, then what is over. */
export const PRIORITY: readonly Stage[] = ['doing', 'impeded', 'presenting', 'planning', 'closed']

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
  let k = columns
  while (k > 1 && k * ROOM + (columns - k) * RAIL > width) k--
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
