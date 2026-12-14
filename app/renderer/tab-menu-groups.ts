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

  return blocksOf([parts.top, submenu('agent'), parts.identity, lower, parts.close], ops.sep)
}

/** Blocks apart by a separator; an empty block leaves no trace. */
function blocksOf<E>(blocks: readonly (readonly E[])[], sep: E): E[] {
  const out: E[] = []
  for (const block of blocks) {
    if (block.length === 0) continue
    if (out.length) out.push(sep)
    out.push(...block)
  }
  return out
}

/** The rows of name and place a pane menu gathers in one block, in this order. */
export type IdentityRow = 'rename' | 'peek' | 'move'
const IDENTITY_ORDER: readonly IdentityRow[] = ['rename', 'peek', 'move']

/** What the caller knows of a pane type's rows besides TabMenuOps: told apart by id (or `sameAs`), never by wording. */
export interface PaneMenuOps<E> extends TabMenuOps<E> {
  /** The rename, the peek, the move: which one the row is, if any. */
  identityOf(e: E): IdentityRow | undefined
  /** The pane's link: it goes to "Pasta e link" unless the row asks for another group. */
  isLink(e: E): boolean
  /** A row that stays last: a close, a danger row. */
  isLast(e: E): boolean
}

export interface PaneMenuParts<E> {
  /** The extensions' `place: 'top'` rows. */
  top: readonly E[]
  /** The pane type's own rows with the core's floor (peek, link, close), in its order. */
  rows: readonly E[]
  /** What the other extensions put in the menu, a provider at a time. */
  providers: readonly ProviderRows<E>[]
  /**
   * The type asked to keep the separators it wrote between its own rows with no group (`PaneType.keepsMenuSeparators`): they
   * stay, after the identity rows, through the same tidying as every block (none leads, trails or doubles). Absent: the rows with
   * no group are one block, with no separator.
   */
  keepSeparators?: boolean
}

/**
 * The menu of a pane that is not an agent's (note, channel, browser, previews…) in the blocks of the agent tab's
 * (groupedTabMenu): the top rows with the type's leading headings; "Agente ›"; the identity rows (rename, peek, move) and
 * under them the type's own rows with no group, in their order (never in a submenu named for the type, never loose on top);
 * "Novo ›", "Dormir ›", "Pasta e link ›", "Ajustes ›" (the type's rows of a group first, then each extension's), each
 * extension's rows with no group in a submenu of its own; the close and danger rows. A group with one item shows it in the
 * line, where its submenu would be; a group with none is gone.
 */
export function groupedPaneMenu<E>(parts: PaneMenuParts<E>, ops: PaneMenuOps<E>): E[] {
  const rows = [...parts.rows]
  const headings: E[] = []
  while (rows.length && (ops.isHeading(rows[0]!) || ops.isSep(rows[0]!))) { const e = rows.shift()!; if (ops.isHeading(e)) headings.push(e) }

  const own: E[] = []
  const grouped = new Map<TabMenuGroup, E[]>()
  const identity: { kind: IdentityRow; e: E }[] = []
  const last: E[] = []
  let pending: E[] = []
  for (const e of rows) {
    if (ops.isSep(e) || ops.isHeading(e)) { pending.push(e); continue }
    const kind = ops.isSubmenu(e) ? undefined : ops.identityOf(e)
    if (kind) { identity.push({ kind, e }); pending = []; continue }
    if (ops.isLast(e)) { last.push(e); pending = []; continue }
    const group = ops.isSubmenu(e) ? undefined : ops.groupOf(e) ?? (ops.isLink(e) ? 'folder' : undefined)
    const target = group ? (grouped.get(group) ?? grouped.set(group, []).get(group)!) : own
    target.push(...pending, e)
    pending = []
  }
  identity.sort((a, b) => IDENTITY_ORDER.indexOf(a.kind) - IDENTITY_ORDER.indexOf(b.kind))

  const per = parts.providers.map(p => ({ name: p.name, ...split(p.rows, ops) }))
  const submenu = (g: TabMenuGroup): E[] => {
    const { label, icon } = GROUP_SUBMENUS[g]
    return gather(joined(grouped.get(g) ?? [], per.map(p => p.grouped.get(g) ?? []), ops), label, icon, ops)
  }
  const lower: E[] = LOWER_GROUPS.flatMap(submenu)
  for (const p of per) lower.push(...gather(p.loose, p.name, EXTENSION_SUBMENU_ICON, ops))
  for (const p of per) lower.push(...p.own)

  // The type's rows with no group are pane state, as the agent tab's "Reiniciar agente": under the identity rows, one block.
  // A type that asked for it (`keepSeparators`) keeps the separators between those rows: blocks of its own under the identity.
  const state = parts.keepSeparators ? own : own.filter(e => !ops.isSep(e))
  const middle = [...identity.map(i => i.e), ...state]
  const blocks = [tidy([...parts.top, ...headings], ops), submenu('agent'), parts.keepSeparators ? tidy(middle, ops) : middle, lower, last]
  // A heading governs the row under it: a top block of headings alone goes over the next block, with no separator between,
  // or the menu would draw it over nothing (and the tree drops a heading with no row).
  if (blocks[0]!.length > 0 && items(blocks[0]!, ops).length === 0) {
    const next = blocks.findIndex((b, i) => i > 0 && b.length > 0)
    if (next < 0) return []
    blocks[next] = [...blocks[0]!, ...blocks[next]!]
    blocks[0] = []
  }
  return blocksOf(blocks, ops.sep)
}

/**
 * `menu` with `sub` in a block of its own before its trailing block of last rows (the close), or at its end when it has none.
 * The pad's rows go this way into the menu of a pane whose "⋯" is also the pad's.
 */
export function withSubmenuBeforeLast<E>(menu: readonly E[], sub: E, sep: E, isLast: (e: E) => boolean): E[] {
  const at = menu.lastIndexOf(sep)
  const tail = menu.slice(at + 1)
  if (tail.length === 0 || !tail.every(isLast)) return menu.length ? [...menu, sep, sub] : [sub]
  return at < 0 ? [sub, sep, ...tail] : [...menu.slice(0, at), sep, sub, sep, ...tail]
}
