// The context menu of a surface, as the one drawer draws it: the menu's rows (as the caller wrote them) turned into
// actions, resolved against the person's marks (shared/actions/resolve.ts), and turned back into rows. Pure: no DOM, the
// unit tests load it. The drawer (main.ts showContextMenu) draws the strip and the rows; this decides what goes where.
//
// Order of the menu: the strip of pins; the quick rows (starred); the body; the settings block ("Ocultos ›" when something
// reposes hidden, then "Ações rápidas…"); the close block. With no marks written the body is the input, in its order.
//
// The surface's level (menu manifesto, "Níveis de customização") decides what of that the person gets: `fixo` draws the
// input as given (no marks, no strip, no settings block); `marcar` and `ajustar` add the three marks and the strip; `completo`
// adds the editor's door ("Ações rápidas…", the ⚙ of the strip). A mark the level turns off is ignored in the written state.
//
// A swap pair (Pausar ↔ Retomar) is one slot: each face is a row with its own id (what runs it, what its shortcut names) and
// the same `slot`, the id the marks are read and written under. The caller gives only the face that shows now, so the
// slot keeps one place in the strip and in the menu whichever face it is.
import { offers } from './afar-offer.ts'
import { customizationOf, groupId, isGroupId, PRESET_LOOK, resolve, withinLevel, type Action, type Customization, type Group, type LevelInput, type Mark, type PinMode, type PinSide, type PresetPin, type ResolvedMenuState, type Row } from '../shared/actions/index.ts'

/** A row of the menu as the caller writes it: an item, a separator or a heading. */
export type TreeEntry<I> = 'sep' | { heading: string } | I

/** What the tree reads of an item; the caller's own item type carries the rest (run, trail…) through untouched. */
export interface TreeItem {
  id?: string
  dynamic?: boolean
  label: string
  icon?: string
  /** A character drawn as the row's icon (ext-api.ts ContextMenuItem.glyph): it counts as an icon for the pin (text is a choice). */
  glyph?: string
  /**
   * The id the row's marks live under when it is one face of a swap pair (see the header); its own `id` still runs it.
   * The copy of the base in core-ui (workspace/atrium packages/core-ui/src/lib/menu-tree.ts) has no `slot` yet.
   */
  slot?: string
  /** The app's pin for the row (preset.ts); for a slot face, also the face's own default mode (see `faceMode`). */
  pin?: PresetPin
  /** The place of the default pin among the surface's pins (preset.ts). */
  pinAt?: number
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
  /**
   * Inside "Ocultos ›", the row naming a hidden group over its members: it takes the group's marks (so the hide can be undone)
   * and runs nothing. Absent: a heading with the group's name.
   */
  hiddenGroupRow?(group: I): I
  /**
   * A row that stays with the close (a danger row, as "Encerrar canal…"). When the input's last stretch holds a close row and
   * every other row of it stays last, those rows join the close block, before the close rows: the settings block ("Ações
   * rápidas…") then comes before the whole stretch. Absent: no row stays with the close.
   */
  staysLast?(item: I): boolean
}

export interface MenuTreeOptions {
  /** The surface's level, by name or key by key. Default `completo` (a surface's menu with nothing said is fully open). */
  level?: LevelInput
}

/** A run of headings with no row between them: drawn together over the first row they govern. */
interface Heading { key: number; texts: readonly string[] }

/** An action of the tree: the item it came from, and where it sat (its heading, its part of a submenu). */
interface TreeAction<I> extends Action {
  item: I
  /** The headings over the item in the input (index of the run of headings, and their texts in order), if any. */
  heading?: Heading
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
  mode: PinMode
  /** The side in the action bar. */
  side: PinSide
  /** The side in the menu's strip: its own value, left by default. */
  menuSide: PinSide
}

/** The menu strip split by the side each pin has there (`menuSide`; the bar's `side` is not read): the order inside each side is the one the strip had. Nothing is read or watched. */
export function stripBySide<I>(pins: readonly TreeStripPin<I>[]): { left: TreeStripPin<I>[]; right: TreeStripPin<I>[] } {
  const left: TreeStripPin<I>[] = []
  const right: TreeStripPin<I>[] = []
  for (const p of pins) (p.menuSide === 'right' ? right : left).push(p)
  return { left, right }
}

