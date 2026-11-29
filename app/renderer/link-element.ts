// The one link element of the app: every surface that shows a link asks for it here and the link is born with every gesture
// (link-gesture-rules.ts), the common opener (link-open.ts openLink) and the common menu (link-menu.ts showLinkMenu). The
// rule of gestures is pure and tested; this is the thin DOM over it. Exposed to the extensions as `ui.links.element`.
import { type LinkTarget, registeredKindOf } from '../shared/links.ts'
import type { ContextMenuRow } from './ext-api.ts'
import { type LinkAct, type LinkHow, hasOutside, linkEventPlan, linkGestureTip } from './link-gesture-rules.ts'
import { linkKindHandler } from './link-kinds.ts'
import { IS_MAC, type LinkOrigin, openLink } from './link-open.ts'
import { showLinkMenu } from './link-menu.ts'
import { linkCopyText } from './link-menu-rules.ts'

export interface LinkElementOptions {
  /** What the link shows; the target's own text when absent (its address or path, link-menu-rules.ts linkCopyText). */
  text?: string
  /** Text rendered to be read (a channel's speeches): a plain click opens too, as Ctrl+click does. */
  plainOpens?: boolean
  /** Where the link is: the pane it is in and the folder a relative path is read against. */
  origin?: Pick<LinkOrigin, 'slotId' | 'baseDir'>
  /** The tip; the gestures in one short line when absent. */
  title?: string
  /** Extra classes for the element, separated by spaces. */
  className?: string
  /**
   * Called before the link opens (never before its menu): false, or a promise of false, keeps it closed. The surface's own
   * check goes here (the channel asks before following a link whose text spells another address).
   */
  before?(how: LinkHow): boolean | Promise<boolean>
  /**
   * The surface's own rows, after the link's rows in its menu (a separator between): the channel's rows of managing an agent
   * (Emblema, remover do canal…). Read when the menu opens.
   */
  menuExtra?(): readonly ContextMenuRow[]
}

/**
 * The body of the pane holding an element: the content area of its tab group (dockview's `.dv-content-container`, the same in
 * a desk, a pad and the drawer). Undefined out of a tab (the quick view's card, a dialog): a preview from there is modal.
 */
export function paneAreaOf(el: Element): HTMLElement | undefined {
  return el.closest<HTMLElement>('.dv-content-container') ?? undefined
}

/** The `<a>` of a link, ready: every gesture, Enter, the menu and the tip. */
export function linkElement(target: LinkTarget, opts: LinkElementOptions = {}): HTMLAnchorElement {
  const a = document.createElement('a')
  a.className = opts.className ? `tether-link ${opts.className}` : 'tether-link'
  const registered = registeredKindOf(target)
  const kind = registered ? linkKindHandler(registered.kind) : undefined
  a.textContent = opts.text ?? (registered ? kind?.label?.(registered.id) : undefined) ?? linkCopyText(target) ?? ''
  // A kind of target no extension serves now (an effort with the efforts extension off): plain text, no gesture, no menu.
  if (registered && !kind) { a.classList.add('tether-link-inert'); return a }
  // No href: an anchor with one has gestures of its own (Shift+click opens a window, Alt+click downloads) that a click that is
  // not ours would set off. Without it the element needs its role and its place in the Tab order back.
  a.setAttribute('role', 'link')
  a.tabIndex = 0
  a.title = opts.title ?? linkGestureTip(IS_MAC, { plainOpens: opts.plainOpens === true, outside: hasOutside(target) })
  const origin: LinkOrigin = { ...opts.origin }
  const gesture = { mac: IS_MAC, plainOpens: opts.plainOpens === true }

  const run = (act: LinkAct, x: number, y: number): void => {
    // Read at the gesture: the element may have moved to another pane (a channel's view lent to the quick view) since it was made.
    const over = paneAreaOf(a)
    const here: LinkOrigin = over ? { ...origin, over } : origin
    if (act === 'menu') { showLinkMenu(x, y, target, here, opts.menuExtra?.()); return }
    const go = (): void => openLink(target, { ...here, how: act })
    if (!opts.before) { go(); return }
    void Promise.resolve(opts.before(act)).catch(() => false).then(ok => { if (ok) go() })
  }
  const on = (ev: MouseEvent): void => {
    const plan = linkEventPlan(ev, gesture)
    if (!plan.take || !plan.act) return
    ev.preventDefault()
    run(plan.act, ev.clientX, ev.clientY)
  }

  a.addEventListener('click', ev => { if (ev.button === 0) on(ev) })
  // The middle button: its press would start the system's autoscroll; its click is `auxclick`.
  a.addEventListener('mousedown', ev => { if (ev.button === 1) ev.preventDefault() })
  a.addEventListener('auxclick', ev => { if (ev.button === 1) on(ev) })
  // The menu by whatever brings it (the right button, the menu key, Ctrl+click on macOS).
  a.addEventListener('contextmenu', ev => { ev.preventDefault(); ev.stopPropagation(); run('menu', ev.clientX, ev.clientY) })
  a.addEventListener('keydown', ev => {
    if (ev.key !== 'Enter' || ev.ctrlKey || ev.altKey || ev.metaKey || ev.shiftKey) return
    ev.preventDefault()
    const r = a.getBoundingClientRect()
    run('open', r.left, r.bottom)
  })
  return a
}
