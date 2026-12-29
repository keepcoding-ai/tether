// The command palette (Ctrl+Shift+P; the default mode an extension registers, Ctrl+P's quick open, uses the same box): a box at the top of the
// window with a search field and the commands the registry offers right now, ranked by palette-rules.ts.
// Keys: type to filter, ↑/↓ (wrapping) and PageUp/PageDown move, Enter runs, Esc closes, a click on an item
// runs it, a click outside closes. The chords of the two modes switch the mode while the box is open. The
// matched ranges are highlighted, the key hint sits at the right of each row; the order is VS Code's: the
// recently used first, then the others by title, under two separators. A modal <dialog>, so the terminals get no key while it is up; the backdrop is
// clear (the box is a tool over the work, the way VS Code shows it), and the look is the app's dialog language.
// The other prefixes (`@` agents, the extensions' ones) each list what their provider gives (palette-rules.ts PalettePrefixProvider).
// On the phone (narrow.ts) the same field and list are in the drawer (phone-drawer.ts): a button per prefix above the field, the
// field without the prefix, at the foot, and no keyboard until the person touches it.
// Commands and files also find the settings (palette-settings.ts): under the commands, above the files; choosing one opens its box.
import type { CommandRegistry } from './commands.ts'
import { offers } from './afar-offer.ts'
import { iconByName } from './icons.ts'
import { leaveDrawn, onPhone } from './menu-phone.ts'
import { phoneDrawer } from './phone-drawer.ts'
import {
  COMMAND_PREFIX, FilesFlow, initialInput, MORE_POLL_MS, parsePaletteInput, prefixesHint, prefixOffText, rankCommands, rankRows, selectionAfterRedraw,
  type PaletteInputMode, type PaletteMode, type PalettePrefix, type PalettePrefixProvider, type PaletteRow, type RankedCommand,
} from './palette-rules.ts'
import { rankSettings } from './palette-settings.ts'
import { shortcutOf } from './shortcuts.ts'
import type { SettingEntry } from '../shared/api.ts'
import type { IDisposable } from '../shared/vscode-lifecycle.ts'
import { rangeRuns, type Range } from './word-filter.ts'

const PAGE = 8

/** Commands name icons as strings (the registry stays pure); an unknown name falls back to a neutral mark. */
function iconEl(name: string): SVGSVGElement {
  return iconByName(name)
}

/** While a mode's list is still being read, the box asks again this often. */
export const PENDING_POLL_MS = 250

/** The empty box when no extension registered a default mode. */
export const COMMANDS_HINT = 'Digite > para procurar um comando.'

/** One answer of a mode's search, ready to be shown (the mode keeps what it needs to draw it). */
export interface PaletteSearch {
  /** The list is still being read: the box asks again shortly with the same text. */
  pending: boolean
  /** Appends the rows (`li.pal-item[data-file]`, the path to open; `[data-pane]`, a pane to focus) under their separators; returns how many items there are. */
  render(list: HTMLUListElement, idBase: string): number
  /** The text under the list when it came back with no rows. */
  emptyText(): string
  /**
   * Asks for the later part of the same search (e.g. the files of the other projects). Resolves with the WHOLE list to
   * show (first part + later part), drawn by its own render/emptyText; null: nothing new (or a newer search replaced
   * this one). `pending: true`: ask `more()` again after MORE_POLL_MS. Called only once the first answer is drawn and no
   * longer pending.
   */
  more?(): Promise<PaletteSearch | null>
}

/**
 * What the box shows for text without `>` (VS Code's default quick access provider): the quick-open extension registers
 * one (TetherUi.palette.registerMode). Rows are files; a click or Enter opens one, Ctrl+Enter beside the focused pane.
 */
