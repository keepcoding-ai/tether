// The row the person starred in an address's link menu: what a plain click does on an address in text rendered to be read.
// Kept in this window's localStorage (a taste of the person, no settings page for it yet); read through normalizePlainClick.
import type { LinkMenuAction } from './link-menu-rules.ts'
import { normalizePlainClick } from './link-menu-rules.ts'

const KEY = 'tether.link.plainClick'

/** The starred row as saved (the default when none or unreadable). */
export function plainClickPref(): LinkMenuAction {
  try { return normalizePlainClick(localStorage.getItem(KEY)) } catch { return normalizePlainClick(undefined) }
}

/** Saves the starred row. */
export function setPlainClickPref(action: LinkMenuAction): void {
  try { localStorage.setItem(KEY, action) } catch { /* storage refused: the star lasts while the menu is open */ }
}
