// One dockview panel = one note: a Monaco editor (app/renderer/monaco.ts) over a markdown file. The pane has no
// slot in tetherd; its identity is the file (pane params, app/shared/notes.ts) and its text lives only on disk:
//   - every change is written after a short pause (atomic write in main), so a killed app loses at most the
//     last fraction of a second of typing; the page's unload flushes what is still pending;
//   - cursor, selections, scroll and folds (Monaco's view state) go to the pane params as they change, and the
//     host writes them with the layout: the next launch reopens the tab where it was, as it was;
//   - the file is watched: a change from outside reloads the text (cursor kept) when nothing is pending here,
//     and asks when both sides changed (app/shared/notes.ts externalChangeAction);
//   - while the editor has the focus, its actions are the app's commands (the host registers what `commands()`
//     returns), so the palette lists them with their chords.
import type { DockviewPanelApi, GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import type { Command } from './commands.ts'
import { setIcon } from './icons.ts'
import { installNoteLinkMenu } from './monaco-links.ts'
import { defineTheme, type Editor, monaco, THEME_NAME, type ViewState } from './monaco.ts'
import { focusIfStillActive, followActive } from './focus-follow.ts'
import { chordFromLabel, EDITOR_GROUP, editorCommandId } from './note-rules.ts'
import { notePending, settleNote, type NoteWorkState } from './note-work.ts'
import type { PaneWork, PendingItem } from './pane-work.ts'
import { terminalFontOptions, type TerminalAppearance } from '../shared/terminal-theme.ts'
import type { ColorScheme } from '../shared/theme.ts'
import type { NoteRead, NoteWritten } from '../shared/api.ts'
import type { LineColumn } from '../shared/file-open.ts'
import { externalChangeAction, noteParams, noteTitle, type NoteView } from '../shared/notes.ts'

/** How long after the last keystroke the text is written. */
export const NOTE_SAVE_DEBOUNCE_MS = 300
/** How often, at most, the view state is handed to the host while the cursor moves. */
const VIEW_THROTTLE_MS = 250
/** For how long after loading the saved view is applied again on every layout (a viewport that was not final yet). */
const VIEW_SETTLE_MS = 3000
/** After a scroll that came from the preview, the editor's own scroll events count as its echo for this long. */
const SYNC_ECHO_MS = 160
/** A failed write is retried after this. */
const SAVE_RETRY_MS = 2000
/** How many of our own recent writes a watcher echo is matched against. */
const OWN_TEXTS_KEPT = 8

/** The files of the note panes (the note extension's side of the bus `ext:note:*`, extensions/note/ipc.ts). */
export interface NoteIo {
  read(path: string): Promise<NoteRead>
  /** Atomic write. */
  write(path: string, text: string): Promise<NoteWritten>
  /** The fire-and-forget write of a page going away (beforeunload cannot await). */
  flush(path: string, text: string): void
  /** Watches a file; a change on disk comes back as the extension's `changed` event. */
  watch(path: string): void
  unwatch(path: string): void
}

export interface NoteHost {
  io: NoteIo
  getScheme(): ColorScheme
  getAppearance(): TerminalAppearance
  /** The global word-wrap preference (settings.json `extensions.note.wordWrap`). */
  getWordWrap(): boolean
  /** Flips the global word-wrap preference; every editor follows through setWordWrap. */
  toggleWordWrap(): void
  /** The general minimap preference (settings.json `extensions.note.minimap`). */
  getMinimap(): boolean
  /** The general line-numbers preference (settings.json `extensions.note.lineNumbers`). */
  getLineNumbers(): boolean
  /** The editor's widget got or lost the keyboard. */
  onFocus(panel: NotePanel, focused: boolean): void
  /** The view state (or the path) changed: persist the pane params with the layout. */
  onViewChange(panel: NotePanel): void
  /** The text on disk and in the editor drifted apart or met again: the tab's mark follows. */
  onDirtyChange(panel: NotePanel): void
  /** The file changed outside while edits are pending here: the person decides (undefined: closed without a choice). */
  askConflict(panel: NotePanel): Promise<'keep' | 'reload' | undefined>
  /** The text in the editor changed, finished loading, or the editor went away: a preview of the file follows. */
  onSourceChange(panel: NotePanel): void
  /** The editor scrolled by the person (not echoing a preview's scroll): a preview of the file follows. */
  onScroll(panel: NotePanel): void
  /** The note now lives at another path (renamed or saved as). */
  onPathChange(panel: NotePanel, from: string): void
}

/** What a test reads of a note. */
export interface NoteSnapshot {
  id: string
  path: string
  text: string
  savedText: string
  dirty: boolean
  cursor: { lineNumber: number; column: number } | undefined
  selections: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }[]
  /** The editor's current selection (1-based), if there is an editor. */
  selection: { startLine: number; startColumn: number; endLine: number; endColumn: number } | undefined
  scrollTop: number
  /** The source line at the top (0-based, fractional): what the preview follows. */
  topLine: number
  /** The editor's viewport and content heights (why a scroll was clamped). */
  viewport: { width: number; height: number; scrollHeight: number }
  focused: boolean
  error: string | undefined
}

type ConflictChoice = 'keep' | 'reload' | undefined

/** The file changed outside while edits were pending: the person has not settled it yet. */
interface NoteConflict {
  /** The disk's text the question is about: an answer only acts on this version. */
  readonly shown: string
  /** The question is on screen, or on its way back to it. */
  asking: boolean
}

