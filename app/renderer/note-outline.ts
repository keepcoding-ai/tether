// The outline of a markdown note (app/renderer/note-panel.ts): its headings as a list that takes the editor to each one, in
// the note's box (note-box.ts). Head: icon, "Sumário", how many sections, and the button that pins it beside the text. Then
// the filter, the group "Seções" (one row per heading, indented by level, the line number at the right, the section the
// cursor is in marked), and a foot with "Ir para o topo" and "Ir para o fim".
//
// Two forms of the same contents (app/shared/notes.ts noteOutlineForm):
//   - menu: a box over the pane, under the strip's "Sumário" button; choosing a row closes it;
//   - left / right: a column of the pane beside the editor, which stays while the person writes; the strip's button shows
//     and hides it.
// The list follows the text and the cursor after a short pause (`OUTLINE_DELAY_MS`): the headings are read again only when
// the text changed, and nothing is drawn while the outline is not on screen.
import { setIcon } from './icons.ts'
import { NoteBox, el } from './note-box.ts'
import { currentSection, filterSections, sectionsCount, type NoteOutlineForm, type NoteSection } from '../shared/notes.ts'

/** The pause after a keystroke or a cursor move before the list follows. */
export const OUTLINE_DELAY_MS = 150

export interface NoteOutlineHost {
  /** The headings of the text now. */
  headings(): NoteSection[]
  /** The cursor's line (1-based). */
  cursorLine(): number
  /** The editor goes to `line` (the heading near the top, the cursor on it); 0 is the top, -1 the end. */
  goTo(line: number): void
  /** The keyboard goes back to the editor. */
  focusEditor(): void
  /** The head's pin button: the column if it is the box, the box if it is the column. */
  toggleDock(): void
  /** The outline appeared or went away (the strip's button follows). */
  shownChanged(shown: boolean): void
}

/** What a test reads of the outline. */
export interface NoteOutlineSnapshot {
  form: NoteOutlineForm
  open: boolean
  count: string
  pin: string
  sections: Array<{ level: number; text: string; line: number; here: boolean }>
  empty: string
}

export class NoteOutline {
  readonly root: HTMLElement
  private readonly host: NoteOutlineHost
  private readonly box: NoteBox
  private readonly pin: HTMLButtonElement
  private form: NoteOutlineForm = 'none'
  /** The person hid the column with the strip's button (it shows again when the form changes). */
  private columnHidden = false
  /** The headings read since the text last changed. */
  private sections: NoteSection[] | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  /** The sections drawn, in order, with the one marked. */
  private drawn: Array<{ section: NoteSection; here: boolean }> = []
  private emptyText = ''

  constructor(host: NoteOutlineHost) {
    this.host = host
    this.box = new NoteBox({
      className: 'no-box', title: 'Sumário', placeholder: 'Filtrar seções…', filterLabel: 'Filtrar seções', opener: 'toc',
      onFilter: () => this.paint(), onLeave: () => { this.changed(); this.host.focusEditor() },
    })
    this.root = this.box.root
    const icon = el('span', 'nb-icon')
    setIcon(icon, 'list-bullets')
    this.box.head.insertBefore(icon, this.box.title)
    this.pin = el('button', 'nb-pin')
    this.pin.type = 'button'
    this.pin.dataset.action = 'toc-pin'
    setIcon(this.pin, 'sidebar-simple')
    this.pin.addEventListener('click', () => this.host.toggleDock())
    this.box.head.append(this.pin)
    this.box.list.setAttribute('aria-label', 'Seções')
    this.root.insertBefore(el('div', 'nb-label', 'Seções'), this.box.list)
    const foot = el('div', 'nb-foot')
    const top = el('button', 'nb-act a', 'Ir para o topo')
    top.type = 'button'
    top.dataset.action = 'toc-top'
    top.addEventListener('click', () => this.go(0))
    const end = el('button', 'nb-act', 'Ir para o fim')
    end.type = 'button'
    end.dataset.action = 'toc-end'
    end.addEventListener('click', () => this.go(-1))
    foot.append(top, end)
    this.root.append(foot)
    this.setPinTitle()
  }

