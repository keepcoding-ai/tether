// The final tree of a menu (or of an action bar and its ⋮ menu), from the declared actions and the marks of one surface.
// Pure data in, pure data out: the one drawer of menus and bars draws what this returns, and tests and agents read it
// without a screen.
//
// The three marks combine freely:
// - hide decides where an action reposes: in its natural place (`body`) or under "Ocultos" (`hidden`);
// - star takes it out of its repose and into the quick rows (`starred`): a starred action is neither in body nor hidden;
// - pin adds it to the strip (the top of the menu, or the bar) and takes it from nowhere.
// The rows of the close block ignore hide and star: they always repose in the close block.
// A `dynamic` row (a list of live objects) ignores the marks on its own id: hide, star and pin.
import { Customization, type CustomizationInput, type Pin, type ResolvedMenuState } from './schema.ts'
import { isGroupId, type Action, type Group } from './types.ts'

/** One row of the tree: an action, or a group drawn as a submenu of its actions (always more than one). */
export type Row<A extends Action = Action> =
  | { kind: 'action'; action: A }
  | { kind: 'group'; group: Group; actions: A[] }

/** Blocks of rows; the drawer puts a separator between two blocks. Never an empty block. */
export type Blocks<A extends Action = Action> = Row<A>[][]

/** A pin available in this list of actions, ready to draw. */
export interface StripPin<A extends Action = Action> extends Pin {
  isGroup: boolean
  /** Whether the action or group has an icon; without one, `text` is always true. */
  hasIcon: boolean
  /** What the pin runs or opens: the action, or the group with all its actions. */
  row: Row<A>
}

/** What the person may change on this surface (the level is the app's; the marks already written are always shown). */
export interface Can {
  hide: boolean
  star: boolean
  pin: boolean
  pinStyle: boolean
  reorder: boolean
  editor: boolean
}

export interface ResolveOptions {
  /** False for the ⋮ menu of a bar: the same tree, without the strip (the bar is the strip). Default true. */
  withStrip?: boolean
  /**
   * The order of the body: a list of blocks, each one listing loose action ids and/or group ids ('group:Novo'). A group
   * takes its actions in input order; an action listed loose leaves its group. What has no place falls in a final block,
   * in input order (a grouped action brings its group there).
   */
  layout?: readonly (readonly string[])[]
  /** What the person may change. Default: nothing (the 'fixo' level). */
  customization?: CustomizationInput
}

export interface Resolved<A extends Action = Action> {
  strip: StripPin<A>[]
  starred: Row<A>[]
  body: Blocks<A>
  /** The same structure as `body`, with only what reposes hidden. */
  hidden: Blocks<A>
  /** How many actions repose hidden. */
  hiddenCount: number
  close: A[]
  can: Can
}

/** A group's rows: nothing when empty, the action itself when alone, a submenu when more. */
function gather<A extends Action>(group: Group, members: A[]): Row<A>[] {
  if (members.length === 0) return []
  if (members.length === 1) return [{ kind: 'action', action: members[0]! }]
  return [{ kind: 'group', group, actions: members }]
}

/** The rows of `eligible`, arranged by the layout; see `ResolveOptions.layout`. */
function arrange<A extends Action>(
  regular: readonly A[],
  eligible: ReadonlySet<A>,
  groups: ReadonlyMap<string, Group>,
  layout: readonly (readonly string[])[],
): Blocks<A> {
  const byId = new Map(regular.map(a => [a.id, a]))
  const groupOf = (a: A) => (a.group !== undefined && groups.has(a.group) ? a.group : undefined)
  const loose = new Set(layout.flat().filter(id => !isGroupId(id)))
  const placedGroups = new Set(layout.flat().filter(id => isGroupId(id) && groups.has(id)))
  const used = new Set<A>()
  const take = (list: A[]) => list.filter(a => eligible.has(a) && !used.has(a)).map(a => (used.add(a), a))
  const membersOf = (gid: string) => regular.filter(a => groupOf(a) === gid && !loose.has(a.id))

  const blocks: Blocks<A> = []
  for (const block of layout) {
    const rows: Row<A>[] = []
    for (const id of block) {
      if (isGroupId(id)) {
        const group = groups.get(id)
        if (group) rows.push(...gather(group, take(membersOf(id))))
      } else {
        const a = byId.get(id)
        if (a) rows.push(...take([a]).map(action => ({ kind: 'action' as const, action })))
      }
    }
    blocks.push(rows)
  }

  const rest: Row<A>[] = []
  for (const a of regular) {
    if (used.has(a) || !eligible.has(a) || loose.has(a.id)) continue
    const gid = groupOf(a)
    if (gid !== undefined && placedGroups.has(gid)) continue
    if (gid !== undefined) rest.push(...gather(groups.get(gid)!, take(membersOf(gid))))
    else rest.push(...take([a]).map(action => ({ kind: 'action' as const, action })))
  }
  blocks.push(rest)
  return blocks.filter(b => b.length > 0)
}

