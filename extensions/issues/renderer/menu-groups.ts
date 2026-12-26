// The group of every menu row of the issues extension, in one table: the code that builds the rows asks it (never writes a `group` or
// a separator by hand), and test/unit/ext.issues-menu-groups.test.ts fails when a row id is not here, when an id of the menus as they
// were is gone, and when one block of a menu has more than MAX_LOOSE loose rows. A new action goes into its group here; the menu does
// not become a pile again. Pure: no DOM, the unit tests load it.
//
// What a group name means (the issue's ⋯, its right click and the issue's row in the pad):
//  - 'identity': the issue's own name and place (Renomear…, Mover…: the core's rows, `sameAs`); 'talk': to discuss it; 'set': what
//    the person sets on it (Etiquetas da issue…, the description, the flip, and the submenus Pessoas ›, Canal ›, Mesa ›, Workflow ›);
//    'last' stays last (danger: the close).
//  - 'new', 'sleep', 'folder': the core's groups of a pane's menu (app/renderer/tab-menu-groups.ts TabMenuGroup); the row declares
//    it as its `group`, and the core gathers them in "Novo ›", "Dormir ›" and "Pasta e link ›".
//  - 'people', 'channel', 'desk', 'workflow': the rows inside the submenu of that name (the submenu row itself is 'set').
//  - any other name is a block of a plain menu (an item, the pad, a workflow's tab): a separator where the block changes.
import type { ContextMenuRow, ContextMenuItem } from '../../../app/renderer/ext-api.ts'
import { groupedPaneMenu, type PaneMenuOps, type TabMenuGroup } from '../../../app/renderer/tab-menu-groups.ts'
import { groupId } from '../../../app/shared/actions/types.ts'
import type { Summary } from '../schema.ts'
import { ownerAway, toAway } from '../away-rules.ts'
import { nameOf } from './view-rules.ts'

/** The most loose rows (items with no group around them) a block of a menu may have before it must be split. */
export const MAX_LOOSE = 6

const TAB_GROUPS: ReadonlySet<string> = new Set<TabMenuGroup>(['agent', 'new', 'sleep', 'folder', 'settings'])

