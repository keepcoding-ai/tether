// The note's strip (app/renderer/note-panel.ts): a 30 px row over the editor, in the mould of the previews' strips
// (`.hp-strip`, note.css). Left: the file's icon, name and folder. Right: the cursor counters, the outline button
// (markdown only), the language chip (it opens the language box), the mode switcher and the tab's preferences. The switcher may live instead in a
// small bar at the pane's foot (`modeSwitcher: 'bottom'`) or nowhere (`'hidden'`); it is not drawn for a file with one
// mode. A narrow pane sheds the less important parts by container queries (note.css), never by script.
//
// The strip only draws: the panel tells it the file, the language, the modes and the counters, and it calls back on a
// click. Every button gives the keyboard back to the editor after it acts.
import { setIcon, type IconName } from './icons.ts'
import { el } from './note-box.ts'
import { fileIcon } from '../shared/quick-open.ts'
import { languageName, NOTE_MODE_LABELS, noteDirOf, noteTitle, type ModeSwitcherPlace, type NoteMode } from '../shared/notes.ts'

export interface NoteStripHost {
  /** A mode button was pressed. */
  setMode(mode: NoteMode): void
  /** The language chip was pressed: the language box opens under it. */
  openLanguage(): void
  /** The preferences button was pressed: the "Nesta guia" box opens or closes. */
  togglePrefs(): void
  /** The "Sumário" button was pressed: the outline opens or closes (box), shows or hides (column). */
  toggleOutline(): void
  /** The keyboard goes back to the editor (after any click in the strip). */
  focusEditor(): void
}

/** What the cursor counters say. `words` is undefined until it is first counted. */
export interface StripCounts { line: number; column: number; selected: number; words: number | undefined }

/** "Ln 3, Col 7" and, after it, "12 palavras" or "5 selecionados" (with a selection). */
export function countsText(c: StripCounts): { position: string; extra: string } {
  const position = `Ln ${c.line}, Col ${c.column}`
  if (c.selected > 0) return { position, extra: `${c.selected} ${c.selected === 1 ? 'selecionado' : 'selecionados'}` }
  if (c.words === undefined) return { position, extra: '' }
  return { position, extra: `${c.words} ${c.words === 1 ? 'palavra' : 'palavras'}` }
}

/** Runs of non-blank characters, counted in one pass without building a list (a large file is counted after a pause). */
export function countWords(text: string): number {
  let words = 0
  let inWord = false
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    // The whitespace of /\s/ that occurs in text files: space, tab, line breaks, form feed, no-break and ideographic spaces.
    const blank = c === 32 || (c >= 9 && c <= 13) || c === 0xa0 || c === 0x3000 || c === 0x2028 || c === 0x2029 || c === 0xfeff
    if (blank) inWord = false
    else if (!inWord) { inWord = true; words++ }
  }
  return words
}

export class NoteStrip {
  /** The row over the editor. */
  readonly root: HTMLElement
  /** The bar at the pane's foot that holds the switcher when it is placed there. */
  readonly foot: HTMLElement
  private readonly host: NoteStripHost
  private readonly kind: HTMLElement
  private readonly name: HTMLElement
  private readonly folder: HTMLElement
  private readonly position: HTMLElement
  private readonly extra: HTMLElement
  private readonly counters: HTMLElement
  private readonly sep: HTMLElement
  private readonly toc: HTMLButtonElement
  private readonly lang: HTMLButtonElement
  private readonly langName: HTMLElement
  private readonly seg: HTMLElement
  private readonly prefs: HTMLButtonElement
  private readonly modeButtons = new Map<NoteMode, HTMLButtonElement>()
  private counts: StripCounts = { line: 1, column: 1, selected: 0, words: undefined }

  constructor(host: NoteStripHost) {
    this.host = host
    this.root = el('div', 'hp-strip note-strip')
    this.root.hidden = true
    this.kind = el('span', 'hp-kind')
    this.name = el('span', 'hp-name ns-name')
    this.folder = el('span', 'ns-folder')
    const spacer = el('span', 'hp-spacer')
    this.counters = el('span', 'ns-counters')
    this.position = el('span', 'ns-pos')
    this.extra = el('span', 'ns-extra')
    this.counters.append(this.position, this.extra)
    this.sep = el('span', 'ns-sep')
    this.toc = this.button('toc', 'list-bullets', 'Sumário', 'Sumário')
    this.toc.addEventListener('click', () => this.host.toggleOutline())
    this.toc.setAttribute('aria-pressed', 'false')
    this.lang = this.button('language', 'code', '', 'Linguagem deste arquivo')
    this.lang.addEventListener('click', () => this.host.openLanguage())
    this.langName = el('span', 't ns-lang-name')
    this.lang.append(this.langName)
    this.seg = el('div', 'ns-seg')
    this.seg.setAttribute('role', 'group')
    this.seg.setAttribute('aria-label', 'Modo do editor')
    this.prefs = this.button('prefs', 'sliders-horizontal', '', 'Preferências desta guia')
    this.prefs.addEventListener('click', () => this.host.togglePrefs())
    this.root.append(this.kind, this.name, this.folder, spacer, this.counters, this.sep, this.toc, this.lang, this.seg, this.prefs)
    this.foot = el('div', 'ns-foot')
    this.foot.hidden = true
    this.renderCounts()
  }