/** What the tabs on one file share, as they share its Monaco model: one tab must not write what another one holds back. */
interface NoteFile {
  /** The tabs on the file, including the ones still reading it. */
  readonly panels: Set<NotePanel>
  /** The text as last known to be on disk (what we wrote, or what we read). */
  savedText: string
  /** The last texts we wrote (newest last): a watcher event that reads one of them back is our own echo. */
  ownTexts: string[]
  saving: Promise<void> | undefined
  /** A change told by the watcher is being read: no write starts before what it holds is known. */
  checking: Promise<void> | undefined
  /** While there is one, nothing writes to the file. */
  conflict: NoteConflict | undefined
  /**
   * The person chose the editor's text over this version of the file, and it is not there yet: the text is pending
   * whatever it is (an empty one too), and only goes out after a read finds no other version.
   */
  overwrite: { readonly seen: string } | undefined
  askTimer: ReturnType<typeof setTimeout> | undefined
}

const noteFiles = new WeakMap<monaco.editor.ITextModel, NoteFile>()

const newNoteFile = (): NoteFile => ({ panels: new Set(), savedText: '', ownTexts: [], saving: undefined, checking: undefined, conflict: undefined, overwrite: undefined, askTimer: undefined })

function noteFileOf(model: monaco.editor.ITextModel): NoteFile {
  let file = noteFiles.get(model)
  if (!file) { file = newNoteFile(); noteFiles.set(model, file) }
  return file
}

export class NotePanel implements IContentRenderer, PaneWork {
  readonly element: HTMLElement
  id = ''
  path = ''
  /** The folder the file was opened from (Quick Open's root), when it was. */
  cwd: string | undefined
  editor: Editor | undefined
  private model: monaco.editor.ITextModel | undefined
  private api: DockviewPanelApi | undefined
  private readonly host: NoteHost
  private readonly editorHost: HTMLElement
  private readonly state: { root: HTMLElement; icon: HTMLElement; title: HTMLElement; text: HTMLElement; retry: HTMLButtonElement }
  private file = newNoteFile()
  private wasDirty = false
  private saveTimer: ReturnType<typeof setTimeout> | undefined
  private viewTimer: ReturnType<typeof setTimeout> | undefined
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private initialView: NoteView | undefined
  private disposed = false
  /** The file was read (or is missing): until then nothing of this tab is written. A failed read does not count. */
  private loaded = false
  private loading = false
  private focused = false
  private watching = false
  private lastError: string | undefined
  /** NoteWorkState.revision. */
  private revision = 0
  private readonly disposers: Array<{ dispose(): void }> = []

  constructor(host: NoteHost) {
    this.host = host
    this.element = document.createElement('div')
    this.element.className = 'note-panel'
    this.element.dataset.editor = 'note'
    this.editorHost = document.createElement('div')
    this.editorHost.className = 'note-editor'
    const root = document.createElement('div'); root.className = 'note-state'; root.hidden = true
    root.setAttribute('role', 'status')
    const card = document.createElement('div'); card.className = 'card'
    const ic = document.createElement('span'); ic.className = 'i'
    const title = document.createElement('h3')
    const text = document.createElement('p')
    const retry = document.createElement('button'); retry.type = 'button'; retry.hidden = true
    retry.textContent = 'Tentar de novo'
    retry.addEventListener('click', () => { void this.load() })
    card.append(ic, title, text, retry)
    root.append(card)
    this.state = { root, icon: ic, title, text, retry }
    this.element.append(this.editorHost, root)
  }

  init(params: GroupPanelPartInitParameters): void {
    this.api = params.api
    this.id = params.api.id
    this.element.dataset.noteId = this.id
    const note = noteParams(params.params)
    if (!note) {
      this.showState('warning', 'Nota sem arquivo', 'Esta aba não aponta para nenhum arquivo.')
      return
    }
    this.path = note.path
    this.cwd = note.cwd
    this.minimapOverride = note.minimap
    this.lineNumbersOverride = note.lineNumbers
    this.wordWrapOverride = note.wordWrap
    this.initialView = note.view
    this.createEditor()
    this.disposers.push(followActive(params.api, () => this.focus()))
    void this.load()
  }

