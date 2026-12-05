// The note's boxes (app/renderer/note-panel.ts): the language box (note-language.ts) and the outline (note-outline.ts) share
// this frame, in the language of the quick sessions menu (quick-menu.ts): a head (a title and a hint at its right), a filter
// field, and a list of rows, each with a dot (marked on the row in force), a label and a dim hint at the right.
//
// The box owns its keys while it has the focus: type to filter, Up/Down (wrapping) move, Enter picks the row the keys are on,
// Esc leaves. A click elsewhere in the window closes it, except on the strip button that opens it (that button toggles).
// A pinned box is a column of the pane rather than a box over it: neither a click outside nor Esc hides it.

/** An element with its class and, optionally, its text. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

export interface NoteBoxOptions {
  /** The class of this box beside the shared `nb-box` (its place and width, note.css). */
  className: string
  /** The title in the head (also the dialog's accessible name). */
  title: string
  placeholder: string
  filterLabel: string
  /** The `data-action` of the strip button that opens the box: a press on it is not a click outside. */
  opener: string
  /** The query changed: the owner draws the rows again. */
  onFilter(): void
  /** Esc, or a close: the keyboard goes back to the editor. */
  onLeave(): void
  /**
   * The box holds controls instead of a list of rows (note-prefs-box.ts): no filter field, and Esc is the only key it takes
   * (Enter and the arrows stay with the focused control). The owner fills `list` itself.
   */
  form?: boolean
}

/** A row of the list: its button and what choosing it does. */
export interface NoteBoxRow { button: HTMLButtonElement; pick(): void }

export class NoteBox {
  readonly root: HTMLElement
  readonly head: HTMLElement
  readonly title: HTMLElement
  /** The hint at the right of the head. */
  readonly hint: HTMLElement
  readonly filter: HTMLInputElement
  readonly list: HTMLElement
  /** A column of the pane (the outline beside the text): a click outside and Esc do not hide it. */
  pinned = false
  private readonly opts: NoteBoxOptions
  private rows: NoteBoxRow[] = []
  /** The row the keys are on, among the rows drawn. */
  private at = 0
  /** The window-wide click-away listener: the document holds it (and through it the owner) until dispose. */
  private readonly onOutside: (ev: PointerEvent) => void

  constructor(opts: NoteBoxOptions) {
    this.opts = opts
    this.root = el('div', `nb-box ${opts.className}`)
    this.root.hidden = true
    this.root.setAttribute('role', 'dialog')
    this.root.setAttribute('aria-label', opts.title)
    this.head = el('div', 'nb-head')
    this.title = el('b', 'nb-title', opts.title)
    this.hint = el('span', 'nb-hint')
    this.head.append(this.title, this.hint)
    this.filter = el('input', 'nb-filter')
    this.filter.type = 'text'
    this.filter.placeholder = opts.placeholder
    this.filter.autocomplete = 'off'
    this.filter.spellcheck = false
    this.filter.setAttribute('aria-label', opts.filterLabel)
    this.list = el('div', 'nb-list')
    this.list.setAttribute('role', 'listbox')
    if (opts.form) this.root.append(this.head, this.list)
    else this.root.append(this.head, this.filter, this.list)
    this.filter.addEventListener('input', () => { this.at = 0; this.opts.onFilter() })
    this.root.addEventListener('keydown', ev => this.onKey(ev as KeyboardEvent))
    // Capture: a click anywhere else in the window closes the box (a click inside it, or on the button that opens it, does not).
    this.onOutside = ev => {
      if (this.root.hidden || this.pinned || !(ev.target instanceof Node) || this.root.contains(ev.target)) return
      if (ev.target instanceof Element && ev.target.closest(`[data-action="${opts.opener}"]`)) return
      this.close()
    }
    document.addEventListener('pointerdown', this.onOutside, true)
  }

  /** Removes the document listener; the box is not used again after it. */
  dispose(): void { document.removeEventListener('pointerdown', this.onOutside, true) }

  get isOpen(): boolean { return !this.root.hidden }

  /** What the filter holds. */
  get query(): string { return this.filter.value }

  /** Shows the box with an empty filter; the owner draws the rows, then `focusFilter` gives it the keys. */
  show(): void {
    this.filter.value = ''
    this.at = 0
    this.root.hidden = false
  }

  focusFilter(): void { this.filter.focus() }

  /** Hides the box without a word to the owner. */
  hide(): void { this.root.hidden = true }

  /** Hides the box and gives the keyboard back. */
  close(): void {
    if (this.root.hidden) return
    this.root.hidden = true
    this.opts.onLeave()
  }

  /** A row: the dot, the label and the hint; `here` marks the row in force. */
  row(label: string, hint: string, here: boolean, extra = ''): HTMLButtonElement {
    const button = el('button', `nb-row${extra ? ` ${extra}` : ''}${here ? ' here' : ''}`)
    button.type = 'button'
    button.tabIndex = -1
    button.setAttribute('role', 'option')
    button.title = label
    button.append(el('span', 'nb-dot'), el('span', 't', label), el('span', 'n', hint))
    return button
  }

  /** Puts the rows in the list (`empty` when there are none) with the keys on row `at`; a click on a row picks it. */
  setRows(rows: NoteBoxRow[], empty: string, at = this.at): void {
    for (const r of rows) r.button.addEventListener('click', () => r.pick())
    this.rows = rows
    this.at = Math.min(Math.max(0, at), Math.max(0, rows.length - 1))
    this.list.replaceChildren(...(rows.length ? rows.map(r => r.button) : [el('div', 'nb-empty', empty)]))
    this.markKeyRow()
  }

  private markKeyRow(): void {
    this.rows.forEach((r, i) => {
      r.button.classList.toggle('kb', i === this.at)
      r.button.setAttribute('aria-selected', String(i === this.at))
    })
    this.rows[this.at]?.button.scrollIntoView?.({ block: 'nearest' })
  }

  private onKey(ev: KeyboardEvent): void {
    if (ev.isComposing) return
    // The box owns its keys: the app's shortcuts and the editor never see them while it has the focus.
    if (ev.key === 'Escape') {
      ev.preventDefault(); ev.stopPropagation()
      if (this.pinned) this.opts.onLeave()
      else this.close()
      return
    }
    if (this.opts.form) return
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault(); ev.stopPropagation()
      const n = this.rows.length
      if (n) this.at = (this.at + (ev.key === 'ArrowDown' ? 1 : n - 1)) % n
      this.markKeyRow()
    } else if (ev.key === 'Enter') {
      ev.preventDefault(); ev.stopPropagation()
      this.rows[this.at]?.pick()
    }
  }
}