export function resolve<A extends Action>(
  actions: readonly A[],
  groups: readonly Group[],
  state: ResolvedMenuState,
  opts: ResolveOptions = {},
): Resolved<A> {
  const groupById = new Map(groups.map(g => [g.id, g]))
  const actionById = new Map(actions.map(a => [a.id, a]))
  /** The action a mark on `id` names: none for a dynamic row, whose id takes no mark. */
  const markable = (id: string): A | undefined => { const a = actionById.get(id); return a?.dynamic === true ? undefined : a }
  const isClose = (a: A) => a.close === true || a.closeLast === true
  const regular = actions.filter(a => !isClose(a))
  const membersOf = (gid: string) => regular.filter(a => a.group === gid)

  // Strip: the pins available here, in the state's order. A group pin needs more than one item to open a submenu.
  const strip: StripPin<A>[] = []
  if (opts.withStrip !== false) {
    for (const pin of state.pins) {
      let row: Row<A> | undefined
      let icon: string | undefined
      const group = groupById.get(pin.id)
      if (group) {
        const members = membersOf(group.id)
        if (members.length > 1) row = { kind: 'group', group, actions: members }
        icon = group.icon
      } else {
        const action = markable(pin.id)
        if (action) row = { kind: 'action', action }
        icon = action?.icon
      }
      if (!row) continue // unknown here: ignored, and kept in the state
      const hasIcon = icon !== undefined && icon !== ''
      strip.push({ ...pin, text: hasIcon ? pin.text : true, isGroup: row.kind === 'group', hasIcon, row })
    }
  }

  // Quick rows, in the state's order: an action, or a group as a submenu with all its actions.
  const starred: Row<A>[] = []
  const outOfRepose = new Set<A>()
  for (const id of state.starred) {
    const group = groupById.get(id)
    if (group) {
      const members = membersOf(group.id)
      members.forEach(a => outOfRepose.add(a))
      starred.push(...gather(group, members))
    } else {
      const action = markable(id)
      if (!action || isClose(action)) continue
      outOfRepose.add(action)
      starred.push({ kind: 'action', action })
    }
  }

  // Repose: hidden when the action or its group is hidden, unless a star took it out of repose.
  const hiddenIds = new Set(state.hidden)
  const reposesHidden = (a: A) => (hiddenIds.has(a.id) && a.dynamic !== true) || (a.group !== undefined && hiddenIds.has(a.group))
  const visible = new Set(regular.filter(a => !outOfRepose.has(a) && !reposesHidden(a)))
  const hiddenSet = new Set(regular.filter(a => !outOfRepose.has(a) && reposesHidden(a)))
  const layout = opts.layout ?? []

  // The close block is always the last one, and 'Fechar' is always its last row: nothing ever comes after it.
  const closeRows = actions.filter(isClose)
  const close = [...closeRows.filter(a => a.closeLast !== true), ...closeRows.filter(a => a.closeLast === true)]

  const c = Customization.parse(opts.customization ?? {})
  return {
    strip,
    starred,
    body: arrange(regular, visible, groupById, layout),
    hidden: arrange(regular, hiddenSet, groupById, layout),
    hiddenCount: hiddenSet.size,
    close,
    can: { ...c.marks, pinStyle: c.pinStyle, reorder: c.reorder, editor: c.editor },
  }
}
