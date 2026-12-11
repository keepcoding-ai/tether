// The special desks that open as a popup over the desk the person is on (#509/#513, variant B of "mesa especial"): the four
// drawers and the Browser. Opening one does not switch desks: the desk below stays mounted, on screen and live (its terminals
// keep their output and their WebGL), only stepped back and out of play (inert) behind a rounded frame with a slim header
// "‹ <desk below> · <special> · Esc". Closing it shows the desk below exactly as it was: nothing was hidden, paused or remounted.
// The special desk itself, once mounted, stays mounted hidden between openings, as every desk does (desk-set.ts), so it shows
// and goes in the same frame; while hidden its terminals follow the rules of any hidden place.
//
// Pure rules (unit-tested): which desks are popups, which desk is below, what each layer shows, the header's words and Esc.
// desk-set.ts applies them to the layers; main.ts wires Esc and the header's way back.

/**
 * THE LIST: the system desks (an extension's, `systemDesks` in its manifest) that open as a popup, as the drawers always do.
 * A system desk not listed here (the Regency) switches desks as any desk does. Add an id here to make another special desk a popup.
 */
export const POPUP_SYSTEM_DESK_IDS: readonly string[] = ['browser.desk']

/** Whether desk `id` opens as a popup: every drawer, and the system desks of the list above. */
export function opensAsPopup(id: string, isDrawer: boolean): boolean {
  return isDrawer || POPUP_SYSTEM_DESK_IDS.includes(id)
}

/**
 * The desk below after a switch to `to`: a popup opened from a desk keeps that desk below; from another popup (one drawer to
 * another, the Browser to a drawer) the desk below stays the same, so only the popup's content changes; any other desk has none.
 */
export function underAfterSwitch(before: { active: string; under: string | undefined }, to: string, isPopup: (id: string) => boolean): string | undefined {
  if (!isPopup(to)) return undefined
  if (!isPopup(before.active)) return before.active
  return before.under
}

/** How one desk layer is shown: `inactive` hides it (visibility:hidden, the rules of a hidden place); `under` is the desk below a popup. */
export interface LayerState {
  inactive: boolean
  under: boolean
  /** Out of play (no keyboard, no pointer, its native views hidden): every layer but the one the person works in. */
  inert: boolean
}

/**
 * The state of the layer of desk `id`, with `active` the desk the person works in (the popup, while one is open) and `under`
 * the desk below it. The desk below is never `inactive`: it stays on screen behind the popup, only inert.
 */
export function layerState(id: string, active: string, under: string | undefined): LayerState {
  const on = id === active
  const below = !on && id === under
  return { inactive: !on && !below, under: below, inert: !on }
}

/** The popup's header: the way back (with the name of the desk below), the special desk's name, and the key that closes. */
export interface PopupHeadText {
  back: string
  backTitle: string
  name: string
  key: string
}

export function popupHeadText(underName: string, name: string): PopupHeadText {
  return { back: `‹ ${underName}`, backTitle: `Voltar para ${underName} (Esc)`, name, key: 'Esc' }
}

/**
 * Whether an Esc closes the open popup. Esc belongs to whatever has it first: a dialog, a menu, the builder mode, the quick view,
 * and, inside the popup, the content (a terminal: Claude interrupts with it; an editor, a field): there it never closes, as in the
 * quick view (peek-rules.ts peekEscAction). On the popup's chrome (its header, a tab strip, an empty frame) or with nothing
 * focused, it closes. A modifier makes it another key.
 */
export interface PopupEscInput {
  open: boolean
  /** Somebody took the key already (defaultPrevented), or a dialog, a menu or the quick view is up. */
  taken: boolean
  modifiers: boolean
  /** Where the key landed: the popup's content, its chrome, or somewhere else of the window (a side pad, the toolbar). */
  at: 'content' | 'chrome' | 'none' | 'elsewhere'
}

export function popupEscCloses(input: PopupEscInput): boolean {
  if (!input.open || input.taken || input.modifiers) return false
  return input.at === 'chrome' || input.at === 'none'
}