export interface PaletteModeProvider {
  id: string
  /** The command that opens the box in this mode: pressing its chord in the open box switches to the mode. */
  command: string
  /** The empty box, before anything is typed. */
  hint: string
  /** The field's placeholder while the box is in this mode (the scope of the search, e.g. the project); absent: the box's own. */
  placeholder?(): string | undefined
  /** While the first answer is on its way. */
  searchingText: string
  /** The box opened in this mode: a fresh session. */
  begin(): void
  /** The box closed (any way): the session ends. */
  end(): void
  /** Searches; null when a newer search replaced this one. Never throws: a failure comes back as a search that says why. */
  search(text: string): Promise<PaletteSearch | null>
  /** Opens the file of a row. */
  open(path: string, side: boolean): Promise<void>
  /** Focuses the pane of a `data-pane` row. */
  openPane?(id: string): void
}

/** Every declared setting, read at each opening, and the box that changes one. */
export interface PaletteSettings {
  list(): Promise<SettingEntry[]>
  edit(entry: SettingEntry): Promise<void>
}

/** The prefixes besides `>`, and the panes the person visited last. */
export interface PalettePrefixes {
  /** Every declared one, answered or not. */
  all(): readonly PalettePrefix[]
  /** Who answers for it; none: the extension that declares it is off. */
  provider(prefix: string): PalettePrefixProvider | undefined
  /** Pane ids, most recent first. */
  visited(): readonly string[]
  /** A row that shows this pane was opened from the box. */
  noteVisit(paneId: string): void
}

/** A span with the matched runs in bold. */
function marked(className: string, text: string, ranges: readonly Range[]): HTMLSpanElement {
  const span = document.createElement('span'); span.className = className
  for (const run of rangeRuns(text, ranges)) {
    if (run.hit) { const b = document.createElement('b'); b.textContent = run.text; span.append(b) }
    else span.append(document.createTextNode(run.text))
  }
  return span
}

export class CommandPalette {
  private readonly input: HTMLInputElement
  private readonly list: HTMLUListElement
  private readonly empty: HTMLElement
  private readonly hint: HTMLElement
  private ranked: RankedCommand[] = []
  private selected = 0
  private seq = 0
  readonly dialog: HTMLDialogElement
  private readonly registry: CommandRegistry
  /** The mode without `>`, when an extension registered one (quick open: files of the focused pane's folder). */
  private readonly provider: () => PaletteModeProvider | undefined
  /** The field's own placeholder (the markup's), put back whenever the mode shows none of its own. */
  private readonly basePlaceholder: string
  /** The person moved the selection by key since the text last changed. */
  private moved = false
  private readonly files: FilesFlow<PaletteSearch>
  private readonly settings: PaletteSettings
  private entries: SettingEntry[] = []
  private settingsSeq = 0
  private readonly prefixes: PalettePrefixes
  /** The prefix whose list is on screen, its rows as last read, and the text they were drawn for. */
  private shownPrefix: { prefix: string; provider: PalettePrefixProvider | undefined; rows: readonly PaletteRow[]; text: string | undefined; watch: IDisposable | undefined } | undefined

  /** Open in the phone's drawer: the prefix of the button chosen ('' for the files) and the row of buttons. */
  private phone: { prefix: string; chips: HTMLElement } | undefined

