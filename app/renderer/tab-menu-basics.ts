// The floor of every tab's menu (pure): whatever a pane type draws (or nothing, when it has no menu), the menu ends with
// "Copiar link do painel" and a close. Rows are told apart by id; a type's own close (any id in CLOSE_IDS) counts as the close,
// and so does an extension's row that declares it stands for one (`sameAs`, ext-api.ts ContextMenuItem).
import { hasDerivedId } from './menu-row-ids.ts'

export interface BasicItem {
  id?: string
  label: string
  /** The core action an extension's row is its own form of ('pane.copy-link'): it matches that id too. */
  sameAs?: string
}

export const LINK_LABEL = 'Copiar link do painel'
export const CLOSE_LABEL = 'Fechar'
/** The ids of the floor's rows: the link (the command's id), the tab's close, and the peek every tab menu has. */
export const LINK_ID = 'pane.copy-link'
export const TAB_CLOSE_ID = 'tab.close'
export const PEEK_ID = 'tab.peek'
/** The rows that close the pane: the tab's "Fechar"/"Fechar guia" and the slot's "Fechar painel…". */
export const CLOSE_IDS: readonly string[] = [TAB_CLOSE_ID, 'pane.close']

/** Whether an entry closes the pane by its wording ("Fechar", "Fechar painel…", "Fechar guia"…). */
export function isCloseLabel(label: string): boolean {
  return /^Fechar\b/.test(label)
}

/**
 * Whether `item` is one of the actions `ids`: by its id, or by the core action it declares it stands for (`sameAs`). A row
 * with an id of its own matches by id only, never by its wording.
 */
export function isActionRow(item: BasicItem, ids: string | readonly string[], label: string | ((label: string) => boolean)): boolean {
  const wanted = typeof ids === 'string' ? [ids] : ids
  if (item.id !== undefined && wanted.includes(item.id)) return true
  if (item.sameAs !== undefined && wanted.includes(item.sameAs)) return true
  // Fallback for extension rows without an explicit id; goes away when every extension declares ids.
  if (item.id === undefined || hasDerivedId(item)) return typeof label === 'string' ? item.label === label : label(item.label)
  return false
}

/** Whether an entry closes the pane (see CLOSE_IDS). */
export function isCloseRow(item: BasicItem): boolean {
  return isActionRow(item, CLOSE_IDS, isCloseLabel)
}

/** Whether an entry copies the pane's link. */
export function isLinkRow(item: BasicItem): boolean {
  return isActionRow(item, LINK_ID, LINK_LABEL)
}

/** The entry as an item, or undefined for a separator or a heading. */
function itemOf<E>(e: E): BasicItem | undefined {
  return !!e && typeof e === 'object' && 'label' in e ? { ...(e as BasicItem), label: String((e as BasicItem).label) } : undefined
}

/**
 * Adds a row of the "see / open" group so that the close stays the menu's last act: the row goes at the end of the group
 * that precedes the first close (before its separator); a menu with no close of its own gets the row in a group of its own
 * at the end (the floor is appended after it).
 */
export function withRowBeforeFloor<E>(entries: readonly E[], sep: E, row: E): E[] {
  const closeAt = entries.findIndex(e => { const i = itemOf(e); return !!i && isCloseRow(i) })
  if (closeAt < 0) return entries.length > 0 ? [...entries, sep, row] : [row]
  let at = closeAt
  while (at > 0 && entries[at - 1] === sep) at--
  return [...entries.slice(0, at), row, ...entries.slice(at)]
}

/**
 * The type's entries plus what is missing of the floor: the link and the close, after a separator when the type drew
 * anything. `sep` is the menu's separator value; entries without a label (separators, headings) are kept as they are.
 */
export function withTabMenuBasics<E>(entries: readonly E[], sep: E, basics: { link: E & BasicItem; close: E & BasicItem }): E[] {
  const items = entries.map(itemOf).filter((i): i is BasicItem => !!i)
  const missing: E[] = []
  if (!items.some(isLinkRow)) missing.push(basics.link)
  if (!items.some(isCloseRow)) missing.push(basics.close)
  if (missing.length === 0) return [...entries]
  return entries.length > 0 ? [...entries, sep, ...missing] : missing
}

/** The row a tab's middle click runs: the tab menu's own "Fechar" (the first enabled close row, looking into submenus), or undefined. */
export function findTabCloseRow<R>(entries: readonly unknown[]): R | undefined {
  for (const e of entries) {
    const item = itemOf(e)
    if (!item) continue
    if (isCloseRow(item) && !(e as { disabled?: boolean }).disabled) return e as R
    const kids = (e as { children?: readonly unknown[] }).children
    const inner = kids ? findTabCloseRow<R>(kids) : undefined
    if (inner) return inner
  }
  return undefined
}
