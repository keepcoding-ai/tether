// The frame the pane's three document sections share (Corpo, Anexos, Atividades): a header with a fold caret, the title, a count,
// a hint and the section's own actions on the right, then the body, which the fold hides. The fold is the person's, kept while
// the pane lives; a section that has something to say (a conflict, a refusal) is never folded by an event.
import { el } from './dom.ts'
import { glyph } from './glyphs.ts'

export interface Section {
  element: HTMLElement
  /** Where the section's own buttons go (right of the header). */
  actions: HTMLElement
  /** The section's content. */
  body: HTMLElement
  /** The small number beside the title; undefined hides it. */
  setCount(n: number | undefined): void
  /** Folds or unfolds. */
  setOpen(open: boolean): void
  isOpen(): boolean
}

export function createSection(place: string, title: string, hint: string): Section {
  const element = el('section', `ef-ep-sec ef-ep-doc ${place}`)
  element.dataset.place = place
  const head = el('div', 'ef-ep-sec-h ef-ep-doc-h')
  const toggle = el('button', 'ef-ep-doc-fold')
  toggle.type = 'button'
  const caret = glyph('caret-down')
  const count = el('span', 'ef-ep-doc-n')
  count.hidden = true
  toggle.append(caret, el('h2', 'ef-ep-sec-t ef-ep-doc-t', title), count, el('span', 'ef-ep-doc-hint', hint))
  const actions = el('div', 'ef-ep-doc-acts')
  head.append(toggle, actions)
  const body = el('div', 'ef-ep-doc-b')
  element.append(head, body)
  let open = true
  const set = (o: boolean): void => {
    open = o
    element.classList.toggle('folded', !o)
    body.hidden = !o
    toggle.setAttribute('aria-expanded', String(o))
  }
  toggle.addEventListener('click', () => { set(!open) })
  set(true)
  return {
    element, actions, body,
    setCount(n) { count.hidden = n === undefined; if (n !== undefined) count.textContent = String(n) },
    setOpen: set,
    isOpen: () => open,
  }
}
