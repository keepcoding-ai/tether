// The note's language box (app/renderer/note-panel.ts): opened by the strip's language chip or by the command
// `note.language`, anchored under the strip inside the pane, in the note's box (note-box.ts): a head ("Linguagem" and how
// the language was decided), a filter field with the focus, and a list of rows with a dot on the one in force. The first
// row is "Detectar pelo nome do arquivo" (the choice that follows the file name, with the language it gives beside it);
// the others are the languages the app registers.
//
// The box only draws and reports a choice: the panel changes the language. Keys and clicks are the box's (note-box.ts).
import { languageChoices, languageName } from '../shared/notes.ts'
import { NoteBox } from './note-box.ts'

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

export class NoteLanguageBox {
  readonly root: HTMLElement
  private readonly host: NoteLanguageHost
  private readonly box: NoteBox
  private state: NoteLanguageState | undefined

  constructor(host: NoteLanguageHost) {
    this.host = host
    this.box = new NoteBox({
      className: 'nl-box', title: 'Linguagem', placeholder: 'Filtrar linguagens…', filterLabel: 'Filtrar linguagens', opener: 'language',
      onFilter: () => this.paint(), onLeave: () => this.host.closed(),
    })
    this.root = this.box.root
    this.box.hint.classList.add('nl-how')
  }

  get isOpen(): boolean { return this.box.isOpen }

  open(state: NoteLanguageState): void {
    this.state = state
    this.box.show()
    this.paint()
    this.box.focusFilter()
  }

  /** Closes the box and gives the keyboard back. */
  close(): void { this.box.close() }

  dispose(): void { this.box.dispose() }

  private paint(): void {
    const s = this.state
    if (!s) return
    this.box.hint.textContent = s.manual ? 'escolhida por você' : 'detectada pelo nome'
    const q = this.box.query
    const rows: Array<{ id: string | undefined; label: string; hint: string; here: boolean }> = []
    if (!q.trim()) rows.push({ id: undefined, label: 'Detectar pelo nome do arquivo', hint: languageName(s.detected), here: !s.manual })
    for (const id of languageChoices(s.registered, q)) rows.push({ id, label: languageName(id), hint: '', here: s.manual && id === s.current })
    this.box.setRows(rows.map(r => {
      const button = this.box.row(r.label, r.hint, r.here)
      button.dataset.language = r.id ?? ''
      return { button, pick: () => this.pick(r.id) }
    }), 'Nenhuma linguagem com esse nome.')
  }

  private pick(id: string | undefined): void {
    if (!this.box.isOpen) return
    this.box.hide()
    this.host.choose(id)
    this.host.closed()
  }
}
