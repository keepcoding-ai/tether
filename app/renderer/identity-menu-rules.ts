// The "Identidade" block: the one group of rows that edits who an agent (or a pane) is — its name, its emblem, its colour —
// wherever identity is edited (the tab's menu, a manager's menu, the quick view, the extensions through
// `ui.panes.identityMenu`). Pure: no DOM; the caller builds the rows, these rules only decide which come and in what order.

/** The block's rows, by id: what marks, pins and the manager's rules refer to (never the label). */
export const IDENTITY_IDS = { rename: 'pane.rename', emblem: 'tab.emblem', labels: 'tab.labels', hue: 'tab.hue' } as const
export type IdentityKind = keyof typeof IDENTITY_IDS
/** The block's order. */
export const IDENTITY_ORDER: readonly IdentityKind[] = ['rename', 'emblem', 'labels', 'hue']

export const RENAME_LABEL = 'Renomear…'
export const EMBLEM_LABEL = 'Emblema…'
/** The pane's labels, a submenu (label-menu.ts). */
export const LABELS_LABEL = 'Etiquetas'
/** The agent's colour ("Cor…"), right after its emblem. */
export const HUE_LABEL = 'Cor…'
export const IDENTITY_LABELS: Readonly<Record<IdentityKind, string>> = { rename: RENAME_LABEL, emblem: EMBLEM_LABEL, labels: LABELS_LABEL, hue: HUE_LABEL }
export const IDENTITY_ICONS = { rename: 'pencil-simple', emblem: 'tag', labels: 'bookmarks-simple', hue: 'palette' } as const satisfies Record<IdentityKind, string>

/** What the target can have edited. */
export interface IdentityFacts {
  /** The target can be renamed here (a slot, or a pane whose type has no rename of its own). */
  canRename: boolean
  /** The target wears an emblem and labels: a pane with a tab, or an agent (its slot keeps them). */
  hasEmblem: boolean
  /** The target is an agent (a slot): its colour lives in its slot. */
  isSlot: boolean
}

/** Which rows the block has for that target, in order: the colour only for an agent; nothing for a target with nothing to edit. */
export function identityKinds(facts: IdentityFacts): IdentityKind[] {
  return IDENTITY_ORDER.filter(k => (k === 'rename' ? facts.canRename : k === 'emblem' || k === 'labels' ? facts.hasEmblem : facts.isSlot))
}

/**
 * `entries` with the block in: in place of the menu's rename row when it has one (the block grows from the name; a block
 * with no rename of its own keeps the menu's row and follows it), else right before the first row `before` names (a tab
 * menu's peek: the block heads the identity rows, as with a name), otherwise
 * as a group of its own before the menu's last group (the close). Rows of the block already in `entries` (by `kindOf`) leave
 * their old place, so the block is never doubled.
 */
export function withIdentityBlock<E>(entries: readonly E[], block: readonly E[], sep: E, kindOf: (e: E) => IdentityKind | undefined, before?: (e: E) => boolean): E[] {
  if (block.length === 0) return [...entries]
  const at = entries.findIndex(e => e !== sep && kindOf(e) === 'rename')
  if (at >= 0) {
    const out: E[] = []
    entries.forEach((e, i) => {
      // A block without its own rename keeps the menu's (a pane type's own rename, a manager's).
      if (i === at) out.push(...(block.some(b => kindOf(b) === 'rename') ? block : [e, ...block]))
      else if (e === sep || kindOf(e) === undefined) out.push(e)
    })
    return tidy(out, sep)
  }
  const rest = entries.filter(e => e === sep || kindOf(e) === undefined)
  const anchor = before ? rest.findIndex(e => e !== sep && before(e)) : -1
  if (anchor >= 0) return tidy([...rest.slice(0, anchor), ...block, ...rest.slice(anchor)], sep)
  const last = rest.lastIndexOf(sep)
  return tidy(last < 0 ? [...rest, sep, ...block] : [...rest.slice(0, last), sep, ...block, ...rest.slice(last)], sep)
}

/** Separators never lead, trail or come two in a row. */
function tidy<E>(entries: readonly E[], sep: E): E[] {
  const out: E[] = []
  for (const e of entries) {
    if (e === sep && (out.length === 0 || out[out.length - 1] === sep)) continue
    out.push(e)
  }
  while (out.length && out[out.length - 1] === sep) out.pop()
  return out
}
