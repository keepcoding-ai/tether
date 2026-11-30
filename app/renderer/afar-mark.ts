// The phone icon a tab wears while its pane is seen or typed into from afar (afar-rules.ts), the same on every kind of tab.
// Icon only: the tab keeps its name readable; the whole sentence is the tooltip and the accessible name (the Regency's line
// carries the words, where there is room). "Typing" is the attention colour and a pulse (styles.css).
import { icon } from './icons.ts'
import { afarBadge, type AfarBadge, type AfarFact } from './afar-rules.ts'

export interface AfarMark {
  readonly element: HTMLElement
  /** Paints the mark for `afar` at `now`; returns the badge shown, or undefined when hidden. */
  paint(afar: AfarFact | undefined, now: number): AfarBadge | undefined
  /** Paints a badge already read (afarBadge); undefined hides the mark. */
  show(badge: AfarBadge | undefined): void
}

export function createAfarMark(): AfarMark {
  const element = document.createElement('span')
  element.className = 'afar-mark'
  element.hidden = true
  element.setAttribute('role', 'img')
  element.append(icon('device-mobile'))
  const show = (badge: AfarBadge | undefined): void => {
    if (element.hidden !== !badge) element.hidden = !badge
    const kind = badge?.kind ?? ''
    if ((element.dataset.kind ?? '') !== kind) { if (kind) element.dataset.kind = kind; else delete element.dataset.kind }
    if (badge) {
      if (element.title !== badge.tip) element.title = badge.tip
      if (element.getAttribute('aria-label') !== badge.tip) element.setAttribute('aria-label', badge.tip)
    }
  }
  return {
    element,
    show,
    paint(afar, now) {
      const badge = afarBadge(afar, now)
      show(badge)
      return badge
    },
  }
}