/** Rows whose id is fixed, and the group each belongs to. */
export const ROW_GROUPS: Readonly<Record<string, string>> = {
  // The card's menu on a board (renderer/issue-acts-feed.ts): the two rows it adds over the issue's own
  'issues.card-open': 'card',
  'issues.card-peek': 'card',
  // The issue's ⋯, the tab's right click and the issue's row in the pad
  'issues.rename': 'identity',
  'issues.move': 'identity',
  'issues.discuss': 'talk',
  'issues.discuss-other': 'talk',
  'issues.tags': 'set',
  'issues.reopen': 'set',
  'issues.description': 'set',
  'issues.flip': 'set',
  'issues.people': 'set',
  'issues.channel': 'set',
  'issues.desk': 'set',
  'issues.workflow': 'set',
  'issues.owner': 'people',
  'issues.to': 'people',
  'issues.channel-link': 'channel',
  'issues.channel-create': 'channel',
  'issues.channel-swap': 'channel',
  'issues.channel-unlink': 'channel',
  'issues.desk-move': 'desk',
  'issues.desk-out': 'desk',
  'issues.wf-write': 'workflow',
  'issues.wf-apply': 'workflow',
  // "Voltar a planejar": it changes the issue's moment, so it stands alone
  'issues.replan': 'replan',
  // "Mudar o prazo", in "O que impede"
  'issues.due-hour': 'due',
  'issues.due-evening': 'due',
  'issues.due-tomorrow': 'due',
  'issues.due-monday': 'due',
  'issues.due-pick': 'due',
  'issues.mine': 'new',
  'issues.attach': 'new',
  'issues.suspend': 'sleep',
  'issues.hibernate': 'sleep',
  'issues.resume': 'sleep',
  'issues.folder': 'folder',
  'issues.copy-link': 'folder',
  'issues.activity': 'folder',
  'issues.close': 'last',
  // The channel's own menu (its ▾ and right click in the properties)
  'issues.channel-go': 'channel-menu',
  'issues.channel-beside': 'channel-menu',
  // An item's menu (its row's ⋯ and right click): the act, then to discuss, then its block, then its link
  'issues.resolve': 'item-act',
  'issues.approve': 'item-act',
  'issues.return': 'item-act',
  'issues.mark': 'item-act',
  'issues.edit': 'item-act',
  'issues.remove': 'item-act',
  'issues.vision-edit': 'item-act',
  'issues.block-write': 'item-block',
  'issues.block-toggle': 'item-block',
  'issues.block-edit': 'item-block',
  'issues.attach-peek': 'item-file',
  'issues.attach-open': 'item-file',
  'issues.attach-view': 'item-file',
  'issues.attach-external': 'item-file',
  'issues.attach-folder': 'item-file',
  'issues.attach-out': 'item-file',
  'issues.discuss-none': 'list',
  'issues.discuss-more': 'list',
  'issues.discuss-agents': 'list',
  'issues.talk-create': 'list',
  'issues.talk-more': 'list',
  // The pad's row and its lists
  'issues.pad-answer': 'pad-row',
  'issues.pad-reopen': 'pad-row',
  'issues.pad-open-tab': 'pad-row',
  'issues.pad-tab': 'pad-row',
  'issues.pad-new': 'pad',
  'issues.pad-wf-new': 'pad',
  'issues.pad-fold-all': 'pad-fold',
  'issues.pad-travel': 'pad',
  'issues.pad-wf-rename': 'pad-wf',
  'issues.pad-wf-duplicate': 'pad-wf',
  'issues.pad-wf-remove': 'pad-wf',
  'issues.wf-row-apply': 'pad-wf',
  'issues.batch-desk-none': 'pad',
  'issues.list': 'pad',
  // The workflow section's ⋯ and a workflow's tab
  'issues.wf-edit': 'section',
  'issues.wf-apply-shared': 'section',
  'issues.wf-save': 'section',
  // A workflow's tab: Editar, Aplicar numa issue, Discutir | Pasta e link › (Copiar link and the core's link of the pane) | Apagar, Fechar
  'issues.swf-edit': 'swf-act',
  'issues.swf-apply': 'swf-act',
  'issues.swf-discuss': 'swf-act',
  'issues.swf-copy': 'folder',
  'issues.swf-remove': 'last',
  // While the editor is open (a workflow's, or the new one of the list) and the list's own row
  'issues.swf-save': 'swf-editing',
  'issues.swf-cancel': 'swf-editing',
  'issues.swf-new': 'swf-list',
}

/** Rows made from data (a channel, an agent, a desk, an order): one id per thing, a prefix and its group. */
export const ROW_FAMILIES: readonly (readonly [prefix: string, group: string])[] = [
  ['issues.channel-tie:', 'list'],
  ['issues.discuss-in:', 'list'],
  ['issues.discuss-agent:', 'list'],
  ['issues.talk-in:', 'list'],
  ['issues.batch-desk-', 'pad'],
  ['issues.desk-to-', 'desk'],
  ['issues.pad-by-', 'pad'],
  ['issues.pad-order-', 'pad'],
  ['issues.pad-filter-', 'pad-filter'],
]

/** The group of a row id, or undefined when the table does not know it. */
export function groupOf(id: string): string | undefined {
  const exact = ROW_GROUPS[id]
  if (exact !== undefined) return exact
  return ROW_FAMILIES.find(([prefix]) => id.startsWith(prefix))?.[1]
}

/** The core's group a row of the issue's menu asks for (its `group`), none for the rows that stay with the identity or last. */
export function tabGroupOf(id: string): TabMenuGroup | undefined {
  const g = groupOf(id)
  return g !== undefined && TAB_GROUPS.has(g) ? (g as TabMenuGroup) : undefined
}

