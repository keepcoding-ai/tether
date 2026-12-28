// The note's strip (app/renderer/note-panel.ts): a 30 px row over the editor, in the mould of the previews' strips
// (`.hp-strip`, note.css). Left: the file's icon, name and folder. Right: the cursor counters, the outline button
// (markdown only), the language chip (it opens the language box), the mode switcher and the tab's preferences. The switcher may live instead in a
// small bar at the pane's foot (`modeSwitcher: 'bottom'`) or nowhere (`'hidden'`); it is not drawn for a file with one
// mode. A narrow pane sheds the less important parts by container queries (note.css), never by script.
//
// The strip only draws: the panel tells it the file, the language, the modes and the counters, and it calls back on a
// click. Every button gives the keyboard back to the editor after it acts.
import { createActionBar, type ActionBar } from './action-bar.ts'
import { barMenuRows } from './bar-menu-rows.ts'
import type { ContextMenuEntry, ContextMenuItem, ContextMenuRow } from './ext-api.ts'
import { setIcon, type IconName } from './icons.ts'
import { el } from './note-box.ts'
import { controlValueText, stepControl, type MenuControl } from './menu-control.ts'
import type { NotePrefsState } from './note-prefs-box.ts'
import { NOTE_PREF_GROUP_TITLES, notePrefActs, notePrefsFor, notePrefWhere, type NotePrefDef, type NotePrefGroup, type NotePrefId } from '../shared/note-prefs.ts'
import { fileIcon } from '../shared/quick-open.ts'
import { shownFile } from '../shared/afar-file.ts'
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
  /** The "⋮" of the strip's action bar: `all` (the bar's rows, then the pane's menu: barMenuRows), or the `rows` of a pinned group; on the bar's surface, without the strip of pins. */
  openBarMenu(x: number, y: number, opener: HTMLElement, all: ContextMenuEntry[], rows?: ContextMenuRow[]): void
  /** The rows of the pane's tab menu (the extension's `ui.panes.tabMenuEntries`): the bar and its "⋮" list them after their own. */
  tabEntries(): ContextMenuEntry[]
  /** The tab's preferences as the "Nesta guia" box reads them: the one source the menu's rows and their pins read too. */
  prefsState(): NotePrefsState
  /** A preference's row moved (in the menu, or its pin in the bar): this tab's own value of `id`. */
  setPref(id: NotePrefId, value: boolean | string): void
}

/** The groups of the "Preferências ›" submenu, in the box's order. */
const PREF_GROUPS: readonly NotePrefGroup[] = ['general', 'markdown', 'formatted', 'rich']

/** The id of a preference's row in the note's menu: what its star and its pin are written under. */
export const notePrefRowId = (id: NotePrefId): string => `note.pref.${id}`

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
  /** The preferences the bar last drew (values, file kind and mode): a change of any of them draws the bar again. */
  private prefsKey = ''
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
      entries: () => this.menuRows(),
      label: 'Ações da nota',
      surface: { id: NOTE_STRIP_SURFACE, label: 'Faixa da nota' },
      moreLabel: 'Mais ações da nota',
      actions: { 'note.strip-toc': 'toc', 'note.strip-language': 'language', 'note.strip-prefs': 'prefs' },
      openMenu: (x, y, opener, rows) => host.openBarMenu(x, y, opener, this.menuRows(), rows),
    })
    this.root.append(this.kind, this.name, this.folder, spacer, this.counters, this.sep, this.seg, this.bar.element)
    this.foot = el('div', 'ns-foot')
    this.foot.hidden = true
    this.renderCounts()
  }

  /** The bar's rows and its "⋮"'s, one list: any row pinned in the menu is a button of the bar (bar-menu-rows.ts). */
  private menuRows(): ContextMenuEntry[] {
    return barMenuRows(this.barEntries(), this.host.tabEntries())
  }

  /** The strip's actions as menu rows: the bar shows their pins. Each gives the keyboard back to the editor, then acts. */
  private barEntries(): ContextMenuEntry[] {
    const rows: ContextMenuEntry[] = []
    if (this.tocShown) rows.push({ id: 'note.strip-toc', icon: 'list-bullets', label: 'Sumário', checked: this.tocOn, pin: 'icon', run: () => { this.host.focusEditor(); this.host.toggleOutline() } })
    rows.push({ id: 'note.strip-language', icon: 'code', label: this.languageText || 'Linguagem deste arquivo', pin: 'primary', run: () => { this.host.focusEditor(); this.host.openLanguage() } })
    // "Preferências ›": the box's groups with their headings, each preference a row with its control (menu-control.ts), and
    // last the box itself. The box's row keeps its id: its pin in the bar is the same button as before.
    const open: ContextMenuItem = {
      id: 'note.strip-prefs', icon: 'sliders-horizontal', label: 'Abrir a caixa “Nesta guia”…',
      tip: this.prefsDiffers ? 'Preferências desta guia (algumas diferem do geral)' : 'Preferências desta guia',
      pin: 'icon', run: () => { this.host.focusEditor(); this.host.togglePrefs() },
    }
    rows.push('sep', { icon: 'sliders-horizontal', label: 'Preferências', run: () => {}, children: this.prefsKey ? [...this.prefRows(), 'sep', open] : [open] })
    return rows
  }

  /** The preferences this file takes, under their groups' headings, each with its control and its `run` (the pin's: flip, or next). */
  private prefRows(): ContextMenuRow[] {
    const state = this.host.prefsState()
    const defs = notePrefsFor(state.file)
    const out: ContextMenuRow[] = []
    for (const group of PREF_GROUPS) {
      const inGroup = defs.filter(d => d.group === group)
      if (!inGroup.length) continue
      out.push({ heading: NOTE_PREF_GROUP_TITLES[group] }, ...inGroup.map(d => this.prefRow(d, state)))
    }
    return out
  }

  private prefRow(def: NotePrefDef, state: NotePrefsState): ContextMenuItem {
    const id = def.id
    const control: MenuControl = def.kind === 'switch'
      ? { kind: 'switch', get: () => this.host.prefsState().effective[id] === true, set: v => this.host.setPref(id, v) }
      : { kind: 'choice', options: def.options, get: () => String(this.host.prefsState().effective[id]), set: v => this.host.setPref(id, v) }
    const value = controlValueText(control)
    return {
      id: notePrefRowId(id), icon: def.icon, label: def.label, control,
      // The pin in the bar: a switch looks pressed while on; its tooltip says the value (and, on a choice, that a click goes on).
      ...(def.kind === 'switch' ? { checked: state.effective[id] === true } : {}),
      tip: def.kind === 'switch' ? `${def.label}: ${value}` : `${def.label}: ${value} (clique para alternar)`,
      ...(notePrefActs(id, state.file) ? {} : { aside: notePrefWhere(id) }),
      run: () => { stepControl(control); this.host.focusEditor() },
    }
  }

  /**
   * The tab's preferences may have changed (a value, the general settings, the file's kind or mode) and whether it differs from
   * the general ones (the box's button takes the accent colour, its width unchanged): the bar draws again only when one did.
   */
  refreshPrefs(differs: boolean): void {
    const s = this.host.prefsState()
    const key = JSON.stringify([s.effective, s.file.markdown, s.file.mode, differs])
    if (key === this.prefsKey) return
    this.prefsKey = key
    this.prefsDiffers = differs
    this.syncBar()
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

  /** The pane's tab menu may list other rows now (the pane was placed): the bar reads its rows again, now or when next seen. */
  paneChanged(): void {
    if (!this.disposed) this.bar.changed()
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
    this.name.title = shownFile(path)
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