  constructor(dialog: HTMLDialogElement, registry: CommandRegistry, provider: () => PaletteModeProvider | undefined, settings: PaletteSettings, prefixes: PalettePrefixes) {
    this.settings = settings
    this.prefixes = prefixes
    this.dialog = dialog
    this.registry = registry
    this.provider = provider
    this.input = dialog.querySelector<HTMLInputElement>('input')!
    this.files = new FilesFlow<PaletteSearch>({
      search: text => this.provider()!.search(text),
      alive: () => this.open && this.mode === 'default',
      current: text => this.open && this.text === text,
      draw: (s, sameText, part) => this.drawFiles(s, sameText, part),
      setMore: expected => { this.dialog.dataset.more = String(expected) },
      schedule: (fn, ms) => setTimeout(fn, ms),
      cancel: h => clearTimeout(h as ReturnType<typeof setTimeout>),
      pollMs: PENDING_POLL_MS,
      morePollMs: MORE_POLL_MS,
    })
    this.basePlaceholder = this.input.placeholder
    this.list = dialog.querySelector<HTMLUListElement>('ul')!
    this.empty = dialog.querySelector<HTMLElement>('.pal-empty')!
    this.hint = dialog.querySelector<HTMLElement>('.pal-hint')!
    this.input.addEventListener('input', () => { this.takePrefix(); this.render(); this.toTop() })
    this.input.addEventListener('keydown', ev => this.onKey(ev))
    // The visible ✕ beside the Esc chip: the same close, without the keyboard.
    dialog.querySelector<HTMLButtonElement>('#palette-close')?.addEventListener('click', () => this.hide())
    // Esc: the browser raises `cancel` on a modal dialog; it is ours (the field keeps its text until the next opening).
    dialog.addEventListener('cancel', ev => { ev.preventDefault(); this.hide() })
    // The box closed (any way): the default mode's search session ends (quick open: main drops its list and cache).
    dialog.addEventListener('close', () => { this.ended() })
    // A click on the backdrop lands on the dialog element itself, never on a child.
    dialog.addEventListener('mousedown', ev => { if (ev.target === dialog) { ev.preventDefault(); this.hide() } })
    // Picking with the mouse must not move the focus out of the field.
    this.list.addEventListener('mousedown', ev => ev.preventDefault())
    this.list.addEventListener('click', ev => {
      const pane = (ev.target as HTMLElement).closest<HTMLElement>('li[data-pane]')
      if (pane) { this.openPane(pane.dataset.pane!); return }
      const file = (ev.target as HTMLElement).closest<HTMLElement>('li[data-file]')
      if (file) { void this.openFile(file.dataset.file!, ev.ctrlKey || ev.metaKey); return }
      const setting = (ev.target as HTMLElement).closest<HTMLElement>('li[data-setting]')
      if (setting) { void this.editSetting(setting.dataset.setting!); return }
      const row = (ev.target as HTMLElement).closest<HTMLElement>('li[data-row]')
      if (row) { void this.openRow(row.dataset.row!); return }
      const li = (ev.target as HTMLElement).closest<HTMLElement>('li[data-command]')
      if (li) void this.runId(li.dataset.command!)
    })
  }

  get open(): boolean {
    return this.dialog.open || this.phone !== undefined
  }

  /** What is asked, prefix included: on the phone the prefix is the button's, not in the field. */
  private get text(): string {
    return (this.phone?.prefix ?? '') + this.input.value
  }

  private ended(): void {
    this.leavePrefix()
    this.provider()?.end()
  }

  /** The mode the box is in right now (undefined while closed). */
  get mode(): PaletteInputMode | undefined {
    return this.open ? this.parsed().mode : undefined
  }

  private parsed(): ReturnType<typeof parsePaletteInput> {
    return parsePaletteInput(this.text, this.prefixes.all().map(p => p.prefix))
  }

  /** Opens the box in a mode (or switches the mode of an open box). */
  show(mode: PaletteMode): void {
    if (onPhone() && !this.dialog.open) { this.showOnPhone(mode); return }
    if (this.phone) this.hide() // the window grew under it
    this.input.value = initialInput(mode)
    if (!this.dialog.open) this.dialog.showModal()
    if (mode === 'default') { this.provider()?.begin(); delete this.dialog.dataset.mode } // a fresh list, not the last query's
    this.input.focus()
    this.input.setSelectionRange(this.input.value.length, this.input.value.length)
    this.render()
    void this.loadSettings()
  }

  // ---------- the phone ----------

  private showOnPhone(mode: PaletteMode): void {
    this.input.value = ''
    if (this.phone) this.phone.prefix = initialInput(mode)
    else {
      const chips = document.createElement('div')
      chips.className = 'pal-chips'
      chips.setAttribute('role', 'group')
      chips.setAttribute('aria-label', 'O que buscar')
      const body = document.createElement('div')
      body.className = 'pal-phone'
      body.append(this.list, this.empty, this.hint)
      const foot = document.createElement('div')
      foot.className = 'pal-phone'
      foot.append(chips, this.input.closest('.pal-field')!)
      phoneDrawer.open('palette', { title: 'Buscar', body, foot, tall: true, onClose: () => { this.leftPhone() } })
      this.phone = { prefix: initialInput(mode), chips }
    }
    if (mode === 'default') { this.provider()?.begin(); delete this.dialog.dataset.mode }
    this.render()
    void this.loadSettings()
  }