const isItem = (r: ContextMenuRow): r is ContextMenuItem => r !== 'sep' && !('heading' in r)

/** `row` with its `group` from the table, when it is one of the core's groups (a separator or a heading stays as it is). */
export function grouped<R extends ContextMenuRow>(row: R): R {
  const r: ContextMenuRow = row
  if (!isItem(r)) return row
  const group = r.id === undefined ? undefined : tabGroupOf(r.id)
  return group ? ({ ...r, group } as R) : row
}

/**
 * The rows with a separator wherever the group of the table changes from one item to the next (the ones already there stay). The
 * core keeps these separators between the type's rows of no group (`PaneType.keepsMenuSeparators`) and tidies them; the ones that
 * fall between rows of a core group end inside its submenu, where the leading one is dropped.
 */
export function inBlocks<R extends ContextMenuRow>(rows: readonly R[]): R[] {
  // A submenu of "set" with a single row stands in the line with its inner group: it is still the block of "set".
  const blockOf = (g: string | undefined): string | undefined => (g === 'people' || g === 'channel' || g === 'desk' || g === 'workflow' ? 'set' : g)
  const out: R[] = []
  let was: string | undefined
  for (const r of rows) {
    if (!isItem(r)) { out.push(r); was = undefined; continue }
    const now = r.id === undefined ? undefined : blockOf(groupOf(r.id))
    if (was !== undefined && now !== undefined && now !== was && out[out.length - 1] !== 'sep') out.push('sep' as R)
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
    if (!isItem(r)) { n = 0; continue }
    n++
    if (n > widest) widest = n
  }
  return widest
}

/** The line over the issue's menu: who runs it and for whom, in the names its properties show; "no owner" said plainly. */
export function headingOf(s: Pick<Summary, 'owner' | 'ownerName' | 'to' | 'toName' | 'away'>): string {
  const to = s.to === undefined || s.to === '' ? undefined : toAway(s) ?? nameOf(s.to, s.toName)
  if (s.owner === undefined || s.owner === '') return to === undefined ? 'Sem dono ainda' : `Sem dono · para ${to}`
  const owner = ownerAway(s) ?? nameOf(s.owner, s.ownerName)
  return to === undefined ? `Dono: ${owner}` : `Dono: ${owner} · para ${to}`
}

// ---- a menu with no tab around it (the issue's row in the pad) ---------------------------------

/** What the groups need to know of the issue's rows when no tab menu gathers them: the same blocks the core's would make. */
const OPS: PaneMenuOps<ContextMenuRow> = {
  sep: 'sep',
  isSep: (e) => e === 'sep',
  isHeading: (e) => e !== 'sep' && 'heading' in e,
  isSubmenu: (e) => isItem(e) && !!e.children,
  groupOf: (e) => (isItem(e) ? e.group : undefined),
  submenu: (label, icon, children) => ({ id: groupId(label), icon, label, run: () => {}, children: children as ContextMenuItem['children'] }),
  identityOf: (e) => (isItem(e) ? (e.sameAs === 'pane.rename' ? 'rename' : e.sameAs === 'pane.move' ? 'move' : undefined) : undefined),
  isLink: () => false,
  isLast: (e) => isItem(e) && e.danger === true,
}

/**
 * The issue's rows as the core gathers them in a tab's menu, for a menu with no tab (the pad's row, the held pane's bar): the same
 * order, the same submenus ("Novo ›", "Dormir ›", "Pasta e link ›" from the rows' `group`), the separators the issue wrote kept. No
 * core rows: there is no pane to peek at, move or close.
 */
export function gathered<R extends ContextMenuRow>(rows: readonly R[]): R[] {
  return groupedPaneMenu<ContextMenuRow>({ top: [], rows, providers: [], keepSeparators: true }, OPS) as R[]
}