/** The marks a row takes, by the id they are written under. */
export interface RowMarks {
  id: string
  /** In the order the drawer shows them: hide, pin, star. A close row takes only the pin (it is never hidden nor starred). */
  marks: readonly Mark[]
}

export interface MenuTree<I> {
  strip: TreeStripPin<I>[]
  rows: TreeEntry<I>[]
  /**
   * The marks of a row of `rows` (a submenu's rows included): none for a dynamic row, a row without a stable id (or with
   * an id another row took first), the rows the tree adds itself ("Ocultos ›", "Ações rápidas…"), and every row when the
   * level takes no mark.
   */
  marksOf(item: I): RowMarks | undefined
  /** What the level lets the person do here: the drawer reads it for the strip (`marks.pin`) and its ⚙ (`editor`). */
  customization: Customization
}

const ALL_MARKS: readonly Mark[] = ['hide', 'pin', 'star']
const CLOSE_MARKS: readonly Mark[] = ['pin']

const SEP = 'sep' as const
const isSep = (e: unknown): e is typeof SEP => e === SEP
const isHeading = (e: unknown): e is { heading: string } => typeof e === 'object' && e !== null && 'heading' in e

/** What a row shows as its icon for the pin: its icon, or its glyph when the picture is a character ('' as `icon`). */
const iconOf = (item: TreeItem): string | undefined => item.icon || item.glyph

/** The input read as actions and groups, the body's layout (one block per stretch between separators) and the close rows. */
function read<I extends TreeItem>(entries: readonly TreeEntry<I>[], closeKind: (item: I) => CloseKind) {
  const actions: TreeAction<I>[] = []
  const groups: Group[] = []
  const groupItem = new Map<string, I>()
  const groupHeading = new Map<string, Heading>()
  /** The groups whose id is their own (a second group of the same name gets a derived id and takes no mark). */
  const markableGroups = new Set<string>()
  const layout: string[][] = [[]]
  const used = new Set<string>()
  let anon = 0
  let headings = 0
  // A row without an id, or with an id already taken, gets one of its own and takes no mark: the menu keeps its order.
  const own = (id: string | undefined): string | undefined => (id !== undefined && !used.has(id) ? (used.add(id), id) : undefined)
  const anonId = (): string => { const id = `menu.row#${anon++}`; used.add(id); return id }

  let heading: Heading | undefined
  let lastWasHeading = false
  for (const e of entries) {
    if (isSep(e)) { layout.push([]); heading = undefined; lastWasHeading = false; continue }
    // Headings in a row (a channel's owner line and its kind line) all stay, over the row that follows them.
    if (isHeading(e)) { heading = lastWasHeading && heading ? { key: heading.key, texts: [...heading.texts, e.heading] } : { key: headings++, texts: [e.heading] }; lastWasHeading = true; continue }
    lastWasHeading = false
    const item = e as I
    // A submenu with no item of its own (an extension's empty group) stays where it was given, drawn disabled; it takes no
    // mark, having nothing to act on.
    if (item.children && !item.children.some(c => !isSep(c) && !isHeading(c) && !(c as I).children)) {
      actions.push({ id: anonId(), label: item.label, icon: item.icon, dynamic: true, item, part: 0, ...(heading ? { heading } : {}) })
      layout[layout.length - 1]!.push(actions[actions.length - 1]!.id)
      continue
    }
    if (item.children) {
      const stable = own(item.id !== undefined && isGroupId(item.id) ? item.id : groupId(item.label))
      const gid = stable ?? own(groupId(`${item.label}#${anon++}`))!
      // A dynamic submenu (rows an extension generates) takes no mark, as a dynamic row takes none.
      if (stable !== undefined && item.dynamic !== true) markableGroups.add(gid)
      groups.push({ id: gid, label: item.label, ...(item.icon ? { icon: item.icon } : {}) })
      groupItem.set(gid, item)
      if (heading) groupHeading.set(gid, heading)
      layout[layout.length - 1]!.push(gid)
      let part = 0
      let inner: Heading | undefined
      for (const c of item.children) {
        if (isSep(c)) { part++; inner = undefined; continue }
        if (isHeading(c)) { inner = { key: headings++, texts: [c.heading] }; continue }
        const child = c as I
        if (child.children) continue
        const id = own(child.id)
        actions.push({ id: id ?? anonId(), label: child.label, icon: iconOf(child), group: gid, dynamic: id === undefined || child.dynamic === true, item: child, part, ...(inner ? { heading: inner } : {}) })
      }
      continue
    }
    const kind = closeKind(item)
    const id = own(item.slot ?? item.id)
    actions.push({
      id: id ?? anonId(), label: item.label, icon: iconOf(item), dynamic: id === undefined || item.dynamic === true, item, part: 0,
      ...(heading ? { heading } : {}), ...(kind === 'close' ? { close: true } : kind === 'last' ? { closeLast: true } : {}),
    })
    if (kind === undefined) layout[layout.length - 1]!.push(actions[actions.length - 1]!.id)
  }
  return { actions, groups, groupItem, groupHeading, markableGroups, layout: layout.filter(b => b.length > 0) }
}

