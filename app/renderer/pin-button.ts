// The one drawer of a pin: a button of the strip on top of a surface's menu (main.ts menuStrip) and of an action bar
// (action-bar.ts), which is that same strip taken to the header of a thing. The look of a pin is its mode (the theme's
// colors, styles.css `.pin-<mode>`) and whether its label shows; a pin without an icon always shows its label.
import { pinTip } from '../shared/actions/bar.ts'
import type { PinMode } from '../shared/actions/schema.ts'
import { icon, ICON_NAMES, type IconName } from './icons.ts'

export interface PinView {
  label: string
  icon?: string
  /** A character drawn as the icon (an emoji), for an action whose picture is not one of the app's icons. */
  glyph?: string
  mode: PinMode
  text: boolean
  /** A pinned group: a caret beside it, and the click opens its submenu. */
  isGroup: boolean
  danger?: boolean
  disabled?: boolean
  checked?: boolean
  /** The keys that do the same ("Ctrl+W"): the tooltip names them after the label. */
  hint?: string
  /** The tooltip's words in place of the label, when the label alone does not say the reach. */
  tip?: string
}

export { pinTip }

/** The character of a row drawn as its icon (a pin's, a menu row's): in the colors of the theme, with the emoji font. */
export function glyphMark(glyph: string, className: string): HTMLSpanElement {
  const g = document.createElement('span')
  g.className = className
  g.setAttribute('aria-hidden', 'true')
  g.textContent = glyph
  return g
}

/** Whether the app draws this icon: a pin whose icon it does not have is always its text. */
export function hasPinIcon(name: string | undefined): boolean {
  return name !== undefined && (ICON_NAMES as readonly string[]).includes(name)
}

/** A pin's button. `className`: the classes of the host (the bar's `ab-act`). The click does not reach the host.
 * `onMenu`: the pin's own menu on the right button (page coordinates of the click). */
export function pinButton(p: PinView, onClick: (button: HTMLButtonElement) => void, className = '', onMenu?: (button: HTMLButtonElement, x: number, y: number) => void): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.draggable = false
  b.className = `pin pin-${p.mode}${className ? ` ${className}` : ''}`
  b.dataset.mode = p.mode
  b.title = pinTip(p.label, p.hint, p.tip)
  b.setAttribute('aria-label', p.label)
  b.disabled = !!p.disabled
  if (p.danger) b.classList.add('danger')
  if (p.checked !== undefined) b.setAttribute('aria-pressed', String(!!p.checked))
  if (p.isGroup) b.setAttribute('aria-haspopup', 'menu')
  const known = hasPinIcon(p.icon)
  const glyph = !known && p.glyph !== undefined && p.glyph !== ''
  if (known) b.append(icon(p.icon as IconName))
  else if (glyph) b.append(glyphMark(p.glyph!, 'pin-glyph'))
  const text = p.text || !(known || glyph)
  b.dataset.text = String(text)
  if (text) { const t = document.createElement('span'); t.className = 'pin-text'; t.textContent = p.label.replace(/…$/, ''); b.append(t) }
  if (p.isGroup) b.append(icon('caret-down', 'pin-caret'))
  b.addEventListener('click', ev => { ev.stopPropagation(); onClick(b) })
  // The right button opens the pin's own menu (its look, its side, "Desafixar") when the host offers one.
  if (onMenu) b.addEventListener('contextmenu', ev => { ev.preventDefault(); ev.stopPropagation(); onMenu(b, ev.clientX, ev.clientY) })
  return b
}
