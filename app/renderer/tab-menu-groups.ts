// The root of an agent tab's menu in groups: a handful of rows and submenus in place of thirty rows in a column. Pure: no
// DOM, the unit tests load it. The caller says what its rows are (a separator, a heading, a submenu, an extension's `group`)
// and how a submenu is built; this decides what goes where.

/** The groups an extension's row can ask for (`ContextMenuItem.group`), in the order the menu draws them. */
export type TabMenuGroup = 'agent' | 'new' | 'sleep' | 'folder' | 'settings'

/** What a group's submenu is called and drawn with. */
export const GROUP_SUBMENUS: Readonly<Record<TabMenuGroup, { label: string; icon: string }>> = {
  agent: { label: 'Agente', icon: 'robot' },
  new: { label: 'Novo', icon: 'plus' },
  sleep: { label: 'Dormir', icon: 'moon' },
  folder: { label: 'Pasta e link', icon: 'folder-open' },
  settings: { label: 'Ajustes', icon: 'sliders-horizontal' },
}
/** The icon of the submenu that gathers the rows of an extension that asked for no group. */
export const EXTENSION_SUBMENU_ICON = 'puzzle-piece'

/** The rows of the groups that sit together under the identity rows, in order ("agent" has a block of its own above). */
const LOWER_GROUPS: readonly Exclude<TabMenuGroup, 'agent'>[] = ['new', 'sleep', 'folder', 'settings']

/** What the caller knows about its own rows. */
export interface TabMenuOps<E> {
  sep: E
  isSep(e: E): boolean
  isHeading(e: E): boolean
  /** A row that opens a submenu already (the menu has one level: it cannot go inside another). */
  isSubmenu(e: E): boolean
  /** The group an extension's item asks for; none for any other row. */
  groupOf(e: E): TabMenuGroup | undefined
  submenu(label: string, icon: string, children: E[]): E
}

/** The rows one extension's provider gave, in its order. */
export interface ProviderRows<E> {
  /** The name the Extensions screen shows: the label of the submenu that gathers what asked for no group. */
  name: string
  rows: readonly E[]
}

export interface TabMenuParts<E> {
  /** The extensions' `place: 'top'` rows: the first block, as they are. */
  top: readonly E[]
  /** The core's name-and-place rows (rename, peek, move, restart, mark as read). */
  identity: readonly E[]
  /** The core's rows of each group (the `agent` group has none of its own). */
  core: Readonly<Partial<Record<TabMenuGroup, readonly E[]>>>
  /** What the extensions put in the menu, a provider at a time. */
  providers: readonly ProviderRows<E>[]
  /** The close row and whatever must stay last. */
  close: readonly E[]
}

/** Leading, trailing and doubled separators removed. */
function tidy<E>(rows: readonly E[], ops: TabMenuOps<E>): E[] {
  const out: E[] = []
  for (const e of rows) {
    if (ops.isSep(e) && (out.length === 0 || ops.isSep(out[out.length - 1]!))) continue
    out.push(e)
  }
  while (out.length && ops.isSep(out[out.length - 1]!)) out.pop()
  return out
}

/** Rows that act (a separator and a heading do not). */
function items<E>(rows: readonly E[], ops: TabMenuOps<E>): E[] {
  return rows.filter(e => !ops.isSep(e) && !ops.isHeading(e))
}

/**
 * A group's rows as the menu shows them: nothing when it has no item, the item itself when it has one (a submenu of one
 * item is a detour for nothing), a submenu of the rows (headings and separators included) when it has more.
 */
function gather<E>(rows: readonly E[], label: string, icon: string, ops: TabMenuOps<E>): E[] {
  const only = items(rows, ops)
  if (only.length === 0) return []
  if (only.length === 1) return only
  return [ops.submenu(label, icon, tidy(rows, ops))]
}

/**
 * Splits a provider's rows by group. A heading or a separator belongs to the group of the item that follows it; those that
 * trail with no item after them are dropped. An item with no group goes to `loose` (the extension's own submenu), and an
 * item that is a submenu already goes to `own` (it cannot be nested), both in order.
 */
function split<E>(rows: readonly E[], ops: TabMenuOps<E>): { grouped: Map<TabMenuGroup, E[]>; loose: E[]; own: E[] } {
  const grouped = new Map<TabMenuGroup, E[]>()
  const loose: E[] = []
  const own: E[] = []
  let pending: E[] = []
  for (const e of rows) {
    if (ops.isSep(e) || ops.isHeading(e)) { pending.push(e); continue }
    if (ops.isSubmenu(e)) { own.push(e); pending = []; continue }
    const group = ops.groupOf(e)
    const target = group ? (grouped.get(group) ?? grouped.set(group, []).get(group)!) : loose
    target.push(...pending, e)
    pending = []
  }
  return { grouped, loose, own }
}

/** A group's rows from the core and from every extension: the core's first, a separator, then each extension's. */
function joined<E>(core: readonly E[], fromExtensions: readonly (readonly E[])[], ops: TabMenuOps<E>): E[] {
  const out: E[] = [...core]
  for (const rows of fromExtensions) {
    if (rows.length === 0) continue
    if (out.length) out.push(ops.sep)
    out.push(...rows)
  }
  return out
}

/**
 * The agent tab's menu root, in blocks apart by a separator (an empty block leaves no trace):
 * the extensions' top rows; "Agente ›"; the identity rows; "Novo ›", "Dormir ›", "Pasta e link ›", "Ajustes ›" and a submenu
 * per extension with rows that asked for no group; the close.
 * A group with one item shows it in the line; a group with none is gone.
 */
export function groupedTabMenu<E>(parts: TabMenuParts<E>, ops: TabMenuOps<E>): E[] {
  const per = parts.providers.map(p => ({ name: p.name, ...split(p.rows, ops) }))
  const fromExtensions = (g: TabMenuGroup): E[][] => per.map(p => p.grouped.get(g) ?? [])
  const submenu = (g: TabMenuGroup): E[] => {
    const { label, icon } = GROUP_SUBMENUS[g]
    return gather(joined(parts.core[g] ?? [], fromExtensions(g), ops), label, icon, ops)
  }
  const lower: E[] = LOWER_GROUPS.flatMap(submenu)
  for (const p of per) lower.push(...gather(p.loose, p.name, EXTENSION_SUBMENU_ICON, ops))
  for (const p of per) lower.push(...p.own)

  const blocks = [parts.top, submenu('agent'), parts.identity, lower, parts.close]
  const out: E[] = []
  for (const block of blocks) {
    if (block.length === 0) continue
    if (out.length) out.push(ops.sep)
    out.push(...block)
  }
  return out
}