  get currentForm(): NoteOutlineForm { return this.form }

  /** On screen: the box open, or the column shown. */
  get isShown(): boolean { return this.box.isOpen }

  /** The column beside the text (else the box, or nothing). */
  get docked(): boolean { return this.form === 'left' || this.form === 'right' }

  /** The form in force. The column shows at once; the box only when asked; none hides everything. */
  setForm(form: NoteOutlineForm): void {
    if (form === this.form) return
    this.form = form
    this.columnHidden = false
    this.box.pinned = this.docked
    this.root.classList.toggle('docked', this.docked)
    this.root.dataset.side = this.docked ? form : ''
    this.setPinTitle()
    this.box.hide()
    if (this.docked) this.reveal(false)
    if (form === 'none') this.cancel()
    this.changed()
  }

  /** The strip's button and `note.outline`: opens or closes the box, shows or hides the column. */
  toggle(): void {
    if (this.form === 'none') return
    if (this.box.isOpen) {
      if (this.docked) { this.columnHidden = true; this.box.hide(); this.changed(); this.host.focusEditor() }
      else this.box.close()
      return
    }
    this.columnHidden = false
    this.reveal(true)
    this.changed()
  }

  /** Closes the box (the column stays). */
  closeBox(): void { if (!this.docked) this.box.close() }

  /** The text changed: the headings are read again after the pause. */
  textChanged(): void {
    this.sections = undefined
    this.schedule()
  }

  /** The cursor moved: the marked section follows after the pause. */
  cursorMoved(): void { this.schedule() }

  private schedule(): void {
    if (!this.box.isOpen || this.timer) return
    this.timer = setTimeout(() => { this.timer = undefined; this.paint() }, OUTLINE_DELAY_MS)
  }

  private cancel(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined }
  }

  private changed(): void { this.host.shownChanged(this.box.isOpen) }

  private reveal(focus: boolean): void {
    if (this.columnHidden) return
    this.box.show()
    this.paint(true)
    if (focus) this.box.focusFilter()
  }

  private setPinTitle(): void {
    const tip = this.docked ? 'Desafixar (voltar à caixinha)' : 'Fixar na lateral'
    this.pin.title = tip
    this.pin.setAttribute('aria-label', tip)
    this.pin.setAttribute('aria-pressed', String(this.docked))
  }

  /** Draws the list; `fresh`: the keys start on the marked section. */
  private paint(fresh = false): void {
    if (!this.box.isOpen) return
    this.sections ??= this.host.headings()
    const all = this.sections
    const here = currentSection(all, this.host.cursorLine())
    const rows = filterSections(all, this.box.query)
    this.box.hint.textContent = sectionsCount(all.length)
    this.drawn = rows.map(section => ({ section, here: section === here }))
    this.emptyText = this.box.query.trim() ? 'Nenhuma seção com esse texto.' : 'Nenhum título neste documento.'
    const at = fresh ? Math.max(0, rows.indexOf(here!)) : undefined
    this.box.setRows(this.drawn.map(({ section, here }) => {
      const button = this.box.row(section.text, String(section.line), here, `l${Math.min(6, Math.max(1, section.level))}`)
      button.dataset.line = String(section.line)
      if (here) button.setAttribute('aria-current', 'location')
      return { button, pick: () => this.go(section.line) }
    }), this.emptyText, at)
  }

  /** Takes the editor to `line` (0 the top, -1 the end); the box closes, the column stays. */
  private go(line: number): void {
    if (!this.docked && this.box.isOpen) { this.box.hide(); this.changed() }
    this.host.goTo(line)
    this.host.focusEditor()
  }

  snapshot(): NoteOutlineSnapshot {
    return {
      form: this.form,
      open: this.box.isOpen,
      count: this.box.hint.textContent ?? '',
      pin: this.pin.title,
      sections: this.drawn.map(({ section, here }) => ({ level: section.level, text: section.text, line: section.line, here })),
      empty: this.drawn.length ? '' : this.emptyText,
    }
  }

  dispose(): void { this.cancel(); this.box.dispose() }
}