  /** The drawer let go of it: the field and the list go back to the box. */
  private leftPhone(): void {
    if (!this.phone) return
    this.phone = undefined
    this.files.cancel()
    for (const part of [this.input.closest<HTMLElement>('.pal-field')!, this.list, this.empty, this.hint]) {
      leaveDrawn(part)
      this.dialog.append(part)
    }
    this.ended()
  }

  /** What the buttons choose, the commands first. The files only where this screen has them. */
  private phoneModes(): { prefix: string; name: string }[] {
    const files = this.provider()
    return [
      { prefix: COMMAND_PREFIX, name: 'comandos' },
      ...this.prefixes.all().filter(p => this.prefixes.provider(p.prefix)),
      ...(files && offers(files.command) ? [{ prefix: '', name: 'arquivos' }] : []),
    ]
  }

  /** A prefix typed in the phone's field chooses its button, as it does in the box. */
  private takePrefix(): void {
    if (!this.phone) return
    const typed = this.phoneModes().find(m => m.prefix !== '' && this.input.value.startsWith(m.prefix))
    if (!typed) return
    this.phone.prefix = typed.prefix
    this.input.value = this.input.value.slice(typed.prefix.length)
  }

  /** Another list, or another text: from its start. (In the drawer it is the drawer that scrolls.) */
  private toTop(): void {
    const room = this.phone && this.list.closest('.dwr-body')
    if (room) room.scrollTop = 0
  }

  private paintPhone(): void {
    const phone = this.phone
    if (!phone) return
    const modes = this.phoneModes()
    const at = phone.chips.scrollLeft
    phone.chips.replaceChildren(...modes.map(m => {
      const b = document.createElement('button')
      b.type = 'button'
      b.textContent = m.name.charAt(0).toUpperCase() + m.name.slice(1)
      b.setAttribute('aria-pressed', String(m.prefix === phone.prefix))
      // The keyboard stays as it is: up while the person writes, down while she only looks.
      b.addEventListener('mousedown', ev => ev.preventDefault())
      b.addEventListener('click', () => {
        if (phone.prefix === m.prefix) return
        phone.prefix = m.prefix
        if (m.prefix === '') this.provider()?.begin()
        this.render()
        this.toTop()
      })
      return b
    }))
    phone.chips.scrollLeft = at
    this.input.placeholder = `Buscar em ${modes.find(m => m.prefix === phone.prefix)?.name ?? 'tudo'}`
  }

  /** The settings with their values of now; a query already typed is drawn again with them. */
  private async loadSettings(): Promise<void> {
    const seq = ++this.settingsSeq
    try {
      const entries = await this.settings.list()
      if (seq !== this.settingsSeq) return
      this.entries = entries
      if (!this.open) return
      const { mode, query } = this.parsed()
      if (mode !== 'prefix' && query.trim() !== '') this.render()
    } catch (err) { console.error('palette: the settings could not be read', err) }
  }

  hide(): void {
    if (this.phone) { phoneDrawer.close(); return }
    if (this.dialog.open) this.dialog.close()
  }

  /** The ids on screen, in order (tests): command ids, file paths in Quick Open, setting keys, the rows of a prefix. */
  shown(): string[] {
    return [...this.list.querySelectorAll<HTMLElement>('li.pal-item')].map(li => li.dataset.command ?? li.dataset.pane ?? li.dataset.file ?? li.dataset.setting ?? li.dataset.row ?? '')
  }

