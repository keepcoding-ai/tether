// The context menu of a surface, as the one drawer draws it: the menu's rows (as the caller wrote them) turned into
// actions, resolved against the person's marks (shared/actions/resolve.ts), and turned back into rows. Pure: no DOM, the
// unit tests load it. The drawer (main.ts showContextMenu) draws the strip and the rows; this decides what goes where.
//
// Order of the menu: the strip of pins; the quick rows (starred); the body; the settings block ("Ocultos ›" when something
// reposes hidden, then "Ações rápidas…"); the close block. With no marks written the body is the input, in its order.
import { groupId, isGroupId, resolve, type Action, type Group, type ResolvedMenuState, type Row } from '../shared/actions/index.ts'

/** A row of the menu as the caller writes it: an item, a separator or a heading. */
export type TreeEntry<I> = 'sep' | { heading: string } | I

/** What the tree reads of an item; the caller's own item type carries the rest (run, trail…) through untouched. */
export interface TreeItem {
  id?: string
  dynamic?: boolean
  label: string
  icon?: string
  /** A submenu row: its children are the members of a group (one level; a submenu inside is dropped, as the drawer does). */
  children?: readonly TreeEntry<TreeItem>[]
}

/** How the item closes the menu's thing: a row of the close block, or 'Fechar' itself (always the very last row). */
export type CloseKind = 'close' | 'last' | undefined

export interface MenuTreeOps<I> {
  /** Whether a top-level item belongs to the close block. */
  closeKind(item: I): CloseKind
  /** The "Ocultos ›" row: a submenu with these rows (`count`: how many actions repose hidden). */
  hiddenRow(children: TreeEntry<I>[], count: number): I
  /** The "Ações rápidas…" row (the editor of the marks). */
  quickActionsRow(): I
}

/** An action of the tree: the item it came from, and where it sat (its heading, its part of a submenu). */
interface TreeAction<I> extends Action {
  item: I
  /** The heading over the item in the input (index among the headings, and its text), if any. */
  heading?: { key: number; text: string }
  /** For a member of a group: the stretch of its submenu between two separators. */
  part: number
}

/** A pin of the strip, ready to draw: the item it runs (a group's: the submenu row with its members). */
export interface TreeStripPin<I> {
  id: string
  item: I
  isGroup: boolean
  /** Whether to show the label beside (or, with no icon, instead of) the icon. */
  text: boolean
  hasIcon: boolean
}

export interface MenuTree<I> {
  strip: TreeStripPin<I>[]
  rows: TreeEntry<I>[]
}

const SEP = 'sep' as const
const isSep = (e: unknown): e is typeof SEP => e === SEP
const isHeading = (e: unknown): e is { heading: string } => typeof e === 'object' && e !== null && 'heading' in e

/** The input read as actions and groups, the body's layout (one block per stretch between separators) and the close rows. */
function read<I extends TreeItem>(entries: readonly TreeEntry<I>[], ops: MenuTreeOps<I>) {
  const actions: TreeAction<I>[] = []
  const groups: Group[] = []
  const groupItem = new Map<string, I>()
  const groupHeading = new Map<string, { key: number; text: string }>()
  const layout: string[][] = [[]]
  const used = new Set<string>()
  let anon = 0
  let headings = 0
  // A row without an id, or with an id already taken, gets one of its own and takes no mark: the menu keeps its order.
  const own = (id: string | undefined): string | undefined => (id !== undefined && !used.has(id) ? (used.add(id), id) : undefined)
  const anonId = (): string => { const id = `menu.row#${anon++}`; used.add(id); return id }

  let heading: { key: number; text: string } | undefined
  for (const e of entries) {
    if (isSep(e)) { layout.push([]); heading = undefined; continue }
    if (isHeading(e)) { heading = { key: headings++, text: e.heading }; continue }
    const item = e as I
    if (item.children) {
      const gid = own(item.id !== undefined && isGroupId(item.id) ? item.id : groupId(item.label)) ?? own(groupId(`${item.label}#${anon++}`))!
      groups.push({ id: gid, label: item.label, ...(item.icon ? { icon: item.icon } : {}) })
      groupItem.set(gid, item)
      if (heading) groupHeading.set(gid, heading)
      layout[layout.length - 1]!.push(gid)
      let part = 0
      let inner: { key: number; text: string } | undefined
      for (const c of item.children) {
        if (isSep(c)) { part++; inner = undefined; continue }
        if (isHeading(c)) { inner = { key: headings++, text: c.heading }; continue }
        const child = c as I
        if (child.children) continue
        const id = own(child.id)
        actions.push({ id: id ?? anonId(), label: child.label, icon: child.icon, group: gid, dynamic: id === undefined || child.dynamic === true, item: child, part, ...(inner ? { heading: inner } : {}) })
      }
      continue
    }
    const kind = ops.closeKind(item)
    const id = own(item.id)
    actions.push({
      id: id ?? anonId(), label: item.label, icon: item.icon, dynamic: id === undefined || item.dynamic === true, item, part: 0,
      ...(heading ? { heading } : {}), ...(kind === 'close' ? { close: true } : kind === 'last' ? { closeLast: true } : {}),
    })
    if (kind === undefined) layout[layout.length - 1]!.push(actions[actions.length - 1]!.id)
  }
  return { actions, groups, groupItem, groupHeading, layout: layout.filter(b => b.length > 0) }
}