  private createEditor(): void {
    const appearance = this.host.getAppearance()
    const font = terminalFontOptions(appearance)
    const theme = defineTheme(this.host.getScheme())
    const uri = monaco.Uri.file(this.path)
    // No language named: Monaco takes it from the file's extension (markdown for notes, the type for files Quick Open opens).
    this.model = monaco.editor.getModel(uri) ?? monaco.editor.createModel('', undefined, uri)
    this.file = noteFileOf(this.model)
    this.file.panels.add(this)
    this.editor = monaco.editor.create(this.editorHost, {
      model: this.model,
      theme,
      automaticLayout: true,
      fontFamily: font.fontFamily,
      fontSize: font.fontSize,
      fontWeight: String(font.fontWeight),
      fontLigatures: appearance.ligatures,
      lineHeight: Math.round(font.fontSize * font.lineHeight),
      wordWrap: this.wordWrapEnabled() ? 'on' : 'off',
      wrappingIndent: 'same',
      minimap: { enabled: this.minimapEnabled(), renderCharacters: false },
      folding: true,
      foldingHighlight: false,
      showFoldingControls: 'mouseover',
      lineNumbers: this.lineNumbersEnabled() ? 'on' : 'off',
      glyphMargin: false,
      renderWhitespace: 'selection',
      renderLineHighlight: 'line',
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      cursorBlinking: 'smooth',
      cursorSmoothCaretAnimation: 'on',
      padding: { top: 8, bottom: 8 },
      multiCursorModifier: 'alt',
      columnSelection: false,
      stickyScroll: { enabled: true },
      unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: true },
      occurrencesHighlight: 'off',
      quickSuggestions: false,
      suggestOnTriggerCharacters: false,
      wordBasedSuggestions: 'off',
      acceptSuggestionOnEnter: 'off',
      tabCompletion: 'off',
      parameterHints: { enabled: false },
      links: true,
      dragAndDrop: true,
      fixedOverflowWidgets: true,
      ariaLabel: 'Nota',
      tabSize: 2,
      insertSpaces: true,
    })
    const editor = this.editor
    // Completion is on for JSON only (the language service completes settings.json from its schema); notes and other files keep it off.
    if (this.model.getLanguageId() === 'json') {
      editor.updateOptions({ quickSuggestions: { strings: true, other: true, comments: false }, suggestOnTriggerCharacters: true, acceptSuggestionOnEnter: 'on', tabCompletion: 'on' })
    }
    // Right click on a link: the link's rows on top of the editor's menu (monaco-links.ts).
    installNoteLinkMenu(editor, () => this.path.replace(/[\\/][^\\/]*$/, ''))
    // A wheel turn is the person taking over the scroll: the saved view stops being re-applied.
    this.editorHost.addEventListener('wheel', () => { this.pendingView = undefined }, { passive: true })
    // VS Code's Alt+Z, which Monaco alone does not ship.
    editor.addAction({
      id: 'tether.toggleWordWrap', label: 'Alternar quebra de linha', keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.KeyZ],
      run: () => this.host.toggleWordWrap(),
    })
    this.disposers.push(
      editor.onDidChangeModelContent(() => { this.revision++; this.pendingView = undefined; this.scheduleSave(); this.scheduleView(); this.syncDirty(); if (this.loaded) this.host.onSourceChange(this) }),
      editor.onDidChangeCursorSelection(e => { if (e.reason === monaco.editor.CursorChangeReason.Explicit) this.pendingView = undefined; this.scheduleView() }),
      editor.onDidScrollChange(() => { this.scheduleView(); this.scrolled() }),
      editor.onDidChangeHiddenAreas(() => this.scheduleView()),
      // The restored scroll is clamped to the viewport the editor had at the time (a tab still hidden, a window
      // the OS resizes right after): the saved view is applied again on the layouts that follow, for a moment.
      editor.onDidLayoutChange(() => this.reapplyPendingView()),
      editor.onDidFocusEditorWidget(() => { this.focused = true; this.host.onFocus(this, true) }),
      editor.onDidBlurEditorWidget(() => { this.focused = false; this.flushView(); this.host.onFocus(this, false) }),
    )
  }

  /** The saved view still to settle (dropped at the first thing the person does in the editor). */
  private pendingView: NoteView | undefined
  private pendingUntil = 0

  private reapplyPendingView(): void {
    if (!this.pendingView || !this.editor) return
    if (Date.now() > this.pendingUntil) { this.pendingView = undefined; return }
    try { this.editor.restoreViewState(this.pendingView as unknown as ViewState) } catch { this.pendingView = undefined }
  }

  // ---------- the file ----------

  private async load(): Promise<void> {
    if (this.loading || this.loaded || this.disposed) return
    this.loading = true
    let path: string
    let r: NoteRead
    do { // renamed during the read: the old name's answer (missing, by then) says nothing of this file
      path = this.path
      r = await this.readFile(path)
    } while (path !== this.path && !this.disposed)
    this.loading = false
    if (this.disposed || !this.model || !this.editor) return
    if (!r.ok && !r.missing) {
      // Not an empty note: the text is unknown, so there is nothing to edit nor to write (`loaded` stays false).
      this.editor.updateOptions({ readOnly: true })
      this.showState('x-circle', 'Não foi possível ler a nota', r.message, true)
      if (this.api) focusIfStillActive(this.api, () => this.focus())
      return
    }
    this.editor.updateOptions({ readOnly: false })
    this.hideState()
    // Another tab has the file: its text (maybe not written yet) stays, and what the disk holds is judged as any change.
    const shared = this.loadedPanel() !== undefined
    if (!shared) {
      // Missing (created a moment ago and already gone, or opened from a stale layout): an empty note that the first keystroke recreates.
      const text = r.ok ? r.text : ''
      this.file.savedText = text
      this.model.setValue(text)
    }
    this.loaded = true
    if (this.initialView) {
      try {
        this.editor.restoreViewState(this.initialView as unknown as ViewState)
        this.pendingView = this.initialView
        this.pendingUntil = Date.now() + VIEW_SETTLE_MS
      } catch (err) { console.warn(`nota ${this.id}: estado da visão ignorado`, err) }
    }
    this.syncDirty()
    this.watch()
    if (shared) void this.onExternalChange()
    this.host.onSourceChange(this)
    if (this.pendingReveal) { const p = this.pendingReveal; this.pendingReveal = undefined; this.reveal(p) }
    if (this.api) focusIfStillActive(this.api, () => this.focus())
  }

  private pendingReveal: LineColumn | undefined

  /** Puts the cursor at a line (and column), centred, as Quick Open's `file:42:7` asks; waits for the text when it is still loading. */
  reveal(pos: LineColumn): void {
    if (!this.loaded || !this.editor || !this.model) { this.pendingReveal = pos; return }
    const lineNumber = Math.min(Math.max(1, pos.line), this.model.getLineCount())
    const column = Math.min(Math.max(1, pos.column ?? 1), this.model.getLineMaxColumn(lineNumber))
    this.pendingView = undefined
    if (pos.endLine !== undefined || pos.endColumn !== undefined) {
      // Clamped like the start: the file may have changed since the match was found.
      const endLineNumber = Math.min(Math.max(1, pos.endLine ?? pos.line), this.model.getLineCount())
      const endColumn = Math.min(Math.max(1, pos.endColumn ?? column), this.model.getLineMaxColumn(endLineNumber))
      const range = { startLineNumber: lineNumber, startColumn: column, endLineNumber, endColumn }
      this.editor.setSelection(range)
      this.editor.revealRangeInCenter(range)
    } else {
      this.editor.setPosition({ lineNumber, column })
      this.editor.revealPositionInCenter({ lineNumber, column })
    }
    this.scheduleView()
  }

  // ---------- scroll sync with the preview ----------

  /** Until when the editor's scroll events are the echo of a preview's (they are not told back to it). */
  private syncSuppressUntil = 0

  /** Where the editor stopped after a scroll the preview asked for: its scroll event, whenever it comes, is the echo. */
  private expectedTop: number | undefined

  private scrolled(): void {
    const top = this.editor?.getScrollTop() ?? 0
    if (this.expectedTop !== undefined && Math.abs(top - this.expectedTop) <= 1.5) return
    this.expectedTop = undefined
    if (performance.now() >= this.syncSuppressUntil) this.host.onScroll(this)
  }

  get isDisposed(): boolean { return this.disposed }
  /** The editor is on screen (its tab is the visible one): a hidden editor has no viewport to scroll. */
  get isShown(): boolean { return this.editorHost.clientHeight > 0 }
  /** The text has been read from the file (the editor holds the file's content, not the empty start). */
  get isReady(): boolean { return this.loaded && !this.disposed }

  /** The source line at the top of the editor, 0-based and fractional (3.5: halfway down the fourth line), by what is drawn (wrapped and folded lines count as they look). */
  topLine(): number {
    const e = this.editor
    if (!e) return 0
    const first = e.getVisibleRanges()[0]?.startLineNumber ?? 1
    const top = e.getTopForLineNumber(first)
    const height = Math.max(1, e.getTopForLineNumber(first + 1) - top)
    const fraction = Math.min(1, Math.max(0, (e.getScrollTop() - top) / height))
    return first - 1 + fraction
  }

  /** Scrolls so that source line `line` (0-based, fractional) is at the top; the echo is not told back to the preview. */
  scrollToLine(line: number): void {
    const e = this.editor
    if (!e || !this.model) return
    const whole = Math.min(this.model.getLineCount() - 1, Math.max(0, Math.floor(line)))
    const top = e.getTopForLineNumber(whole + 1)
    const next = whole + 2 <= this.model.getLineCount() ? e.getTopForLineNumber(whole + 2) : top + e.getOption(monaco.editor.EditorOption.lineHeight)
    this.syncSuppressUntil = performance.now() + SYNC_ECHO_MS
    this.pendingView = undefined
    e.setScrollTop(top + Math.min(1, Math.max(0, line - whole)) * (next - top), monaco.editor.ScrollType.Immediate)
    this.expectedTop = e.getScrollTop()
  }

  private watch(): void {
    if (this.watching || this.disposed) return
    this.watching = true
    this.host.io.watch(this.path)
  }

  private unwatch(): void {
    if (!this.watching) return
    this.watching = false
    this.host.io.unwatch(this.path)
  }

  private get savedText(): string { return this.file.savedText }
  private get saving(): Promise<void> | undefined { return this.file.saving }
  private get conflictOpen(): boolean { return this.file.conflict !== undefined }

  /** A tab that holds the text of `file` (its editor can act for all of them), if any is left. */
  private loadedPanel(file = this.file): NotePanel | undefined {
    for (const p of file.panels) if (p.loaded && !p.disposed) return p
    return undefined
  }

  /** This tab no longer shows `file`. Without a tab that holds its text, what was known of the disk and an open conflict go too. */
  private leaveFile(file: NoteFile): void {
    file.panels.delete(this)
    if (this.loadedPanel(file)) return
    if (file.askTimer) clearTimeout(file.askTimer)
    Object.assign(file, { savedText: '', ownTexts: [], conflict: undefined, overwrite: undefined, askTimer: undefined })
  }

  get text(): string { return this.model?.getValue() ?? '' }
  get dirty(): boolean { return this.loaded && (this.file.overwrite !== undefined || this.text !== this.savedText) }

  private syncDirty(): void {
    const d = this.dirty
    if (d === this.wasDirty) return
    this.wasDirty = d
    this.host.onDirtyChange(this)
  }

  /** The disk is known to hold `text`: every tab on the file follows. */
  private markSaved(file: NoteFile, text: string): void {
    file.savedText = text
    file.overwrite = undefined
    for (const p of file.panels) { p.clearError(); p.syncDirty() }
  }

  private clearError(): void {
    if (this.lastError === undefined) return
    this.lastError = undefined
    this.hideState()
  }

  /** A read that throws is a failed read. */
  private async readFile(path: string): Promise<NoteRead> {
    try {
      return await this.host.io.read(path)
    } catch (err) {
      return { ok: false, missing: false, message: err instanceof Error ? err.message : String(err) }
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => { this.saveTimer = undefined; void this.save() }, NOTE_SAVE_DEBOUNCE_MS)
  }

  /**
   * Writes the text now (serialized per file: one write in flight; a change during it is written by the next debounce).
   * Nothing is written while a conflict is open, and a change being read is judged first.
   */
  save(): Promise<void> {
    const file = this.file
    const busy = file.saving ?? file.checking
    if (busy) return busy.then(() => this.save())
    if (!this.loaded || this.disposed || file.conflict || !this.dirty) return Promise.resolve()
    if (!this.bufferIsMine()) return Promise.resolve()
    file.saving = this.write(file).finally(() => { file.saving = undefined })
    return file.saving
  }

  private async write(file: NoteFile): Promise<void> {
    const path = this.path
    let text = this.text
    if (file.overwrite) {
      const { seen } = file.overwrite
      const r = await this.readFile(path)
      const panel = this.loadedPanel(file)
      // Renamed during the read: the choice went with the note, which saves at its new name; a tab left here does it again.
      if (this.file !== file) { panel?.scheduleSave(); return }
      // What was typed during the read goes too. A note closed during it still writes what it had, over `seen` only.
      if (panel) text = panel.text
      const disk = r.ok ? r.text : undefined
      if (!r.ok && !r.missing) {
        if (panel) { this.openConflict(file, seen); this.conflictUnread(file, panel, r.message) }
        return
      }
      if (disk !== undefined && disk === text) { this.markSaved(file, text); return }
      if (disk !== undefined && disk !== seen) {
        if (panel) { this.openConflict(file, disk); void panel.ask(file) }
        return
      }
    }
    let r: NoteWritten
    try { r = await this.host.io.write(path, text) } catch (err) { r = { ok: false, message: err instanceof Error ? err.message : String(err) } }
    if (r.ok) {
      this.rememberOwn(file, text)
      // Renamed meanwhile: the file at the new name may hold this write.
      if (this.file !== file) this.rememberOwn(this.file, text)
      this.markSaved(file, text)
    } else (this.loadedPanel(file) ?? this).writeFailed(r.message)
  }

  private writeFailed(message: string): void {
    this.lastError = message
    console.error(`nota ${this.path}: não foi possível gravar: ${message}`)
    this.showState('warning', 'Não foi possível gravar a nota', `${message}\nO texto continua aqui; a gravação é tentada de novo.`)
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => { this.retryTimer = undefined; this.scheduleSave() }, SAVE_RETRY_MS)
    this.syncDirty()
  }

  /** Writes what is pending and says whether all of it is on disk (false: a failed write, an open conflict, still being typed). */
  settle(): Promise<boolean> {
    return settleNote(() => this.workState(), () => this.save())
  }

  pending(): readonly PendingItem[] { return notePending(this.workState()) }

  private workState(): NoteWorkState {
    return {
      loaded: this.loaded, disposed: this.disposed, dirty: this.dirty, saving: this.saving !== undefined,
      conflict: this.conflictOpen, saveFailed: this.lastError !== undefined, revision: this.revision,
    }
  }

  /** The page is going away: whatever is pending is sent now (fire-and-forget; main writes it), except over a version of the file it cannot check first. */
  flush(): void {
    if (!this.loaded || this.disposed) return
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = undefined }
    if (this.conflictOpen || this.file.overwrite || !this.dirty || !this.bufferIsMine()) return
    const text = this.text
    this.host.io.flush(this.path, text)
    this.file.savedText = text
    this.rememberOwn(this.file, text)
  }

  private rememberOwn(file: NoteFile, text: string): void {
    file.ownTexts = [...file.ownTexts.filter(t => t !== text), text].slice(-OWN_TEXTS_KEPT)
  }

  /** The file changed on disk (main's watcher). With a question open it is left for the answer, which reads the disk again. */
  async onExternalChange(): Promise<void> {
    const file = this.file
    if (this.disposed) return
    const check = (file.checking ?? Promise.resolve()).then(() => this.checkDisk(file))
    const checking = check.then(() => {}).finally(() => { if (file.checking === checking) file.checking = undefined })
    file.checking = checking
    await checking
    // Outside `checking`: the answer may write, and a write waits for the check.
    await this.loadedPanel(file)?.ask(file)
  }

  private async checkDisk(file: NoteFile): Promise<void> {
    if (file.saving) await file.saving // no other starts while `checking` is set
    const asker = this.loadedPanel(file)
    if (!asker || file.conflict) return
    const r = await this.readFile(asker.path)
    if (asker.file !== file) void asker.onExternalChange() // renamed during the read: judged again at the new name
    const panel = this.loadedPanel(file)
    if (!panel || !r.ok) return // gone or unreadable: the next save recreates it
    if (file.overwrite) {
      if (r.text === panel.text) this.markSaved(file, r.text)
      else if (r.text !== file.overwrite.seen) this.openConflict(file, r.text)
      return
    }
    const action = externalChangeAction({ diskText: r.text, editorText: panel.text, savedText: file.savedText, ownTexts: file.ownTexts })
    if (action === 'reload') panel.replaceText(r.text)
    else if (action === 'ask') this.openConflict(file, r.text)
    // Only the editor's own text counts as saved; an echo of an earlier write leaves the pending edits pending.
    else if (r.text === panel.text) this.markSaved(file, r.text)
  }

  private openConflict(file: NoteFile, shown: string): void {
    file.conflict = { shown, asking: false }
    file.overwrite = undefined
    for (const p of file.panels) { p.revision++; p.clearError() } // the question takes its place, over the text
  }

  /** Puts the question of the open conflict to the person, once; the answer acts for every tab on the file. */
  private async ask(file: NoteFile): Promise<void> {
    const conflict = file.conflict
    if (!conflict || conflict.asking) return
    conflict.asking = true
    let choice: ConflictChoice
    let failed = false
    try { choice = await this.host.askConflict(this) } catch (err) {
      failed = true
      console.error(`nota ${this.path}: não foi possível perguntar sobre o conflito`, err)
    }
    // A rename during the question takes the conflict to the new file; a tab left on the old one still has it.
    for (const f of new Set([file, this.file])) {
      if (f.conflict !== conflict) continue
      if (failed) this.askLater(f)
      else await this.decide(f, choice)
    }
  }

  /** The disk could not be read for the answer: nothing is decided. */
  private conflictUnread(file: NoteFile, panel: NotePanel, message: string): void {
    panel.showState('warning', 'Não foi possível ler o arquivo', `${message}\nO texto continua aqui e nada foi gravado; a leitura é tentada de novo.`)
    panel.lastError = message
    this.askLater(file)
  }

  /** The conflict stays open; after a pause the disk is read and the question comes back. */
  private askLater(file: NoteFile): void {
    if (file.conflict) file.conflict.asking = true
    if (file.askTimer) clearTimeout(file.askTimer)
    file.askTimer = setTimeout(() => { file.askTimer = undefined; void this.decide(file, undefined) }, SAVE_RETRY_MS)
  }

  /**
   * Acts on the answer, only while the disk still holds the version the question was about: another version is asked
   * about again, and a failed read decides nothing. Without a choice, only asks (or ends a conflict that is no longer one).
   */
  private async decide(file: NoteFile, choice: ConflictChoice): Promise<void> {
    const conflict = file.conflict
    const asker = this.loadedPanel(file)
    if (!conflict || !asker) return
    if (choice === 'keep') { // `write` reads the disk before it writes
      file.conflict = undefined
      file.overwrite = { seen: conflict.shown }
      await asker.save()
      return
    }
    const r = await this.readFile(asker.path)
    if (file.conflict !== conflict) {
      if (asker.file.conflict === conflict) await asker.decide(asker.file, choice) // renamed during the read
      return
    }
    const panel = this.loadedPanel(file)
    if (!panel) return
    if (!r.ok && !r.missing) { this.conflictUnread(file, panel, r.message); return }
    const disk = r.ok ? r.text : undefined
    if (disk !== undefined && disk === panel.text) {
      file.conflict = undefined
      this.markSaved(file, disk)
    } else if (choice === 'reload' && disk === conflict.shown) {
      file.conflict = undefined
      panel.replaceText(disk)
    } else {
      this.openConflict(file, disk ?? conflict.shown)
      await panel.ask(file)
    }
  }

  /** The disk's text into the editor, as one undoable edit, with the cursor where it was (clamped by Monaco). */
  private replaceText(text: string): void {
    if (!this.editor || !this.model) return
    const view = this.editor.saveViewState()
    this.editor.executeEdits('disk', [{ range: this.model.getFullModelRange(), text }])
    this.editor.pushUndoStop()
    if (view) this.editor.restoreViewState(view)
    this.markSaved(this.file, text)
    this.scheduleView()
  }

  /** The note now lives at `path` (renamed or saved as): the watcher, the title and the params follow. */
  setPath(path: string): void {
    if (path === this.path) return
    this.unwatch()
    const from = this.path
    this.path = path
    this.rebindModel()
    this.api?.setTitle(noteTitle(path))
    if (this.loaded) this.watch()
    this.flushView()
    this.host.onPathChange(this, from)
    if (this.dirty) this.scheduleSave()
  }

  /**
   * The buffer is Monaco's model, shared by uri between the tabs on one file: after the path changes, the model must be
   * the new file's. Kept under the old uri, a note opened later on the old name would pick this very buffer and the two
   * tabs would autosave each other's text into two files (the data loss of 09/11). Another tab already on the new file
   * shares its model (same file); else a fresh model takes this text. The old model goes when no editor shows it.
   * What is known of the disk, and an open conflict, go with the text.
   */
  private rebindModel(): void {
    if (!this.editor || !this.model) return
    const uri = monaco.Uri.file(this.path)
    if (this.model.uri.toString() === uri.toString()) return
    const old = this.model
    const text = old.getValue()
    const view = this.editor.saveViewState()
    const existing = monaco.editor.getModel(uri)
    // Not read yet: there is no text of this note to take along (and none to put over another tab's).
    if (this.loaded && existing && existing.getValue() !== text) existing.setValue(text)
    this.model = existing ?? monaco.editor.createModel(this.loaded ? text : '', undefined, uri)
    const from = this.file
    this.file = noteFileOf(this.model)
    this.file.panels.add(this)
    if (this.loaded) {
      Object.assign(this.file, { savedText: from.savedText, ownTexts: from.ownTexts, conflict: from.conflict, overwrite: from.overwrite })
      if (from.conflict && from.askTimer) this.askLater(this.file)
    }
    this.leaveFile(from)
    this.editor.setModel(this.model)
    if (view) this.editor.restoreViewState(view)
    if (!monaco.editor.getEditors().some(e => e.getModel() === old)) old.dispose()
  }

  /** The buffer is this note's file's (never write one file's text into another). */
  private bufferIsMine(): boolean {
    const mine = !!this.model && this.model.uri.toString() === monaco.Uri.file(this.path).toString()
    if (!mine) console.error(`nota ${this.path}: o texto em memória não é deste arquivo (${this.model?.uri.toString() ?? 'sem modelo'}); não gravado`)
    return mine
  }

  /** "Salvar como…": the text goes to `path`, which becomes the note's file. Refused while this note or that file has a conflict open, and before the note is read. */
  async saveAs(path: string): Promise<boolean> {
    if (!this.loaded) { console.error(`nota: salvar como ${path} recusado: a nota ainda não foi lida`); return false }
    if (this.saving) await this.saving
    const refused = (): boolean => {
      const target = monaco.editor.getModel(monaco.Uri.file(path))
      const there = target ? noteFiles.get(target) : undefined
      const held = this.conflictOpen || there?.conflict !== undefined || (there !== this.file && there?.overwrite !== undefined)
      if (held) console.error(`nota: salvar como ${path} recusado: há um conflito com o arquivo no disco à espera de resposta`)
      return held
    }
    if (refused()) return false
    const text = this.text
    const r = await this.host.io.write(path, text)
    if (!r.ok) { console.error(`nota: salvar como ${path} falhou: ${r.message}`); return false }
    // A conflict opened during the write (which cannot be taken back): the note stays with its file until it is settled.
    if (refused()) return false
    this.setPath(path)
    this.markSaved(this.file, text)
    return true
  }

  // ---------- view state ----------

  viewState(): NoteView | undefined {
    const v = this.editor?.saveViewState()
    return v ? (v as unknown as NoteView) : undefined
  }

  private scheduleView(): void {
    if (this.viewTimer || !this.loaded) return
    this.viewTimer = setTimeout(() => { this.viewTimer = undefined; this.flushView() }, VIEW_THROTTLE_MS)
  }

  private flushView(): void {
    if (this.viewTimer) { clearTimeout(this.viewTimer); this.viewTimer = undefined }
    if (this.loaded && !this.disposed) this.host.onViewChange(this)
  }

  // ---------- look ----------

  focus(): void {
    if (!this.state.root.hidden && !this.state.retry.hidden) this.state.retry.focus()
    else this.editor?.focus()
  }

  /** The wordWrap option the editor runs with right now ("on" / "off"). */
  wordWrapOption(): string { return this.editor ? String(this.editor.getOption(monaco.editor.EditorOption.wordWrap)) : '' }

  /** This editor's own minimap choice (undefined: follows the general setting). Persisted in the pane params. */
  minimapOverride: boolean | undefined

  /** Whether the minimap shows: the editor's own choice wins over the general setting. */
  minimapEnabled(): boolean { return this.minimapOverride ?? this.host.getMinimap() }

  /** What the editor really runs with: the minimap option and the width of Monaco's element (0 when hidden, or when the tab is not showing). */
  minimapShown(): { option: boolean; width: number } {
    const el = this.element.querySelector<HTMLElement>('.monaco-editor .minimap')
    return { option: !!this.editor?.getOption(monaco.editor.EditorOption.minimap).enabled, width: el ? el.offsetWidth : 0 }
  }

  /** Applies the effective minimap to the editor (after the general setting or the override changed). */
  refreshMinimap(): void { this.editor?.updateOptions({ minimap: { enabled: this.minimapEnabled(), renderCharacters: false } }) }

  /** "Minimapa deste editor": flips what the editor shows now as its own choice; undefined resets it to the general setting. */
  setMinimapOverride(value: boolean | undefined): void {
    this.minimapOverride = value
    this.refreshMinimap()
    this.flushView()
  }

  /** This editor's own line-numbers choice (undefined: follows the general setting). Persisted in the pane params. */
  lineNumbersOverride: boolean | undefined

  /** Whether the line numbers show: the editor's own choice wins over the general setting. */
  lineNumbersEnabled(): boolean { return this.lineNumbersOverride ?? this.host.getLineNumbers() }

  /** What the editor really runs with: the lineNumbers render type and the width of Monaco's gutter numbers (0 when hidden, or when the tab is not showing). */
  lineNumbersShown(): { option: number; width: number } {
    const el = this.element.querySelector<HTMLElement>('.monaco-editor .line-numbers')
    return { option: this.editor ? this.editor.getOption(monaco.editor.EditorOption.lineNumbers).renderType : -1, width: el ? el.offsetWidth : 0 }
  }

  /** Applies the effective line numbers to the editor (after the general setting or the override changed). */
  refreshLineNumbers(): void { this.editor?.updateOptions({ lineNumbers: this.lineNumbersEnabled() ? 'on' : 'off' }) }

  /** "Números de linha deste editor": sets the editor's own choice; undefined resets it to the general setting. */
  setLineNumbersOverride(value: boolean | undefined): void {
    this.lineNumbersOverride = value
    this.refreshLineNumbers()
    this.flushView()
  }

  /** This editor's own word-wrap choice (undefined: follows the general setting). Persisted in the pane params. */
  wordWrapOverride: boolean | undefined

  /** Whether long lines wrap: the editor's own choice wins over the general setting. */
  wordWrapEnabled(): boolean { return this.wordWrapOverride ?? this.host.getWordWrap() }

  /** Applies the effective word wrap to the editor (after the general setting or the override changed). */
  refreshWordWrap(): void { this.editor?.updateOptions({ wordWrap: this.wordWrapEnabled() ? 'on' : 'off' }) }

  /** "Quebra de linha deste editor": sets the editor's own choice; undefined resets it to the general setting. */
  setWordWrapOverride(value: boolean | undefined): void {
    this.wordWrapOverride = value
    this.refreshWordWrap()
    this.flushView()
  }

  setAppearance(appearance: TerminalAppearance): void {
    const font = terminalFontOptions(appearance)
    this.editor?.updateOptions({ fontFamily: font.fontFamily, fontSize: font.fontSize, fontWeight: String(font.fontWeight), fontLigatures: appearance.ligatures, lineHeight: Math.round(font.fontSize * font.lineHeight) })
  }

  private showState(ic: Parameters<typeof icon>[0], title: string, text: string, retry = false): void {
    setIcon(this.state.icon, ic)
    this.state.title.textContent = title
    this.state.text.textContent = text
    this.state.retry.hidden = !retry
    this.state.root.style.pointerEvents = retry ? 'auto' : '' // the card lets clicks through, but not to its button
    this.state.root.hidden = false
  }

  private hideState(): void { this.state.root.hidden = true }

  // ---------- the editor's actions as commands ----------

  /** Every action the editor supports, as commands available while an editor has the focus (`focus === 'editor'`). */
  commands(): Command[] {
    const editor = this.editor
    if (!editor) return []
    const keybindings = (editor as unknown as { _standaloneKeybindingService?: { lookupKeybinding(id: string): { getLabel(): string | null } | undefined } })._standaloneKeybindingService
    const seen = new Set<string>()
    const out: Command[] = []
    for (const action of editor.getSupportedActions()) {
      if (!action.label) continue
      const id = editorCommandId(action.id)
      if (seen.has(id)) continue
      seen.add(id)
      const label = keybindings?.lookupKeybinding(action.id)?.getLabel() ?? undefined
      const chord = label ? chordFromLabel(label) : undefined
      out.push({
        id, title: action.label, group: EDITOR_GROUP, icon: 'note-pencil',
        ...(chord ? { displayChord: chord } : {}),
        when: ctx => ctx.focus === 'editor',
        run: () => { if (this.disposed) return; editor.focus(); return Promise.resolve(action.run()).then(() => undefined) },
      })
    }
    return out
  }

  // ---------- tests ----------

  snapshot(): NoteSnapshot {
    const pos = this.editor?.getPosition()
    const sel = this.editor?.getSelection()
    return {
      id: this.id, path: this.path, text: this.text, savedText: this.savedText, dirty: this.dirty,
      cursor: pos ? { lineNumber: pos.lineNumber, column: pos.column } : undefined,
      selections: (this.editor?.getSelections() ?? []).map(s => ({ startLineNumber: s.startLineNumber, startColumn: s.startColumn, endLineNumber: s.endLineNumber, endColumn: s.endColumn })),
      selection: sel ? { startLine: sel.startLineNumber, startColumn: sel.startColumn, endLine: sel.endLineNumber, endColumn: sel.endColumn } : undefined,
      scrollTop: this.editor?.getScrollTop() ?? 0,
      topLine: this.topLine(),
      viewport: { width: this.editor?.getLayoutInfo().width ?? 0, height: this.editor?.getLayoutInfo().height ?? 0, scrollHeight: this.editor?.getScrollHeight() ?? 0 },
      focused: this.focused,
      error: this.lastError,
    }
  }

  dispose(): void {
    if (this.disposed) return
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = undefined }
    if (this.viewTimer) { clearTimeout(this.viewTimer); this.viewTimer = undefined }
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = undefined }
    // What is still pending goes to disk (another tab that holds the same text writes it itself; an open conflict holds it
    // back); the params get the last view state before the pane is serialized elsewhere (a move).
    const heir = [...this.file.panels].find(p => p !== this && p.loaded)
    if (heir) heir.scheduleSave()
    else this.flush()
    if (this.loaded) this.host.onViewChange(this)
    this.disposed = true
    this.leaveFile(this.file)
    this.unwatch()
    for (const d of this.disposers.splice(0)) d.dispose()
    this.editor?.dispose()
    this.editor = undefined
    // Told after the editor is gone: the host drops the actions it had registered for this note.
    this.focused = false
    this.host.onFocus(this, false)
    this.host.onSourceChange(this)
    // The model is shared by uri: it goes when no editor shows it any more.
    if (this.model && !monaco.editor.getEditors().some(e => e.getModel() === this.model)) this.model.dispose()
    this.model = undefined
  }
}


export { THEME_NAME }