  /** A strip button: an icon, an optional label (`.t`, shed by a narrow pane) and a tooltip. */
  private button(action: string, ic: IconName, label: string, tip: string): HTMLButtonElement {
    const b = el('button', 'hp-btn ns-btn')
    b.type = 'button'
    b.dataset.action = action
    b.title = tip
    b.setAttribute('aria-label', tip)
    const i = el('span', 'ns-icon')
    setIcon(i, ic)
    b.append(i)
    if (label) { const t = el('span', 't'); t.textContent = label; b.append(t) }
    b.addEventListener('click', () => this.host.focusEditor())
    return b
  }

  /** Shown only over a note that has an editor (not over the cards of a missing or unreadable file). */
  setShown(shown: boolean): void {
    this.root.hidden = !shown
    if (!shown) this.foot.hidden = true
    else this.foot.hidden = this.seg.parentElement !== this.foot || this.seg.hidden
  }

  setFile(path: string): void {
    setIcon(this.kind, fileIcon(noteTitle(path)) as IconName)
    this.name.textContent = noteTitle(path)
    this.name.title = path
    this.folder.textContent = noteDirOf(path)
    this.folder.title = noteDirOf(path)
  }

  setLanguage(languageId: string): void {
    const name = languageName(languageId)
    this.langName.textContent = name
    this.lang.title = `Linguagem: ${name}`
    this.lang.setAttribute('aria-label', `Linguagem: ${name}`)
    this.lang.dataset.language = languageId
    this.toc.hidden = languageId !== 'markdown'
  }

  /** The outline is on screen (its box open, or its column shown): the button looks pressed. */
  setOutlineShown(shown: boolean): void {
    this.toc.setAttribute('aria-pressed', String(shown))
    this.toc.dataset.on = String(shown)
  }

  /** The tab differs from the general settings in some preference: the button takes the accent colour (its width does not change). */
  setPrefsDiffer(differs: boolean): void {
    this.prefs.classList.toggle('differs', differs)
    this.prefs.dataset.differs = String(differs)
    this.prefs.title = differs ? 'Preferências desta guia (algumas diferem do geral)' : 'Preferências desta guia'
  }

  /** The modes the file offers, the one in force, and where the switcher goes. One mode: no switcher. */
  setModes(modes: readonly NoteMode[], current: NoteMode, place: ModeSwitcherPlace): void {
    const key = modes.join(',')
    if (this.seg.dataset.modes !== key) {
      this.seg.dataset.modes = key
      this.modeButtons.clear()
      const buttons = modes.map(m => {
        const b = el('button', 'ns-mode')
        b.type = 'button'
        b.dataset.mode = m
        const { name, letter } = NOTE_MODE_LABELS[m]
        b.title = `Modo ${name}`
        b.setAttribute('aria-label', name)
        const long = el('span', 'ns-long'); long.textContent = name
        const short = el('span', 'ns-short'); short.textContent = letter
        b.append(long, short)
        b.addEventListener('click', () => { this.host.setMode(m); this.host.focusEditor() })
        this.modeButtons.set(m, b)
        return b
      })
      this.seg.replaceChildren(...buttons)
    }
    for (const [m, b] of this.modeButtons) {
      b.setAttribute('aria-pressed', String(m === current))
      b.dataset.on = String(m === current)
    }
    this.seg.dataset.current = current
    this.seg.hidden = modes.length < 2 || place === 'hidden'
    const home = place === 'bottom' ? this.foot : this.root
    if (this.seg.parentElement !== home) {
      if (home === this.root) this.root.insertBefore(this.seg, this.prefs)
      else this.foot.append(this.seg)
    }
    this.foot.hidden = this.root.hidden || place !== 'bottom' || this.seg.hidden
  }

  setPosition(line: number, column: number, selected: number): void {
    if (this.counts.line === line && this.counts.column === column && this.counts.selected === selected) return
    this.counts = { ...this.counts, line, column, selected }
    this.renderCounts()
  }

  setWords(words: number): void {
    if (this.counts.words === words) return
    this.counts = { ...this.counts, words }
    this.renderCounts()
  }

  private renderCounts(): void {
    const { position, extra } = countsText(this.counts)
    this.position.textContent = position
    this.extra.textContent = extra
    this.extra.hidden = extra === ''
  }

  /** What a test reads of the strip. */
  snapshot(): { shown: boolean; name: string; folder: string; language: string; modes: string[]; current: string | undefined; switcher: 'top' | 'bottom' | 'none'; counters: string; toc: boolean; tocOn: boolean; prefsDiffer: boolean } {
    const where = this.seg.hidden ? 'none' : this.seg.parentElement === this.foot ? 'bottom' : 'top'
    return {
      shown: !this.root.hidden,
      name: this.name.textContent ?? '',
      folder: this.folder.textContent ?? '',
      language: this.langName.textContent ?? '',
      modes: [...this.modeButtons.keys()],
      current: this.seg.dataset.current,
      switcher: where,
      counters: [this.position.textContent, this.extra.hidden ? '' : this.extra.textContent].filter(Boolean).join(' · '),
      toc: !this.toc.hidden,
      tocOn: this.toc.dataset.on === 'true',
      prefsDiffer: this.prefs.dataset.differs === 'true',
    }
  }
}
