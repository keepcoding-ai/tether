// The action bar of a list's row (a member of a channel, a row of the picker): what it needs besides action-bar.ts. A row's bar
// takes its pins from the rows of the row's own menu (one list for the bar and its "⋯", bar-menu-rows.ts), runs a pin with the
// rows read again at the click (the place of a popover and the state are the click's, not the drawing's) and tells its width by
// what the person pinned, so a short line folds the bar (action-bar.ts fit) and never the other way round. No layout is read here.
import type { ContextMenuEntry, ContextMenuItem, ContextMenuRow } from './ext-api.ts'

/** A menu's rows as the entries of its bar: the headings stay in the menu, and a row with an id runs through `act`. */
export function rowBarEntries(rows: readonly ContextMenuRow[], act: (id: string) => void): ContextMenuEntry[] {
  const wired = (r: ContextMenuItem): ContextMenuItem => {
    const id = r.id
    return {
      ...r,
      ...(id !== undefined ? { run: () => act(id) } : {}),
      ...(r.children ? { children: r.children.map(c => (c === 'sep' || 'heading' in c ? c : wired(c))) } : {}),
    }
  }
  return rows.flatMap((r): ContextMenuEntry[] => (r === 'sep' ? [r] : 'heading' in r ? [] : [wired(r)]))
}

/** The row of that id, in a submenu too. */
export function rowById(rows: readonly ContextMenuRow[], id: string): ContextMenuItem | undefined {
  for (const r of rows) {
    if (r === 'sep' || 'heading' in r) continue
    if (r.id === id) return r
    const inside = r.children ? rowById(r.children, id) : undefined
    if (inside) return inside
  }
  return undefined
}

/** The room of one button of the bar, its gap counted (styles.css .ab-act, .action-bar). */
export const BAR_BUTTON_PX = 26
/** What a pin's text adds: its padding and about 7 px a letter. */
const TEXT_PAD_PX = 14
const LETTER_PX = 7

/**
 * The width a row's bar asks for, by its buttons (the "⋯" among them): the same whether a pin is shown or gave way, so the bar's
 * place never follows what the bar folded. The row may give less; the bar then folds.
 */
export function rowBarWidth(buttons: readonly { text: boolean; label: string }[]): number {
  return buttons.reduce((sum, b) => sum + BAR_BUTTON_PX + (b.text ? TEXT_PAD_PX + LETTER_PX * b.label.replace(/…$/, '').length : 0), 0)
}

/** The buttons of a drawn bar, as `rowBarWidth` takes them. */
export function barButtons(bar: HTMLElement): { text: boolean; label: string }[] {
  return [...bar.querySelectorAll<HTMLElement>('button.ab-act')].map(b => ({ text: b.dataset.text === 'true', label: b.dataset.label ?? '' }))
}
