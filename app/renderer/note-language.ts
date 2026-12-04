// The note's language box (app/renderer/note-panel.ts): opened by the strip's language chip or by the command
// `note.language`, anchored under the strip inside the pane, in the language of the quick sessions menu (quick-menu.ts):
// a head ("Linguagem" and how the language was decided), a filter field with the focus, and a list of rows with a dot on
// the one in force. The first row is "Detectar pelo nome do arquivo" (the choice that follows the file name, with the
// language it gives beside it); the others are the languages the app registers.
//
// The box only draws and reports a choice: the panel changes the language. Keys: type to filter, Up/Down (wrapping)
// move, Enter chooses, Esc closes and gives the keyboard back to the editor; a click outside closes without a choice.
import { languageChoices, languageName } from '../shared/notes.ts'

export interface NoteLanguageHost {
  /** A row was chosen: a language id, or undefined for "Detectar pelo nome do arquivo". The box is already closed. */
  choose(id: string | undefined): void
  /** The box closed (with or without a choice): the keyboard goes back to the editor. */
  closed(): void
}

/** What the box shows when it opens. */
export interface NoteLanguageState {
  /** The language in force. */
  current: string
  /** The language the file's name gives. */
  detected: string
  /** The person chose the language (it does not follow the name). */
  manual: boolean
  /** The ids of the languages the app registers. */
  registered: readonly string[]
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

export class NoteLanguageBox {
  readonly root: HTMLElement
  private readonly host: NoteLanguageHost
  private readonly how: HTMLElement
  private readonly filter: HTMLInputElement
  private readonly list: HTMLElement
  private state: NoteLanguageState | undefined
  /** The row the keys are on, among the rows drawn. */
  private at = 0
  private rows: Array<{ id: string | undefined; button: HTMLButtonElement }> = []

  constructor(host: NoteLanguageHost) {
    this.host = host
    this.root = el('div', 'nl-box')
    this.root.hidden = true
    this.root.setAttribute('role', 'dialog')
    this.root.setAttribute('aria-label', 'Linguagem')
    const head = el('div', 'nl-head')
    this.how = el('span', 'nl-how')
    head.append(el('b', 'nl-title', 'Linguagem'), this.how)
    this.filter = el('input', 'nl-filter')
    this.filter.type = 'text'
    this.filter.placeholder = 'Filtrar linguagens…'
    this.filter.autocomplete = 'off'
    this.filter.spellcheck = false
    this.filter.setAttribute('aria-label', 'Filtrar linguagens')
    this.list = el('div', 'nl-list')
    this.list.setAttribute('role', 'listbox')
    this.root.append(head, this.filter, this.list)
    this.filter.addEventListener('input', () => { this.at = 0; this.paint() })
    this.root.addEventListener('keydown', ev => this.onKey(ev))
    // Capture: a click anywhere else in the window closes the box (a click inside it, or on the chip that opens it, does not).
    document.addEventListener('pointerdown', ev => {
      if (this.root.hidden || !(ev.target instanceof Node) || this.root.contains(ev.target)) return
      if (ev.target instanceof Element && ev.target.closest('[data-action="language"]')) return
      this.close()
    }, true)
  }

  get isOpen(): boolean { return !this.root.hidden }

  open(state: NoteLanguageState): void {
    this.state = state
    this.filter.value = ''
    this.at = 0
    this.root.hidden = false
    this.paint()
    this.filter.focus()
  }

  /** Closes the box and gives the keyboard back. */
  close(): void {
    if (this.root.hidden) return
    this.root.hidden = true
    this.host.closed()
  }

  private paint(): void {
    const s = this.state
    if (!s) return
    this.how.textContent = s.manual ? 'escolhida por você' : 'detectada pelo nome'
    const q = this.filter.value
    const rows: Array<{ id: string | undefined; label: string; hint: string; here: boolean }> = []
    if (!q.trim()) rows.push({ id: undefined, label: 'Detectar pelo nome do arquivo', hint: languageName(s.detected), here: !s.manual })
    for (const id of languageChoices(s.registered, q)) rows.push({ id, label: languageName(id), hint: '', here: s.manual && id === s.current })
    this.at = Math.min(this.at, Math.max(0, rows.length - 1))
    this.rows = rows.map(r => {
      const button = el('button', `nl-row${r.here ? ' here' : ''}`)
      button.type = 'button'
      button.tabIndex = -1
      button.setAttribute('role', 'option')
      button.setAttribute('aria-selected', String(r.here))
      if (r.id !== undefined) button.dataset.language = r.id
      else button.dataset.language = ''
      button.append(el('span', 'nl-dot'), el('span', 't', r.label), el('span', 'n', r.hint))
      button.addEventListener('click', () => this.pick(r.id))
      return { id: r.id, button }
    })
    this.list.replaceChildren(...(this.rows.length ? this.rows.map(r => r.button) : [el('div', 'nl-empty', 'Nenhuma linguagem com esse nome.')]))
    this.markKeyRow()
  }

  private markKeyRow(): void {
    this.rows.forEach((r, i) => r.button.classList.toggle('kb', i === this.at))
    this.rows[this.at]?.button.scrollIntoView?.({ block: 'nearest' })
  }

  private pick(id: string | undefined): void {
    if (this.root.hidden) return
    this.root.hidden = true
    this.host.choose(id)
    this.host.closed()
  }

  private onKey(ev: KeyboardEvent): void {
    if (ev.isComposing) return
    // The box owns its keys: the app's shortcuts and the editor never see them while it is open.
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); this.close(); return }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault(); ev.stopPropagation()
      const n = this.rows.length
      if (n) this.at = (this.at + (ev.key === 'ArrowDown' ? 1 : n - 1)) % n
      this.markKeyRow()
    } else if (ev.key === 'Enter') {
      ev.preventDefault(); ev.stopPropagation()
      const row = this.rows[this.at]
      if (row) this.pick(row.id)
    }
  }
}
