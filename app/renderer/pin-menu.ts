// The pin's own menu: the right button on a pin of an action bar (action-bar.ts) or of a menu's strip (main.ts menuStrip)
// opens it. Its rows are shared/actions/pin-edit.ts pinMenuRows (by the surface's level); each choice is written by
// menu-state.ts, with the surface's preset when it has one, and the bar or the menu redraws from the echo. The menu itself
// is the app's context menu, drawn as given (no strip, no marks on its rows): main.ts hands it over with setPinMenuHost.
import { pinMenuRows, type Customization, type Pin, type PinInput, type PinMode } from '../shared/actions/index.ts'
import { icon, type IconName } from './icons.ts'
import { applyMark, applyPin } from './menu-state.ts'
import { glyphMark, hasPinIcon } from './pin-button.ts'

export interface PinMenuItem {
  id: string
  /** An icon name; '' draws none (a mode row shows its sample in `lead` instead). */
  icon: string
  label: string
  run(): void
  checked?: boolean
  disabled?: boolean
  /** Drawn between the icon and the label: the mode's sample. */
  lead?: HTMLElement
}
export type PinMenuEntry = PinMenuItem | 'sep'

/** Shows the menu at (x, y) (page coordinates); `opener` gets the focus back. */
export type PinMenuHost = (x: number, y: number, entries: PinMenuEntry[], opener?: HTMLElement) => void

let host: PinMenuHost | undefined
/** Called once by the page that owns the context menu (main.ts). */
export function setPinMenuHost(h: PinMenuHost | undefined): void { host = h }

/** The pin whose menu opens: where it is written and how it looks now. */
export interface PinMenuTarget {
  surface: string
  id: string
  pin: Pick<Pin, 'mode' | 'text' | 'side'> & Partial<Pick<Pin, 'menuSide'>>
  /** The side the pin's menu changes: the bar's `side` (default) or the menu strip's `menuSide`. */
  sideField?: 'side' | 'menuSide'
  icon?: string
  /** The character the action is drawn by when it has no icon (ext-api.ts ContextMenuItem.glyph): it counts as an icon. */
  glyph?: string
  /** What the level of the surface lets the person change. */
  customization: Customization
  /** The app's pins for the surface (shared/actions/preset.ts), when it has them. */
  preset?: readonly PinInput[]
}

/** A mode's sample: the pin in miniature, in the mode's colors (its icon, or "Aa" for an action without one). */
function sample(mode: PinMode, name: string | undefined, glyph?: string): HTMLElement {
  const s = document.createElement('span')
  s.className = `pin pin-${mode} pin-sample`
  s.setAttribute('aria-hidden', 'true')
  if (hasPinIcon(name)) s.append(icon(name as IconName))
  else if (glyph) s.append(glyphMark(glyph, 'pin-glyph'))
  else s.textContent = 'Aa'
  return s
}

/** The pin's menu as entries; empty when the level offers nothing (`fixo`). */
export function pinMenuEntries(t: PinMenuTarget): PinMenuEntry[] {
  const withIcon = hasPinIcon(t.icon) || !!t.glyph
  return pinMenuRows(t.customization, t.pin, withIcon, t.sideField).map((r): PinMenuEntry => {
    if (r === 'sep') return 'sep'
    switch (r.kind) {
      case 'mode': return { id: r.id, icon: '', label: r.label, checked: r.checked, lead: sample(r.mode, t.icon, t.glyph), run: () => { void applyPin(t.surface, t.id, { mode: r.mode }, t.preset) } }
      case 'text': return { id: r.id, icon: 'text-aa', label: r.label, checked: r.checked, disabled: r.disabled, run: () => { void applyPin(t.surface, t.id, { text: !t.pin.text }, t.preset) } }
      case 'side': return { id: r.id, icon: r.side === 'left' ? 'arrow-line-left' : 'arrow-line-right', label: r.label, checked: r.checked, run: () => { void applyPin(t.surface, t.id, { [t.sideField ?? 'side']: r.side }, t.preset) } }
      case 'unpin': return { id: r.id, icon: 'push-pin', label: r.label, run: () => { void applyMark(t.surface, t.id, 'pin', t.preset) } }
    }
  })
}

/** Opens the pin's menu; false when the level offers no row (nothing opens). */
export function openPinMenu(x: number, y: number, opener: HTMLElement | undefined, t: PinMenuTarget): boolean {
  const entries = pinMenuEntries(t)
  if (!host || entries.length === 0) return false
  host(x, y, entries, opener)
  return true
}
