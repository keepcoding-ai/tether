// The group of every menu row of the boards extension, in one table: the code that builds the rows asks it (never writes a
// `group` or a separator by hand), and test/unit/ext.boards-menu-groups.test.ts fails when a row id is not here, when an id of the
// menus as they were is gone, and when one block of a menu has more than MAX_LOOSE loose rows. A new action goes into its group
// here; the menu does not become a pile again. Pure: no DOM, the unit tests load it.
//
// What a group name means:
//  - 'identity' (the board's own name and place), 'folder', 'new', 'agent', 'sleep', 'settings': the core's groups of a pane's
//    menu (app/renderer/tab-menu-groups.ts TabMenuGroup); the row declares it as its `group`. 'identity' is no `group`: the row is
//    the core's identity row (`sameAs`) or a state row right under them. 'last' stays last (danger).
//  - any other name is a block of a plain menu (the row of a list, "Só as issues…"): a separator where the block changes.
import type { ContextMenuRow } from '../../../app/renderer/ext-api.ts'
import type { TabMenuGroup } from '../../../app/renderer/tab-menu-groups.ts'

/** The most loose rows (items with no group around them) a block of a menu may have before it must be split. */
export const MAX_LOOSE = 6

const TAB_GROUPS: ReadonlySet<string> = new Set<TabMenuGroup>(['agent', 'new', 'sleep', 'folder', 'settings'])

/** Rows whose id is fixed, and the group each belongs to. */
export const ROW_GROUPS: Readonly<Record<string, string>> = {
  // The board's ⋯ and the tab's right click (menuRows)
  'boards.rename': 'identity',
  'boards.move': 'identity',
  'boards.look': 'identity',
  'boards.kn': 'identity',
  'boards.hand': 'new',
  'boards.copy-link': 'folder',
  'boards.remove': 'last',
  // A row of the list (openRowMenu)
  'boards.answer': 'answer',
  'boards.keep-sort': 'order',
  'boards.back-own': 'order',
  'boards.put-first': 'order',
  'boards.put-last': 'order',
  'boards.choose': 'order',
  'boards.tags': 'set',
  'boards.desk': 'set',
  'boards.owner': 'set',
  'boards.suspend': 'suspend',
  // A card's menu with the issues' acts off (card-acts.ts); with them on, the rows are the issue's own
  'boards.card-open': 'action',
  'boards.card-copy': 'action',
  // The menu of an owner's piece (agent-piece.ts); the identity rows between them are the core's
  'boards.agent-go': 'action',
  'boards.agent-peek': 'action',
  'boards.agent-copy': 'action',
  // "Só as issues…": who and what, where, when
  'boards.add.me': 'who',
  'boards.add.agent': 'who',
  'boards.add.tags': 'who',
  'boards.add.dir': 'where',
  'boards.add.desk': 'where',
  'boards.add.date': 'when',
  'boards.add.mom': 'when',
  'boards.add.text': 'when',
  // The others
  'boards.as-list': 'action',
}

/**
 * Rows made from data (an issue, an agent, a tag, a folder, a desk, a stage): one id per thing, a prefix and its group. Each is
 * a menu that is one list under a heading or a short choice; the guard counts what these menus really draw.
 */
export const ROW_FAMILIES: readonly (readonly [prefix: string, group: string])[] = [
  ['boards.kn-', 'identity'],
  ['boards.group.', 'choice'],
  ['boards.open.', 'list'],
  ['boards.hand.', 'list'],
  ['boards.line.', 'list'],
  ['boards.me.', 'choice'], ['boards.agent.', 'list'], ['boards.tags.', 'list'], ['boards.tag.', 'list'], ['boards.dir.', 'list'],
  ['boards.desk.', 'list'], ['boards.pin.', 'choice'], ['boards.mom.', 'choice'], ['boards.date.', 'choice'], ['boards.text.', 'choice'],
  ['boards.drop.', 'action'],
]

/** The group of a row id, or undefined when the table does not know it. */
export function groupOf(id: string): string | undefined {
  const exact = ROW_GROUPS[id]
  if (exact !== undefined) return exact
  return ROW_FAMILIES.find(([prefix]) => id.startsWith(prefix))?.[1]
}

/** The core's group a row of the board's menu asks for (its `group`), none for the rows that stay with the identity or last. */
export function tabGroupOf(id: string): TabMenuGroup | undefined {
  const g = groupOf(id)
  return g !== undefined && TAB_GROUPS.has(g) ? (g as TabMenuGroup) : undefined
}

/** `row` with its `group` from the table, when it is one of the core's groups (a separator or a heading stays as it is). */
export function grouped<R extends ContextMenuRow>(row: R): R {
  const r: ContextMenuRow = row
  if (r === 'sep' || 'heading' in r) return row
  const group = r.id === undefined ? undefined : tabGroupOf(r.id)
  return group ? ({ ...r, group } as R) : row
}

/** The rows with a separator wherever the group of the table changes from one item to the next (the ones already there stay). */
export function inBlocks(rows: readonly ContextMenuRow[]): ContextMenuRow[] {
  const out: ContextMenuRow[] = []
  let was: string | undefined
  for (const r of rows) {
    if (r === 'sep' || 'heading' in r) { out.push(r); was = undefined; continue }
    const now = r.id === undefined ? undefined : groupOf(r.id)
    if (was !== undefined && now !== undefined && now !== was && out[out.length - 1] !== 'sep') out.push('sep')
    out.push(r)
    if (now !== undefined) was = now
  }
  return out
}

/** The most items between two separators or headings (a submenu counts as one): what the guard keeps at MAX_LOOSE or less. */
export function widestBlock(rows: readonly ContextMenuRow[]): number {
  let widest = 0
  let n = 0
  for (const r of rows) {
    if (r === 'sep' || 'heading' in r) { n = 0; continue }
    n++
    if (n > widest) widest = n
  }
  return widest
}
