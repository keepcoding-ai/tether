// One dockview panel = one note: a Monaco editor (app/renderer/monaco.ts) over a markdown file. The pane has no
// slot in tetherd; its identity is the file (pane params, app/shared/notes.ts) and its text lives only on disk:
//   - every change is written after a short pause (atomic write in main), so a killed app loses at most the
//     last fraction of a second of typing; the page's unload flushes what is still pending. The file is read first: a
//     version the note does not know is asked about, and nothing is written while the read fails (a flush cannot wait for it);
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
/** How many texts the disk may hold, beside `savedText`, are kept (NoteFile.unconfirmed). */
const UNCONFIRMED_KEPT = 8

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
  /** "Salvar como…" did not happen: tells the person why; resolves when it was read. */
  saveAsFailed(reason: string): Promise<void>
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
  /** The person closed the question without a choice: it only comes back with "Resolver", in the notice of every tab. */
  readonly postponed: boolean
}

/** What the tabs on one file share, as they share its Monaco model: one tab must not write what another one holds back. */
interface NoteFile {
  /** The tabs on the file, including the ones still reading it. */
  readonly panels: Set<NotePanel>
  /** The text as last known to be on disk (what we wrote, or what we read). */
  savedText: string
  /**
   * The other texts the disk may hold because of us: those of writes that did not end well for us (in flight, failed, or
   * a flush, which tells nothing), and what was there before a flush. A write that ends well empties it; a read that
   * finds the editor's text leaves only those of `flushed`. Reads and writes of the file take turns, so an older text of
   * ours outside this list was put there by someone else.
   */
  unconfirmed: string[]
  /**
   * The texts of `unconfirmed` sent by a flush that may still be on its way: they can land after a read. Main writes in the
   * order asked, so the answer of a later write, good or bad, comes after them.
   */
  flushed: string[]
  /** The last read (until one works) or write (until one works) failed; shown in every tab. */
  failed: { readonly kind: 'read' | 'write'; readonly message: string } | undefined
  /** The next try after a failed read. */
  readTimer: ReturnType<typeof setTimeout> | undefined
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

const newNoteFile = (): NoteFile => ({
  panels: new Set(), savedText: '', unconfirmed: [], flushed: [], failed: undefined, readTimer: undefined,
  saving: undefined, checking: undefined, conflict: undefined, overwrite: undefined, askTimer: undefined,
})

function noteFileOf(model: monaco.editor.ITextModel): NoteFile {
  let file = noteFiles.get(model)
  if (!file) { file = newNoteFile(); noteFiles.set(model, file) }
  return file
}

interface NoticeRow { row: HTMLElement; show(title: string, text: string): void; hide(): void }

/** A row above the editor, hidden until it has something to say. */
function noticeRow(kind: string): NoticeRow {
  const row = document.createElement('div'); row.className = 'note-notice'; row.dataset.notice = kind; row.hidden = true
  const ic = document.createElement('span'); ic.className = 'i'
  setIcon(ic, 'warning')
  const body = document.createElement('div'); body.className = 'body'
  const heading = document.createElement('h3')
  const message = document.createElement('p')
  body.append(heading, message)
  row.append(ic, body)
  return {
    row,
    show: (title, text) => { heading.textContent = title; message.textContent = text; row.hidden = false },
    hide: () => { row.hidden = true },
  }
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
  /** The card over the editor. */
  private readonly state: { root: HTMLElement; icon: HTMLElement; title: HTMLElement; text: HTMLElement; retry: HTMLButtonElement }
  /** The rows above the editor. */
  private readonly notices: { conflict: NoticeRow; failure: NoticeRow }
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
    const notices = document.createElement('div'); notices.className = 'note-notices'
    notices.setAttribute('role', 'status')
    this.notices = { conflict: noticeRow('conflict'), failure: noticeRow('failure') }
    const resolve = document.createElement('button'); resolve.type = 'button'
    resolve.textContent = 'Resolver'
    resolve.addEventListener('click', () => { void this.resolveConflict() })
    this.notices.conflict.row.append(resolve)
    notices.append(this.notices.conflict.row, this.notices.failure.row)
    this.element.append(notices, this.editorHost, root)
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
    this.showNotice()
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
  private get lastError(): string | undefined { return this.file.failed?.message }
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
    if (file.readTimer) clearTimeout(file.readTimer)
    Object.assign(file, { savedText: '', unconfirmed: [], flushed: [], failed: undefined, readTimer: undefined, conflict: undefined, overwrite: undefined, askTimer: undefined })
  }

