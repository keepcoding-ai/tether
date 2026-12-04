// The note's find bar (app/renderer/note-panel.ts): a floating box at the top right of the editor, over the text, with the
// field, the count ("3 de 12"), the case switch and the previous / next / close buttons. It looks through a provider, a
// small interface the engine of the tab implements (the markdown editor's, md-editor/find.ts, today), so another engine
// can be plugged in later without redoing the bar.
//
// The bar owns its keys while the field has the focus: type to search (after a short pause), Enter / Shift+Enter (and F3 /
// Shift+F3, which the key table sends as note commands) move through the matches, Esc closes and gives the keyboard back to
// the editor. The query and the case switch are remembered for the next time the bar opens.
import { setIcon, type IconName } from './icons.ts'
import { el } from './note-box.ts'

/** What the bar needs of an editor to search it. */
export interface FindProvider {
  /** Looks for `query` (literal) in the whole text, marks every match, makes the first from the cursor the current one; returns how many. */
  search(query: string, opts: { caseSensitive: boolean }): number
  /** Selects match `index` (the engine wraps it round) and shows it, without taking the keyboard. */
  goto(index: number): void
  /** Which match is the current one (-1: none). */
  current(): number
  /** How many matches there are now (they follow the edits). */
  count(): number
  /** The text selected in the editor ('' for a cursor). */
  selection(): string
  /** Takes the marks away; the selection stays where it is. */
  clear(): void
}

export interface NoteFindHost {
  /** The provider of the tab's editor now; undefined when the tab has none to search (the bar does nothing). */
  provider(): FindProvider | undefined
  /** The keyboard goes back to the editor. */
  focusEditor(): void
}

/** The pause between a keystroke in the field and the search (a long text is not searched per keystroke). */
export const FIND_DELAY_MS = 120
/** Below this width of the pane the bar is compact: the field gives way and the count reads "3/12". */
export const FIND_NARROW_WIDTH = 440

/** What the count says: "3 de 12", "Sem resultados" when there is a query and no match, nothing for an empty query. */
export function findCountText(query: string, count: number, current: number, narrow: boolean): string {
  if (!query) return ''
  if (!count) return 'Sem resultados'
  return narrow ? `${current + 1}/${count}` : `${current + 1} de ${count}`
}

/** What a test reads of the bar. */
export interface NoteFindSnapshot { open: boolean; query: string; count: string; none: boolean; caseSensitive: boolean; narrow: boolean }

export class NoteFind {
  readonly root: HTMLElement
  readonly input: HTMLInputElement
  private readonly counter: HTMLElement
  private readonly caseButton: HTMLButtonElement
  private readonly host: NoteFindHost
  private caseSensitive = false
  private narrow = false
  private timer: ReturnType<typeof setTimeout> | undefined
  /** The query of the last search made (the field may be ahead of it by the pause). */
  private searched = ''

  constructor(host: NoteFindHost) {
    this.host = host
    this.root = el('div', 'nf-bar')
    this.root.hidden = true
    this.root.setAttribute('role', 'search')
    this.root.setAttribute('aria-label', 'Localizar na nota')
    const glass = el('span', 'nf-icon')
    glass.setAttribute('aria-hidden', 'true')
    setIcon(glass, 'magnifying-glass')
    this.input = el('input', 'nf-input')
    this.input.type = 'text'
    this.input.placeholder = 'Localizar'
    this.input.autocomplete = 'off'
    this.input.spellcheck = false
    this.input.setAttribute('aria-label', 'Localizar')
    this.counter = el('span', 'nf-count')
    this.counter.setAttribute('aria-live', 'polite')
    this.counter.setAttribute('role', 'status')
    const sep = el('span', 'nf-sep')
    sep.setAttribute('aria-hidden', 'true')
    this.caseButton = el('button', 'nf-btn nf-case', 'Aa')
    this.caseButton.type = 'button'
    this.caseButton.title = 'Diferenciar maiúsculas'
    this.caseButton.setAttribute('aria-label', 'Diferenciar maiúsculas')
    this.caseButton.setAttribute('aria-pressed', 'false')
    const prev = this.button('nf-prev', 'caret-up', 'Resultado anterior (Shift+Enter)', 'Resultado anterior')
    const next = this.button('nf-next', 'caret-down', 'Próximo resultado (Enter)', 'Próximo resultado')
    const close = this.button('nf-close', 'x', 'Fechar (Esc)', 'Fechar')
    this.root.append(glass, this.input, this.counter, sep, this.caseButton, prev, next, close)

    this.input.addEventListener('input', () => this.schedule())
    this.input.addEventListener('keydown', ev => this.onKey(ev as KeyboardEvent))
    this.caseButton.addEventListener('click', () => {
      this.caseSensitive = !this.caseSensitive
      this.paintCase()
      this.runNow()
      this.input.focus()
    })
    prev.addEventListener('click', () => { this.step(-1); this.input.focus() })
    next.addEventListener('click', () => { this.step(1); this.input.focus() })
    close.addEventListener('click', () => this.close())
  }