  private onKey(ev: KeyboardEvent): void {
    const id = shortcutOf(ev)
    const provider = this.provider()
    if (id === 'palette.show' || (provider && id === provider.command)) {
      ev.preventDefault(); ev.stopPropagation()
      const mode: PaletteMode = id === 'palette.show' ? 'commands' : 'default'
      if (this.mode !== mode) this.show(mode)
      return
    }
    const n = this.list.querySelectorAll('li.pal-item').length
    switch (ev.key) {
      case 'ArrowDown': ev.preventDefault(); if (n) { this.moved = true; this.select((this.selected + 1) % n) } break
      case 'ArrowUp': ev.preventDefault(); if (n) { this.moved = true; this.select((this.selected - 1 + n) % n) } break
      case 'PageDown': ev.preventDefault(); if (n) { this.moved = true; this.select(Math.min(n - 1, this.selected + PAGE)) } break
      case 'PageUp': ev.preventDefault(); if (n) { this.moved = true; this.select(Math.max(0, this.selected - PAGE)) } break
      case 'Enter': ev.preventDefault(); {
        const li = this.list.querySelectorAll<HTMLElement>('li.pal-item')[this.selected]
        if (li?.dataset.pane) this.openPane(li.dataset.pane)
        else if (li?.dataset.file) void this.openFile(li.dataset.file, ev.ctrlKey || ev.metaKey) // Ctrl+Enter: beside
        else if (li?.dataset.setting) void this.editSetting(li.dataset.setting)
        else if (li?.dataset.row) void this.openRow(li.dataset.row)
        else if (li?.dataset.command) void this.runId(li.dataset.command)
      } break
      case 'Escape': ev.preventDefault(); ev.stopPropagation(); this.hide(); break
      case 'Tab': ev.preventDefault(); break // the field is the only stop
      default: return
    }
  }

  private async runId(id: string): Promise<void> {
    // Closed first: the command may open a dialog of its own, and the focus goes back to where it was.
    this.hide()
    await this.registry.run(id, 'palette')
  }

  private async editSetting(key: string): Promise<void> {
    const entry = this.entries.find(e => e.key === key)
    this.hide()
    if (entry) await this.settings.edit(entry)
  }

  /** Appends the settings the query finds, under their separator; returns how many. */
  private appendSettings(query: string, mode: PaletteMode, idBase: string): number {
    const rows = rankSettings(this.entries, query, mode)
    if (rows.length === 0) return 0
    const sep = document.createElement('li'); sep.className = 'pal-sep'; sep.setAttribute('role', 'presentation'); sep.textContent = 'configurações'
    this.list.append(sep)
    rows.forEach((r, i) => {
      const li = document.createElement('li'); li.id = `${idBase}-s${i}`; li.className = 'pal-item'; li.setAttribute('role', 'option')
      li.dataset.setting = r.entry.key
      const ic = document.createElement('span'); ic.className = 'pal-icon'; ic.append(iconEl('gear-six'))
      const text = document.createElement('span'); text.className = 'pal-text'
      text.append(marked('pal-title', r.entry.schema.title, r.titleRanges))
      if (r.group) text.append(marked('pal-group', r.group, r.groupRanges))
      const value = document.createElement('span'); value.className = 'pal-value'; value.textContent = r.value; value.title = r.value
      li.append(ic, text, value)
      this.list.append(li)
    })
    return rows.length
  }

  private openPane(id: string): void {
    this.hide()
    this.provider()?.openPane?.(id)
  }

  private async openFile(path: string, side: boolean): Promise<void> {
    this.hide()
    await this.provider()?.open(path, side)
  }

  private async openRow(id: string): Promise<void> {
    const shown = this.shownPrefix
    const paneId = shown?.rows.find(r => r.id === id)?.paneId
    this.hide()
    if (paneId !== undefined) this.prefixes.noteVisit(paneId)
    await shown?.provider?.open(id)
  }

  private leavePrefix(): void {
    this.shownPrefix?.watch?.dispose()
    this.shownPrefix = undefined
  }