  get text(): string { return this.model?.getValue() ?? '' }
  get dirty(): boolean { return this.loaded && (this.file.overwrite !== undefined || this.text !== this.savedText) }
  /** Nothing to save by what is known, but the disk may hold another text of ours instead of the editor's. */
  private get uncertain(): boolean {
    if (!this.loaded || this.conflictOpen || this.dirty || this.file.unconfirmed.length === 0) return false
    const text = this.text
    return this.file.unconfirmed.some(t => t !== text)
  }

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
    this.setFailure(file, undefined)
    for (const p of file.panels) p.syncDirty()
  }

  /** `texts` may be on disk too, until a write of ours ends well. */
  private mayHold(file: NoteFile, ...texts: string[]): void {
    file.flushed = file.flushed.filter(t => file.unconfirmed.includes(t))
    file.unconfirmed = [...new Set([...texts, ...file.unconfirmed])].slice(0, UNCONFIRMED_KEPT)
  }

  /** A read, with no write of ours in flight, found `text`, which is the editor's: only a flush can still change that. */
  private confirmRead(file: NoteFile, text: string): void {
    file.unconfirmed = file.unconfirmed.filter(t => file.flushed.includes(t))
    this.markSaved(file, text)
  }

  private setFailure(file: NoteFile, failed: NoteFile['failed']): void {
    file.failed = failed
    if (failed?.kind !== 'read' && file.readTimer) { clearTimeout(file.readTimer); file.readTimer = undefined }
    this.showNotices(file)
  }

  private showNotices(file: NoteFile): void { for (const p of file.panels) p.showNotice() }

  /** What a note that was read shows (before that, its card shows the failed read of `load`). */
  private showNotice(): void {
    if (!this.loaded || this.disposed) return
    const { conflict, failed } = this.file
    const waiting = this.conflictWaits(this.file)
    if (waiting) this.notices.conflict.show('Esta nota mudou fora do Tether', 'O texto daqui não é gravado até você escolher qual versão fica.')
    else this.notices.conflict.hide()
    if (!failed) this.notices.failure.hide()
    else if (failed.kind === 'read') this.notices.failure.show('Não foi possível ler o arquivo', `O texto continua aqui e nada é gravado; a leitura é tentada de novo. Motivo: ${failed.message}`)
    else this.notices.failure.show('Não foi possível gravar a nota', `O texto continua aqui; ${conflict ? 'nada é gravado até você resolver o conflito' : 'a gravação é tentada de novo'}. Motivo: ${failed.message}`)
  }

  /** The conflict is open and its question is neither on screen nor about to be: the notice stands for it. */
  private conflictWaits(file: NoteFile): boolean {
    return file.conflict !== undefined && (file.conflict.postponed || file.askTimer !== undefined)
  }

  /** The file could not be read: what it holds is unknown, so nothing is written (`write` reads first) until a read works. */
  private readFailed(file: NoteFile, message: string): void {
    if (file.failed?.kind !== 'read' || file.failed.message !== message) console.error(`nota ${this.path}: não foi possível ler: ${message}`)
    this.setFailure(file, { kind: 'read', message })
    this.readLater(file)
  }

  private readLater(file: NoteFile): void {
    if (file.readTimer) clearTimeout(file.readTimer)
    file.readTimer = setTimeout(() => { file.readTimer = undefined; void this.loadedPanel(file)?.onExternalChange() }, SAVE_RETRY_MS)
  }

  /** A read worked (a missing file is an answer too). */
  private readWorked(file: NoteFile): void {
    if (file.failed?.kind !== 'read') return
    this.setFailure(file, undefined)
    const panel = this.loadedPanel(file)
    if (panel?.dirty) panel.scheduleSave()
  }

  /** A read that throws is a failed read. */
  private async readFile(path: string): Promise<NoteRead> {
    try {
      return await this.host.io.read(path)
    } catch (err) {
      return { ok: false, missing: false, message: err instanceof Error ? err.message : String(err) }
    }
  }

  /** A write that throws is a failed write. */
  private async writeFile(path: string, text: string): Promise<NoteWritten> {
    try {
      return await this.host.io.write(path, text)
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) }
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => { this.saveTimer = undefined; void this.secure() }, NOTE_SAVE_DEBOUNCE_MS)
  }

  /**
   * Writes the text now (serialized per file: one write in flight; a change during it is written by the next debounce).
   * Nothing is written while a conflict is open, and a change being read is judged first.
   */
  save(): Promise<void> { return this.writeWhen(() => this.dirty) }

  /** `save`, and with nothing to save, makes sure an uncertain disk holds the editor's text. */
  private secure(): Promise<void> { return this.writeWhen(() => this.dirty || this.uncertain) }

  private writeWhen(needed: () => boolean): Promise<void> {
    const file = this.file
    const busy = file.saving ?? file.checking
    if (busy) return busy.then(() => this.writeWhen(needed))
    if (!this.loaded || this.disposed || file.conflict || !needed()) return Promise.resolve()
    if (!this.bufferIsMine()) return Promise.resolve()
    file.saving = this.write(file).finally(() => { file.saving = undefined })
    return file.saving
  }

  /** One write, after a read that finds a version the note knows (or no file). */
  private async write(file: NoteFile): Promise<void> {
    const path = this.path
    let text = this.text
    const seen = file.overwrite?.seen
    const found = await this.readFile(path)
    const panel = this.loadedPanel(file)
    // Renamed during the read: the note saves at its new name; a tab left here does it again.
    if (this.file !== file) { panel?.scheduleSave(); return }
    if (panel) {
      if (!found.ok && !found.missing) {
        if (seen === undefined) panel.readFailed(file, found.message)
        else { this.openConflict(file, seen); this.conflictUnread(file, found.message) }
        return
      }
      this.readWorked(file)
      // Still uncertain after it: a flush may be on its way, and only a write that goes after it settles the disk.
      if (found.ok && !panel.judge(file, found.text) && !panel.uncertain) { void panel.ask(file); return }
      // No file, and no text to lose: there is nothing to create.
      if (!found.ok && panel.uncertain && panel.text === '') panel.confirmRead(file, '')
      if (!panel.dirty && !panel.uncertain) return
      text = panel.text // what was typed during the read goes too
    } else if (seen === undefined || (found.ok ? found.text !== seen : !found.missing)) {
      // Closed during the read: `dispose` sent the text, except one chosen over `seen`, which still goes, over `seen` only.
      return
    }
    const known = file.savedText
    this.mayHold(file, text)
    file.flushed = [] // the answer comes after them; no read is judged before it
    const r = await this.writeFile(path, text)
    if (!r.ok) { (this.loadedPanel(file) ?? this).writeFailed(file, r.message); return }
    if (file.savedText !== known) { this.setFailure(file, undefined); return } // a flush went after it: its text is the last one
    file.unconfirmed = []
    this.markSaved(file, text)
  }

  private writeFailed(file: NoteFile, message: string): void {
    console.error(`nota ${this.path}: não foi possível gravar: ${message}`)
    this.setFailure(file, { kind: 'write', message })
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => { this.retryTimer = undefined; this.scheduleSave() }, SAVE_RETRY_MS)
    this.syncDirty()
  }

  /** Writes what is pending and says whether all of it is on disk (false: a failed write, an open conflict, still being typed). */
  settle(): Promise<boolean> {
    return settleNote(() => this.workState(), () => this.secure())
  }

  pending(): readonly PendingItem[] { return notePending(this.workState()) }

  private workState(): NoteWorkState {
    return {
      loaded: this.loaded, disposed: this.disposed, dirty: this.dirty, saving: this.saving !== undefined,
      uncertain: this.uncertain, conflict: this.conflictOpen, saveFailed: this.lastError !== undefined, revision: this.revision,
    }
  }

  /** The page is going away: whatever is pending is sent now (fire-and-forget; main writes it), except over a version of the file it cannot check first. */
  flush(): void {
    if (!this.loaded || this.disposed) return
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = undefined }
    if (this.conflictOpen || this.file.overwrite || !this.dirty || !this.bufferIsMine()) return
    const text = this.text
    this.host.io.flush(this.path, text)
    this.mayHold(this.file, text, this.savedText)
    this.file.flushed = [...new Set([text, ...this.file.flushed])]
    this.file.savedText = text
    this.scheduleSave() // if the page stays, the disk is checked: a flush that failed tells nothing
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
    const conflict = file.conflict
    if (!asker || (conflict && !conflict.postponed)) return
    const r = await this.readFile(asker.path)
    if (asker.file !== file) void asker.onExternalChange() // renamed during the read: judged again at the new name
    const panel = this.loadedPanel(file)
    if (!panel) return
    if (conflict) {
      // Postponed: the version follows the disk, with no question. A failed read is told, and tried again, as any other.
      if (file.conflict !== conflict) return
      if (!r.ok && !r.missing) { panel.readFailed(file, r.message); return }
      this.readWorked(file)
      if (!r.ok) return
      if (r.text !== panel.text && r.text !== conflict.shown) for (const p of file.panels) p.revision++
      file.conflict = r.text === panel.text ? undefined : { ...conflict, shown: r.text }
      if (!file.conflict) this.markSaved(file, r.text)
      return
    }
    if (!r.ok && !r.missing) { panel.readFailed(file, r.message); return }
    this.readWorked(file)
    if (r.ok) panel.judge(file, r.text) // gone: the next save recreates it
    if (panel.uncertain) panel.scheduleSave()
  }

  /**
   * What `disk`, just read, means for the file: the editor's text is saved, another version is shown when nothing is
   * pending and is asked about when something is. True: a version the note knows, so the pending text may go over it.
   */
  private judge(file: NoteFile, disk: string): boolean {
    if (disk === this.text) { this.confirmRead(file, disk); return false }
    if (file.overwrite) {
      if (disk === file.overwrite.seen) return true
      this.openConflict(file, disk)
      return false
    }
    const action = externalChangeAction({ diskText: disk, editorText: this.text, savedText: file.savedText, ownTexts: file.unconfirmed })
    if (action === 'reload') { this.replaceText(disk); return false }
    if (action === 'ask') { this.openConflict(file, disk); return false }
    if (disk !== file.savedText) {
      // One of the unconfirmed texts is there; the one believed to be may still land (a flush).
      this.mayHold(file, file.savedText)
      file.savedText = disk
      for (const p of file.panels) p.syncDirty()
      this.scheduleSave()
    }
    return true
  }

  private openConflict(file: NoteFile, shown: string): void {
    // The same version asked about again is not something new.
    if (file.conflict?.shown !== shown) for (const p of file.panels) p.revision++
    file.conflict = { shown, asking: false, postponed: false }
    file.overwrite = undefined
    file.unconfirmed = [] // someone else wrote: the next answer is judged against `shown` alone
    this.setFailure(file, undefined) // the question takes its place, over the text
  }

  /** Puts the question of the open conflict to the person, once; the answer acts for every tab on the file. */
  private async ask(file: NoteFile): Promise<void> {
    const conflict = file.conflict
    if (!conflict || conflict.asking || conflict.postponed) return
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
      else if (choice) await this.decide(f, choice)
      else {
        f.conflict = { shown: conflict.shown, asking: false, postponed: true }
        this.showNotices(f)
      }
    }
  }

  /** "Resolver", in the conflict's notice: the disk is read and the question comes back, once, with no wait for a next try. */
  private async resolveConflict(): Promise<void> {
    const file = this.file
    if (!file.conflict || !this.conflictWaits(file)) return
    if (file.askTimer) { clearTimeout(file.askTimer); file.askTimer = undefined }
    file.conflict = { shown: file.conflict.shown, asking: true, postponed: false }
    this.showNotices(file)
    await this.decide(file, undefined)
    // The button that had the keyboard is gone. Only now: its keys, repeated, would have typed in the editor.
    if (this.api && !this.disposed) focusIfStillActive(this.api, () => this.focus())
  }

  /** The disk could not be read for the answer: nothing is decided. */
  private conflictUnread(file: NoteFile, message: string): void {
    this.setFailure(file, { kind: 'read', message })
    this.askLater(file)
  }

  /** The conflict stays open; after a pause the disk is read and the question comes back. */
  private askLater(file: NoteFile): void {
    if (file.conflict) file.conflict.asking = true
    if (file.askTimer) clearTimeout(file.askTimer)
    file.askTimer = setTimeout(() => { file.askTimer = undefined; void this.decide(file, undefined) }, SAVE_RETRY_MS)
    this.showNotices(file)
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
    // Renamed during the read: the conflict went along; a tab left on the old file still has it.
    if (asker.file !== file && asker.file.conflict === conflict) void asker.decide(asker.file, choice)
    if (file.conflict !== conflict) return
    const panel = this.loadedPanel(file)
    if (!panel) return
    if (!r.ok && !r.missing) { this.conflictUnread(file, r.message); return }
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
    this.file.unconfirmed = [] // someone else wrote after us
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
    if (this.dirty || this.uncertain) this.scheduleSave()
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
      Object.assign(this.file, { savedText: from.savedText, unconfirmed: from.unconfirmed, flushed: from.flushed, conflict: from.conflict, overwrite: from.overwrite })
      if (from.conflict && from.askTimer) this.askLater(this.file)
      this.setFailure(this.file, from.failed)
      if (from.readTimer) this.readLater(this.file)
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

  /**
   * "Salvar como…": the text goes to `path`, which becomes the note's file. Refused while this note or that file has a
   * conflict open, and before the note is read. False: it did not become so, and the person was told why.
   */
  async saveAs(path: string): Promise<boolean> {
    const reason = await this.moveToCopy(path)
    if (reason === undefined) return true
    console.error(`nota: salvar como ${path}: ${reason}`)
    try { await this.host.saveAsFailed(reason) } catch (err) { console.error('nota: o motivo não pôde ser mostrado', err) }
    return false
  }

  /** Writes the text at `path` and moves the note there; else says why not, without the note's text. */
  private async moveToCopy(path: string): Promise<string | undefined> {
    if (!this.loaded) return 'Esta nota ainda não foi lida do disco.'
    if (this.saving) await this.saving
    const held = (): string | undefined => {
      if (this.conflictOpen) return 'Esta nota mudou fora do Tether. Escolha antes qual versão fica.'
      const target = monaco.editor.getModel(monaco.Uri.file(path))
      const there = target ? noteFiles.get(target) : undefined
      if (there?.conflict) return 'O arquivo escolhido está aberto em outra guia e mudou fora do Tether. Escolha antes, naquela guia, qual versão fica.'
      if (there !== this.file && there?.overwrite) return 'O arquivo escolhido está aberto em outra guia, com um texto que ainda não foi gravado.'
      return undefined
    }
    const before = held()
    if (before !== undefined) return before
    const text = this.text
    const r = await this.writeFile(path, text)
    if (!r.ok) {
      // Over the note's own file, it may have landed, as any failed write.
      if (monaco.editor.getModel(monaco.Uri.file(path)) === this.model) { this.mayHold(this.file, text); this.scheduleSave() }
      return r.message
    }
    // A conflict opened during the write (which cannot be taken back): the note stays with its file until it is settled.
    const after = held()
    if (after !== undefined) return `O arquivo escolhido foi gravado, mas a nota não passou para ele. ${after}`
    this.setPath(path)
    this.file.unconfirmed = []
    this.markSaved(this.file, text)
    return undefined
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
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = undefined } // set again by the flush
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
