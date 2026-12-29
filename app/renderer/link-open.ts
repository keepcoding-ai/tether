// The single opener of a followed link, for every surface (terminal, note editor, markdown preview). The surfaces
// detect and classify through app/shared/links.ts and call openLink; what "opening" means is registered once by the
// app's core (main.ts): the browser for http(s), the Explorer for a folder, a file the way Ctrl+P opens it.
import { followLinkTip, isFollowModifier, type LinkTarget } from '../shared/links.ts'
import type { LinkHow } from './link-gesture-rules.ts'

export const IS_MAC = /Macintosh/.test(navigator.userAgent)
export const FOLLOW_LINK_TIP = followLinkTip(IS_MAC)
export const isModifierDown = (ev: MouseEvent | KeyboardEvent): boolean => isFollowModifier(ev, IS_MAC)

/** Where the link was followed: the pane it came from and the folder a relative path was read against. */
export interface LinkOrigin {
  slotId?: string
  baseDir?: string
  /** Open a file or a note beside the reference pane instead of in it ("Abrir ao lado"). */
  side?: boolean
  /** The menu row followed names this desk ("Abrir em guia" under "Nesta mesa"): the default desk does not take it. */
  thisDesk?: boolean
  /**
   * The follow is the app's own navigation (a row, card, button or menu item of its UI), not a link in content: placement as
   * always, never the default desk.
   */
  navigation?: boolean
  /** Older form of `how: 'peek'`, kept for the surfaces that still pass it. */
  peek?: boolean
  /**
   * How it opens (link-gesture-rules.ts): `open` (the default) in a tab; `peek` / `view` in the small / large quick view when
   * the target has one (link-preview-rules.ts), else in a tab; `external` outside the tether (an address in the system's
   * browser, a file in its default program, a folder in the file manager; a pane, channel or note has no outside: nothing).
   */
  how?: LinkHow
  /** A plain click on text rendered to be read: an address then opens the way the person starred (link-menu-rules.ts plainClickOf). */
  plain?: boolean
  /** The link is in a note: its file opens in the note's own group, in a pad too (a terminal's link from a pad goes to the Foco de Mesa instead; see `fileReferenceOf`). */
  fromNote?: true
  /** The link is in text rendered to be read, where a plain click opens it: its menu then draws the plain click's star (link-element.ts). */
  plainOpens?: boolean
  /**
   * The pane area the link was clicked in (linkElement finds it): `peek` / `view` dock the card over it, small at its top right
   * or large over its desk. Absent (a surface that does not know its pane), the card is the modal one.
   */
  over?: HTMLElement
}

/**
 * The body of the pane holding an element: the content area of its tab group (dockview's `.dv-content-container`, the same in
 * a desk, a pad and the drawer). Undefined out of a tab (the quick view's card, a dialog): a preview from there is modal.
 */
export function paneAreaOf(el: Element): HTMLElement | undefined {
  return el.closest<HTMLElement>('.dv-content-container') ?? undefined
}

/** An origin as the app's own link menu builds it (not part of the extensions' API): `asTab`, the row asked for a tab. */
export type AppLinkOrigin = LinkOrigin & { asTab?: boolean }

/** The way an origin asks a link to open (`how`, else the older `peek`, else `open`). */
export const howOf = (origin: LinkOrigin): LinkHow => origin.how ?? (origin.peek ? 'peek' : 'open')

/** Whether the peek modifier is down: Alt (Option on macOS), alone (Ctrl or Cmd with it is the follow gesture). */
export const isPeekModifier = (ev: MouseEvent | KeyboardEvent): boolean => ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey

/**
 * The pane whose tab group receives the file a link opens: the pane the link was clicked in, so the tab is born beside it where the
 * person is looking. A terminal in a pad is the exception (its files go to the Foco de Mesa, the reference dropped); a note in a pad
 * keeps it, the pad is where the note and the person are. Pure (unit-tested in test/unit/app.note-link-origin.test.ts).
 */
export function fileReferenceOf(origin: Pick<LinkOrigin, 'slotId' | 'fromNote'>, slotInPad: boolean): string | undefined {
  const slotId = origin.slotId
  if (!slotId) return undefined
  return slotInPad && origin.fromNote !== true ? undefined : slotId
}

type LinkHandler = (target: LinkTarget, origin: LinkOrigin) => void

let handler: LinkHandler | undefined

/** The core registers what opening a link means (once, at startup). */
export function setLinkHandler(fn: LinkHandler): void {
  handler = fn
}

/** Follows a link. An anchor is the surface's own business (the preview scrolls); `ignore` does nothing. */
export function openLink(target: LinkTarget, origin: LinkOrigin = {}): void {
  if (target.kind === 'ignore' || target.kind === 'anchor') return
  if (!handler) { console.warn('links: no handler registered'); return }
  handler(target, origin)
}