  /** The list of a prefix. The rows are read on entering it and when its provider says they changed; typing only filters them. */
  private renderPrefix(prefix: string, query: string): void {
    if (this.shownPrefix?.prefix !== prefix) {
      this.leavePrefix()
      const provider = this.prefixes.provider(prefix)
      const shown = { prefix, provider, rows: provider?.rows() ?? [], text: undefined, watch: undefined as IDisposable | undefined }
      this.shownPrefix = shown
      shown.watch = provider?.onDidChange?.(() => {
        if (this.shownPrefix !== shown) return
        shown.rows = provider.rows()
        this.render()
      })
    }
    const shown = this.shownPrefix!
    const text = this.text
    const sameText = shown.text === text
    shown.text = text
    if (!sameText) this.moved = false
    const before = sameText ? this.list.querySelectorAll<HTMLElement>('li.pal-item')[this.selected]?.dataset.row : undefined
    const prevIndex = this.selected
    const scrollTop = this.list.scrollTop
    const ranked = rankRows(shown.rows, query, this.prefixes.visited())
    const idBase = `pal-opt-${++this.seq}`
    this.list.replaceChildren()
    let section: string | undefined
    ranked.forEach(({ row, title, detail }, i) => {
      if (row.section !== undefined && row.section !== section) {
        const sep = document.createElement('li'); sep.className = 'pal-sep'; sep.setAttribute('role', 'presentation'); sep.textContent = row.section
        this.list.append(sep)
      }
      section = row.section
      const li = document.createElement('li'); li.id = `${idBase}-${i}`; li.className = 'pal-item'; li.setAttribute('role', 'option')
      li.dataset.row = row.id
      const ic = document.createElement('span'); ic.className = 'pal-icon'; ic.append(iconEl(row.icon))
      const words = document.createElement('span'); words.className = 'pal-text'
      words.append(marked('pal-title', row.title, title))
      if (row.detail) words.append(marked('pal-group', row.detail, detail))
      li.append(ic, words)
      if (row.info) { const info = document.createElement('span'); info.className = 'pal-value'; info.textContent = row.info; info.title = row.info; li.append(info) }
      this.list.append(li)
    })
    this.hint.textContent = query.trim() === '' && ranked.length > 0 ? shown.provider!.placeholder : ''
    this.hint.hidden = this.hint.textContent === ''
    this.empty.hidden = ranked.length > 0
    if (ranked.length === 0) {
      this.empty.textContent = !shown.provider ? prefixOffText(this.prefixes.all().find(p => p.prefix === prefix)!)
        : shown.rows.length === 0 ? shown.provider.emptyText : `Nada encontrado para “${query.trim()}”.`
      this.input.removeAttribute('aria-activedescendant')
      return
    }
    if (sameText) this.list.scrollTop = scrollTop
    // The highlighted row stays by its id: the rows above may change under the person's Enter.
    this.select(selectionAfterRedraw({ files: ranked.map(r => r.row.id), sameText, moved: this.moved, part: 'more', prevFile: before, prevIndex }), !sameText || this.moved)
  }

  /** Quick Open's rows: the search runs in main (a worker); an answer that arrives after a newer keystroke is dropped. */
  private renderFiles(text: string): Promise<void> {
    return this.files.run(text)
  }

  /** Draws one answer. The same text keeps the person's row (by file) and the scroll; a new text starts at the first row. */
  private drawFiles(s: PaletteSearch, sameText: boolean, part: 'first' | 'more'): void {
    const rows = [...this.list.querySelectorAll<HTMLElement>('li.pal-item')]
    const idOf = (li: HTMLElement | undefined): string | undefined => li?.dataset.pane ?? li?.dataset.file ?? li?.dataset.setting
    const prevFile = idOf(rows[this.selected])
    const prevIndex = this.selected
    const scrollTop = this.list.scrollTop
    if (!sameText) this.moved = false
    this.list.replaceChildren()
    this.ranked = []
    const idBase = `pal-opt-${++this.seq}`
    const n = this.appendSettings(this.text, 'default', idBase) + s.render(this.list, idBase)
    this.dialog.dataset.pending = String(s.pending)
    if (n === 0) {
      this.empty.textContent = s.emptyText()
      this.empty.hidden = false
      this.input.removeAttribute('aria-activedescendant')
      return
    }
    this.empty.hidden = true
    const files = [...this.list.querySelectorAll<HTMLElement>('li.pal-item')].map(li => idOf(li) ?? '')
    if (sameText) this.list.scrollTop = scrollTop
    // A selection the person never moved by key must stay visible after the redraw.
    this.select(selectionAfterRedraw({ files, sameText, moved: this.moved, part, prevFile, prevIndex }), !this.moved)
  }

