// The chooser of a tag or of who directs, drawn inside the list's own place (never outside it): a title, a text box, and the rows
// with their state (all of them have it, only some do, none). It only draws what the pane tells it; the keys, the typing and the
// choosing are the pane's (one key listener and one input listener for the whole pane). Built when first opened, then only shown or
// hidden; the rows are redone only when what they say changes. No timer, no observer: the place is read once, when it opens (a
// gesture), before anything is written.
import { icon } from '../../../app/renderer/icons.ts'
import type { PickRow } from '../many-rules.ts'
import { el, setHidden } from './dom.ts'

export interface PickDraw { kind: 'tag' | 'owner' | 'desk'; title: string; sub: string; placeholder: string; rows: readonly PickRow[]; hl: number; query: string }

export class PickView {
  readonly element = el('section', 'bd-pk')
  private readonly list = el('div', 'bd-pkl')
  private readonly input = el('input', 'bd-pki')
  private readonly head = el('p', 'bd-pkh')
  private sig = ''
  private hl = -1

  constructor() {
    this.element.setAttribute('role', 'dialog')
    this.input.type = 'text'
    this.input.autocomplete = 'off'
    this.input.spellcheck = false
    this.list.setAttribute('role', 'listbox')
    this.element.hidden = true
    this.element.append(this.head, this.input, this.list)
  }

  get isOpen(): boolean { return !this.element.hidden }
  get field(): HTMLInputElement { return this.input }

  /** Opens next to `anchor`, inside `box`. Every read first, then the writes. */
  open(box: HTMLElement, anchor: HTMLElement | undefined, multi: boolean): void {
    const b = box.getBoundingClientRect()
    const a = anchor?.isConnected ? anchor.getBoundingClientRect() : undefined
    const w = Math.min(264, Math.max(180, b.width - 12))
    const left = a ? Math.max(6, Math.min(a.left - b.left, b.width - w - 6)) : 12
    const below = a ? b.bottom - a.bottom : b.height / 2
    const up = a !== undefined && below < 230 && a.top - b.top > below
    const s = this.element.style
    s.width = `${w}px`
    s.left = `${left}px`
    s.top = up || !a ? '' : `${Math.max(6, a.bottom - b.top + 3)}px`
    s.bottom = up && a ? `${b.bottom - a.top + 3}px` : ''
    if (!a) s.top = '24px'
    this.list.setAttribute('aria-multiselectable', String(multi))
    if (this.element.parentElement !== box) box.append(this.element)
    this.sig = ''
    this.input.value = ''
    setHidden(this.element, false)
  }

  close(): void {
    setHidden(this.element, true)
    this.sig = ''
    this.hl = -1
  }

  draw(d: PickDraw): void {
    const sig = JSON.stringify([d.kind, d.title, d.sub, d.rows, d.hl])
    if (sig === this.sig) return
    this.sig = sig
    this.element.setAttribute('aria-label', d.title)
    this.input.placeholder = d.placeholder
    this.input.setAttribute('aria-label', d.placeholder)
    if (this.input.value !== d.query) this.input.value = d.query
    const t = el('b', '', d.title)
    const sub = el('span', '', d.sub)
    this.head.replaceChildren(t, sub)
    const rows = d.rows.map((r, i) => {
      const b = el('button', `bd-pkr${i === d.hl ? ' hl' : ''}`)
      b.type = 'button'
      b.dataset.act = 'pkgo'
      b.dataset.n = String(i)
      b.setAttribute('role', 'option')
      b.setAttribute('aria-selected', String(r.on === 1))
      b.tabIndex = -1
      const c = el('span', `bd-pkc ${r.make ? 'mk' : r.on === 1 ? 'on' : r.on === 2 ? 'half' : ''}`)
      c.append(icon(r.make ? 'plus' : r.on === 2 ? 'minus' : 'check'))
      b.append(c)
      if (r.make) b.append(el('span', '', `Criar “${r.t}”`))
      else if (d.kind === 'owner') b.append(icon('robot'), el('span', '', r.t))
      else if (d.kind === 'desk') b.append(icon('monitor'), el('span', '', r.t))
      else b.append(el('span', 'bd-tag', r.t))
      if (r.on === 2) b.append(el('span', 'bd-dim', 'em algumas'))
      return b
    })
    this.list.replaceChildren(...(rows.length > 0 ? rows : [el('p', 'bd-dim bd-pkn', 'Nada com esse nome.')]))
    this.hl = d.hl
    const on = this.list.children[d.hl] as HTMLElement | undefined
    on?.scrollIntoView({ block: 'nearest' })
  }
}
