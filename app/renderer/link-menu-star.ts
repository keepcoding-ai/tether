// The stars of an address's link menu: one on each row that may be the plain click's default, the one in force filled, and the
// footer that names it. Picking a star moves the default in place (the menu stays open); nothing here reads the DOM.
import { icon } from './icons.ts'
import type { LinkMenuAction, LinkMenuRow } from './link-menu-rules.ts'
import { QUICK_VIEW_LONG, plainClickNote } from './link-menu-rules.ts'

export interface PlainClickStars {
  /** The star button of a row (its trail holds it beside the hint). */
  star(row: LinkMenuRow): HTMLElement
  /** The footer's text element, to draw in the menu's last line. */
  note: HTMLElement
}

/** `current` is the row in force (undefined: none, the plain click shows the quick view); `pick` saves the one the person chose. */
export function plainClickStars(current: LinkMenuAction | undefined, longs: ReadonlyMap<LinkMenuAction, string>, pick: (action: LinkMenuAction) => void): PlainClickStars {
  const buttons = new Map<LinkMenuAction, HTMLButtonElement>()
  const note = document.createElement('span')
  note.className = 'link-star-note'
  const paint = (): void => {
    for (const [action, b] of buttons) {
      const on = action === current
      b.replaceChildren(icon(on ? 'star-fill' : 'star'))
      b.classList.toggle('on', on)
      b.setAttribute('aria-pressed', String(on))
      b.title = on ? 'É o que o clique simples faz' : 'Usar no clique simples'
      b.setAttribute('aria-label', b.title)
    }
    note.textContent = plainClickNote(current === undefined ? QUICK_VIEW_LONG : longs.get(current) ?? '')
  }
  return {
    note,
    star: row => {
      const b = document.createElement('button')
      b.type = 'button'; b.tabIndex = -1; b.className = 'link-star'
      b.addEventListener('mousedown', ev => ev.stopPropagation())
      b.addEventListener('click', ev => { ev.stopPropagation(); current = row.action; pick(row.action); paint() })
      buttons.set(row.action, b)
      paint()
      return b
    },
  }
}