  private render(): void {
    this.paintPhone()
    const parsed = this.parsed()
    if (parsed.mode === 'prefix') {
      this.files.cancel()
      this.files.forget()
      this.ranked = []
      this.dialog.dataset.mode = parsed.mode
      this.renderPrefix(parsed.prefix, parsed.query)
      return
    }
    this.leavePrefix()
    const { mode, query } = parsed
    this.hint.hidden = this.text !== ''
    if (!this.hint.hidden) this.hint.textContent = prefixesHint(this.prefixes.all().filter(p => this.prefixes.provider(p.prefix)))
    const provider = this.provider()
    if (!this.phone) this.input.placeholder = (mode === 'default' ? provider?.placeholder?.() : undefined) ?? this.basePlaceholder
    if (mode === 'default' && provider) {
      // Coming from the command list (or a closed box): its rows go now, not when main answers.
      if (this.dialog.dataset.mode !== mode || this.ranked.length > 0) {
        this.ranked = []
        this.list.replaceChildren()
        this.empty.textContent = this.text.trim() === '' ? provider.hint : provider.searchingText
        this.empty.hidden = false
        this.input.removeAttribute('aria-activedescendant')
      }
      if (this.dialog.dataset.mode !== mode) this.files.forget()
      this.dialog.dataset.mode = mode
      void this.renderFiles(this.text)
      return
    }
    this.files.cancel()
    this.files.forget()
    this.list.replaceChildren()
    this.ranked = mode === 'commands' ? rankCommands(this.registry.available(), query, this.registry.recents(), this.phone !== undefined) : []
    this.dialog.dataset.mode = mode
    const base = ++this.seq
    this.appendCommands(base)
    if (this.ranked.length + this.appendSettings(query, mode, `pal-opt-${base}`) === 0) {
      this.empty.textContent = mode === 'commands' ? `Nenhum comando para “${query}”.` : COMMANDS_HINT
      this.empty.hidden = false
      this.input.removeAttribute('aria-activedescendant')
      return
    }
    this.empty.hidden = true
    this.select(0, false)
  }

  private appendCommands(base: number): void {
    const sepBefore = new Map<number, string>()
    const firstRecent = this.ranked.findIndex(r => r.section === 'recent')
    const firstStart = this.ranked.findIndex(r => r.section === 'start')
    const firstOther = this.ranked.findIndex(r => r.section === 'other')
    if (firstRecent >= 0) sepBefore.set(firstRecent, 'usados recentemente')
    if (firstStart >= 0) sepBefore.set(firstStart, 'para começar')
    if (firstOther >= 0) sepBefore.set(firstOther, 'outros comandos')
    this.ranked.forEach((r, i) => {
      const label = sepBefore.get(i)
      if (label) {
        const sep = document.createElement('li'); sep.className = 'pal-sep'; sep.setAttribute('role', 'presentation'); sep.textContent = label
        this.list.append(sep)
      }
      const li = document.createElement('li')
      li.id = `pal-opt-${base}-${i}`
      li.setAttribute('role', 'option')
      li.dataset.command = r.command.id
      li.className = 'pal-item'
      if (r.command.danger) li.classList.add('danger')
      const ic = document.createElement('span'); ic.className = 'pal-icon'
      if (r.command.icon) ic.append(iconEl(r.command.icon))
      const text = document.createElement('span'); text.className = 'pal-text'
      text.append(marked('pal-title', r.command.title, r.title))
      if (r.command.group) text.append(marked('pal-group', r.command.group, r.group))
      li.append(ic, text)
      const hint = this.registry.hint(r.command)
      if (hint) { const kbd = document.createElement('kbd'); kbd.textContent = hint; li.append(kbd) }
      this.list.append(li)
    })
  }

  private select(i: number, scroll = true): void {
    this.selected = i
    const items = this.list.querySelectorAll<HTMLElement>('li.pal-item')
    for (let k = 0; k < items.length; k++) {
      const li = items[k]!
      const on = k === i
      li.classList.toggle('selected', on)
      li.setAttribute('aria-selected', String(on))
      if (on) { this.input.setAttribute('aria-activedescendant', li.id); if (scroll) li.scrollIntoView({ block: 'nearest' }) }
    }
  }
}