/**
 * The menu of `entries` with the marks of `state`. The rows come back as the caller's own objects; a group comes back as
 * its submenu row with the members that are drawn there, its separators and headings included.
 */
export function menuTree<I extends TreeItem>(entries: readonly TreeEntry<I>[], written: ResolvedMenuState, ops: MenuTreeOps<I>, opts: MenuTreeOptions = {}): MenuTree<I> {
  const own = customizationOf(opts.level ?? 'completo')
  const customization = offers('menu.quick-actions') ? own : { ...own, editor: false }
  const state = withinLevel(written, customization)
  const { actions, groups, groupItem, groupHeading, markableGroups, layout } = read(entries, item => ops.closeKind(item))
  const r = resolve(actions, groups, state, { layout, customization })
  const tail = trailingLast(entries, ops)

  const allowed = (list: readonly Mark[]): readonly Mark[] => list.filter(m => customization.marks[m])
  const rowMarks = allowed(ALL_MARKS)
  const closeMarks = allowed(CLOSE_MARKS)
  const marks = new Map<I, RowMarks>()
  const mark = (item: I, id: string, list: readonly Mark[]): void => { if (list.length > 0) marks.set(item, { id, marks: list }) }
  for (const a of actions) {
    if (a.dynamic === true) continue
    mark(a.item, a.id, a.close === true || a.closeLast === true ? closeMarks : rowMarks)
  }

  /** A group's members as its submenu's rows: a separator between two parts, a heading where it changes. */
  const members = (list: readonly TreeAction<I>[]): TreeEntry<I>[] => {
    const out: TreeEntry<I>[] = []
    let part: number | undefined
    let shown: number | undefined
    for (const a of list) {
      if (part !== undefined && a.part !== part) { out.push(SEP); shown = undefined }
      part = a.part
      if (a.heading && a.heading.key !== shown) out.push(...a.heading.texts.map(heading => ({ heading })))
      shown = a.heading?.key
      out.push(a.item)
    }
    return out
  }
  const submenu = (gid: string, list: readonly TreeAction<I>[]): I => {
    const row: I = { ...groupItem.get(gid)!, children: members(list) }
    if (markableGroups.has(gid)) mark(row, gid, rowMarks)
    return row
  }

  /** The row naming a hidden group inside "Ocultos ›": with the group's marks, so its hide can be undone there. */
  const groupTitle = (gid: string, label: string): TreeEntry<I> => {
    if (!ops.hiddenGroupRow) return { heading: label }
    const { children: _children, ...rest } = groupItem.get(gid)!
    const row = ops.hiddenGroupRow(rest as I)
    if (markableGroups.has(gid)) mark(row, gid, rowMarks)
    return row
  }

  /** A block's rows, each heading drawn once over the first row it governs. */
  const block = (rows: readonly Row<TreeAction<I>>[], flatGroups = false): TreeEntry<I>[] => {
    const out: TreeEntry<I>[] = []
    let shown: number | undefined
    for (const row of rows) {
      const heading = row.kind === 'action' ? row.action.heading : groupHeading.get(row.group.id)
      if (heading && heading.key !== shown) out.push(...heading.texts.map(heading => ({ heading })))
      shown = heading?.key
      if (row.kind === 'action') out.push(row.action.item)
      // Inside "Ocultos ›" a group is its name over its rows: the drawer opens one level of submenu.
      else if (flatGroups) out.push(groupTitle(row.group.id, row.group.label), ...members(row.actions).filter(e => !isHeading(e)))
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
  if (customization.editor) settings.push(ops.quickActionsRow())

  // The close block is the last one, and 'Fechar' its last row: nothing comes after it, whatever came after it in the input.
  // The rows that stay with the close leave the body (where the person's marks left them there) for the close block.
  const stays = (row: Row<TreeAction<I>>): boolean => row.kind === 'action' && tail.has(row.action.item)
  const body = r.body.map(b => b.filter(row => !stays(row)))
  const withClose = r.body.flatMap(b => b.filter(stays))
  const rows = join([block(r.starred), ...body.map(b => block(b)), settings, [...block(withClose), ...r.close.map(a => a.item)]])

  const strip = r.strip.map((p): TreeStripPin<I> => ({
    id: p.id,
    item: p.row.kind === 'action' ? p.row.action.item : submenu(p.row.group.id, p.row.actions),
    isGroup: p.isGroup,
    text: p.text,
    hasIcon: p.hasIcon,
    mode: p.row.kind === 'action' ? faceMode(p.row.action.item, p.mode) : p.mode,
    side: p.side,
    menuSide: p.menuSide,
  }))
  return { strip, rows, marksOf: item => marks.get(item), customization }
}

/**
 * The mode a slot face's pin is drawn in: the face's own default (its preset's mode: Pausar primary, Retomar plain) while
 * the slot's stored mode is the plain one; any other stored mode is the person's choice and holds for both faces. The
 * preset writes a slot's pin without a mode (preset.ts), so copying it into the document never freezes one face's look.
 * Accepted limit: on a slot whose faces declare a default mode, the person cannot choose the plain look.
 */
function faceMode(item: TreeItem, stored: PinMode): PinMode {
  if (item.slot === undefined || stored !== 'none' || item.pin === undefined) return stored
  return PRESET_LOOK[item.pin].mode
}

/** The rows of the input's last stretch that stay with its close row (none when the stretch has no close or another row). */
function trailingLast<I extends TreeItem>(entries: readonly TreeEntry<I>[], ops: MenuTreeOps<I>): Set<I> {
  if (!ops.staysLast) return new Set()
  const stretch = entries.slice(entries.lastIndexOf(SEP) + 1).filter(e => !isHeading(e)) as I[]
  const closes = stretch.filter(i => !i.children && ops.closeKind(i) !== undefined)
  const others = stretch.filter(i => !closes.includes(i))
  if (closes.length === 0 || others.length === 0 || !others.every(i => !i.children && ops.staysLast!(i))) return new Set()
  return new Set(others)
}

/** A group of a menu's catalog; `fixed`: its id is derived (a second group of the same name), so it takes no mark. */
export interface CatalogGroup extends Group { fixed?: boolean }

/** A menu's actions and groups as the tree reads them, without the caller's items: what the quick-actions screen lists. */
export interface MenuCatalog {
  actions: Action[]
  groups: CatalogGroup[]
}

/** The catalog of `entries`: the same reading as `menuTree` (ids, groups, `dynamic`, the close block), as plain data. */
export function menuCatalog<I extends TreeItem>(entries: readonly TreeEntry<I>[], closeKind: (item: I) => CloseKind): MenuCatalog {
  const { actions, groups, markableGroups } = read(entries, closeKind)
  return {
    actions: actions.map(a => ({
      id: a.id, label: a.label,
      ...(a.icon ? { icon: a.icon } : {}), ...(a.group !== undefined ? { group: a.group } : {}), ...(a.dynamic === true ? { dynamic: true } : {}),
      ...(a.close === true ? { close: true } : {}), ...(a.closeLast === true ? { closeLast: true } : {}),
    })),
    groups: groups.map(g => (markableGroups.has(g.id) ? g : { ...g, fixed: true })),
  }
}
