// What every section that folds has in common: the contract "all at once" is asked through, and the button that asks it.
import { icon } from '../../../app/renderer/icons.ts'

/** A section whose items fold: what the "fold all" buttons read and press. */
export interface Foldable {
  /** Something here folds. */
  hasFolds(): boolean
  anyOpen(): boolean
  foldAll(open: boolean): void
}

/** The "all at once" button of a section (`data-all=<section>`), still to be painted. */
export function allButton(section: string): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = 'is-all'
  b.dataset.all = section
  return b
}

/** Something open: the press folds; nothing open: it opens. `title`: the section it speaks of; absent, the whole issue. The icon is made again only when the way changes. */
export function paintAll(b: HTMLButtonElement, anyOpen: boolean, title?: string): void {
  const label = `${anyOpen ? 'Recolher' : 'Expandir'} tudo${title ? ` em ${title}` : ''}`
  if (b.title === label) return
  b.title = label
  b.setAttribute('aria-label', label)
  b.replaceChildren(icon(anyOpen ? 'arrows-in-line-vertical' : 'arrows-out-line-vertical'))
}
