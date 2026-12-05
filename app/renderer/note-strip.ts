// The note's strip (app/renderer/note-panel.ts): a 30 px row over the editor, in the mould of the previews' strips
// (`.hp-strip`, note.css). Left: the file's icon, name and folder. Right: the cursor counters, the outline button
// (markdown only), the language chip (it opens the language box), the mode switcher and the tab's preferences. The switcher may live instead in a
// small bar at the pane's foot (`modeSwitcher: 'bottom'`) or nowhere (`'hidden'`); it is not drawn for a file with one
// mode. A narrow pane sheds the less important parts by container queries (note.css), never by script.
//
// The strip only draws: the panel tells it the file, the language, the modes and the counters, and it calls back on a
// click. Every button gives the keyboard back to the editor after it acts.
import { createActionBar, type ActionBar } from './action-bar.ts'
import type { ContextMenuEntry, ContextMenuRow } from './ext-api.ts'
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
  /** The "⋮" of the strip's action bar: `own` (the bar's rows) then the pane's menu, or the `rows` of a pinned group; on the bar's surface, without the strip of pins. */
  openBarMenu(x: number, y: number, opener: HTMLElement, own: ContextMenuEntry[], rows?: ContextMenuRow[]): void
}

/** The surface of the strip's action bar (the extension's name for it). */
export const NOTE_STRIP_SURFACE = 'ext:note:note-strip'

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
  private readonly bar: ActionBar
  /** What the bar shows: the outline button (markdown only) and its pressed state, the language's name, the tab's preferences differing. */
  private tocShown = false
  private tocOn = false
  private languageText = ''
  private languageId = ''
  private prefsDiffers = false
  private readonly seg: HTMLElement
  private readonly modeButtons = new Map<NoteMode, HTMLButtonElement>()
  private counts: StripCounts = { line: 1, column: 1, selected: 0, words: undefined }
  private disposed = false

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
    this.seg = el('div', 'ns-seg')
    this.seg.setAttribute('role', 'group')
    this.seg.setAttribute('aria-label', 'Modo do editor')
    this.bar = createActionBar({
      entries: () => this.barEntries(),
      label: 'Ações da nota',
      surface: { id: NOTE_STRIP_SURFACE, label: 'Faixa da nota' },
      moreLabel: 'Mais ações da nota',
      actions: { 'note.strip-toc': 'toc', 'note.strip-language': 'language', 'note.strip-prefs': 'prefs' },
      openMenu: (x, y, opener, rows) => host.openBarMenu(x, y, opener, this.barEntries(), rows),
    })
    this.root.append(this.kind, this.name, this.folder, spacer, this.counters, this.sep, this.seg, this.bar.element)
    this.foot = el('div', 'ns-foot')
    this.foot.hidden = true
    this.renderCounts()
  }

  /** The strip's actions as menu rows: the bar shows their pins. Each gives the keyboard back to the editor, then acts. */
  private barEntries(): ContextMenuEntry[] {
    const rows: ContextMenuEntry[] = []
    if (this.tocShown) rows.push({ id: 'note.strip-toc', icon: 'list-bullets', label: 'Sumário', checked: this.tocOn, pin: 'icon', run: () => { this.host.focusEditor(); this.host.toggleOutline() } })
    rows.push({ id: 'note.strip-language', icon: 'code', label: this.languageText || 'Linguagem deste arquivo', pin: 'primary', run: () => { this.host.focusEditor(); this.host.openLanguage() } })
    rows.push({ id: 'note.strip-prefs', icon: 'sliders-horizontal', label: this.prefsDiffers ? 'Preferências desta guia (algumas diferem do geral)' : 'Preferências desta guia', pin: 'icon', run: () => { this.host.focusEditor(); this.host.togglePrefs() } })
    return rows
  }

  /** Draws the bar again and puts back what the pins do not carry: the outline's `data-on`, the accent of the preferences button, the language id. */
  private syncBar(): void {
    if (this.disposed) return
    this.bar.refresh()
    const at = (action: string): HTMLElement | null => this.bar.element.querySelector<HTMLElement>(`[data-action="${action}"]`)
    const toc = at('toc')
    if (toc) toc.dataset.on = String(this.tocOn)
    const prefs = at('prefs')
    if (prefs) { prefs.classList.toggle('differs', this.prefsDiffers); prefs.dataset.differs = String(this.prefsDiffers) }
    const lang = at('language')
    if (lang) lang.dataset.language = this.languageId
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
    this.languageId = languageId
    this.languageText = languageName(languageId)
    this.tocShown = languageId === 'markdown'
    this.syncBar()
  }

  /** The outline is on screen (its box open, or its column shown): the button looks pressed. */
  setOutlineShown(shown: boolean): void {
    if (this.tocOn === shown) return
    this.tocOn = shown
    this.syncBar()
  }

  /** The tab differs from the general settings in some preference: the button takes the accent colour (its width does not change). */
  setPrefsDiffer(differs: boolean): void {
    if (this.prefsDiffers === differs) return
    this.prefsDiffers = differs
    this.syncBar()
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
      if (home === this.root) this.root.insertBefore(this.seg, this.bar.element)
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

  /** Releases the bar (its resize observer and its menu-state subscription); the strip is not used again after it. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.bar.dispose()
  }

  /** What a test reads of the strip. */
  snapshot(): { shown: boolean; name: string; folder: string; language: string; modes: string[]; current: string | undefined; switcher: 'top' | 'bottom' | 'none'; counters: string; toc: boolean; tocOn: boolean; prefsDiffer: boolean } {
    const where = this.seg.hidden ? 'none' : this.seg.parentElement === this.foot ? 'bottom' : 'top'
    return {
      shown: !this.root.hidden,
      name: this.name.textContent ?? '',
      folder: this.folder.textContent ?? '',
      language: this.languageText,
      modes: [...this.modeButtons.keys()],
      current: this.seg.dataset.current,
      switcher: where,
      counters: [this.position.textContent, this.extra.hidden ? '' : this.extra.textContent].filter(Boolean).join(' · '),
      toc: this.tocShown,
      tocOn: this.tocOn,
      prefsDiffer: this.prefsDiffers,
    }
  }
}