  private button(cls: string, icon: IconName, title: string, label: string): HTMLButtonElement {
    const b = el('button', `nf-btn ${cls}`)
    b.type = 'button'
    b.title = title
    b.setAttribute('aria-label', label)
    setIcon(b, icon)
    return b
  }

  get isOpen(): boolean { return !this.root.hidden }

  /**
   * Opens the bar (Ctrl+F), or gives the field the keyboard when it is open. A selection on a single line goes into the field
   * (but the match the last search left selected keeps the text the person typed, whatever its case); the field's text is selected.
   */
  open(): void {
    const provider = this.host.provider()
    if (!provider) return
    const wasOpen = this.isOpen
    if (!wasOpen) {
      const picked = provider.selection()
      if (picked && !/[\r\n]/.test(picked) && picked.toLowerCase() !== this.input.value.toLowerCase()) this.input.value = picked
      this.root.hidden = false
      this.syncStrip()
      this.paintCase()
    }
    this.input.focus()
    this.input.select()
    if (!wasOpen) this.runNow()
  }

  /** Closes the bar: the marks go, the selection stays on the last current match, the keyboard goes back to the editor. */
  close(): void {
    if (!this.isOpen) return
    this.hide()
    this.host.focusEditor()
  }

  /** Closes the bar without a word to the editor (its engine is going away, or the tab stopped being markdown). */
  hide(): void {
    this.cancel()
    if (!this.isOpen) return
    this.root.hidden = true
    this.syncStrip()
    this.searched = ''
    this.host.provider()?.clear()
  }

  /** Enter, F3: the next match, round to the first after the last. */
  next(): void { this.step(1) }

  /** Shift+Enter, Shift+F3: the previous match, round to the last before the first. */
  prev(): void { this.step(-1) }

  /** The text changed under the bar: the matches were found again by the engine; the count follows. */
  refresh(): void {
    if (this.isOpen) this.paint()
  }

  /** The pane's width was measured: a narrow pane gets the compact bar. */
  setWidth(width: number): void {
    const narrow = width < FIND_NARROW_WIDTH
    if (narrow === this.narrow) return
    this.narrow = narrow
    this.root.classList.toggle('narrow', narrow)
    this.syncStrip()
    this.paint()
  }

  /** In a narrow pane the open bar is a strip at the top of the editor's host and the editor gives it the room (note.css `.find-strip`). */
  private syncStrip(): void {
    const strip = this.narrow && this.isOpen
    this.root.classList.toggle('strip', strip)
    this.root.parentElement?.classList.toggle('find-strip', strip)
  }

  snapshot(): NoteFindSnapshot {
    return { open: this.isOpen, query: this.input.value, count: this.counter.textContent ?? '', none: this.root.classList.contains('none'), caseSensitive: this.caseSensitive, narrow: this.narrow }
  }

  dispose(): void {
    this.cancel()
    this.root.remove()
  }

  private onKey(ev: KeyboardEvent): void {
    if (ev.isComposing) return
    // The bar owns its keys while the field has the focus: the app's shortcuts and the editor never see these.
    if (ev.key === 'Escape') {
      ev.preventDefault(); ev.stopPropagation()
      this.close()
    } else if (ev.key === 'Enter') {
      ev.preventDefault(); ev.stopPropagation()
      this.flush()
      this.step(ev.shiftKey ? -1 : 1)
    }
  }

  private schedule(): void {
    this.cancel()
    this.timer = setTimeout(() => { this.timer = undefined; this.runNow() }, FIND_DELAY_MS)
  }

  private cancel(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined }
  }

  /** A search the pause still owes is made now. */
  private flush(): void {
    if (this.timer) this.runNow()
  }

  /** Searches for the field's text and shows the first match from the cursor. */
  private runNow(): void {
    this.cancel()
    const provider = this.host.provider()
    if (!provider || !this.isOpen) return
    this.searched = this.input.value
    const count = provider.search(this.searched, { caseSensitive: this.caseSensitive })
    if (count > 0) provider.goto(provider.current())
    this.paint()
  }

  private step(by: 1 | -1): void {
    const provider = this.host.provider()
    if (!provider || !this.isOpen) return
    const n = provider.count()
    if (!n) return
    const at = provider.current()
    provider.goto(at < 0 ? (by > 0 ? 0 : n - 1) : (at + by + n) % n)
    this.paint()
  }

  private paint(): void {
    const provider = this.host.provider()
    const count = provider?.count() ?? 0
    const query = this.searched
    this.counter.textContent = findCountText(query, count, provider?.current() ?? -1, this.narrow)
    this.root.classList.toggle('none', !!query && count === 0)
  }

  private paintCase(): void {
    this.caseButton.setAttribute('aria-pressed', String(this.caseSensitive))
    this.caseButton.classList.toggle('on', this.caseSensitive)
  }
}