/**
 * The menu of `entries` with the marks of `state`. The rows come back as the caller's own objects; a group comes back as
 * its submenu row with the members that are drawn there, its separators and headings included.
 */
export function menuTree<I extends TreeItem>(entries: readonly TreeEntry<I>[], state: ResolvedMenuState, ops: MenuTreeOps<I>): MenuTree<I> {
  const { actions, groups, groupItem, groupHeading, layout } = read(entries, ops)
  const r = resolve(actions, groups, state, { layout })

  /** A group's members as its submenu's rows: a separator between two parts, a heading where it changes. */
  const members = (list: readonly TreeAction<I>[]): TreeEntry<I>[] => {
    const out: TreeEntry<I>[] = []
    let part: number | undefined
    let shown: number | undefined
    for (const a of list) {
      if (part !== undefined && a.part !== part) { out.push(SEP); shown = undefined }
      part = a.part
      if (a.heading && a.heading.key !== shown) out.push({ heading: a.heading.text })
      shown = a.heading?.key
      out.push(a.item)
    }
    return out
  }
  const submenu = (gid: string, list: readonly TreeAction<I>[]): I => ({ ...groupItem.get(gid)!, children: members(list) })

  /** A block's rows, each heading drawn once over the first row it governs. */
  const block = (rows: readonly Row<TreeAction<I>>[], flatGroups = false): TreeEntry<I>[] => {
    const out: TreeEntry<I>[] = []
    let shown: number | undefined
    for (const row of rows) {
      const heading = row.kind === 'action' ? row.action.heading : groupHeading.get(row.group.id)
      if (heading && heading.key !== shown) out.push({ heading: heading.text })
      shown = heading?.key
      if (row.kind === 'action') out.push(row.action.item)
      // Inside "Ocultos ›" a group is its name over its rows: the drawer opens one level of submenu.
      else if (flatGroups) out.push({ heading: row.group.label }, ...members(row.actions).filter(e => !isHeading(e)))
      else out.push(submenu(row.group.id, row.actions))
    }
    return out
  }

  const join = (blocks: readonly TreeEntry<I>[][]): TreeEntry<I>[] => {
    const out: TreeEntry<I>[] = []
    for (const b of blocks) {
      if (b.length === 0) continue
      if (out.length) out.push(SEP)
      out.push(...b)
    }
    return out
  }

  const settings: I[] = []
  if (r.hiddenCount > 0) settings.push(ops.hiddenRow(join(r.hidden.map(b => block(b, true))), r.hiddenCount))
  settings.push(ops.quickActionsRow())

  // The close block is the last one, and 'Fechar' its last row: nothing comes after it, whatever came after it in the input.
  const rows = join([block(r.starred), ...r.body.map(b => block(b)), settings, r.close.map(a => a.item)])

  const strip = r.strip.map((p): TreeStripPin<I> => ({
    id: p.id,
    item: p.row.kind === 'action' ? p.row.action.item : submenu(p.row.group.id, p.row.actions),
    isGroup: p.isGroup,
    text: p.text,
    hasIcon: p.hasIcon,
  }))
  return { strip, rows }
}
