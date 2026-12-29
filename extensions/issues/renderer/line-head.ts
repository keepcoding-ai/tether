// The head of an item's line, the same for a question, a deliverable, a task, a topic and a block of "O que impede": the chevron, the mark,
// the words, and the end of the line. Of an item with content it is a button that folds it; of one without, the same columns in a
// plain element, which still takes the keyboard. It has no listener: the list reads `data-fold-item`.
import { icon } from '../../../app/renderer/icons.ts'
import { WITH_YOU } from '../words.ts'
import type { LineEnd, LinePart } from './view-rules.ts'

const span = (className: string, ...children: (Node | string)[]): HTMLElement => {
  const e = document.createElement('span')
  e.className = className
  e.append(...children)
  return e
}

/** "com você", with its dot. `heard`: what only a screen reader hears before it. */
export function withYou(heard = '', text = WITH_YOU): HTMLElement {
  return span('is-you', ...(heard ? [span('is-vh', heard)] : []), text)
}

export function endNodes(end: LineEnd): HTMLElement[] {
  const out: HTMLElement[] = []
  if (end.due) out.push(span(`is-due ${end.due.tone}`, end.due.text))
  if (end.count) out.push(span(end.count.full ? 'is-n-of full' : 'is-n-of', end.count.text))
  if (end.you) out.push(withYou(end.you.heard))
  if (end.word) {
    const w = span(end.word.tone ? `is-w ${end.word.tone}` : 'is-w', end.word.text)
    if (end.word.tip) w.title = end.word.tip
    out.push(w)
  }
  return out
}

/** The line of a folded section: only the words of its item give way when it does not fit. */
export function lineNodes(parts: readonly LinePart[]): HTMLElement[] {
  return parts.map((p) => (p.kind === 'you' ? withYou('', p.text) : span(p.kind === 'warn' ? 'is-due blocked' : p.kind === 'text' ? 'is-sl-t' : 'is-sl-n', p.text)))
}

export class LineHead {
  /** What takes the keyboard for the item. */
  el: HTMLElement
  readonly mark = span('is-im')
  readonly title: HTMLElement
  private readonly car = span('is-ic')
  private readonly end = span('is-ie')
  private key: string | undefined
  private shut: boolean | undefined
  private endSig = '[]'

  constructor(title: HTMLElement = span('')) {
    title.classList.add('is-ti')
    this.title = title
    this.end.hidden = true
    this.el = this.build(undefined)
  }

  /** The key it folds by, or none. A head that starts or stops folding is another element: it takes the place, the Tab stop and the keyboard of the one it was. */
  folds(key: string | undefined, host: HTMLElement): void {
    if (key === this.key) return
    const was = this.el
    const held = was.contains(document.activeElement)
    this.key = key
    this.shut = undefined
    this.el = this.build(key)
    this.el.tabIndex = was.tabIndex
    if (host.contains(was)) { host.insertBefore(this.el, was); was.remove() }
    if (held) this.el.focus({ preventScroll: true })
  }

  /** How it stands. `tip`: the words whole, for a folded line that cuts them. */
  paint(shut: boolean, tip: string): void {
    const title = shut && this.key !== undefined ? tip : ''
    if (this.el.title !== title) this.el.title = title
    if (this.shut === shut) return
    this.shut = shut
    if (this.key === undefined) return
    this.el.setAttribute('aria-expanded', String(!shut))
    this.car.replaceChildren(icon(shut ? 'caret-right' : 'caret-down', 'is-car'))
  }

  paintEnd(end: LineEnd): void {
    const sig = JSON.stringify(end)
    if (sig === this.endSig) return
    this.endSig = sig
    const nodes = endNodes(end)
    this.end.hidden = nodes.length === 0
    this.end.replaceChildren(...nodes)
  }

  private build(key: string | undefined): HTMLElement {
    const el = document.createElement(key === undefined ? 'div' : 'button')
    el.className = 'is-ih'
    el.dataset.line = ''
    el.tabIndex = -1
    if (key !== undefined) { (el as HTMLButtonElement).type = 'button'; el.dataset.foldItem = key } else this.car.replaceChildren()
    el.append(this.car, this.mark, this.title, this.end)
    return el
  }
}
